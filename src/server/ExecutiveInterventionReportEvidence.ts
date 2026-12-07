import db from "./db.js";
import {createHash} from "node:crypto";
import {hasInterventionMeasurements} from "./ExecutiveInterventionMeasurementStore.js";

const deliveryTable=()=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executive_intervention_delivery_events'").get();
const linkedTable=()=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executive_owner_intervention_links'").get();
const day=86400000;
const offset=new Intl.DateTimeFormat("en-US",{timeZone:"America/Sao_Paulo",timeZoneName:"longOffset"});
function localMidnight(date:string){
 const noon=new Date(date+"T12:00:00Z");
 const zone=offset.formatToParts(noon).find(p=>p.type==="timeZoneName")?.value;
 if(!zone||!/^GMT(?:[+-]\d{2}:\d{2})?$/.test(zone))throw Error("Unsupported São Paulo date");
 return new Date(date+"T00:00:00"+(zone.slice(3)||"Z")).toISOString();
}
export function interventionWeeklyEvidence(org:string,period:{start:string;end:string}){
 if(!deliveryTable()||!linkedTable())return null;
 const endExclusive=new Date(Date.parse(period.end+"T00:00:00Z")+day).toISOString().slice(0,10);
 const rows=db.prepare(`SELECT d.kind, COUNT(*) AS total FROM executive_intervention_delivery_events d
  WHERE d.organization_id=? AND d.recorded_at>=? AND d.recorded_at<?
  AND EXISTS(SELECT 1 FROM executive_owner_intervention_links l WHERE l.organization_id=d.organization_id AND l.mission_id=d.mission_id)
  GROUP BY d.kind`).all(org,localMidnight(period.start),localMidnight(endExclusive)) as {kind:string;total:number}[];
 const count=(kind:string)=>rows.find(r=>r.kind===kind)?.total??0;
 return {period,submitted:count("submitted"),correctionRequested:count("correction_requested"),validated:count("validated"),assessed:count("impact_assessed")};
}
export function interventionDeclaredLearning(org:string,findings:readonly {code:string;storeId:string|null}[]){
 if(!linkedTable()||!deliveryTable()||!hasInterventionMeasurements())return [];
 // Only server-derived finding IDs for this organization and exact scope. The
 // number is a description of declared history, never proof of effectiveness.
 const q=db.prepare(`SELECT m.metric,m.result,COALESCE(json_extract(m.payload,'$.kind'),'unknown') AS basis,COUNT(DISTINCT m.mission_id) AS total
  FROM executive_intervention_measurements m
  JOIN executive_intervention_delivery_events d ON d.organization_id=m.organization_id AND d.mission_id=m.mission_id
   AND d.responsible_id=m.responsible_id AND d.assigned_at=m.assigned_at AND d.started_at=m.started_at AND d.sequence=m.sequence AND d.kind='impact_assessed'
  WHERE m.organization_id=? AND EXISTS(SELECT 1 FROM executive_owner_intervention_links l WHERE l.organization_id=m.organization_id AND l.mission_id=m.mission_id AND l.finding_key=?)
  GROUP BY m.metric,m.result,basis`);
 return findings.slice(0,50).flatMap(f=>{
  const key=createHash("sha256").update(JSON.stringify([f.code,f.storeId])).digest("hex");
  const rows=q.all(org,key) as {metric:string;result:string;basis:string;total:number}[];
  return rows.length?[{code:f.code,storeId:f.storeId,rows,provenEffect:false as const}]:[];
 });
}
