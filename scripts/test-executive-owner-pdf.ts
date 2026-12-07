import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { renderExecutiveLayout } from "../src/server/ExecutivePdfLayout.js";
import { composeOwnerPdf, composeOwnerPdfLayout } from "../src/server/ExecutiveOwnerPdfService.js";
const period={start:"2026-11-23",end:"2026-11-29"};
const week={recordedSales:null,recordedQuota:100,pairedAttainmentPercent:null,pairedDays:0,missingOfficial:1,divergenceDays:0,ambiguousDays:0};
const seller={period,rows:[{sellerName:"NOME PRIVADO",sellerId:"ID PRIVADO"}],reviewRows:1,pdvRowsWithoutSellerCode:0};
const recovery={period,orderBackedAmount:null,estimatedAmount:0,repeatedTicketsExcluded:0};
const r={generatedAt:"2026-12-04T12:00:00Z",sections:[],limitations:[],retailWeekly:{periods:{current:period,previous:period},source:"folha",stores:[{storeId:"s",storeName:"Loja teste",current:week,previous:week}],limitations:[]},sellerEvidence:{current:seller,previous:seller,limitations:[]},commissionEvidence:{month:"2026-11",source:"race",runs:{approvedAmount:null,overlappingRunCount:0,requiresReview:false},raceStores:[],limitations:[]},stockEvidence:{strategy:"collection_sellout",stores:[],limitations:[]},customerEvidence:{opportunities:{observedCount:0,thresholdDays:10},recovery:{current:recovery,previous:recovery},floor:{stores:[]},limitations:[]},diagnosis:{findings:[{priority:"P2",storeId:"s",observation:"Observação",hypothesis:"Hipótese não comprovada",action:"Conferir",responsibleRole:"Gestão",suggestedDays:3,successCriterion:"Conciliação",evidence:[{source:"retailWeekly",metric:"pairedDays",value:0,window:"semana"}]}],limitations:[]}} as unknown as Parameters<typeof composeOwnerPdf>[0];
r.interventionLearning = [{code:"negative_stock_review",storeId:"s",rows:[]}] as unknown as typeof r.interventionLearning;
const pdf=composeOwnerPdf(r);
const text=JSON.stringify(pdf);
assert.equal(pdf.sections.length,9);
assert.ok(pdf.subtitle.includes("CONFIDENCIAL"));
assert.ok(text.includes("Vendas registradas: Não disponível"));
assert.ok(text.includes("Pagamento não confirmado"));
assert.ok(text.includes("Hipótese: Hipótese não comprovada"));
assert.ok(text.includes("Causalidade não comprovada"));
assert.ok(!text.includes("NOME PRIVADO"));
assert.ok(!text.includes("ID PRIVADO"));
assert.ok(text.includes("Conferência de saldo negativo"));
assert.ok(text.includes("Fechamentos e cotas das lojas / Dias com venda e cota"));
assert.ok(!/negative_stock_review|retailWeekly|pairedDays|collection_sellout/.test(text));
const layout=composeOwnerPdfLayout(r,pdf);
assert.equal(layout.sections[0].title,"Vendas e cotas por loja");
assert.equal(layout.sections[1].title,"Ações recomendadas");
assert.equal(layout.period,"Semana de 23/11/2026 a 29/11/2026");
const table=layout.sections[0].blocks[0];
if (table.type !== "table") throw new Error("A seção de vendas precisa começar com uma tabela.");
// Capture the narrowed type for the async pagination test below.
const salesTable = table;
assert.deepEqual(table.rows[0].map(v=>v.replace(/\s/g," ")),["Loja teste","—","—","R$ 100,00","—","0"]);
assert.ok(!/PRIVATE|NOME PRIVADO|ID PRIVADO|retailWeekly|pairedDays|collection_sellout/.test(JSON.stringify(layout)));
assert.ok(JSON.stringify(layout.sections[1]).includes("Hipótese não comprovada"));

async function checkRendering() {
  // Large networks must render on multiple pages without losing the table.
  const large = {...layout,sections:[{title:"Vendas e cotas por loja",blocks:[{...salesTable,rows:Array.from({length:70},(_,i)=>[`Filial de teste ${i+1}`,...salesTable.rows[0].slice(1)])}]}]} satisfies typeof layout;
  const buffer = await renderExecutiveLayout({businessName:"Rede Exemplo",title:"Relatório de Inteligência Executiva",layout:large});
  assert.equal(buffer.subarray(0,5).toString(),"%PDF-");
  assert.ok((buffer.toString("latin1").match(/\/Type \/Page\b/g) || []).length>1);
  if(process.env.EXECUTIVE_PDF_STRESS_OUTPUT) await writeFile(process.env.EXECUTIVE_PDF_STRESS_OUTPUT,buffer);
  console.log("executive-owner-pdf: projection and pagination checks passed");
}
checkRendering().catch(e=>{console.error(e);process.exitCode=1;});
