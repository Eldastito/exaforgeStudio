import { executiveCommissionSource, executivePolicyStatus, executiveEvidenceMetric, executiveEvidenceSource, executiveFindingLabel, executiveRetailSource, executiveStockStrategy } from "../lib/executiveReportLanguage.js";
import { ReportPdfService } from "./ReportPdfService.js";
import { renderExecutiveLayout, type ExecutivePdfLayout, type PdfBlock, type PdfColumn } from "./ExecutivePdfLayout.js";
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
const localDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) ? s.split("-").reverse().join("/") : s;
const weekLabel = (p: { start: string; end: string }) => localDate(p.start) + " a " + localDate(p.end);
const display = (s: string) => s === "Não disponível" ? "—" : s;
const indicatorValue = (i: { unit: string; value: number | null }) =>
  display(i.unit === "BRL" ? money(i.value) : i.unit === "percent" ? pct(i.value) : number(i.value));
const readTime = (s: string) => {
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? "Data não informada" :
    d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }) + " (Brasília)";
};
const evidenceDate = (s: string) => s.replace(/\b\d{4}-\d{2}-\d{2}T[\d:.]+Z\b/g, readTime)
  .replace(/\b\d{4}-\d{2}-\d{2}\b/g, localDate);
const table = (cols: [string, number][], rows: string[][], valuesRight = true): PdfBlock => ({
  type: "table", columns: cols.map(([label, weight], i): PdfColumn => ({ label, weight, align: i && valuesRight ? "right" : "left" })), rows,
});
const note = (text: string): PdfBlock => ({ type: "note", text });
const paragraphs = (lines: string[], bullet = false): PdfBlock => ({ type: "paragraphs", lines, bullet });

/** Uses only the same owner-only data already included in the original PDF.
 * The visual projection also serves future archived copies, without raw data. */
export function composeOwnerPdfLayout(report: Report, legacy = composeOwnerPdf(report)): ExecutivePdfLayout {
  const stores = report.retailWeekly.stores;
  const { current, previous } = report.retailWeekly.periods;
  const storeName = (id: string | null) => id ? stores.find(s => s.storeId === id)?.storeName || "Loja" : "Rede";
  const sections: ExecutivePdfLayout["sections"] = [];
  const add = (title: string, ...blocks: PdfBlock[]) => sections.push({ title, blocks });
  const oldLines = (index: number) => (legacy.sections[index]?.lines || []).map(evidenceDate);
  const titleForSection: Record<string, string> = { commercial: "Comercial", operations: "Operações", finance: "Financeiro" };

  add("Vendas e cotas por loja",
    table([["Loja", 1.55], ["Vendas da semana", 1.1], ["Vendas da semana anterior", 1.15], ["Cota registrada", 1], ["% da cota", .75], ["Dias com venda e cota", .95]],
      stores.map(s => [s.storeName, display(money(s.current.recordedSales)), display(money(s.previous.recordedSales)), display(money(s.current.recordedQuota)), display(pct(s.current.pairedAttainmentPercent)), number(s.current.pairedDays)])),
    note("Fonte oficial: " + executiveRetailSource(report.retailWeekly.source) + ". — = dado não disponível; 0 = zero registrado. Atingimento considera só dias com venda e cota. Totais parciais não são faturamento contábil."));
  const findingCards: PdfBlock[] = report.diagnosis.findings.map(f => ({
    type: "card",
    kicker: (f.priority === "P1" ? "CONFERIR PRIMEIRO" : "INVESTIGAR OPORTUNIDADE") + "  •  " + storeName(f.storeId),
    title: f.action,
    body: f.observation + (f.hypothesis ? "\nHipótese: " + f.hypothesis : ""),
    meta: "Papel sugerido: " + f.responsibleRole + "  |  Prazo sugerido: " + f.suggestedDays + (f.suggestedDays === 1 ? " dia" : " dias"),
  }));
  add("Ações recomendadas",
    ...findingCards.length ? findingCards : [note("Nenhuma recomendação nesta leitura. Isso não confirma que todos os dados estejam completos.")],
    ...(findingCards.length ? [note("São sugestões para revisão humana. O relatório não cria tarefas nem envia mensagens.")] : []));
  add("Conferência dos fechamentos",
    table([["Loja", 1.65], ["Dias sem fonte oficial", 1], ["Dias com divergência", 1], ["Dias com dados inconclusivos", 1.2]],
      stores.map(s => [s.storeName, number(s.current.missingOfficial), number(s.current.divergenceDays), number(s.current.ambiguousDays)])));
  add("Indicadores do negócio",
    note("Panorama na data do relatório. Cada indicador segue o período da própria fonte; não são totais da semana."),
    ...report.sections.map(s => table([[titleForSection[s.pillar] || "Área", 2.5], ["Valor", 1.25], ["Tipo de dado", 1.55]],
      s.indicators.map(i => [i.label || "Indicador", indicatorValue(i), i.basis === "fact" ? "Registro" : i.basis === "derived" ? "Calculado" : i.basis === "estimate" ? "Estimativa" : "Não confirmado"]), false)));
  add("Vendas por vendedor e comissões",
    paragraphs(oldLines(2)),
    paragraphs(oldLines(3)));
  add("Estoque e demanda",
    note("Saldo registrado na data do relatório; não é inventário físico confirmado. Estratégia: " + executiveStockStrategy(report.stockEvidence.strategy) + "."),
    table([["Loja", 1.65], ["Saldo positivo", .95], ["Saldo zero", .9], ["Saldo negativo", .95], ["Sem saldo válido", 1], ["Demandas registradas", 1.1]],
      report.stockEvidence.stores.map(s => [s.storeName, display(number(s.stock?.positiveRows)), display(number(s.stock?.zeroRows)), display(number(s.stock?.negativeRows)), display(number(s.stock?.unknownRows)), number(s.currentDemand.registeredEvents)])),
    note("Demandas: " + weekLabel(current) + ". Cobertura não confirmada."));
  add("Clientes e atendimento",
    paragraphs(oldLines(5).slice(0, 3)),
    table([["Loja", 1.52], ["Atendimentos", 1], ["Conversão declarada", 1], ["Conversão confirmada", 1], ["Sem desfecho", .95], ["Em calibração", .95]],
      report.customerEvidence.floor.stores.map(s => [s.storeName, number(s.current.recordedAttendances), display(pct(s.current.conversionDeclaredPct)), display(pct(s.current.conversionConfirmedPct)), display(number(s.current.unknown)), s.current.inCalibration ? "Sim" : "Não sinalizada"])),
    note("Os dados de atendimento podem usar um horário de fechamento diferente do das vendas."));
  if (report.diagnosis.findings.length) add("Evidências das recomendações",
    ...report.diagnosis.findings.flatMap(f => [
      paragraphs([storeName(f.storeId) + ": " + f.observation, "Como conferir o resultado: " + f.successCriterion]),
      table([["Fonte", 1.3], ["Indicador", 1.65], ["Valor", .5], ["Período", 1.35]],
        f.evidence.map(e => [executiveEvidenceSource(e.source), executiveEvidenceMetric(e.metric), number(e.value), evidenceDate(e.window)]), false),
    ]));
  legacy.sections.slice(8).forEach(s => add(s.heading.replace(/^\d+\. /, ""), paragraphs(s.lines.map(evidenceDate))));
  add("Como interpretar os dados", paragraphs([...new Set(oldLines(7))], true));
  return {
    version: 1, period: "Semana de " + weekLabel(current), comparison: "Comparação com " + weekLabel(previous),
    generatedAt: readTime(report.generatedAt),
    summary: report.sections.map(s => ({ label: titleForSection[s.pillar] || "Área", status: health[s.health] || "Não confirmado",
      detail: s.missingIndicators + (s.missingIndicators === 1 ? " indicador sem dados" : " indicadores sem dados") }))
      .concat([{ label: "Ações sugeridas", status: String(report.diagnosis.findings.length), detail: "Para revisão da gestão" }]),
    sections,
  };
}

export class ExecutiveOwnerPdfService {
  static renderLayout(orgId: string, layout: ExecutivePdfLayout, historical = false): Promise<Buffer> {
    return renderExecutiveLayout({ businessName: ReportPdfService.businessName(orgId), title: "Relatório de Inteligência Executiva", layout, historical });
  }
  /** Caller authorizes owner and derives orgId from authenticated session.
   * No disk persistence, public URL, S3 mirror or client-supplied report. */
  static render(orgId:string):Promise<Buffer> {
    const report = ExecutiveOwnerReportService.read(orgId);
    return this.renderLayout(orgId, composeOwnerPdfLayout(report));
  }
}
