/**
 * TEST — Uma rodada de sync por vez, sem cópias que viram erro (auditoria da integração, 12/2026, etapa 2).
 *
 * Antes: a varredura da fila dava a rodada por "parada" após 10 min e o agendador enfileirava outra a cada
 * intervalo; a cópia batia na trava, falhava 3x e gravava "já existe uma sincronização em andamento" em
 * _meta/lastError — erro na tela com os dados chegando. E esse erro nunca era apagado. Prova, offline:
 *   - com rodada em andamento, o agendador NÃO enfileira outra;
 *   - com sync da org já esperando na fila, o agendador NÃO empilha outra;
 *   - sem nada rodando nem na fila, o agendador enfileira normalmente (controle);
 *   - a tarefa da fila que encontra rodada em andamento termina SEM erro e sem gravar lastError;
 *   - rodada que termina bem apaga o lastError antigo;
 *   - isolamento: rodada de uma org não bloqueia o agendamento de outra.
 *
 * Uso: npm run test:alterdata-sync-single-run
 */
import os from "os";
import path from "path";
import fs from "fs";
import { randomUUID } from "crypto";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zf-alterdata-single-run-"));
process.env.DATA_DIR = tmpDir;
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = "test-secret-alterdata-single-run-1234567890";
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
  const { AlterdataConnectorService, __setAlterdataTokenHttpForTests } = await import("../src/server/AlterdataConnectorService.js");
  const { __setAlterdataSyncHttpForTests } = await import("../src/server/AlterdataSyncService.js");
  const { AlterdataSyncRunner } = await import("../src/server/AlterdataSyncRunner.js");
  const { JobQueueService } = await import("../src/server/JobQueueService.js");

  const mkOrg = () => {
    const id = `org_${randomUUID().slice(0, 8)}`;
    AlterdataConnectorService.saveSettings(id, {
      enabled: true, environment: "homolog", rede: "", filiais: ["1"],
      basePattern: "toulon-{module}.apimodaup.com.br",
      authConfig: { clientId: "int@toulon", clientSecret: "s3nh4" },
    });
    return id;
  };
  const jobs = (orgId: string) => db.prepare(`SELECT id, status, last_error, result_json FROM background_jobs WHERE organization_id = ? AND type = 'alterdata_sync' ORDER BY created_at`).all(orgId) as any[];
  const lastError = (orgId: string) => AlterdataConnectorService.getCursor(orgId, "_meta", "lastError", "");

  __setAlterdataTokenHttpForTests(async () => resp(200, { access_token: "tok", expires_in: 3600 }) as any);

  // A org A fica "presa" na 1ª chamada até liberarmos (simula a Alterdata lenta).
  const orgA = mkOrg();
  const orgB = mkOrg();
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  __setAlterdataSyncHttpForTests(async (url: string) => {
    if (url.includes("/Referencia/versao/") && heldOrg === orgA) { heldOrg = null; await gate; }
    return resp(200, []) as any;
  });
  let heldOrg: string | null = orgA;

  AlterdataConnectorService.setCursor(orgA, "_meta", "lastError", "", JSON.stringify({ message: "erro velho", at: "2026-12-01T00:00:00Z" }));
  const runA = AlterdataSyncRunner.runOrg(orgA, { manual: true });
  for (let i = 0; i < 50 && !AlterdataSyncRunner.isRunning(orgA); i++) await sleep(5);
  check("org A está rodando (preparação)", AlterdataSyncRunner.isRunning(orgA));

  // 1. Agendador não enfileira cópia da org que está rodando.
  AlterdataConnectorService.setCursor(orgA, "_meta", "lastRun", "", "0");
  AlterdataSyncRunner.alterdataSyncPass();
  check("rodada em andamento → agendador NÃO enfileira outra", jobs(orgA).length === 0, JSON.stringify(jobs(orgA)));
  // Isolamento: na MESMA passada, a org B (parada, intervalo vencido) é agendada normalmente.
  check("org B (não rodando) → agendada na mesma passada", jobs(orgB).length === 1, JSON.stringify(jobs(orgB)));

  // 2. Tarefa da fila que acha rodada em andamento termina sem erro e sem lastError.
  const jobId = JobQueueService.enqueue("alterdata_sync", { orgId: orgA }, { organizationId: orgA });
  for (let i = 0; i < 100 && (JobQueueService.get(jobId)?.status !== "completed" && JobQueueService.get(jobId)?.status !== "failed"); i++) await sleep(10);
  const j = JobQueueService.get(jobId);
  check("cópia da fila → termina 'completed', sem erro", j?.status === "completed" && !j?.last_error, JSON.stringify({ status: j?.status, err: j?.last_error }));
  check("cópia da fila → marcada como pulada", /already_running/.test(String(j?.result_json || "")), String(j?.result_json));
  check("cópia da fila → NÃO grava 'já existe uma sincronização' em lastError", !/já existe/i.test(lastError(orgA)), lastError(orgA));

  // 4. Libera A; rodada boa apaga o erro antigo.
  release();
  await runA;
  check("rodada que termina bem apaga o lastError antigo", lastError(orgA) === "", lastError(orgA));
  check("trava liberada ao fim da rodada", !AlterdataSyncRunner.isRunning(orgA));

  // espera a rodada de B (disparada pela fila) terminar
  for (let i = 0; i < 300 && (AlterdataSyncRunner.isRunning(orgB) || jobs(orgB).some((x) => x.status === "pending" || x.status === "processing")); i++) await sleep(10);

  // 5. Sync já esperando na fila → agendador não empilha outro.
  const orgC = mkOrg();
  db.prepare(`INSERT INTO background_jobs (id, organization_id, type, payload_json, status, max_attempts, next_attempt_at) VALUES (?, ?, 'alterdata_sync', ?, 'pending', 3, ?)`)
    .run(randomUUID(), orgC, JSON.stringify({ orgId: orgC }), new Date(Date.now() + 3600_000).toISOString());
  AlterdataConnectorService.setCursor(orgC, "_meta", "lastRun", "", "0");
  AlterdataSyncRunner.alterdataSyncPass();
  check("sync da org já na fila → agendador NÃO empilha outro", jobs(orgC).length === 1, JSON.stringify(jobs(orgC)));

  // 6. Controle: org parada e sem fila, intervalo vencido → enfileira.
  db.prepare(`UPDATE background_jobs SET status = 'completed' WHERE organization_id = ?`).run(orgC);
  AlterdataSyncRunner.alterdataSyncPass();
  check("controle: sem rodada nem fila → enfileira", jobs(orgC).length === 2, JSON.stringify(jobs(orgC)));
  for (let i = 0; i < 300 && (AlterdataSyncRunner.isRunning(orgC) || jobs(orgC).some((x) => x.status === "pending" || x.status === "processing")); i++) await sleep(10);

  __setAlterdataSyncHttpForTests(null);
  __setAlterdataTokenHttpForTests(null);

  console.log("\n=== TEST: Uma rodada de sync Alterdata por vez ===\n");
  for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.name}${r.ok || !r.detail ? "" : ` — ${r.detail}`}`);
  console.log(`\n${results.length - failures}/${results.length} checks passaram.`);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} process.exit(1); });
