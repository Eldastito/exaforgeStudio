import db from "./db.js";
import { RetailStockModeService } from "./RetailStockModeService.js";
import { RetailReplenishmentStrategyService } from "./RetailReplenishmentStrategyService.js";
import { completedWeeks } from "./ExecutiveRetailWeeklyService.js";

type StockRow = { product_service_id:string; variant_id:string|null; quantity_available:number|null; updated_at:string|null };
type Strategy = "continuous_replenishment" | "collection_sellout";

/** Counts inventory records, not distinct products or units. No absent row is
 * treated as zero. Shadow balances are observations, not physical counts. */
export function summarizeStockRows(rows: StockRow[], strategy: Strategy) {
  let positive = 0, zero = 0, negative = 0, unknown = 0;
  const timestamps: string[] = [];
  for (const row of rows) {
    const q = row.quantity_available;
    if (typeof q !== "number" || !Number.isFinite(q)) unknown++;
    else if (q > 0) positive++;
    else if (q === 0) zero++;
    else negative++;
    if (row.updated_at && typeof row.updated_at === "string") timestamps.push(row.updated_at);
  }
  timestamps.sort();
  return {
    recordedRows: rows.length, positiveRows: positive, negativeRows: negative, zeroRows: zero, unknownRows: unknown,
    zeroInterpretation: strategy === "collection_sellout" ? "cycle_end_or_policy_exception" : "possible_stockout",
    availability: rows.length ? "recorded_only" : "unavailable",
    oldestRecordedUpdate: timestamps[0] ?? null, latestRecordedUpdate: timestamps[timestamps.length-1] ?? null,
  };
}

export class ExecutiveStockEvidenceService {
  static read(orgId: string, now = new Date()) {
    const periods = completedWeeks(now);
    const strategy = RetailReplenishmentStrategyService.strategy(orgId);
    const stores = db.prepare("SELECT id,name FROM retail_stores WHERE organization_id = ? AND active = 1 ORDER BY name").all(orgId) as {id:string;name:string}[];
    // Use UTC database timestamps translated into Sao Paulo civil dates (UTC-03
    // for the contemporary pilot). Never mix current balances and weekly events.
    const demand = (storeId:string,p:{start:string;end:string}) => {
      const rows = db.prepare(`SELECT reason, COUNT(*) AS n FROM retail_floor_unmet_demand
        WHERE organization_id = ? AND store_id = ? AND date(created_at,'-3 hours') BETWEEN ? AND ?
        GROUP BY reason ORDER BY n DESC, reason`).all(orgId,storeId,p.start,p.end) as {reason:string;n:number}[];
      return {period:p, registeredEvents:rows.reduce((a,r)=>a+r.n,0), byReason:rows, coverage:"unverified"};
    };
    return {strategy, generatedAt:now.toISOString(), stores:stores.map(s=>{
      const ledger = RetailStockModeService.authoritativeLedger(orgId,s.id);
      // Native core needs its own verified store-level adapter; never substitute shadow.
      const stock = ledger === "shadow" ? summarizeStockRows(db.prepare(
        "SELECT product_service_id,variant_id,quantity_available,updated_at FROM retail_store_inventory WHERE organization_id = ? AND store_id = ?"
      ).all(orgId,s.id) as StockRow[],strategy) : null;
      return {storeId:s.id,storeName:s.name,ledger,stock,
        stockStatus:ledger==="core"?"native_store_adapter_pending":stock?.availability,
        currentDemand:demand(s.id,periods.current),previousDemand:demand(s.id,periods.previous)};
    }), limitations:[
      "Saldo registrado é fotografia atual; não comprova inventário físico nem cobertura do catálogo.",
      "Zero em coleção pode ser fim de ciclo; verificar política específica antes de sugerir recompra.",
      "Saldo negativo exige conferência; não comprova perda ou fraude.",
      "Demanda registrada não equivale a venda perdida; zero eventos não comprova ausência de demanda.",
      "Giro, custo imobilizado, grade completa e transferências dependem de fontes conciliadas; ainda não calculados.",
      "Datas dos eventos usam UTC-03 (piloto São Paulo); revisar se houver mudança de fuso."
    ]};
  }
}
