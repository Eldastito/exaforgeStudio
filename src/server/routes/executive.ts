import { Router } from "express";
import db from "../db.js";
import { AuthRequest, requireRole } from "../middleware/auth.js";
import { ExecutiveAdvisorService } from "../ExecutiveAdvisorService.js";
import { FalaTuAskService } from "../FalaTuAskService.js";
import { ExecutiveVisionService } from "../ExecutiveVisionService.js";
import { ExecutiveBusinessSnapshotService } from "../ExecutiveBusinessSnapshotService.js";
import { ExecutiveConstraintService } from "../ExecutiveConstraintService.js";
import { ExecutiveMissionBridgeService } from "../ExecutiveMissionBridgeService.js";
import { ExecutiveFinanceService } from "../ExecutiveFinanceService.js";
import { KeyPersonDependencyService } from "../KeyPersonDependencyService.js";
import { ExecutiveProactiveService } from "../ExecutiveProactiveService.js";

import { ExecutiveOwnerReportService } from "../ExecutiveOwnerReportService.js";

import { ExecutiveOwnerPdfService } from "../ExecutiveOwnerPdfService.js";

import { ExecutiveOwnerHistoryService } from "../ExecutiveOwnerHistoryService.js";

import { ExecutiveOwnerScheduleService } from "../ExecutiveOwnerScheduleService.js";

import { ExecutiveOwnerDeliveryService } from "../ExecutiveOwnerDeliveryService.js";

import { ExecutiveOwnerConversationService } from "../ExecutiveOwnerConversationService.js";

import { ExecutiveOwnerInterventionService } from "../ExecutiveOwnerInterventionService.js";

import {ExecutiveNetworkDelegationService as Delegation} from "../ExecutiveNetworkDelegationService.js";
import {sendExecutiveInterventionEvidence} from "../ExecutiveInterventionEvidenceAccess.js";
import {ExecutiveInterventionDeliveryCycle as Delivery} from "../ExecutiveInterventionDeliveryCycle.js";
import { ExecutiveOwnerInterventionGovernanceService } from "../ExecutiveOwnerInterventionGovernanceService.js";
import { ExecutiveOwnerInterventionAlertService } from "../ExecutiveOwnerInterventionAlertService.js";

const router = Router();
function interventionGovernanceError(res:any,e:unknown){
 const code=e instanceof Error?e.message:"";
 if(code==="INVALID_QUOTA_BASELINE"||code==="QUOTA_BASELINE_INCOMPLETE")return res.status(400).json({error:"A medição de cota exige uma loja, meta válida e sete dias pareados na semana anterior. Remova a opção se não houver base."});
 if(code==="OWNER_REQUIRED")return res.status(403).json({error:"Acesso exclusivo do proprietário ativo."});
 if(code==="MISSION_NOT_FOUND")return res.status(404).json({error:"Intervenção indisponível."});
 if(code==="INVALID_APPROVAL"||code==="INVALID_RESPONSIBLE")return res.status(400).json({error:"Confira a confirmação, o prazo e o responsável ativo."});
 if(code==="MISSION_LAYER_DISABLED"||code==="INVALID_MISSION_STATE"||code==="ALREADY_APPROVED")return res.status(409).json({error:"A intervenção não pode ser aprovada neste estado. Atualize a consulta."});
 return res.status(500).json({error:"Governança da intervenção indisponível."});
}
router.use((req:AuthRequest,res,next)=>{
 if(!/^\/owner-(?:report|history|schedule|delivery|conversation|interventions)(?:\/|$)/i.test(req.path))return next();
 res.setHeader("Cache-Control","private, no-store");
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string"||!actor)return res.status(401).json({error:"Unauthorized"});
 try{
  if(!db.prepare("SELECT 1 FROM users u JOIN organization_settings o ON o.organization_id=u.organization_id WHERE u.organization_id=? AND u.id=? AND u.role='owner' AND u.global_status='active' AND o.status='active'").get(req.organizationId,actor))return res.status(403).json({error:"Acesso restrito ao proprietário ativo."});
  return next();
 }catch{return res.status(500).json({error:"Autorização indisponível."});}
});
router.post("/owner-interventions/:id/delivery",requireRole("owner"),(req:AuthRequest,res):any=>{
 res.setHeader("Cache-Control","private, no-store");
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string"||!actor)return res.status(401).json({error:"Unauthorized"});
 try{const r=Delivery.record(req.organizationId,actor,String(req.params.id),req.body,true);return res.status(r.created?201:200).json(r);}
 catch(e:unknown){const code=e instanceof Error?e.message:"";if(code==="MEASUREMENT_INVALID")return res.status(400).json({error:"Confira a fonte, os valores e os períodos fechados antes e depois do início."});if(code==="DELIVERY_INVALID")return res.status(400).json({error:"Informe uma decisão válida."});if(["DELIVERY_UNAVAILABLE","DELIVERY_CONFLICT"].includes(code))return res.status(409).json({error:"Decisão indisponível no estado atual."});return interventionGovernanceError(res,e);}
});
router.get("/owner-interventions/:id/evidence/:evidenceId",requireRole("owner"),(req:AuthRequest,res):any=>{
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string"||!actor)return res.status(401).json({error:"Unauthorized"});
 try{return sendExecutiveInterventionEvidence(req.organizationId,actor,String(req.params.id),String(req.params.evidenceId),true,res);}
 catch(e){return interventionGovernanceError(res,e);}
});
router.get("/owner-interventions/alerts",requireRole("owner"),(req:AuthRequest,res):any=>{
 res.setHeader("Cache-Control","private, no-store");
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string")return res.status(401).json({error:"Unauthorized"});
 try{return res.json(ExecutiveOwnerInterventionAlertService.list(req.organizationId,actor));}
 catch(e:unknown){return interventionGovernanceError(res,e);}
});
router.get("/owner-interventions/monitoring",requireRole("owner"),(req:AuthRequest,res):any=>{
 res.setHeader("Cache-Control","private, no-store");
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string")return res.status(401).json({error:"Unauthorized"});
 try{return res.json(ExecutiveOwnerInterventionGovernanceService.monitoring(req.organizationId,actor));}
 catch(e:unknown){return interventionGovernanceError(res,e);}
});
router.get("/owner-interventions/network-delegates",requireRole("owner"),(req:AuthRequest,res):any=>{
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string")return res.status(401).json({error:"Unauthorized"});
 try{return res.json(Delegation.list(req.organizationId,actor));}
 catch(e){return interventionGovernanceError(res,e);}
});
router.put("/owner-interventions/network-delegates/:id",requireRole("owner"),(req:AuthRequest,res):any=>{
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string")return res.status(401).json({error:"Unauthorized"});
 try{return res.json(Delegation.set(req.organizationId,actor,String(req.params.id),req.body?.enabled,req.body?.confirm));}
 catch(e){
  if(e instanceof Error&&e.message==="INVALID_NETWORK_DELEGATION")return res.status(400).json({error:"Escolha um administrador ativo sem lotação e confirme a alteração."});
  return interventionGovernanceError(res,e);
 }
});
router.get("/owner-interventions/responsibles",requireRole("owner"),(req:AuthRequest,res):any=>{
 res.setHeader("Cache-Control","private, no-store");
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string")return res.status(401).json({error:"Unauthorized"});
 try{return res.json(ExecutiveOwnerInterventionGovernanceService.responsibles(req.organizationId,actor));}
 catch(e:unknown){return interventionGovernanceError(res,e);}
});
router.get("/owner-interventions/:id/responsibles",requireRole("owner"),(req:AuthRequest,res):any=>{
 res.setHeader("Cache-Control","private, no-store");
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string")return res.status(401).json({error:"Unauthorized"});
 try{return res.json(ExecutiveOwnerInterventionGovernanceService.eligibleResponsibles(req.organizationId,actor,String(req.params.id)));}
 catch(e:unknown){return interventionGovernanceError(res,e);}
});
router.get("/owner-interventions/:id/governance",requireRole("owner"),(req:AuthRequest,res):any=>{
 res.setHeader("Cache-Control","private, no-store");
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string")return res.status(401).json({error:"Unauthorized"});
 try{
  const result=ExecutiveOwnerInterventionGovernanceService.detail(req.organizationId,actor,String(req.params.id));
  return result?res.json(result):res.status(404).json({error:"Intervenção indisponível."});
 }catch(e:unknown){return interventionGovernanceError(res,e);}
});
router.post("/owner-interventions/:id/approve",requireRole("owner"),(req:AuthRequest,res):any=>{
 res.setHeader("Cache-Control","private, no-store");
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string")return res.status(401).json({error:"Unauthorized"});
 try{
  const result=ExecutiveOwnerInterventionGovernanceService.approve(req.organizationId,actor,String(req.params.id),req.body);
  return res.status(result.created?201:200).json(result);
 }catch(e:unknown){return interventionGovernanceError(res,e);}
});
router.get("/owner-interventions",requireRole("owner"),(req:AuthRequest,res):any=>{
 res.setHeader("Cache-Control","private, no-store");
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string")return res.status(401).json({error:"Unauthorized"});
 try{return res.json(ExecutiveOwnerInterventionService.list(req.organizationId,actor));}
 catch(e:unknown){
  if(e instanceof Error&&e.message==="OWNER_REQUIRED")return res.status(403).json({error:"Acesso exclusivo do proprietário ativo."});
  return res.status(500).json({error:"Propostas de intervenção indisponíveis."});
 }
});
router.post("/owner-interventions/draft",requireRole("owner"),(req:AuthRequest,res):any=>{
 res.setHeader("Cache-Control","private, no-store");
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string")return res.status(401).json({error:"Unauthorized"});
 try{
  const result=ExecutiveOwnerInterventionService.createDraft(req.organizationId,actor,req.body);
  return res.status(result.created?201:200).json(result);
 }catch(e:unknown){
  const code=e instanceof Error?e.message:"";
  if(code==="OWNER_REQUIRED")return res.status(403).json({error:"Acesso exclusivo do proprietário ativo."});
  if(code==="INVALID_PROPOSAL")return res.status(400).json({error:"Confirme os dados e a criação do rascunho compartilhável."});
  if(code==="STALE_PROPOSAL")return res.status(409).json({error:"As evidências mudaram. Atualize as propostas antes de criar."});
  if(code==="MISSION_LAYER_DISABLED")return res.status(409).json({error:"O módulo de missões está desativado."});
  return res.status(500).json({error:"Não foi possível criar o rascunho."});
 }
});
// Confidential report queries are a separate, owner-only read path. Do not
// expose this context to the generic advisor, WhatsApp or external LLMs.
router.post("/owner-conversation",requireRole("owner"),(req:AuthRequest,res):any=>{
 res.setHeader("Cache-Control","private, no-store");
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string")return res.status(401).json({error:"Unauthorized"});
 try{return res.json(ExecutiveOwnerConversationService.answer(req.organizationId,actor,req.body?.question,req.body?.reportId));}
 catch(e:unknown){
  const code=e instanceof Error?e.message:"";
  if(code==="OWNER_REQUIRED")return res.status(403).json({error:"Acesso exclusivo do proprietário ativo."});
  if(code==="INVALID_QUESTION"||code==="INVALID_REPORT")return res.status(400).json({error:"Consulta inválida."});
  return res.status(500).json({error:"Consulta executiva indisponível."});
 }
});
router.get("/owner-delivery",requireRole("owner"),(req:AuthRequest,res):any=>{
 res.setHeader("Cache-Control","private, no-store");
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||!actor)return res.status(401).json({error:"Unauthorized"});
 try{return res.json(ExecutiveOwnerDeliveryService.get(req.organizationId,actor));}catch{return res.status(500).json({error:"Configuração de recebimento indisponível."});}
});
router.put("/owner-delivery",requireRole("owner"),(req:AuthRequest,res):any=>{
 res.setHeader("Cache-Control","private, no-store");
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||!actor)return res.status(401).json({error:"Unauthorized"});
 try{return res.json(ExecutiveOwnerDeliveryService.save(req.organizationId,actor,req.body));}catch{return res.status(400).json({error:"Não foi possível salvar. Confira o telefone, a autorização e o canal de gestão."});}
});
router.get("/owner-schedule",requireRole("owner"),(req:AuthRequest,res):any=>{
 res.setHeader("Cache-Control","private, no-store");
 if(!req.organizationId)return res.status(401).json({error:"Unauthorized"});
 try{return res.json(ExecutiveOwnerScheduleService.get(req.organizationId));}catch{return res.status(500).json({error:"Agendamento indisponível."});}
});
router.put("/owner-schedule",requireRole("owner"),(req:AuthRequest,res):any=>{
 res.setHeader("Cache-Control","private, no-store");
 if(!req.organizationId)return res.status(401).json({error:"Unauthorized"});
 try{return res.json(ExecutiveOwnerScheduleService.save(req.organizationId,req.user?.userId||req.user?.id||null,req.body));}catch{return res.status(400).json({error:"Não foi possível salvar o agendamento. Confira os campos."});}
});

router.get("/owner-history", requireRole("owner"), (req: AuthRequest,res): any=>{
  res.setHeader("Cache-Control","private, no-store");
  if(!req.organizationId)return res.status(401).json({error:"Unauthorized"});
  try{return res.json(ExecutiveOwnerHistoryService.list(req.organizationId));}
  catch{return res.status(500).json({error:"Histórico indisponível."});}
});
router.post("/owner-history", requireRole("owner"), (req: AuthRequest,res): any=>{
  res.setHeader("Cache-Control","private, no-store");
  if(!req.organizationId)return res.status(401).json({error:"Unauthorized"});
  try{const entry=ExecutiveOwnerHistoryService.capture(req.organizationId,req.user?.userId||req.user?.id||null);return res.status(entry.created?201:200).json(entry);}
  catch{return res.status(500).json({error:"Não foi possível registrar o relatório."});}
});
router.get("/owner-history/:id", requireRole("owner"), (req: AuthRequest,res): any=>{
  res.setHeader("Cache-Control","private, no-store");
  if(!req.organizationId)return res.status(401).json({error:"Unauthorized"});
  try{const entry=ExecutiveOwnerHistoryService.detail(req.organizationId,String(req.params.id));return entry?res.json(entry):res.status(404).json({error:"Relatório indisponível."});}
  catch{return res.status(500).json({error:"Histórico indisponível."});}
});
router.get("/owner-history/:id/pdf", requireRole("owner"), async (req: AuthRequest,res): Promise<any>=>{
  res.setHeader("Cache-Control","private, no-store");
  if(!req.organizationId)return res.status(401).json({error:"Unauthorized"});
  try{
    const pdf=await ExecutiveOwnerHistoryService.pdf(req.organizationId,String(req.params.id));
    if(!pdf)return res.status(404).json({error:"Relatório indisponível."});
    res.setHeader("Content-Type","application/pdf");
    res.setHeader("Content-Disposition",'attachment; filename="relatorio-executivo-historico.pdf"');
    res.setHeader("X-Content-Type-Options","nosniff");
    return res.send(pdf);
  }catch{return res.status(500).json({error:"Histórico indisponível."});}
});

// Private direct download. Never publish the document under /media.
router.get("/owner-report/pdf", requireRole("owner"), async (req: AuthRequest, res): Promise<any> => {
  const orgId = req.organizationId;
  res.setHeader("Cache-Control", "private, no-store");
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const pdf = await ExecutiveOwnerPdfService.render(orgId);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", 'attachment; filename="relatorio-executivo.pdf"');
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(pdf);
  } catch {
    return res.status(500).json({ error: "Não foi possível gerar o PDF executivo." });
  }
});

// Read-only executive report; network-wide financial data restricted to owner.
router.get("/owner-report", requireRole("owner"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    res.setHeader("Cache-Control", "no-store");
    return res.json(ExecutiveOwnerReportService.read(orgId));
  } catch {
    return res.status(500).json({ error: "Não foi possível gerar o relatório executivo." });
  }
});

// GET /api/executive/briefing — briefing do dia (dados reais).
router.get("/briefing", async (req: AuthRequest, res): Promise<any> => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    res.json({ text: await ExecutiveAdvisorService.briefing(orgId) });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// GET /api/executive/effectiveness — "o que costuma funcionar": eficácia aprendida
// por tipo de ação (todos os domínios), ranqueada. Só leitura, determinística.
router.get("/effectiveness", (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  res.json({ items: ExecutiveAdvisorService.learnedEffectiveness(orgId) });
});

// GET /api/executive/intervention-effectiveness — ADR-204 F3.7: esperado × realizado por intervenção (só ação assured,
// só fato, amostra mínima + banda de Wilson). Rate/contagens sempre; R$ só pra quem vê dinheiro (§73).
router.get("/intervention-effectiveness", async (req: AuthRequest, res): Promise<any> => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const { InterventionEffectivenessService } = await import("../InterventionEffectivenessService.js");
    const domain = typeof req.query.domain === "string" && req.query.domain ? req.query.domain : undefined;
    res.json(InterventionEffectivenessService.summary(orgId, { canSeeMoney: FalaTuAskService.canSeeMoney(orgId, req.user), domain }));
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// POST /api/executive/ask — pergunta livre do gestor ao Diretor IA.
// CA-04/INV-11: esta rota não tem `requireRole` (permite gerente, que vê
// dinheiro por role_profile, não só owner/admin). O gate de dinheiro vai no
// panorama: projeta por usuário via a MESMA régua do FalaTuAsk (§73) — perfil
// sem dinheiro recebe o panorama redigido, em vez de faturamento org-wide.
router.post("/ask", async (req: AuthRequest, res): Promise<any> => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const canSeeMoney = FalaTuAskService.canSeeMoney(orgId, req.user);
    res.json({ text: await ExecutiveAdvisorService.ask(orgId, req.body?.question, { canSeeMoney, userId: req.user?.userId || req.user?.id }) });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── CEO Operating Layer (ADR-190 F3) — VISÃO estratégica (owner/admin; §50 role gating) ──
// A visão é intenção HUMANA: a IA nunca a inventa — só grava o que o dono escreveu.
const visionActor = (req: any) => req.user?.userId || req.user?.id;

// GET /api/executive/vision — lê a visão (sem dado → campos null + defined:false).
router.get("/vision", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(ExecutiveVisionService.get(orgId)); }
  catch (e: any) { res.status(400).json({ error: e?.message || "erro" }); }
});

// PUT /api/executive/vision — grava (patch parcial: statement/horizon/strategicPriority).
router.put("/vision", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const b = req.body || {};
    res.json(ExecutiveVisionService.save(orgId, { statement: b.statement, horizon: b.horizon, strategicPriority: b.strategicPriority }, visionActor(req)));
  } catch (e: any) { res.status(400).json({ error: e?.message || "erro" }); }
});

// ── CEO Operating Layer (ADR-190 F4) — Executive Business Snapshot ──
// "Como está minha empresa?" (§4): 3 pilares + indicadores + metas + exceções +
// prioridades + missões + visão. Read-only, composição pura. Owner/admin (§73 —
// carrega valores em R$; a rota gateia o dinheiro).
router.get("/snapshot", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const period = typeof req.query.period === "string" ? req.query.period : undefined;
    res.json(ExecutiveBusinessSnapshotService.read(orgId, { period }));
  } catch (e: any) { res.status(400).json({ error: e?.message || "erro" }); }
});

// ── CEO Operating Layer (ADR-190 F5) — pilar em pior forma + restrição nº1 ──
// Company-level "onde focar" sobre o snapshot (F4). Owner/admin (§73 — impacto R$).
router.get("/constraint", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(ExecutiveConstraintService.assess(orgId)); }
  catch (e: any) { res.status(400).json({ error: e?.message || "erro" }); }
});

// ── CEO Operating Layer (ADR-190 F6) — Mission Bridge ──
// Sugere (NUNCA cria — RN-CEO-06) missões pros desvios que ameaçam metas. Owner/admin.
router.get("/mission-suggestions", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(ExecutiveMissionBridgeService.suggest(orgId)); }
  catch (e: any) { res.status(400).json({ error: e?.message || "erro" }); }
});

// ── CEO Operating Layer (ADR-190 F7) — financeiro executivo ──
// Liquidez + recebíveis + rentabilidade + retiradas (projeção do FinanceSnapshotAdapter).
// Owner/admin (§73 — dinheiro).
router.get("/finance", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try {
    const period = typeof req.query.period === "string" ? req.query.period : undefined;
    res.json(ExecutiveFinanceService.read(orgId, { period }));
  } catch (e: any) { res.status(400).json({ error: e?.message || "erro" }); }
});

// ── CEO Operating Layer (ADR-190 §38) — risco de concentração (key-person) ──
// Read-only; o alerta HIGH já flui pra espinha via detect/Scheduler. Owner/admin (§73).
router.get("/key-person", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(KeyPersonDependencyService.assess(orgId)); }
  catch (e: any) { res.status(400).json({ error: e?.message || "erro" }); }
});

// ── CEO Operating Layer (ADR-190) — briefing proativo (preview do digest da semana) ──
// Read-only; o push real flui pela espinha/FalaTuProactiveService. Owner/admin.
router.get("/proactive-briefing", requireRole("owner", "admin"), (req: AuthRequest, res): any => {
  const orgId = req.organizationId;
  if (!orgId) return res.status(401).json({ error: "Unauthorized" });
  try { res.json(ExecutiveProactiveService.briefing(orgId)); }
  catch (e: any) { res.status(400).json({ error: e?.message || "erro" }); }
});

export default router;
