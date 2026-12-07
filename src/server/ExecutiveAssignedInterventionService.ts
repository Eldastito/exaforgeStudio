import db from "./db.js";
import {executiveInterventionSituation} from "./ExecutiveInterventionSituation.js";
import {readDelivery} from "./ExecutiveInterventionDeliveryRead.js";
import {readInterventionReceipt} from "./ExecutiveInterventionReceiptRead.js";
import {readInterventionExecutionStart} from "./ExecutiveInterventionExecutionRead.js";
import {readInterventionProgress} from "./ExecutiveInterventionProgressRead.js";
import {MissionService} from "./MissionService.js";
import {ExecutiveInterventionScopeService as Scope} from "./ExecutiveInterventionScopeService.js";
import {validInterventionDeadline} from "./ExecutiveOwnerInterventionGovernanceService.js";

type Assignment={mission_id:string;responsible_id:string;approved_at:string;deadline:string};
const tableExists=(name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
function authorize(orgId:string,actorId:string){
 if(!orgId||!actorId||!db.prepare("SELECT 1 FROM users u JOIN organization_settings o ON o.organization_id=u.organization_id WHERE u.organization_id=? AND u.id=? AND u.global_status='active' AND o.status='active'").get(orgId,actorId))throw Error("ACTIVE_USER_REQUIRED");
}
function readyTables(){
 return tableExists("executive_owner_intervention_links")&&tableExists("executive_owner_intervention_approvals")&&tableExists("executive_owner_intervention_scopes");
}
function project(orgId:string,actorId:string,a:Assignment,includeHistory=false){
 const m=MissionService.get(orgId,a.mission_id);
 if(!m||a.responsible_id!==actorId||m.owner!==actorId||m.deadline!==a.deadline||m.autonomyLevel!=="off"||m.source!=="system_proposed"||!a.approved_at||!validInterventionDeadline(a.deadline,"0001-01-01"))return null;
 if(m.status==="draft")return null;
 const scope=Scope.read(orgId,m.id);
 if(!Scope.eligible(orgId,actorId,scope))return null;
 // Deliberate allowlist. Never return report data, evidence digest, financial
 // metrics, other users, approval actor, confidence or internal runtime state.
 const item={missionId:m.id,title:m.title,description:m.description,successCriterion:m.desiredState,deadline:a.deadline,assignedAt:a.approved_at,acknowledgedAt:readInterventionReceipt(orgId,m.id,actorId,a.approved_at),startedAt:readInterventionExecutionStart(orgId,m.id,actorId,a.approved_at),progress:readInterventionProgress(orgId,m.id,actorId,a.approved_at,includeHistory),delivery:readDelivery(orgId,m.id,actorId,a.approved_at,includeHistory),
  scope:{kind:scope.kind,storeName:scope.storeName},missionStatus:m.status,humanStatus:m.humanStatus,
  closed:["achieved","failed","cancelled"].includes(m.status)};
 return {...item,operationalState:executiveInterventionSituation({...item,approved:true})};
}
export class ExecutiveAssignedInterventionService{
 /** Read-only individual assignment surface; no general Mission OS access. */
 static list(orgId:string,actorId:string){
  authorize(orgId,actorId);
  const enabled=MissionService.isEnabled(orgId);
  const limitations=["Somente intervenções formalmente atribuídas a você e autorizadas no escopo atual.","O estado cadastrado não comprova execução nem resultado.","Esta consulta não confirma recebimento, não declara início e não altera a missão. O histórico detalhado inclui até 100 atualizações recentes; a lista exibe apenas o resumo."];
  if(!enabled||!readyTables())return {items:[],missionLayerEnabled:enabled,truncated:false,limitations};
  const rows=db.prepare(`SELECT a.mission_id,a.responsible_id,a.approved_at,a.deadline
   FROM executive_owner_intervention_approvals a
   WHERE a.organization_id=? AND a.responsible_id=?
   AND EXISTS(SELECT 1 FROM executive_owner_intervention_links l WHERE l.organization_id=a.organization_id AND l.mission_id=a.mission_id)
   ORDER BY a.approved_at DESC,a.mission_id LIMIT 501`).all(orgId,actorId) as Assignment[];
  const items=rows.slice(0,500).flatMap(a=>{const item=project(orgId,actorId,a);return item?[item]:[];});
  return {items,missionLayerEnabled:enabled,truncated:rows.length>500,limitations};
 }
 static detail(orgId:string,actorId:string,missionId:string){
  authorize(orgId,actorId);
  if(!MissionService.isEnabled(orgId)||!readyTables()||!missionId||missionId.length>128)return null;
  const a=db.prepare(`SELECT a.mission_id,a.responsible_id,a.approved_at,a.deadline
   FROM executive_owner_intervention_approvals a WHERE a.organization_id=? AND a.responsible_id=? AND a.mission_id=?
   AND EXISTS(SELECT 1 FROM executive_owner_intervention_links l WHERE l.organization_id=a.organization_id AND l.mission_id=a.mission_id)`).get(orgId,actorId,missionId) as Assignment|undefined;
  return a?project(orgId,actorId,a,true):null;
 }
}
