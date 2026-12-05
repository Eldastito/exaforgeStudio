import assert from "node:assert/strict";
import fs from "node:fs";import os from "node:os";import path from "node:path";import {randomUUID} from "node:crypto";
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"zf-owner-conversation-"));
process.env.DATA_DIR=dir;process.env.NODE_ENV="production";process.env.JWT_SECRET="test-owner-conversation-secret-123456";
async function main(){
 const db=(await import("../src/server/db.js")).default;
 const {ExecutiveOwnerConversationService:C,detectOwnerIntent,isActiveOwner,answerOwnerReport}=await import("../src/server/ExecutiveOwnerConversationService.js");
 const {ExecutiveOwnerHistoryService:H}=await import("../src/server/ExecutiveOwnerHistoryService.js");
 const {ExecutiveOwnerReportService:R}=await import("../src/server/ExecutiveOwnerReportService.js");
 const org=randomUUID(),otherOrg=randomUUID(),owner=randomUUID(),otherOwner=randomUUID(),manager=randomUUID();
 for(const id of [org,otherOrg])db.prepare("INSERT INTO organization_settings(id,organization_id,business_name,status) VALUES(?,?,?,?)").run(randomUUID(),id,"Fixture","active");
 for(const [id,o,role] of [[owner,org,"owner"],[otherOwner,otherOrg,"owner"],[manager,org,"admin"]])db.prepare("INSERT INTO users(id,organization_id,role,global_status) VALUES(?,?,?,?)").run(id,o,role,"active");
 assert.equal(isActiveOwner(org,owner),true);
 assert.equal(isActiveOwner(org,otherOwner),false);
 assert.equal(isActiveOwner(org,manager),false);
 assert.throws(()=>C.answer(org,manager,"Vendas"),/OWNER_REQUIRED/);
 assert.throws(()=>C.answer(org,otherOwner,"Vendas"),/OWNER_REQUIRED/);
 assert.throws(()=>C.answer(org,owner,""),/INVALID_QUESTION/);
 assert.throws(()=>C.answer(org,owner,"a".repeat(1001)),/INVALID_QUESTION/);
 assert.throws(()=>C.answer(org,owner,"Histórico",42),/INVALID_REPORT/);
 for(const [q,intent] of [["Prioridades","priorities"],["Vendas e cotas","sales"],["Comissões","commission"],["Problemas recorrentes","recurrence"],["Relatórios anteriores","history"],["Qualidade dos dados","quality"],["Oportunidades no CRM","customers"],["Problemas no estoque","stock"],["Equipe de vendas","sellers"],["Resumo executivo","summary"]])assert.equal(detectOwnerIntent(q),intent);
 assert.equal(detectOwnerIntent("Qual a capital da França?"),null);
 assert.equal(C.answer(org,owner,"Vendas hoje").sources.length,0);
 assert.equal(C.answer(org,owner,"Vendas da loja Bangu").sources.length,0);
 const period={start:"2026-11-23",end:"2026-11-29"};
 const fixture={id:"report-fixture",period,createdAt:"2026-12-01T12:00:00Z",expiresAt:"2027-01-01T00:00:00Z",schemaVersion:1};
 const prevList=H.list,prevDetail=H.detail,prevRead=R.read;
 H.list=(o)=>({items:o===org?[fixture]:[],retentionDays:180,retentionStatus:"access_expiry_only"});
 const finding={code:"sales_data_review",storeId:null,priority:"P1" as const,observation:"Fechamentos exigem revisão"};
 H.detail=(o,id)=>o===org&&id===fixture.id?{...fixture,findings:[finding],recurring:[{...finding,interpretation:"registered_in_two_adjacent_periods"}],limitations:["Recorrência não prova causalidade"]}:null;
 const report={generatedAt:"2026-12-04T12:00:00Z",retailWeekly:{periods:{current:period},stores:[]},diagnosis:{priorityPolicy:"P1: integridade",findings:[{...finding,hypothesis:"Hipótese não confirmada",evidence:[{source:"retailWeekly",metric:"missingOfficial",value:3,window:"semana"}],action:"Conferir",responsibleRole:"Gestão",suggestedDays:2,successCriterion:"Conciliação",status:"proposed"}],limitations:["Sem prova causal"]}} as unknown as ReturnType<typeof R.read>;
 R.read=()=>report;
 try{
  const a=C.answer(org,owner,"Prioridades");
  assert.ok(a.text.includes("missingOfficial = 3"));
  assert.ok(a.text.includes("Hipótese não confirmada"));
  assert.ok(a.text.includes("Ação proposta"));
  assert.equal(a.sources[0].service,"ExecutiveOwnerReportService");
  assert.equal(C.answer(org,owner,"Histórico").sources[0].reportId,fixture.id);
  assert.ok(C.answer(org,owner,"Problemas recorrentes",fixture.id).text.includes(finding.observation));
  assert.equal(C.answer(otherOrg,otherOwner,"Histórico",fixture.id).sources.length,0);
  assert.equal(C.answer(org,owner,"Vendas",fixture.id).sources.length,0);
  db.prepare("UPDATE users SET global_status='blocked' WHERE id=?").run(owner);
  assert.throws(()=>C.answer(org,owner,"Prioridades"),/OWNER_REQUIRED/);
 }finally{H.list=prevList;H.detail=prevDetail;R.read=prevRead;}
 console.log("executive-owner-conversation: intent, ownership, tenant isolation, source grounding and unsupported scope checks passed");
}
main().then(()=>{fs.rmSync(dir,{recursive:true,force:true});process.exit(0)}).catch(e=>{console.error(e);try{fs.rmSync(dir,{recursive:true,force:true})}catch{}process.exit(1)});
