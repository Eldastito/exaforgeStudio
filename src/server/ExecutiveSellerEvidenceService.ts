import db from "./db.js";
import { RetailCommissionService } from "./RetailCommissionService.js";
import { SellerIdentityContext } from "./RetailSellerIdentityService.js";
import { completedWeeks } from "./ExecutiveRetailWeeklyService.js";

type Row = ReturnType<typeof RetailCommissionService.salesBySellerStore>[number];
type Identity = {status:string; seller:{id:string;name:string|null}|null};

/** Preserve source evidence, but withhold individual results when attribution is uncertain. */
export function projectSellerEvidence(row: Row, identity: Identity, knownStore: boolean) {
  const physical = ["manual", "erp", "pdv"].filter(k => Number(row.salesBySource[k] || 0) !== 0);
  const reasons: string[] = [];
  if (!knownStore) reasons.push("store_unconfirmed");
  if (identity.status !== "identified" || !identity.seller?.name?.trim()) reasons.push("identity_unconfirmed");
  if (row.doubleSourced || physical.length > 1) reasons.push("possible_duplicate_physical_sales");
  if (!Number.isFinite(row.sales)) reasons.push("invalid_sales");
  return {
    storeId: knownStore ? row.storeId : null,
    sellerId: reasons.includes("identity_unconfirmed") ? null : identity.seller?.id ?? null,
    sellerName: reasons.includes("identity_unconfirmed") ? null : identity.seller?.name ?? null,
    observedSales: reasons.length ? null : row.sales,
    sources: Object.keys(row.salesBySource),
    status: reasons.length ? "review_required" : "recorded_only",
    reasons,
  };
}

export class ExecutiveSellerEvidenceService {
  static read(orgId: string, now = new Date()) {
    const periods = completedWeeks(now);
    const stores = new Set((db.prepare("SELECT id FROM retail_stores WHERE organization_id = ? AND active = 1").all(orgId) as {id:string}[]).map(s => s.id));
    const identity = SellerIdentityContext.load(orgId);
    const read = (p: {start:string;end:string}) => {
      const rows = RetailCommissionService.salesBySellerStore(orgId, p.start, p.end);
      const projected = rows.map(r => projectSellerEvidence(r, identity.resolve({matricula:r.matricula,name:r.sellerName}), !!r.storeId && stores.has(r.storeId)));
      // Two aggregate rows resolving to the same person/store are not silently summed.
      const counts = new Map<string,number>();
      for (const r of projected) if (r.sellerId && r.storeId) {
        const key = JSON.stringify([r.storeId,r.sellerId]); counts.set(key,(counts.get(key)||0)+1);
      }
      for (const r of projected) if (r.sellerId && r.storeId && (counts.get(JSON.stringify([r.storeId,r.sellerId]))||0)>1) {
        r.observedSales = null; r.status = "review_required"; r.reasons.push("multiple_identity_rows");
      }
      const missing = db.prepare(`SELECT COUNT(*) AS n FROM retail_pdv_sales WHERE organization_id = ? AND sale_date BETWEEN ? AND ? AND COALESCE(status,'N') <> 'C' AND TRIM(COALESCE(NULLIF(vendedor_codigo,''),vendedor,'')) = ''`).get(orgId,p.start,p.end) as {n:number};
      return {period:p, rows:projected, reviewRows:projected.filter(r=>r.status==="review_required").length, pdvRowsWithoutSellerCode:missing.n};
    };
    return {current:read(periods.current),previous:read(periods.previous),
      limitations:["Vendas observadas não comprovam cobertura integral nem produtividade individual.", "Não há ranking ou comparação percentual sem conciliação e cobertura confirmadas.", "Contagem de PDV sem código é diagnóstico de origem, inclusive lojas com fonte manual.", "Ticket médio, P.A., metas individuais e comissão exigem denominadores e períodos próprios; não calculados nesta etapa."]};
  }
}
