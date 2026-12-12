/**
 * TEST — Liberar matrícula de palpite só com as vendas em dia (auditoria da integração Alterdata, 12/2026, etapa 6).
 *
 * "Nunca vendeu" é lido das vendas JÁ importadas. Se a leitura das vendas (VendaMalote) estiver parada, um código
 * real que vendeu ontem parece palpite e poderia ser liberado no cartão "Matrículas de palpite". Prova:
 *   - integração ligada + vendas sem leitura boa há mais de 24h → liberar recusado (409 com motivo claro),
 *     no botão individual e no lote; nada muda no cadastro;
 *   - integração ligada sem NENHUMA leitura boa de vendas → também recusa;
 *   - leitura boa recente → libera normalmente;
 *   - leitura recente que FALHOU não conta como "em dia";
 *   - org sem a integração ligada → não é afetada (libera como antes);
 *   - GET guessed-codes informa o estado (salesFreshness) para o cartão avisar;
 *   - isolamento: leitura boa de outra org não destrava esta.
 *
 * Uso: npm run test:retail-seller-code-release-stale
 */
import os from "os";
import path from "path";
import fs from "fs";
import { randomUUID } from "crypto";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zf-code-release-stale-"));
process.env.DATA_DIR = tmpDir;
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = "test-secret-code-release-stale-1234567890";
process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef";

let failures = 0;
const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail = "") { results.push({ name, ok, detail }); if (!ok) failures++; }

async function main() {
  const { default: db } = await import("../src/server/db.js");
  const { RetailSellerCodeReleaseService: R } = await import("../src/server/RetailSellerCodeReleaseService.js");
  const express = (await import("express")).default;
  const { default: retailRoutes } = await import("../src/server/routes/retailops.js");

  const mkOrg = (alterdata: boolean) => {
    const id = `org_${randomUUID().slice(0, 8)}`;
    db.prepare(`INSERT INTO organization_settings (id, organization_id, business_name, status) VALUES (?, ?, 'X', 'active')`).run(randomUUID(), id);
    if (alterdata) db.prepare(`INSERT INTO alterdata_integration_settings (organization_id, enabled, environment) VALUES (?, 1, 'prod')`).run(id);
    return id;
  };
  const seller = (org: string, mat: string, name: string) => {
    const id = randomUUID();
    db.prepare(`INSERT INTO retail_sellers (id, organization_id, matricula, name, active, created_at) VALUES (?, ?, ?, ?, 1, '2026-09-15 10:00:00')`).run(id, org, mat, name);
    return id;
  };
  const sqlTs = (msAgo: number) => new Date(Date.now() - msAgo).toISOString().slice(0, 19).replace("T", " ");
  const vendaRead = (org: string, hoursAgo: number, status = "ready") => {
    const run = randomUUID();
    db.prepare(`INSERT INTO alterdata_sync_runs (id, organization_id, environment, trigger, status, correlation_id, started_at) VALUES (?, ?, 'prod', 'scheduler', 'success', ?, ?)`).run(run, org, randomUUID(), sqlTs(hoursAgo * 3600_000));
    db.prepare(`INSERT INTO alterdata_sync_run_resources (id, run_id, module, resource, required, status, started_at) VALUES (?, ?, 'sales', 'VendaMalote', 1, ?, ?)`).run(randomUUID(), run, status, sqlTs(hoursAgo * 3600_000));
  };
  const mat = (id: string) => (db.prepare(`SELECT matricula FROM retail_sellers WHERE id = ?`).get(id) as any)?.matricula;

  const app = express(); app.use(express.json());
  app.use("/api/retailops", (req: any, _res: any, next: any) => { req.organizationId = req.headers["x-test-org"] || null; req.user = { userId: "u1", role: "owner", organizationId: req.organizationId }; next(); }, retailRoutes);
  const server = app.listen(0);
  const port = (server.address() as any).port;
  const call = async (method: string, p: string, org: string, body?: any) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/retailops${p}`, { method, headers: { "x-test-org": org, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };

  // 1. Integração ligada, vendas paradas há 30h.
  const A = mkOrg(true);
  vendaRead(A, 30);
  const kamilla = seller(A, "10650055", "kamilla");
  const fA = R.salesFreshness(A);
  check("1.1 vendas sem leitura boa há 30h → stale", fA.checked && fA.stale && !!fA.lastOkAt, JSON.stringify(fA));
  const r1 = await call("POST", `/sellers/${kamilla}/release-code`, A);
  check("1.2 liberar recusado (409) com motivo claro", r1.status === 409 && /vendas do caixa não chegam/i.test(r1.body.error) && !/^sales_stale/.test(r1.body.error), JSON.stringify(r1));
  check("1.3 cadastro não muda", mat(kamilla) === "10650055", mat(kamilla));
  const r1b = await call("POST", `/sellers/identity/release-codes`, A, { sellerIds: [kamilla] });
  check("1.4 lote também recusa, sem mexer", r1b.status === 200 && r1b.body.results?.[0]?.ok === false && /vendas do caixa/i.test(r1b.body.results?.[0]?.error) && mat(kamilla) === "10650055", JSON.stringify(r1b.body));
  const g1 = await call("GET", `/sellers/identity/guessed-codes`, A);
  check("1.5 guessed-codes informa salesFreshness.stale para o cartão", g1.body.salesFreshness?.stale === true && Array.isArray(g1.body.people), JSON.stringify(g1.body.salesFreshness));

  // 2. Leitura recente que FALHOU não destrava.
  vendaRead(A, 1, "server_error");
  check("2.1 leitura recente com erro não conta como em dia", R.salesFreshness(A).stale === true);

  // 3. Isolamento: leitura boa de OUTRA org não destrava A.
  const B = mkOrg(true);
  vendaRead(B, 1);
  check("3.1 leitura boa da org B não destrava a org A", R.salesFreshness(A).stale === true && R.salesFreshness(B).stale === false);

  // 4. Leitura boa recente → libera.
  vendaRead(A, 2);
  const r4 = await call("POST", `/sellers/${kamilla}/release-code`, A);
  check("4.1 vendas em dia → libera normalmente", r4.status === 200 && mat(kamilla) !== "10650055", JSON.stringify(r4));

  // 5. Integração ligada sem NENHUMA leitura de vendas.
  const C = mkOrg(true);
  const zeca = seller(C, "10700001", "zeca");
  const r5 = await call("POST", `/sellers/${zeca}/release-code`, C);
  check("5.1 nunca leu vendas → recusa", r5.status === 409 && mat(zeca) === "10700001", JSON.stringify(r5));

  // 6. Org sem a integração ligada: não afetada.
  const D = mkOrg(false);
  const ana = seller(D, "10800001", "ana");
  const fD = R.salesFreshness(D);
  check("6.1 sem integração → não confere (checked=false, stale=false)", !fD.checked && !fD.stale, JSON.stringify(fD));
  const r6 = await call("POST", `/sellers/${ana}/release-code`, D);
  check("6.2 sem integração → libera como antes", r6.status === 200 && mat(ana) !== "10800001", JSON.stringify(r6));

  server.close();
  console.log("\n=== TEST: Liberar matrícula de palpite só com vendas em dia ===\n");
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.ok || !r.detail ? "" : ` — ${r.detail}`}`);
  console.log(`\n${results.length - failures}/${results.length} checks passaram.`);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} process.exit(1); });
