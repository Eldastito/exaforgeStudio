/**
 * TEST — Catálogo fora do ar não derruba caixa e vendas (auditoria da integração Alterdata, 12/2026, etapa 4).
 *
 * Antes, qualquer falha ao ler `Referencia` (catálogo) abortava a rodada inteira: fechamento do caixa,
 * vendas e comissão — que não dependem do catálogo — nem eram buscados. Prova, offline:
 *   - Referencia com 500 → a rodada TERMINA e busca caixa (DataCaixa) e vendas (VendaMalote);
 *   - o resto do módulo de produtos (barras e saldo) não é chamado nessa rodada e fica registrado
 *     como "não lido" no ledger; a rodada fecha como `failed` (honesta, não "sucesso");
 *   - Referencia sem resposta (limite de tempo) → mesmo comportamento;
 *   - falha de AUTENTICAÇÃO continua parando a rodada (não martela o Guardian);
 *   - controle: com o catálogo OK, saldo é lido normalmente.
 *
 * Uso: npm run test:alterdata-catalog-down
 */
import os from "os";
import path from "path";
import fs from "fs";
import { randomUUID } from "crypto";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zf-alterdata-catalog-down-"));
process.env.DATA_DIR = tmpDir;
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = "test-secret-alterdata-catalog-down-1234567890";
process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef";
process.env.ALTERDATA_HTTP_TIMEOUT_MS = "100";

let failures = 0;
const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail = "") { results.push({ name, ok, detail }); if (!ok) failures++; }

function resp(status: number, body: any) {
  return { ok: status >= 200 && status < 300, status, headers: { get: (_n: string) => null }, json: async () => body, text: async () => JSON.stringify(body) };
}

async function main() {
  const { default: db } = await import("../src/server/db.js");
  const { AlterdataConnectorService, __setAlterdataTokenHttpForTests } = await import("../src/server/AlterdataConnectorService.js");
  const { __setAlterdataSyncHttpForTests } = await import("../src/server/AlterdataSyncService.js");
  const { AlterdataSyncRunner } = await import("../src/server/AlterdataSyncRunner.js");

  const mkOrg = () => {
    const id = `org_${randomUUID().slice(0, 8)}`;
    AlterdataConnectorService.saveSettings(id, {
      enabled: true, environment: "homolog", rede: "TOULON", filiais: ["1"],
      basePattern: "toulon-{module}.apimodaup.com.br",
      authConfig: { clientId: "int@toulon", clientSecret: "s3nh4" },
    });
    // um produto já importado → o passo de barras teria o que buscar
    db.prepare(`INSERT INTO products_services (id, organization_id, name, type, external_ref, price) VALUES (?, ?, 'Camisa', 'product', 'REF1', 0)`).run(randomUUID(), id);
    return id;
  };
  const resources = (runId: string) => db.prepare(`SELECT resource, status FROM alterdata_sync_run_resources WHERE run_id = ?`).all(runId) as Array<{ resource: string; status: string }>;
  const runStatus = (runId: string) => (db.prepare(`SELECT status FROM alterdata_sync_runs WHERE id = ?`).get(runId) as any)?.status;

  __setAlterdataTokenHttpForTests(async () => resp(200, { access_token: "tok", expires_in: 3600 }) as any);

  const scenario = async (refMode: "500" | "timeout" | "ok") => {
    const urls: string[] = [];
    __setAlterdataSyncHttpForTests(async (url: string) => {
      urls.push(url);
      if (url.includes("/Referencia/versao/")) {
        if (refMode === "500") return resp(500, { erro: "interno" }) as any;
        if (refMode === "timeout") return new Promise<any>(() => { /* sem resposta */ });
      }
      return resp(200, []) as any;
    });
    const org = mkOrg();
    let threw: any = null;
    let summary: any = null;
    try { summary = await AlterdataSyncRunner.runOrg(org, { manual: true }); } catch (e) { threw = e; }
    return { org, urls, threw, summary };
  };

  for (const mode of ["500", "timeout"] as const) {
    const r = await scenario(mode);
    const label = mode === "500" ? "catálogo com erro 500" : "catálogo sem resposta";
    check(`${label} → a rodada termina (não aborta)`, !r.threw && !!r.summary, String(r.threw?.message || ""));
    check(`${label} → caixa (DataCaixa) é buscado`, r.urls.some((u) => u.includes("/DataCaixa/versao/")), r.urls.join("\n"));
    check(`${label} → vendas (VendaMalote) são buscadas`, r.urls.some((u) => u.includes("/VendaMalote/versao/")));
    check(`${label} → barras e saldo NÃO são chamados nessa rodada`, !r.urls.some((u) => u.includes("/CodigoDeBarras/") || u.includes("/Saldo/")), r.urls.filter((u) => u.includes("/CodigoDeBarras/") || u.includes("/Saldo/")).join(","));
    if (r.summary?.runId) {
      const res = resources(r.summary.runId);
      const st = (name: string) => res.find((x) => x.resource === name)?.status;
      check(`${label} → ledger: Referencia com erro, barras e saldo 'não lido'`, st("Referencia") === "server_error" && st("CodigoDeBarras") === "unreachable" && st("Saldo") === "unreachable", JSON.stringify(res));
      check(`${label} → rodada registrada como 'failed' (honesta)`, runStatus(r.summary.runId) === "failed" && r.summary.runStatus === "failed", `${runStatus(r.summary.runId)} / ${r.summary.runStatus}`);
    } else {
      check(`${label} → ledger registrado`, false, "sem runId");
    }
  }

  // Autenticação: continua parando a rodada.
  {
    const urls: string[] = [];
    __setAlterdataTokenHttpForTests(async () => resp(401, { error: "invalid_client" }) as any);
    __setAlterdataSyncHttpForTests(async (url: string) => { urls.push(url); return resp(200, []) as any; });
    const org = mkOrg();
    let threw: any = null;
    try { await AlterdataSyncRunner.runOrg(org, { manual: true }); } catch (e) { threw = e; }
    check("falha de autenticação → rodada para (não martela o Guardian)", !!threw && /guardian/i.test(String(threw?.message)), String(threw?.message));
    check("falha de autenticação → caixa e vendas não são tentados", !urls.some((u) => u.includes("/DataCaixa/") || u.includes("/VendaMalote/")), urls.join(","));
    __setAlterdataTokenHttpForTests(async () => resp(200, { access_token: "tok", expires_in: 3600 }) as any);
  }

  // Controle: catálogo OK → saldo lido.
  {
    const r = await scenario("ok");
    check("controle: catálogo OK → saldo é lido", !r.threw && r.urls.some((u) => u.includes("/Saldo/versao/1/")), r.urls.join("\n"));
  }

  __setAlterdataSyncHttpForTests(null);
  __setAlterdataTokenHttpForTests(null);

  console.log("\n=== TEST: Catálogo fora do ar não derruba caixa e vendas ===\n");
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.ok || !r.detail ? "" : ` — ${r.detail}`}`);
  console.log(`\n${results.length - failures}/${results.length} checks passaram.`);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} process.exit(1); });
