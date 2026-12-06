import db from "./db.js";
import {readDelivery} from "./ExecutiveInterventionDeliveryRead.js";
import {readInterventionProgress} from "./ExecutiveInterventionProgressRead.js";
/** Aggregate only; no employee names or free-text evidence in reports. */
export function readInterventionOutcomeSummary(org:string){
 const exists=(name:string)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
 if(!exists("executive_owner_intervention_approvals")||!exists("executive_owner_intervention_links"))return null;
 const rows=db.prepare(`SELECT a.mission_id,a.responsible_id,a.approved_at FROM executive_owner_intervention_approvals a
 WHERE a.organization_id=? AND EXISTS(SELECT 1 FROM executive_owner_intervention_links l WHERE l.organization_id=a.organization_id AND l.mission_id=a.mission_id)
 ORDER BY a.approved_at DESC,a.mission_id LIMIT 501`).all(org) as {mission_id:string;responsible_id:string;approved_at:string}[];
 const result={approved:0,started:0,blockedDeclared:0,submitted:0,correctionRequested:0,validated:0,impactAssessed:0,truncated:rows.length>500,generatedAt:new Date().toISOString()};
 for(const r of rows.slice(0,500)){
  result.approved++;
  const d=readDelivery(org,r.mission_id,r.responsible_id,r.approved_at);
  if(!d)continue;
  result.started++;
  if(readInterventionProgress(org,r.mission_id,r.responsible_id,r.approved_at)?.blocked)result.blockedDeclared++;
  if(d.state==="submitted")result.submitted++;
  if(d.state==="correction_requested")result.correctionRequested++;
  if(d.state==="validated")result.validated++;
  if(d.state==="impact_assessed")result.impactAssessed++;
 }
 return result;
}
