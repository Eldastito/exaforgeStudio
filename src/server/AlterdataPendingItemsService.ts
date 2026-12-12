/**
 * Conector Alterdata — ESTOQUE/PREÇO PENDENTES (auditoria 12/2026).
 *
 * Por quê: Saldo e Preco chegam por delta de versão. Quando um item chega antes
 * do produto existir no catálogo (referência ainda não importada), o mapper o
 * pula — e o cursor de versão avança mesmo assim. Sem isto, aquele estoque/preço
 * só voltava quando o ERP mexesse de novo no item (ou numa ressincronização do
 * zero). Aqui o item cru fica guardado e é reaplicado nas rodadas seguintes,
 * ANTES do delta da rodada (assim um valor mais novo do delta sempre vence).
 *
 * Regras:
 *  - uma linha por (org, ambiente, tipo, chave); item mais novo substitui o antigo;
 *  - reaplicado com o MESMO mapper do delta (nenhuma regra nova de estoque/preço);
 *  - só "produto fora do catálogo" entra; filial sem loja não (é configuração,
 *    não atraso, e a ressincronização cobre);
 *  - preço só é reaplicado na MESMA tabela de preço em que chegou;
 *  - some ao ser aplicado ou após PENDING_MAX_DAYS (produto que nunca chegou);
 *  - nenhuma chamada à Alterdata: é só banco local.
 */
import db from "./db.js";
import { randomUUID } from "crypto";
import { AlterdataStockMapper } from "./AlterdataStockMapper.js";
import { AlterdataPriceMapper } from "./AlterdataPriceMapper.js";

export type PendingKind = "saldo" | "preco";

export const PENDING_MAX_DAYS = 30;
/** Teto de itens reaplicados por rodada (cada item custa algumas consultas locais). */
export const PENDING_RETRY_LIMIT = 5000;

function str(v: any): string { return v == null ? "" : String(v).trim(); }

function keyOf(kind: PendingKind, item: any, context: string): string {
  if (kind === "saldo") return `${str(item?.filial)}|${str(item?.produto)}`;
  const pr = item?.preco ?? item;
  return `${context}|${str(pr?.produto)}`;
}

export class AlterdataPendingItemsService {
  /** Guarda itens pulados (substitui o anterior da mesma chave). Best-effort: nunca derruba a rodada. */
  static remember(orgId: string, environment: string, kind: PendingKind, items: any[], context = ""): void {
    if (!items || !items.length) return;
    try {
      const stmt = db.prepare(
        `INSERT INTO alterdata_pending_items (id, organization_id, environment, kind, item_key, payload_json, context)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(organization_id, environment, kind, item_key)
         DO UPDATE SET payload_json = excluded.payload_json, context = excluded.context, updated_at = CURRENT_TIMESTAMP`
      );
      for (const it of items) {
        stmt.run(randomUUID(), orgId, environment, kind, keyOf(kind, it, context), JSON.stringify(it), context);
      }
    } catch (e) {
      console.error("[Alterdata] falha ao guardar itens pendentes", e);
    }
  }

  /** Quantos itens do tipo seguem pendentes (mostra na tela/resumo). */
  static count(orgId: string, environment: string, kind: PendingKind): number {
    try {
      return Number((db.prepare(
        `SELECT COUNT(*) AS n FROM alterdata_pending_items WHERE organization_id = ? AND environment = ? AND kind = ?`
      ).get(orgId, environment, kind) as any)?.n || 0);
    } catch { return 0; }
  }

  /**
   * Reaplica os pendentes do tipo. Devolve quantos foram aplicados agora e
   * quantos continuam pendentes. Best-effort: erro vira { applied: 0 }.
   */
  static retry(orgId: string, environment: string, kind: PendingKind, context?: string): { applied: number; stillPending: number; expired: number } {
    const out = { applied: 0, stillPending: 0, expired: 0 };
    try {
      out.expired = Number(db.prepare(
        `DELETE FROM alterdata_pending_items
          WHERE organization_id = ? AND environment = ? AND kind = ? AND first_seen_at < datetime('now', ?)`
      ).run(orgId, environment, kind, `-${PENDING_MAX_DAYS} days`).changes || 0);

      const rows = db.prepare(
        `SELECT id, payload_json, context FROM alterdata_pending_items
          WHERE organization_id = ? AND environment = ? AND kind = ?
            AND (? IS NULL OR context = ?)
          ORDER BY updated_at ASC LIMIT ?`
      ).all(orgId, environment, kind, context ?? null, context ?? null, PENDING_RETRY_LIMIT) as any[];
      const del = db.prepare(`DELETE FROM alterdata_pending_items WHERE organization_id = ? AND id = ?`);
      for (const row of rows) {
        let item: any;
        try { item = JSON.parse(row.payload_json); } catch { del.run(orgId, row.id); continue; }
        const r = kind === "saldo"
          ? AlterdataStockMapper.upsertSaldos(orgId, [item])
          : AlterdataPriceMapper.upsertPrecos(orgId, [item], str(row.context) || undefined);
        if (r.applied > 0) { out.applied++; del.run(orgId, row.id); }
        else if (r.skippedNoProduct === 0) { del.run(orgId, row.id); } // não é mais "sem produto" (ex.: loja removida): não insiste
      }
      out.stillPending = this.count(orgId, environment, kind);
    } catch (e) {
      console.error("[Alterdata] falha ao reaplicar itens pendentes", e);
    }
    return out;
  }
}
