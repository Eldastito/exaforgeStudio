import { executiveCommissionSource, executivePolicyStatus, executiveEvidenceMetric, executiveEvidenceSource, executiveFindingLabel, executiveRetailSource, executiveStockStrategy } from "../lib/executiveReportLanguage.js";
import { ReportPdfService } from "./ReportPdfService.js";
import { ExecutiveOwnerReportService } from "./ExecutiveOwnerReportService.js";

type Report = ReturnType<typeof ExecutiveOwnerReportService.read>;
type Section = { heading:string; lines:string[] };
const number=(n:unknown)=>typeof n==="number"&&Number.isFinite(n)?n.toLocaleString("pt-BR"):"Não disponível";
const money=(n:unknown)=>typeof n==="number"&&Number.isFinite(n)?n.toLocaleString("pt-BR",{style:"currency",currency:"BRL"}):"Não disponível";
const pct=(n:unknown)=>typeof n==="number"&&Number.isFinite(n)?number(n)+"%":"Não disponível";
const period=(p:{start:string;end:string})=>p.start+" a "+p.end;
const pillars:Record<string,string>={commercial:"Comercial",operations:"Operações",finance:"Financeiro"};
const health:Record<string,string>={critical:"Crítico",attention:"Atenção",ok:"OK",unknown:"Sem dados"};

/** Compose from the owner report only. Do not export customer PII, seller IDs,
 * raw signal payloads or unresolved individual names. No calculation of new KPIs. */
export function composeOwnerPdf(report:Report) {
  const sections:Section[]=[];
  const add=(heading:string,lines:string[])=>sections.push({heading,lines:lines.length?lines:["Sem registros nesta leitura; cobertura não confirmada."]});
  const stores=report.retailWeekly.stores;
  add("1. Resumo executivo",[
    ...report.sections.map(s=>`${pillars[s.pillar]||"Gestão do negócio"}: ${health[s.health]||"Não confirmado"} | indicadores indisponíveis: ${s.missingIndicators}`),
    `Recomendações propostas: ${report.diagnosis.findings.length}. Ausência de achados não comprova ausência de problemas.`,
    "Indicadores do panorama atual (não são totais semanais):",
    ...report.sections.flatMap(s=>s.indicators.map(i=>`${pillars[s.pillar]} / ${i.label||"Indicador"}: ${i.unit==="BRL"?money(i.value):i.unit==="percent"?pct(i.value):number(i.value)} | base: ${i.basis==="fact"?"Registro":i.basis==="derived"?"Calculado com dados registrados":i.basis==="estimate"?"Estimativa":"Não confirmada"} | ${i.availability==="available"?"Disponível":"Indisponível"}`))
  ]);
  add("2. Vendas e cotas por unidade",[
    "Semana completa: "+period(report.retailWeekly.periods.current)+"; anterior: "+period(report.retailWeekly.periods.previous),
    "Fonte oficial para metas/comissões: "+executiveRetailSource(report.retailWeekly.source)+". Valores parciais; não são faturamento contábil.",
    ...stores.flatMap(s=>[s.storeName,`  Vendas registradas: ${money(s.current.recordedSales)} | semana anterior: ${money(s.previous.recordedSales)}`,`  Cota registrada: ${money(s.current.recordedQuota)} | % da cota nos dias com dados: ${pct(s.current.pairedAttainmentPercent)} | dias com venda e cota: ${s.current.pairedDays}`,`  Dias sem fonte oficial: ${s.current.missingOfficial} | divergências: ${s.current.divergenceDays} | ambíguos: ${s.current.ambiguousDays}`])
  ]);
  add("3. Evidências de vendas por vendedor (agregado)",[report.sellerEvidence.current,report.sellerEvidence.previous].map(s=>`${period(s.period)}: ${s.rows.length} registros agregados; ${s.reviewRows} para revisão; ${s.pdvRowsWithoutSellerCode} registros PDV sem código. Sem ranking ou avaliação individual.`));
  add("4. Metas, corridas e comissões",[
    "Mês encerrado: "+report.commissionEvidence.month+" | origem: "+executiveCommissionSource(report.commissionEvidence.source),
    "Valor aprovado registrado: "+money(report.commissionEvidence.runs.approvedAmount)+". Pagamento não confirmado.",
    "Apurações sobrepostas: "+report.commissionEvidence.runs.overlappingRunCount+" | revisão necessária: "+(report.commissionEvidence.runs.requiresReview?"Sim":"Não sinalizada"),
    ...(report.commissionEvidence.raceStores||[]).map((s:any)=>`${s.storeName}: ${s.monthly.quotaRecords} registros com cota válida, ${s.monthly.withoutUsableQuota} sem cota válida; política: ${executivePolicyStatus(s.policyStatus??"")}.`)
  ]);
  add("5. Estoque e demanda",[
    "Saldo: fotografia atual, não inventário físico confirmado. Estratégia: "+executiveStockStrategy(report.stockEvidence.strategy),
    ...report.stockEvidence.stores.map(s=>`${s.storeName}: positivos ${number(s.stock?.positiveRows)}; zerados ${number(s.stock?.zeroRows)}; negativos ${number(s.stock?.negativeRows)}; sem saldo válido ${number(s.stock?.unknownRows)}. Demandas registradas: ${s.currentDemand.registeredEvents} (${period(s.currentDemand.period)}). Cobertura não confirmada.`)
  ]);
  const crm=report.customerEvidence;
  add("6. Clientes, CRM e atendimento",[
    `Oportunidades paradas observadas: ${crm.opportunities.observedCount} (amostra limitada; prazo: ${crm.opportunities.thresholdDays} dias).`,
    ...[crm.recovery.current,crm.recovery.previous].map(s=>`${period(s.period)}: recuperação atribuída respaldada por pedidos: ${money(s.orderBackedAmount)}; estimativas: ${money(s.estimatedAmount)}. Causalidade não comprovada. Tickets repetidos excluídos: ${s.repeatedTicketsExcluded}.`),
    "Os dados de atendimento podem usar um horário de fechamento diferente do das vendas:",
    ...crm.floor.stores.map(s=>`${s.storeName}: atendimentos registrados ${s.current.recordedAttendances}; declarados ${pct(s.current.conversionDeclaredPct)}; confirmados ${pct(s.current.conversionConfirmedPct)}; sem desfecho conhecido ${number(s.current.unknown)}. Calibração: ${s.current.inCalibration?"Sim":"Não sinalizada"}.`)
  ]);
  add("7. Diagnóstico e plano sugerido",report.diagnosis.findings.flatMap(f=>[
    `${f.priority} | ${f.storeId?stores.find(s=>s.storeId===f.storeId)?.storeName||"Loja":"Rede"} | ${f.observation}`,
    ...(f.hypothesis?["Hipótese: "+f.hypothesis]:[]),
    "Ação sugerida: "+f.action,`Papel sugerido: ${f.responsibleRole} | Prazo sugerido: ${f.suggestedDays} dias`,
    "Critério de sucesso: "+f.successCriterion,
    ...f.evidence.map(e=>`Evidência: ${executiveEvidenceSource(e.source)} / ${executiveEvidenceMetric(e.metric)}: ${number(e.value)} | ${e.window}`)
  ]));
  add("8. Qualidade e limitações",[
    ...report.limitations,...report.retailWeekly.limitations,...report.sellerEvidence.limitations,...report.commissionEvidence.limitations,...report.stockEvidence.limitations,...crm.limitations,...report.diagnosis.limitations,
    "As recomendações deste diagnóstico são propostas; consulte os registros de intervenções para acompanhar decisões humanas."
  ]);
  const o=report.interventionOutcomes;
  if(o)add("9. Acompanhamento de intervenções (histórico consultado)",[
   "Fotografia das últimas 500 aprovações, não um total semanal. Estados históricos declarados; não comprovam execução, autorização atual ou impacto causal.",
   `Aprovações: ${o.approved} | Inícios: ${o.started} | Impedimentos declarados: ${o.blockedDeclared}`,
   `Aguardando validação: ${o.submitted} | Correção solicitada: ${o.correctionRequested} | Validadas: ${o.validated} | Resultado avaliado: ${o.impactAssessed}`,
   "Base parcial: "+(o.truncated?"Sim":"Não sinalizada"),"Sem nomes ou conteúdo das evidências. Avaliação qualitativa não equivale a resultado financeiro comprovado."
  ]);
  const week=report.interventionWeek;
  if(week)add("10. Eventos na semana de referência",[
   `${week.period.start} a ${week.period.end}, horário de São Paulo. Eventos registrados, não intervenções únicas.`,
   `Entregas: ${week.submitted} | Correções: ${week.correctionRequested} | Validações: ${week.validated} | Avaliações: ${week.assessed}`
  ]);
  const learning=report.interventionLearning??[];
  if(learning.length)add("11. Histórico comparável declarado",[
   "Correspondências por tipo de achado e escopo. Inclui resultados favoráveis, desfavoráveis, estáveis e inconclusivos; não é comprovação de eficácia.",
   ...learning.map(h=>{
    const count=(...keys:string[])=>h.rows.filter(r=>keys.includes(r.result)).reduce((n,r)=>n+r.total,0);
    return `${executiveFindingLabel(h.code)} | ${h.storeId?stores.find(s=>s.storeId===h.storeId)?.storeName??"Unidade":"Rede"}: ${count("improved")} melhoraram, ${count("worsened")} pioraram, ${count("stable")} estáveis e ${count("insufficient_data","not_comparable")} inconclusivos.`;
   })
  ]);
  return {title:"Relatório de Inteligência Executiva",subtitle:"CONFIDENCIAL | Rede completa | Leitura sob demanda em "+report.generatedAt,sections,footer:"ZapFlow - uso gerencial restrito ao destinatário autorizado. Não constitui demonstração contábil."};
}
export class ExecutiveOwnerPdfService {
  /** Caller authorizes owner and derives orgId from authenticated session.
   * No disk persistence, public URL, S3 mirror or client-supplied report. */
  static render(orgId:string):Promise<Buffer> {
    return ReportPdfService.renderSimplePdf(orgId,composeOwnerPdf(ExecutiveOwnerReportService.read(orgId)));
  }
}
