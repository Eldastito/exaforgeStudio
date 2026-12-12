/**
 * Conector Alterdata/ModaUp — MAPPER DE PREÇO (ADR-105, Fase 1d).
 *
 * Traduz `TabelaPreco` (módulo Price) no preço de venda do ZappFlow. Cada item
 * é uma linha de tabela com o preço ANINHADO em `preco` (produto, tabela,
 * preco1); o `codigo` do item é o código da tabela. Resolve `produto` → variante
 * (external_ref/sku) ou produto (external_ref) — mesma regra do estoque. Grava
 * `preco1` (fallback `precoVigente`/`valor`) como preço de venda: na variante
 * quando resolve variante, senão no produto. Mapper PURO (sem HTTP).
 *
 * A tabela de preço da rede (`price_table`) é escolhida na config; o Runner só
 * puxa TabelaPreco quando ela está definida e passa `table` para FILTRAR (o
 * delta `/versao` devolve todas as tabelas). Aceita também a forma antiga com o
 * preço na raiz do item (compatibilidade).
 */
import db from "./db.js";
import { AlterdataSupplyMapper } from "./AlterdataSupplyMapper.js";

export interface PriceMapResult {
  applied: number; skippedNoProduct: number; sampleNoProduct: string[];
  /** Itens crus pulados por produto fora do catálogo — o Runner guarda para reaplicar (AlterdataPendingItemsService). */
  skippedNoProductItems: any[];
}

export class AlterdataPriceMapper {
  static upsertPrecos(orgId: string, items: any[], table?: string): PriceMapResult {
    const res: PriceMapResult = { applied: 0, skippedNoProduct: 0, sampleNoProduct: [], skippedNoProductItems: [] };
    const wantTable = str(table) || null;
    for (const item of Array.isArray(items) ? items : []) {
      // TabelaPreco traz o preço aninhado em `preco`; formas antigas traziam na
      // raiz — aceita as duas (`pr` é a fonte dos campos de preço).
      const pr = item?.preco ?? item;
      const produto = str(pr?.produto);
      if (!produto) continue;
      // Filtra pela tabela de preço da rede quando informada (o delta traz todas).
      if (wantTable) {
        const t = str(item?.codigo) || str(pr?.tabela);
        if (t && t !== wantTable) continue;
      }
      const price = numOrNull(pr?.preco1 ?? item?.precoVigente ?? item?.valor ?? pr?.preco);
      if (price == null) continue; // sem preço válido, ignora

      const target = this.resolveProduct(orgId, produto);
      if (!target) {
        res.skippedNoProduct++;
        res.skippedNoProductItems.push(item);
        if (res.sampleNoProduct.length < 5 && !res.sampleNoProduct.includes(produto)) res.sampleNoProduct.push(produto);
        continue;
      }

      if (target.variantId) {
        db.prepare(`UPDATE product_variants SET price = ? WHERE organization_id = ? AND id = ?`).run(price, orgId, target.variantId);
      } else {
        db.prepare(`UPDATE products_services SET price = ? WHERE organization_id = ? AND id = ?`).run(price, orgId, target.productId);
      }
      res.applied++;
    }
    return res;
  }

  /**
   * produto (ERP) → { productId, variantId } via variante (external_ref/sku) ou
   * produto (external_ref). Tolera o dígito extra que alguns módulos anexam ao
   * código (o Saldo usa 13 dígitos vs 12 das barras/preço — homologação Toulon):
   * tenta como veio e sem o último dígito.
   */
  private static resolveProduct(orgId: string, produtoRaw: string): { productId: string; variantId: string | null } | null {
    const candidates = [produtoRaw];
    if (produtoRaw.length === 13) candidates.push(produtoRaw.slice(0, 12));
    for (const produto of candidates) {
      const v = db.prepare(`SELECT id, product_service_id FROM product_variants WHERE organization_id = ? AND (external_ref = ? OR sku = ?) LIMIT 1`).get(orgId, produto, produto) as any;
      if (v?.product_service_id) return { productId: v.product_service_id, variantId: v.id };
      const p = db.prepare(`SELECT id FROM products_services WHERE organization_id = ? AND external_ref = ? LIMIT 1`).get(orgId, produto) as any;
      if (p?.id) return { productId: p.id, variantId: null };
    }
    // A ModaUp não expõe barras para todas as referências — quando a referência
    // (prefixo do código) está no catálogo, cria a variante do próprio código
    // (as barras enriquecem depois pela mesma chave).
    return AlterdataSupplyMapper.ensureVariantForErpCode(orgId, produtoRaw);
  }
}

function str(v: any): string { return v == null ? "" : String(v).trim(); }
function numOrNull(v: any): number | null { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; }
