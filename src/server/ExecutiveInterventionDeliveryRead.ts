import db from "./db.js";
import {executiveEvidenceForDelivery} from "./ExecutiveInterventionEvidenceStore.js";
import {decodeInterventionMeasurement,readInterventionMeasurement} from "./ExecutiveInterventionMeasurementStore.js";
import {readInterventionExecutionStart} from "./ExecutiveInterventionExecutionRead.js";
export type DeliveryKind="submitted"|"correction_requested"|"validated"|"impact_assessed";
type Row={sequence:number;kind:DeliveryKind;note:string;recorded_at:string;actor_id:string;request_id:string};
export function ensureDelivery(){
 db.exec(`CREATE TABLE IF NOT EXISTS executive_intervention_delivery_events(
 organization_id TEXT NOT NULL,mission_id TEXT NOT NULL,responsible_id TEXT NOT NULL,assigned_at TEXT NOT NULL,started_at TEXT NOT NULL,
 sequence INTEGER NOT NULL,kind TEXT NOT NULL,note TEXT NOT NULL,recorded_at TEXT NOT NULL,actor_id TEXT NOT NULL,request_id TEXT NOT NULL,
 PRIMARY KEY(organization_id,mission_id,responsible_id,assigned_at,started_at,sequence),
 UNIQUE(organization_id,mission_id,responsible_id,assigned_at,started_at,request_id));
 CREATE INDEX IF NOT EXISTS idx_exec_delivery_org_at ON executive_intervention_delivery_events(organization_id,recorded_at);`);
}
export function readDelivery(org:string,mission:string,responsible:string,assigned:string,history=false,ownerDetail=false){
 const started=readInterventionExecutionStart(org,mission,responsible,assigned);
 if(!started)return null;
 const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executive_intervention_delivery_events'").get();
 const rows=exists?db.prepare("SELECT sequence,kind,"+(history?"note":"NULL AS note")+",recorded_at FROM executive_intervention_delivery_events WHERE organization_id=? AND mission_id=? AND responsible_id=? AND assigned_at=? AND started_at=? ORDER BY sequence DESC LIMIT 101").all(org,mission,responsible,assigned,started) as Row[]:[];
 const allowed=["submitted","correction_requested","validated","impact_assessed"];
 if(rows.some((r,i)=>!allowed.includes(r.kind)||!Number.isSafeInteger(r.sequence)||r.sequence<1||!Number.isFinite(Date.parse(r.recorded_at))||Date.parse(r.recorded_at)<Date.parse(started)||Date.parse(r.recorded_at)>Date.now()||(i>0&&(rows[i-1].sequence!==r.sequence+1||Date.parse(rows[i-1].recorded_at)<Date.parse(r.recorded_at)))))return null;
 const latest=rows[0];
 const state=latest?.kind??"not_submitted";
 const measurement=ownerDetail&&state==="impact_assessed"?readInterventionMeasurement([org,mission,responsible,assigned,started],latest.sequence):null;
 return {measurement:measurement?decodeInterventionMeasurement(measurement.payload):null,sequence:latest?.sequence??0,state,lastAt:latest?.recorded_at??null,history:history?rows.slice(0,100).reverse().map(r=>({sequence:r.sequence,kind:r.kind,note:r.note,recordedAt:r.recorded_at,attachments:r.kind==="submitted"?executiveEvidenceForDelivery([org,mission,responsible,assigned,started],r.sequence):[]})):[],truncated:history&&rows.length>100};
}
