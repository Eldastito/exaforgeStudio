/**
 * TEST — Releitura do fechamento cobre TODA loja ativa (auditoria da integração Alterdata, 12/2026, etapa 5).
 *
 * Antes, a releitura automática dos últimos 7 dias só olhava lojas que JÁ tinham total do PDV nos últimos
 * 30 dias. A loja que nunca recebeu (cadastrada depois do 1º sync, ou com o caixa atrás do cursor) ficava
 * zerada até alguém apertar "Recuperar fechamentos". Prova, offline:
 *   - org com PDV vivo: a loja que nunca recebeu total é relida e o fechamento de hoje ganha o valor do PDV;
 *   - a loja que já recebia continua sendo relida (regressão);
 *   - loja inativa ou sem código de filial não é consultada;
 *   - org SEM nenhum PDV vivo continua sem gastar UMA chamada de resumo (guarda de custo mantida);
 *   - isolamento: nada da org A aparece na org B.
 *
 * Uso: npm run test:alterdata-recheck-all-stores
 */
import os from "os";
import path from "path";
import fs from "fs";
import { randomUUID } from "crypto";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zf-alterdata-recheck-all-"));
process.env.DATA_DIR = tmpDir;
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = "test-secret-alterdata-recheck-all-1234567890";
process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef";

let failures = 0;
const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail = "") { results.push({ name, ok, detail }); if (!ok) failures++; }

function resp(status: number, body: any) {
  return { ok: status >= 200 && status < 300, status, headers: { get: (_n: string) => null }, json: async () => body, text: async () => JSON.stringify(body) };
}

async function main() {
  const { default: db } = await import("../src/server/db.js");
  const { RetailStoreService } = await import("../src/server/RetailStoreService.js");
  const { RetailReconciliationService } = await import("../src/server/RetailReconciliationService.js");
  const { AlterdataConnectorService, __setAlterdataTokenHttpForTests } = await import("../src/server/AlterdataConnectorService.js");
  const { __setAlterdataSyncHttpForTests } = await import("../src/server/AlterdataSyncService.js");
  const { AlterdataSyncRunner } = await import("../src/server/AlterdataSyncRunner.js");

  const mkOrg = (name: string) => {
    const id = `org_${randomUUID().slice(0, 8)}`;
    db.prepare(`INSERT INTO organization_settings (id, organization_id, business_name, status) VALUES (?, ?, ?, 'active')`).run(randomUUID(), id, name);
    AlterdataConnectorService.saveSettings(id, {
      enabled: true, environment: "homolog", rede: "TOULON", filiais: [],
      basePattern: "toulon-{module}.apimodaup.com.br",
      authConfig: { clientId: "int@toulon", clientSecret: "s3nh4" },
    });
    return id;
  };
  const hoje = new Date().toISOString().slice(0, 10);
  const ontem = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

  const A = mkOrg("A");
  const vivo = RetailStoreService.create(A, { name: "Já recebia", code: "1005", whatsappIdentifier: "5521900001005" });
  const nova = RetailStoreService.create(A, { name: "Nunca recebeu", code: "1099", whatsappIdentifier: "5521900001099" });
  const inativa = RetailStoreService.create(A, { name: "Fechada", code: "1066", whatsappIdentifier: "5521900001066" });
  db.prepare(`UPDATE retail_stores SET active = 0 WHERE organization_id = ? AND id = ?`).run(A, inativa.id);
  RetailStoreService.create(A, { name: "Sem código", whatsappIdentifier: "5521900001000" });
  // PDV vivo na org A: a loja 1005 já tem total do PDV de ontem.
  RetailReconciliationService.applyPdvTurnoTotals(A, vivo.id, ontem, { "1": 900 });

  const B = mkOrg("B");
  RetailStoreService.create(B, { name: "Sem PDV", code: "2001", whatsappIdentifier: "5521900002001" });

  const resumoUrls: string[] = [];
  __setAlterdataTokenHttpForTests(async () => resp(200, { access_token: "tok", expires_in: 3600 }) as any);
  __setAlterdataSyncHttpForTests(async (url: string) => {
    if (url.includes("/ResumoFecharMovimento/")) {
      resumoUrls.push(url);
      if (url.includes(`/ResumoFecharMovimento/1099/${hoje}/1`)) return resp(200, { success: true, data: [{ titulo: "Total de Vendas", valor: 700 }] }) as any;
      if (url.includes(`/ResumoFecharMovimento/1005/${hoje}/1`)) return resp(200, { success: true, data: [{ titulo: "Total de Vendas", valor: 1200 }] }) as any;
      return resp(200, { success: true, data: [{ titulo: "Total de Vendas", valor: 0 }] }) as any;
    }
    return resp(200, { success: true, data: [] }) as any;
  });

  await AlterdataSyncRunner.runOrg(A);
  const sys = (org: string, storeId: string, d: string) => (db.prepare(`SELECT system_total FROM retail_daily_closings WHERE organization_id = ? AND store_id = ? AND closing_date = ?`).get(org, storeId, d) as any)?.system_total;
  check("loja que nunca recebeu é relida e ganha o total do PDV (700)", Number(sys(A, nova.id, hoje)) === 700, String(sys(A, nova.id, hoje)));
  check("loja que já recebia continua sendo relida (1200)", Number(sys(A, vivo.id, hoje)) === 1200, String(sys(A, vivo.id, hoje)));
  check("loja inativa não é consultada", !resumoUrls.some((u) => u.includes("/ResumoFecharMovimento/1066/")));
  check("só lojas com código de filial são consultadas", resumoUrls.every((u) => /\/ResumoFecharMovimento\/(1005|1099)\//.test(u)), resumoUrls.filter((u) => !/\/(1005|1099)\//.test(u)).join(","));

  const before = resumoUrls.length;
  await AlterdataSyncRunner.runOrg(B);
  check("org sem PDV vivo: nenhuma chamada de resumo", resumoUrls.length === before, `calls=${resumoUrls.length - before}`);
  check("org sem PDV vivo: throttle não consumido", !(Number(AlterdataConnectorService.getCursor(B, "_meta", "lastRecheck", "")) > 0));
  const nB = (db.prepare(`SELECT COUNT(*) n FROM retail_daily_closings WHERE organization_id = ?`).get(B) as any)?.n;
  check("isolamento: org B sem fechamentos", Number(nB) === 0, String(nB));

  __setAlterdataSyncHttpForTests(null);
  __setAlterdataTokenHttpForTests(null);

  console.log("\n=== TEST: Releitura do fechamento cobre toda loja ativa ===\n");
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.ok || !r.detail ? "" : ` — ${r.detail}`}`);
  console.log(`\n${results.length - failures}/${results.length} checks passaram.`);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} process.exit(1); });
