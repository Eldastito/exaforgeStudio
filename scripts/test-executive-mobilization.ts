import assert from "node:assert/strict";
import {buildMobilization,summarizeMobilization,type MobilizationItem} from "../src/server/ExecutiveInterventionMobilization.js";

const base=Date.parse("2026-12-01T12:00:00.000Z");
const now=base+1000*60000;
const at=(minutes:number)=>new Date(base+minutes*60000).toISOString();
function item(r:number|null,s:number|null,overrides:Partial<MobilizationItem>={}):MobilizationItem{
 return {approved:true,approvedAt:at(0),acknowledgedAt:r===null?null:at(r),startedAt:s===null?null:at(s),
 needsReview:false,closed:false,approvalConsistent:true,scopeAuthorized:true,
 responsible:{id:"person-a",name:"Pessoa A",active:true},scope:{kind:"store",storeId:"a",storeName:"Unidade A"},...overrides};
}
const empty=summarizeMobilization([],now);
for(const m of [empty.receipt,empty.mobilization,empty.totalResponse])assert.deepEqual(m,{samples:0,meanMinutes:null,medianMinutes:null});
const zero=summarizeMobilization([item(0,0)],now);
assert.deepEqual(zero.totalResponse,{samples:1,meanMinutes:0,medianMinutes:0});
const complete=[item(10,30),item(20,60),item(90,120,{closed:true})];
const odd=summarizeMobilization(complete,now);
assert.deepEqual(odd.receipt,{samples:3,meanMinutes:40,medianMinutes:20});
assert.deepEqual(odd.mobilization,{samples:3,meanMinutes:30,medianMinutes:30});
assert.deepEqual(odd.totalResponse,{samples:3,meanMinutes:70,medianMinutes:60});
const even=summarizeMobilization(complete.slice(0,2),now);
assert.deepEqual(even.totalResponse,{samples:2,meanMinutes:45,medianMinutes:45});
const incomplete=summarizeMobilization([item(null,null),item(50,null),item(null,null,{closed:true}),item(70,null,{closed:true})],now);
assert.equal(incomplete.approved,4);
assert.equal(incomplete.awaitingReceipt,1);
assert.equal(incomplete.awaitingStart,1);
assert.equal(incomplete.closedIncomplete,2);
assert.deepEqual(incomplete.receipt,{samples:2,meanMinutes:60,medianMinutes:60});
assert.equal(incomplete.totalResponse.meanMinutes,null);
const invalid=summarizeMobilization([item(-1,1),item(10,5),item(null,20),item(1001,null),item(5,1001),item(null,null,{approvedAt:"invalid"}),item(null,null,{approvedAt:at(1001)}),item(1,null,{acknowledgedAt:"invalid"}),item(1,2,{startedAt:"invalid"})],now);
assert.equal(invalid.invalidChronology,9);
assert.equal(invalid.receipt.samples,0);
assert.equal(invalid.totalResponse.samples,0);
const excluded=summarizeMobilization([item(1,2,{needsReview:true}),item(1,2,{scopeAuthorized:false}),item(1,2,{approvalConsistent:false}),item(1,2,{responsible:null}),item(1,2,{responsible:{id:"person-a",name:"Pessoa A",active:false}}),item(1,2,{approved:false})],now);
assert.equal(excluded.approved,5);
assert.equal(excluded.excludedReview,5);
assert.equal(excluded.receipt.samples,0);
const items=[item(10,30),item(20,60,{scope:{kind:"store",storeId:"b",storeName:"Unidade A"},responsible:{id:"person-b",name:"Pessoa A",active:true}}),item(30,null,{scope:{kind:"network",storeId:null,storeName:null}}),item(null,null,{scope:{kind:"unknown",storeId:null,storeName:null},scopeAuthorized:false,responsible:null}),item(1,2,{approved:false})];
const snapshot=buildMobilization(items,new Date(now).toISOString(),true);
assert.equal(snapshot.truncated,true);
assert.equal(snapshot.company.approved,4);
assert.equal(snapshot.company.receipt.samples,3);
assert.equal(snapshot.company.totalResponse.samples,2);
assert.equal(snapshot.company.excludedReview,1);
assert.equal(snapshot.byScope.length,4);
assert.equal(snapshot.byScope.reduce((n,g)=>n+g.approved,0),4);
assert.equal(snapshot.byScope.find(g=>g.id==="store:a")?.totalResponse.meanMinutes,30);
assert.equal(snapshot.byScope.find(g=>g.id==="store:b")?.totalResponse.meanMinutes,60);
assert.equal(snapshot.byScope.find(g=>g.id==="network")?.awaitingStart,1);
assert.equal(snapshot.byScope.find(g=>g.id==="unknown")?.excludedReview,1);
assert.equal(snapshot.byResponsible.length,2);
assert.equal(snapshot.byResponsible.find(g=>g.id==="person-a")?.approved,2);
assert.equal(snapshot.byResponsible.find(g=>g.id==="person-b")?.approved,1);
assert.equal(snapshot.company.receipt.meanMinutes,20);
assert.equal(snapshot.company.mobilization.meanMinutes,30);
assert.equal(snapshot.company.totalResponse.meanMinutes,45);
assert.notEqual(snapshot.company.receipt.meanMinutes!+snapshot.company.mobilization.meanMinutes!,snapshot.company.totalResponse.meanMinutes);
assert.equal(snapshot.company.approved,snapshot.company.totalResponse.samples+snapshot.company.awaitingReceipt+snapshot.company.awaitingStart+snapshot.company.closedIncomplete+snapshot.company.invalidChronology+snapshot.company.excludedReview);
console.log("executive-mobilization: mean, median, coverage, chronology, identity grouping and distinct sample sets passed");
