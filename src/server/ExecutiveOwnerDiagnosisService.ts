import type { ExecutiveRetailWeeklyService } from "./ExecutiveRetailWeeklyService.js";
import type { ExecutiveStockEvidenceService } from "./ExecutiveStockEvidenceService.js";
import type { ExecutiveCustomerEvidenceService } from "./ExecutiveCustomerEvidenceService.js";
import type { ExecutiveSellerEvidenceService } from "./ExecutiveSellerEvidenceService.js";
import type { ExecutiveCommissionEvidenceService } from "./ExecutiveCommissionEvidenceService.js";

type Inputs = {
  retailWeekly: ReturnType<typeof ExecutiveRetailWeeklyService.read>;
  stockEvidence: ReturnType<typeof ExecutiveStockEvidenceService.read>;
  customerEvidence: ReturnType<typeof ExecutiveCustomerEvidenceService.read>;
  sellerEvidence: ReturnType<typeof ExecutiveSellerEvidenceService.read>;
  commissionEvidence: ReturnType<typeof ExecutiveCommissionEvidenceService.read>;
};
type Finding = {code:string;storeId:string|null;priority:"P1"|"P2";observation:string;hypothesis:string|null;
  evidence:{source:string;metric:string;value:number;window:string}[];action:string;responsibleRole:string;
  suggestedDays:number;successCriterion:string;status:"proposed"};
const windowOf=(p:{start:string;end:string})=>p.start+" a "+p.end;

/** Pure, read-only recommendations. Observations describe records, not causal
 * explanations. Do not compare partial sales totals or rank employees. */
export function diagnoseOwnerReport(input:Inputs) {
  const findings:Finding[]=[];
  const add=(f:Omit<Finding,"status">)=>findings.push({...f,status:"proposed"});
  const week=windowOf(input.retailWeekly.periods.current);
  for(const store of input.retailWeekly.stores){
    const c=store.current;
    const quality=c.missingOfficial+c.ambiguousDays+c.divergenceDays+c.fallbackDays;
    if(quality>0 || c.observedDays===0){
      add({code:"sales_data_review",storeId:store.storeId,priority:"P1",observation:"Fechamentos registrados exigem conferência.",hypothesis:null,
        evidence:["missingOfficial","ambiguousDays","divergenceDays","fallbackDays","observedDays"].map(metric=>({source:"retailWeekly",metric,value:c[metric as "missingOfficial"],window:week})),
        action:"Conferir folha, caixa, cotas e dias efetivamente trabalhados.",responsibleRole:"Gerência da loja",suggestedDays:2,successCriterion:"Conciliação documentada dos dias de operação e resolução das divergências identificadas."});
    }
    const stock=input.stockEvidence.stores.find(s=>s.storeId===store.storeId);
    const demand=stock?.currentDemand;
    if(c.pairedAttainmentPercent!==null && c.pairedAttainmentPercent<100 && c.pairedDays>0 && demand && windowOf(demand.period)===week && demand.registeredEvents>0){
      add({code:"quota_demand_investigation",storeId:store.storeId,priority:"P2",
        observation:"Nos dias com venda e cota observadas, o atingimento ficou abaixo de 100%; há também demandas não atendidas registradas.",
        hypothesis:"Indisponibilidade de produtos pode contribuir para o desvio observado; a relação causal e a cobertura ainda não foram confirmadas.",
        evidence:[{source:"retailWeekly",metric:"pairedAttainmentPercent",value:c.pairedAttainmentPercent,window:week},{source:"retailWeekly",metric:"pairedDays",value:c.pairedDays,window:week},{source:"stockEvidence",metric:"registeredEvents",value:demand.registeredEvents,window:week}],
        action:"Conferir cobertura dos fechamentos e analisar motivos das demandas; avaliar grade e transferências somente após verificar saldo atual.",
        responsibleRole:"Gerência comercial e estoque",suggestedDays:3,successCriterion:"Motivos das demandas e cobertura de vendas documentados; intervenções avaliadas em período comparável."});
    }
  }
  for(const s of input.stockEvidence.stores){
    if((s.stock?.negativeRows??0)>0) add({code:"negative_stock_review",storeId:s.storeId,priority:"P1",observation:"Há registros com saldo negativo.",hypothesis:null,
      evidence:[{source:"stockEvidence",metric:"negativeRows",value:s.stock!.negativeRows,window:"fotografia atual: "+input.stockEvidence.generatedAt}],
      action:"Conferir saldo, entradas, baixas e transferências antes de ajustar estoque.",responsibleRole:"Responsável pelo estoque",suggestedDays:2,successCriterion:"Registros negativos conciliados ou justificativa documentada."});
  }
  const sellers=input.sellerEvidence.current;
  if(sellers.reviewRows>0 || sellers.pdvRowsWithoutSellerCode>0) add({code:"seller_identity_review",storeId:null,priority:"P1",observation:"Há pendências de identidade, origem ou atribuição de vendas.",hypothesis:null,
    evidence:[{source:"sellerEvidence",metric:"reviewRows",value:sellers.reviewRows,window:windowOf(sellers.period)},{source:"sellerEvidence",metric:"pdvRowsWithoutSellerCode",value:sellers.pdvRowsWithoutSellerCode,window:windowOf(sellers.period)}],
    action:"Conferir identidades, códigos compartilhados e possíveis duplicidades; não usar registros inconclusivos para avaliação individual.",responsibleRole:"Gestão comercial",suggestedDays:2,successCriterion:"Pendências revisadas com evidência de identidade e origem."});
  const crm=input.customerEvidence.opportunities;
  if(crm.observedCount>0) add({code:"stalled_opportunity_review",storeId:null,priority:"P2",observation:"O detector encontrou oportunidades paradas na amostra disponível.",hypothesis:"Parte das negociações pode ser recuperável, sem garantia de venda.",
    evidence:[{source:"customerEvidence",metric:"observedCount",value:crm.observedCount,window:"fotografia atual (amostra limitada)"}],
    action:"Revisar oportunidades elegíveis e aprovar contatos respeitando consentimento e opt-out.",responsibleRole:"Gestão de CRM",suggestedDays:3,successCriterion:"Oportunidades revisadas e resultados registrados sem confundir estimativa com pedido."});
  if(input.commissionEvidence.runs.requiresReview) add({code:"commission_run_review",storeId:null,priority:"P1",observation:"Apuração aprovada exige conferência.",hypothesis:null,
    evidence:[{source:"commissionEvidence",metric:"approvedRuns",value:input.commissionEvidence.runs.runs.filter(r=>r.status==="approved").length,window:windowOf(input.commissionEvidence.period)}],
    action:"Conferir apurações aprovadas sem somar registros sobrepostos nem presumir pagamento.",responsibleRole:"Financeiro",suggestedDays:2,successCriterion:"Apuração válida identificada e decisão registrada pelo responsável."});
  findings.sort((a,b)=>a.priority.localeCompare(b.priority)||a.code.localeCompare(b.code)||(a.storeId??"").localeCompare(b.storeId??""));
  return {findings,priorityPolicy:"P1: integridade de registros; P2: investigação de oportunidades. Prazos são sugestões, não SLA.",limitations:["Ausência de achados não significa ausência de problemas.","Não há prova causal, ranking individual, execução automática ou atribuição de responsáveis reais.","Atendimento UTC não é cruzado com vendas em calendário local nesta versão."]};
}
