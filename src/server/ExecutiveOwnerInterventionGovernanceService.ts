import db from "./db.js";
import { logAuthEvent } from "./auditLog.js";
import { MissionService } from "./MissionService.js";
import { MissionRuntimeService } from "./MissionRuntimeService.js";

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
 static responsibles(orgId:string,actorId:string){
  authorize(orgId,actorId);
  // Only fields needed for delegation. Never return phones, emails or credentials.
  const items=db.prepare("SELECT id,name,role FROM users WHERE organization_id=? AND global_status='active' ORDER BY name,id LIMIT 501").all(orgId) as {id:string;name:string|null;role:string}[];
  return {items:items.slice(0,500),truncated:items.length>500,today:localDate(),missionLayerEnabled:MissionService.isEnabled(orgId)};
 }
 static approve(orgId:string,actorId:string,missionId:string,input:unknown){
  authorize(orgId,actorId);
  if(!MissionService.isEnabled(orgId))throw new Error("MISSION_LAYER_DISABLED");
  const v=input as {responsibleId?:unknown;deadline?:unknown;confirmApproval?:unknown}|null;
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
    if(prev.responsible_id!==responsibleId||prev.deadline!==deadline)throw new Error("ALREADY_APPROVED");
    return {created:false,mission,approval:prev};
   }
   if(mission.status!=="draft"||mission.autonomyLevel!=="off")throw new Error("INVALID_MISSION_STATE");
   if(!activeResponsible(orgId,responsibleId))throw new Error("INVALID_RESPONSIBLE");
   const now=new Date().toISOString();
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
  return {mission,approval:approved??null,approvalConsistent:consistent,
   responsibleActive:approved?activeResponsible(orgId,approved.responsible_id):null,
   runtime:MissionRuntimeService.runtime(orgId,missionId),
   limitations:["A aprovação autoriza o planejamento humano, não comandos automáticos.","Estado da missão não comprova execução ou impacto.","Alterações posteriores de responsável, prazo ou autonomia exigem revisão da aprovação."]};
 }
}
