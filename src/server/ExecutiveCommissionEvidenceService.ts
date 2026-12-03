import db from "./db.js";
import { RetailCommissionService } from "./RetailCommissionService.js";
import { RetailCommissionRaceService } from "./RetailCommissionRaceService.js";

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
export function previousClosedMonth(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).formatToParts(now);
  const year = Number(parts.find(p => p.type === "year")?.value);
  const month = Number(parts.find(p => p.type === "month")?.value);
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
}
type Run = {id:string;period_start:string;period_end:string;status:string;total_commission:number|null};
export function summarizeCommissionRuns(rows: Run[], period: {start:string;end:string}) {
  const exact = rows.filter(r => r.period_start === period.start && r.period_end === period.end);
  const approved = exact.filter(r => r.status === "approved");
  return {
    approvedAmount: approved.length === 1 && finite(approved[0].total_commission) ? approved[0].total_commission : null,
    approvedRunId: approved.length === 1 ? approved[0].id : null,
    requiresReview: approved.length > 1 || approved.some(r => !finite(r.total_commission)),
    runs: exact.map(r => ({id:r.id,status:r.status,amount:finite(r.total_commission)?r.total_commission:null})),
    overlappingRunCount: rows.length - exact.length,
    paymentStatus: "unverified" as const,
  };
}
/** Quotas and P.A. from the existing race engine, not an alternate calculation.
 * No personal performance verdict or prize amount: upstream identity and source
 * coverage still require reconciliation. Never interpret a missing denominator as 0.
 */
export function projectRaceStore(store: any) {
  const policyConfirmed = store.policy?.source !== "default" && ["active","confirmed"].includes(store.policy?.status) && !store.policy?.preview;
  const project = (rows: any[]) => ({
    quotaRecords: rows.filter(r => r.quotaSource !== "none" && finite(r.quota) && r.quota > 0).length,
    withoutUsableQuota: rows.filter(r => r.quotaSource === "none" || !finite(r.quota) || r.quota <= 0).length,
    recordsWithAttendance: rows.filter(r => finite(r.at) && r.at > 0).length,
    rosterRecords: rows.length,
  });
  return {storeId:store.storeId, storeName:store.storeName, policyConfirmed,
    policySource:store.policy?.source ?? null, policyStatus:store.policy?.status ?? null,
    monthly:project(store.monthly || []),
    weeks:(store.weeks || []).map((w:any) => ({start:w.start,end:w.end,...project(w.sellers || [])})),
    estimatedPrize:null, reason:"coverage_and_identity_not_reconciled",
  };
}
export class ExecutiveCommissionEvidenceService {
  static read(orgId: string, now = new Date()) {
    const month = previousClosedMonth(now);
    const period = RetailCommissionRaceService.monthRange(month);
    const source = RetailCommissionService.reportSource(orgId);
    const rows = db.prepare("SELECT id, period_start, period_end, status, total_commission FROM retail_commission_runs WHERE organization_id = ? AND period_start <= ? AND period_end >= ? ORDER BY period_start, id").all(orgId,period.end,period.start) as Run[];
    const runs = summarizeCommissionRuns(rows,period);
    const race = source === "race" ? RetailCommissionRaceService.raceMonth(orgId,month) : null;
    return {month,period,source,runs,
      raceStores:race ? race.stores.map(projectRaceStore) : null,
      limitations:["Mês civil encerrado não significa apuração homologada.", "Aprovação registrada não comprova pagamento.", "Apurações sobrepostas não são somadas; múltiplas aprovadas exigem conferência.", "Corridas respeitam períodos e políticas existentes; valores previstos e P.A. individual ficam retidos até conciliação de identidade, fontes e denominadores.", "Modo regras não usa as cotas da corrida como se fossem oficiais."]};
  }
}
