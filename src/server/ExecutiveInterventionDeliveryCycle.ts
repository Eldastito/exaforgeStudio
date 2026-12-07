import db from "./db.js";
import {evaluateOfficialQuota,readQuotaBaseline} from "./ExecutiveInterventionQuotaBaseline.js";
import {ExecutiveAssignedInterventionService as Assigned} from "./ExecutiveAssignedInterventionService.js";
import {ExecutiveOwnerInterventionGovernanceService as G} from "./ExecutiveOwnerInterventionGovernanceService.js";
import {MissionService} from "./MissionService.js";
import {ensureDelivery,readDelivery,type DeliveryKind} from "./ExecutiveInterventionDeliveryRead.js";
import {evaluateInterventionMeasurement} from "./ExecutiveInterventionMeasurement.js";
import {insertInterventionMeasurement,readInterventionMeasurement} from "./ExecutiveInterventionMeasurementStore.js";
import {attachExecutiveEvidence,sameExecutiveEvidence,type inspectExecutiveEvidence} from "./ExecutiveInterventionEvidenceStore.js";
import {logAuthEvent} from "./auditLog.js";
export class ExecutiveInterventionDeliveryCycle{
 static record(org:string,actor:string,mission:string,input:unknown,owner:boolean,attachments:ReturnType<typeof inspectExecutiveEvidence>[]=[]){
  const v=input as {kind?:unknown;note?:unknown;confirm?:unknown;assignedAt?:unknown;startedAt?:unknown;expectedSequence?:unknown;requestId?:unknown;measurement?:unknown;quotaPeriod?:unknown}|null;
  if(!v||v.confirm!==true||typeof v.note!=="string"||v.note.trim().length<10||v.note.length>2000||typeof v.requestId!=="string"||!/^[A-Za-z0-9_-]{16,128}$/.test(v.requestId)||typeof v.expectedSequence!=="number"||!Number.isSafeInteger(v.expectedSequence)||v.expectedSequence<0||typeof v.assignedAt!=="string"||typeof v.startedAt!=="string"||(owner?typeof v.kind!=="string"||!["correction_requested","validated","impact_assessed"].includes(v.kind):v.kind!=="submitted"))throw Error("DELIVERY_INVALID");
  if(attachments.length&&(owner||v.kind!=="submitted"))throw Error("DELIVERY_INVALID");
  if((v.measurement!==undefined||v.quotaPeriod!==undefined)&&(!owner||v.kind!=="impact_assessed"||(v.measurement!==undefined&&v.quotaPeriod!==undefined)))throw Error("DELIVERY_INVALID");
  const kind=v.kind as DeliveryKind,note=v.note.trim(),requestId=v.requestId,expected=v.expectedSequence;
  return db.transaction(()=>{
   if(!MissionService.isEnabled(org))throw Error("DELIVERY_UNAVAILABLE");
   let responsible:string,assigned:string,started:string,currentStoreId:string|null=null;
   if(owner){
    const d=G.detail(org,actor,mission);
    if(!d?.approval||!d.approvalConsistent||!d.scopeAuthorized||!d.responsibleActive||!d.startedAt||d.mission.status!=="ready")throw Error("DELIVERY_UNAVAILABLE");
    currentStoreId=d.scope.storeId;
    responsible=d.approval.responsible_id;assigned=d.approval.approved_at;started=d.startedAt;
   }else{
    const d=Assigned.detail(org,actor,mission);
    if(!d||d.closed||d.missionStatus!=="ready"||!d.startedAt||!d.progress||d.progress.blocked)throw Error("DELIVERY_UNAVAILABLE");
    responsible=actor;assigned=d.assignedAt;started=d.startedAt;
   }
   if(assigned!==v.assignedAt||started!==v.startedAt)throw Error("DELIVERY_CONFLICT");
   ensureDelivery();
   const key:[string,string,string,string,string]=[org,mission,responsible,assigned,started];
   const quota=owner&&v.quotaPeriod!==undefined?readQuotaBaseline(org,mission,assigned):null;
   if(v.quotaPeriod!==undefined&&(!quota||quota.storeId!==currentStoreId))throw Error("MEASUREMENT_INVALID");
   const previous=db.prepare("SELECT sequence,kind,note,actor_id FROM executive_intervention_delivery_events WHERE organization_id=? AND mission_id=? AND responsible_id=? AND assigned_at=? AND started_at=? AND request_id=?").get(...key,requestId) as {sequence:number;kind:string;note:string;actor_id:string}|undefined;
   const manual=v.measurement===undefined?null:evaluateInterventionMeasurement(v.measurement,started);
   if(previous){
    const saved=kind==="impact_assessed"?readInterventionMeasurement(key,previous.sequence)?.payload??null:null;
    const sameMeasurement=quota
     ? saved!==null&&JSON.parse(saved)?.kind==="official_quota_comparison"&&JSON.parse(saved)?.after?.start===v.quotaPeriod
     : saved===(manual?JSON.stringify(manual):null);
    if(previous.sequence!==expected+1||previous.kind!==kind||previous.note!==note||previous.actor_id!==actor||
      (kind==="submitted"&&!sameExecutiveEvidence(key,previous.sequence,attachments))||!sameMeasurement)throw Error("DELIVERY_CONFLICT");
    return {created:false,delivery:readDelivery(org,mission,responsible,assigned,true,owner)};
   }
   const measurement=quota?evaluateOfficialQuota(org,quota,started,v.quotaPeriod):manual;
   const current=readDelivery(org,mission,responsible,assigned);
   if(!current||current.sequence!==expected||expected>=1000)throw Error("DELIVERY_CONFLICT");
   const valid=kind==="submitted"?["not_submitted","correction_requested"].includes(current.state):kind==="impact_assessed"?current.state==="validated":current.state==="submitted";
   if(!valid)throw Error("DELIVERY_CONFLICT");
   const now=new Date().toISOString();
   if(Date.parse(now)<Date.parse(started)||(current.lastAt&&Date.parse(now)<Date.parse(current.lastAt)))throw Error("DELIVERY_CONFLICT");
   db.prepare("INSERT INTO executive_intervention_delivery_events(organization_id,mission_id,responsible_id,assigned_at,started_at,sequence,kind,note,recorded_at,actor_id,request_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(...key,expected+1,kind,note,now,actor,requestId);
   attachExecutiveEvidence(key,expected+1,attachments);
   if(measurement)insertInterventionMeasurement(key,expected+1,measurement);
   logAuthEvent(org,actor,mission,"EXECUTIVE_INTERVENTION_DELIVERY_EVENT",{kind,sequence:expected+1,recordedAt:now,attachmentCount:attachments.length});
   return {created:true,delivery:readDelivery(org,mission,responsible,assigned,true,owner)};
  })();
 }
}
