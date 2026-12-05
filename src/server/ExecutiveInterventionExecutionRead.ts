import db from "./db.js";
import {readInterventionReceipt} from "./ExecutiveInterventionReceiptRead.js";

/** Internal read model: callers must authorize the owner or assigned user first.
 * A start declaration is valid only for the matching approval and receipt. */
export function readInterventionExecutionStart(orgId:string,missionId:string,responsibleId:string,assignedAt:string):string|null{
 if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executive_intervention_execution_starts'").get())return null;
 const acknowledgedAt=readInterventionReceipt(orgId,missionId,responsibleId,assignedAt);
 if(!acknowledgedAt)return null;
 const row=db.prepare("SELECT started_at,acknowledged_at FROM executive_intervention_execution_starts WHERE organization_id=? AND mission_id=? AND responsible_id=? AND assigned_at=?").get(orgId,missionId,responsibleId,assignedAt) as {started_at:string;acknowledged_at:string}|undefined;
 if(!row||row.acknowledged_at!==acknowledgedAt)return null;
 const assigned=Date.parse(assignedAt),received=Date.parse(acknowledgedAt),started=Date.parse(row.started_at);
 if(![assigned,received,started].every(Number.isFinite)||received<assigned||started<received||started>Date.now())return null;
 return row.started_at;
}
