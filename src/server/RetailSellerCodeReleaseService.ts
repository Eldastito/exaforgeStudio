/**
 * Liberar matrícula de PALPITE (análise dos códigos sem nome, caso Nova Iguaçu 12/2026).
 *
 * Antes do P1 o ZapFlow sugeria a "próxima matrícula" (maior código da loja + 1) no cadastro. A Alterdata numera os
 * vendedores de cada loja em sequência, então o contratado novo recebe justamente o número que o ZapFlow já deu de
 * palpite a outra pessoa: Rodrigo 10650054 (com o Beto), Matheus 10650055 (com a kamilla)… O cadastro do novo era
 * recusado e, se o código vendesse, a venda cairia no nome errado.
 *
 * Regras:
 *  - "Palpite" = matrícula OFICIAL de uma pessoa ativa que NUNCA vendeu no caixa/ERP e não é placeholder `LV-`.
 *  - Liberar NÃO apaga ninguém: a pessoa continua ativa, com nome, login, lotação; escala/cota/folga e lançamento
 *    manual vão junto (reusa `RetailSellerIdentityService.changeMatricula`, atômico e auditado).
 *  - Para onde vai a pessoa: se ela tem UM código ligado (apelido) que vende, ele vira a oficial; senão fica
 *    "sem código do caixa" (`LV-xxxxxx`) — e a proposta do P3 sugere o código real quando ele vender.
 *  - Código que JÁ vendeu nunca é liberado (é da pessoa; o número informado para o novo vendedor é que está errado).
 *  - Cadastro recente (< RECENT_DAYS) aparece na lista, mas não vem marcado: pode ser código real que ainda não vendeu
 *    (ex.: contratado de fim de ano cadastrado antes da 1ª venda).
 *  - Tudo por organization_id; só dono/admin da rede (rota).
 */
import { randomUUID } from "node:crypto";
import db from "./db.js";
import { logAuthEvent } from "./auditLog.js";
import { RetailSellerIdentityService } from "./RetailSellerIdentityService.js";

export const RECENT_DAYS = 30;
const PLACEHOLDER = /^LV-/i;

export type CodeHolder = { id: string; name: string | null; matricula: string; active: boolean; sold: boolean; placeholder: boolean };
export type GuessedCode = { sellerId: string; name: string; matricula: string; stores: string[]; createdAt: string | null; ageDays: number | null; recent: boolean; sellingCodes: string[]; target: string | null };

const isoToday = () => new Date().toISOString().slice(0, 10);
const daysBetween = (fromIso: string, toIso: string) => Math.floor((Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`) - Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`)) / 86400000);

export class RetailSellerCodeReleaseService {
  /** Quem está com esta matrícula (oficial), ativo ou não, e se ela já vendeu no caixa/ERP. */
  static holderOf(orgId: string, matricula: string): CodeHolder | null {
    const m = String(matricula ?? "").trim();
    if (!m) return null;
    const r = db.prepare(`SELECT id, name, matricula, active FROM retail_sellers WHERE organization_id = ? AND matricula = ? AND merged_into_seller_id IS NULL`).get(orgId, m) as any;
    if (!r) return null;
    return { id: r.id, name: r.name || null, matricula: String(r.matricula), active: Number(r.active) === 1, sold: RetailSellerIdentityService.codeHasSales(orgId, m), placeholder: PLACEHOLDER.test(m) };
  }

  /** Códigos ligados (apelidos) da pessoa que já venderam — se houver UM, ele vira a oficial ao liberar. */
  private static sellingAliases(orgId: string, sellerId: string): string[] {
    const rows = db.prepare(`SELECT alias FROM retail_seller_aliases WHERE organization_id = ? AND seller_id = ? AND kind IN ('matricula','cai_usuario')`).all(orgId, sellerId) as any[];
    return [...new Set(rows.map((r) => String(r.alias).trim()).filter((a) => a && !PLACEHOLDER.test(a) && RetailSellerIdentityService.codeHasSales(orgId, a)))];
  }

  /** Faxina: pessoas ativas cuja matrícula OFICIAL nunca vendeu (palpite antigo). */
  static guessed(orgId: string, today: string = isoToday()): GuessedCode[] {
    const rows = db.prepare(
      `SELECT id, name, matricula, created_at FROM retail_sellers
        WHERE organization_id = ? AND active = 1 AND merged_into_seller_id IS NULL AND name IS NOT NULL AND TRIM(name) <> ''`
    ).all(orgId) as any[];
    const stores = db.prepare(
      `SELECT s.name FROM retail_seller_store_assignments a JOIN retail_stores s ON s.organization_id = a.organization_id AND s.id = a.store_id
        WHERE a.organization_id = ? AND a.seller_id = ? AND a.active = 1 ORDER BY s.name`
    );
    const out: GuessedCode[] = [];
    for (const r of rows) {
      const m = String(r.matricula || "").trim();
      if (!m || PLACEHOLDER.test(m) || RetailSellerIdentityService.codeHasSales(orgId, m)) continue;
      const createdAt = r.created_at ? String(r.created_at) : null;
      const ageDays = createdAt ? daysBetween(createdAt, today) : null;
      const sellingCodes = this.sellingAliases(orgId, r.id);
      out.push({
        sellerId: r.id, name: String(r.name), matricula: m, stores: (stores.all(orgId, r.id) as any[]).map((s) => s.name),
        createdAt, ageDays, recent: ageDays !== null && ageDays < RECENT_DAYS,
        sellingCodes, target: sellingCodes.length === 1 ? sellingCodes[0] : null,
      });
    }
    return out.sort((a, b) => (a.recent === b.recent ? a.name.localeCompare(b.name) : a.recent ? 1 : -1));
  }

  private static newPlaceholder(orgId: string): string {
    for (let i = 0; i < 20; i++) {
      const p = `LV-${randomUUID().slice(0, 6).toUpperCase()}`;
      if (!db.prepare(`SELECT 1 FROM retail_sellers WHERE organization_id = ? AND matricula = ?`).get(orgId, p)) return p;
    }
    throw new Error("Não foi possível gerar a marcação de 'sem código do caixa'.");
  }

  /** Tira a pessoa do código de palpite. Não apaga nada; recusa se o código já vendeu. */
  static release(orgId: string, sellerId: string, actorId?: string | null): { sellerId: string; name: string | null; from: string; to: string; mode: "real_code" | "no_code" } {
    const s = db.prepare(`SELECT id, name, matricula, merged_into_seller_id FROM retail_sellers WHERE organization_id = ? AND id = ?`).get(orgId, sellerId) as any;
    if (!s) throw new Error("Vendedor não encontrado.");
    if (s.merged_into_seller_id) throw new Error("Esse cadastro foi unificado em outro; use o cadastro principal.");
    const from = String(s.matricula || "").trim();
    if (PLACEHOLDER.test(from)) throw new Error(`${s.name || "Essa pessoa"} já está sem código do caixa.`);
    if (RetailSellerIdentityService.codeHasSales(orgId, from)) {
      throw new Error(`code_in_use: o código ${from} já vendeu no caixa como ${s.name || "essa pessoa"}. Ele é dela; confira o número do outro vendedor com a loja.`);
    }
    const selling = this.sellingAliases(orgId, sellerId);
    const to = selling.length === 1 ? selling[0] : this.newPlaceholder(orgId);
    RetailSellerIdentityService.changeMatricula(orgId, sellerId, to, actorId);
    const mode = selling.length === 1 ? "real_code" : "no_code";
    try { logAuthEvent(orgId, actorId || "system", sellerId, "RETAIL_SELLER_CODE_RELEASED", { from, to, mode }); } catch { /* noop */ }
    return { sellerId, name: s.name || null, from, to, mode };
  }

  /** Faxina em lote: cada pessoa é independente (uma recusa não desfaz as outras). */
  static releaseMany(orgId: string, sellerIds: string[], actorId?: string | null): Array<{ sellerId: string; ok: boolean; from?: string; to?: string; mode?: string; error?: string }> {
    const ids = [...new Set((sellerIds || []).map((x) => String(x || "").trim()).filter(Boolean))].slice(0, 200);
    return ids.map((id) => {
      try { const r = this.release(orgId, id, actorId); return { sellerId: id, ok: true, from: r.from, to: r.to, mode: r.mode }; }
      catch (e: any) { return { sellerId: id, ok: false, error: String(e?.message || e).replace(/^code_in_use: /, "") }; }
    });
  }
}

export default RetailSellerCodeReleaseService;
