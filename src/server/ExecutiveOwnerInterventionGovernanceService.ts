import db from "./db.js";
import {freezeQuotaBaseline,readQuotaBaseline} from "./ExecutiveInterventionQuotaBaseline.js";
import {executiveInterventionSituation,hasExecutionDeadline} from "./ExecutiveInterventionSituation.js";
import {readDelivery} from "./ExecutiveInterventionDeliveryRead.js";
import {buildMobilization} from "./ExecutiveInterventionMobilization.js";
import {readInterventionReceipt} from "./ExecutiveInterventionReceiptRead.js";
import {readInterventionExecutionStart} from "./ExecutiveInterventionExecutionRead.js";
import {readInterventionProgress} from "./ExecutiveInterventionProgressRead.js";
import { logAuthEvent } from "./auditLog.js";
import { MissionService } from "./MissionService.js";
import { MissionRuntimeService } from "./MissionRuntimeService.js";
import {ExecutiveInterventionScopeService as Scope} from "./ExecutiveInterventionScopeService.js";

function authorize(orgId:string,actorId:string){
 if(!orgId||!actorId||!db.prepare("SELECT 1 FROM users u JOIN organization_settings o ON o.organization_id=u.organization_id WHERE u.id=? AND u.organization_id=? AND u.role='owner' AND u.global_status='active' AND o.status='active'").get(actorId,orgId))throw new Error("OWNER_REQUIRED");
}
function ensure(){
 db.exec(`CREATE TABLE IF NOT EXISTS executive_owner_intervention_approvals (
 organization_id TEXT NOT NULL, mission_id TEXT NOT NULL, approved_by TEXT NOT NULL,
 approved_at TEXT NOT NULL, responsible_id TEXT NOT NULL, deadline TEXT NOT NULL,
 PRIMARY KEY(organization_id,mission_id));`);
}
function linked(orgId:string,missionId:string){
 const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executive_owner_intervention_links'").get();
 return !!exists&&!!db.prepare("SELECT 1 FROM executive_owner_intervention_links WHERE organization_id=? AND mission_id=?").get(orgId,missionId);
}
type Approval={approved_by:string;approved_at:string;responsible_id:string;deadline:string};
function approval(orgId:string,missionId:string){
 ensure();
 return db.prepare("SELECT approved_by,approved_at,responsible_id,deadline FROM executive_owner_intervention_approvals WHERE organization_id=? AND mission_id=?").get(orgId,missionId) as Approval|undefined;
}
function activeResponsible(orgId:string,userId:string){
 return !!db.prepare("SELECT 1 FROM users WHERE organization_id=? AND id=? AND global_status='active'").get(orgId,userId);
}
function localDate(){return new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());}
export function validInterventionDeadline(value:unknown,today=localDate()){
 if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const stamp=Date.parse(value+"T00:00:00Z");
 return Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===value&&value>=today;
}
/** The approval ledger is separate from a mutable mission status. No command,
 * external notification, financial target or automatic execution is created. */
export class ExecutiveOwnerInterventionGovernanceService{
 /** Independent of current diagnostics; durable links are the source of membership.
  * Calendar days in Sao Paulo; a due date is not proof of execution or outcome. */
 static monitoring(orgId:string,actorId:string){
  authorize(orgId,actorId);
  ensure();
  const today=localDate();
  const enabled=MissionService.isEnabled(orgId);
  const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executive_owner_intervention_links'").get();
  type Link={mission_id:string;period_start:string;period_end:string;created_at:string;approved_by:string|null;approved_at:string|null;responsible_id:string|null;deadline:string|null;responsible_name:string|null;responsible_status:string|null};
  const links=exists?db.prepare(`SELECT l.mission_id,l.period_start,l.period_end,l.created_at,
    a.approved_by,a.approved_at,a.responsible_id,a.deadline,u.name AS responsible_name,u.global_status AS responsible_status
    FROM executive_owner_intervention_links l
    LEFT JOIN executive_owner_intervention_approvals a ON a.organization_id=l.organization_id AND a.mission_id=l.mission_id
    LEFT JOIN users u ON u.organization_id=l.organization_id AND u.id=a.responsible_id
    WHERE l.organization_id=?
    ORDER BY l.created_at DESC,l.mission_id ASC LIMIT 501`).all(orgId) as Link[]:[];
  const items=links.slice(0,500).map(l=>{
   const m=MissionService.get(orgId,l.mission_id);
   const approved=!!l.approved_at;
   const consistent=approved&&!!m&&m.owner===l.responsible_id&&m.deadline===l.deadline&&m.autonomyLevel==="off";
   const closed=!!m&&["achieved","failed","cancelled"].includes(m.status);
   const due=approved&&validInterventionDeadline(l.deadline,"0001-01-01")?l.deadline:null;
   const daysRemaining=due?Math.round((Date.parse(due+"T00:00:00Z")-Date.parse(today+"T00:00:00Z"))/86400000):null;
   const scope=Scope.read(orgId,l.mission_id);
   const scopeAuthorized=approved&&!!l.responsible_id&&Scope.eligible(orgId,l.responsible_id,scope);
   const needsReview=!m||(approved&&(!consistent||!scopeAuthorized||l.responsible_status!=="active"))||(!approved&&m.status!=="draft");
   const rawDueState=!approved||closed||daysRemaining===null?"not_applicable":daysRemaining<0?"overdue":daysRemaining===0?"due_today":daysRemaining<=2?"due_soon":"within_deadline";
   const state=needsReview?"review_required":closed?"closed_unverified":!approved?"awaiting_approval":m?.status==="ready"?"ready_for_human_planning":"approved_other_state";
   const facts={missionId:l.mission_id,title:m?.title??"Missão indisponível",sourcePeriod:{start:l.period_start,end:l.period_end},linkedAt:l.created_at,
    missionStatus:m?.status??"unavailable",humanStatus:m?.humanStatus??"Indisponível",approved,approvedAt:l.approved_at,
    responsible:approved?{id:l.responsible_id,name:l.responsible_name,active:l.responsible_status==="active"}:null,
    deadline:due,daysRemaining,state,needsReview,closed,approvalConsistent:consistent,scope,scopeAuthorized,acknowledgedAt:l.responsible_id&&l.approved_at?readInterventionReceipt(orgId,l.mission_id,l.responsible_id,l.approved_at):null,
    startedAt:l.responsible_id&&l.approved_at?readInterventionExecutionStart(orgId,l.mission_id,l.responsible_id,l.approved_at):null,
    progress:l.responsible_id&&l.approved_at?readInterventionProgress(orgId,l.mission_id,l.responsible_id,l.approved_at):null,delivery:l.responsible_id&&l.approved_at?readDelivery(orgId,l.mission_id,l.responsible_id,l.approved_at):null};
   const operationalState=executiveInterventionSituation(facts);
   return {...facts,operationalState,needsReview:operationalState==="review_required",dueState:hasExecutionDeadline(operationalState)?rawDueState:"not_applicable" as const};
  });
  const counts={listed:items.length,awaitingApproval:items.filter(i=>i.state==="awaiting_approval").length,
   approved:items.filter(i=>i.approved).length,readyForPlanning:items.filter(i=>i.operationalState==="delegated").length,
   overdue:items.filter(i=>i.dueState==="overdue").length,dueToday:items.filter(i=>i.dueState==="due_today").length,
   dueSoon:items.filter(i=>i.dueState==="due_soon").length,needsReview:items.filter(i=>i.needsReview).length,
   closedUnverified:items.filter(i=>i.closed).length};
  const generatedAt=new Date().toISOString();
  return {today,generatedAt,missionLayerEnabled:enabled,items,counts,truncated:links.length>500,mobilization:buildMobilization(items,generatedAt,links.length>500),
   limitations:["Leitura das últimas 500 vinculações; contagens apenas dos registros listados.","Prazo em dias corridos no fuso de São Paulo; vencimento próximo significa até dois dias.","O início registrado é uma declaração do responsável, não uma comprovação de trabalho realizado ou impacto. Nenhum alerta externo é enviado por esta consulta.","Responsáveis inativos ou contratos divergentes exigem revisão humana.","Progresso e impedimentos são declarações; a lista contém resumo e a governança detalhada contém até 100 eventos recentes."]};
 }
 static responsibles(orgId:string,actorId:string){
  authorize(orgId,actorId);
  // Only fields needed for delegation. Never return phones, emails or credentials.
  const items=db.prepare("SELECT id,name,role FROM users WHERE organization_id=? AND global_status='active' ORDER BY name,id LIMIT 501").all(orgId) as {id:string;name:string|null;role:string}[];
  return {items:items.slice(0,500),truncated:items.length>500,today:localDate(),missionLayerEnabled:MissionService.isEnabled(orgId)};
 }
 static eligibleResponsibles(orgId:string,actorId:string,missionId:string){
  authorize(orgId,actorId);
  if(!linked(orgId,missionId)||!MissionService.get(orgId,missionId))throw new Error("MISSION_NOT_FOUND");
  const scope=Scope.read(orgId,missionId);
  const approved=approval(orgId,missionId);
  const rows=db.prepare("SELECT id,name,role FROM users WHERE organization_id=? AND global_status='active' ORDER BY name,id").all(orgId) as {id:string;name:string|null;role:string}[];
  const eligible=rows.filter(u=>Scope.eligible(orgId,u.id,scope));
  const assigned=approved?db.prepare("SELECT id,name,role FROM users WHERE organization_id=? AND id=?").get(orgId,approved.responsible_id) as {id:string;name:string|null;role:string}|undefined:undefined;
  return {items:eligible.slice(0,500),truncated:eligible.length>500,today:localDate(),missionLayerEnabled:MissionService.isEnabled(orgId),scope,assigned:assigned??null};
 }
 static approve(orgId:string,actorId:string,missionId:string,input:unknown){
  authorize(orgId,actorId);
  if(!MissionService.isEnabled(orgId))throw new Error("MISSION_LAYER_DISABLED");
  const v=input as {responsibleId?:unknown;deadline?:unknown;confirmApproval?:unknown;quotaTarget?:unknown}|null;
  if(v?.confirmApproval!==true||typeof v.responsibleId!=="string"||!v.responsibleId.trim()||!validInterventionDeadline(v.deadline))throw new Error("INVALID_APPROVAL");
  const responsibleId=v.responsibleId,deadline=v.deadline as string;
  ensure();
  return db.transaction(()=>{
   authorize(orgId,actorId);
   if(!MissionService.isEnabled(orgId))throw new Error("MISSION_LAYER_DISABLED");
   if(!linked(orgId,missionId))throw new Error("MISSION_NOT_FOUND");
   const mission=MissionService.get(orgId,missionId);
   if(!mission)throw new Error("MISSION_NOT_FOUND");
   const prev=approval(orgId,missionId);
   if(prev){
    if(prev.responsible_id!==responsibleId||prev.deadline!==deadline||(v.quotaTarget??null)!==(readQuotaBaseline(orgId,missionId,prev.approved_at)?.target??null))throw new Error("ALREADY_APPROVED");
    return {created:false,mission,approval:prev};
   }
   if(mission.status!=="draft"||mission.autonomyLevel!=="off")throw new Error("INVALID_MISSION_STATE");
   if(!activeResponsible(orgId,responsibleId))throw new Error("INVALID_RESPONSIBLE");
   const scope=Scope.read(orgId,missionId);
   if(!Scope.eligible(orgId,responsibleId,scope))throw new Error("INVALID_RESPONSIBLE");
   const now=new Date().toISOString();
   if(v.quotaTarget!==undefined){
    if(scope.kind!=="store"||!scope.storeId)throw Error("INVALID_QUOTA_BASELINE");
    freezeQuotaBaseline(orgId,missionId,now,scope.storeId,v.quotaTarget);
   }
   db.prepare("INSERT INTO executive_owner_intervention_approvals(organization_id,mission_id,approved_by,approved_at,responsible_id,deadline) VALUES(?,?,?,?,?,?)").run(orgId,missionId,actorId,now,responsibleId,deadline);
   MissionService.update(orgId,missionId,{owner:responsibleId,deadline},actorId);
   const updated=MissionService.setStatus(orgId,missionId,"ready",actorId);
   logAuthEvent(orgId,actorId,missionId,"EXECUTIVE_OWNER_INTERVENTION_APPROVED",{responsibleId,deadline});
   return {created:true,mission:updated,approval:approval(orgId,missionId)!};
  })();
 }
 static detail(orgId:string,actorId:string,missionId:string){
  authorize(orgId,actorId);
  if(!linked(orgId,missionId))return null;
  const mission=MissionService.get(orgId,missionId);
  if(!mission)return null;
  const approved=approval(orgId,missionId);
  const consistent=!!approved&&mission.owner===approved.responsible_id&&mission.deadline===approved.deadline&&mission.autonomyLevel==="off";
  return {mission,approval:approved??null,approvalConsistent:consistent,quotaBaseline:approved?readQuotaBaseline(orgId,missionId,approved.approved_at):null,
   responsibleActive:approved?activeResponsible(orgId,approved.responsible_id):null,
   scope:Scope.read(orgId,missionId),scopeAuthorized:approved?Scope.eligible(orgId,approved.responsible_id,Scope.read(orgId,missionId)):null,
   acknowledgedAt:approved?readInterventionReceipt(orgId,missionId,approved.responsible_id,approved.approved_at):null,
   startedAt:approved?readInterventionExecutionStart(orgId,missionId,approved.responsible_id,approved.approved_at):null,
   progress:approved?readInterventionProgress(orgId,missionId,approved.responsible_id,approved.approved_at,true):null,
   delivery:approved?readDelivery(orgId,missionId,approved.responsible_id,approved.approved_at,true,true):null,
   runtime:MissionRuntimeService.runtime(orgId,missionId),
   limitations:["A aprovação autoriza o planejamento humano, não comandos automáticos.","Estado da missão não comprova execução ou impacto.","Alterações posteriores de responsável, prazo ou autonomia exigem revisão da aprovação."]};
 }
}
