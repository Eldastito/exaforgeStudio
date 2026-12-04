import db from "./db.js";
import { SalesStalledDealDetectorService } from "./SalesStalledDealDetectorService.js";
import { RetailFloorAnalyticsService } from "./RetailFloorAnalyticsService.js";
import { completedWeeks } from "./ExecutiveRetailWeeklyService.js";

type Attribution = {ticket_id:string;source:string;basis:string;revenue_recovered:number|null};
export function summarizeRecoveryEvidence(rows: Attribution[]) {
  const groups = new Map<string, Attribution[]>();
  for (const r of rows) groups.set(r.ticket_id,[...(groups.get(r.ticket_id)||[]),r]);
  let orderBackedCents=0, estimatedCents=0, orderBackedTickets=0, estimatedTickets=0, reviewTickets=0;
  for (const [id, group] of groups) {
    const r=group[0], n=r.revenue_recovered;
    if (!id || group.length!==1 || typeof n!=="number" || !Number.isFinite(n) || n<=0) {reviewTickets++;continue;}
    if (r.basis==="fact" && r.source==="orders") {orderBackedTickets++;orderBackedCents+=Math.round(n*100);}
    else if (r.basis==="estimate" && ["quotes","contacts_avg_ticket"].includes(r.source)) {estimatedTickets++;estimatedCents+=Math.round(n*100);}
    else reviewTickets++;
  }
  return {recordedTickets:groups.size,orderBackedTickets,estimatedTickets,reviewTickets,
    orderBackedAmount:orderBackedTickets?orderBackedCents/100:null,
    estimatedAmount:estimatedTickets?estimatedCents/100:null,
    coverage:"unverified", causalImpact:"not_proven"};
}
export function projectFloorEvidence(r:any) {
  const t=r.totals;
  return {inCalibration:!!r.inCalibration, recordedAttendances:t.attendances,
    decided:t.decided,declared:t.declaredCount,confirmed:t.confirmedCount,
    pending:t.pendingCount,unmatched:t.unmatchedCount,unknown:t.unknownCount,
    walkouts:t.byOutcome?.walkout??0,
    conversionDeclaredPct:t.decided>0?t.conversionDeclaredPct:null,
    conversionConfirmedPct:t.decided>0?t.conversionConfirmedPct:null,
    avgServiceMinutes:t.avgServiceMinutes??null,
    coverage:"recorded_only", performanceUse:"not_authorized_by_report"};
}
export class ExecutiveCustomerEvidenceService {
  static read(orgId:string,now=new Date()) {
    const periods=completedWeeks(now);
    const config=db.prepare("SELECT sales_recovery_stalled_days AS days, sales_recovery_attribution_enabled AS enabled FROM organization_settings WHERE organization_id = ?").get(orgId) as {days:number|null;enabled:number|null}|undefined;
    const days=Number.isFinite(config?.days)&&Number(config?.days)>0?Math.floor(Number(config?.days)):10;
    const deals=SalesStalledDealDetectorService.detect(orgId,{stalledDays:days,limit:500});
    const stages:Record<string,number>=Object.create(null);
    for(const d of deals) stages[d.stage]=(stages[d.stage]||0)+1;
    const recovery=(p:{start:string;end:string})=>{
      // Exclude repeated attribution of a ticket even across week boundaries.
      const rows=db.prepare(`SELECT a.ticket_id,a.source,a.basis,a.revenue_recovered
        FROM sales_recovery_attributions a WHERE a.organization_id=? AND date(a.stage_change_at,'-3 hours') BETWEEN ? AND ?
        AND NOT EXISTS (SELECT 1 FROM sales_recovery_attributions b WHERE b.organization_id=a.organization_id AND b.ticket_id=a.ticket_id AND b.id<>a.id)`).all(orgId,p.start,p.end) as Attribution[];
      const repeated=db.prepare(`SELECT COUNT(DISTINCT a.ticket_id) AS n FROM sales_recovery_attributions a
        WHERE a.organization_id=? AND date(a.stage_change_at,'-3 hours') BETWEEN ? AND ?
        AND EXISTS (SELECT 1 FROM sales_recovery_attributions b WHERE b.organization_id=a.organization_id AND b.ticket_id=a.ticket_id AND b.id<>a.id)`).get(orgId,p.start,p.end) as {n:number};
      return {period:p,...summarizeRecoveryEvidence(rows),repeatedTicketsExcluded:repeated.n};
    };
    const stores=db.prepare("SELECT id,name FROM retail_stores WHERE organization_id=? AND active=1 ORDER BY name").all(orgId) as {id:string;name:string}[];
    return {generatedAt:now.toISOString(), opportunities:{thresholdDays:days,observedCount:deals.length,byStage:stages,coverage:"bounded_sample",queryLimit:500},
      recovery:{currentlyEnabled:config?.enabled===1,current:recovery(periods.current),previous:recovery(periods.previous)},
      floor:{dateBasis:"UTC_existing_analytics",stores:stores.map(s=>({storeId:s.id,storeName:s.name,current:projectFloorEvidence(RetailFloorAnalyticsService.store(orgId,s.id,periods.current.start,periods.current.end)),previous:projectFloorEvidence(RetailFloorAnalyticsService.store(orgId,s.id,periods.previous.start,periods.previous.end))}))},
      limitations:["Oportunidades são uma amostra limitada do detector, não total do funil nem clientes únicos.","Recuperação atribuída com pedido não comprova causalidade ou receita incremental; estimativas não são somadas a valores respaldados por pedidos.","Tickets com múltiplas atribuições são excluídos até conferência.","Atendimento usa as datas UTC do motor existente; recuperação usa UTC-03. Não cruzar janelas como se fossem idênticas.","Recorrência, inatividade, tempo de resposta WhatsApp e ROI de campanhas ainda precisam de fontes homologadas.","Somente agregados: nenhum nome, telefone ou conteúdo de conversa de cliente é retornado."]};
  }
}
