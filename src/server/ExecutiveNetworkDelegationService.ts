import db from "./db.js";
import {logAuthEvent} from "./auditLog.js";
import {RetailStoreScopeService} from "./RetailStoreScopeService.js";
const hasTable=()=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executive_network_delegates'").get();
function authorize(org:string,actor:string){
 if(!db.prepare("SELECT 1 FROM users u JOIN organization_settings o ON o.organization_id=u.organization_id WHERE u.organization_id=? AND u.id=? AND u.role='owner' AND u.global_status='active' AND o.status='active'").get(org,actor))throw Error("OWNER_REQUIRED");
}
export function networkDelegationGranted(org:string,id:string){
 return hasTable()&&!!db.prepare("SELECT 1 FROM executive_network_delegates WHERE organization_id=? AND user_id=? AND enabled=1").get(org,id);
}
export class ExecutiveNetworkDelegationService{
 static list(org:string,actor:string){
  authorize(org,actor);
  const rows=db.prepare("SELECT id,name FROM users WHERE organization_id=? AND role='admin' AND global_status='active' ORDER BY name,id LIMIT 501").all(org) as {id:string;name:string|null}[];
  return {items:rows.slice(0,500).map(row=>({...row,granted:networkDelegationGranted(org,row.id),storeRestricted:RetailStoreScopeService.hasAnyAssignment(org,row.id)})),truncated:rows.length>500};
 }
 static set(org:string,actor:string,target:string,enabled:unknown,confirm:unknown){
  if(typeof enabled!=="boolean"||confirm!==true||!target||target.length>128)throw Error("INVALID_NETWORK_DELEGATION");
  return db.transaction(()=>{
   authorize(org,actor);
   const row=db.prepare("SELECT role,global_status FROM users WHERE organization_id=? AND id=?").get(org,target) as {role:string;global_status:string}|undefined;
   if(!row||(enabled&&(row.role!=="admin"||row.global_status!=="active"||RetailStoreScopeService.hasAnyAssignment(org,target))))throw Error("INVALID_NETWORK_DELEGATION");
   const granted=networkDelegationGranted(org,target);
   if(granted===enabled)return {enabled,changed:false};
   db.exec(`CREATE TABLE IF NOT EXISTS executive_network_delegates(
    organization_id TEXT NOT NULL,user_id TEXT NOT NULL,enabled INTEGER NOT NULL,updated_at TEXT NOT NULL,updated_by TEXT NOT NULL,
    PRIMARY KEY(organization_id,user_id))`);
   db.prepare(`INSERT INTO executive_network_delegates VALUES(?,?,?,?,?) ON CONFLICT(organization_id,user_id)
    DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at,updated_by=excluded.updated_by`).run(org,target,Number(enabled),new Date().toISOString(),actor);
   logAuthEvent(org,actor,target,"EXECUTIVE_NETWORK_DELEGATION_CHANGED",{enabled});
   return {enabled,changed:true};
  })();
 }
}
