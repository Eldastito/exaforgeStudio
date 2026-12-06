import db from "./db.js";
import {ExecutiveOwnerInterventionGovernanceService as G} from "./ExecutiveOwnerInterventionGovernanceService.js";
type Snapshot=ReturnType<typeof G.monitoring>;
type Item=Snapshot["items"][number];
type Kind="review_required"|"overdue"|"due_today"|"due_soon"|"receipt_pending"|"support_needed"|"validation_pending";
export function interventionAlertKind(item:Item):Kind|null{
 if(item.closed)return null;
 if(item.needsReview)return "review_required";
 if(!item.approved)return null;
 // A declared impediment deserves managerial attention even when a deadline is near.
 if(item.approvalConsistent&&item.scopeAuthorized&&item.responsible?.active&&item.missionStatus==="ready"&&item.startedAt&&item.progress?.blocked&&item.progress.lastEvent?.kind==="impediment_reported")return "support_needed";
 if(item.delivery?.state==="submitted"&&item.approvalConsistent&&item.scopeAuthorized&&item.responsible?.active)return "validation_pending";
 if(item.dueState==="overdue"||item.dueState==="due_today"||item.dueState==="due_soon")return item.dueState;
 // A pending receipt is informational, not a missed SLA or a conduct assessment.
 // No arbitrary grace period: an approved, accessible open assignment can be pending.
 if(item.approvalConsistent&&item.scopeAuthorized&&item.responsible?.active&&item.missionStatus!=="draft"&&item.deadline&&!item.acknowledgedAt)return "receipt_pending";
 return null;
}
function ensure(){
 db.exec(`CREATE TABLE IF NOT EXISTS executive_owner_intervention_alerts(
 organization_id TEXT NOT NULL, mission_id TEXT NOT NULL, kind TEXT NOT NULL,
 first_seen_at TEXT NOT NULL,last_seen_at TEXT NOT NULL,resolved_at TEXT,
 PRIMARY KEY(organization_id,mission_id,kind));`);
}
export class ExecutiveOwnerInterventionAlertService{
 /** Private owner-only ledger. Never emit to shared organization notification rooms,
  * WhatsApp, generic business signals or third-party models. */
 // Round-robin over eligible organizations: bounded work per scheduler pass.
 private static cursor="";
 static pass(){
  const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executive_owner_intervention_links'").get();
  if(!exists)return {processed:0,failed:0};
  const rows=db.prepare(`SELECT o.organization_id AS orgId,MIN(u.id) AS ownerId
   FROM organization_settings o JOIN users u ON u.organization_id=o.organization_id
   WHERE o.status='active' AND u.role='owner' AND u.global_status='active'
   AND o.organization_id>? AND EXISTS(SELECT 1 FROM executive_owner_intervention_links l WHERE l.organization_id=o.organization_id)
   GROUP BY o.organization_id ORDER BY o.organization_id LIMIT 20`).all(this.cursor) as {orgId:string;ownerId:string}[];
  let processed=0,failed=0;
  for(const row of rows){
   this.cursor=row.orgId;
   try{this.reconcile(row.orgId,row.ownerId);processed++;}
   catch{failed++;}
  }
  if(rows.length<20)this.cursor="";
  return {processed,failed};
 }
 static reconcile(orgId:string,ownerId:string){
  const snapshot=G.monitoring(orgId,ownerId);
  ensure();
  if(!snapshot.missionLayerEnabled)return {active:0,paused:true,truncated:snapshot.truncated};
  const now=new Date().toISOString();
  return db.transaction(()=>{
   const upsert=db.prepare(`INSERT INTO executive_owner_intervention_alerts
    (organization_id,mission_id,kind,first_seen_at,last_seen_at,resolved_at)
    VALUES(?,?,?,?,?,NULL)
    ON CONFLICT(organization_id,mission_id,kind) DO UPDATE SET
    first_seen_at=CASE WHEN resolved_at IS NOT NULL THEN excluded.first_seen_at ELSE first_seen_at END,
    last_seen_at=excluded.last_seen_at,resolved_at=NULL`);
   const resolve=db.prepare("UPDATE executive_owner_intervention_alerts SET resolved_at=? WHERE organization_id=? AND mission_id=? AND resolved_at IS NULL AND kind<>?");
   let active=0;
   for(const item of snapshot.items){
    const kind=interventionAlertKind(item);
    resolve.run(now,orgId,item.missionId,kind??"");
    if(kind){upsert.run(orgId,item.missionId,kind,now,now);active++;}
   }
   // A truncated read cannot establish that an older alert was resolved.
   return {active,paused:false,truncated:snapshot.truncated};
  })();
 }
 static list(orgId:string,ownerId:string){
  const snapshot=G.monitoring(orgId,ownerId);
  ensure();
  type Row={mission_id:string;kind:Kind;first_seen_at:string;last_seen_at:string};
  const rows=db.prepare("SELECT mission_id,kind,first_seen_at,last_seen_at FROM executive_owner_intervention_alerts WHERE organization_id=? AND resolved_at IS NULL ORDER BY first_seen_at DESC LIMIT 501").all(orgId) as Row[];
  const current=new Map(snapshot.items.map(i=>[i.missionId,i]));
  const items=snapshot.missionLayerEnabled?rows.slice(0,500).flatMap(r=>{
   const item=current.get(r.mission_id);
   // Suppress stale or unobserved alerts; never invent current status.
   return item&&interventionAlertKind(item)===r.kind?[{missionId:r.mission_id,kind:r.kind,title:item.title,deadline:item.deadline,impedimentReportedAt:r.kind==="support_needed"?item.progress?.lastEvent?.recordedAt??null:null,firstSeenAt:r.first_seen_at,lastSeenAt:r.last_seen_at}]:[];
  }):[];
  return {items,paused:!snapshot.missionLayerEnabled,truncated:snapshot.truncated||rows.length>500,limitations:["Alertas privados no painel do proprietário, sem entrega externa.","Um alerta ativo por intervenção e situação prioritária; resolução não comprova resultado.","Consulta limitada às vinculações observadas.","Recebimento pendente é informativo, sem prazo de ciência definido; revisão, apoio e vencimento têm prioridade. Não representa atraso do colaborador.","Entrega apresentada solicita validação do proprietário; o prazo original permanece visível. Impedimento declarado prioriza apoio gerencial após revisão de autorização e antes de vencimento. O prazo continua visível. A resolução declarada não comprova a solução nem a entrega."]};
 }
}
