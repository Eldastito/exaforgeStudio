/**
 * TEST — Limite de tempo nas chamadas à Alterdata (auditoria da integração, 12/2026, etapa 1).
 *
 * Sem limite, uma chamada sem resposta prendia a rodada por ~5 min × 4 tentativas;
 * a fila dava a rodada por morta e disparava cópias que falhavam. Prova, offline:
 *   - chamada que nunca responde falha no limite (com mensagem clara) e NÃO é repetida;
 *   - erro de rede comum continua sendo repetido (regressão do retry);
 *   - resposta lenta dentro do limite segue normal; o `signal` chega ao cliente HTTP;
 *   - Guardian sem resposta falha no limite e NÃO vira "falha de autenticação";
 *   - "Testar módulos" (probe) não trava: devolve status 0 com o motivo;
 *   - syncResource que estoura o limite não avança o cursor;
 *   - fetch REAL (servidor local que não responde / corpo que não termina) é abortado.
 *
 * Uso: npm run test:alterdata-http-timeout
 */
import os from "os";
import path from "path";
import fs from "fs";
import http from "http";
import { randomUUID } from "crypto";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zf-alterdata-timeout-"));
process.env.DATA_DIR = tmpDir;
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = "test-secret-alterdata-timeout-1234567890";
process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef";
process.env.ALTERDATA_HTTP_TIMEOUT_MS = "150";

let failures = 0;
const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail = "") { results.push({ name, ok, detail }); if (!ok) failures++; }

function resp(status: number, body: any) {
  return { ok: status >= 200 && status < 300, status, headers: { get: (_n: string) => null }, json: async () => body, text: async () => JSON.stringify(body) };
}
const never = () => new Promise<any>(() => { /* nunca responde */ });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await import("../src/server/db.js");
  const { AlterdataConnectorService, __setAlterdataTokenHttpForTests } = await import("../src/server/AlterdataConnectorService.js");
  const { AlterdataSyncService, __setAlterdataSyncHttpForTests } = await import("../src/server/AlterdataSyncService.js");

  const orgId = `org_${randomUUID().slice(0, 8)}`;
  AlterdataConnectorService.saveSettings(orgId, {
    enabled: true, environment: "homolog", rede: "TOULON", filiais: ["1"],
    basePattern: "toulon-{module}.apimodaup.com.br",
    authConfig: { clientId: "int@toulon", clientSecret: "s3nh4" },
  });
  __setAlterdataTokenHttpForTests(async () => resp(200, { access_token: "tok", expires_in: 3600 }));

  // 1. Chamada que nunca responde: falha no limite e não repete.
  let calls = 0;
  __setAlterdataSyncHttpForTests(async () => { calls++; return never(); });
  let t0 = Date.now();
  let msg = "";
  try { await AlterdataSyncService.apiGet(orgId, "supply", "/api/v1/Referencia/versao/0"); } catch (e: any) { msg = String(e?.message || e); }
  let elapsed = Date.now() - t0;
  check("sem resposta → erro 'sem resposta'", /sem resposta/i.test(msg), msg);
  check("sem resposta → desiste perto do limite (não espera minutos)", elapsed < 1500, `${elapsed}ms`);
  check("sem resposta → NÃO repete a chamada", calls === 1, `calls=${calls}`);

  // 2. Erro de rede comum continua sendo repetido (1 + 3 tentativas).
  calls = 0;
  __setAlterdataSyncHttpForTests(async () => { calls++; throw new Error("ECONNRESET"); });
  msg = "";
  try { await AlterdataSyncService.apiGet(orgId, "supply", "/api/v1/Referencia/versao/0"); } catch (e: any) { msg = String(e?.message || e); }
  check("erro de rede ainda é repetido 4 vezes", calls === 4 && /ECONNRESET/.test(msg), `calls=${calls} msg=${msg}`);

  // 3. Lenta, mas dentro do limite: segue normal; o signal chega ao cliente.
  let gotSignal = false;
  __setAlterdataSyncHttpForTests(async (_u: string, init: any) => { gotSignal = !!init?.signal && typeof init.signal.aborted === "boolean"; await sleep(20); return resp(200, [{ referencia: "R1", versao: 3 }]) as any; });
  const ok = await AlterdataSyncService.apiGet(orgId, "supply", "/api/v1/Referencia/versao/0");
  check("resposta dentro do limite → itens normais", ok.items.length === 1, JSON.stringify(ok.items));
  check("signal de cancelamento é passado ao cliente HTTP", gotSignal);

  // 4. Guardian sem resposta: falha no limite, sem marcar falha de autenticação.
  const orgTok = `org_${randomUUID().slice(0, 8)}`;
  AlterdataConnectorService.saveSettings(orgTok, { enabled: true, environment: "homolog", basePattern: "x-{module}.apimodaup.com.br", authConfig: { clientId: "a", clientSecret: "b" } });
  __setAlterdataTokenHttpForTests(async () => never());
  t0 = Date.now(); msg = "";
  try { await AlterdataConnectorService.acquireToken(orgTok); } catch (e: any) { msg = String(e?.message || e); }
  elapsed = Date.now() - t0;
  check("Guardian sem resposta → erro no limite", /sem resposta/i.test(msg) && elapsed < 1500, `${elapsed}ms ${msg}`);
  check("Guardian sem resposta NÃO vira falha de autenticação", AlterdataConnectorService.getAuthFailure(orgTok) === null, JSON.stringify(AlterdataConnectorService.getAuthFailure(orgTok)));
  __setAlterdataTokenHttpForTests(async () => resp(200, { access_token: "tok", expires_in: 3600 }));

  // 5. Probe ("Testar módulos") não trava.
  __setAlterdataSyncHttpForTests(async () => never());
  t0 = Date.now();
  const pr = await AlterdataSyncService.probe(orgId, "supply", "/api/v1/Referencia/versao/0");
  elapsed = Date.now() - t0;
  check("probe sem resposta → status 0 com motivo, sem travar", pr.status === 0 && /sem resposta/i.test(pr.snippet) && elapsed < 1500, `${elapsed}ms ${JSON.stringify(pr)}`);

  // 6. syncResource que estoura o limite não avança o cursor.
  const before = AlterdataConnectorService.getCursor(orgId, "supply", "RefTimeout", "");
  let threw = false;
  try {
    await AlterdataSyncService.syncResource(orgId, { moduleKey: "supply", resource: "RefTimeout", buildPath: (c: string) => `/api/v1/Referencia/versao/${c}`, onItems: (i: any[]) => i.length });
  } catch { threw = true; }
  check("syncResource sem resposta → lança e cursor fica onde estava", threw && AlterdataConnectorService.getCursor(orgId, "supply", "RefTimeout", "") === before);

  // 7. fetch REAL contra servidor local: sem resposta e corpo que não termina.
  __setAlterdataSyncHttpForTests(null);
  const sockets = new Set<any>();
  const server = http.createServer((req, res) => {
    if (req.url?.includes("/corpo-preso")) { res.writeHead(200, { "Content-Type": "application/json" }); res.write("[{\"referencia\":"); return; }
    /* /mudo: nunca responde */
  });
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as any).port;
  const orgReal = `org_${randomUUID().slice(0, 8)}`;
  AlterdataConnectorService.saveSettings(orgReal, { enabled: true, environment: "homolog", moduleBaseUrls: { supply: `http://127.0.0.1:${port}` }, authConfig: { clientId: "a", clientSecret: "b" } });

  t0 = Date.now(); msg = "";
  try { await AlterdataSyncService.apiGet(orgReal, "supply", "/mudo"); } catch (e: any) { msg = String(e?.message || e); }
  elapsed = Date.now() - t0;
  check("fetch real sem resposta → abortado no limite", /sem resposta/i.test(msg) && elapsed < 1500, `${elapsed}ms ${msg}`);

  t0 = Date.now(); msg = "";
  try { await AlterdataSyncService.apiGet(orgReal, "supply", "/corpo-preso"); } catch (e: any) { msg = String(e?.message || e); }
  elapsed = Date.now() - t0;
  check("fetch real com corpo que não termina → erro (não '0 itens' silencioso)", /resposta incompleta|sem resposta/i.test(msg) && elapsed < 1500, `${elapsed}ms ${msg}`);

  for (const s of sockets) s.destroy();
  await new Promise<void>((r) => server.close(() => r()));
  __setAlterdataTokenHttpForTests(null);

  console.log("\n=== TEST: Limite de tempo nas chamadas Alterdata ===\n");
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.ok || !r.detail ? "" : ` — ${r.detail}`}`);
  console.log(`\n${results.length - failures}/${results.length} checks passaram.`);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} process.exit(1); });
