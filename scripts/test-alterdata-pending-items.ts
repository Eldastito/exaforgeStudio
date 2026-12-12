/**
 * TEST — Estoque e preço que chegam antes do produto não se perdem (auditoria da integração Alterdata, 12/2026).
 *
 * Antes: Saldo/Preco de um produto que ainda não estava no catálogo eram pulados e o cursor de versão
 * avançava mesmo assim — aquele estoque/preço só voltava se o ERP mexesse de novo no item. Prova, offline:
 *   - rodada 1: produto fora do catálogo → saldo e preço ficam pendentes (nada gravado errado);
 *   - rodada 2: o produto chega no catálogo, o delta não traz nada → saldo e preço são aplicados;
 *   - valor mais novo do delta vence o pendente na mesma rodada;
 *   - preço pendente de outra tabela não é aplicado;
 *   - pendente de outro ambiente (prod x homolog) não é aplicado;
 *   - pendente vencido (> 30 dias) é descartado;
 *   - isolamento entre organizações.
 *
 * Uso: npm run test:alterdata-pending-items
 */
import os from "os";
import path from "path";
import fs from "fs";
import { randomUUID } from "crypto";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zf-alterdata-pending-"));
process.env.DATA_DIR = tmpDir;
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = "test-secret-alterdata-pending-items-1234567890";
process.env.ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef";

let failures = 0;
const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail = "") { results.push({ name, ok, detail }); if (!ok) failures++; }

function resp(status: number, body: any) {
  return { ok: status >= 200 && status < 300, status, headers: { get: (_n: string) => null }, json: async () => body, text: async () => JSON.stringify(body) };
}

async function main() {
  const { default: db } = await import("../src/server/db.js");
  const { RetailStoreService } = await import("../src/server/RetailStoreService.js");
  const { AlterdataConnectorService, __setAlterdataTokenHttpForTests } = await import("../src/server/AlterdataConnectorService.js");
  const { __setAlterdataSyncHttpForTests } = await import("../src/server/AlterdataSyncService.js");
  const { AlterdataSyncRunner } = await import("../src/server/AlterdataSyncRunner.js");
  const { AlterdataPendingItemsService } = await import("../src/server/AlterdataPendingItemsService.js");
  const { AlterdataSupplyMapper } = await import("../src/server/AlterdataSupplyMapper.js");

  __setAlterdataTokenHttpForTests(async () => resp(200, { access_token: "tok", expires_in: 3600 }) as any);

  const mkOrg = () => {
    const id = `org_${randomUUID().slice(0, 8)}`;
    db.prepare(`INSERT INTO organization_settings (id, organization_id, business_name, status) VALUES (?, ?, 'X', 'active')`).run(randomUUID(), id);
    const store = RetailStoreService.create(id, { name: "Filial 1", code: "1", whatsappIdentifier: `55319${Math.floor(Math.random() * 1e8)}` });
    AlterdataConnectorService.saveSettings(id, {
      enabled: true, environment: "homolog", rede: "", filiais: ["1"], priceTable: "1",
      basePattern: "toulon-{module}.apimodaup.com.br",
      authConfig: { clientId: "int@toulon", clientSecret: "s3nh4" },
    });
    return { id, storeId: store.id };
  };
  const pending = (org: string, kind: string) => Number((db.prepare(`SELECT COUNT(*) n FROM alterdata_pending_items WHERE organization_id = ? AND kind = ?`).get(org, kind) as any).n);
  const variantOf = (org: string, code: string) => db.prepare(`SELECT id, product_service_id, price FROM product_variants WHERE organization_id = ? AND external_ref = ?`).get(org, code) as any;
  const qty = (org: string, storeId: string, variantId: string) => (db.prepare(`SELECT quantity_available q FROM retail_store_inventory WHERE organization_id = ? AND store_id = ? AND variant_id = ?`).get(org, storeId, variantId) as any)?.q;

  // Mock por fase: o que a Alterdata devolve em cada rodada.
  let phase: { refs: any[]; saldos: any[]; precos: any[] } = { refs: [], saldos: [], precos: [] };
  __setAlterdataSyncHttpForTests(async (url: string) => {
    // Delta encadeado: só responde no cursor inicial de cada rodada (versão menor que a dos itens).
    const ver = Number(url.split("?")[0].split("/").pop());
    const fresh = (items: any[]) => items.filter((i) => Number(i.controleVersao) > ver);
    if (url.includes("/Referencia/versao/")) return resp(200, fresh(phase.refs)) as any;
    if (url.includes("/Saldo/versao/")) return resp(200, fresh(phase.saldos)) as any;
    if (url.includes("/Preco/versao/1/")) return resp(200, fresh(phase.precos)) as any;
    return resp(200, []) as any;
  });

  const CODE = "REF9000123"; // referência REF9000 + grade 123
  const A = mkOrg();
  const B = mkOrg();

  // ===== Rodada 1: produto ainda não está no catálogo =====
  phase = {
    refs: [],
    saldos: [{ filial: "1", produto: CODE, saldoAtual: 7, controleVersao: 10 }],
    precos: [{ produto: CODE, tabela: 1, preco1: 99.9, controleVersao: 10 }],
  };
  const s1 = await AlterdataSyncRunner.runOrg(A.id, { manual: true });
  check("rodada 1: saldo pulado fica pendente", pending(A.id, "saldo") === 1 && s1.saldos.stillPending === 1, JSON.stringify(s1.saldos));
  check("rodada 1: preço pulado fica pendente", pending(A.id, "preco") === 1 && s1.precos.stillPending === 1, JSON.stringify(s1.precos));
  check("rodada 1: nenhuma variante criada sem produto", !variantOf(A.id, CODE));
  check("isolamento: org B não herda pendentes de A", pending(B.id, "saldo") === 0 && pending(B.id, "preco") === 0);

  // ===== Rodada 2: produto chega; o delta de saldo/preço não traz nada novo =====
  phase = { refs: [{ referenciaId: "REF9000", descricao: "Camisa", controleVersao: 20 }], saldos: phase.saldos, precos: phase.precos };
  const s2 = await AlterdataSyncRunner.runOrg(A.id, { manual: true });
  const v = variantOf(A.id, CODE);
  check("rodada 2: estoque pendente aplicado", !!v && qty(A.id, A.storeId, v.id) === 7, JSON.stringify({ v, s: s2.saldos }));
  check("rodada 2: preço pendente aplicado", !!v && Number(v.price) === 99.9, JSON.stringify(v));
  check("rodada 2: pendentes limpos", pending(A.id, "saldo") === 0 && pending(A.id, "preco") === 0);
  check("rodada 2: resumo conta o reaplicado", s2.saldos.pendingApplied === 1 && s2.precos.pendingApplied === 1, JSON.stringify({ s: s2.saldos, p: s2.precos }));

  // ===== Valor mais novo do delta vence o pendente na mesma rodada =====
  const C = mkOrg();
  const CODE2 = "REF7000456";
  phase = { refs: [], saldos: [{ filial: "1", produto: CODE2, saldoAtual: 3, controleVersao: 10 }], precos: [] };
  await AlterdataSyncRunner.runOrg(C.id, { manual: true });
  phase = {
    refs: [{ referenciaId: "REF7000", descricao: "Calça", controleVersao: 20 }],
    saldos: [{ filial: "1", produto: CODE2, saldoAtual: 5, controleVersao: 30 }],
    precos: [],
  };
  await AlterdataSyncRunner.runOrg(C.id, { manual: true });
  const v2 = variantOf(C.id, CODE2);
  check("delta mais novo vence o pendente", !!v2 && qty(C.id, C.storeId, v2.id) === 5, String(v2 && qty(C.id, C.storeId, v2.id)));

  // ===== Preço de outra tabela / outro ambiente / vencido não são aplicados =====
  const D = mkOrg();
  AlterdataSupplyMapper.upsertReferencias(D.id, [{ referenciaId: "REF5000", descricao: "Saia" }]);
  AlterdataPendingItemsService.remember(D.id, "homolog", "preco", [{ produto: "REF5000111", tabela: 2, preco1: 500 }], "2");
  AlterdataPendingItemsService.remember(D.id, "prod", "saldo", [{ filial: "1", produto: "REF5000222", saldoAtual: 50 }]);
  AlterdataPendingItemsService.remember(D.id, "homolog", "saldo", [{ filial: "1", produto: "REF5000333", saldoAtual: 9 }]);
  db.prepare(`UPDATE alterdata_pending_items SET first_seen_at = datetime('now', '-31 days') WHERE organization_id = ? AND item_key = ?`).run(D.id, "1|REF5000333");
  const rp = AlterdataPendingItemsService.retry(D.id, "homolog", "preco", "1");
  const rs = AlterdataPendingItemsService.retry(D.id, "homolog", "saldo");
  check("preço pendente de outra tabela não é aplicado", rp.applied === 0 && !variantOf(D.id, "REF5000111"));
  check("pendente de outro ambiente não é aplicado", rs.applied === 0 && !variantOf(D.id, "REF5000222"));
  check("pendente vencido (>30 dias) é descartado", rs.expired === 1 && !variantOf(D.id, "REF5000333"));

  // ===== Mesmo item pulado de novo substitui (não duplica) =====
  AlterdataPendingItemsService.remember(D.id, "homolog", "saldo", [{ filial: "1", produto: "ZZZ0000001", saldoAtual: 1 }]);
  AlterdataPendingItemsService.remember(D.id, "homolog", "saldo", [{ filial: "1", produto: "ZZZ0000001", saldoAtual: 2 }]);
  const row = db.prepare(`SELECT COUNT(*) n, MAX(payload_json) p FROM alterdata_pending_items WHERE organization_id = ? AND kind = 'saldo' AND environment = 'homolog'`).get(D.id) as any;
  check("mesmo item substitui o anterior", Number(row.n) === 1 && JSON.parse(row.p).saldoAtual === 2, JSON.stringify(row));
}

main()
  .catch((e) => { check("execução sem exceção", false, String(e?.stack || e)); })
  .finally(() => {
    for (const r of results) console.log(`${r.ok ? "✓" : "✗"} ${r.name}${r.ok || !r.detail ? "" : `\n    ${r.detail}`}`);
    console.log(`\n${results.length - failures}/${results.length} passaram`);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* noop */ }
    process.exit(failures ? 1 : 0);
  });
