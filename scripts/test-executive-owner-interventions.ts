import assert from "node:assert/strict";
import fs from "node:fs";import os from "node:os";import path from "node:path";import {randomUUID} from "node:crypto";
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"zf-owner-interventions-"));
process.env.DATA_DIR=dir;process.env.NODE_ENV="production";process.env.JWT_SECRET="test-owner-interventions-secret-123456";
async function main(){
 const db=(await import("../src/server/db.js")).default;
 const {ExecutiveOwnerInterventionService:I}=await import("../src/server/ExecutiveOwnerInterventionService.js");
 const {ExecutiveOwnerReportService:R}=await import("../src/server/ExecutiveOwnerReportService.js");
 const {MissionService:M}=await import("../src/server/MissionService.js");
 const a=randomUUID(),b=randomUUID(),owner=randomUUID(),other=randomUUID(),admin=randomUUID();
 for(const org of [a,b])db.prepare("INSERT INTO organization_settings(id,organization_id,business_name,status) VALUES(?,?,?,?)").run(randomUUID(),org,"Fixture","active");
 for(const [id,org,role] of [[owner,a,"owner"],[other,b,"owner"],[admin,a,"admin"]])db.prepare("INSERT INTO users(id,organization_id,role,global_status) VALUES(?,?,?,?)").run(id,org,role,"active");
 const old=R.read;
 let period={start:"2026-11-23",end:"2026-11-29"},value=5;
 R.read=(org)=>({generatedAt:new Date().toISOString(),retailWeekly:{periods:{current:period},stores:[]},stockEvidence:{stores:[]},diagnosis:{findings:org===a?[{code:"seller_identity_review",storeId:null,priority:"P1",observation:"Pendência observada",hypothesis:null,evidence:[{source:"sellerEvidence",metric:"reviewRows",value,window:period.start+" a "+period.end}],action:"Conferir atribuição de vendas.",responsibleRole:"Gestão comercial",suggestedDays:2,successCriterion:"Revisão documentada",status:"proposed"}]:[]}} as unknown as ReturnType<typeof R.read>);
 try{
  assert.throws(()=>I.list(a,admin),/OWNER_REQUIRED/);
  assert.throws(()=>I.list(a,other),/OWNER_REQUIRED/);
  const first=I.list(a,owner);
  assert.equal(first.items.length,1);assert.equal(M.list(a).length,0);
  const p=first.items[0];
  const input={findingKey:p.findingKey,evidenceDigest:p.evidenceDigest,confirmSharedDraft:true};
  assert.throws(()=>I.createDraft(a,owner,input),/MISSION_LAYER_DISABLED/);
  M.setEnabled(a,true);M.setEnabled(b,true);
  assert.throws(()=>I.createDraft(a,owner,{...input,confirmSharedDraft:false}),/INVALID_PROPOSAL/);
  assert.throws(()=>I.createDraft(b,other,input),/STALE_PROPOSAL/);
  assert.throws(()=>I.createDraft(a,admin,input),/OWNER_REQUIRED/);
  value=6;assert.throws(()=>I.createDraft(a,owner,input),/STALE_PROPOSAL/);value=5;
  const created=I.createDraft(a,owner,{...input,targetValue:99999,autonomyLevel:"autopilot",owner:other});
  assert.equal(created.created,true);assert.ok(created.mission);
  const id=created.mission!.missionId;
  const m=M.get(a,id)!;
  assert.equal(m.status,"draft");assert.equal(m.autonomyLevel,"off");assert.equal(m.owner,null);
  assert.equal(m.targetValue,null);assert.equal(m.deadline,null);assert.equal(m.baselineState,null);
  assert.ok(!m.description?.includes("reviewRows"));assert.equal(M.get(b,id),null);
  assert.equal(I.createDraft(a,owner,input).created,false);
  assert.equal(M.list(a).length,1);
  period={start:"2026-11-30",end:"2026-12-06"};
  const next=I.list(a,owner).items[0];
  assert.equal(next.existing?.missionId,id);
  assert.equal(I.createDraft(a,owner,{findingKey:next.findingKey,evidenceDigest:next.evidenceDigest,confirmSharedDraft:true}).created,false);
  M.cancel(a,id,owner);
  assert.equal(I.list(a,owner).items[0].existing,null);
  db.prepare("UPDATE users SET global_status='blocked' WHERE id=?").run(owner);
  assert.throws(()=>I.list(a,owner),/OWNER_REQUIRED/);
 }finally{R.read=old;}
 console.log("executive-owner-interventions: owner authorization, stale evidence, opt-in, draft-only, tenant isolation and dedupe passed");
}
main().then(()=>{fs.rmSync(dir,{recursive:true,force:true});process.exit(0)}).catch(e=>{console.error(e);try{fs.rmSync(dir,{recursive:true,force:true})}catch{}process.exit(1)});
