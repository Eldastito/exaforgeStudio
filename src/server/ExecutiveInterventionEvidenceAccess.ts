import {ExecutiveAssignedInterventionService as Assigned} from "./ExecutiveAssignedInterventionService.js";
import {ExecutiveOwnerInterventionGovernanceService as Governance} from "./ExecutiveOwnerInterventionGovernanceService.js";
import {executiveEvidenceDownload} from "./ExecutiveInterventionEvidenceStore.js";
import {logAuthEvent} from "./auditLog.js";
import type {Response} from "express";

export function sendExecutiveInterventionEvidence(org:string,actor:string,mission:string,id:string,owner:boolean,res:Response){
 let context:[string,string,string,string,string];
 if(owner){
  const d=Governance.detail(org,actor,mission);
  if(!d?.approval||!d.approvalConsistent||!d.scopeAuthorized||!d.responsibleActive||!d.startedAt)
   return res.status(404).json({error:"Evidência indisponível."});
  context=[org,mission,d.approval.responsible_id,d.approval.approved_at,d.startedAt];
 }else{
  const d=Assigned.detail(org,actor,mission);
  if(!d?.startedAt)return res.status(404).json({error:"Evidência indisponível."});
  context=[org,mission,actor,d.assignedAt,d.startedAt];
 }
 const file=executiveEvidenceDownload(context,id);
 if(!file)return res.status(404).json({error:"Evidência indisponível."});
 logAuthEvent(org,actor,mission,"EXECUTIVE_INTERVENTION_EVIDENCE_DOWNLOADED",{attachmentId:id});
 return res.set({"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff",
  "Content-Type":"application/octet-stream","Content-Disposition":`attachment; filename="${file.name}"`}).send(file.payload);
}
