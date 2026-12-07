import db from "./db.js";
import {networkDelegationGranted} from "./ExecutiveNetworkDelegationService.js";
import {RetailStoreScopeService} from "./RetailStoreScopeService.js";
export type InterventionScope={kind:"unknown"|"network"|"store";storeId:string|null;storeName:string|null;storeActive:boolean};
export class ExecutiveInterventionScopeService{
 static read(orgId:string,missionId:string):InterventionScope{
  const unknown:InterventionScope={kind:"unknown",storeId:null,storeName:null,storeActive:false};
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executive_owner_intervention_scopes'").get())return unknown;
  const row=db.prepare("SELECT scope_kind,store_id FROM executive_owner_intervention_scopes WHERE organization_id=? AND mission_id=?").get(orgId,missionId) as {scope_kind:string;store_id:string|null}|undefined;
  if(!row)return unknown;
  if(row.scope_kind==="network"&&row.store_id===null)return {kind:"network",storeId:null,storeName:null,storeActive:false};
  if(row.scope_kind!=="store"||!row.store_id)return unknown;
  const store=db.prepare("SELECT name,active FROM retail_stores WHERE organization_id=? AND id=?").get(orgId,row.store_id) as {name:string;active:number}|undefined;
  return {kind:"store",storeId:row.store_id,storeName:store?.name??null,storeActive:store?.active===1};
 }
 static eligible(orgId:string,userId:string,scope:InterventionScope){
  const user=db.prepare("SELECT u.role FROM users u JOIN organization_settings o ON o.organization_id=u.organization_id WHERE u.organization_id=? AND u.id=? AND u.global_status='active' AND o.status='active'").get(orgId,userId) as {role:string}|undefined;
  if(!user||scope.kind==="unknown")return false;
  if(scope.kind==="store"){
   if(!scope.storeId||!scope.storeActive)return false;
   return user.role==="owner"||RetailStoreScopeService.isAssignedTo(orgId,userId,scope.storeId);
  }
  // Network-level delegation is limited to owner or a central administrator.
  // Missing store assignment does not by itself confer network authority.
  return user.role==="owner"||(user.role==="admin"&&!RetailStoreScopeService.hasAnyAssignment(orgId,userId)&&networkDelegationGranted(orgId,userId));
 }
}
