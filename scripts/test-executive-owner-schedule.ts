import assert from "node:assert/strict";
import os from "node:os";import path from "node:path";import fs from "node:fs";import {randomUUID} from "node:crypto";
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"zf-owner-schedule-"));
process.env.DATA_DIR=dir;process.env.NODE_ENV="production";process.env.JWT_SECRET="test-owner-schedule-secret-123456";
async function main(){
 const db=(await import("../src/server/db.js")).default;
 const {ExecutiveOwnerScheduleService:S,ownerScheduleDue,validateOwnerSchedule}=await import("../src/server/ExecutiveOwnerScheduleService.js");
 const {ExecutiveOwnerHistoryService:H}=await import("../src/server/ExecutiveOwnerHistoryService.js");
 const {completedWeeks}=await import("../src/server/ExecutiveRetailWeeklyService.js");
 const config={enabled:true,weekday:1,hour:8,minute:0};
 const monday=new Date("2026-12-07T11:00:00Z");
 assert.equal(ownerScheduleDue(config,new Date("2026-12-07T10:59:59Z"),null),false);
 assert.equal(ownerScheduleDue(config,monday,null),true);
 assert.equal(ownerScheduleDue(config,new Date("2026-12-10T15:00:00Z"),null),true);
 assert.equal(ownerScheduleDue(config,monday,"2026-11-30"),false);
 assert.equal(ownerScheduleDue({...config,enabled:false},monday,null),false);
 assert.equal(ownerScheduleDue({...config,weekday:7},monday,null),false);
 for(const invalid of [{...config,weekday:0},{...config,weekday:8},{...config,hour:24},{...config,minute:60},{...config,enabled:"true"},{...config,hour:1.5},null])assert.throws(()=>validateOwnerSchedule(invalid));
 assert.deepEqual(validateOwnerSchedule({...config,organizationId:"ignored"}),config);
 const orgA=randomUUID(),orgB=randomUUID(),orgC=randomUUID();
 for(const [org,status] of [[orgA,"active"],[orgB,"active"],[orgC,"inactive"]])db.prepare("INSERT INTO organization_settings (id,organization_id,business_name,status) VALUES(?,?,?,?)").run(randomUUID(),org,"Test",status);
 assert.equal(S.get(orgA).enabled,false);
 S.save(orgA,null,{enabled:true,weekday:1,hour:0,minute:0});
 S.save(orgC,null,{enabled:true,weekday:1,hour:0,minute:0});
 assert.equal(S.get(orgB).enabled,false);
 const orig=H.capture;
 const captured:string[]=[];
 let shouldFail=true;
 H.capture=(org,actor)=>{
  captured.push(org);assert.equal(actor,null);
  if(shouldFail)throw new Error("test failure");
  return {id:"fixture",createdAt:new Date().toISOString(),period:completedWeeks().current,expiresAt:"2099-01-01T00:00:00Z",schemaVersion:1,created:true};
 };
 try{
  const now=new Date();
  assert.equal(S.pass(now).attempted,1);
  assert.equal(S.get(orgA).lastStatus,"failed");
  assert.equal(S.pass(now).attempted,0);
  db.prepare("UPDATE executive_owner_schedule SET last_attempt_at=? WHERE organization_id=?").run(new Date(now.getTime()-31*60*1000).toISOString(),orgA);
  shouldFail=false;
  assert.equal(S.pass(now).attempted,1);
  assert.equal(S.get(orgA).lastStatus,"captured");
  assert.equal(S.pass(now).attempted,0);
  assert.deepEqual(captured,[orgA,orgA]);
  S.save(orgA,null,{...config,enabled:false});
  assert.equal(S.get(orgA).enabled,false);
  assert.equal(S.get(orgA).lastStatus,"captured");
 }finally{H.capture=orig;}
 console.log("executive-owner-schedule: validation, timezone, isolation, retry and dedupe passed");
}
main().then(()=>{fs.rmSync(dir,{recursive:true,force:true});process.exit(0)}).catch(e=>{console.error(e);try{fs.rmSync(dir,{recursive:true,force:true})}catch{}process.exit(1)});
