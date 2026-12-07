import db from "./db.js";
import { officialSaleSourceOf, officialSaleSql } from "./RetailSalesPolicy.js";

const DAY = 86400000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export function completedWeeks(now = new Date()) {
  const local = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (type: string) => Number(local.find(p => p.type === type)?.value);
  const today = Date.UTC(part("year"), part("month") - 1, part("day"));
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;
  return { current: { start: iso(monday - 7 * DAY), end: iso(monday - DAY) }, previous: { start: iso(monday - 14 * DAY), end: iso(monday - 8 * DAY) } };
}
type Closing = { date: string; counted: number | null; folha: number | null; caixa: number | null; status: string };
type Quota = { date: string; amount: number | null };
const cents = (v: number) => Math.round(v * 100);
const valid = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
export function summarizeStoreWeek(closings: Closing[], quotas: Quota[], source: "folha" | "system") {
  const dates = new Map<string, Closing[]>();
  for (const c of closings) dates.set(c.date, [...(dates.get(c.date) || []), c]);
  const qdates = new Map<string, Quota[]>();
  for (const q of quotas) qdates.set(q.date, [...(qdates.get(q.date) || []), q]);
  let salesCents = 0, quotaCents = 0, observedDays = 0, pairedDays = 0, pairedSales = 0, pairedQuota = 0;
  let missingOfficial = 0, divergenceDays = 0, ambiguousDays = 0, fallbackDays = 0;
  const allDates = new Set([...dates.keys(), ...qdates.keys()]);
  for (const date of allDates) {
    const cs = dates.get(date) || [], qs = qdates.get(date) || [];
    if (cs.length > 1 || qs.length > 1) { ambiguousDays++; continue; }
    const c = cs[0], q = qs[0];
    const hasQuota = !!q && valid(q.amount) && q.amount > 0;
    if (hasQuota) quotaCents += cents(q.amount!);
    // Zero without explicit confirmation is ambiguous in existing closing workflow.
    const hasSale = !!c && c.status !== "rejected" && valid(c.counted) &&
      (source === "folha" ? valid(c.folha) && c.folha > 0 : (valid(c.caixa) && c.caixa !== 0) || (valid(c.folha) && c.folha > 0));
    if (!hasSale) { if (hasQuota || c) missingOfficial++; continue; }
    observedDays++; salesCents += cents(c.counted!);
    if (source === "system" && (!valid(c.caixa) || c.caixa === 0)) fallbackDays++;
    if (valid(c.folha) && valid(c.caixa) && c.folha > 0 && c.caixa > 0 && cents(c.folha) !== cents(c.caixa)) divergenceDays++;
    if (hasQuota) { pairedDays++; pairedSales += cents(c.counted!); pairedQuota += cents(q.amount!); }
  }
  return { recordedSales: observedDays ? salesCents / 100 : null, recordedQuota: quotaCents ? quotaCents / 100 : null,
    observedDays, pairedDays, missingOfficial, divergenceDays, ambiguousDays, fallbackDays,
    pairedAttainmentPercent: pairedQuota > 0 ? Math.round(pairedSales / pairedQuota * 10000) / 100 : null,
    coverage: "recorded_days_only" as const };
}
export function readRetailWeekForStore(orgId:string,storeId:string,p:{start:string;end:string},source:"folha"|"system",requireFinal=false){
      const rows = db.prepare(`SELECT closing_date AS date, informed_total AS folha, system_total AS caixa, status, ${officialSaleSql(source)} AS counted FROM retail_daily_closings WHERE organization_id = ? AND store_id = ? AND closing_date BETWEEN ? AND ? ${requireFinal?"AND status IN ('approved','reconciled')":""}`).all(orgId, storeId, p.start, p.end) as Closing[];
      const quotas = db.prepare("SELECT quota_date AS date, quota_amount AS amount FROM retail_store_quotas WHERE organization_id = ? AND store_id = ? AND quota_date BETWEEN ? AND ?").all(orgId, storeId, p.start, p.end) as Quota[];
      return summarizeStoreWeek(rows, quotas, source);
}

export class ExecutiveRetailWeeklyService {
  static read(orgId: string, now = new Date()) {
    const periods = completedWeeks(now);
    const source = officialSaleSourceOf(orgId);
    const stores = db.prepare("SELECT id, name FROM retail_stores WHERE organization_id = ? AND active = 1 ORDER BY name").all(orgId) as {id:string;name:string}[];
    return { periods, timezone: "America/Sao_Paulo", source, purpose: "meta_e_comissao", stores: stores.map(s => ({
      storeId: s.id, storeName: s.name, current: readRetailWeekForStore(orgId,s.id,periods.current,source), previous: readRetailWeekForStore(orgId,s.id,periods.previous,source),
    })), limitations: ["Sem confirmação de cobertura dos dias de operação, totais são parciais e não geram percentual de crescimento.", "Cota atingida considera exclusivamente dias com venda e cota observadas.", "Venda para meta/comissão não equivale a faturamento contábil.", "Semanas civis não substituem os períodos configuráveis das corridas."] };
  }
}
