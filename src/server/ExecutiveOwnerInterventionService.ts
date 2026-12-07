import db from "./db.js";
import {createHash} from "node:crypto";
import {ExecutiveOwnerReportService} from "./ExecutiveOwnerReportService.js";
import {readDelivery} from "./ExecutiveInterventionDeliveryRead.js";
import {MissionService} from "./MissionService.js";
import {logAuthEvent} from "./auditLog.js";

type Report=ReturnType<typeof ExecutiveOwnerReportService.read>;
type Finding=Report["diagnosis"]["findings"][number];
const terminal=new Set(["achieved","failed","cancelled"]);
function authorize(orgId:string,actorId:string){
 if(!orgId||!actorId||!db.prepare("SELECT 1 FROM users u JOIN organization_settings o ON o.organization_id=u.organization_id WHERE u.id=? AND u.organization_id=? AND u.role='owner' AND u.global_status='active' AND o.status='active'").get(actorId,orgId))throw new Error("OWNER_REQUIRED");
}
function ensure(){
 db.exec(`CREATE TABLE IF NOT EXISTS executive_owner_intervention_links (
  organization_id TEXT NOT NULL, period_start TEXT NOT NULL, period_end TEXT NOT NULL,
  finding_key TEXT NOT NULL, evidence_digest TEXT NOT NULL, mission_id TEXT NOT NULL,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(organization_id,period_start,period_end,finding_key));
 CREATE INDEX IF NOT EXISTS idx_exec_owner_intervention_links_mission ON executive_owner_intervention_links(organization_id,mission_id);
 CREATE INDEX IF NOT EXISTS idx_exec_owner_intervention_links_finding ON executive_owner_intervention_links(organization_id,finding_key);`);
 // Legacy links deliberately remain unknown; NULL does not imply network scope.
 db.exec(`CREATE TABLE IF NOT EXISTS executive_owner_intervention_scopes (
 organization_id TEXT NOT NULL, mission_id TEXT NOT NULL,
 scope_kind TEXT NOT NULL CHECK(scope_kind IN ('network','store')),
 store_id TEXT, recorded_at TEXT NOT NULL,
 PRIMARY KEY(organization_id,mission_id),
 CHECK((scope_kind='network' AND store_id IS NULL) OR (scope_kind='store' AND store_id IS NOT NULL)));`);

}
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function interventionFindingKey(f:Pick<Finding,"code"|"storeId">){return digest([f.code,f.storeId]);}
/** Preview token binds the source period, scope and evidence values. A fresh
 * read may have a different observation timestamp without changing the facts;
 * normalize ONLY the explicit current-snapshot timestamp, not date ranges. */
export function interventionEvidenceDigest(f:Finding,period:{start:string;end:string}){
 return digest({period,code:f.code,storeId:f.storeId,priority:f.priority,observation:f.observation,hypothesis:f.hypothesis,
  evidence:f.evidence.map(e=>({...e,window:e.window.startsWith("fotografia atual: ")?"fotografia atual":e.window})),
  action:f.action,responsibleRole:f.responsibleRole,suggestedDays:f.suggestedDays,successCriterion:f.successCriterion});
}
const titles:Record<string,string>={
 sales_data_review:"Conciliação de fechamentos",
 quota_demand_investigation:"Investigação de disponibilidade e cotas",
 negative_stock_review:"Conciliação de registros de estoque",
 seller_identity_review:"Revisão de atribuição de vendas",
 stalled_opportunity_review:"Revisão de oportunidades comerciais",
 commission_run_review:"Conferência de apuração de comissões"
};
function project(f:Finding,r:Report){
 const period=r.retailWeekly.periods.current;
 return {findingKey:interventionFindingKey(f),evidenceDigest:interventionEvidenceDigest(f,period),code:f.code,
  storeId:f.storeId,storeName:f.storeId?(r.retailWeekly.stores.find(s=>s.storeId===f.storeId)?.storeName||r.stockEvidence.stores.find(s=>s.storeId===f.storeId)?.storeName||"Unidade"):"Rede",
  period,priority:f.priority,observation:f.observation,hypothesis:f.hypothesis,action:f.action,responsibleRole:f.responsibleRole,
  suggestedDays:f.suggestedDays,successCriterion:f.successCriterion,evidence:f.evidence};
}
type Link={mission_id:string;period_start:string;period_end:string};
function linkForPeriod(orgId:string,key:string,period:{start:string;end:string}){
 return db.prepare("SELECT mission_id,period_start,period_end FROM executive_owner_intervention_links WHERE organization_id=? AND finding_key=? AND period_start=? AND period_end=?").get(orgId,key,period.start,period.end) as Link|undefined;
}
function openLink(orgId:string,key:string){
 const rows=db.prepare("SELECT mission_id,period_start,period_end FROM executive_owner_intervention_links WHERE organization_id=? AND finding_key=? ORDER BY created_at DESC").all(orgId,key) as Link[];
 return rows.find(row=>{
  const mission=MissionService.get(orgId,row.mission_id);
  if(!mission||terminal.has(mission.status))return false;
  const ready=db.prepare("SELECT 1 FROM sqlite_master WHERE name='executive_owner_intervention_approvals' AND type='table'").get();
  if(!ready)return true;
  const approval=db.prepare("SELECT responsible_id,approved_at,deadline FROM executive_owner_intervention_approvals WHERE organization_id=? AND mission_id=?").get(orgId,row.mission_id) as {responsible_id:string;approved_at:string;deadline:string}|undefined;
  if(!approval||mission.owner!==approval.responsible_id||mission.deadline!==approval.deadline||mission.autonomyLevel!=="off")return true;
  const delivery=readDelivery(orgId,row.mission_id,approval.responsible_id,approval.approved_at);
  // A prior validated delivery cannot permanently suppress a recurring finding.
  return delivery?.state!=="validated"&&delivery?.state!=="impact_assessed";
 });
}
function summarizeLink(orgId:string,row:Link|undefined){
 if(!row)return null;
 const m=MissionService.get(orgId,row.mission_id);
 return {missionId:row.mission_id,status:m?.status??"unavailable",humanStatus:m?.humanStatus??"Indisponível",sourcePeriod:{start:row.period_start,end:row.period_end}};
}
export class ExecutiveOwnerInterventionService{
 static list(orgId:string,actorId:string){
  authorize(orgId,actorId);ensure();
  const r=ExecutiveOwnerReportService.read(orgId);
  const items=r.diagnosis.findings.filter(f=>Object.prototype.hasOwnProperty.call(titles,f.code)).map(f=>{
   const p=project(f,r);
   return {...p,existing:summarizeLink(orgId,linkForPeriod(orgId,p.findingKey,p.period)||openLink(orgId,p.findingKey))};
  });
  return {generatedAt:r.generatedAt,missionLayerEnabled:MissionService.isEnabled(orgId),items,
   limitations:["A proposta não aprova nem executa uma ação. A missão nasce como rascunho, sem autonomia.","O rascunho pode ser visível a usuários autorizados do módulo de missões; valores e evidências confidenciais não são copiados.","O critério de sucesso é qualitativo; conclusão da missão não comprova impacto causal."]};
 }
 static createDraft(orgId:string,actorId:string,input:unknown){
  authorize(orgId,actorId);
  if(!MissionService.isEnabled(orgId))throw new Error("MISSION_LAYER_DISABLED");
  const v=input as {findingKey?:unknown;evidenceDigest?:unknown;confirmSharedDraft?:unknown}|null;
  if(typeof v?.findingKey!=="string"||!/^[a-f0-9]{64}$/.test(v.findingKey)||typeof v.evidenceDigest!=="string"||!/^[a-f0-9]{64}$/.test(v.evidenceDigest)||v.confirmSharedDraft!==true)throw new Error("INVALID_PROPOSAL");
  const key=v.findingKey,token=v.evidenceDigest;
  ensure();
  const r=ExecutiveOwnerReportService.read(orgId);
  const f=r.diagnosis.findings.find(item=>interventionFindingKey(item)===key&&Object.prototype.hasOwnProperty.call(titles,item.code));
  if(!f)throw new Error("STALE_PROPOSAL");
  const p=project(f,r);
  // Never trust client-provided title, target, evidence, owner or command.
  if(p.evidenceDigest!==token)throw new Error("STALE_PROPOSAL");
  return db.transaction(()=>{
   authorize(orgId,actorId);
   if(!MissionService.isEnabled(orgId))throw new Error("MISSION_LAYER_DISABLED");
   const existing=linkForPeriod(orgId,key,p.period)||openLink(orgId,key);
   if(existing)return {created:false,mission:summarizeLink(orgId,existing)};
   // Reuse the canonical Mission OS; keep the privileged quantitative evidence
   // in the owner report only. No values, PII, store IDs or automatic commands.
   const mission=MissionService.create(orgId,{
    title:titles[f.code],
    description:"Proposta de revisão operacional. "+f.action+" Papel sugerido: "+f.responsibleRole+". Prazo sugerido: "+f.suggestedDays+" dias após aprovação.",
    desiredState:f.successCriterion,
    baselineState:null,targetMetric:null,targetValue:null,targetUnit:null,
    deadline:null,owner:null,autonomyLevel:"off",source:"system_proposed",confidence:null
   },actorId);
   db.prepare("INSERT INTO executive_owner_intervention_links(organization_id,period_start,period_end,finding_key,evidence_digest,mission_id,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)").run(orgId,p.period.start,p.period.end,key,token,mission.id,actorId,new Date().toISOString());
   // Store scope only from fresh server evidence, never from request input.
   db.prepare("INSERT INTO executive_owner_intervention_scopes(organization_id,mission_id,scope_kind,store_id,recorded_at) VALUES(?,?,?,?,?)").run(orgId,mission.id,f.storeId?"store":"network",f.storeId??null,new Date().toISOString());
   logAuthEvent(orgId,actorId,mission.id,"EXECUTIVE_OWNER_MISSION_DRAFT_CREATED",{findingCode:f.code,period:p.period});
   return {created:true,mission:{missionId:mission.id,status:mission.status,humanStatus:mission.humanStatus,sourcePeriod:p.period}};
  })();
 }
}
