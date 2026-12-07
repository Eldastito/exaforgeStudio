import db from "./db.js";
import {ExecutiveOwnerReportService} from "./ExecutiveOwnerReportService.js";
import {ExecutiveOwnerHistoryService} from "./ExecutiveOwnerHistoryService.js";
import {composeOwnerPdf} from "./ExecutiveOwnerPdfService.js";

type Report=ReturnType<typeof ExecutiveOwnerReportService.read>;
type Intent="interventions"|"priorities"|"history"|"recurrence"|"sales"|"stock"|"commission"|"customers"|"quality"|"summary"|"sellers";
const norm=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
/** Conservative intent selection: ambiguous scope or unsupported date is
 * explicitly refused, never silently substituted with a different period. */
export function detectOwnerIntent(question:string):Intent|null{
 const q=norm(question);
 if(/intervenc|aguardam? validac|precisam? de apoio|resultados? (observados?|avaliados?)|que aprendemos/.test(q))return "interventions";
 if(/recorr|reincid|aconteceu antes|se repet|problemas repetidos/.test(q))return "recurrence";
 if(/historico|memoria executiva|relatorios anteriores|relatorios arquivados/.test(q))return "history";
 if(/qualidade dos dados|limitac|dados falt|dados incomplet|confiabilidade/.test(q))return "quality";
 if(/prioridade|atencao|plano de acao|recomendac|diagnostico|risco/.test(q))return "priorities";
 if(/comiss|corridas/.test(q))return "commission";
 if(/vendedor|equipe de vendas/.test(q))return "sellers";
 if(/estoque|demandas nao atendidas|mercadoria/.test(q))return "stock";
 if(/crm|cliente|atendimento|oportunidade/.test(q))return "customers";
 if(/venda|cota|meta/.test(q))return "sales";
 if(/resumo|panorama|como esta minha empresa|situacao da rede/.test(q))return "summary";
 return null;
}
export function isActiveOwner(orgId:string,actorId:string):boolean{
 if(!orgId||!actorId)return false;
 return !!db.prepare("SELECT 1 FROM users u JOIN organization_settings o ON o.organization_id=u.organization_id WHERE u.organization_id=? AND u.id=? AND u.role='owner' AND u.global_status='active' AND o.status='active'").get(orgId,actorId);
}
const limits=["As janelas das fontes são distintas; valores parciais não representam necessariamente totais.","Ausência de achados não comprova ausência de problemas. Nenhuma ação foi executada."];
type Answer={text:string;intent:Intent|null;sources:{service:string;period:string;generatedAt?:string;reportId?:string}[];limitations:string[]};
const sectionIndex:Partial<Record<Intent,number>>={summary:0,sales:1,sellers:2,commission:3,stock:4,customers:5,quality:7};
export function answerOwnerReport(report:Report,intent:Intent):Answer{
 const p=report.retailWeekly.periods.current;
 const source={service:"ExecutiveOwnerReportService",period:p.start+" a "+p.end,generatedAt:report.generatedAt};
 if(intent==="interventions"){
  const o=report.interventionOutcomes,w=report.interventionWeek;
  const lines=[
   o?`Fotografia das últimas 500 aprovações: ${o.submitted} aguardam validação; ${o.blockedDeclared} com impedimento declarado; ${o.validated} validadas e ${o.impactAssessed} com avaliação registrada. ${o.truncated?"Há registros fora da amostra.":""}`:"Resumo de intervenções indisponível.",
   ...(w?[`Eventos na última semana fechada (${w.period.start} a ${w.period.end}): ${w.validated} validações e ${w.assessed} avaliações registradas.`]:[]),
   `Achados atuais com histórico de comparações declaradas: ${report.interventionLearning?.length??0}. Esse histórico não comprova eficácia.`
  ];
  return {intent,text:lines.join("\n"),sources:[{...source,period:"Fotografia atual; eventos na semana "+p.start+" a "+p.end}],limitations:[...limits,"Apoio e resultados são declarados; consulte o Monitoramento para decisões autorizadas."]};
 }
 if(intent==="priorities"){
  const findings=report.diagnosis.findings;
  const text=findings.slice(0,15).map(f=>[
   f.priority+" — "+(f.storeId?report.retailWeekly.stores.find(s=>s.storeId===f.storeId)?.storeName||"Unidade":"Rede"),
   f.observation,...(f.hypothesis?["Hipótese: "+f.hypothesis]:[]),
   ...f.evidence.map(e=>"Evidência: "+e.metric+" = "+e.value+" ("+e.source+"; "+e.window+")"),
   "Ação proposta: "+f.action,"Papel sugerido: "+f.responsibleRole+"; prazo: "+f.suggestedDays+" dias.",
   "Critério de sucesso: "+f.successCriterion
  ].join("\n")).join("\n\n");
  return {intent,text:text?report.diagnosis.priorityPolicy+"\n\n"+text+(findings.length>15?"\n\nExibidos 15 de "+findings.length+" achados; consulte o relatório completo.":""):"Nenhum achado registrado nesta leitura; cobertura não confirmada.",sources:[source],limitations:[...limits,...report.diagnosis.limitations]};
 }
 const i=sectionIndex[intent];
 if(i===undefined)return {intent,text:"Selecione uma consulta ao histórico.",sources:[],limitations:limits};
 const section=composeOwnerPdf(report).sections[i];
 return {intent,text:section.heading+"\n"+section.lines.join("\n"),sources:[source],limitations:[...limits,...report.limitations]};
}
export class ExecutiveOwnerConversationService{
 static answer(orgId:string,actorId:string,question:unknown,selectedReportId?:unknown):Answer{
  if(!isActiveOwner(orgId,actorId))throw new Error("OWNER_REQUIRED");
  if(typeof question!=="string"||!question.trim()||question.length>1000)throw new Error("INVALID_QUESTION");
  if(selectedReportId!==undefined&&(typeof selectedReportId!=="string"||selectedReportId.length>128||!selectedReportId.trim()))throw new Error("INVALID_REPORT");
  const intent=detectOwnerIntent(question);
  const q=norm(question);
  const refuse=(text:string):Answer=>({intent,text,sources:[],limitations:limits});
  if(!intent)return refuse("Esta consulta ainda não está coberta pelo relatório executivo. Pergunte sobre prioridades, vendas e cotas, estoque, equipe, comissões, CRM, intervenções, qualidade dos dados ou histórico.");
  // This first slice answers scoped reports, not arbitrary store/date filters.
  // Avoid substituting network data for a named store or requested daily window.
  if(/\b(hoje|ontem|anteontem|amanha|esta semana|nesta semana|este mes|mes passado|semana retrasada|ultimos? \d+|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2})\b/.test(q))return refuse("Esta consulta usa a última semana completa ou um relatório histórico selecionado, não períodos livres. Consulte o relatório correspondente.");
  if(intent==="history"||intent==="recurrence"){
   const items=ExecutiveOwnerHistoryService.list(orgId).items;
   if(intent==="history"&&!selectedReportId)return {intent,text:items.length?items.map(i=>i.period.start+" a "+i.period.end+" — capturado em "+i.createdAt).join("\n"):"Nenhum relatório histórico disponível.",sources:items.map(i=>({service:"ExecutiveOwnerHistoryService",period:i.period.start+" a "+i.period.end,reportId:i.id,generatedAt:i.createdAt})),limitations:limits};
   const id=typeof selectedReportId==="string"?selectedReportId:items[0]?.id;
   if(!id)return refuse("Nenhum relatório histórico disponível.");
   const d=ExecutiveOwnerHistoryService.detail(orgId,id);
   if(!d)return refuse("Relatório histórico indisponível.");
   const rows=intent==="recurrence"?d.recurring:d.findings;
   return {intent,text:rows.length?rows.map(f=>f.priority+" — "+f.observation+(f.storeId?" (unidade "+f.storeId+")":" (rede)")).join("\n"):"Nenhum achado desta categoria registrado no histórico disponível; isso não comprova resolução.",sources:[{service:"ExecutiveOwnerHistoryService",period:d.period.start+" a "+d.period.end,reportId:d.id,generatedAt:d.createdAt}],limitations:d.limitations};
  }
  if(selectedReportId)return refuse("A consulta detalhada de indicadores históricos ainda não está disponível nesta conversa. Abra o PDF histórico selecionado.");
  if(/\b(loja|filial|unidade)\s+[a-z0-9]+/.test(q)&&!/(por loja|por unidade|qual loja|quais lojas|cada loja|todas as lojas)/.test(q))return refuse("Nesta versão, a consulta apresenta a rede completa. Use o filtro de loja na Central Executiva.");
  return answerOwnerReport(ExecutiveOwnerReportService.read(orgId),intent);
 }
}
