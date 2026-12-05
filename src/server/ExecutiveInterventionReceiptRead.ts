import db from "./db.js";
/** Internal read model. Call only after authorizing the assignment or owner. */
export function readInterventionReceipt(orgId:string,missionId:string,responsibleId:string,assignedAt:string):string|null{
 if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executive_intervention_receipts'").get())return null;
 const row=db.prepare("SELECT acknowledged_at FROM executive_intervention_receipts WHERE organization_id=? AND mission_id=? AND responsible_id=? AND assigned_at=?").get(orgId,missionId,responsibleId,assignedAt) as {acknowledged_at:string}|undefined;
 return row?.acknowledged_at??null;
}
