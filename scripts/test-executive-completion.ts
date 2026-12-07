import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {evaluateInterventionMeasurement as measure} from "../src/server/ExecutiveInterventionMeasurement.js";
import {executiveInterventionSituation as state,hasExecutionDeadline} from "../src/server/ExecutiveInterventionSituation.js";

const dir=mkdtempSync(join(tmpdir(),"zf-exec-completion-"));
process.env.DATA_DIR=dir;
process.env.NODE_ENV="production";
process.env.JWT_SECRET="test-exec-completion-secret-not-for-production";
async function main(){
 const base={approved:true,missionStatus:"ready",acknowledgedAt:"2026-07-08T11:00:00Z",startedAt:"2026-07-08T12:00:00Z",progress:{blocked:false},delivery:{state:"not_submitted"}};
 assert.equal(state({...base,startedAt:null,acknowledgedAt:null}),"delegated");
 assert.equal(state({...base,startedAt:null}),"acknowledged");
 assert.equal(state(base),"in_progress");
 assert.equal(state({...base,progress:{blocked:true}}),"blocked");
 assert.equal(state({...base,delivery:{state:"submitted"}}),"awaiting_validation");
 assert.equal(state({...base,delivery:{state:"validated"}}),"validated");
 assert.equal(state({...base,delivery:{state:"impact_assessed"}}),"outcome_assessed");
 assert.equal(state({...base,delivery:{state:"impact_assessed"},needsReview:true}),"review_required");
 assert.equal(state({...base,delivery:null}),"review_required");
 assert.equal(state({...base,closed:true,delivery:{state:"validated"}}),"closed_unverified");
 assert.equal(hasExecutionDeadline("outcome_assessed"),false);
 assert.equal(hasExecutionDeadline("correction_requested"),true);
 const raw={metric:"closing_discrepancy_days",source:"Folha confirmada no teste",
  before:{start:"2026-07-06",end:"2026-07-07",value:2,coveredDays:2},
  after:{start:"2026-07-08",end:"2026-07-09",value:1,coveredDays:2}};
 const now=new Date("2026-07-11T12:00:00Z"), started=base.startedAt;
 const m=measure(raw,started,now);
 assert.equal(m.result,"improved");assert.equal(m.delta,-1);assert.equal(m.relativePercent,-50);
 assert.equal(measure({...raw,after:{...raw.after,value:null,coveredDays:0}},started,now).result,"insufficient_data");
 assert.equal(measure({...raw,after:{...raw.after,end:"2026-07-08",coveredDays:1}},started,now).result,"not_comparable");
 assert.equal(measure({...raw,before:{...raw.before,value:0}},started,now).relativePercent,null);
 assert.equal(measure({...raw,metric:"paired_quota_percent"},started,now).deltaUnit,"p.p.");
 assert.throws(()=>measure({...raw,metric:"constructor"},started,now),/MEASUREMENT_INVALID/);
 assert.throws(()=>measure({...raw,before:{...raw.before,end:"2026-07-08"}},started,now),/MEASUREMENT_INVALID/);
 const db=(await import("../src/server/db.js")).default;
 const {ensureDelivery}=await import("../src/server/ExecutiveInterventionDeliveryRead.js");
 const {inspectExecutiveEvidence,scanExecutiveEvidence,attachExecutiveEvidence,executiveEvidenceForDelivery,executiveEvidenceDownload,sameExecutiveEvidence}=await import("../src/server/ExecutiveInterventionEvidenceStore.js");
 const {insertInterventionMeasurement,readInterventionMeasurement}=await import("../src/server/ExecutiveInterventionMeasurementStore.js");
 const {interventionWeeklyEvidence,interventionDeclaredLearning}=await import("../src/server/ExecutiveInterventionReportEvidence.js");
 const {createHash,randomUUID}=await import("node:crypto");
 const {freezeQuotaBaseline,readQuotaBaseline,evaluateOfficialQuota}=await import("../src/server/ExecutiveInterventionQuotaBaseline.js");
 db.prepare("INSERT INTO organization_settings(id,organization_id,business_name,status,retail_official_sale_source) VALUES(?,?,?,?,?)").run("x","a","Fixture","active","folha");
 const s="pilot";
 const closed=db.prepare("INSERT INTO retail_daily_closings(id,organization_id,store_id,closing_date,status,informed_total,system_total) VALUES(?,?,?,?,?,?,?)");
 const quota=db.prepare("INSERT INTO retail_store_quotas(id,organization_id,store_id,quota_date,quota_amount) VALUES(?,?,?,?,?)");
 const monday=Date.parse("2026-07-06T00:00:00Z");
 for(let i=0;i<14;i++){
  const date=new Date(monday+i*86400000).toISOString().slice(0,10);
  closed.run(randomUUID(),"a",s,date,"approved",i<7?70:90,200);quota.run(randomUUID(),"a",s,date,100);
 }
 const grantedAt="2026-07-13T15:00:00.000Z";
 freezeQuotaBaseline("a","quota-mission",grantedAt,s,85);
 const baseline=readQuotaBaseline("a","quota-mission",grantedAt);
 assert.ok(baseline);
 assert.equal(readQuotaBaseline("other","quota-mission",grantedAt),null);
 assert.equal(baseline.before.value,70); // Folha, not 200 from the PDV.
 const final=evaluateOfficialQuota("a",baseline,grantedAt,"2026-07-13",new Date("2026-07-21T12:00:00Z"));
 assert.equal(final.delta,20);assert.equal(final.targetReached,true);
 db.prepare("UPDATE organization_settings SET retail_official_sale_source='system' WHERE organization_id=?").run("a");
 assert.equal(evaluateOfficialQuota("a",baseline,grantedAt,"2026-07-13",new Date("2026-07-21T12:00:00Z")).targetReached,null);

 const key:[string,string,string,string,string]=["a","m","r","2026-07-08T10:00:00.000Z","2026-07-08T12:00:00.000Z"];
 const fake=Buffer.from("%PDF-1.4\n%%EOF");
 const checked=inspectExecutiveEvidence({buffer:fake,originalname:"arquivo.pdf",mimetype:"application/pdf"});
 assert.throws(()=>inspectExecutiveEvidence({buffer:fake,originalname:"x.png",mimetype:"image/png"}),/EVIDENCE_INVALID/);
 assert.throws(()=>inspectExecutiveEvidence({buffer:fake,originalname:"../x.pdf",mimetype:"application/pdf"}),/EVIDENCE_INVALID/);
 assert.throws(()=>inspectExecutiveEvidence({buffer:Buffer.alloc(1024*1024+1),originalname:"x.pdf",mimetype:"application/pdf"}),/EVIDENCE_INVALID/);
 delete process.env.EXECUTIVE_EVIDENCE_UPLOAD_ENABLED;
 await assert.rejects(scanExecutiveEvidence([checked]),/EVIDENCE_UNAVAILABLE/);
 process.env.EXECUTIVE_EVIDENCE_UPLOAD_ENABLED="true";
 ensureDelivery();
 db.prepare("INSERT INTO executive_intervention_delivery_events VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(...key,1,"submitted","Fixture","2026-07-12T23:00:00.000Z","r","upload-fixture-0001");
 // Store test is separate from the scanner: no fixture is a real user upload.
 attachExecutiveEvidence(key,1,[checked]);
 const [file]=executiveEvidenceForDelivery(key,1);
 assert.equal(file.size,fake.length);assert.equal(sameExecutiveEvidence(key,1,[checked]),true);
 assert.deepEqual(executiveEvidenceDownload(key,file.id)?.payload,fake);
 assert.equal(executiveEvidenceDownload(["b",...key.slice(1)] as typeof key,file.id),null);
 assert.equal(executiveEvidenceDownload(["a","m","another",key[3],key[4]],file.id),null);
 assert.equal(executiveEvidenceForDelivery(key,2).length,0);
 db.prepare("INSERT INTO executive_intervention_delivery_events VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(...key,2,"impact_assessed","Fixture","2026-07-13T03:00:00.000Z","owner","impact-fixture-0001");
 insertInterventionMeasurement(key,2,m);
 assert.equal(readInterventionMeasurement(key,2)?.result,"improved");
 assert.equal(readInterventionMeasurement(["b",...key.slice(1)] as typeof key,2),null);
 db.exec("CREATE TABLE IF NOT EXISTS executive_owner_intervention_links(organization_id TEXT,mission_id TEXT,finding_key TEXT)");
 db.prepare("INSERT INTO executive_owner_intervention_links(organization_id,mission_id,finding_key) VALUES(?,?,?)").run("a","m",createHash("sha256").update(JSON.stringify(["closing",null])).digest("hex"));
 const period={start:"2026-07-06",end:"2026-07-12"};
 assert.equal(interventionWeeklyEvidence("a",period)?.submitted,1);
 assert.equal(interventionWeeklyEvidence("a",period)?.assessed,0);
 assert.equal(interventionWeeklyEvidence("b",period)?.submitted,0);
 assert.equal(interventionDeclaredLearning("a",[{code:"closing",storeId:null}])[0].rows[0].total,1);
 assert.equal(interventionDeclaredLearning("b",[{code:"closing",storeId:null}]).length,0);
 assert.equal(interventionDeclaredLearning("a",[{code:"closing",storeId:"other-store"}]).length,0);
 assert.equal(interventionDeclaredLearning("a",[{code:"closing",storeId:null}])[0].provenEffect,false);
 db.close();
 console.log("OK: estado, mensuração, limites de anexos, integridade, vínculo e isolamento, semana e histórico.");
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>rmSync(dir,{recursive:true,force:true}));
