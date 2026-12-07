import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import {createHash,randomUUID} from "node:crypto";
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"zf-owner-history-"));
process.env.DATA_DIR=dir;process.env.NODE_ENV="production";process.env.JWT_SECRET="test-history-secret-123456";
async function main(){
 const db=(await import("../src/server/db.js")).default;
 const {ExecutiveOwnerHistoryService:H,recurringFindings}=await import("../src/server/ExecutiveOwnerHistoryService.js");
 const {ExecutiveOwnerReportService:R}=await import("../src/server/ExecutiveOwnerReportService.js");
 const orgA=randomUUID(),orgB=randomUUID();
 const p={start:"2026-11-23",end:"2026-11-29"},prev={start:"2026-11-16",end:"2026-11-22"};
 const finding={code:"sales_data_review",storeId:"store-a",priority:"P1",observation:"Conferência"};
 const f={...finding,hypothesis:null,action:"Conferir",responsibleRole:"Gerência",suggestedDays:2,successCriterion:"Conciliação",evidence:[]};
 const seller={period:p,rows:[{sellerName:"PRIVATE_SELLER"}],reviewRows:1,pdvRowsWithoutSellerCode:0};
 const recovery={period:p,orderBackedAmount:null,estimatedAmount:null,repeatedTicketsExcluded:0};
 const report={generatedAt:"2026-12-04T12:00:00Z",sections:[],limitations:[],retailWeekly:{periods:{current:p,previous:prev},source:"folha",stores:[],limitations:[]},sellerEvidence:{current:seller,previous:seller,limitations:[]},commissionEvidence:{month:"2026-11",source:"race",runs:{approvedAmount:null,overlappingRunCount:0,requiresReview:false},raceStores:[],limitations:[]},stockEvidence:{strategy:"collection_sellout",stores:[],limitations:[]},customerEvidence:{opportunities:{observedCount:0,thresholdDays:10},recovery:{current:recovery,previous:recovery},floor:{stores:[]},limitations:[]},diagnosis:{findings:[f],limitations:[]}} as unknown as ReturnType<typeof R.read>;
 const original=R.read;
 R.read=()=>report;
 try{
   const first=H.capture(orgA,null);assert.equal(first.created,true);
   const second=H.capture(orgA,null);assert.equal(second.created,false);assert.equal(second.id,first.id);
   assert.equal(H.list(orgA).items.length,1);assert.equal(H.list(orgB).items.length,0);
   assert.equal(H.detail(orgB,first.id),null);assert.equal(await H.pdf(orgB,first.id),null);
   const row=db.prepare("SELECT payload_json FROM executive_owner_history WHERE organization_id=? AND id=?").get(orgA,first.id) as {payload_json:string};
   assert.ok(!row.payload_json.includes("PRIVATE_SELLER"));
   const payload=JSON.parse(row.payload_json);
   assert.equal(payload.layout.version,1);
   assert.equal(recurringFindings(payload,{...payload,period:prev}).length,1);
   assert.equal(recurringFindings(payload,{...payload,period:{start:"2026-11-09",end:"2026-11-15"}}).length,0);
   assert.equal(recurringFindings(payload,{...payload,period:prev,findings:[{...finding,storeId:"other"}]}).length,0);
   const {layout: _layout,...legacyPayload}=payload;
   const oldId=randomUUID();
   const encoded=JSON.stringify({...legacyPayload,period:prev});
   db.prepare("INSERT INTO executive_owner_history(id,organization_id,created_at,period_start,period_end,expires_at,schema_version,sha256,payload_json) VALUES(?,?,?,?,?,?,?,?,?)").run(oldId,orgA,new Date().toISOString(),prev.start,prev.end,"2099-01-01T00:00:00Z",1,createHash("sha256").update(encoded).digest("hex"),encoded);
   assert.equal(H.detail(orgA,first.id)?.recurring.length,1);
   const oldPdf=await H.pdf(orgA,oldId);assert.equal(oldPdf?.subarray(0,5).toString(),"%PDF-");
   const pdf=await H.pdf(orgA,first.id);assert.equal(pdf?.subarray(0,5).toString(),"%PDF-");
   db.prepare("UPDATE executive_owner_history SET payload_json='{}' WHERE organization_id=? AND id=?").run(orgA,first.id);
   assert.throws(()=>H.detail(orgA,first.id),/integrity/);
   db.prepare("UPDATE executive_owner_history SET expires_at='2000-01-01T00:00:00Z' WHERE organization_id=? AND id=?").run(orgA,first.id);
   assert.equal(H.detail(orgA,first.id),null);assert.equal(H.list(orgA).items.length,1);
   console.log("executive-owner-history: isolation, deduplication, expiry, integrity, recurrence and PDF checks passed");
 }finally{R.read=original;}
}
main().then(()=>{fs.rmSync(dir,{recursive:true,force:true});process.exit(0)}).catch(e=>{console.error(e);try{fs.rmSync(dir,{recursive:true,force:true})}catch{}process.exit(1)});
