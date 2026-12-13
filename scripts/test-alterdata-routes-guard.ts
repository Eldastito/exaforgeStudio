/**
 * TEST — Rotas da Alterdata exigem dono/admin da rede (auditoria da integração Alterdata, 12/2026).
 *
 * Antes nenhuma rota da Alterdata conferia papel: qualquer usuário logado (sem perfil RBAC) podia,
 * pela API, trocar credenciais, ressincronizar, promover ambiente e ligar/desligar a ponte de
 * faturamento. Prova, offline (Express de teste, sem chamar a Alterdata):
 *   - atendente (agent) → 403 em todas as ações e diagnósticos;
 *   - admin restrito a uma loja (gerente) → 403 (integração é da rede inteira);
 *   - dono e admin sem loja atribuída → passam;
 *   - leituras de status seguem abertas (status, last-sync) — a tela de todos continua igual;
 *   - removidas: PUT /alterdata/revenue-bridge (cópia sem trava do PUT da retailops, mesma flag) e
 *     /sellers/next-matricula (palpite de matrícula que a tela já não usa); o GET de auditoria da
 *     ponte fica (runbook do go-live), protegido.
 *
 * Uso: npm run test:alterdata-routes-guard
 */
import os from "os";
import path from "path";
import fs from "fs";
import { randomUUID } from "crypto";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zf-alterdata-routes-guard-"));
process.env.DATA_DIR = tmpDir;
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = "test-secret-alterdata-routes-guard-1234567890";
process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef";

let failures = 0;
const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail = "") { results.push({ name, ok, detail }); if (!ok) failures++; }

async function main() {
  const { default: db } = await import("../src/server/db.js");
  const express = (await import("express")).default;
  const { AlterdataConnectorService } = await import("../src/server/AlterdataConnectorService.js");
  const { RetailStoreService } = await import("../src/server/RetailStoreService.js");
  const { default: integrationsRoutes } = await import("../src/server/routes/integrations.js");

  const org = `org_${randomUUID().slice(0, 8)}`;
  db.prepare(`INSERT INTO organization_settings (id, organization_id, business_name, status) VALUES (?, ?, 'X', 'active')`).run(randomUUID(), org);
  // integração DESLIGADA: rotas que passam no guard não disparam nada de verdade
  AlterdataConnectorService.saveSettings(org, { enabled: false, environment: "homolog", rede: "", filiais: ["1"], basePattern: "x-{module}.example.invalid" });
  const store = RetailStoreService.create(org, { name: "Loja 1", code: "1", whatsappIdentifier: "5531900000099" });
  db.prepare(`INSERT INTO user_stores (id, organization_id, user_id, store_id) VALUES (?, ?, 'gerente', ?)`).run(randomUUID(), org, store.id);

  const app = express(); app.use(express.json());
  app.use((req: any, _res, next) => {
    const role = String(req.headers["x-role"] || "");
    const userId = String(req.headers["x-user"] || "u1");
    req.organizationId = org; req.userId = userId; req.user = { userId, role, organizationId: org };
    next();
  });
  app.use("/api/integrations", integrationsRoutes);
  const server = app.listen(0);
  const port = (server.address() as any).port;
  const call = async (method: string, p: string, role: string, user = "u1") => {
    const r = await fetch(`http://127.0.0.1:${port}/api/integrations${p}`, {
      method, headers: { "x-role": role, "x-user": user, "Content-Type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify({ dry: true }),
    });
    return r.status;
  };

  const guarded: Array<[string, string]> = [
    ["PUT", "/alterdata/settings"], ["POST", "/alterdata/sync"], ["POST", "/alterdata/resync"],
    ["POST", "/alterdata/backfill-closings"], ["POST", "/alterdata/day-xray"], ["POST", "/alterdata/orphan-filiais"],
    ["POST", "/alterdata/filial-timeline"], ["POST", "/alterdata/probe"], ["GET", "/alterdata/runs"],
    ["GET", "/alterdata/runs/xyz"], ["POST", "/alterdata/promote?dry=1"], ["POST", "/alterdata/lgpd-approvals"],
    ["POST", "/alterdata/test-token"], ["GET", "/alterdata/revenue-bridge"],
  ];
  try {
    const agentOpen: string[] = [];
    const managerOpen: string[] = [];
    for (const [m, p] of guarded) {
      if ((await call(m, p, "agent")) !== 403) agentOpen.push(`${m} ${p}`);
      if ((await call(m, p, "admin", "gerente")) !== 403) managerOpen.push(`${m} ${p}`);
    }
    check("atendente leva 403 em todas as ações/diagnósticos", agentOpen.length === 0, agentOpen.join(", "));
    check("admin restrito a uma loja leva 403", managerOpen.length === 0, managerOpen.join(", "));

    check("dono passa (runs)", (await call("GET", "/alterdata/runs", "owner")) === 200);
    check("dono passa (promote dry-run)", (await call("POST", "/alterdata/promote?dry=1", "owner")) === 200);
    check("admin sem loja atribuída passa (runs)", (await call("GET", "/alterdata/runs", "admin", "coadmin")) === 200);

    check("status segue aberto para atendente", (await call("GET", "/alterdata/status", "agent")) === 200);
    check("última sincronização segue aberta para atendente", (await call("GET", "/alterdata/last-sync", "agent")) === 200);

    check("auditoria da ponte (GET) continua para o dono", (await call("GET", "/alterdata/revenue-bridge", "owner")) === 200);
    check("liga/desliga da ponte por /alterdata (cópia sem trava) removido", (await call("PUT", "/alterdata/revenue-bridge", "owner")) === 404);
  } finally {
    server.close();
  }

  const retailops = fs.readFileSync(path.join(process.cwd(), "src/server/routes/retailops.ts"), "utf8");
  check("/sellers/next-matricula removida do servidor", !retailops.includes('"/sellers/next-matricula"'));
  check("ponte de faturamento da tela (retailops) continua com trava", /router\.put\("\/revenue-bridge", requireNetworkScope/.test(retailops));
}

main()
  .catch((e) => { check("execução sem exceção", false, String(e?.stack || e)); })
  .finally(() => {
    for (const r of results) console.log(`${r.ok ? "✓" : "✗"} ${r.name}${r.ok || !r.detail ? "" : `\n    ${r.detail}`}`);
    console.log(`\n${results.length - failures}/${results.length} passaram`);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* noop */ }
    process.exit(failures ? 1 : 0);
  });
