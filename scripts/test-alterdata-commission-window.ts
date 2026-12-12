/**
 * TEST — Comissão do ERP não relê 18 meses a cada rodada (auditoria da integração Alterdata, 12/2026).
 *
 * Antes: cada rodada (~15 min) chamava Venda/ComissaoVendasPorPeriodo para os 18 últimos meses.
 * Prova, offline:
 *   - 1ª rodada: janela larga (18 meses);
 *   - rodada seguinte no mesmo dia: só mês atual e anterior (2 chamadas);
 *   - passadas 24h: janela larga de novo;
 *   - falha no meio da janela larga: não marca como feita → próxima rodada tenta a larga de novo;
 *   - o mês atual continua sendo gravado nas rodadas curtas;
 *   - cada organização tem o próprio controle (isolamento).
 *
 * Uso: npm run test:alterdata-commission-window
 */
import os from "os";
import path from "path";
import fs from "fs";
import { randomUUID } from "crypto";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zf-alterdata-commission-window-"));
process.env.DATA_DIR = tmpDir;
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = "test-secret-alterdata-commission-window-1234567890";
process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef";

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

  __setAlterdataTokenHttpForTests(async () => resp(200, { access_token: "tok", expires_in: 3600 }) as any);

  const mkOrg = () => {
    const id = `org_${randomUUID().slice(0, 8)}`;
    AlterdataConnectorService.saveSettings(id, {
      enabled: true, environment: "homolog", rede: "", filiais: ["1"],
      basePattern: "toulon-{module}.apimodaup.com.br",
      authConfig: { clientId: "int@toulon", clientSecret: "s3nh4" },
    });
    return id;
  };

  const thisMonthEnd = (() => { const n = new Date(); return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 0)).toISOString().slice(0, 10); })();
  let calls: string[] = [];
  let failAfter = Infinity;
  __setAlterdataSyncHttpForTests(async (url: string) => {
    if (url.includes("/Venda/ComissaoVendasPorPeriodo/")) {
      calls.push(url);
      if (calls.length > failAfter) return resp(500, { erro: "interno" }) as any;
      const end = url.split("?")[0].split("/").pop();
      return resp(200, { success: true, data: { metaVendedorRealizado: end === thisMonthEnd
        ? [{ matricula: "10050026", nome: "ANA", filial: "1", valorVendido: 100 * calls.length, pecas: 1, comissao: 5 }]
        : [] } }) as any;
    }
    return resp(200, []) as any;
  });
  const run = async (org: string) => { calls = []; await AlterdataSyncRunner.runOrg(org, { manual: true }); return calls.length; };
  const lastFull = (org: string) => Number(AlterdataConnectorService.getCursor(org, "_meta", "lastCommissionFull", "")) || 0;

  const A = mkOrg();
  check("1ª rodada lê a janela larga (18 meses)", (await run(A)) === 18);
  check("rodada seguinte no mesmo dia lê só 2 meses", (await run(A)) === 2);
  const valor = (db.prepare(`SELECT valor FROM retail_erp_seller_sales WHERE organization_id = ? AND matricula = '10050026' AND sale_date = ?`).get(A, thisMonthEnd) as any)?.valor;
  check("rodada curta ainda atualiza o mês atual", Number(valor) === 100, String(valor));

  AlterdataConnectorService.setCursor(A, "_meta", "lastCommissionFull", "", String(Date.now() - 25 * 3_600_000));
  check("passadas 24h, volta a ler a janela larga", (await run(A)) === 18);

  const B = mkOrg();
  check("isolamento: org nova começa pela janela larga", (await run(B)) === 18);

  const C = mkOrg();
  failAfter = 5;
  await run(C);
  check("falha no meio da janela larga não marca como feita", lastFull(C) === 0, String(lastFull(C)));
  failAfter = Infinity;
  check("depois da falha, próxima rodada tenta a janela larga", (await run(C)) === 18);
}

main()
  .catch((e) => { check("execução sem exceção", false, String(e?.stack || e)); })
  .finally(() => {
    for (const r of results) console.log(`${r.ok ? "✓" : "✗"} ${r.name}${r.ok || !r.detail ? "" : `\n    ${r.detail}`}`);
    console.log(`\n${results.length - failures}/${results.length} passaram`);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* noop */ }
    process.exit(failures ? 1 : 0);
  });
