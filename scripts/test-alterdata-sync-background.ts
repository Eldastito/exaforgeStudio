/**
 * TEST — "Sincronizar agora" em segundo plano (auditoria da integração Alterdata, 12/2026, etapa 3).
 *
 * Antes, POST /alterdata/sync esperava a rodada inteira (minutos) na mesma conexão: o navegador/proxy
 * cortava e a tela mostrava "erro de conexão" com o servidor ainda trabalhando. Prova, com a rota real:
 *   - POST /sync responde NA HORA (rodada presa na Alterdata não segura a resposta) com queued=true;
 *   - a rodada roda na fila e, ao terminar, GET /last-sync traz o resumo + a mensagem honesta (outcome);
 *   - clicar de novo com rodada em andamento NÃO enfileira outra (alreadyRunning=true);
 *   - integração desligada: o clique manual continua funcionando (manual dispensa o toggle);
 *   - isolamento: o last-sync de uma org não mostra a rodada de outra.
 *
 * Uso: npm run test:alterdata-sync-background
 */
import os from "os";
import path from "path";
import fs from "fs";
import { randomUUID } from "crypto";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zf-alterdata-bg-"));
process.env.DATA_DIR = tmpDir;
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = "test-secret-alterdata-bg-1234567890";
process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef";

let failures = 0;
const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail = "") { results.push({ name, ok, detail }); if (!ok) failures++; }

function resp(status: number, body: any) {
  return { ok: status >= 200 && status < 300, status, headers: { get: (_n: string) => null }, json: async () => body, text: async () => JSON.stringify(body) };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { default: db } = await import("../src/server/db.js");
  const express = (await import("express")).default;
  const { AlterdataConnectorService, __setAlterdataTokenHttpForTests } = await import("../src/server/AlterdataConnectorService.js");
  const { __setAlterdataSyncHttpForTests } = await import("../src/server/AlterdataSyncService.js");
  const { AlterdataSyncRunner } = await import("../src/server/AlterdataSyncRunner.js");
  const { default: integrationsRoutes } = await import("../src/server/routes/integrations.js");

  const mkOrg = (enabled: boolean) => {
    const id = `org_${randomUUID().slice(0, 8)}`;
    AlterdataConnectorService.saveSettings(id, {
      enabled, environment: "homolog", rede: "", filiais: ["1"],
      basePattern: "toulon-{module}.apimodaup.com.br",
      authConfig: { clientId: "int@toulon", clientSecret: "s3nh4" },
    });
    return id;
  };
  const orgA = mkOrg(true);
  const orgOff = mkOrg(false);

  const app = express(); app.use(express.json());
  app.use((req: any, _res, next) => { req.organizationId = String(req.headers["x-org"] || ""); req.userId = "u1"; req.user = { userId: "u1", role: "owner" }; next(); });
  app.use("/api/integrations", integrationsRoutes);
  const server = app.listen(0);
  const port = (server.address() as any).port;
  const call = async (method: string, p: string, org: string) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/integrations${p}`, { method, headers: { "x-org": org, "Content-Type": "application/json" } });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const syncJobs = (org: string) => (db.prepare(`SELECT id FROM background_jobs WHERE organization_id = ? AND type = 'alterdata_sync'`).all(org) as any[]).length;

  __setAlterdataTokenHttpForTests(async () => resp(200, { access_token: "tok", expires_in: 3600 }) as any);
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let hold = true;
  __setAlterdataSyncHttpForTests(async (url: string) => {
    if (hold && url.includes("/Referencia/versao/")) { hold = false; await gate; }
    return resp(200, []) as any;
  });

  // 1. Responde na hora, com a rodada presa na Alterdata.
  const t0 = Date.now();
  const r1 = await call("POST", "/alterdata/sync", orgA);
  const elapsed = Date.now() - t0;
  check("POST /sync responde sem esperar a rodada", r1.status === 200 && r1.body.ok === true && r1.body.queued === true && elapsed < 2000, `${elapsed}ms ${JSON.stringify(r1.body)}`);
  check("POST /sync → enfileirou 1 rodada", syncJobs(orgA) === 1, String(syncJobs(orgA)));
  for (let i = 0; i < 100 && !AlterdataSyncRunner.isRunning(orgA); i++) await sleep(10);
  const lsRunning = await call("GET", "/alterdata/last-sync", orgA);
  check("last-sync mostra 'em andamento' enquanto roda", lsRunning.body.running === true, JSON.stringify(lsRunning.body));

  // 2. Clique repetido com rodada em andamento não enfileira outra.
  const r2 = await call("POST", "/alterdata/sync", orgA);
  check("2º clique com rodada em andamento → alreadyRunning, sem nova rodada", r2.body.ok === true && r2.body.alreadyRunning === true && syncJobs(orgA) === 1, `${JSON.stringify(r2.body)} jobs=${syncJobs(orgA)}`);

  // 3. Isolamento: outra org não vê a rodada de A.
  const lsOff = await call("GET", "/alterdata/last-sync", orgOff);
  check("isolamento: last-sync de outra org não mostra a rodada de A", lsOff.body.running === false && lsOff.body.summary == null, JSON.stringify(lsOff.body));

  // 4. Libera; ao terminar, last-sync traz resumo + mensagem honesta.
  release();
  for (let i = 0; i < 300 && AlterdataSyncRunner.isRunning(orgA); i++) await sleep(10);
  await sleep(50);
  const ls = await call("GET", "/alterdata/last-sync", orgA);
  check("ao terminar: last-sync traz o resumo", !!ls.body.summary?.ranAt && ls.body.running === false, JSON.stringify(ls.body).slice(0, 300));
  check("ao terminar: last-sync traz a mensagem honesta (outcome)", !!ls.body.outcome?.severity && !!ls.body.outcome?.title, JSON.stringify(ls.body.outcome));

  // 5. Integração desligada: o clique manual continua valendo (testes em homologação).
  const r3 = await call("POST", "/alterdata/sync", orgOff);
  check("integração desligada: clique manual enfileira", r3.body.ok === true && r3.body.queued === true && syncJobs(orgOff) === 1, JSON.stringify(r3.body));
  for (let i = 0; i < 300 && (AlterdataSyncRunner.isRunning(orgOff) || !(db.prepare(`SELECT 1 FROM background_jobs WHERE organization_id = ? AND status = 'completed'`).get(orgOff))); i++) await sleep(10);
  const lsOff2 = await call("GET", "/alterdata/last-sync", orgOff);
  check("integração desligada: rodada manual roda até o fim (dispensa o toggle)", !!lsOff2.body.summary?.ranAt && !lsOff2.body.lastError, JSON.stringify(lsOff2.body).slice(0, 300));

  server.close();
  __setAlterdataSyncHttpForTests(null);
  __setAlterdataTokenHttpForTests(null);

  console.log("\n=== TEST: Sincronizar agora em segundo plano ===\n");
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.ok || !r.detail ? "" : ` — ${r.detail}`}`);
  console.log(`\n${results.length - failures}/${results.length} checks passaram.`);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} process.exit(1); });
