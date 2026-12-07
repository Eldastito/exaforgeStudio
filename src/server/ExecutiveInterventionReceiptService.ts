import db from "./db.js";
import {ExecutiveAssignedInterventionService as Assigned} from "./ExecutiveAssignedInterventionService.js";
import {logAuthEvent} from "./auditLog.js";

type Receipt={responsible_id:string;assigned_at:string;acknowledged_at:string};
function ensure(){
 db.exec(`CREATE TABLE IF NOT EXISTS executive_intervention_receipts(
 organization_id TEXT NOT NULL, mission_id TEXT NOT NULL,
 responsible_id TEXT NOT NULL, assigned_at TEXT NOT NULL,
 acknowledged_at TEXT NOT NULL,
 PRIMARY KEY(organization_id,mission_id,responsible_id,assigned_at));`);
}
/** Durable declaration of receipt, not a change in mission status or proof of execution. */
export class ExecutiveInterventionReceiptService{
 static acknowledge(orgId:string,actorId:string,missionId:string,input:unknown){
  const claim=input as {confirmReceipt?:unknown;assignedAt?:unknown}|null;
  if(claim?.confirmReceipt!==true||(claim.assignedAt!==undefined&&typeof claim.assignedAt!=="string"))throw Error("INVALID_CONFIRMATION");
  return db.transaction(()=>{
   const item=Assigned.detail(orgId,actorId,missionId);
   if(!item)throw Error("INTERVENTION_NOT_FOUND");
   if(item.closed)throw Error("INTERVENTION_CLOSED");
   if(claim.assignedAt!==undefined&&claim.assignedAt!==item.assignedAt)throw Error("ASSIGNMENT_CHANGED");
   ensure();
   const key=[orgId,missionId,actorId,item.assignedAt];
   const now=new Date().toISOString();
   const result=db.prepare("INSERT OR IGNORE INTO executive_intervention_receipts(organization_id,mission_id,responsible_id,assigned_at,acknowledged_at) VALUES(?,?,?,?,?)").run(...key,now);
   const row=db.prepare("SELECT responsible_id,assigned_at,acknowledged_at FROM executive_intervention_receipts WHERE organization_id=? AND mission_id=? AND responsible_id=? AND assigned_at=?").get(...key) as Receipt;
   if(!row)throw Error("RECEIPT_NOT_PERSISTED");
   if(result.changes===1)logAuthEvent(orgId,actorId,missionId,"EXECUTIVE_INTERVENTION_RECEIVED",{previousState:"not_acknowledged",state:"acknowledged",assignedAt:item.assignedAt,acknowledgedAt:row.acknowledged_at});
   return {created:result.changes===1,missionId,assignedAt:row.assigned_at,acknowledgedAt:row.acknowledged_at};
  })();
 }
}
