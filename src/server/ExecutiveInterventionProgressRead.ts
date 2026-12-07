import db from "./db.js";
import {readInterventionExecutionStart} from "./ExecutiveInterventionExecutionRead.js";
import type {ProgressKind} from "./ExecutiveInterventionProgressService.js";
type Row={sequence:number;kind:ProgressKind;recorded_at:string;note:string|null};
const tableExists=()=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executive_intervention_progress_events'").get();
const project=(r:Row)=>({sequence:r.sequence,kind:r.kind,recordedAt:r.recorded_at,note:r.note});
/** Internal read model. The caller must first authorize the owner or assigned user.
 * The original assignment and validated start are the only history keys. */
export function readInterventionProgress(orgId:string,missionId:string,responsibleId:string,assignedAt:string,includeHistory=false){
 const startedAt=readInterventionExecutionStart(orgId,missionId,responsibleId,assignedAt);
 if(!startedAt)return null;
 const key=[orgId,missionId,responsibleId,assignedAt,startedAt];
 const empty={sequence:0,blocked:false,lastEvent:null,history:[],historyTruncated:false};
 if(!tableExists())return empty;
 const cols=db.prepare("PRAGMA table_info(executive_intervention_progress_events)").all() as {name:string}[];
 const noteColumn=cols.some(c=>c.name==="note")?"note":"NULL AS note";
 const latest=db.prepare("SELECT sequence,kind,recorded_at,"+(includeHistory?noteColumn:"NULL AS note")+" FROM executive_intervention_progress_events WHERE organization_id=? AND mission_id=? AND responsible_id=? AND assigned_at=? AND started_at=? ORDER BY sequence DESC LIMIT 1").get(...key) as Row|undefined;
 if(!latest)return empty;
 // Never represent an inconsistent timestamp as an observed progress event.
 const valid=(r:Row)=>Number.isSafeInteger(r.sequence)&&r.sequence>0&&["progress_reported","impediment_reported","impediment_cleared"].includes(r.kind)&&Number.isFinite(Date.parse(r.recorded_at))&&Date.parse(r.recorded_at)>=Date.parse(startedAt)&&Date.parse(r.recorded_at)<=Date.now();
 if(!valid(latest))return null;
 const rows=includeHistory?db.prepare("SELECT sequence,kind,recorded_at,"+noteColumn+" FROM executive_intervention_progress_events WHERE organization_id=? AND mission_id=? AND responsible_id=? AND assigned_at=? AND started_at=? ORDER BY sequence DESC LIMIT 101").all(...key) as Row[]:[];
 if(rows.some((r,i)=>!valid(r)||(i>0&&(rows[i-1].sequence!==r.sequence+1||Date.parse(rows[i-1].recorded_at)<Date.parse(r.recorded_at)))))return null;
 return {sequence:latest.sequence,blocked:latest.kind==="impediment_reported",lastEvent:project(latest),history:rows.slice(0,100).reverse().map(project),historyTruncated:includeHistory&&rows.length>100};
}
