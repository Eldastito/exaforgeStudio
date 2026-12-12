/**
 * Retail Ops — API (ADR-083). Montada em /api/retailops, gated pelo módulo
 * `retail` (ModuleService.MODULE_BY_ROUTE["retailops"]). Fase A: cadastro de
 * lojas. Fases seguintes acrescentam cotas, fechamentos, tarefas, etc.
 */
import { StoreSignalScopeService } from "../StoreSignalScopeService.js";
import { Router } from "express";
import db from "../db.js";
import multer from "multer";
import sharp from "sharp";
import fs from "fs";
import path from "path";
import { randomUUID } from "node:crypto";
import { AuthRequest, requireRole } from "../middleware/auth.js";
import { todaySP } from "../spDate.js";

/**
 * Rota de REDE (comissão de todos os vendedores, nomes de pessoas, chaves de resumo/política): exige owner/admin E escopo de
 * rede. O gerente de loja é modelado como "admin" COM loja atribuída (ADR-173) — `requireRole` sozinho não o barra e ele
 * enxergaria/alteraria a rede inteira. Owner e admin SEM atribuição (co-admin) passam; admin lotado em loja leva 403.
 */
const requireNetworkScope = (req: AuthRequest, res: any, next: any): any => {
  const role = req.user?.role || "";
  if (!["owner", "admin"].includes(role)) return res.status(403).json({ error: "Forbidden" });
  if (!req.organizationId) return res.status(401).json({ error: "Unauthorized" });
  const scope = RetailStoreScopeService.allowed(req.organizationId, req.user?.userId || "", role);
  if (!scope.unrestricted) return res.status(403).json({ error: "Esta área é da rede inteira; sua conta está restrita às suas lojas." });
  next();
};
// ── Trava POR LOJA nas rotas de escrita (ADR-173) ───────────────────────────────────────────────────────────────
// O gerente é "admin" COM loja atribuída: `requireRole` o deixa passar em qualquer loja. Aqui o servidor confere se a
// loja da AÇÃO está no escopo dele. Dono e admin sem loja (co-admin) passam; restrito que não permite identificar a
// loja da ação leva 403 (nunca "na dúvida, libera").
const scopeOf = (req: AuthRequest) => RetailStoreScopeService.allowed(req.organizationId || "", req.user?.userId || "", req.user?.role || "");
const storeAllowed = (req: AuthRequest, storeId: unknown): boolean => {
  const scope = scopeOf(req);
  return scope.unrestricted || (typeof storeId === "string" && storeId !== "" && scope.storeIds.includes(storeId));
};
type StoreResolver = (req: AuthRequest, orgId: string) => unknown[];
const requireStoreAccess = (resolve: StoreResolver, mode: "all" | "any" = "all") => (req: AuthRequest, res: any, next: any): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  let ids: string[] = [];
  try { ids = resolve(req, orgId).filter((v): v is string => typeof v === "string" && v !== ""); } catch { ids = []; }
  // Isolamento entre organizações (vale p/ qualquer papel): loja citada que não é desta org não existe pra ela.
  const inOrg = db.prepare(`SELECT 1 FROM retail_stores WHERE organization_id = ? AND id = ?`);
  if (ids.some((id) => !inOrg.get(orgId, id))) return res.status(404).json({ error: "store_not_found" });
  const scope = scopeOf(req);
  if (scope.unrestricted) return next();
  if (!ids.length) return res.status(403).json({ error: "Não foi possível identificar a loja desta ação; sua conta está restrita às suas lojas." });
  const ok = mode === "any" ? ids.some((id) => scope.storeIds.includes(id)) : ids.every((id) => scope.storeIds.includes(id));
  if (!ok) return res.status(403).json({ error: "Esta loja não está entre as suas lojas." });
  next();
};
const inBody = (k = "storeId"): StoreResolver => (req) => [(req.body as any)?.[k] == null ? null : String((req.body as any)[k])];
const inParam = (k: string): StoreResolver => (req) => [req.params[k]];
const inQuery = (k = "storeId"): StoreResolver => (req) => [req.query[k] == null ? null : String(req.query[k])];
/**
 * LEITURA do gerente de loja (admin COM loja): `requireStoreAccess` barra a loja de OUTRO; as listas que somam a rede
 * inteira são filtradas aqui — dono e admin sem loja (irrestritos) passam intactos (`null` = sem restrição).
 */
const restrictIds = (req: AuthRequest): string[] | null => { const sc = scopeOf(req); return sc.unrestricted ? null : sc.storeIds; };

// ── Comissão da PRÓPRIA loja (decisão do dono, 04/10): o gerente de loja LÊ o plano/propostas da loja dele e PROPÕE
// mudanças; só o dono (rede inteira) confirma — `confirm`, `import`, `archive-live` e PUT do plano seguem requireNetworkScope.
const requireOwnerAdmin = (req: AuthRequest, res: any, next: any): any => {
  if (!["owner", "admin"].includes(String(req.user?.role || ""))) return res.status(403).json({ error: "Forbidden" });
  if (!req.organizationId) return res.status(401).json({ error: "Unauthorized" });
  next();
};
/** Resolve a loja do pedido para o gerente restrito: só as dele; com uma só, ela é forçada. Irrestrito → `{ unrestricted }`. */
const commissionStoreFor = (req: AuthRequest, given: unknown): { ok: true; storeId: string | null } | { ok: false; error: string } => {
  const sc = scopeOf(req);
  const g = typeof given === "string" && given ? given : null;
  if (sc.unrestricted) return { ok: true, storeId: g };
  if (g) return sc.storeIds.includes(g) ? { ok: true, storeId: g } : { ok: false, error: "Esta loja não está entre as suas lojas." };
  if (sc.storeIds.length === 1) return { ok: true, storeId: sc.storeIds[0] };
  return { ok: false, error: "Escolha a loja." };
};
/**
 * Rotas do PDV pela FILIAL (`?store=<código>`): o gerente de loja só lê a(s) filial(is) da(s) loja(s) dele. Com uma só
 * filial, ela é forçada (o "todas as lojas" vira a loja dele); com várias, exige escolher. Dono/co-admin passam intactos.
 */
const scopeFilial = (req: AuthRequest, res: any, next: any): any => {
  const sc = scopeOf(req);
  if (sc.unrestricted) return next();
  const codes = sc.storeCodes;
  if (!codes.length) return res.status(403).json({ error: "A sua loja ainda não tem código de filial; peça ao dono para cadastrar." });
  const given = String(req.query.store || "").trim();
  if (given) return codes.includes(given) ? next() : res.status(403).json({ error: "Esta loja não está entre as suas lojas." });
  if (codes.length === 1) { (req.query as any).store = codes[0]; return next(); }
  return res.status(403).json({ error: "Escolha a loja (store=<filial>)." });
};
/** Sinais retail da(s) loja(s) do gerente (`source_entity_type='retail_store'`) — o resto do feed da rede NÃO é dele. */
const mySignalIds = (orgId: string, ids: string[]): Set<string> => {
  if (!ids.length) return new Set();
  const rows = db.prepare(`SELECT id FROM business_signals WHERE organization_id = ? AND source_entity_type = 'retail_store' AND source_entity_id IN (${ids.map(() => "?").join(",")})`).all(orgId, ...ids) as any[];
  return new Set(rows.map((r) => r.id));
};
const keepMine = <T,>(req: AuthRequest, rows: T[], pick: (r: T) => unknown): T[] => {
  const ids = restrictIds(req);
  return ids ? rows.filter((r) => { const v = pick(r); return typeof v === "string" && ids.includes(v); }) : rows;
};
const lookupStore = (sql: string, ...cols: string[]): StoreResolver => (req, orgId) => {
  const row = db.prepare(sql).get(orgId, String(req.params.id ?? req.params.rid ?? "")) as any;
  return row ? cols.map((c) => row[c]) : [];
};
const ofClosing = lookupStore(`SELECT store_id FROM retail_daily_closings WHERE organization_id = ? AND id = ?`, "store_id");
const ofTransfer = lookupStore(`SELECT origin_store_id, dest_store_id FROM retail_stock_transfers WHERE organization_id = ? AND id = ?`, "origin_store_id", "dest_store_id");
const ofResponsible = lookupStore(`SELECT store_id FROM retail_store_responsibles WHERE organization_id = ? AND id = ?`, "store_id");
const ofAlert = lookupStore(`SELECT store_id FROM retail_stock_alerts WHERE organization_id = ? AND id = ?`, "store_id");
const ofReceipt = lookupStore(`SELECT store_id FROM retail_goods_receipts WHERE organization_id = ? AND id = ?`, "store_id");
const ofBoletaEvent = lookupStore(`SELECT store_id FROM retail_boleta_events WHERE organization_id = ? AND id = ?`, "store_id");
const ofTransferBody: StoreResolver = (req) => [(req.body as any)?.originStoreId, (req.body as any)?.destStoreId].map((v) => (v == null ? null : String(v)));

/** O gerente (admin COM loja) só aprova/rejeita/altera fechamento APROVADO se o DONO permitir (`retail_manager_can_approve`). */
const managerMayApprove = (orgId: string): boolean => {
  try { return Number((db.prepare(`SELECT retail_manager_can_approve AS v FROM organization_settings WHERE organization_id = ?`).get(orgId) as any)?.v || 0) === 1; }
  catch { return false; }
};
const requireApprovalRight = (req: AuthRequest, res: any, next: any): any => {
  if (!req.organizationId) return res.status(401).json({ error: "Unauthorized" });
  if (scopeOf(req).unrestricted || managerMayApprove(req.organizationId)) return next();
  res.status(403).json({ error: "A aprovação do fechamento é do dono. Ele pode liberar isso para os gerentes." });
};
/** Fechamento já APROVADO: o gerente sem permissão do dono não reescreve (senão burlaria a aprovação). */
const blockEditApproved = (req: AuthRequest, res: any, next: any): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  if (scopeOf(req).unrestricted || managerMayApprove(orgId)) return next();
  const c = db.prepare(`SELECT status FROM retail_daily_closings WHERE organization_id = ? AND id = ?`).get(orgId, String(req.params.id || "")) as any;
  if (c?.status === "approved") return res.status(403).json({ error: "Fechamento já aprovado pelo dono; só o dono altera." });
  next();
};
import { RetailStoreService } from "../RetailStoreService.js";
import { RetailStoreCostService, FIXED_COST_CATEGORIES, VARIABLE_COST_CATEGORIES } from "../RetailStoreCostService.js";
import { RetailQuotaService, RetailClosingService, RetailTaskService, RetailResponsibleService } from "../RetailOpsService.js";
import { RetailBoletaService } from "../RetailBoletaService.js";
import { BusinessTimeService } from "../BusinessTimeService.js";
import { RetailSellerDirectoryService } from "../RetailSellerDirectoryService.js";
import { RetailSellerIdentityService, normalizeAlias } from "../RetailSellerIdentityService.js";
import { RetailSellerCodeReleaseService } from "../RetailSellerCodeReleaseService.js";
import { RetailSellerCodeAuditService } from "../RetailSellerCodeAuditService.js";
import { RetailSellerCodeBirthService } from "../RetailSellerCodeBirthService.js";
import { RetailSellerCodeProposalService } from "../RetailSellerCodeProposalService.js";
import { RetailClosingTeamService } from "../RetailClosingTeamService.js";
import { RetailSellerLinkageAuditService } from "../RetailSellerLinkageAuditService.js";
import { RetailFilialCodeAuditService } from "../RetailFilialCodeAuditService.js";
import { RetailFilialRemapService } from "../RetailFilialRemapService.js";
import { RetailPosFeeService } from "../RetailPosFeeService.js";
import { RetailPdvCatalogResolver } from "../RetailPdvCatalogResolver.js";
import { RetailAnalyticsCache } from "../RetailAnalyticsCache.js";
import { RetailFeatureFlagService, type RetailFlagKey } from "../RetailFeatureFlagService.js";
import { RetailInventoryService } from "../RetailInventoryService.js";
import { RetailTransferService } from "../RetailTransferService.js";
import { RetailCommissionService } from "../RetailCommissionService.js";
import { RetailCommissionRaceService } from "../RetailCommissionRaceService.js";
import { RetailAfternoonBriefService } from "../RetailAfternoonBriefService.js";
import { RetailMonthlyGoalService } from "../RetailMonthlyGoalService.js";
import { RetailExceptionSignalService } from "../RetailExceptionSignalService.js";
import { RetailDayBriefService, DEFAULT_NIGHT_TIME } from "../RetailDayBriefService.js";
import { RetailSellerDuplicateService } from "../RetailSellerDuplicateService.js";
import { NegativeStockDiagnosisService } from "../NegativeStockDiagnosisService.js";
import { RetailReplenishmentStrategyService } from "../RetailReplenishmentStrategyService.js";
import { BusinessArchetypeService } from "../BusinessArchetypeService.js";
import { ArchetypeInterviewService } from "../ArchetypeInterviewService.js";
import { RetailCommissionImportService } from "../RetailCommissionImportService.js";
import { RetailCommissionPolicyService } from "../RetailCommissionPolicyService.js";
import { SellerGoalStreakService } from "../SellerGoalStreakService.js";
import { RetailSellerAbsenceService } from "../RetailSellerAbsenceService.js";
import { RetailScheduleTemplateService } from "../RetailScheduleTemplateService.js";
import { RetailScheduleImportService } from "../RetailScheduleImportService.js";
import { RetailMonthWeeksService } from "../RetailMonthWeeksService.js";
import { RetailCardAcquirerService } from "../RetailCardAcquirerService.js";
import { RetailCardReceivableService } from "../RetailCardReceivableService.js";
import { RetailPdvCustomerService } from "../RetailPdvCustomerService.js";
import { RetailStockPolicyService } from "../RetailStockPolicyService.js";
import { RetailStoreScopeService } from "../RetailStoreScopeService.js";
import { ManagerSolutionService } from "../ManagerSolutionService.js";
import { ManagerSolutionRetrievalService } from "../ManagerSolutionRetrievalService.js";
import { RetailSellerSalesService } from "../RetailSellerSalesService.js";
import { RetailDashboardService } from "../RetailDashboardService.js";
import { RetailMonthCheckService } from "../RetailMonthCheckService.js";
import { RetailCashDepositService } from "../RetailCashDepositService.js";
import { RetailActivationService } from "../RetailActivationService.js";
import { RetailImpactService } from "../RetailImpactService.js";
import { RetailStockModeService } from "../RetailStockModeService.js";
import { RetailGraduationService } from "../RetailGraduationService.js";
import { RetailAdoptionService } from "../RetailAdoptionService.js";
import { RetailDiagnosticService } from "../RetailDiagnosticService.js";
import { RetailMoneyAuditService } from "../RetailMoneyAuditService.js";
import { officialSaleSourceOf } from "../RetailSalesPolicy.js";
import { logAuthEvent } from "../auditLog.js";
import { RetailReconciliationService } from "../RetailReconciliationService.js";
import { RetailPdvSaleLinesService } from "../RetailPdvSaleLinesService.js";
import { RetailScanService } from "../RetailScanService.js";
import { RetailReceivingService } from "../RetailReceivingService.js";
import { RetailRevenueBridgeService } from "../RetailRevenueBridgeService.js";
import { RetailPatternMemoryService } from "../RetailPatternMemoryService.js";
import { RetailOnlineReserveService } from "../RetailOnlineReserveService.js";
import { StorePickupService } from "../StorePickupService.js";
import { StorePickupQueueService } from "../StorePickupQueueService.js";
import { RetailOpsSignalPublisher } from "../RetailOpsSignalPublisher.js";
import { RetailRadarService } from "../RetailRadarService.js";
import { RetailForecastService } from "../RetailForecastService.js";
import { SellerRecommendationService } from "../SellerRecommendationService.js";
import { SellerPlanTaskService } from "../SellerPlanTaskService.js";
import { ImpactPrioritizationService } from "../ImpactPrioritizationService.js";
import { BusinessSignalService } from "../BusinessSignalService.js";
import { DecisionActionService } from "../DecisionActionService.js";
import { isAIConfigured, extractDepositFromImage } from "../llm.js";
import { RetailPricingService } from "../RetailPricingService.js";

const router = Router();

const csvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const today = (req: AuthRequest) => String(req.query.date || todaySP());

/**
 * Envelope de erro das telas analíticas (PDR TOULON, Fatia 4C / PERF-006/007).
 * A tela precisa DISTINGUIR timeout (retryável) de erro do servidor de "lista
 * vazia" — nunca traduzir falha HTTP em "nenhuma loja com dados" (AC-13/14).
 * `SQLITE_BUSY`/`SQLITE_LOCKED` (contenção além do busy_timeout) é o timeout
 * REAL de uma consulta síncrona → 503 `analytics_timeout` retryável; qualquer
 * outra exceção → 500 `analytics_error` não-retryável. Sempre com correlationId.
 */
function analyticsError(res: any, err: any): any {
  const correlationId = randomUUID();
  const code = String(err?.code || "");
  const isBusy = code === "SQLITE_BUSY" || code === "SQLITE_LOCKED" || code.startsWith("SQLITE_BUSY");
  if (isBusy) {
    return res.status(503).json({
      error: "analytics_timeout",
      message: "A consulta excedeu o tempo esperado.",
      correlationId,
      retryable: true,
    });
  }
  // Loga o detalhe no servidor (correlacionável); NÃO vaza a mensagem crua.
  try { console.error(`[retail-analytics] ${correlationId}`, err?.message || err); } catch { /* noop */ }
  return res.status(500).json({
    error: "analytics_error",
    message: "Não foi possível calcular agora. Tente novamente.",
    correlationId,
    retryable: false,
  });
}

/**
 * Serve uma leitura analítica com cache curto por (org, chave) — PERF-005.
 * Miss → computa, guarda e devolve; erro → envelope distinto (PERF-006/007).
 */
function analyticsCached(res: any, orgId: string, key: string, compute: () => any): any {
  const cached = RetailAnalyticsCache.get(orgId, key);
  if (cached !== undefined) return res.json(cached);
  try {
    const value = compute();
    RetailAnalyticsCache.set(orgId, key, value);
    return res.json(value);
  } catch (e: any) {
    return analyticsError(res, e);
  }
}

// --- Ponte Fechamento → Faturamento (opt-in): estado + liga/desliga ---
// Quando ligada, os fechamentos de loja aprovados/conciliados viram entrada de
// caixa/receita — o Diretor IA / Pareto / DRE passam a enxergar o faturamento.
router.get("/revenue-bridge", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ enabled: RetailRevenueBridgeService.isEnabled(orgId) });
});

router.put("/revenue-bridge", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const enabled = RetailRevenueBridgeService.setEnabled(orgId, !!req.body?.enabled);
  res.json({ ok: true, enabled });
});

// Fase 4 (Toulon): FONTE OFICIAL da venda da loja para meta e comissão.
// 'system' (padrão) = caixa da AlterData primeiro; 'folha' = o informado no
// fechamento manda. Não muda faturamento/DRE. Só dono/admin.
router.get("/official-sale-source", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ source: officialSaleSourceOf(orgId) });
});

router.put("/official-sale-source", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const source = String(req.body?.source || "");
  if (source !== "system" && source !== "folha") return res.status(400).json({ error: "source deve ser 'system' ou 'folha'" });
  db.prepare(`UPDATE organization_settings SET retail_official_sale_source = ? WHERE organization_id = ?`).run(source, orgId);
  try { logAuthEvent(orgId, req.user?.userId || "system", "official_sale_source", "RETAIL_OFFICIAL_SALE_SOURCE_SET", { source }); } catch { /* noop */ }
  res.json({ ok: true, source: officialSaleSourceOf(orgId) });
});

// --- Memória de Padrões do Varejo (ADR-142 Fatia 1): estado + lista + passe ---
router.get("/patterns", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({
    enabled: RetailPatternMemoryService.isEnabled(orgId),
    // Padrões aprendidos são da REDE (evidência de várias lojas): o gerente de loja não os recebe.
    patterns: restrictIds(req) ? [] : RetailPatternMemoryService.list(orgId, { status: req.query.status ? String(req.query.status) : undefined }),
    typeStats: restrictIds(req) ? [] : RetailPatternMemoryService.allTypeStats(orgId),
  });
});

// Desfecho de uma ação sobre um padrão (fecha o loop — ADR-142 Fatia 3).
router.post("/patterns/:id/outcome", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const r = RetailPatternMemoryService.recordOutcome(orgId, req.params.id, { outcome: req.body?.outcome, realizedImpact: req.body?.realizedImpact, note: req.body?.note }, (req as any).userId);
  if (!r.ok) return res.status(400).json(r);
  res.json({ ...r, patterns: RetailPatternMemoryService.list(orgId), typeStats: RetailPatternMemoryService.allTypeStats(orgId) });
});

// Analisa as operações e publica sinais p/ o Pareto/Diretor IA (ADR-136).
router.post("/signals/refresh", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ ok: true, ...RetailOpsSignalPublisher.run(orgId, { asOf: req.body?.asOf }) });
});

// ADR-204 F3.3 — RADAR CONTEXTUAL: o que merece atenção no dia FECHADO (técnico × negócio × oportunidade). Dado da REDE
// inteira → só dono/admin sem trava de loja. `GET /radar` é só leitura (não publica); `POST /radar/scan` publica em
// `business_signals` (só com o radar ligado); `PUT /radar/enabled` liga/desliga (opt-in, default off).
router.get("/radar", requireNetworkScope, (req: AuthRequest, res): any => {
  const asOf = typeof req.query?.asOf === "string" ? req.query.asOf : undefined;
  res.json({ enabled: RetailRadarService.isEnabled(req.organizationId!), ...RetailRadarService.scan(req.organizationId!, { asOf, publish: false }) });
});
router.post("/radar/scan", requireNetworkScope, (req: AuthRequest, res): any => {
  res.json({ ok: true, ...RetailRadarService.scan(req.organizationId!, { asOf: req.body?.asOf, publish: true }) });
});
router.put("/radar/enabled", requireNetworkScope, (req: AuthRequest, res): any => {
  res.json({ ok: true, enabled: RetailRadarService.setEnabled(req.organizationId!, !!req.body?.enabled) });
});

// ADR-204 F3.4 — PREVISÃO DO MÊS por loja (faixa, chance de bater a meta, quanto falta). Só leitura; a meta oficial nunca é
// alterada. Tem dinheiro e dado da REDE → dono/admin sem trava de loja. Base: fechamentos por dia (a hora do PDV não entra).
router.get("/forecast", requireNetworkScope, (req: AuthRequest, res): any => {
  const q = req.query || {};
  res.json(RetailForecastService.forecast(req.organizationId!, { asOf: typeof q.asOf === "string" ? q.asOf : undefined, month: typeof q.month === "string" ? q.month : undefined }));
});

// ADR-204 F3.5 — "POR QUE provavelmente" + PLANO DE 14 DIAS do vendedor (recomendação; read-only). Tem R$ e nomeia a pessoa:
// dono/admin; o gerente de loja só vê gente da PRÓPRIA loja. Criar tarefas do plano é decisão de uma pessoa (POST abaixo).
const sellerPlanScope = (req: AuthRequest, res: any, sellerId: string, date: string): boolean => {
  const ids = restrictIds(req);
  if (!ids) return true;
  const place = RetailSellerIdentityService.storeOn(req.organizationId!, sellerId, date);
  if (place && ids.includes(place.storeId)) return true;
  res.status(403).json({ error: "seller_out_of_scope" });
  return false;
};
// ADR-204 F3.6b — objetivo da REDE ("+10% no mês") dividido por loja. Plano = leitura; tarefas só por PESSOA (dono/admin), nas lojas que ele alcança.
router.get("/network-objective", requireOwnerAdmin, async (req: AuthRequest, res): Promise<any> => {
  try {
    const { NetworkObjectiveService } = await import("../NetworkObjectiveService.js");
    const out = NetworkObjectiveService.plan(req.organizationId!, { pct: req.query.pct, month: /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.month || "")) ? String(req.query.month) : undefined }, { storeIds: restrictIds(req) });
    res.status(out.ok ? 200 : 400).json(out);
  } catch (e: any) { res.status(400).json({ ok: false, error: e.message }); }
});
router.post("/network-objective/tasks", requireOwnerAdmin, async (req: AuthRequest, res): Promise<any> => {
  try {
    const { NetworkObjectiveService } = await import("../NetworkObjectiveService.js");
    const out = NetworkObjectiveService.createTasks(req.organizationId!, { pct: req.body?.pct, month: /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.body?.month || "")) ? String(req.body.month) : undefined, storeIds: req.body?.storeIds, assignedTo: req.body?.assignedTo }, req.user?.userId, { allowedStoreIds: restrictIds(req) });
    res.status(out.ok ? 200 : 400).json(out);
  } catch (e: any) { res.status(400).json({ ok: false, error: e.message }); }
});
router.get("/seller-plan/:sellerId", requireOwnerAdmin, (req: AuthRequest, res): any => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || "")) ? String(req.query.date) : todaySP();
  if (!sellerPlanScope(req, res, String(req.params.sellerId), date)) return;
  try {
    const r = SellerRecommendationService.recommend(req.organizationId!, String(req.params.sellerId), date);
    if (!r.found) return res.status(404).json({ error: r.error });
    res.json(r);
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});
router.post("/seller-plan/:sellerId/tasks", requireOwnerAdmin, (req: AuthRequest, res): any => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.date || "")) ? String(req.body.date) : todaySP();
  if (!sellerPlanScope(req, res, String(req.params.sellerId), date)) return;
  try {
    const out = SellerPlanTaskService.create(req.organizationId!, { sellerId: String(req.params.sellerId), refDate: date, itemKeys: req.body?.items, assignedTo: req.body?.assignedTo }, req.user?.userId);
    if (!out.ok) return res.status(400).json(out);
    res.json(out);
  } catch (e: any) { res.status(400).json({ ok: false, error: e.message }); }
});

// Insights consolidados da loja: prioridades (o que atacar), padrões aprendidos
// e sinais abertos por severidade. Só leitura — reusa o Pareto e a memória.
router.get("/insights", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const storeId = req.query.storeId ? String(req.query.storeId) : null;
  // Filtro por loja: sinais retail carregam source_entity_type='retail_store' +
  // source_entity_id=<storeId>. IDs desses sinais entram numa `signalWhitelist`
  // pra prioritize considerar só eles quando o dono foca uma loja.
  let signalWhitelist: Set<string> | null = null;
  const mineInsights = restrictIds(req);
  if (mineInsights && storeId && !mineInsights.includes(storeId)) return res.status(403).json({ error: "store_out_of_scope" });
  // Gerente de loja: só os sinais das lojas dele (antes via o feed da REDE inteira: "166 risco" de outras lojas).
  if (mineInsights && !storeId) signalWhitelist = mySignalIds(orgId, mineInsights);
  if (storeId) {
    const rows = db.prepare(
      `SELECT id FROM business_signals
        WHERE organization_id = ? AND status = 'open'
          AND source_entity_type = 'retail_store' AND source_entity_id = ?`
    ).all(orgId, storeId) as any[];
    signalWhitelist = new Set(rows.map((r) => r.id));
  }
  const allPriorities = ImpactPrioritizationService.prioritize(orgId, { globalLimit: 32 })?.global || [];
  const priorities = signalWhitelist ? allPriorities.filter((p: any) => signalWhitelist!.has(p.signalId)).slice(0, 8) : allPriorities.slice(0, 8);
  // Padrões aprendidos são da REDE (evidência de várias lojas): o gerente de loja não os recebe.
  const patterns = mineInsights ? [] : RetailPatternMemoryService.list(orgId, { status: "validated" });
  const open = BusinessSignalService.list(orgId, { status: "open" });
  const openFiltered = signalWhitelist ? open.filter((s: any) => signalWhitelist!.has(s.id)) : open;
  const bySeverity: Record<string, number> = { critical: 0, risk: 0, attention: 0, info: 0 };
  for (const s of openFiltered) bySeverity[s.severity] = (bySeverity[s.severity] || 0) + 1;
  res.json({ priorities, patterns, openCount: openFiltered.length, bySeverity, storeId });
});

/**
 * Header do "Insights" — grandes números da REDE do dia + top/bottom 3 lojas.
 * Reusa `RetailDashboardService.daily` pros números macro e calcula o ranking
 * de lojas por desvio de cota no dia (top ganhando, bottom mais atrás).
 * Zero storeId = rede toda; com storeId, devolve só os números daquela loja.
 */
router.get("/insights/header", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const date = String(req.query.date || today(req)).slice(0, 10);
  const storeId = req.query.storeId ? String(req.query.storeId) : null;
  // Gerente de loja (admin COM loja atribuída, ADR-173): vê só a(s) loja(s) dele — antes via a REDE inteira.
  const scope = RetailStoreScopeService.allowed(orgId, req.user?.userId, req.user?.role);
  if (storeId && !scope.unrestricted && !scope.storeIds.includes(storeId)) return res.status(403).json({ error: "store_out_of_scope" });
  const restrict = scope.unrestricted ? undefined : scope.storeIds;
  // Com storeId, os quatro cards passam a ser DA LOJA (antes o filtro só
  // trocava o título e os números seguiam da rede — os cards contradiziam
  // o ranking da mesma tela).
  const daily = RetailDashboardService.daily(orgId, date, storeId, restrict);
  // Ranking de lojas do dia (só loja com fechamento não-rejeitado e com cota).
  const rows = db.prepare(
    `SELECT c.store_id, s.name AS store_name, c.informed_total AS realized,
            COALESCE(q.quota_amount, 0) AS quota
       FROM retail_daily_closings c
       JOIN retail_stores s ON s.id = c.store_id AND s.organization_id = c.organization_id
  LEFT JOIN retail_store_quotas q ON q.organization_id = c.organization_id AND q.store_id = c.store_id AND q.quota_date = c.closing_date
      WHERE c.organization_id = ? AND c.closing_date = ? AND c.status != 'rejected'${storeId ? " AND c.store_id = ?" : ""}`
  ).all(...(storeId ? [orgId, date, storeId] : [orgId, date])) as any[];
  const inScope = restrict ? new Set(restrict) : null;
  const scored = rows
    .filter((r) => !inScope || inScope.has(r.store_id))
    // Fechamento de valor 0 = aguardando a folha: fora do ranking (senão virava "-100%" falso).
    .filter((r) => Number(r.quota) > 0 && Number(r.realized) > 0)
    .map((r) => ({
      storeId: r.store_id, storeName: r.store_name,
      realized: Number(r.realized) || 0, quota: Number(r.quota) || 0,
      variancePercent: Math.round(((Number(r.realized) / Number(r.quota)) - 1) * 1000) / 10, // 1 casa
    }))
    .sort((a, b) => b.variancePercent - a.variancePercent);
  const top3 = scored.slice(0, 3);
  // Sem repetir no "Bottom" quem já está no "Top" (com poucas lojas a mesma aparecia nos dois).
  const bottom3 = scored.slice(Math.max(top3.length, scored.length - 3)).reverse();
  res.json({
    date, storeId, daily, scoped: !!restrict, ranking: { top3, bottom3, ranked: scored.length, total: daily.activeStores },
  });
});

/**
 * RANKING dos melhores vendedores da REDE (pedido da dona, 20/09/2026).
 * Padrão = MÊS corrente (do dia 1 até `date`); aceita `from`/`to` explícitos.
 * Dinheiro (§73) → role-gated owner/admin. Rede toda (sem filtro de loja): a
 * loja de cada vendedor sai no próprio item (a de maior venda no período).
 */
router.get("/insights/top-sellers", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const date = String(req.query.date || today(req)).slice(0, 10);
  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || "")) ? String(req.query.from) : `${date.slice(0, 7)}-01`;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || "")) ? String(req.query.to) : date;
  const limit = Math.min(20, Math.max(1, Number(req.query.limit) || 10));
  res.json({ from, to, sellers: RetailSellerSalesService.networkTopSellers(orgId, from, to, limit, restrictIds(req) ?? undefined) });
});

// Age a partir de um insight: propõe a AÇÃO recomendada do sinal (kernel C2).
// A política de aprovação decide se já nasce aprovada ou aguardando (nada
// executa sozinho). Retorna a ação criada.
router.post("/insights/act", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const signalId = String(req.body?.signalId || "");
  const sig = db.prepare("SELECT * FROM business_signals WHERE organization_id = ? AND id = ? AND status = 'open'").get(orgId, signalId) as any;
  if (!sig) return res.status(404).json({ error: "Sinal não encontrado ou já resolvido." });
  // Gerente preso a loja só age sobre sinal visível a ele (nunca de outra loja).
  if (StoreSignalScopeService.hiddenFor(orgId, req.user)?.has(String(sig.id))) return res.status(404).json({ error: "Sinal não encontrado ou já resolvido." });
  const action = ImpactPrioritizationService.actionFor(sig.signal_type);
  try {
    const proposed = DecisionActionService.propose(orgId, {
      signalId: sig.id, domain: sig.domain, actionType: action.actionType, title: action.label,
      description: `Ação a partir do sinal ${sig.signal_type}.`,
      expectedImpact: sig.impact_amount != null ? Number(sig.impact_amount) : null, impactUnit: sig.impact_unit || null,
      basis: sig.basis || "estimate", confidence: Number(sig.confidence) || 0.7, createdBy: (req as any).userId || "user",
    });
    // Fase 2: sugestão de transferência da IA vira uma transferência REAL (em
    // trânsito, baixa na origem), ligada ao sinal/ação, e o sinal é resolvido.
    // Falha aqui NÃO derruba a ação já proposta (fica só a recomendação).
    let transfer: any = null;
    if (action.actionType === "retail_transfer") {
      try { transfer = RetailTransferService.fromSignal(orgId, sig.id, req.user?.userId, proposed.id); }
      catch (e: any) { transfer = { error: e?.message || "não foi possível criar a transferência" }; }
    }
    res.status(201).json({ ok: true, action: proposed, transfer });
  } catch (e: any) {
    res.status(400).json({ ok: false, error: e?.message || "Falha ao criar a ação." });
  }
});

// Painel de ações do varejo (as criadas a partir de sinais da operação).
router.get("/insights/actions", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const mineActions = restrictIds(req); // gerente de loja: só as ações dos sinais da(s) loja(s) dele
  const actions = db.prepare(
    `SELECT a.id, a.title, a.domain, a.action_type, a.status, a.expected_impact, a.impact_unit, a.result_amount, a.created_at, a.approval_policy, a.approval_role
       FROM decision_actions a
       JOIN business_signals s ON s.id = a.signal_id
      WHERE a.organization_id = ? AND s.source_service IN ('RetailOpsSignalPublisher','RetailPatternMemoryService')${mineActions ? (mineActions.length ? ` AND s.source_entity_type = 'retail_store' AND s.source_entity_id IN (${mineActions.map(() => "?").join(",")})` : " AND 1 = 0") : ""}
      ORDER BY CASE a.status WHEN 'awaiting_approval' THEN 0 WHEN 'approved' THEN 1 WHEN 'done' THEN 2 ELSE 3 END, a.created_at DESC
      LIMIT 50`
  ).all(orgId, ...(mineActions || [])) as any[];
  res.json({ actions });
});

// --- Loja Virtual → PDV (ADR-143 Fase 0): reserva e-commerce + baixas pendentes ---
router.get("/online-reserve", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({
    enabled: RetailOnlineReserveService.isEnabled(orgId),
    onlineStoreId: RetailOnlineReserveService.getOnlineStoreId(orgId),
    defaultSellerUserId: RetailOnlineReserveService.getDefaultOnlineSeller(orgId),
    // Gerente de loja: sem a lista de usuários da empresa e só as reservas/baixas da(s) loja(s) dele.
    users: restrictIds(req) ? [] : db.prepare("SELECT id, name, email FROM users WHERE organization_id = ? AND global_status = 'active' ORDER BY name").all(orgId),
    reserves: keepMine(req, RetailOnlineReserveService.listReserves(orgId, req.query.storeId ? String(req.query.storeId) : undefined), (r: any) => r.store_id),
    pending: keepMine(req, RetailOnlineReserveService.listPending(orgId, { storeId: req.query.storeId ? String(req.query.storeId) : undefined }), (w: any) => w.store_id),
  });
});

// Vendedor padrão da loja online (comissão das vendas headless). "" = sem.
router.put("/online-reserve/default-seller", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ ok: true, defaultSellerUserId: RetailOnlineReserveService.setDefaultOnlineSeller(orgId, req.body?.userId || null) });
});

router.put("/online-reserve/flag", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const enabled = RetailOnlineReserveService.setEnabled(orgId, !!req.body?.enabled);
  // A filial da loja virtual pode ser definida junto (opcional).
  if (req.body?.onlineStoreId !== undefined) RetailOnlineReserveService.setOnlineStoreId(orgId, req.body.onlineStoreId || null);
  res.json({ ok: true, enabled, onlineStoreId: RetailOnlineReserveService.getOnlineStoreId(orgId) });
});

// --- Retirada na loja (ADR-207 F3) — o dono liga por empresa e por loja; só vale com a reserva online ligada ---
router.get("/pickup", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ settings: StorePickupService.settings(orgId), stores: StorePickupService.adminStores(orgId) });
});

router.put("/pickup/settings", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const b = req.body || {};
    res.json({ ok: true, settings: StorePickupService.setSettings(orgId, {
      enabled: b.enabled === undefined ? undefined : !!b.enabled,
      reserveMinutes: b.reserveMinutes === undefined ? undefined : Number(b.reserveMinutes),
      readyNotice: b.readyNotice === undefined ? undefined : !!b.readyNotice,
    }) });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.put("/pickup/store", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const b = req.body || {};
  if (!b.storeId) return res.status(400).json({ error: "storeId é obrigatório." });
  try { res.json({ ok: true, store: StorePickupService.setStore(orgId, String(b.storeId), !!b.enabled) }); }
  catch (e: any) { res.status(404).json({ error: e.message }); }
});

// Fila "separar agora" (ADR-207 F4): quem está na loja vê o que separar. Sem dinheiro. Gerente restrito só vê as lojas dele.
router.get("/pickup/queue", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const want = req.query.storeId ? String(req.query.storeId) : null;
  if (want && !storeAllowed(req, want)) return res.status(403).json({ error: "Esta loja não está entre as suas lojas." });
  const mine = restrictIds(req);
  const storeIds = want ? [want] : mine;
  res.json(StorePickupQueueService.queue(orgId, { storeIds, includeDone: req.query.includeDone === "1" }));
});

const ofPickupOrder = lookupStore(`SELECT pickup_store_id FROM orders WHERE organization_id = ? AND id = ?`, "pickup_store_id");
router.post("/pickup/orders/:id/advance", requireStoreAccess(ofPickupOrder), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const r = StorePickupQueueService.advance(orgId, String(req.params.id), String(req.body?.to || ""), (req as any).userId || req.user?.userId);
  if (r.ok === false) return res.status(r.error === "pedido_nao_encontrado" ? 404 : 409).json({ error: r.error });
  res.json(r);
});

// Define a reserva e-commerce de um produto/variante numa loja.
router.put("/online-reserve/item", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const b = req.body || {};
  if (!b.storeId || !b.productId) return res.status(400).json({ error: "storeId e productId são obrigatórios." });
  const r = RetailOnlineReserveService.setReserve(orgId, String(b.storeId), String(b.productId), b.variantId ?? null, Number(b.qty || 0), (req as any).userId);
  res.json({ ok: true, reserve: r, available: RetailOnlineReserveService.available(orgId, String(b.storeId), String(b.productId), b.variantId ?? null) });
});

// Remove a reserva de um produto/variante numa loja.
router.delete("/online-reserve/item", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const b = req.body || {};
  if (!b.storeId || !b.productId) return res.status(400).json({ error: "storeId e productId são obrigatórios." });
  res.json({ ok: true, ...RetailOnlineReserveService.removeReserve(orgId, String(b.storeId), String(b.productId), b.variantId ?? null, (req as any).userId) });
});

// Confirma a baixa (operador lançou no PDV) — por pedido ou por item.
router.post("/online-reserve/confirm", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const b = req.body || {};
  const r = b.orderId ? RetailOnlineReserveService.confirmByOrder(orgId, String(b.orderId), (req as any).userId)
          : b.id ? RetailOnlineReserveService.confirmItem(orgId, String(b.id), (req as any).userId)
          : null;
  if (!r) return res.status(400).json({ error: "Informe orderId ou id." });
  res.json({ ok: true, ...r, pending: RetailOnlineReserveService.listPending(orgId) });
});

router.put("/patterns/flag", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ ok: true, enabled: RetailPatternMemoryService.setEnabled(orgId, !!req.body?.enabled) });
});

router.post("/patterns/learn", requireNetworkScope, async (req: AuthRequest, res): Promise<any> => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const result = await RetailPatternMemoryService.learnPass(orgId, { asOf: req.body?.asOf });
    res.json({ ok: true, ...result, patterns: RetailPatternMemoryService.list(orgId) });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || "Falha ao rodar o aprendizado de padrões." });
  }
});

// --- Recebimento de mercadoria / pré-estoque (ADR-086) ---
router.get("/receiving", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ receipts: keepMine(req, RetailReceivingService.listReceipts(orgId, req.query.status ? String(req.query.status) : undefined), (r: any) => r.store_id) });
});

router.get("/receiving/:id", requireStoreAccess(ofReceipt), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const r = RetailReceivingService.getReceipt(orgId, req.params.id);
  if (!r) return res.status(404).json({ error: "receipt_not_found" });
  res.json(r);
});

router.post("/receiving", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.status(201).json(RetailReceivingService.createReceipt(orgId, req.body || {}, req.user?.userId));
});

router.post("/receiving/:id/scan", requireRole("owner", "admin"), requireStoreAccess(ofReceipt), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailReceivingService.scanItem(orgId, req.params.id, String(req.body?.ean || ""), Number(req.body?.qty || 1), req.user?.userId)); }
  catch (e: any) { res.status(e.message === "receipt_not_found" ? 404 : 400).json({ error: e.message }); }
});

router.post("/receiving/:id/confirm", requireRole("owner", "admin"), requireStoreAccess(ofReceipt), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailReceivingService.confirm(orgId, req.params.id, req.user?.userId)); }
  catch (e: any) { res.status(e.message === "receipt_not_found" ? 404 : 400).json({ error: e.message }); }
});

// --- Scan por código de barras (ADR-086, só-catálogo-próprio; zero token) ---
router.get("/scan/lookup", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(RetailScanService.lookupByEan(orgId, String(req.query.ean || "")));
});

router.post("/scan/receive", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    res.json(RetailScanService.scanReceive(orgId, String(req.body?.ean || ""), Number(req.body?.qty || 0), { storeId: req.body?.storeId }, req.user?.userId));
  } catch (e: any) {
    res.status(e.message === "store_required" ? 400 : 400).json({ error: e.message });
  }
});

// --- Conciliação de vendas: import do Fechamento de Caixa do Alterdata (Fase E) ---
// Painel do mês: fechamentos conciliados (informado × sistema) + divergências.
router.get("/reconciliation", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  res.json(RetailReconciliationService.report(orgId, month, String(req.query.onlyDivergent || "") === "1", restrictIds(req) ?? undefined));
});

router.post("/reconciliation/import", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  csvUpload.single("file")(req, res, (err: any) => {
    if (err) return res.status(400).json({ error: err.message || "Falha no upload." });
    const file = (req as any).file;
    const csv = file ? file.buffer.toString("utf-8") : String(req.body?.csv || "");
    if (!csv.trim()) return res.status(400).json({ error: "Envie o CSV (campo 'file' ou body.csv)." });
    try { res.json(RetailReconciliationService.importCaixaDiario(orgId, csv, { toleranceBRL: req.body?.toleranceBRL }, req.user?.userId)); }
    catch (e: any) { res.status(500).json({ error: e.message }); }
  });
});

// --- Diagnóstico de onboarding + motor de composição (ADR-084 D3/D6) ---
router.get("/diagnostic/questions", (_req: AuthRequest, res): any => {
  res.json({ questions: RetailDiagnosticService.questions() });
});

// Prévia (sem aplicar): respostas → recomendação de módulos/estoque/capacidades.
router.post("/diagnostic/recommend", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(RetailDiagnosticService.recommend(req.body || {}));
});

// Confirmação: aplica a recomendação (módulos + modo de estoque + ativação).
router.post("/diagnostic/apply", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const out = RetailDiagnosticService.apply(orgId, req.body || {}, req.user?.userId);
  // Se ativou o Retail Ops, captura o baseline do dia 0 (ADR-085).
  if (out.applied.retailActivated) { try { RetailImpactService.captureBaseline(orgId); } catch { /* best-effort */ } }
  res.json(out);
});

// --- Adoção / uso correto (ADR-085): onde ainda falta configurar ---
router.get("/adoption", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(RetailAdoptionService.status(orgId));
});

// Narrativa da IA de adoção (tom parceiro): orientação amigável do que falta.
router.get("/adoption/coach", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(RetailAdoptionService.coach(orgId));
});

// --- Modo de estoque / fonte da verdade (ADR-084 D4) ---
router.get("/stock-mode", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const stockMode = RetailStockModeService.status(orgId);
  res.json(restrictIds(req) ? { ...stockMode, stores: keepMine(req, stockMode.stores, (x: any) => x.storeId) } : stockMode);
});

router.post("/stock-mode", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json({ orgMode: RetailStockModeService.setOrgMode(orgId, String(req.body?.mode), req.user?.userId) }); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.post("/stock-mode/store/:storeId", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const mode = req.body?.mode === null || req.body?.mode === undefined ? null : String(req.body.mode);
  try { res.json({ storeId: req.params.storeId, override: RetailStockModeService.setStoreOverride(orgId, req.params.storeId, mode, req.user?.userId), resolved: RetailStockModeService.resolve(orgId, req.params.storeId) }); }
  catch (e: any) { res.status(e.message === "store_not_found" ? 404 : 400).json({ error: e.message }); }
});

// Graduação supervisor → nativo (ADR-084 D5): promove a loja e semeia o núcleo.
router.post("/stock-mode/graduate/:storeId", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailGraduationService.graduate(orgId, req.params.storeId, req.user?.userId)); }
  catch (e: any) { res.status(e.message === "store_not_found" ? 404 : 400).json({ error: e.message }); }
});

// --- Ativação opt-in do Retail Network Ops (ADR-084 D2) ---
router.get("/activation", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(RetailActivationService.status(orgId));
});

router.post("/activation/activate", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const out = RetailActivationService.activate(orgId, req.user?.userId);
  // Baseline do dia 0 (ADR-085): captura o "antes" no momento da ativação.
  try { RetailImpactService.captureBaseline(orgId); } catch { /* best-effort */ }
  res.json(out);
});

router.post("/activation/deactivate", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(RetailActivationService.deactivate(orgId, req.user?.userId));
});

const MEDIA_DIR = path.join(process.env.DATA_DIR || process.cwd(), "media");
const closingUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (/^image\/(png|jpe?g|webp)$/.test(file.mimetype)) return cb(null, true);
    cb(new Error("Formato de imagem não suportado (use PNG, JPG ou WEBP)."));
  },
});

// CHECKLIST VIVO de implantação (19/09/2026 — Guia de Implantação Varejo):
// derivado por query, read-only; a Central de Saúde mostra o que falta e onde
// resolver. Owner/admin: é o estado de CONFIGURAÇÃO da org inteira.
router.get("/setup-checklist", requireNetworkScope, async (req: AuthRequest, res): Promise<any> => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const { RetailSetupChecklistService } = await import("../RetailSetupChecklistService.js");
    res.json(RetailSetupChecklistService.checklist(orgId));
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// --- Lojas ---
router.get("/stores", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    // CRM-002: só as lojas que o usuário pode ver (owner/admin e sem-atribuição → todas).
    const all = RetailStoreService.list(orgId);
    res.json({ stores: RetailStoreScopeService.filterStores(orgId, req.user?.userId, req.user?.role, all) });
  }
  catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ESCOPO DE LOJA POR USUÁRIO (CRM-002/ADR-173). Config = owner/admin.
router.get("/store-scope/me", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(RetailStoreScopeService.allowed(orgId, req.user?.userId, req.user?.role));
});
router.get("/store-scope/:userId", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ storeIds: RetailStoreScopeService.forUser(orgId, req.params.userId) });
});
router.put("/store-scope/:userId", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const storeIds = Array.isArray(req.body?.storeIds) ? req.body.storeIds : [];
    res.json({ storeIds: RetailStoreScopeService.setForUser(orgId, req.params.userId, storeIds, req.user?.userId) });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.get("/stores/:id", requireStoreAccess(inParam("id")), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const store = RetailStoreService.get(orgId, req.params.id);
  if (!store) return res.status(404).json({ error: "store_not_found" });
  res.json(store);
});

// Mutações: só owner/admin da organização.
router.post("/stores", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  // P5: loja nova não nasce na fonte padrão sem ninguém escolher (soma dupla PDV + lançamento do gerente).
  if (!RetailStoreService.sellerSourceChoice(req.body?.sellerSource)) {
    return res.status(400).json({ error: "Escolha de onde vem a venda de cada vendedor desta loja: do caixa (PDV) ou do lançamento do gerente no fechamento.", code: "seller_source_required" });
  }
  try {
    const store = RetailStoreService.create(orgId, req.body || {}, req.user?.userId);
    res.status(201).json(store);
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.patch("/stores/:id", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const store = RetailStoreService.update(orgId, req.params.id, req.body || {}, req.user?.userId);
    if (!store) return res.status(404).json({ error: "store_not_found" });
    res.json(store);
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

// EXCLUIR loja duplicada: se existir outra loja com o MESMO código, o histórico
// (estoque, fechamentos, cotas…) é UNIFICADO nela antes de apagar.
router.delete("/stores/:id", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    res.json(RetailStoreService.remove(orgId, req.params.id, req.user?.userId));
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

// RESGATE dos órfãos de merges de loja feitos ANTES da correção (17/09/2026):
// escala/malote/cotas/vendas que ficaram apontando pro store_id apagado voltam
// pra loja sobrevivente. Sem body.apply = DRY-RUN (só relata); apply=true grava.
// Nunca apaga nada; idempotente; auditado no serviço. Só owner/admin, org-scoped.
router.post("/stores/rescue-merge-orphans", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    res.json(RetailStoreService.rescueMergeOrphans({ organizationId: orgId, apply: req.body?.apply === true }));
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

// --- Custos fixos + RESULTADO/LUCRO por loja ---
// Custos fixos cadastrados da loja (aluguel, luz, condomínio...) por categoria.
// SEC-F13 (FE3/RN-CG-06/§73): dinheiro absoluto é owner/admin — o GET é role-gated
// igual ao PUT abaixo (ler o custo é tão sensível quanto gravá-lo).
router.get("/stores/:id/costs", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  if (!RetailStoreService.get(orgId, req.params.id)) return res.status(404).json({ error: "store_not_found" });
  try { res.json({ costs: RetailStoreCostService.list(orgId, req.params.id), categories: FIXED_COST_CATEGORIES }); }
  catch (e: any) { res.status(500).json({ error: e.message }); }
});

// Salva os custos fixos da loja (só owner/admin). Body: { costs: { aluguel: 1200, ... } }.
router.put("/stores/:id/costs", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const costs = (req.body && req.body.costs) || {};
    res.json({ costs: RetailStoreCostService.setMany(orgId, req.params.id, costs) });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

// Custos VARIÁVEIS da loja (taxa cartão, imposto, embalagem etc.) — ADR-083 E5.
// Body salvo é {costs: {card_fee: {percent, fixedPerSale}, ...}}.
// SEC-F13: role-gated (dinheiro absoluto — §73), como o PUT abaixo.
router.get("/stores/:id/variable-costs", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  if (!RetailStoreService.get(orgId, req.params.id)) return res.status(404).json({ error: "store_not_found" });
  try { res.json({ costs: RetailStoreCostService.listVariable(orgId, req.params.id), categories: VARIABLE_COST_CATEGORIES }); }
  catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.put("/stores/:id/variable-costs", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const costs = (req.body && req.body.costs) || {};
    res.json({ costs: RetailStoreCostService.setManyVariable(orgId, req.params.id, costs) });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

// SAVE-001/003 (PDR TOULON, Fatia 1C) — config financeira COMPOSTA (margem +
// custos fixos + variáveis) num só GET/PUT atômico com versão otimista. A UI nova
// usa isto; os endpoints acima seguem para compatibilidade.
router.get("/stores/:id/financial-settings", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailStoreCostService.financialSettings(orgId, req.params.id)); }
  catch (e: any) { res.status(404).json({ error: e.message }); }
});

router.put("/stores/:id/financial-settings", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    res.json(RetailStoreCostService.saveFinancialSettings(orgId, req.params.id, req.body || {}, req.user?.userId));
  } catch (e: any) {
    if (e?.code === "VERSION_CONFLICT") return res.status(409).json({ error: "version_conflict", currentVersion: e.currentVersion });
    res.status(400).json({ error: e.message });
  }
});

// Resultado gerencial + ponto de equilíbrio de UMA loja no mês (?period=YYYY-MM).
// SEC-F13: lucro/margem absolutos são owner/admin (§73).
router.get("/stores/:id/result", requireOwnerAdmin, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  if (!storeAllowed(req, req.params.id)) return res.status(403).json({ error: "Esta loja não está entre as suas lojas." }); // gerente: só a dele (decisão do dono, 04/10)
  const period = String(req.query.period || "").slice(0, 7) || undefined;
  const key = `store-result:${req.params.id}:${period || "current"}`;
  const cached = RetailAnalyticsCache.get(orgId, key);
  if (cached !== undefined) return res.json(cached);
  try {
    const result = RetailStoreCostService.storeResult(orgId, req.params.id, period);
    if (!result) return res.status(404).json({ error: "store_not_found" });
    RetailAnalyticsCache.set(orgId, key, result);
    res.json(result);
  } catch (e: any) { return analyticsError(res, e); }
});

// Resultado de TODAS as lojas + totais da rede (?period=YYYY-MM). Hífen no path
// para não colidir com /stores/:id (senão :id capturaria "result").
// SEC-F13: lucro/margem da rede são owner/admin (§73).
router.get("/stores-result", requireOwnerAdmin, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const period = String(req.query.period || "").slice(0, 7) || undefined;
  // Gerente de loja (decisão do dono, 04/10): vê o resultado da PRÓPRIA loja; `totals` soma só as lojas dele.
  const mine = restrictIds(req);
  return analyticsCached(res, orgId, `stores-result:${period || "current"}${mine ? `:s:${[...mine].sort().join(",")}` : ""}`,
    () => RetailStoreCostService.allStoresResult(orgId, period, mine ?? undefined));
});

// MAIS VENDIDOS por produto (PDV — itens das vendas): quantidade e valor por
// produto no período, com o nome do produto do catálogo. ?store filtra a filial.
router.get("/pdv-top-products", scopeFilial, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const start = String(req.query.start || "").slice(0, 10);
  const end = String(req.query.end || "").slice(0, 10);
  if (!start || !end) return res.status(400).json({ error: "start e end são obrigatórios (YYYY-MM-DD)" });
  const filial = String(req.query.store || "").trim();
  const args: any[] = [orgId, start, end];
  let filialClause = "";
  if (filial) { filialClause = "AND i.filial = ?"; args.push(filial); }
  const cacheKey = `top-products:${start}:${end}:${filial || "*"}`;
  const cachedTop = RetailAnalyticsCache.get(orgId, cacheKey);
  if (cachedTop !== undefined) return res.json(cachedTop);
  try {
    // Casa o produto do ERP (13 díg.) com a variante/produto do catálogo p/ o
    // nome; o dígito extra do saldo (13 vs 12) é tolerado com o prefixo.
    // Devolve tríade de identificação: SKU (do cadastro), EAN (barras do
    // produto pai), e o próprio código do ERP (13 díg.) — pra bater etiqueta
    // no caixa/estoque quando o dono suspeitar que "esse mais-vendido não é
    // o produto certo".
    // PERF-002/004 (escala): agrega PRIMEIRO por `produto` (colapsa milhares de
    // itens em poucos códigos distintos) e SÓ ENTÃO resolve o nome — assim o
    // prefixo LIKE roda no máximo uma vez por código, nunca por item. Itens já
    // resolvidos (4A) casam pelos ids persistidos (`rprod`/`rpv`, por índice); o
    // prefixo (`pv`/`ps`/`pp`/`p2`) só toca os códigos ainda não resolvidos.
    args.push(orgId, orgId, orgId, orgId, orgId); // um orgId por junção de catálogo
    // Kill-switch 6B: flag OFF força a resolução do nome pelo ramo LIKE (legado).
    const useResolvedTP = RetailFeatureFlagService.resolvedProductsV1(orgId);
    const rP = useResolvedTP ? "g.resolved_at IS NOT NULL" : "1 = 0";
    const fP = useResolvedTP ? "g.resolved_at IS NULL" : "1 = 1";
    const rows = db.prepare(
      `SELECT g.produto,
              COALESCE(rpv.name, rprod.name, pv.name, ps.name, p2.name) AS nome_variante,
              COALESCE(rprod.name, pp.name, p2.name) AS nome_produto,
              COALESCE(rpv.sku, pv.sku, rpv.external_ref, pv.external_ref) AS sku,
              COALESCE(rprod.ean, pp.ean, ps.ean, p2.ean) AS ean_produto,
              COALESCE(rpv.external_ref, pv.external_ref) AS ean_variante,
              g.pecas AS pecas, g.valor AS valor
         FROM (
           SELECT i.produto,
                  MAX(i.product_service_id) AS psid,
                  MAX(i.variant_id) AS vid,
                  MAX(i.catalog_resolved_at) AS resolved_at,
                  SUM(i.quantidade) AS pecas, SUM(i.valor) AS valor
             FROM retail_pdv_sale_items i
            WHERE i.organization_id = ? AND i.sale_date BETWEEN ? AND ? AND COALESCE(i.produto,'') <> '' ${filialClause}
            GROUP BY i.produto
         ) g
         LEFT JOIN product_variants rpv ON ${rP} AND rpv.organization_id = ? AND rpv.id = g.vid
         LEFT JOIN products_services rprod ON ${rP} AND rprod.organization_id = ? AND rprod.id = g.psid
         LEFT JOIN product_variants pv ON ${fP} AND pv.organization_id = ? AND (pv.external_ref = g.produto OR pv.sku = g.produto)
         LEFT JOIN products_services pp ON pp.id = pv.product_service_id
         LEFT JOIN products_services ps ON ${fP} AND ps.organization_id = ? AND ps.external_ref = g.produto
         LEFT JOIN products_services p2 ON ${fP} AND p2.organization_id = ? AND g.produto LIKE p2.external_ref || '%' AND length(p2.external_ref) >= 4
        ORDER BY g.pecas DESC, g.valor DESC
        LIMIT 100`
    ).all(...args) as any[];
    // Detecção de "sem match no catálogo": não achou variante nem produto —
    // a UI marca essas linhas em cor de alerta pra você cadastrar/corrigir.
    const payload = {
      start, end,
      products: rows.map((r) => {
        const catalogHit = !!(r.nome_produto || r.nome_variante);
        // EAN preferencial: o do produto pai (impressa na etiqueta); se não
        // tiver, cai no external_ref da variante (que costuma ser EAN também).
        const ean = r.ean_produto || r.ean_variante || null;
        return {
          produto: r.produto,                     // código do ERP (13 díg.)
          nome: r.nome_produto || r.nome_variante || null,
          variante: r.nome_variante || null,
          sku: r.sku || null,
          ean,
          catalogHit,
          pecas: Math.round(Number(r.pecas || 0)),
          valor: Math.round(Number(r.valor || 0) * 100) / 100,
        };
      }),
    };
    RetailAnalyticsCache.set(orgId, cacheKey, payload);
    res.json(payload);
  } catch (e: any) { return analyticsError(res, e); }
});

// DRILL-DOWN "vendas do dia" — linhas INDIVIDUAIS do PDV, CADA UMA com a DATA da
// venda (as abas Mais vendidos/Por vendedor mostram só totais do período). Filtra
// por produto (código do ERP), vendedor (CAI_USUARIO) e/ou loja. Isolado por org.
router.get("/pdv-sale-lines", scopeFilial, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const start = String(req.query.start || "").slice(0, 10);
  const end = String(req.query.end || "").slice(0, 10);
  if (!start || !end) return res.status(400).json({ error: "start e end são obrigatórios (YYYY-MM-DD)" });
  try {
    res.json(RetailPdvSaleLinesService.lines(orgId, {
      start, end,
      produto: String(req.query.produto || "").trim() || undefined,
      vendedor: String(req.query.vendedor || "").trim() || undefined,
      store: String(req.query.store || "").trim() || undefined,
      limit: req.query.limit ? parseInt(String(req.query.limit), 10) : undefined,
    }));
  } catch (e: any) { return analyticsError(res, e); }
});

// CLIENTES DO PDV (Fase 3, opt-in): busca por nome/CPF/celular + aniversariantes
// do mês (?birthdayMonth=MM) + filtro por FILIAL (?store=<código da loja>, CRM-001).
// Base separada dos contatos do WhatsApp. Resposta enriquecida com loja e
// timestamp de sync (RetailPdvCustomerService). Isolado por organização.
router.get("/pdv-customers", async (req: AuthRequest, res): Promise<any> => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const scope = RetailStoreScopeService.allowed(orgId, req.user?.userId, req.user?.role);
    const store = String(req.query.store || "").trim();
    if (store && !scope.unrestricted && !scope.storeCodes.includes(store)) {
      return res.status(403).json({ error: "store_out_of_scope" });
    }
    const out: any = RetailPdvCustomerService.list(orgId, req.query as any, scope.unrestricted ? {} : { restrictCodes: scope.storeCodes });
    // ADR-204 D4 — cada cliente carrega o estado do consentimento (`unknown` = sem registro, NUNCA "autorizou") e se este usuário pode registrar.
    try {
      const { PdvConsentService } = await import("../PdvConsentService.js");
      const st = PdvConsentService.statusMany(orgId, (out.customers || []).map((c: any) => String(c.codigo_n)));
      out.customers = (out.customers || []).map((c: any) => ({ ...c, consent: st.get(String(c.codigo_n)) || { state: "unknown", since: null, source: null } }));
      out.canRecordConsent = ["owner", "admin"].includes(String(req.user?.role || ""));
    } catch { /* sem o livro: a lista segue como antes */ }
    res.json(out);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// CONSENTIMENTO DO CLIENTE DO PDV (ADR-204 D4): livro append-only (a última decisão vale; revogar vence). Sem registro = SEM consentimento.
// Só registra/consulta — não envia nada. Escrita/leitura nominal respeita a trava de loja (ADR-173); o resumo (só contagens) é da rede.
const pdvConsentScopeOk = (req: AuthRequest, code: string): { ok: boolean; status?: number; error?: string } => {
  const orgId = req.organizationId!;
  const c = db.prepare("SELECT filial FROM retail_pdv_customers WHERE organization_id = ? AND codigo_n = ?").get(orgId, code) as any;
  if (!c) return { ok: false, status: 404, error: "Cliente não encontrado na base do PDV." };
  const scope = RetailStoreScopeService.allowed(orgId, req.user?.userId || "", req.user?.role || "");
  if (!scope.unrestricted && !(c.filial && scope.storeCodes.includes(c.filial))) return { ok: false, status: 403, error: "store_out_of_scope" };
  return { ok: true };
};
router.get("/pdv-consent/summary", requireNetworkScope, async (req: AuthRequest, res): Promise<any> => {
  const { PdvConsentService } = await import("../PdvConsentService.js");
  res.json(PdvConsentService.summary(req.organizationId!));
});
// ADR-204 D4d — interruptor do bloqueio de envio sem consentimento (`outbound_consent_required`). Só dono/admin. Ligar exige `acknowledge:true`
// (a prévia de impacto foi vista) e é auditado com os números; desligar é livre. O gate vale pro sink inteiro, não só pro PDV — por isso a prévia traz os dois.
router.get("/pdv-consent/guard", requireRole("owner", "admin"), async (req: AuthRequest, res): Promise<any> => {
  if (!req.organizationId) return res.status(401).json({ error: "Unauthorized" });
  const { OutboundConsentGuardService } = await import("../OutboundConsentGuardService.js");
  res.json(OutboundConsentGuardService.impact(req.organizationId));
});
router.put("/pdv-consent/guard", requireRole("owner", "admin"), async (req: AuthRequest, res): Promise<any> => {
  if (!req.organizationId) return res.status(401).json({ error: "Unauthorized" });
  if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "enabled deve ser true ou false." });
  const enable = req.body.enabled as boolean;
  if (enable && req.body?.acknowledge !== true) return res.status(400).json({ error: "acknowledge_required", message: "Para ligar, confirme que viu quantos contatos deixam de receber mensagem." });
  const { OutboundConsentGuardService } = await import("../OutboundConsentGuardService.js");
  const before = OutboundConsentGuardService.impact(req.organizationId);
  OutboundConsentGuardService.setEnabled(req.organizationId, enable);
  try {
    const { logAuthEvent } = await import("../auditLog.js");
    logAuthEvent(req.organizationId, req.user?.userId || "system", null, enable ? "OUTBOUND_CONSENT_GUARD_ON" : "OUTBOUND_CONSENT_GUARD_OFF", { contactsBlocked: before.contacts.withoutConsent, pdvBlocked: before.pdv.blocked });
  } catch { /* auditoria best-effort */ }
  res.json(OutboundConsentGuardService.impact(req.organizationId));
});
router.get("/pdv-consent/contactable", requireRole("owner", "admin"), async (req: AuthRequest, res): Promise<any> => {
  const orgId = req.organizationId; if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { PdvConsentService } = await import("../PdvConsentService.js");
  const scope = RetailStoreScopeService.allowed(orgId, req.user?.userId || "", req.user?.role || "");
  res.json({ items: PdvConsentService.contactable(orgId, { limit: Number(req.query.limit) || 100, restrictCodes: scope.unrestricted ? undefined : scope.storeCodes }) });
});
// ADR-204 D4c — link PESSOAL pro cliente decidir sozinho. O sistema NUNCA envia o link: o operador entrega (QR na tela) ou manda por conta própria.
router.post("/pdv-consent/:code/link", requireRole("owner", "admin"), async (req: AuthRequest, res): Promise<any> => {
  if (!req.organizationId) return res.status(401).json({ error: "Unauthorized" });
  const chk = pdvConsentScopeOk(req, String(req.params.code));
  if (!chk.ok) return res.status(chk.status!).json({ error: chk.error });
  try {
    const { PdvConsentLinkService } = await import("../PdvConsentLinkService.js");
    const out = PdvConsentLinkService.create(req.organizationId, String(req.params.code), req.user?.userId);
    const base = (process.env.APP_URL || "").replace(/\/$/, "");
    const url = base ? `${base}${out.path}` : null;
    let qr: string | null = null;
    try { const QRCode = (await import("qrcode")).default; qr = await QRCode.toDataURL(url || out.path, { margin: 1, width: 240 }); } catch { /* sem QR: o link copiável basta */ }
    res.status(201).json({ path: out.path, url, expiresAt: out.expiresAt, qrDataUrl: qr, qrIsAbsolute: !!url });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});
router.delete("/pdv-consent/:code/link", requireRole("owner", "admin"), async (req: AuthRequest, res): Promise<any> => {
  if (!req.organizationId) return res.status(401).json({ error: "Unauthorized" });
  const chk = pdvConsentScopeOk(req, String(req.params.code));
  if (!chk.ok) return res.status(chk.status!).json({ error: chk.error });
  const { PdvConsentLinkService } = await import("../PdvConsentLinkService.js");
  res.json({ ok: true, ...PdvConsentLinkService.revoke(req.organizationId, String(req.params.code), req.user?.userId) });
});
router.get("/pdv-consent/:code", requireRole("owner", "admin"), async (req: AuthRequest, res): Promise<any> => {
  if (!req.organizationId) return res.status(401).json({ error: "Unauthorized" });
  const chk = pdvConsentScopeOk(req, String(req.params.code));
  if (!chk.ok) return res.status(chk.status!).json({ error: chk.error });
  const { PdvConsentService } = await import("../PdvConsentService.js");
  res.json({ ...PdvConsentService.status(req.organizationId, String(req.params.code)), history: PdvConsentService.history(req.organizationId, String(req.params.code)) });
});
router.post("/pdv-consent/:code", requireRole("owner", "admin"), async (req: AuthRequest, res): Promise<any> => {
  if (!req.organizationId) return res.status(401).json({ error: "Unauthorized" });
  const chk = pdvConsentScopeOk(req, String(req.params.code));
  if (!chk.ok) return res.status(chk.status!).json({ error: chk.error });
  try {
    const { PdvConsentService } = await import("../PdvConsentService.js");
    res.status(201).json(PdvConsentService.record(req.organizationId, String(req.params.code), { granted: req.body?.granted, source: req.body?.source, evidence: req.body?.evidence }, req.user?.userId));
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

/**
 * Códigos padrão da tabela de cartão do Alterdata (`ADQ_CODIGO`) mapeados
 * pras bandeiras que a recepção reconhece. Varia por instalação — quando o
 * código não bater, o retorno mostra o CRU (nunca esconde). O gestor pode
 * ver todos os códigos que estão chegando em `unknownBrands` no response.
 * Override futuro por organização em `organization_settings` (fase própria).
 */
const CARD_BRAND_MAP: Record<string, string> = {
  "01": "Visa", "02": "Visa",
  "03": "Master", "04": "Master",
  "05": "Amex",
  "06": "Diners",
  "07": "Elo", "08": "Elo",
  "09": "Hipercard",
  "10": "Aura",
  "11": "Sorocred",
  "99": "Outros",
};
function normalizeCardBrand(cod: any): { raw: string; label: string; matched: boolean } {
  const raw = String(cod ?? "").trim();
  if (!raw) return { raw: "", label: "Sem bandeira", matched: false };
  // Alterdata costuma vir só com dígitos (2 chars) OU já com o nome — cobre os dois.
  const twoDigits = /^\d+$/.test(raw) ? raw.padStart(2, "0").slice(-2) : raw.toUpperCase();
  const mapped = CARD_BRAND_MAP[twoDigits];
  if (mapped) return { raw, label: mapped, matched: true };
  return { raw, label: raw, matched: false };
}

// Conferência PDV × Adquirente (Fase R1): confronta as parcelas registradas
// pela loja (Alterdata) com o que o adquirente (Sicredi) confirma. Categoriza
// match / diverge / só PDV / só adquirente por (NSU, parcela).
router.get("/card-acquirer/reconciliation", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const start = String(req.query.start || "").slice(0, 10);
  const end = String(req.query.end || "").slice(0, 10);
  const source = req.query.source ? String(req.query.source) : "sicredi";
  if (!start || !end) return res.status(400).json({ error: "start e end (YYYY-MM-DD) obrigatórios" });
  try {
    res.json(RetailCardAcquirerService.reconcile(orgId, start, end, { source }));
  } catch (e: any) { res.status(400).json({ error: e?.message || "falha" }); }
});

// Carga MANUAL do lado do adquirente — enquanto a API da Sicredi não tem
// credenciais, o financeiro sobe o JSON do extrato do internet banking. Cada
// linha vira upsert por (source, numero_transacao, parcela).
router.post("/card-acquirer/import", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { source, rows } = req.body || {};
  try {
    res.json(RetailCardAcquirerService.importManual(orgId, String(source || "manual"), Array.isArray(rows) ? rows : [], req.user?.userId));
  } catch (e: any) { res.status(400).json({ error: e?.message || "falha" }); }
});

// Sync API Sicredi — STUB até a Sicredi liberar credenciais/manual.
router.post("/card-acquirer/sync-sicredi", requireNetworkScope, async (req: AuthRequest, res): Promise<any> => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const start = String(req.body?.start || "").slice(0, 10);
  const end = String(req.body?.end || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return res.status(400).json({ error: "start e end (YYYY-MM-DD) obrigatórios" });
  try {
    await RetailCardAcquirerService.syncFromSicrediApi(orgId, { start, end });
    res.json({ ok: true });
  } catch (e: any) {
    if (e?.message === "sicredi_api_not_configured") {
      return res.status(501).json({ error: "sicredi_api_not_configured", message: "Sicredi ainda não configurada. Enquanto isso, use 'Importar do extrato' (upload manual)." });
    }
    res.status(500).json({ error: e?.message || "falha" });
  }
});

// RECEBÍVEIS DE CARTÃO (parcelasCartao do PDV): por dia de VENCIMENTO — bruto,
// líquido (o que entra), taxa retida — + totais do período. ?store filtra
// filial; ?detailed=1 devolve a linha-a-linha com bandeira normalizada +
// parcela + valor + vencimento pra conferência com o extrato do banco.
router.get("/pdv-card-receivables", scopeFilial, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const start = String(req.query.start || "").slice(0, 10);
  const end = String(req.query.end || "").slice(0, 10);
  if (!start || !end) return res.status(400).json({ error: "start e end são obrigatórios (YYYY-MM-DD)" });
  const filial = String(req.query.store || "").trim();
  const detailed = String(req.query.detailed || "") === "1";
  const args: any[] = [orgId, start, end];
  let filialClause = "";
  if (filial) { filialClause = "AND filial = ?"; args.push(filial); }
  // Modo D+1 (opt-in): recebível = valor INTEIRO da venda em (venda+1), 1 linha
  // por transação; senão, modo parcelas (uma linha por parcela no vencimento).
  const mode = RetailCardReceivableService.getMode(orgId);
  try {
    let byDayRows: any[], byBrandRows: any[], dRows: any[] | undefined;
    if (mode === "dplus1") {
      const raw = RetailCardReceivableService.dplus1Rows(orgId, start, end, { filial, detailed });
      byDayRows = raw.byDayRows; byBrandRows = raw.byBrandRows; dRows = raw.rowsD;
    } else {
      // Bloco AGREGADO — sempre devolve (topo da tela, tiles + tabela por dia).
      byDayRows = db.prepare(
        `SELECT vencimento, COUNT(*) AS parcelas, SUM(valor) AS bruto, SUM(liquido) AS liquido
           FROM retail_pdv_card_installments
          WHERE organization_id = ? AND vencimento BETWEEN ? AND ? ${filialClause}
          GROUP BY vencimento ORDER BY vencimento`
      ).all(...args) as any[];
      // Breakdown por BANDEIRA no período — pra mostrar "quanto Visa vs Master".
      byBrandRows = db.prepare(
        `SELECT codigo_cartao, COUNT(*) AS parcelas, SUM(valor) AS bruto, SUM(liquido) AS liquido
           FROM retail_pdv_card_installments
          WHERE organization_id = ? AND vencimento BETWEEN ? AND ? ${filialClause}
          GROUP BY codigo_cartao ORDER BY SUM(valor) DESC`
      ).all(...args) as any[];
    }
    const totals = byDayRows.reduce((a, r) => ({
      parcelas: a.parcelas + Number(r.parcelas || 0),
      bruto: a.bruto + Number(r.bruto || 0),
      liquido: a.liquido + Number(r.liquido || 0),
    }), { parcelas: 0, bruto: 0, liquido: 0 });
    (totals as any).taxa = Math.round((totals.bruto - totals.liquido) * 100) / 100;
    const byBrand = byBrandRows.map((r) => {
      const n = normalizeCardBrand(r.codigo_cartao);
      return { raw: n.raw, brand: n.label, matched: n.matched, parcelas: Number(r.parcelas), bruto: Math.round(Number(r.bruto) * 100) / 100, liquido: Math.round(Number(r.liquido) * 100) / 100 };
    });
    const unknownBrands = byBrand.filter((b) => !b.matched && b.raw).map((b) => b.raw);
    // Bloco DETALHADO — só se pedido; até 1000 linhas pra não travar a tela.
    let items: any[] | undefined;
    if (detailed) {
      const rowsD = mode === "dplus1" ? (dRows || []) : db.prepare(
        `SELECT filial, vencimento, parcela, seq, numero, boleta, codigo_cartao, valor, liquido, taxa, sale_date
           FROM retail_pdv_card_installments
          WHERE organization_id = ? AND vencimento BETWEEN ? AND ? ${filialClause}
          ORDER BY vencimento, filial, numero, seq
          LIMIT 1000`
      ).all(...args) as any[];
      items = rowsD.map((r) => {
        const n = normalizeCardBrand(r.codigo_cartao);
        return {
          filial: r.filial, vencimento: r.vencimento, parcela: r.parcela, seq: r.seq,
          numero: r.numero, boleta: r.boleta, brand: n.label, brandRaw: n.raw, brandMatched: n.matched,
          valor: Math.round(Number(r.valor) * 100) / 100,
          liquido: Math.round(Number(r.liquido) * 100) / 100,
          taxa: Math.round(Number(r.taxa) * 100) / 100,
          saleDate: r.sale_date,
        };
      });
    }
    res.json({
      start, end, mode,
      byDay: byDayRows.map((r) => ({ vencimento: r.vencimento, parcelas: Number(r.parcelas), bruto: Math.round(Number(r.bruto) * 100) / 100, liquido: Math.round(Number(r.liquido) * 100) / 100 })),
      byBrand, unknownBrands, totals,
      items, itemsTruncated: detailed && (items?.length || 0) === 1000,
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// Modo de recebíveis de cartão da org: 'installments' (parcelas do cliente) ou
// 'dplus1' (valor inteiro em venda+1, adquirente antecipa). Owner/admin liga.
router.get("/card-receivable-mode", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ mode: RetailCardReceivableService.getMode(orgId) });
});
router.put("/card-receivable-mode", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const dplus1 = req.body?.dplus1 === true || String(req.body?.dplus1) === "true";
  res.json({ mode: RetailCardReceivableService.setDplus1(orgId, dplus1, req.user?.userId) });
});

// DIAGNÓSTICO da anomalia do vendedor: por matrícula do CAIXA, mostra em quantas
// LOJAS ela aparece e se há vendedor por-linha nos itens — para descobrir se a
// matrícula é do operador (compartilhada) ou do vendedor real. `byFilial`
// (Toulon, pós-ADR-105) checa a MESMA anomalia agora pro CAI_USUARIO
// (`vendedor_codigo`): quantos códigos de vendedor DISTINTOS aparecem em cada
// loja — se uma loja com muitas vendas só tem 1 código, ele provavelmente não
// está individualizando vendedor real ali (é um login/terminal compartilhado,
// não a pessoa que atendeu) — dado concreto pra levar ao suporte da Alterdata.
router.get("/pdv-seller-diagnosis", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const byMatricula = db.prepare(
      `SELECT vendedor AS matricula, COUNT(DISTINCT filial) AS lojas, COUNT(*) AS vendas,
              COUNT(DISTINCT usuario) AS usuarios, MIN(sale_date) AS de, MAX(sale_date) AS ate
         FROM retail_pdv_sales WHERE organization_id = ? AND COALESCE(vendedor,'') <> ''
        GROUP BY vendedor ORDER BY vendas DESC LIMIT 20`
    ).all(orgId) as any[];
    const lineSellers = db.prepare(
      `SELECT COUNT(*) AS itens, COUNT(vendedor) AS itens_com_vendedor, COUNT(DISTINCT vendedor) AS vendedores_distintos
         FROM retail_pdv_sale_items WHERE organization_id = ?`
    ).get(orgId) as any;
    const byFilialRaw = db.prepare(
      `SELECT s.filial, COALESCE(st.name, 'Filial ' || s.filial) AS loja, st.seller_source AS seller_source, COUNT(*) AS vendas,
              COUNT(DISTINCT COALESCE(NULLIF(s.vendedor_codigo, ''), s.vendedor)) AS vendedores_distintos,
              COUNT(DISTINCT NULLIF(s.vendedor_codigo, '')) AS cai_usuario_distintos,
              COUNT(DISTINCT s.vendedor) AS operadores_distintos
         FROM retail_pdv_sales s
         LEFT JOIN retail_stores st ON st.organization_id = s.organization_id AND st.code = s.filial AND st.active = 1
        WHERE s.organization_id = ? AND COALESCE(s.status, 'N') <> 'C'
        GROUP BY s.filial ORDER BY vendas DESC`
    ).all(orgId) as any[];
    // risco = loja com volume razoável de vendas mas SÓ 1 código de vendedor —
    // sinal de que o campo não está individualizando (login/terminal comum).
    // Loja já marcada seller_source='manual' não é mais risco: o gestor já
    // resolveu, o PDV dela nem entra na comissão por vendedor.
    const byFilial = byFilialRaw.map((r) => ({ ...r, risco: r.seller_source !== "manual" && Number(r.vendedores_distintos) <= 1 && Number(r.vendas) > 5 }));
    res.json({ byMatricula, lineSellers, byFilial });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// MAPEAMENTO matrícula → vendedor (Fase 4): dá nome à matrícula do ERP.
// GET devolve os mapeados + as matrículas vistas nas vendas ainda sem nome.
router.get("/sellers", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  // Gerente de loja: só os vendedores lotados na(s) loja(s) dele (e as matrículas do PDV das filiais dele).
  const mineIds = restrictIds(req);
  const mineCodes = mineIds ? scopeOf(req).storeCodes : null;
  const sellers = (mineIds
    ? (mineIds.length ? db.prepare(`SELECT DISTINCT s.id, s.matricula, s.name, s.user_id, s.active FROM retail_sellers s
        JOIN retail_seller_store_assignments a ON a.organization_id = s.organization_id AND a.seller_id = s.id AND a.active = 1
       WHERE s.organization_id = ? AND a.store_id IN (${mineIds.map(() => "?").join(",")}) ORDER BY s.name`).all(orgId, ...mineIds) : [])
    : db.prepare(`SELECT id, matricula, name, user_id, active FROM retail_sellers WHERE organization_id = ? ORDER BY name`).all(orgId)) as any[];
  // Chave = CÓDIGO DO VENDEDOR (CAI_USUARIO / `vendedor_codigo`) quando presente,
  // caindo no operador só quando ausente — casa com a agregação de /pdv-sellers.
  const filialFilter = mineCodes ? (mineCodes.length ? ` AND filial IN (${mineCodes.map(() => "?").join(",")})` : " AND 1 = 0") : "";
  const unmapped = (db.prepare(
    `SELECT DISTINCT COALESCE(NULLIF(vendedor_codigo, ''), vendedor) AS vendedor FROM retail_pdv_sales
      WHERE organization_id = ? AND COALESCE(NULLIF(vendedor_codigo, ''), vendedor, '') <> ''${filialFilter}
        AND COALESCE(NULLIF(vendedor_codigo, ''), vendedor) NOT IN (SELECT matricula FROM retail_sellers WHERE organization_id = ?)
      ORDER BY vendedor`
  ).all(orgId, ...(mineCodes || []), orgId) as any[]).map((r) => r.vendedor);
  res.json({ sellers, unmapped });
});

router.put("/sellers/:matricula", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const matricula = String(req.params.matricula || "").trim();
  if (!matricula) return res.status(400).json({ error: "Matrícula é obrigatória." });
  const name = req.body?.name != null ? String(req.body.name).trim() : null;
  // Dar nome a um código: se já existe pessoa ATIVA com esse nome em OUTRA matrícula, criar outra
  // linha duplicaria a pessoa (código e lançamento manual somariam separados). Devolve 409 com a
  // pessoa existente; a tela pergunta "é a mesma pessoa?" (liga o código) ou reenvia com allowSameName.
  const current = db.prepare(`SELECT id, name, active FROM retail_sellers WHERE organization_id = ? AND matricula = ?`).get(orgId, matricula) as any;
  // Nunca cria pessoa SEM nome (nem apaga o nome de quem tem): código sem nome é assunto de "Vendedores a identificar".
  if (!name && (!current || String(current.name || "").trim())) return res.status(400).json({ error: "Informe o nome do vendedor." });
  // A matrícula já é de uma PESSOA. Duas situações viram 409 com quem está no código (a tela decide o que fazer):
  //  - cadastro de vendedor NOVO (`create: true`): sem isso o upsert renomearia a pessoa que está no código;
  //  - cadastro INATIVO de outra pessoa (nome diferente): antes ele era reaproveitado em silêncio e o vendedor novo
  //    herdava histórico, login e escala de quem saiu. Renomear a mesma pessoa ativa (lápis) continua permitido.
  if (current && String(current.name || "").trim() && name) {
    const otherInactive = Number(current.active) !== 1 && normalizeAlias(name) !== normalizeAlias(current.name);
    if (req.body?.create === true || otherInactive) {
      const holder = RetailSellerCodeReleaseService.holderOf(orgId, matricula);
      const who = holder?.name || "outra pessoa";
      const error = holder?.sold
        ? `O código ${matricula} já vendeu no caixa como ${who}. Ele é de ${who}; confira o número com a loja.`
        : `A matrícula ${matricula} está com ${who}${holder?.active ? "" : " (inativo)"}, que nunca vendeu com ela — número antigo de palpite. Libere o código para cadastrar.`;
      return res.status(409).json({ error, code: "matricula_taken", holder });
    }
  }
  if (name && !String(current?.name || "").trim() && req.body?.allowSameName !== true) {
    const existing = RetailSellerCodeBirthService.sameNameSeller(orgId, name, matricula);
    if (existing) return res.status(409).json({ error: `Já existe ${existing.name} (matrícula ${existing.matricula}). Se é a mesma pessoa, ligue este código a ela em vez de criar outra.`, code: "same_name_exists", existing });
  }
  db.prepare(
    `INSERT INTO retail_sellers (id, organization_id, matricula, name, user_id, active)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(organization_id, matricula) DO UPDATE SET
       name = excluded.name, user_id = COALESCE(excluded.user_id, retail_sellers.user_id),
       active = excluded.active, updated_at = CURRENT_TIMESTAMP`
  ).run(randomUUID(), orgId, matricula, name, req.body?.userId || null, req.body?.active === false ? 0 : 1);
  res.json(db.prepare(`SELECT id, matricula, name, user_id, active FROM retail_sellers WHERE organization_id = ? AND matricula = ?`).get(orgId, matricula));
});

// Códigos SEM NOME que venderam no caixa da loja — o cadastro escolhe o código REAL daqui em vez de
// um palpite (P1, análise dos códigos sem nome). `matricula` opcional: diz se esse código já vendeu na loja.
router.get("/sellers/code-candidates", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const storeId = String(req.query.storeId || "");
  if (!storeId) return res.status(400).json({ error: "storeId obrigatório" });
  try {
    const out = RetailSellerCodeBirthService.candidatesForStore(orgId, storeId);
    const m = String(req.query.matricula || "").trim();
    res.json(m ? { ...out, matricula: m, seenInStore: RetailSellerCodeBirthService.seenInStore(orgId, storeId, m) } : out);
  } catch (e: any) { res.status(404).json({ error: e.message }); }
});

// Sugere a PRÓXIMA matrícula no padrão da rede (auto-preencher no cadastro de
// vendedor novo). Registrado ANTES de `/sellers/:sellerId/*` — `next-matricula`
// é um único segmento e não colide com as rotas de lotação.
router.get("/sellers/next-matricula", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const storeId = String(req.query.storeId || "");
  if (!storeId) return res.status(400).json({ error: "storeId obrigatório" });
  try { res.json({ matricula: RetailSellerDirectoryService.nextMatricula(orgId, storeId) }); }
  catch (e: any) { res.status(404).json({ error: e.message }); }
});

// "Excluir" vendedor = desativa a identidade + encerra as lotações (soft delete,
// preserva histórico de comissão/venda pela matrícula). owner/admin.
router.delete("/sellers/:sellerId", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { RetailSellerDirectoryService.deactivateSeller(orgId, String(req.params.sellerId), req.user?.userId); res.json({ ok: true }); }
  catch (e: any) { res.status(404).json({ error: e.message }); }
});

// SELL-002 — lotação do vendedor por loja (owner/admin). sellerId = retail_sellers.id.
router.get("/sellers/:sellerId/stores", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json({ stores: RetailSellerDirectoryService.storesForSeller(orgId, req.params.sellerId) }); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.put("/sellers/:sellerId/stores", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const storeIds = Array.isArray(req.body?.storeIds) ? req.body.storeIds.map(String) : [];
    res.json({ stores: RetailSellerDirectoryService.setStores(orgId, req.params.sellerId, storeIds, req.body?.primaryStoreId ?? null, req.user?.userId) });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

// F1.1 (PRD Fase 1) — identidade única de vendedor: aliases, fusão governada e alocação por
// período. owner/admin (decisão de quem confirma a fusão segue com o dono do negócio).
router.get("/sellers/identity/unidentified", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ unidentified: RetailSellerIdentityService.unidentified(orgId) });
});
// Auditoria SOMENTE LEITURA dos códigos a identificar (parado há >45d? sucessor na mesma loja? mesmo nome?). owner/admin da rede.
router.get("/sellers/identity/audit", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(RetailSellerCodeAuditService.audit(orgId, { inactiveDays: Number(req.query.inactiveDays) || undefined }));
});
// Diagnóstico SOMENTE LEITURA das ligações de cada código (PDV/ERP/ranking/cadastro/loja/meta/comissão) + matrículas fantasma. owner/admin da rede.
router.get("/sellers/identity/linkage", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(RetailSellerLinkageAuditService.report(orgId));
});
// Prévia SOMENTE LEITURA das vendas guardadas sob códigos de filial sem loja ativa (loja que mudou de código). owner/admin da rede.
router.get("/stores/filial-codes/audit", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(RetailFilialCodeAuditService.report(orgId, { into: req.query.into ? String(req.query.into) : null }));
});
// Troca de código de filial no histórico (loja que mudou de código): prévia (leitura) → aplicar (confirmação digitada) → desfazer. owner/admin da rede.
router.get("/stores/filial-remap/plan", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailFilialRemapService.plan(orgId, String(req.query.from || ""), String(req.query.into || ""))); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});
router.get("/stores/filial-remap/history", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ remaps: RetailFilialRemapService.history(orgId) });
});
router.post("/stores/filial-remap/apply", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailFilialRemapService.apply(orgId, { from: String(req.body?.from || ""), into: String(req.body?.into || ""), confirm: String(req.body?.confirm || ""), expectedMove: req.body?.expectedMove || {} }, req.user?.userId)); }
  catch (e: any) { res.status(/plan_changed|confirm_mismatch/.test(e.message) ? 409 : 400).json({ error: e.message }); }
});
router.post("/stores/filial-remap/undo/:remapId", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailFilialRemapService.undo(orgId, req.params.remapId, req.user?.userId)); }
  catch (e: any) { res.status(/already_undone/.test(e.message) ? 409 : 400).json({ error: e.message }); }
});
// P3 — pessoas cadastradas SEM código do caixa (LV- do Atendimento de Loja ou matrícula que nunca vendeu) + a proposta
// de código de cada uma (padrão diário). SOMENTE LEITURA; confirmar usa /sellers/identity/link-matricula. owner/admin da rede.
router.get("/sellers/identity/codeless", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(RetailSellerCodeProposalService.report(orgId));
});
// "É alguém já cadastrado?" — seletor da rede inteira + vínculo do código novo à pessoa existente (alias reversível). owner/admin da rede.
router.get("/sellers/identity/directory", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ sellers: RetailSellerIdentityService.directory(orgId) });
});
router.post("/sellers/identity/link-matricula", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  // "Confirmar"/"É esta pessoa": se a matrícula oficial da pessoa nunca vendeu, o código real vira a oficial (confirmCode).
  try { res.json(RetailSellerIdentityService.confirmCode(orgId, String(req.body?.matricula || ""), String(req.body?.sellerId || ""), req.user?.userId)); }
  catch (e: any) { res.status(/conflict/.test(e.message) ? 409 : 400).json({ error: e.message }); }
});
// F1.1c — "são a mesma pessoa?": sugestões por nome + resposta de um toque. owner/admin.
router.get("/sellers/identity/suggestions", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ suggestions: RetailSellerDuplicateService.suggestions(orgId) });
});
router.post("/sellers/identity/confirm-same", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const c = req.body?.coverage;
    res.json(RetailSellerDuplicateService.confirmSame(orgId, String(req.body?.aId || ""), String(req.body?.bId || ""), { intoId: req.body?.intoId ? String(req.body.intoId) : undefined, coverage: c ? { startDate: String(c.startDate || ""), endDate: String(c.endDate || "") } : undefined }, req.user?.userId));
  } catch (e: any) { res.status(/conflict/.test(e.message) ? 409 : 400).json({ error: e.message }); }
});
router.post("/sellers/identity/not-same", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailSellerDuplicateService.markDistinct(orgId, String(req.body?.aId || ""), String(req.body?.bId || ""), req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});
router.get("/sellers/:sellerId/aliases", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ aliases: RetailSellerIdentityService.listAliases(orgId, req.params.sellerId) });
});
router.post("/sellers/:sellerId/aliases", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailSellerIdentityService.addAlias(orgId, req.params.sellerId, { alias: String(req.body?.alias || ""), kind: req.body?.kind }, req.user?.userId)); }
  catch (e: any) { res.status(/conflict/.test(e.message) ? 409 : 400).json({ error: e.message }); }
});
router.delete("/sellers/aliases/:aliasId", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ ok: RetailSellerIdentityService.removeAlias(orgId, req.params.aliasId, req.user?.userId) });
});
// Faxina das matrículas de PALPITE (nunca venderam): lista e libera (a pessoa fica com o código ligado que vende, ou
// "sem código do caixa"). Nada é apagado; código que já vendeu nunca é liberado. owner/admin da rede.
router.get("/sellers/identity/guessed-codes", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ people: RetailSellerCodeReleaseService.guessed(orgId), recentDays: 30, salesFreshness: RetailSellerCodeReleaseService.salesFreshness(orgId) });
});
router.post("/sellers/identity/release-codes", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const ids = Array.isArray(req.body?.sellerIds) ? req.body.sellerIds : [];
  if (!ids.length) return res.status(400).json({ error: "Escolha quem vai ter o código liberado." });
  res.json({ results: RetailSellerCodeReleaseService.releaseMany(orgId, ids, req.user?.userId) });
});
router.post("/sellers/:sellerId/release-code", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailSellerCodeReleaseService.release(orgId, req.params.sellerId, req.user?.userId)); }
  catch (e: any) { res.status(/code_in_use|conflict|sales_stale/.test(e.message) ? 409 : 400).json({ error: String(e.message).replace(/^(code_in_use|matricula_conflict|sales_stale): /, "") }); }
});
// Corrige a matrícula OFICIAL de quem foi cadastrado no código errado (libera o código pro dono real).
router.post("/sellers/:sellerId/matricula", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailSellerIdentityService.changeMatricula(orgId, req.params.sellerId, String(req.body?.matricula || ""), req.user?.userId)); }
  catch (e: any) { res.status(/conflict/.test(e.message) ? 409 : 400).json({ error: String(e.message).replace(/^matricula_conflict: /, "") }); }
});
router.post("/sellers/:sellerId/merge", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailSellerIdentityService.mergeSellers(orgId, req.params.sellerId, String(req.body?.intoSellerId || ""), req.user?.userId)); }
  catch (e: any) { res.status(/conflict/.test(e.message) ? 409 : 400).json({ error: e.message }); }
});
router.post("/sellers/:sellerId/unmerge", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailSellerIdentityService.unmerge(orgId, req.params.sellerId, req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});
router.get("/sellers/:sellerId/assignments", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const date = String(req.query.date || todaySP());
  res.json({ date, stores: RetailSellerIdentityService.assignmentsOn(orgId, req.params.sellerId, date), storeOn: RetailSellerIdentityService.storeOn(orgId, req.params.sellerId, date) });
});
router.post("/sellers/:sellerId/assignments", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    res.json(RetailSellerIdentityService.addAssignment(orgId, {
      sellerId: req.params.sellerId, storeId: String(req.body?.storeId || ""), type: req.body?.type,
      startDate: String(req.body?.startDate || ""), endDate: req.body?.endDate ?? null,
    }, req.user?.userId));
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

// PERF-001 (Fatia 4) — backfill da resolução de catálogo dos itens do PDV
// (em lotes idempotentes/interrompíveis). owner/admin.
router.post("/pdv-catalog/backfill", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const limit = Math.max(1, Math.min(5000, parseInt(String(req.body?.limit || "1000"), 10) || 1000));
  const r = RetailPdvCatalogResolver.backfill(orgId, { limit });
  res.json({ ...r, pending: RetailPdvCatalogResolver.pendingCount(orgId) });
});

// Fase 6B — kill-switches de runtime (data comercial · analíticas resolvidas).
// Reverter no piloto sem deploy. owner/admin. GET lê; PUT liga/desliga um flag.
router.get("/feature-flags", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ flags: RetailFeatureFlagService.status(orgId) });
});
router.put("/feature-flags/:key", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const key = String(req.params.key || "") as RetailFlagKey;
  if (key !== "business_date" && key !== "resolved_products") return res.status(400).json({ error: "flag desconhecida (business_date | resolved_products)." });
  if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "enabled (boolean) é obrigatório." });
  const flags = RetailFeatureFlagService.set(orgId, key, req.body.enabled);
  RetailAnalyticsCache.invalidate(orgId); // trocar o caminho de query muda os números em cache
  res.json({ flags });
});

// POS-002/003 (Fatia 3) — tarifas POS por loja × meio de pagamento (crédito/
// débito) + custo esperado a partir do resumo do POS.
router.get("/stores/:id/pos-fees", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailPosFeeService.rules(orgId, req.params.id)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.put("/stores/:id/pos-fees", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailPosFeeService.set(orgId, req.params.id, req.body || {}, req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.get("/stores/:id/pos-fees/expected", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const q = req.query;
  try { res.json(RetailPosFeeService.expectedCost(orgId, req.params.id, { creditValue: Number(q.creditValue), creditQty: Number(q.creditQty), debitValue: Number(q.debitValue), debitQty: Number(q.debitQty) })); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

// SELL-003/005/006 — cobertura de vendedores da loja: lotados + pendências de
// nome + suspeitos de código compartilhado (diagnóstico, nunca cria vendedor).
// P4 — equipe da loja para o fechamento escolher o vendedor (em vez de digitar o nome): lotação vigente na data
// (inclui cobertura) + as demais pessoas da rede (quem veio cobrir sem lotação). Só nome e matrícula, sem dinheiro.
// Gerente: só a(s) loja(s) dele.
router.get("/stores/:storeId/team", requireStoreAccess(inParam("storeId")), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailClosingTeamService.team(orgId, req.params.storeId, String(req.query.date || ""))); }
  catch (e: any) { res.status(404).json({ error: e.message }); }
});
router.get("/seller-coverage", requireStoreAccess(inQuery()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const storeId = String(req.query.storeId || "");
  if (!storeId) return res.status(400).json({ error: "storeId obrigatório" });
  try { res.json(RetailSellerDirectoryService.coverage(orgId, storeId)); }
  catch (e: any) { res.status(404).json({ error: e.message }); }
});

// VENDAS POR VENDEDOR do PDV (Fase 4 / Homologação Toulon ADR-105): agregado do
// stream VendaMalote. O VENDEDOR da comissão é o CAI_USUARIO (`vendedor_codigo`),
// NÃO a matrícula do operador de caixa (`vendedor`) — a matrícula é do operador e
// pode cobrir a rede toda. Usa o código do vendedor quando presente e cai no
// operador só quando ausente (retrocompatível: bases sem re-sync mantêm o
// comportamento antigo). O alias `vendedor` continua sendo a CHAVE exibida.
router.get("/pdv-sellers", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const start = String(req.query.start || "").slice(0, 10);
  const end = String(req.query.end || "").slice(0, 10);
  if (!start || !end) return res.status(400).json({ error: "start e end são obrigatórios (YYYY-MM-DD)" });
  // Gerente de loja: só as filiais (código) da(s) loja(s) dele — e sem a comissão estimada (política de rede, do dono).
  const mineIds = restrictIds(req);
  const mineCodes = mineIds ? scopeOf(req).storeCodes : null;
  const filialSql = mineCodes ? (mineCodes.length ? ` AND s.filial IN (${mineCodes.map(() => "?").join(",")})` : " AND 1 = 0") : "";
  try {
    const rows = db.prepare(
      `SELECT COALESCE(NULLIF(s.vendedor_codigo, ''), s.vendedor) AS vendedor, s.filial,
              COALESCE(st.name, 'Filial ' || s.filial) AS store_name,
              rs.name AS seller_name,
              SUM(s.valor) AS sales, COUNT(*) AS orders, SUM(s.pecas) AS pecas
         FROM retail_pdv_sales s
         LEFT JOIN retail_stores st ON st.organization_id = s.organization_id AND st.code = s.filial AND st.active = 1
         LEFT JOIN retail_sellers rs ON rs.organization_id = s.organization_id AND rs.matricula = COALESCE(NULLIF(s.vendedor_codigo, ''), s.vendedor)
        WHERE s.organization_id = ? AND s.sale_date BETWEEN ? AND ?
          AND COALESCE(s.status, 'N') <> 'C' AND COALESCE(NULLIF(s.vendedor_codigo, ''), s.vendedor, '') <> ''${filialSql}
        GROUP BY COALESCE(NULLIF(s.vendedor_codigo, ''), s.vendedor), s.filial
        ORDER BY sales DESC LIMIT 300`
    ).all(orgId, start, end, ...(mineCodes || [])) as any[];
    // Comissão ESTIMADA por vendedor: usa a regra percentual ativa (preferindo
    // escopo vendedor; senão a da loja como estimativa) sobre as vendas do PDV.
    const rule = db.prepare(
      `SELECT scope, config_json FROM retail_commission_rules
        WHERE organization_id = ? AND active = 1 AND calculation_type = 'percent_sales'
        ORDER BY CASE scope WHEN 'seller' THEN 0 ELSE 1 END LIMIT 1`
    ).get(orgId) as any;
    let pct = 0;
    try { pct = Number(JSON.parse(rule?.config_json || "{}").percent || 0); } catch { /* noop */ }
    const sellers = rows.map((r) => ({ ...r, commission: !mineIds && pct > 0 ? Math.round(Number(r.sales) * pct) / 100 : null }));
    res.json({ start, end, commissionPercent: mineIds ? null : (pct || null), commissionRuleScope: mineIds ? null : (rule?.scope || null), sellers });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// --- Vendas por VENDEDOR lançadas à mão / por foto (Cenário B) ---------------
// Quando o ERP não traz o vendedor por venda, a loja anota no papel e o gestor
// lança aqui (digitando ou enviando a foto p/ a IA ler). Alimenta a comissão
// por vendedor (RetailCommissionService.combinedSalesBySeller).
router.get("/seller-sales", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const start = String(req.query.start || "").slice(0, 10);
  const end = String(req.query.end || "").slice(0, 10);
  if (!start || !end) return res.status(400).json({ error: "start e end são obrigatórios (YYYY-MM-DD)" });
  const storeId = req.query.storeId ? String(req.query.storeId) : null;
  const mineSales = restrictIds(req);
  if (mineSales && storeId && !mineSales.includes(storeId)) return res.status(403).json({ error: "Esta loja não está entre as suas lojas." });
  // Gerente de loja sem storeId: junta só as lojas dele.
  res.json({ start, end, entries: mineSales && !storeId ? mineSales.flatMap((id) => RetailSellerSalesService.list(orgId, start, end, id)) : RetailSellerSalesService.list(orgId, start, end, storeId) });
});

router.post("/seller-sales", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { storeId, saleDate, entries, source, imageUrl } = req.body || {};
  if (!saleDate) return res.status(400).json({ error: "saleDate é obrigatório (YYYY-MM-DD)" });
  if (!Array.isArray(entries) || entries.length === 0) return res.status(400).json({ error: "Informe ao menos um vendedor." });
  if (storeId && !RetailStoreService.get(orgId, String(storeId))) return res.status(404).json({ error: "store_not_found" });
  try {
    // P4: matrícula escolhida na lista só vale se for de pessoa ATIVA desta org (o cliente não inventa vínculo);
    // escolhida, grava o nome CADASTRADO (uma grafia só por pessoa).
    const safeEntries = entries.map((e: any) => {
      const picked = RetailClosingTeamService.validMatricula(orgId, e?.matricula);
      return { ...e, matricula: picked?.matricula || null, sellerName: picked?.name || e?.sellerName };
    });
    const created = RetailSellerSalesService.bulkCreate(orgId, { storeId, saleDate, entries: safeEntries, source, imageUrl }, req.user?.userId);
    if (!created.length) return res.status(400).json({ error: "Nenhuma linha válida (precisa de nome e valor ou peças)." });
    res.status(201).json({ created });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.patch("/seller-sales/:id", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const b = req.body || {};
  if (b.storeId && !RetailStoreService.get(orgId, String(b.storeId))) return res.status(404).json({ error: "store_not_found" });
  try {
    const patch: any = {};
    if (b.sellerName !== undefined) patch.sellerName = b.sellerName;
    if (b.valor !== undefined) patch.valor = Number(b.valor) || 0;
    if (b.pecas !== undefined) patch.pecas = Number(b.pecas) || 0;
    if (b.atendimentos !== undefined) patch.atendimentos = Number(b.atendimentos) || 0;
    if (b.saleDate !== undefined) patch.saleDate = b.saleDate;
    if (b.storeId !== undefined) patch.storeId = b.storeId || null;
    if (b.matricula !== undefined) patch.matricula = b.matricula || null;
    const updated = RetailSellerSalesService.update(orgId, String(req.params.id), patch, req.user?.userId);
    if (!updated) return res.status(404).json({ error: "not_found" });
    res.json(updated);
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.delete("/seller-sales/:id", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const ok = RetailSellerSalesService.remove(orgId, String(req.params.id), req.user?.userId);
  if (!ok) return res.status(404).json({ error: "not_found" });
  res.json({ ok: true });
});

// Leitura por FOTO: a IA lê a folha e devolve as linhas para o gestor CONFERIR —
// NÃO salva. O salvamento é o POST /seller-sales, após a confirmação humana.
router.post("/seller-sales/scan", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  if (!isAIConfigured()) return res.status(400).json({ error: "IA não configurada nesta instância." });
  closingUpload.single("file")(req, res, async (err: any) => {
    if (err) return res.status(400).json({ error: err.message || "Falha no upload." });
    const file = (req as any).file;
    if (!file) return res.status(400).json({ error: "Nenhuma imagem enviada." });
    try {
      const processed = await sharp(file.buffer).rotate().resize(2000, 2000, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
      let imageUrl: string | null = null;
      try { fs.mkdirSync(MEDIA_DIR, { recursive: true }); const name = `${randomUUID()}.jpg`; fs.writeFileSync(path.join(MEDIA_DIR, name), processed); imageUrl = `/media/${name}`; } catch { /* best-effort */ }
      const storeId = String((req as any).body?.storeId || req.query?.storeId || "");
      const rosterNames = RetailSellerSalesService.rosterNamesForOcr(orgId, storeId);
      const out = await RetailSellerSalesService.extractFromImage(processed.toString("base64"), "image/jpeg", rosterNames);
      res.json({ ...out, imageUrl });
    } catch (e: any) {
      console.error("[Retail Seller Sales Scan] erro", e);
      res.status(500).json({ error: "Falha ao ler a folha de vendas com a IA. Tente uma foto mais nítida ou lance os valores manualmente." });
    }
  });
});

// --- Responsáveis por loja (cobrança por pessoa, ADR-108) ---
router.get("/stores/:id/responsibles", requireStoreAccess(inParam("id")), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ responsibles: RetailResponsibleService.list(orgId, req.params.id) });
});

router.post("/stores/:id/responsibles", requireRole("owner", "admin"), requireStoreAccess(inParam("id")), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const r = RetailResponsibleService.add(orgId, req.params.id, req.body || {}, req.user?.userId);
    res.status(201).json(r);
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.patch("/responsibles/:rid", requireRole("owner", "admin"), requireStoreAccess(ofResponsible), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const r = RetailResponsibleService.update(orgId, req.params.rid, req.body || {}, req.user?.userId);
  if (!r) return res.status(404).json({ error: "responsible_not_found" });
  res.json(r);
});

router.delete("/responsibles/:rid", requireRole("owner", "admin"), requireStoreAccess(ofResponsible), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const ok = RetailResponsibleService.remove(orgId, req.params.rid, req.user?.userId);
  res.json({ ok });
});

// --- Cotas ---
router.get("/quotas", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ date: today(req), quotas: keepMine(req, RetailQuotaService.listByDate(orgId, today(req)), (q: any) => q.store_id) });
});

router.post("/quotas", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { storeId, quotaDate, quotaAmount } = req.body || {};
  if (!storeId || !quotaDate) return res.status(400).json({ error: "storeId e quotaDate são obrigatórios" });
  res.status(201).json(RetailQuotaService.set(orgId, { storeId, quotaDate, quotaAmount }, req.user?.userId));
});

router.post("/quotas/import", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
  res.json({ imported: RetailQuotaService.import(orgId, rows, req.user?.userId) });
});

// COTA SUGERIDA PELO PDV (Alterdata Fase 2+): média do MESMO dia da semana nas
// últimas 8 semanas (system_total > 0); sem amostra do dia da semana, cai na
// média geral dos últimos 28 dias. { date?, apply? } — apply=true grava as
// cotas (source 'pdv_suggest'); sem apply, só devolve as sugestões.
router.post("/quotas/suggest", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const date = String(req.body?.date || today(req)).slice(0, 10);
  const apply = !!req.body?.apply;
  // QUOTA-002: a trava da escala (não sugerir cota em dia de folga geral) mora
  // no serviço, testável offline.
  res.json(RetailQuotaService.suggestForDate(orgId, date, { apply }, req.user?.userId));
});

// COTA MENSAL → DIVIDIDA POR SEMANA/DIA respeitando FOLGAS (planilha do cliente).
// { storeId, month, monthlyAmount, apply? } — sem apply só PREVÊ a divisão (o
// gestor confere antes); apply=true grava a cota diária da loja de cada dia do
// mês (aberto = fatia proporcional, folga = 0), de onde a cota por vendedor já
// deriva. Erros de negócio (loja inexistente, mês todo em folga) → 400.
router.post("/quotas/distribute-monthly", requireRole("owner", "admin"), requireStoreAccess(inBody()), async (req: AuthRequest, res): Promise<any> => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { storeId, month, monthlyAmount, apply } = req.body || {};
  if (!storeId || !month) return res.status(400).json({ error: "storeId e month (YYYY-MM) são obrigatórios" });
  try {
    res.json(await RetailQuotaService.distributeMonthly(orgId, String(storeId), String(month).slice(0, 7), Number(monthlyAmount), { apply: !!apply }, req.user?.userId));
  } catch (e: any) {
    res.status(400).json({ error: e?.message || "Falha ao distribuir a cota mensal." });
  }
});

// GRADE FURADA / REPOSIÇÃO (dados do estoque por loja do ERP): loja que
// TRABALHA o produto (tem outros tamanhos com saldo) mas está ZERADA numa
// variação que outra loja tem sobrando (>= minDonor) → sugestão de
// transferência entre filiais.
router.get("/replenishment", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const scope = RetailStoreScopeService.allowed(orgId, req.user?.userId, req.user?.role);
    res.json(RetailTransferService.replenishmentSuggestions(orgId, {
      minDonor: req.query.minDonor ? parseInt(String(req.query.minDonor), 10) : undefined,
      limit: req.query.limit ? parseInt(String(req.query.limit), 10) : undefined,
      restrictNeedyStoreIds: scope.unrestricted ? undefined : scope.storeIds,
    }));
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// --- Transferências entre lojas (ADR-083, Fase G) ---
// Gated pelo módulo `retail` (como todo /api/retailops). Mutações exigem
// owner/admin, igual às demais operações da rede.
router.get("/transfers", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const status = req.query.status ? String(req.query.status) : undefined;
  try {
    res.json({
      transfers: RetailTransferService.list(orgId, {
        status,
        limit: req.query.limit ? parseInt(String(req.query.limit), 10) : undefined,
        offset: req.query.offset ? parseInt(String(req.query.offset), 10) : undefined,
        storeIds: restrictIds(req) ?? undefined,
      }),
      total: RetailTransferService.count(orgId, { status, storeIds: restrictIds(req) ?? undefined }),
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/transfers/:id", requireStoreAccess(ofTransfer, "any"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const t = RetailTransferService.get(orgId, req.params.id);
  if (!t) return res.status(404).json({ error: "transferência não encontrada" });
  res.json(t);
});

router.post("/transfers", requireRole("owner", "admin"), requireStoreAccess(ofTransferBody, "any"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const t = RetailTransferService.create(orgId, req.body || {}, req.user?.userId);
    res.status(201).json(t);
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.post("/transfers/:id/receive", requireRole("owner", "admin"), requireStoreAccess(ofTransfer, "any"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailTransferService.receive(orgId, req.params.id, { items: req.body?.items }, req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.post("/transfers/:id/cancel", requireRole("owner", "admin"), requireStoreAccess(ofTransfer, "any"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailTransferService.cancel(orgId, req.params.id, req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

// --- Fechamentos ---
router.get("/closings", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ date: today(req), closings: keepMine(req, RetailClosingService.listByDate(orgId, today(req)), (c: any) => c.store_id) });
});

// Política de aprovação do fechamento: por padrão só o dono (e co-admin sem loja) aprova; o dono pode liberar os gerentes de loja.
router.get("/closing-approval-policy", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  if (!req.organizationId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ managerCanApprove: managerMayApprove(req.organizationId) });
});
router.put("/closing-approval-policy", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  if (typeof req.body?.managerCanApprove !== "boolean") return res.status(400).json({ error: "managerCanApprove (boolean) é obrigatório." });
  db.prepare(`UPDATE organization_settings SET retail_manager_can_approve = ? WHERE organization_id = ?`).run(req.body.managerCanApprove ? 1 : 0, orgId);
  res.json({ managerCanApprove: managerMayApprove(orgId) });
});

// Conferência semanal: grade loja × 7 dias (segunda→domingo). ?date= = qualquer
// dia da semana desejada (default hoje). DEVE vir antes de /closings/:id.
router.get("/closings/week", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const anyDate = String(req.query.date || today(req));
  const week = RetailClosingService.listWeek(orgId, anyDate);
  res.json(restrictIds(req) ? { ...week, stores: keepMine(req, week.stores || [], (st: any) => st.store_id) } : week);
});

// Conferência do MÊS (folha × caixa, dia a dia): de onde vem a diferença entre o total do mês e a soma das folhas.
// Somente leitura; registrada ANTES de "/closings/:id" (senão "month-check" casaria como id). Gerente vê só as lojas dele.
router.get("/closings/month-check", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month || "")) ? String(req.query.month) : todaySP().slice(0, 7);
  try { res.json(RetailMonthCheckService.month(orgId, month, restrictIds(req))); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.get("/closings/:id", requireStoreAccess(ofClosing), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const c = RetailClosingService.get(orgId, req.params.id);
  if (!c) return res.status(404).json({ error: "closing_not_found" });
  res.json(c);
});

// Abre (ou devolve) o fechamento pendente de uma loja no dia.
router.post("/closings", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { storeId, closingDate } = req.body || {};
  if (!storeId || !closingDate) return res.status(400).json({ error: "storeId e closingDate são obrigatórios" });
  // Isolamento: a loja precisa ser desta organização (antes criava fechamento apontando para loja de OUTRA org).
  if (!RetailStoreService.get(orgId, String(storeId))) return res.status(404).json({ error: "store_not_found" });
  res.status(201).json(RetailClosingService.getOrCreate(orgId, storeId, closingDate));
});

// Registra o total informado + itens e calcula o desvio vs cota (manual; a via
// WhatsApp/IA entra na Fase C chamando este mesmo caminho).
router.post("/closings/:id/inform", requireRole("owner", "admin"), requireStoreAccess(ofClosing), blockEditApproved, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { informedTotal, items } = req.body || {};
  try {
    const c = RetailClosingService.setInformed(orgId, req.params.id, { informedTotal: Number(informedTotal || 0), items, source: "manual" }, req.user?.userId);
    if (!c) return res.status(404).json({ error: "closing_not_found" });
    res.json(c);
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

// QUOTA-003: define/corrige a COTA DA LOJA no dia deste fechamento (ex.: digitar
// os 3.800 da folha por cima de um palpite do PDV). Atualiza o snapshot do
// fechamento pra tela refletir na hora. Devolve o fechamento atualizado.
router.post("/closings/:id/quota", requireRole("owner", "admin"), requireStoreAccess(ofClosing), blockEditApproved, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const amount = Number(req.body?.amount);
  if (!Number.isFinite(amount) || amount < 0) return res.status(400).json({ error: "amount (número >= 0) obrigatório" });
  const c = RetailClosingService.get(orgId, String(req.params.id));
  if (!c) return res.status(404).json({ error: "closing_not_found" });
  RetailQuotaService.setForDate(orgId, c.store_id, c.closing_date, amount, "manual", req.user?.userId);
  res.json(RetailClosingService.get(orgId, String(req.params.id)));
});

// CLOSE-003: exclui o fechamento do dia da loja (e a cota do dia) — pra limpar
// um lançamento errado. A coluna Cota da tela vem do snapshot do fechamento.
router.delete("/closings/:id", requireRole("owner", "admin"), requireStoreAccess(ofClosing), blockEditApproved, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const ok = RetailClosingService.remove(orgId, String(req.params.id), req.user?.userId);
  if (!ok) return res.status(404).json({ error: "closing_not_found" });
  res.json({ ok: true });
});

router.post("/closings/:id/approve", requireRole("owner", "admin"), requireStoreAccess(ofClosing), requireApprovalRight, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const c = RetailClosingService.setStatus(orgId, req.params.id, "approved", req.user?.userId);
  if (!c) return res.status(404).json({ error: "closing_not_found" });
  // Fase C2: o ranking da folha aprovada vira vendas por vendedor (base da
  // comissão/corrida) — best-effort, a aprovação não falha por causa disso.
  let syncedSellers = 0;
  try { syncedSellers = RetailClosingService.syncRankingToSellerSales(orgId, req.params.id, req.user?.userId); } catch { /* noop */ }
  res.json({ ...c, syncedSellers });
});

router.post("/closings/:id/reject", requireRole("owner", "admin"), requireStoreAccess(ofClosing), requireApprovalRight, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const c = RetailClosingService.setStatus(orgId, req.params.id, "rejected", req.user?.userId);
  if (!c) return res.status(404).json({ error: "closing_not_found" });
  res.json(c);
});

// Fase C2 — fechamento noturno COMPLETO (a folha da loja em forma estruturada):
// dinheiro/PIX, crédito e débito POR BANDEIRA, despesas, ranking por vendedor
// (valor/AT/peças), cadastros, boletas, malote, prêmio do dia e conferência
// com o resumo do POS. O total é derivado; divergências viram flags (D4).
router.post("/closings/:id/detailed", requireRole("owner", "admin"), requireStoreAccess(ofClosing), blockEditApproved, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const c = RetailClosingService.get(orgId, req.params.id);
  if (!c) return res.status(404).json({ error: "closing_not_found" });
  try {
    res.json(RetailClosingService.submitDetailed(orgId, c.store_id, c.closing_date, req.body?.details || {}, { source: "manual" }, req.user?.userId));
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

// Bandeiras de cartão da loja (o formulário da folha monta os campos por elas).
router.get("/stores/:id/card-brands", requireStoreAccess(inParam("id")), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  if (!RetailStoreService.get(orgId, req.params.id)) return res.status(404).json({ error: "store_not_found" });
  res.json(RetailClosingService.getCardBrands(orgId, req.params.id));
});

router.put("/stores/:id/card-brands", requireRole("owner", "admin"), requireStoreAccess(inParam("id")), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  if (!RetailStoreService.get(orgId, req.params.id)) return res.status(404).json({ error: "store_not_found" });
  try { res.json(RetailClosingService.setCardBrands(orgId, req.params.id, req.body || {}, req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

// --- Boletas em tempo real (Fase C3) ----------------------------------------
// O talão manuscrito continua; o clique registra a HORA real de cada venda.
router.get("/boletas/day", requireStoreAccess(inQuery()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const storeId = String(req.query.storeId || "");
  if (!storeId) return res.status(400).json({ error: "storeId obrigatório" });
  // TIME-003/BOL-001: se o cliente não pedir um dia histórico específico, o
  // servidor usa a DATA COMERCIAL do fuso da org (não o "hoje" UTC do navegador).
  const rawDay = String(req.query.day || "").slice(0, 10);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(rawDay) ? rawDay : BusinessTimeService.businessDate(orgId);
  if (!RetailStoreService.get(orgId, storeId)) return res.status(404).json({ error: "store_not_found" });
  const report = RetailBoletaService.dayReport(orgId, storeId, day) as any;
  res.json({ ...report, businessDate: BusinessTimeService.businessDate(orgId), timezone: BusinessTimeService.timezoneFor(orgId), serverTimestamp: new Date().toISOString() });
});

// BOL-006: auditoria "5 produtos por boleta" a partir dos itens do PDV.
router.get("/boletas/line-audit", requireStoreAccess(inQuery()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const storeId = String(req.query.storeId || "");
  if (!storeId) return res.status(400).json({ error: "storeId obrigatório" });
  const rawDay = String(req.query.day || "").slice(0, 10);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(rawDay) ? rawDay : BusinessTimeService.businessDate(orgId);
  if (!RetailStoreService.get(orgId, storeId)) return res.status(404).json({ error: "store_not_found" });
  res.json(RetailBoletaService.lineAudit(orgId, storeId, day));
});

// Abre o dia com o nº inicial do talão (gestão).
router.post("/boletas/day/open", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { storeId, initialNumber } = req.body || {};
  if (!storeId) return res.status(400).json({ error: "storeId obrigatório" });
  if (!RetailStoreService.get(orgId, String(storeId))) return res.status(404).json({ error: "store_not_found" });
  // TIME-003: o servidor determina o dia comercial; o cliente não abre outro dia.
  const day = BusinessTimeService.writeDay(orgId);
  try { res.json(RetailBoletaService.openDay(orgId, String(storeId), day, String(initialNumber || ""), req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

// O CLIQUE da venda — SEM requireRole de propósito: o vendedor no balcão
// também registra (a segurança é o gate do módulo + org). Hora é do servidor.
router.post("/boletas/click", requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { storeId, sellerName, idempotencyKey } = req.body || {};
  if (!storeId) return res.status(400).json({ error: "storeId obrigatório" });
  if (!RetailStoreService.get(orgId, String(storeId))) return res.status(404).json({ error: "store_not_found" });
  // TIME-003: dia comercial autoritativo do servidor; a hora do clique é do servidor.
  const day = BusinessTimeService.writeDay(orgId);
  // BOL-002: idempotencyKey (gerada no dispositivo) faz retry/double-click
  // devolverem o mesmo evento em vez de consumir outro número.
  try { res.status(201).json(RetailBoletaService.click(orgId, String(storeId), day, { sellerName, idempotencyKey }, req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

// BOL-005: histórico curto (leitura) — últimos N dias com boletas da loja.
router.get("/boletas/history", requireStoreAccess(inQuery()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const storeId = String(req.query.storeId || "");
  if (!storeId) return res.status(400).json({ error: "storeId obrigatório" });
  if (!RetailStoreService.get(orgId, storeId)) return res.status(404).json({ error: "store_not_found" });
  const limit = Math.max(1, Math.min(31, parseInt(String(req.query.limit || "7"), 10) || 7));
  res.json({ history: RetailBoletaService.history(orgId, storeId, limit) });
});

// Desfaz o ÚLTIMO clique (misclick) — gestão.
router.post("/boletas/click/:id/cancel", requireRole("owner", "admin"), requireStoreAccess(ofBoletaEvent), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailBoletaService.cancelClick(orgId, req.params.id, req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

// Fechamento por FOTO (Fase C): a IA lê a folha e preenche o fechamento do dia
// da loja, calculando o desvio vs cota. NÃO aprova — baixa confiança vira
// 'needs_review' para a conferência humana. Body: storeId, date (opcional).
router.post("/closings/scan", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  if (!isAIConfigured()) return res.status(400).json({ error: "IA não configurada nesta instância." });
  closingUpload.single("file")(req, res, async (err: any) => {
    if (err) return res.status(400).json({ error: err.message || "Falha no upload." });
    const file = (req as any).file;
    if (!file) return res.status(400).json({ error: "Nenhuma imagem enviada." });
    const storeId = String(req.body?.storeId || "");
    const date = String(req.body?.date || todaySP());
    if (!storeId) return res.status(400).json({ error: "storeId é obrigatório" });
    if (!storeAllowed(req, storeId)) return res.status(403).json({ error: "Esta loja não está entre as suas lojas." });
    if (!RetailStoreService.get(orgId, storeId)) return res.status(404).json({ error: "store_not_found" });
    // CLOSE-002: trava — loja de folga geral no dia não recebe fechamento nem por foto.
    if (RetailClosingService.isStoreClosedOnDate(orgId, storeId, String(date).slice(0, 10))) {
      return res.status(400).json({ error: "Loja fechada nesse dia (todos de folga na escala) — não é possível informar fechamento." });
    }
    try {
      const processed = await sharp(file.buffer).rotate().resize(2000, 2000, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
      let imageUrl: string | null = null;
      try { fs.mkdirSync(MEDIA_DIR, { recursive: true }); const name = `${randomUUID()}.jpg`; fs.writeFileSync(path.join(MEDIA_DIR, name), processed); imageUrl = `/media/${name}`; } catch { /* best-effort */ }
      const out = await RetailClosingService.submitFromImage(orgId, storeId, date, processed.toString("base64"), "image/jpeg", { source: "image_ocr", imageUrl }, req.user?.userId);
      res.json(out);
    } catch (e: any) {
      console.error("[Retail Closing Scan] erro", e);
      res.status(500).json({ error: "Falha ao ler a folha de fechamento com a IA. Tente uma foto mais nítida ou informe os valores manualmente." });
    }
  });
});

// --- Checklist diário ---
router.get("/tasks", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ date: today(req), tasks: keepMine(req, RetailTaskService.listByDate(orgId, today(req)), (t: any) => t.store_id) });
});

router.post("/tasks/generate-day", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const date = String(req.body?.date || today(req));
  res.json({ date, created: RetailTaskService.generateDay(orgId, date) });
});

router.post("/tasks/:id/mark-submitted", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const t = RetailTaskService.markSubmitted(orgId, req.params.id, { contactId: req.body?.contactId, attachmentUrl: req.body?.attachmentUrl }, req.user?.userId);
  if (!t) return res.status(404).json({ error: "task_not_found" });
  res.json(t);
});

// --- Estoque por loja + alertas de negativo (Fase F) ---
router.get("/stock/negative", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const scope = RetailStoreScopeService.allowed(orgId, req.user?.userId, req.user?.role);
  const reqStore = req.query.storeId ? String(req.query.storeId) : undefined;
  if (reqStore && !scope.unrestricted && !scope.storeIds.includes(reqStore)) {
    return res.status(403).json({ error: "store_out_of_scope" });
  }
  const { total, items } = RetailInventoryService.listNegative(orgId, {
    storeId: reqStore,
    q: req.query.q ? String(req.query.q) : undefined,
    limit: req.query.limit ? parseInt(String(req.query.limit), 10) : undefined,
    offset: req.query.offset ? parseInt(String(req.query.offset), 10) : undefined,
    restrictStoreIds: scope.unrestricted ? undefined : scope.storeIds,
  });
  res.json({ total, items });
});

// F1.3 — diagnóstico do estoque negativo por ocorrência, agrupado por causa provável × loja. Respeita a trava de loja.
router.get("/stock/negative/diagnosis", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const scope = RetailStoreScopeService.allowed(orgId, req.user?.userId, req.user?.role);
  const reqStore = req.query.storeId ? String(req.query.storeId) : undefined;
  if (reqStore && !scope.unrestricted && !scope.storeIds.includes(reqStore)) return res.status(403).json({ error: "store_out_of_scope" });
  res.json(NegativeStockDiagnosisService.diagnose(orgId, { storeId: reqStore, restrictStoreIds: scope.unrestricted ? undefined : scope.storeIds }));
});
// F1.3 — estratégia de reposição (continuous_replenishment | collection_sellout). Leitura livre; troca só owner/admin.
router.get("/stock/replenishment-strategy", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ strategy: RetailReplenishmentStrategyService.strategy(orgId) });
});
router.put("/stock/replenishment-strategy", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json({ strategy: RetailReplenishmentStrategyService.setStrategy(orgId, String(req.body?.strategy || ""), req.user?.userId) }); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

// ADR-206 F5.2 — Arquétipo Operacional: o modelo de operação (Moda — coleção × reposição contínua) preenche, como DEFAULT, o que a empresa
// não definiu sozinha (organização > arquétipo > vertical > plataforma). Leitura livre; escolher exige escopo de rede (como a estratégia de reposição) e é só de PESSOA.
router.get("/archetype", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(BusinessArchetypeService.explain(orgId));
});
router.put("/archetype", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const raw = req.body?.archetype;
  const out = BusinessArchetypeService.select(orgId, raw === null || raw === "" ? null : String(raw), req.user?.userId);
  if (!out.ok) return res.status(400).json({ error: out.error });
  res.json(BusinessArchetypeService.explain(orgId));
});

// ADR-206 F5.6 — onboarding conversacional: o dono descreve a operação em texto livre e recebe uma SUGESTÃO de modelo (nunca aplica);
// confirmar é ato de pessoa e usa o mesmo escopo da escolha do arquétipo.
router.post("/archetype/interview", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(ArchetypeInterviewService.interpret(orgId, req.body?.text));
});
router.post("/archetype/interview/confirm", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const out = ArchetypeInterviewService.confirm(orgId, String(req.body?.archetype || ""), req.user?.userId, { answerText: req.body?.text });
  if (!out.ok) return res.status(400).json({ error: out.error });
  res.json({ ...out, ...BusinessArchetypeService.explain(orgId) });
});

router.get("/stock/by-store/:storeId", requireStoreAccess(inParam("storeId")), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ items: RetailInventoryService.byStore(orgId, req.params.storeId) });
});

// PROPOSTAS DE SOLUÇÃO DO GERENTE (LEARN, ADR-174). Criar/listar/submeter: qualquer
// usuário autenticado (o gerente propõe). Aprovar/promover/rejeitar: owner/admin.
const authorized = (req: AuthRequest) => ["owner", "admin"].includes(req.user?.role);
router.get("/solution-proposals", (req: AuthRequest, res): any => {
  const orgId = req.organizationId; if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ proposals: ManagerSolutionService.list(orgId, { state: req.query.state ? String(req.query.state) : undefined }) });
});
router.get("/solution-proposals/:id", (req: AuthRequest, res): any => {
  const orgId = req.organizationId; if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const p = ManagerSolutionService.get(orgId, req.params.id);
  if (!p) return res.status(404).json({ error: "not_found" });
  res.json(p);
});
router.post("/solution-proposals", (req: AuthRequest, res): any => {
  const orgId = req.organizationId; if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.status(201).json(ManagerSolutionService.create(orgId, req.body || {}, req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});
router.post("/patterns/:patternId/solution-proposals", (req: AuthRequest, res): any => {
  const orgId = req.organizationId; if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.status(201).json(ManagerSolutionService.create(orgId, { ...(req.body || {}), refType: "pattern", refId: req.params.patternId }, req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});
// LEARN-006: recupera soluções validadas relevantes a um padrão (com procedência
// + cautela). Read-only; qualquer usuário autenticado.
router.get("/patterns/:patternId/solutions", (req: AuthRequest, res): any => {
  const orgId = req.organizationId; if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ solutions: ManagerSolutionRetrievalService.forPattern(orgId, req.params.patternId) });
});
const solutionOp = (name: string, fn: (orgId: string, id: string, req: AuthRequest) => any, gated: boolean) => {
  const handler = (req: AuthRequest, res: any): any => {
    const orgId = req.organizationId; if (!orgId) return res.status(401).json({ error: "Unauthorized" });
    try {
      const out = fn(orgId, req.params.id, req);
      if (!out) return res.status(404).json({ error: "not_found" });
      res.json(out);
    } catch (e: any) { res.status(400).json({ error: e.message }); }
  };
  gated ? router.post(`/solution-proposals/:id/${name}`, requireRole("owner", "admin"), handler) : router.post(`/solution-proposals/:id/${name}`, handler);
};
solutionOp("submit", (o, id, req) => ManagerSolutionService.submit(o, id, req.user?.userId), false);
solutionOp("approve-test", (o, id, req) => ManagerSolutionService.approveForTest(o, id, req.user?.userId, authorized(req)), true);
solutionOp("start-test", (o, id, req) => ManagerSolutionService.startTest(o, id, req.body?.actionTaskId, req.user?.userId), true);
solutionOp("record-outcome", (o, id, req) => ManagerSolutionService.recordOutcome(o, id, { final: req.body?.final, confidence: req.body?.confidence, period: req.body?.period }, req.user?.userId), true);
solutionOp("promote", (o, id, req) => ManagerSolutionService.promote(o, id, req.user?.userId, authorized(req)), true);
solutionOp("reject", (o, id, req) => ManagerSolutionService.reject(o, id, req.body?.reason, req.user?.userId), true);
solutionOp("revoke", (o, id, req) => ManagerSolutionService.revoke(o, id, req.body?.reason, req.user?.userId), true);
solutionOp("archive", (o, id, req) => ManagerSolutionService.archive(o, id, req.user?.userId), true);

// POLÍTICA DE ESTOQUE (INV-004): mínimo/alvo por loja/produto/variante. É o que
// dá sentido a "quanto falta" no estoque negativo. Config = owner/admin (§12.1).
router.get("/stock-policies", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const mineStockPolicy = restrictIds(req);
  if (mineStockPolicy && req.query.storeId !== undefined && String(req.query.storeId) !== "" && !mineStockPolicy.includes(String(req.query.storeId))) return res.status(403).json({ error: "Esta loja não está entre as suas lojas." });
  const policies = RetailStockPolicyService.list(orgId, {
    storeId: req.query.storeId !== undefined ? String(req.query.storeId) : undefined,
    productId: req.query.productId ? String(req.query.productId) : undefined,
  });
  // Gerente de loja: as políticas DA loja dele e as da rede (sem loja = padrão da empresa), nunca as de outra loja.
  res.json({ policies: mineStockPolicy ? policies.filter((p: any) => !p.store_id || mineStockPolicy.includes(p.store_id)) : policies });
});

router.post("/stock-policies", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    res.status(201).json(RetailStockPolicyService.set(orgId, req.body || {}, req.user?.userId));
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.delete("/stock-policies/:id", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const ok = RetailStockPolicyService.remove(orgId, req.params.id, req.user?.userId);
  if (!ok) return res.status(404).json({ error: "policy_not_found" });
  res.json({ ok: true });
});

router.get("/stock/alerts", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ alerts: keepMine(req, RetailInventoryService.listAlerts(orgId, String(req.query.status || "open")), (a: any) => a.store_id) });
});

// Ajuste de saldo por loja (permite negativo → gera alerta). owner/admin.
router.post("/stock/adjust", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { storeId, productServiceId, variantId, quantityAvailable, delta } = req.body || {};
  if (!storeId || !productServiceId) return res.status(400).json({ error: "storeId e productServiceId são obrigatórios" });
  const row = (delta !== undefined && delta !== null)
    ? RetailInventoryService.applyMovement(orgId, storeId, productServiceId, variantId, Number(delta), req.user?.userId)
    : RetailInventoryService.setQuantity(orgId, storeId, productServiceId, variantId, Number(quantityAvailable || 0), 0, req.user?.userId);
  res.json(row);
});

router.post("/stock/alerts/:id/resolve", requireRole("owner", "admin"), requireStoreAccess(ofAlert), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const a = RetailInventoryService.resolveAlert(orgId, req.params.id, req.body?.note, req.user?.userId);
  if (!a) return res.status(404).json({ error: "alert_not_found" });
  res.json(a);
});

// --- Premiação / comissão (Fase G) ---
router.get("/commission/rules", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ rules: RetailCommissionService.listRules(orgId) });
});

router.post("/commission/rules", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { name, scope, period, calculationType, config, storeId } = req.body || {};
  if (!name || !calculationType) return res.status(400).json({ error: "name e calculationType são obrigatórios" });
  res.status(201).json(RetailCommissionService.createRule(orgId, { name, scope, period, calculationType, config, storeId }, req.user?.userId));
});

router.patch("/commission/rules/:id", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const r = RetailCommissionService.setRuleActive(orgId, req.params.id, req.body?.active !== false, req.user?.userId);
  if (!r) return res.status(404).json({ error: "rule_not_found" });
  res.json(r);
});

router.get("/commission/runs", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ runs: RetailCommissionService.listRuns(orgId) });
});

// Relatório consolidado do período (por vendedor/produto/loja) — só leitura.
router.get("/commission/report", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const start = String(req.query.start || ""), end = String(req.query.end || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return res.status(400).json({ error: "start e end (YYYY-MM-DD) obrigatórios" });
  // Fonte 'race' → espelha a Corrida (apuração mensal do "Configurar a corrida"),
  // usando o mês de `start`; senão, o relatório clássico pelas Regras de comissão.
  if (RetailCommissionService.reportSource(orgId) === "race") {
    return res.json(RetailCommissionRaceService.reportView(orgId, start.slice(0, 7)));
  }
  res.json(RetailCommissionService.report(orgId, start, end));
});

// Fonte do bloco "Comissão total do período": 'race' (espelha a Corrida) ou
// 'rules' (Regras de comissão). Owner/admin liga.
router.get("/commission/report-source", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ source: RetailCommissionService.reportSource(orgId) });
});
router.put("/commission/report-source", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const fromRace = req.body?.fromRace === true || String(req.body?.fromRace) === "true";
  res.json({ source: RetailCommissionService.setReportSource(orgId, fromRace, req.user?.userId) });
});

// Extrato por LOJA e por VENDEDOR ("rodar o comando" do dono da rede): loja e
// vendedor opcionais (sem filtro = rede toda); período qualquer, inclusive
// parcial dentro do mês (ex.: 1º ao dia 15) para saber o quanto já acumulou.
router.get("/commission/store-report", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const start = String(req.query.start || ""), end = String(req.query.end || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return res.status(400).json({ error: "start e end (YYYY-MM-DD) obrigatórios" });
  const storeId = req.query.storeId ? String(req.query.storeId) : null;
  const sellerKey = req.query.sellerKey ? String(req.query.sellerKey) : null;
  res.json(RetailCommissionService.storeSellerExtract(orgId, start, end, { storeId, sellerKey }));
});

router.get("/commission/runs/:id", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const run = RetailCommissionService.getRun(orgId, req.params.id);
  if (!run) return res.status(404).json({ error: "run_not_found" });
  res.json(run);
});

// Gera a PRÉVIA do período (draft).
router.post("/commission/runs", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { periodStart, periodEnd } = req.body || {};
  if (!periodStart || !periodEnd) return res.status(400).json({ error: "periodStart e periodEnd são obrigatórios" });
  res.status(201).json(RetailCommissionService.createRun(orgId, periodStart, periodEnd, req.user?.userId));
});

// Compara com a premiação informada manualmente (divergências).
router.post("/commission/runs/:id/compare", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const run = RetailCommissionService.compare(orgId, req.params.id, req.body?.expected || [], req.user?.userId);
  if (!run) return res.status(404).json({ error: "run_not_found" });
  res.json(run);
});

// Aprovação SEMPRE humana (D7).
router.post("/commission/runs/:id/approve", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const run = RetailCommissionService.setStatus(orgId, req.params.id, "approved", req.user?.userId);
  if (!run) return res.status(404).json({ error: "run_not_found" });
  res.json(run);
});

router.post("/commission/runs/:id/reject", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const run = RetailCommissionService.setStatus(orgId, req.params.id, "rejected", req.user?.userId);
  if (!run) return res.status(404).json({ error: "run_not_found" });
  res.json(run);
});

// Ajuste manual do gerente/dono em item DRAFT: sobrescreve o valor calculado
// (ex.: acordo com o vendedor, correção pontual) — recalcula o total do run.
router.patch("/commission/runs/:runId/items/:itemId", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const amount = Number(req.body?.commissionAmount);
  if (!Number.isFinite(amount) || amount < 0) return res.status(400).json({ error: "commissionAmount inválido (não pode ser negativo)" });
  try {
    const run = RetailCommissionService.updateItem(orgId, req.params.runId, req.params.itemId, { commissionAmount: amount }, req.user?.userId);
    res.json(run);
  } catch (e: any) {
    const map: Record<string, number> = { run_not_found: 404, run_not_editable: 409, item_not_found: 404, negative_commission: 400 };
    res.status(map[e?.message] || 400).json({ error: e?.message || "falha" });
  }
});

// Remove um item DRAFT (vendedor/loja fora da apuração) — recalcula o total.
router.delete("/commission/runs/:runId/items/:itemId", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const run = RetailCommissionService.deleteItem(orgId, req.params.runId, req.params.itemId, req.user?.userId);
    res.json(run);
  } catch (e: any) {
    const map: Record<string, number> = { run_not_found: 404, run_not_editable: 409, item_not_found: 404 };
    res.status(map[e?.message] || 400).json({ error: e?.message || "falha" });
  }
});

// --- Corrida de comissão (Fase G2 — modelo CARIOCA) + escala semanal ---------
// Plano efetivo (loja específica > rede '*' > default da planilha CARIOCA).
router.get("/commission/plan", requireOwnerAdmin, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const st = commissionStoreFor(req, req.query.storeId ? String(req.query.storeId) : null);
  if ("error" in st) return res.status(403).json({ error: st.error });
  const storeId = st.storeId;
  try { res.json(RetailCommissionRaceService.getPlan(orgId, storeId, req.query.month ? String(req.query.month) : null)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

router.put("/commission/plan", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  // `month` (YYYY-MM) grava o plano POR COMPETÊNCIA: muda só aquele mês; sem
  // month, mantém o comportamento legado (plano vigente, todos os meses).
  const { storeId, config, month } = req.body || {};
  if (storeId && !RetailStoreService.get(orgId, String(storeId))) return res.status(404).json({ error: "store_not_found" });
  try {
    res.json(RetailCommissionRaceService.savePlan(orgId, storeId ? String(storeId) : null, config, req.user?.userId, month ? String(month) : null));
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});

// Apuração da corrida do mês — SÓ LEITURA, nada persiste (RN-G2-001).
router.get("/commission/race", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const month = String(req.query.month || "");
  if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: "month (YYYY-MM) é obrigatório" });
  const storeId = req.query.storeId ? String(req.query.storeId) : null;
  const mineRace = restrictIds(req);
  if (mineRace && storeId && !mineRace.includes(storeId)) return res.status(403).json({ error: "Esta loja não está entre as suas lojas." });
  // F1.4a — `preview=1` inclui políticas PENDENTES (simulação, nunca paga). Só owner/admin.
  const preview = String(req.query.preview || "") === "1";
  if (preview && !["owner", "admin"].includes(String(req.user?.role || ""))) return res.status(403).json({ error: "forbidden" });
  try { res.json(RetailCommissionRaceService.raceMonth(orgId, month, { storeId, preview, restrictStoreIds: mineRace ?? undefined })); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

// F1.4a — ciclo de vida das políticas de comissão (owner/admin). Proposta ≠ plano vigente:
// pendente NUNCA vira pagamento; só `confirm` (humano) promove.
router.get("/commission/policies", requireOwnerAdmin, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const all = RetailCommissionPolicyService.list(orgId, { month: req.query.month ? String(req.query.month) : null, status: req.query.status ? String(req.query.status) : null });
  const mine = restrictIds(req);
  // Gerente restrito: só propostas/políticas das lojas dele (a da rede inteira, `storeId` nulo, é do dono).
  res.json(mine ? { proposals: all.proposals.filter((p: any) => p.storeId && mine.includes(p.storeId)), live: all.live.filter((p: any) => p.storeId && mine.includes(p.storeId)) } : all);
});
router.post("/commission/policies/proposals", requireOwnerAdmin, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const st = commissionStoreFor(req, req.body?.storeId ?? null);
  if ("error" in st) return res.status(403).json({ error: st.error });
  // Gerente restrito só propõe pra loja dele e SEMPRE manual (a importação por IA é do dono).
  try { res.status(201).json(RetailCommissionPolicyService.propose(orgId, { storeId: st.storeId, month: req.body?.month ?? null, config: req.body?.config, source: scopeOf(req).unrestricted ? req.body?.source : "manual", sourceRef: req.body?.sourceRef ?? null, note: req.body?.note ?? null, submit: !!req.body?.submit }, req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});
// F1.4b — importação por IA de regras coladas em texto: SÓ cria PROPOSTA (draft). Nunca ativa/paga; confirmar é gesto do dono.
router.post("/commission/policies/import", requireNetworkScope, async (req: AuthRequest, res): Promise<any> => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const r = await RetailCommissionImportService.interpret(orgId, { text: String(req.body?.text ?? ""), storeId: req.body?.storeId ?? null, month: req.body?.month ?? null, sourceRef: req.body?.sourceRef ?? null }, req.user?.userId);
    res.status(r.created === true ? 201 : (r.error === "llm_unavailable" ? 503 : 422)).json(r);
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});
router.post("/commission/policies/proposals/:id/submit", requireOwnerAdmin, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const mine = restrictIds(req);
  if (mine) { const pr = RetailCommissionPolicyService.get(orgId, req.params.id); if (!pr || !pr.storeId || !mine.includes(pr.storeId) || pr.createdBy !== req.user?.userId) return res.status(403).json({ error: "Você só mexe nas propostas que você mesmo criou, da sua loja." }); }
  try { res.json(RetailCommissionPolicyService.submit(orgId, req.params.id, req.user?.userId)); }
  catch (e: any) { res.status(/invalid_transition/.test(e.message) ? 409 : 400).json({ error: e.message }); }
});
router.post("/commission/policies/proposals/:id/confirm", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailCommissionPolicyService.confirm(orgId, req.params.id, req.user?.userId || null)); }
  catch (e: any) { res.status(/invalid_transition/.test(e.message) ? 409 : 400).json({ error: e.message }); }
});
router.post("/commission/policies/proposals/:id/archive", requireOwnerAdmin, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const mine = restrictIds(req);
  if (mine) { const pr = RetailCommissionPolicyService.get(orgId, req.params.id); if (!pr || !pr.storeId || !mine.includes(pr.storeId) || pr.createdBy !== req.user?.userId) return res.status(403).json({ error: "Você só mexe nas propostas que você mesmo criou, da sua loja." }); }
  try { res.json(RetailCommissionPolicyService.archiveProposal(orgId, req.params.id, req.user?.userId, req.body?.reason ?? null)); }
  catch (e: any) { res.status(/invalid_transition/.test(e.message) ? 409 : 400).json({ error: e.message }); }
});
router.post("/commission/policies/archive-live", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailCommissionPolicyService.archiveLive(orgId, { storeId: req.body?.storeId ?? null, month: req.body?.month ?? null }, req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

// Placar por vendedor: realizado vs cota em DIA/SEMANA/QUINZENA/MÊS (cota semanal
// como base). Só leitura. `date` opcional = dia de referência (default hoje).
router.get("/seller-scoreboard", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const storeId = String(req.query.storeId || "");
  if (!storeId) return res.status(400).json({ error: "storeId é obrigatório" });
  // 19/09/2026 — trava de loja (ADR-173) imposta AQUI também: o seletor da aba
  // já filtrava, mas a API aceitava qualquer storeId da org — um gerente
  // restrito que soubesse o id de outra loja lia o placar dela.
  if (!RetailStoreScopeService.canAccessStore(orgId, req.user?.userId, req.user?.role, storeId)) {
    return res.status(403).json({ error: "Sem permissão para esta loja." });
  }
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || "")) ? String(req.query.date) : todaySP();
  try {
    const board = RetailCommissionRaceService.sellerPeriodScoreboard(orgId, storeId, date);
    // Preferência da empresa: esconder a coluna QUINZENA (a quinzena segue
    // calculada; o flag só controla a EXIBIÇÃO — a decisão de mostrar é da UI).
    const pref = db.prepare(`SELECT retail_scoreboard_hide_fortnight AS h FROM organization_settings WHERE organization_id = ?`).get(orgId) as any;
    res.json({ ...board, hideFortnight: Number(pref?.h || 0) === 1 });
  }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

// Sinalização de META por vendedor: sequência de meses fechados abaixo da meta
// (só meses com meta cadastrada), com escala de acompanhamento (ok/attention/
// critical/action). Read-only. Alimenta a coluna "Situação" da aba Metas.
router.get("/seller-goal-signals", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const storeId = String(req.query.storeId || "");
  if (!storeId) return res.status(400).json({ error: "storeId é obrigatório" });
  // Trava de loja (ADR-173) — mesmo motivo do /seller-scoreboard acima.
  if (!RetailStoreScopeService.canAccessStore(orgId, req.user?.userId, req.user?.role, storeId)) {
    return res.status(403).json({ error: "Sem permissão para esta loja." });
  }
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || "")) ? String(req.query.date) : todaySP();
  try { res.json(RetailCommissionRaceService.sellerGoalSignals(orgId, storeId, date)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

// F1.6b — parcial das 16h (loja e rede). Preview do que o gestor recebe. owner/admin (dinheiro §73).
router.get("/afternoon-brief", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || "")) ? String(req.query.date) : todaySP();
  try { const snapshot = RetailAfternoonBriefService.snapshot(orgId, date); res.json({ snapshot, text: RetailAfternoonBriefService.text(snapshot), enabled: RetailAfternoonBriefService.enabled(orgId) }); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});
router.put("/afternoon-brief/enabled", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ enabled: RetailAfternoonBriefService.setEnabled(orgId, !!req.body?.enabled) });
});

// F1.6a/c — cota da manhã e fechamento da noite por loja. Preview do que o gestor recebe. owner/admin (dinheiro §73).
router.get("/day-brief", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || "")) ? String(req.query.date) : todaySP();
  try {
    const night = RetailDayBriefService.nightSnapshot(orgId, date);
    res.json({ morning: RetailDayBriefService.morningQuotas(orgId, date), night, nightText: RetailDayBriefService.nightText(night), nightEnabled: RetailDayBriefService.enabled(orgId) });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});
// PRD Fase 1 §12 — meta MENSAL por loja/competência como dado (alimenta "Mês X / meta" do fechamento da noite). owner/co-admin sem loja.
router.get("/monthly-goals", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month || "")) ? String(req.query.month) : todaySP().slice(0, 7);
  try {
    const goals = RetailMonthlyGoalService.list(orgId, month);
    const stores = (db.prepare(`SELECT id, name FROM retail_stores WHERE organization_id = ? AND active = 1 ORDER BY name`).all(orgId) as any[])
      .map((st) => ({ storeId: st.id, storeName: st.name, goalAmount: goals.find((g) => g.storeId === st.id)?.goalAmount ?? null }));
    // gerente de loja: só a meta da loja dele, SOMENTE LEITURA (`canEdit:false`) — quem define é o dono; ele confere e contesta.
    res.json({ month, canEdit: scopeOf(req).unrestricted, stores: keepMine(req, stores, (x: any) => x.storeId) });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});
// Gerente (ou dono) CONTESTA a meta mensal de uma loja: avisa o dono e a loja (sinal na espinha); não altera a meta.
router.post("/monthly-goals/dispute", requireOwnerAdmin, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const st = commissionStoreFor(req, req.body?.storeId ?? null);
  if ("error" in st) return res.status(403).json({ error: st.error });
  if (!st.storeId) return res.status(400).json({ error: "Escolha a loja." });
  try { res.status(201).json(RetailMonthlyGoalService.dispute(orgId, { storeId: st.storeId, month: String(req.body?.month || ""), note: String(req.body?.note || "") }, req.user?.userId)); }
  catch (e: any) { res.status(e.message === "Loja não encontrada." ? 404 : 400).json({ error: e.message }); }
});
router.put("/monthly-goals", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(RetailMonthlyGoalService.set(orgId, { storeId: String(req.body?.storeId || ""), month: String(req.body?.month || ""), goalAmount: req.body?.goalAmount }, req.user?.userId)); }
  catch (e: any) { res.status(e.message === "Loja não encontrada." ? 404 : 400).json({ error: e.message }); }
});
router.delete("/monthly-goals", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json({ ok: RetailMonthlyGoalService.clear(orgId, String(req.body?.storeId || req.query.storeId || ""), String(req.body?.month || req.query.month || ""), req.user?.userId) }); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});
// S4c-2 — avisos de exceção na Central de Saúde ("sem escala", "vendedores a identificar"): NASCE LIGADO; o dono pode desligar. owner/co-admin sem loja.
router.put("/exception-signals/enabled", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ enabled: RetailExceptionSignalService.setEnabled(orgId, !!req.body?.enabled) });
});
router.put("/night-brief/enabled", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ enabled: RetailDayBriefService.setEnabled(orgId, !!req.body?.enabled) });
});

// Chaves dos resumos por loja (parcial 16h + fechamento da noite) e horário de cada loja — o que o dono liga/ajusta na Central de Saúde.
// `recipients` = quantas pessoas recebem (owner/admin SEM loja, com telefone); 0 = ligar a chave não envia nada.
router.get("/brief-settings", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({
    afternoonEnabled: RetailAfternoonBriefService.enabled(orgId),
    nightEnabled: RetailDayBriefService.enabled(orgId),
    exceptionSignalsEnabled: RetailExceptionSignalService.enabled(orgId),
    defaultNightTime: DEFAULT_NIGHT_TIME,
    recipients: RetailDayBriefService.recipients(orgId).length,
    stores: RetailStoreService.list(orgId).filter((s: any) => s.active).map((s: any) => ({ id: s.id, name: s.name, closingBriefTime: s.closing_brief_time || null })),
  });
});

// F1.5 — meses CONSECUTIVOS abaixo da meta por PESSOA (rede toda, identidade canônica). owner/admin
// (nomeia pessoas). Meses sem meta/ausência são neutros; nada de R$ na resposta de sinal (§73).
router.get("/seller-goal-streaks", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || "")) ? String(req.query.date) : todaySP();
  try {
    const a = SellerGoalStreakService.assess(orgId, date, { monthsBack: req.query.monthsBack ? Number(req.query.monthsBack) : 6 });
    res.json({ ...a, briefText: SellerGoalStreakService.briefText(a), alertsEnabled: SellerGoalStreakService.enabled(orgId) });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});
router.post("/seller-goal-streaks/publish", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(SellerGoalStreakService.publish(orgId, todaySP())); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});
router.put("/seller-goal-streaks/alerts", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ enabled: SellerGoalStreakService.setEnabled(orgId, !!req.body?.enabled) });
});
// Ausências (férias/afastamento) que tornam o mês NÃO elegível pra meta. owner/admin.
router.get("/sellers/:sellerId/absences", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ absences: RetailSellerAbsenceService.list(orgId, req.params.sellerId) });
});
router.post("/sellers/:sellerId/absences", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.status(201).json(RetailSellerAbsenceService.add(orgId, { sellerId: req.params.sellerId, type: req.body?.type, startDate: String(req.body?.startDate || ""), endDate: String(req.body?.endDate || ""), note: req.body?.note ?? null }, req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});
router.delete("/sellers/absences/:id", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ ok: RetailSellerAbsenceService.cancel(orgId, req.params.id, req.user?.userId) });
});

// Preferência da empresa p/ a aba Metas: mostrar/ocultar a coluna QUINZENA.
// owner/admin. Aditivo, opt-in — não altera cálculo, só a exibição.
router.put("/seller-scoreboard/fortnight-visibility", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const hide = req.body?.hide ? 1 : 0;
  db.prepare(`UPDATE organization_settings SET retail_scoreboard_hide_fortnight = ? WHERE organization_id = ?`).run(hide, orgId);
  res.json({ ok: true, hideFortnight: hide === 1 });
});

// Materializa a corrida num RUN draft (aprovação segue humana — D7).
router.post("/commission/race/run", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const month = String(req.body?.month || "");
  if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: "month (YYYY-MM) é obrigatório" });
  try { res.status(201).json(RetailCommissionRaceService.createRaceRun(orgId, month, req.user?.userId)); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});

// Escala semanal da loja (quadro dia × vendedor).
router.get("/schedule", requireStoreAccess(inQuery()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const storeId = String(req.query.storeId || "");
  const start = String(req.query.start || ""), end = String(req.query.end || "");
  if (!storeId || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return res.status(400).json({ error: "storeId, start e end (YYYY-MM-DD) obrigatórios" });
  if (!RetailStoreService.get(orgId, storeId)) return res.status(404).json({ error: "store_not_found" });
  res.json({ storeId, start, end, entries: RetailCommissionRaceService.getSchedule(orgId, storeId, start, end) });
});

router.put("/schedule", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { storeId, start, end, entries } = req.body || {};
  if (!storeId || !/^\d{4}-\d{2}-\d{2}$/.test(String(start)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(end))) return res.status(400).json({ error: "storeId, start e end (YYYY-MM-DD) obrigatórios" });
  if (!Array.isArray(entries)) return res.status(400).json({ error: "entries deve ser uma lista" });
  if (!RetailStoreService.get(orgId, String(storeId))) return res.status(404).json({ error: "store_not_found" });
  res.json({ entries: RetailCommissionRaceService.saveSchedule(orgId, String(storeId), String(start), String(end), entries, req.user?.userId) });
});

// Importa a ESCALA por FOTO: a IA lê a grade e devolve trabalha/folga por dia
// pra CONFERÊNCIA — NÃO salva. O salvamento é o PUT /schedule, após conferir.
router.post("/schedule/scan", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  if (!isAIConfigured()) return res.status(400).json({ error: "IA não configurada nesta instância." });
  closingUpload.single("file")(req, res, async (err: any) => {
    if (err) return res.status(400).json({ error: err.message || "Falha no upload." });
    const file = (req as any).file;
    if (!file) return res.status(400).json({ error: "Nenhuma imagem enviada." });
    const storeId = String((req as any).body?.storeId || "");
    const weekStart = String((req as any).body?.weekStart || "").slice(0, 10);
    if (!storeId) return res.status(400).json({ error: "storeId obrigatório" });
    if (!storeAllowed(req, storeId)) return res.status(403).json({ error: "Esta loja não está entre as suas lojas." });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return res.status(400).json({ error: "weekStart (YYYY-MM-DD, domingo) obrigatório" });
    if (!RetailStoreService.get(orgId, storeId)) return res.status(404).json({ error: "store_not_found" });
    // 7 datas da semana (domingo→sábado) em UTC — evita off-by-one de fuso.
    const base = new Date(`${weekStart}T00:00:00Z`);
    const weekDates = Array.from({ length: 7 }, (_, i) => new Date(base.getTime() + i * 86400000).toISOString().slice(0, 10));
    try {
      const processed = await sharp(file.buffer).rotate().resize(2200, 2200, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
      const out = await RetailScheduleImportService.extractFromImage(orgId, storeId, processed.toString("base64"), "image/jpeg", weekDates);
      res.json({ ...out, weekStart, weekDates });
    } catch (e: any) {
      console.error("[Retail Schedule Scan] erro", e);
      res.status(500).json({ error: "Falha ao ler a escala com a IA. Tente uma foto mais nítida ou preencha a escala manualmente." });
    }
  });
});

router.post("/schedule/copy-week", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { storeId, fromStart, toStart, days } = req.body || {};
  if (!storeId || !/^\d{4}-\d{2}-\d{2}$/.test(String(fromStart)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(toStart))) return res.status(400).json({ error: "storeId, fromStart e toStart (YYYY-MM-DD) obrigatórios" });
  if (!RetailStoreService.get(orgId, String(storeId))) return res.status(404).json({ error: "store_not_found" });
  res.json({ entries: RetailCommissionRaceService.copyScheduleWeek(orgId, String(storeId), String(fromStart), String(toStart), Number(days) || 7, req.user?.userId) });
});

// Template de folga por vendedor (Fase G2b) — "Rafaela sempre segunda".
router.get("/schedule/off-pattern", requireStoreAccess(inQuery()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const storeId = String(req.query.storeId || "");
  if (!storeId) return res.status(400).json({ error: "storeId obrigatório" });
  if (!RetailStoreService.get(orgId, storeId)) return res.status(404).json({ error: "store_not_found" });
  res.json({ storeId, patterns: RetailScheduleTemplateService.list(orgId, storeId) });
});

router.put("/schedule/off-pattern", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { storeId, patterns } = req.body || {};
  if (!storeId) return res.status(400).json({ error: "storeId obrigatório" });
  if (!Array.isArray(patterns)) return res.status(400).json({ error: "patterns deve ser uma lista" });
  if (!RetailStoreService.get(orgId, String(storeId))) return res.status(404).json({ error: "store_not_found" });
  res.json({ patterns: RetailScheduleTemplateService.save(orgId, String(storeId), patterns as any[], req.user?.userId) });
});

// Aplica o template no intervalo (só insere 'off' onde a grade tá vazia).
router.post("/schedule/apply-template", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { storeId, start, end } = req.body || {};
  if (!storeId || !/^\d{4}-\d{2}-\d{2}$/.test(String(start)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(end))) return res.status(400).json({ error: "storeId, start e end (YYYY-MM-DD) obrigatórios" });
  if (!RetailStoreService.get(orgId, String(storeId))) return res.status(404).json({ error: "store_not_found" });
  try {
    res.json(RetailScheduleTemplateService.applyToRange(orgId, String(storeId), String(start), String(end), req.user?.userId));
  } catch (e: any) { res.status(400).json({ error: e?.message || "falha" }); }
});

// Corte VARIÁVEL das semanas do mês (Fase G2c). GET devolve o override
// cadastrado + o padrão CARIOCA lado a lado, pra UI mostrar "usando o
// override" ou "usando o padrão".
router.get("/month-weeks", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const month = String(req.query.month || "");
  if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: "month (YYYY-MM) obrigatório" });
  const override = RetailMonthWeeksService.getOverride(orgId, month);
  const defaultWeeks = RetailCommissionRaceService.weeksOfMonth(month);
  res.json({ month, override, defaultWeeks, effective: override || defaultWeeks, source: override ? "override" : "default" });
});

router.put("/month-weeks", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { month, weeks } = req.body || {};
  if (!/^\d{4}-\d{2}$/.test(String(month))) return res.status(400).json({ error: "month (YYYY-MM) obrigatório" });
  try {
    const saved = RetailMonthWeeksService.save(orgId, String(month), Array.isArray(weeks) ? weeks : [], req.user?.userId);
    res.json({ month, weeks: saved, source: saved.length > 0 ? "override" : "default" });
  } catch (e: any) { res.status(400).json({ error: e?.message || "falha" }); }
});

// "Quem folga hoje/amanhã" — junta grade lançada 'off' + template do dia.
router.get("/schedule/who-off", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const date = String(req.query.date || "");
  const storeId = req.query.storeId ? String(req.query.storeId) : null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "date (YYYY-MM-DD) obrigatório" });
  const mine = restrictIds(req);
  if (mine && storeId && !mine.includes(storeId)) return res.status(403).json({ error: "Esta loja não está entre as suas lojas." });
  try {
    // Gerente de loja sem storeId: junta só as lojas dele (nunca a rede inteira).
    res.json({ date, sellers: mine && !storeId ? mine.flatMap((id) => RetailScheduleTemplateService.whoIsOff(orgId, date, { storeId: id })) : RetailScheduleTemplateService.whoIsOff(orgId, date, { storeId }) });
  } catch (e: any) { res.status(400).json({ error: e?.message || "falha" }); }
});

// Escala do dia agrupada por loja: quem trabalha (verde) + quem folga (vermelho).
router.get("/schedule/day-roster", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const date = String(req.query.date || "");
  const storeId = req.query.storeId ? String(req.query.storeId) : null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "date (YYYY-MM-DD) obrigatório" });
  const mineRoster = restrictIds(req);
  if (mineRoster && storeId && !mineRoster.includes(storeId)) return res.status(403).json({ error: "Esta loja não está entre as suas lojas." });
  try {
    res.json({ date, stores: mineRoster && !storeId ? mineRoster.flatMap((id) => RetailScheduleTemplateService.dayRoster(orgId, date, { storeId: id })) : RetailScheduleTemplateService.dayRoster(orgId, date, { storeId }) });
  } catch (e: any) { res.status(400).json({ error: e?.message || "falha" }); }
});

// Cota individual do vendedor por semana da corrida.
router.get("/seller-quotas", requireStoreAccess(inQuery()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const storeId = String(req.query.storeId || "");
  const month = String(req.query.month || "");
  if (!storeId || !/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: "storeId e month (YYYY-MM) obrigatórios" });
  if (!RetailStoreService.get(orgId, storeId)) return res.status(404).json({ error: "store_not_found" });
  const weeks = RetailCommissionRaceService.weeksOfMonthFor(orgId, month);
  res.json({ storeId, month, weeks, quotas: RetailCommissionRaceService.listSellerQuotas(orgId, storeId, weeks.map((w) => w.start)) });
});

router.put("/seller-quotas", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { storeId, weekStart, quotas } = req.body || {};
  if (!storeId || !/^\d{4}-\d{2}-\d{2}$/.test(String(weekStart))) return res.status(400).json({ error: "storeId e weekStart (YYYY-MM-DD) obrigatórios" });
  if (!Array.isArray(quotas)) return res.status(400).json({ error: "quotas deve ser uma lista" });
  if (!RetailStoreService.get(orgId, String(storeId))) return res.status(404).json({ error: "store_not_found" });
  res.json({ quotas: RetailCommissionRaceService.setSellerQuotas(orgId, String(storeId), String(weekStart), quotas, req.user?.userId) });
});

// --- Dashboard + acumulado mensal + export (Fase H) ---
router.get("/dashboard/daily", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(RetailDashboardService.daily(orgId, today(req), null, restrictIds(req) ?? undefined));
});

// Conferência de valores por loja/data (dono/admin): abre lado a lado o
// informado, o resumo da Alterdata, as boletas do PDV, o lançamento manual e
// o ranking da folha, com deltas e indícios nomeados. Só leitura.
router.get("/dashboard/money-audit", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const date = String(req.query.date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)))
    return res.status(400).json({ error: "date (YYYY-MM-DD) inválida" });
  try { res.json(RetailMoneyAuditService.day(orgId, date, restrictIds(req) ?? undefined)); }
  catch (e: any) { res.status(500).json({ error: e?.message || "money_audit_failed" }); }
});

// Releitura SOB DEMANDA do resumo da Alterdata para um dia (antídoto do dia
// lido parcial pelo TEF tardio — caso 19/09). Regrava turnos de todas as lojas
// ativas com filial; releitura com turno 0 não apaga valor bom já gravado.
router.post("/dashboard/money-audit/refresh", requireNetworkScope, async (req: AuthRequest, res): Promise<any> => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const date = String(req.body?.date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)))
    return res.status(400).json({ error: "date (YYYY-MM-DD) inválida" });
  try {
    const { AlterdataSyncRunner } = await import("../AlterdataSyncRunner.js");
    res.json(await AlterdataSyncRunner.refreshDayClosings(orgId, date));
  } catch (e: any) { res.status(500).json({ error: e?.message || "refresh_failed" }); }
});

// Informe diário da rede: por loja + total da empresa (aberto por forma de
// pagamento). date opcional (default = hoje).
router.get("/dashboard/informe", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const date = req.query.date ? String(req.query.date) : today(req);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "date (YYYY-MM-DD) inválido" });
  // Gerente de loja (admin COM loja atribuída, ADR-173): o informe lista só a(s) loja(s) dele e o total é só delas.
  const scope = RetailStoreScopeService.allowed(orgId, req.user?.userId, req.user?.role);
  res.json(RetailDashboardService.dailyInforme(orgId, date, scope.unrestricted ? undefined : scope.storeIds));
});

// --- Malote / depósitos de dinheiro (Fase I) ---
// Quem pode MEXER no malote de uma loja: dono/admin, OU o GERENTE lotado NAQUELA
// loja (user_stores — reusa a trava de loja do ADR-173). Ausência de lotação NÃO
// libera (diferente de canAccessStore) — o malote é ação de responsável.
// Admin COM loja atribuída (gerente) só mexe no malote das lojas dele — `admin` sozinho não basta (ADR-173).
const canManageStore = (req: AuthRequest, orgId: string, storeId: string): boolean =>
  req.user?.role === "owner" || (req.user?.role === "admin" && scopeOf(req).unrestricted) || RetailStoreScopeService.isAssignedTo(orgId, req.user?.userId || "", storeId);
const canManageAnyStore = (req: AuthRequest, orgId: string): boolean =>
  ["owner", "admin"].includes(req.user?.role || "") || RetailStoreScopeService.hasAnyAssignment(orgId, req.user?.userId || "");
// Erro de negócio "semana fechada" → 409 com mensagem amigável.
const weekClosedMsg = "Semana fechada — reabra a semana (dono/admin) para lançar ou ajustar.";

// Planilha do mês por loja: dinheiro do dia (do fechamento), saldo em caixa e
// os depósitos com comprovante + a conferência entrou × depositado.
router.get("/cash/ledger", requireStoreAccess(inQuery()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const storeId = String(req.query.storeId || "");
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  if (!storeId) return res.status(400).json({ error: "storeId obrigatório" });
  if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: "month (YYYY-MM) inválido" });
  if (!RetailStoreService.get(orgId, storeId)) return res.status(404).json({ error: "store_not_found" });
  try { res.json(RetailCashDepositService.monthLedger(orgId, storeId, month)); }
  catch (e: any) { res.status(400).json({ error: e?.message || "falha" }); }
});

// Registra um depósito (valor, data, quem) + comprovante opcional (multipart:
// campos no body + arquivo 'receipt'). Dono/admin OU o gerente lotado na loja.
router.post("/cash/deposit", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  closingUpload.single("receipt")(req, res, async (err: any) => {
    if (err) return res.status(400).json({ error: err.message || "Falha no upload." });
    const body = (req as any).body || {};
    const storeId = String(body.storeId || "");
    if (!storeId) return res.status(400).json({ error: "storeId obrigatório" });
    if (!RetailStoreService.get(orgId, storeId)) return res.status(404).json({ error: "store_not_found" });
    if (!canManageStore(req, orgId, storeId)) return res.status(403).json({ error: "Sem permissão para o malote desta loja." });
    let receiptUrl: string | null = null;
    const file = (req as any).file;
    if (file) {
      try {
        const processed = await sharp(file.buffer).rotate().resize(2000, 2000, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
        fs.mkdirSync(MEDIA_DIR, { recursive: true });
        const name = `${randomUUID()}.jpg`;
        fs.writeFileSync(path.join(MEDIA_DIR, name), processed);
        receiptUrl = `/media/${name}`;
      } catch { /* comprovante é best-effort: registra o depósito mesmo sem a foto */ }
    } else if (/^\/media\/[a-f0-9-]+\.jpg$/.test(String(body.receiptUrl || ""))) {
      // Comprovante já salvo no scan (não re-envia o arquivo).
      receiptUrl = String(body.receiptUrl);
    }
    try {
      const dep = RetailCashDepositService.registerDeposit(orgId, storeId, {
        date: String(body.date || ""), amount: Number(body.amount),
        depositor: body.depositor, periodStart: body.periodStart, periodEnd: body.periodEnd, notes: body.notes, receiptUrl,
        kind: body.kind === "retirada" ? "retirada" : "deposito",
      }, req.user?.userId);
      res.status(201).json(dep);
    } catch (e: any) {
      if (e?.message === "week_closed") return res.status(409).json({ error: weekClosedMsg });
      res.status(400).json({ error: e?.message || "falha ao registrar depósito" });
    }
  });
});

// OCR do comprovante: lê valor + data pra PRÉ-PREENCHER o registro (o humano
// confirma). Salva a foto processada em /media e devolve a URL pra o registro
// reaproveitar sem re-enviar o arquivo. NÃO grava depósito.
router.post("/cash/deposit/scan", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  if (!canManageAnyStore(req, orgId)) return res.status(403).json({ error: "Sem permissão para o malote." });
  if (!isAIConfigured()) return res.status(400).json({ error: "IA não configurada nesta instância." });
  closingUpload.single("receipt")(req, res, async (err: any) => {
    if (err) return res.status(400).json({ error: err.message || "Falha no upload." });
    const file = (req as any).file;
    if (!file) return res.status(400).json({ error: "Nenhuma imagem enviada." });
    try {
      const processed = await sharp(file.buffer).rotate().resize(2000, 2000, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
      let receiptUrl: string | null = null;
      try { fs.mkdirSync(MEDIA_DIR, { recursive: true }); const name = `${randomUUID()}.jpg`; fs.writeFileSync(path.join(MEDIA_DIR, name), processed); receiptUrl = `/media/${name}`; } catch { /* best-effort */ }
      let parsed: any = {};
      try { parsed = JSON.parse((await extractDepositFromImage(processed.toString("base64"), "image/jpeg")) || "{}"); } catch { parsed = {}; }
      const valor = Number(parsed?.valor);
      const data = /^\d{4}-\d{2}-\d{2}$/.test(String(parsed?.data)) ? String(parsed.data) : null;
      res.json({ valor: Number.isFinite(valor) && valor > 0 ? Math.round(valor * 100) / 100 : null, data, confidence: Number(parsed?.confidence || 0), receiptUrl });
    } catch (e: any) {
      console.error("[Retail Cash Deposit Scan] erro", e);
      res.status(500).json({ error: "Falha ao ler o comprovante. Anexe a foto e digite o valor manualmente." });
    }
  });
});

router.delete("/cash/deposit/:id", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const dep = db.prepare(`SELECT store_id FROM retail_cash_deposits WHERE organization_id = ? AND id = ?`).get(orgId, String(req.params.id)) as any;
  if (!dep) return res.status(404).json({ error: "deposit_not_found" });
  if (!canManageStore(req, orgId, dep.store_id)) return res.status(403).json({ error: "Sem permissão para o malote desta loja." });
  try {
    const ok = RetailCashDepositService.removeDeposit(orgId, String(req.params.id), req.user?.userId);
    if (!ok) return res.status(404).json({ error: "deposit_not_found" });
    res.json({ ok: true });
  } catch (e: any) {
    if (e?.message === "week_closed") return res.status(409).json({ error: weekClosedMsg });
    res.status(400).json({ error: e?.message || "falha" });
  }
});

// Ajuste manual do dinheiro de um dia (o "pode ajustar"). amount null/vazio limpa.
router.put("/cash/day-override", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { storeId, date, amount } = req.body || {};
  if (!storeId || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return res.status(400).json({ error: "storeId e date (YYYY-MM-DD) obrigatórios" });
  if (!RetailStoreService.get(orgId, String(storeId))) return res.status(404).json({ error: "store_not_found" });
  if (!canManageStore(req, orgId, String(storeId))) return res.status(403).json({ error: "Sem permissão para o malote desta loja." });
  try {
    RetailCashDepositService.setDayOverride(orgId, String(storeId), String(date), amount === "" || amount == null ? null : Number(amount), req.user?.userId);
    res.json({ ok: true });
  } catch (e: any) {
    if (e?.message === "week_closed") return res.status(409).json({ error: weekClosedMsg });
    res.status(400).json({ error: e?.message || "falha" });
  }
});

// Fecha (trava) a SEMANA do malote da loja: snapshot + assinatura + comprovante.
// Dono/admin OU o gerente lotado na loja. Multipart: campos no body + 'receipt'.
router.post("/cash/week/close", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  closingUpload.single("receipt")(req, res, async (err: any) => {
    if (err) return res.status(400).json({ error: err.message || "Falha no upload." });
    const body = (req as any).body || {};
    const storeId = String(body.storeId || "");
    if (!storeId) return res.status(400).json({ error: "storeId obrigatório" });
    if (!RetailStoreService.get(orgId, storeId)) return res.status(404).json({ error: "store_not_found" });
    if (!canManageStore(req, orgId, storeId)) return res.status(403).json({ error: "Sem permissão para o malote desta loja." });
    let receiptUrl: string | null = null;
    const file = (req as any).file;
    if (file) {
      try {
        const processed = await sharp(file.buffer).rotate().resize(2000, 2000, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
        fs.mkdirSync(MEDIA_DIR, { recursive: true });
        const name = `${randomUUID()}.jpg`;
        fs.writeFileSync(path.join(MEDIA_DIR, name), processed);
        receiptUrl = `/media/${name}`;
      } catch { /* comprovante best-effort */ }
    } else if (/^\/media\/[a-f0-9-]+\.jpg$/.test(String(body.receiptUrl || ""))) {
      receiptUrl = String(body.receiptUrl);
    }
    try {
      const wk = RetailCashDepositService.closeWeek(orgId, storeId, {
        weekStart: String(body.weekStart || ""), weekEnd: String(body.weekEnd || ""),
        depositor: body.depositor, notes: body.notes, receiptUrl,
      }, req.user?.userId);
      res.status(201).json(wk);
    } catch (e: any) {
      if (e?.message === "week_already_closed") return res.status(409).json({ error: "Esta semana já está fechada." });
      res.status(400).json({ error: e?.message || "falha ao fechar a semana" });
    }
  });
});

// Reabre (destrava) uma semana fechada. Só dono/admin (o gerente fecha; reabrir
// é decisão do dono — preserva a integridade da conferência).
router.post("/cash/week/reopen", requireRole("owner", "admin"), requireStoreAccess(inBody()), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const { storeId, weekStart } = req.body || {};
  if (!storeId || !/^\d{4}-\d{2}-\d{2}$/.test(String(weekStart))) return res.status(400).json({ error: "storeId e weekStart (YYYY-MM-DD) obrigatórios" });
  const ok = RetailCashDepositService.reopenWeek(orgId, String(storeId), String(weekStart), req.user?.userId);
  if (!ok) return res.status(404).json({ error: "week_not_closed" });
  res.json({ ok: true });
});

router.get("/dashboard/monthly", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  res.json(RetailDashboardService.monthly(orgId, month, restrictIds(req) ?? undefined));
});

// Impact Ledger (ADR-085): valor COMPROVADO em R$ + atividade do mês.
router.get("/impact", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  res.json(RetailImpactService.monthly(orgId, month));
});

// Capital parado em estoque + produtos sem giro (fato, não estimativa).
router.get("/impact/stock-capital", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(RetailImpactService.stockCapital(orgId, Number(req.query.days) || 60));
});

// Painel de valor consolidado (comprovado + atividade + capital parado).
router.get("/impact/summary", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  res.json(RetailImpactService.summary(orgId, month, Number(req.query.days) || 60));
});

// Valor ESTIMADO (tempo devolvido + ruptura evitada) — premissa à vista.
router.get("/impact/estimated", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  const q = req.query;
  res.json(RetailImpactService.estimated(orgId, month, {
    minutesPerReminder: q.minReminder != null ? Number(q.minReminder) : undefined,
    minutesPerAiMessage: q.minAi != null ? Number(q.minAi) : undefined,
    minutesPerClosing: q.minClosing != null ? Number(q.minClosing) : undefined,
    stockMarginPercent: q.margin != null ? Number(q.margin) : undefined,
  }));
});

// Baseline dia-0: comparação "antes → agora" (capital parado, alertas, adoção).
router.get("/impact/baseline", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json(RetailImpactService.baseline(orgId));
});

// Captura explícita do baseline (orgs que ativaram antes deste recurso).
router.post("/impact/baseline/capture", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ captured: RetailImpactService.captureBaseline(orgId), baseline: RetailImpactService.baseline(orgId) });
});

// Tendência: série histórica do painel de valor/adoção (últimos N dias).
router.get("/impact/trend", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ days: Number(req.query.days) || 30, series: RetailImpactService.getTrend(orgId, Number(req.query.days) || 30) });
});

// Export do mês: JSON (rows) por padrão, ou CSV com ?format=csv.
router.get("/dashboard/monthly/export", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  const month = String(req.query.month || new Date().toISOString().slice(0, 7));
  const rows = RetailDashboardService.monthlyClosingRows(orgId, month);
  if (String(req.query.format) === "csv") {
    const csv = rows.map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="fechamentos-${month}.csv"`);
    return res.send(csv);
  }
  res.json({ month, rows });
});

// --- Precificação em lote (ADR-083 E7) — tela "Precificar" no varejo ---
// GET lista: produto + custo médio (notas) + preço + sugestão do motor + venda
// do mês, com semáforo de risco. POST aplica em lote (só owner/admin), com
// histórico versionado (ADR-033) e sem abortar o batch por linha ruim.
// SEC-F13: custo médio + margem absoluta são owner/admin (§73), como o POST /pricing/apply.
router.get("/pricing/products", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    res.json(
      RetailPricingService.listProducts(orgId, {
        markup: req.query.markup != null ? Number(req.query.markup) : undefined,
        period: req.query.period ? String(req.query.period) : undefined,
        limit: req.query.limit != null ? Number(req.query.limit) : undefined,
      })
    );
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/pricing/apply", requireNetworkScope, (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  const userId = req.user?.userId;
  if (!orgId || !userId) return res.status(401).json({ error: "Unauthorized" });
  const raw = Array.isArray(req.body?.items) ? req.body.items : [];
  if (raw.length === 0) return res.status(400).json({ error: "items_required" });
  if (raw.length > 500) return res.status(400).json({ error: "too_many_items" });
  try {
    const out = RetailPricingService.applyBulk(orgId, userId, raw);
    res.json({ ok: true, ...out });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

export default router;
