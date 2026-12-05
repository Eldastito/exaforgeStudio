import db from "./db.js";
import {ExecutiveAssignedInterventionService as Assigned} from "./ExecutiveAssignedInterventionService.js";
import {logAuthEvent} from "./auditLog.js";

type StartRecord={started_at:string;acknowledged_at:string};
function ensure(){
 db.exec(`CREATE TABLE IF NOT EXISTS executive_intervention_execution_starts(
 organization_id TEXT NOT NULL, mission_id TEXT NOT NULL,
 responsible_id TEXT NOT NULL, assigned_at TEXT NOT NULL,
 acknowledged_at TEXT NOT NULL, started_at TEXT NOT NULL,
 PRIMARY KEY(organization_id,mission_id,responsible_id,assigned_at));`);
}
/** Human declaration, not a mission transition, command or verified outcome. */
export class ExecutiveInterventionExecutionService{
 static start(orgId:string,actorId:string,missionId:string,input:unknown){
  const v=input as {confirmStart?:unknown;assignedAt?:unknown}|null;
  if(v?.confirmStart!==true||typeof v.assignedAt!=="string"||!v.assignedAt)throw Error("INVALID_START_CONFIRMATION");
  return db.transaction(()=>{
   const item=Assigned.detail(orgId,actorId,missionId);
   if(!item)throw Error("INTERVENTION_NOT_FOUND");
   if(item.closed)throw Error("INTERVENTION_CLOSED");
   if(item.assignedAt!==v.assignedAt)throw Error("ASSIGNMENT_CHANGED");
   if(!item.acknowledgedAt)throw Error("RECEIPT_REQUIRED");
   const now=new Date().toISOString();
   if(!Number.isFinite(Date.parse(item.acknowledgedAt))||item.acknowledgedAt<item.assignedAt||item.acknowledgedAt>now)throw Error("INVALID_RECEIPT");
   ensure();
   const key=[orgId,missionId,actorId,item.assignedAt];
   const previous=db.prepare("SELECT started_at,acknowledged_at FROM executive_intervention_execution_starts WHERE organization_id=? AND mission_id=? AND responsible_id=? AND assigned_at=?").get(...key) as StartRecord|undefined;
   if(previous){
    if(previous.acknowledged_at!==item.acknowledgedAt)throw Error("INVALID_RECEIPT");
    return {created:false,missionId,assignedAt:item.assignedAt,acknowledgedAt:previous.acknowledged_at,startedAt:previous.started_at};
   }
   // Do not start from an inconsistent or already advanced mission state.
   if(item.missionStatus!=="ready")throw Error("INVALID_EXECUTION_STATE");
   db.prepare("INSERT INTO executive_intervention_execution_starts(organization_id,mission_id,responsible_id,assigned_at,acknowledged_at,started_at) VALUES(?,?,?,?,?,?)").run(...key,item.acknowledgedAt,now);
   logAuthEvent(orgId,actorId,missionId,"EXECUTIVE_INTERVENTION_STARTED",{previousState:"acknowledged",state:"start_declared",assignedAt:item.assignedAt,acknowledgedAt:item.acknowledgedAt,startedAt:now});
   return {created:true,missionId,assignedAt:item.assignedAt,acknowledgedAt:item.acknowledgedAt,startedAt:now};
  })();
 }
}
