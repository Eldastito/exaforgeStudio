import db from "./db.js";
import {ExecutiveAssignedInterventionService as Assigned} from "./ExecutiveAssignedInterventionService.js";
import {logAuthEvent} from "./auditLog.js";

export type ProgressKind="progress_reported"|"impediment_reported"|"impediment_cleared";
type EventRow={sequence:number;request_id:string;kind:ProgressKind;recorded_at:string;note:string|null};
function ensure(){
 db.exec(`CREATE TABLE IF NOT EXISTS executive_intervention_progress_events(
 organization_id TEXT NOT NULL,mission_id TEXT NOT NULL,responsible_id TEXT NOT NULL,
 assigned_at TEXT NOT NULL,started_at TEXT NOT NULL,sequence INTEGER NOT NULL CHECK(sequence>0),
 request_id TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('progress_reported','impediment_reported','impediment_cleared')),
 recorded_at TEXT NOT NULL,note TEXT,
 PRIMARY KEY(organization_id,mission_id,responsible_id,assigned_at,started_at,sequence),
 UNIQUE(organization_id,mission_id,responsible_id,assigned_at,started_at,request_id));`);
 const cols=db.prepare("PRAGMA table_info(executive_intervention_progress_events)").all() as {name:string}[];
 if(!cols.some(c=>c.name==="note"))db.exec("ALTER TABLE executive_intervention_progress_events ADD COLUMN note TEXT");
}
function project(row:EventRow){
 return {sequence:row.sequence,kind:row.kind,recordedAt:row.recorded_at,requestId:row.request_id,note:row.note};
}
/** Append-only human declarations, independent of mission state and verified outcomes.
 * Optional bounded note; no percentage, automated action or external notification. */
export class ExecutiveInterventionProgressService{
 static record(orgId:string,actorId:string,missionId:string,input:unknown){
  const v=input as {confirmUpdate?:unknown;assignedAt?:unknown;startedAt?:unknown;requestId?:unknown;expectedSequence?:unknown;kind?:unknown;note?:unknown}|null;
  if(v?.confirmUpdate!==true||typeof v.assignedAt!=="string"||!v.assignedAt||typeof v.startedAt!=="string"||!v.startedAt||
   typeof v.requestId!=="string"||!/^[A-Za-z0-9_-]{16,128}$/.test(v.requestId)||
   typeof v.expectedSequence!=="number"||!Number.isSafeInteger(v.expectedSequence)||v.expectedSequence<0||
   (v.kind!=="progress_reported"&&v.kind!=="impediment_reported"&&v.kind!=="impediment_cleared"))throw Error("INVALID_PROGRESS_UPDATE");
  if(v.note!==undefined&&(typeof v.note!=="string"||v.note.length>2000))throw Error("INVALID_PROGRESS_UPDATE");
  const note=typeof v.note==="string"?v.note.trim()||null:null;
  const kind=v.kind,requestId=v.requestId,expected=v.expectedSequence;
  return db.transaction(()=>{
   const item=Assigned.detail(orgId,actorId,missionId);
   if(!item)throw Error("INTERVENTION_NOT_FOUND");
   if(item.closed)throw Error("INTERVENTION_CLOSED");
   if(item.assignedAt!==v.assignedAt)throw Error("ASSIGNMENT_CHANGED");
   if(!item.startedAt)throw Error("EXECUTION_START_REQUIRED");
   if(item.startedAt!==v.startedAt)throw Error("EXECUTION_START_CHANGED");
   if(item.missionStatus!=="ready"||!item.delivery||!["not_submitted","correction_requested"].includes(item.delivery.state))throw Error("INVALID_EXECUTION_STATE");
   ensure();
   const key=[orgId,missionId,actorId,item.assignedAt,item.startedAt];
   const prior=db.prepare("SELECT sequence,request_id,kind,recorded_at,note FROM executive_intervention_progress_events WHERE organization_id=? AND mission_id=? AND responsible_id=? AND assigned_at=? AND started_at=? AND request_id=?").get(...key,requestId) as EventRow|undefined;
   if(prior){
    if(prior.kind!==kind||prior.sequence!==expected+1||prior.note!==note)throw Error("PROGRESS_REQUEST_CONFLICT");
    return {created:false,missionId,assignedAt:item.assignedAt,startedAt:item.startedAt,event:project(prior)};
   }
   const latest=db.prepare("SELECT sequence,request_id,kind,recorded_at,note FROM executive_intervention_progress_events WHERE organization_id=? AND mission_id=? AND responsible_id=? AND assigned_at=? AND started_at=? ORDER BY sequence DESC LIMIT 1").get(...key) as EventRow|undefined;
   const current=latest?.sequence??0;
   if(current!==expected)throw Error("PROGRESS_VERSION_CONFLICT");
   if(current>=10000)throw Error("PROGRESS_LIMIT_REACHED");
   const blocked=latest?.kind==="impediment_reported";
   if((blocked&&kind!=="impediment_cleared")||(!blocked&&kind==="impediment_cleared"))throw Error("INVALID_PROGRESS_TRANSITION");
   const now=new Date().toISOString();
   if(now<item.startedAt||(latest&&now<latest.recorded_at))throw Error("INVALID_PROGRESS_TIME");
   const row:EventRow={sequence:current+1,request_id:requestId,kind,recorded_at:now,note};
   db.prepare("INSERT INTO executive_intervention_progress_events(organization_id,mission_id,responsible_id,assigned_at,started_at,sequence,request_id,kind,recorded_at,note) VALUES(?,?,?,?,?,?,?,?,?,?)").run(...key,row.sequence,row.request_id,row.kind,row.recorded_at,row.note);
   logAuthEvent(orgId,actorId,missionId,"EXECUTIVE_INTERVENTION_PROGRESS_RECORDED",{assignedAt:item.assignedAt,startedAt:item.startedAt,sequence:row.sequence,kind,recordedAt:now});
   return {created:true,missionId,assignedAt:item.assignedAt,startedAt:item.startedAt,event:project(row)};
  })();
 }
}
