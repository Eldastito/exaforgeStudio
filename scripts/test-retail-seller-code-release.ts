/**
 * TESTE — liberar matrícula de PALPITE no cadastro + brecha do cadastro inativo + faxina (TOULON Nova Iguaçu, 12/2026).
 * ----------------------------------------------------------------------------
 * Matheus (10650055) e Yasmin (10650057) chegaram no fim do ano; a Alterdata deu a eles números que o ZapFlow já tinha
 * dado de palpite ("próxima matrícula") a outras pessoas — a 10650055 estava com a kamilla, que nunca vendeu com ela.
 * Prova:
 *   - cadastro NOVO (`create`) numa matrícula ocupada → 409 com quem está nela (não renomeia ninguém);
 *   - quem nunca vendeu com o código → dá para liberar (fica "sem código do caixa" ou vai para o código ligado que
 *     vende); escala/cota/lançamento manual vão junto; nome/login/lotação ficam; depois o novo é cadastrado (pessoa NOVA);
 *   - quem vendeu com o código → não libera (o número informado é que está errado);
 *   - brecha do INATIVO fechada: cadastro inativo de outra pessoa não é reaproveitado (antes herdava histórico);
 *     reativar a mesma pessoa e renomear a mesma pessoa ativa (lápis) continuam funcionando;
 *   - faxina: lista quem tem matrícula oficial que nunca vendeu; recentes não vêm marcados; lote independente;
 *   - rotas (dono/admin da rede), isolamento, auditoria, rótulos e fiação das telas.
 *
 * Uso:  npm run test:retail-seller-code-release
 */
import os from "os";
import path from "path";
import fs from "fs";
import { randomUUID } from "crypto";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zf-code-release-"));
process.env.DATA_DIR = tmpDir;
process.env.NODE_ENV = "production";
process.env.JWT_SECRET = "test-secret-code-release-1234567890abc";

let failures = 0;
const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail = "") { results.push({ name, ok, detail }); if (!ok) failures++; }
const throws = (fn: () => any, re: RegExp) => { try { fn(); return false; } catch (e: any) { return re.test(e.message); } };

async function main() {
  const { default: db } = await import("../src/server/db.js");
  await new Promise((r) => setTimeout(r, 200));
  const { RetailSellerCodeReleaseService: R } = await import("../src/server/RetailSellerCodeReleaseService.js");
  const { RetailSellerIdentityService: Id } = await import("../src/server/RetailSellerIdentityService.js");
  const { RetailSellerDirectoryService: Dir } = await import("../src/server/RetailSellerDirectoryService.js");
  const labels = await import("../src/features/retailops/sellerCodeLabels.js");
  const express = (await import("express")).default;
  const { default: retailRoutes } = await import("../src/server/routes/retailops.js");

  const A = `org_A_${randomUUID().slice(0, 6)}`, B = `org_B_${randomUUID().slice(0, 6)}`;
  for (const o of [A, B]) db.prepare(`INSERT INTO organization_settings (id, organization_id, business_name, status) VALUES (?, ?, 'X', 'active')`).run(randomUUID(), o);
  const nova = randomUUID();
  db.prepare(`INSERT INTO retail_stores (id, organization_id, name, code, active) VALUES (?, ?, 'Nova Iguaçu', '1065', 1)`).run(nova, A);
  const seller = (org: string, mat: string, name: string | null, opts: { active?: number; createdAt?: string } = {}) => {
    const id = randomUUID();
    db.prepare(`INSERT INTO retail_sellers (id, organization_id, matricula, name, active, created_at) VALUES (?, ?, ?, ?, ?, ?)`).run(id, org, mat, name, opts.active ?? 1, opts.createdAt || "2026-09-15 10:00:00");
    return id;
  };
  let bol = 0;
  const pdv = (code: string, valor = 100) => db.prepare(`INSERT INTO retail_pdv_sales (id, organization_id, filial, boleta, sale_date, vendedor, vendedor_codigo, valor) VALUES (?, ?, '1065', ?, '2026-12-01', 'op', ?, ?)`).run(randomUUID(), A, String(++bol), code, valor);
  const row = (id: string) => db.prepare(`SELECT name, matricula, active, user_id FROM retail_sellers WHERE id = ?`).get(id) as any;

  // Cenário Nova Iguaçu
  const kamilla = seller(A, "10650055", "kamilla");                      // palpite: nunca vendeu com a 10650055
  db.prepare(`UPDATE retail_sellers SET user_id = 'user-kamilla' WHERE id = ?`).run(kamilla);
  Dir.setStoreSellers(A, nova, [kamilla], "t");
  db.prepare(`INSERT INTO retail_schedule_entries (id, organization_id, store_id, work_date, seller_key, seller_name, status) VALUES (?, ?, ?, '2026-12-15', 'mat:10650055', 'kamilla', 'work')`).run(randomUUID(), A, nova);
  db.prepare(`INSERT INTO retail_seller_sales (id, organization_id, store_id, sale_date, seller_name, matricula, valor, source) VALUES (?, ?, ?, '2026-12-01', 'kamilla', '10650055', 300, 'closing')`).run(randomUUID(), A, nova);
  const thais = seller(A, "10650052", "THAIS");                          // palpite, mas com código ligado que vende
  pdv("10650051"); Id.linkMatricula(A, "10650051", thais, "t");
  const rita = seller(A, "10650030", "RITA");                            // código REAL: vendeu
  pdv("10650030");
  const novato = seller(A, "10650058", "NOVATO", { createdAt: new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 19).replace("T", " ") }); // recente, ainda não vendeu
  const saiu = seller(A, "10650057", "FULANA QUE SAIU", { active: 0 });  // inativa, nunca vendeu com a 10650057

  // ── 1. Quem está no código ──
  const h = R.holderOf(A, "10650055")!;
  check("1.1 quem está na 10650055: kamilla, ativa, nunca vendeu", h.id === kamilla && h.active && !h.sold && !h.placeholder);
  check("1.2 código que vendeu é marcado como vendido", R.holderOf(A, "10650030")!.sold === true);
  check("1.3 matrícula livre → ninguém", R.holderOf(A, "10650099") === null);

  // ── 2. Rotas ──
  const app = express();
  app.use(express.json());
  const fake = (req: any, _res: any, next: any) => { req.organizationId = req.headers["x-test-org"] || null; req.user = { userId: req.headers["x-test-user"] || "u1", role: req.headers["x-test-role"] || "owner", organizationId: req.organizationId }; next(); };
  app.use("/api/retailops", fake, retailRoutes);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const call = async (method: string, p: string, org: string, body?: any, role = "owner", user = "own") => {
    const r = await fetch(base + p, { method, headers: { "content-type": "application/json", "x-test-org": org, "x-test-role": role, "x-test-user": user }, body: body ? JSON.stringify(body) : undefined });
    let j: any = null; try { j = await r.json(); } catch { /* sem corpo */ }
    return { status: r.status, body: j };
  };
  try {
    // 2a. cadastro do Matheus na 10650055 (com a kamilla)
    const taken = await call("PUT", "/api/retailops/sellers/10650055", A, { name: "Matheus", create: true });
    check("2.1 cadastro novo em matrícula ocupada: 409 com quem está nela", taken.status === 409 && taken.body?.code === "matricula_taken" && taken.body.holder?.id === kamilla && taken.body.holder.sold === false, JSON.stringify(taken.body));
    check("2.2 … e a kamilla NÃO foi renomeada", row(kamilla).name === "kamilla" && row(kamilla).matricula === "10650055");
    check("2.3 a mensagem explica que é palpite e dá para liberar", /nunca vendeu/.test(taken.body?.error || "") && /Libere/.test(taken.body?.error || ""));
    const rel = await call("POST", `/api/retailops/sellers/${kamilla}/release-code`, A);
    check("2.4 liberar: kamilla fica sem código do caixa (LV-)", rel.status === 200 && rel.body?.mode === "no_code" && /^LV-/.test(rel.body?.to || "") && row(kamilla).matricula === rel.body.to, JSON.stringify(rel.body));
    check("2.5 kamilla continua ativa, com nome, login e lotação", row(kamilla).active === 1 && row(kamilla).name === "kamilla" && row(kamilla).user_id === "user-kamilla" && !!db.prepare(`SELECT 1 FROM retail_seller_store_assignments WHERE organization_id = ? AND seller_id = ? AND store_id = ? AND active = 1`).get(A, kamilla, nova));
    check("2.6 a escala e o lançamento manual dela foram junto", (db.prepare(`SELECT COUNT(*) n FROM retail_schedule_entries WHERE organization_id = ? AND seller_key = ?`).get(A, `mat:${rel.body.to}`) as any).n === 1 && (db.prepare(`SELECT COUNT(*) n FROM retail_seller_sales WHERE organization_id = ? AND matricula = ?`).get(A, rel.body.to) as any).n === 1 && (db.prepare(`SELECT COUNT(*) n FROM retail_schedule_entries WHERE organization_id = ? AND seller_key = 'mat:10650055'`).get(A) as any).n === 0);
    const mat = await call("PUT", "/api/retailops/sellers/10650055", A, { name: "Matheus", create: true });
    check("2.7 agora o Matheus é cadastrado na 10650055 como pessoa NOVA", mat.status === 200 && mat.body?.id && mat.body.id !== kamilla && mat.body.name === "Matheus", JSON.stringify(mat.body));
    check("2.8 auditado (código liberado)", !!db.prepare(`SELECT 1 FROM auth_audit_logs WHERE organization_id = ? AND event_type = 'RETAIL_SELLER_CODE_RELEASED' AND target_user_id = ?`).get(A, kamilla));

    // 2b. código que VENDEU não é liberado
    const real = await call("PUT", "/api/retailops/sellers/10650030", A, { name: "Outro", create: true });
    check("2.9 código que vendeu: 409 dizendo que é da pessoa (confira o número)", real.status === 409 && real.body?.holder?.sold === true && /já vendeu no caixa como RITA/.test(real.body?.error || ""));
    const relReal = await call("POST", `/api/retailops/sellers/${rita}/release-code`, A);
    check("2.10 … e liberar é recusado; a Rita fica com o código", relReal.status === 409 && row(rita).matricula === "10650030");

    // 2c. BRECHA do inativo: Yasmin na 10650057 (inativa "FULANA QUE SAIU")
    const hij = await call("PUT", "/api/retailops/sellers/10650057", A, { name: "yasmin" });
    check("2.11 sem 'create' (fluxo antigo): cadastro INATIVO de outra pessoa não é reaproveitado", hij.status === 409 && hij.body?.code === "matricula_taken" && row(saiu).name === "FULANA QUE SAIU" && row(saiu).active === 0, JSON.stringify(hij.body));
    check("2.12 a mensagem diz que é inativo", /\(inativo\)/.test(hij.body?.error || ""));
    const relSaiu = await call("POST", `/api/retailops/sellers/${saiu}/release-code`, A);
    const yas = await call("PUT", "/api/retailops/sellers/10650057", A, { name: "yasmin", create: true });
    check("2.13 liberou o inativo e a Yasmin entrou como pessoa NOVA", relSaiu.status === 200 && yas.status === 200 && yas.body?.id !== saiu && row(saiu).name === "FULANA QUE SAIU");
    // reativar a MESMA pessoa e renomear a mesma pessoa ativa continuam valendo
    const volta = seller(A, "10650070", "VOLTOU", { active: 0 });
    const react = await call("PUT", "/api/retailops/sellers/10650070", A, { name: "Voltou" });
    check("2.14 reativar a MESMA pessoa (mesmo nome) continua funcionando", react.status === 200 && row(volta).active === 1);
    const ren = await call("PUT", "/api/retailops/sellers/10650030", A, { name: "RITA SOUZA" });
    check("2.15 lápis: renomear a mesma pessoa ativa continua funcionando", ren.status === 200 && row(rita).name === "RITA SOUZA");

    // 2d. faxina
    const g = await call("GET", "/api/retailops/sellers/identity/guessed-codes", A);
    const gIds = (g.body?.people || []).map((p: any) => p.sellerId);
    check("2.16 faxina lista quem tem matrícula oficial que nunca vendeu (THAIS, NOVATO)", g.status === 200 && gIds.includes(thais) && gIds.includes(novato), JSON.stringify(g.body).slice(0, 300));
    check("2.17 faxina NÃO lista quem vendeu, quem já está sem código, nem inativo", !gIds.includes(rita) && !gIds.includes(kamilla) && !gIds.includes(saiu));
    const pThais = g.body.people.find((p: any) => p.sellerId === thais), pNov = g.body.people.find((p: any) => p.sellerId === novato);
    check("2.18 THAIS vai para o código ligado que vende (10650051)", pThais.target === "10650051" && !pThais.recent);
    check("2.19 NOVATO marcado como recente (pode ser código real que ainda não vendeu)", pNov.recent === true && pNov.ageDays <= 3);
    const sel = labels.defaultReleaseSelection(g.body.people);
    const recentIds = g.body.people.filter((p: any) => p.recent).map((p: any) => p.sellerId);
    check("2.20 seleção padrão: os antigos vêm marcados; os recentes (NOVATO, Matheus e Yasmin recém-cadastrados) não", sel.includes(thais) && !sel.includes(novato) && recentIds.includes(novato) && recentIds.includes(mat.body.id) && recentIds.includes(yas.body.id) && recentIds.every((id: string) => !sel.includes(id)), JSON.stringify({ sel, recentIds }));
    const bulk = await call("POST", "/api/retailops/sellers/identity/release-codes", A, { sellerIds: [thais, rita] });
    const bt = bulk.body?.results?.find((x: any) => x.sellerId === thais), br = bulk.body?.results?.find((x: any) => x.sellerId === rita);
    check("2.21 lote: THAIS liberada (matrícula oficial vira 10650051); Rita recusada sem desfazer a THAIS", bulk.status === 200 && bt?.ok && bt.to === "10650051" && bt.mode === "real_code" && br && !br.ok && row(thais).matricula === "10650051" && row(rita).matricula === "10650030");
    check("2.22 a 10650052 da THAIS ficou livre (sem apelido preso)", !db.prepare(`SELECT 1 FROM retail_seller_aliases WHERE organization_id = ? AND seller_id = ? AND alias IN ('10650052','10650051')`).get(A, thais));
    const empty = await call("POST", "/api/retailops/sellers/identity/release-codes", A, { sellerIds: [] });
    check("2.23 lote vazio: 400", empty.status === 400);

    // 2e. permissões e isolamento
    const agent = await call("GET", "/api/retailops/sellers/identity/guessed-codes", A, undefined, "agent", "u-agent");
    check("2.24 perfil comum: 403", agent.status === 403);
    const other = await call("POST", `/api/retailops/sellers/${novato}/release-code`, B);
    check("2.25 outra empresa não libera pessoa desta (isolamento)", other.status === 400 && row(novato).matricula === "10650058");
  } finally { server.close(); }

  // ── 3. Serviço ──
  check("3.1 quem já está sem código não é 'liberado' de novo", throws(() => R.release(A, kamilla, "t"), /sem código/));
  check("3.2 pessoa inexistente → erro", throws(() => R.release(A, "nao-existe", "t"), /não encontrado/));

  // ── 4. Rótulos ──
  const holder = { id: "1", name: "kamilla", matricula: "10650055", active: true, sold: false, placeholder: false };
  check("4.1 pode liberar só palpite (nunca vendeu, não é LV-)", labels.canReleaseHolder(holder) && !labels.canReleaseHolder({ ...holder, sold: true }) && !labels.canReleaseHolder({ ...holder, placeholder: true }) && !labels.canReleaseHolder(null));
  check("4.2 pergunta do cadastro", labels.releaseCodeQuestion("10650055", "Matheus", holder).includes("A matrícula 10650055 está com kamilla, mas kamilla nunca vendeu no caixa com ela") && labels.releaseCodeQuestion("10650055", "Matheus", holder).includes("Liberar o código e cadastrar Matheus?"));
  check("4.3 aviso: sem código × código ligado", labels.releasedMessage({ name: "kamilla", from: "10650055", to: "LV-AB12CD", mode: "no_code" }) === "kamilla ficou sem código do caixa; a 10650055 ficou livre." && labels.releasedMessage({ name: "THAIS", from: "10650052", to: "10650051", mode: "real_code" }) === "THAIS passou para a matrícula 10650051 (o código que vende); a 10650052 ficou livre.");
  check("4.4 destino na faxina", labels.releaseTargetLabel({ target: "10650051", sellingCodes: ["10650051"] }).includes("vai para 10650051") && labels.releaseTargetLabel({ target: null, sellingCodes: [] }).includes("sem código do caixa"));

  // ── 5. Fiação ──
  const ops = fs.readFileSync(path.join(process.cwd(), "src/features/RetailOpsView.tsx"), "utf8");
  const route = fs.readFileSync(path.join(process.cwd(), "src/server/routes/retailops.ts"), "utf8");
  check("5.1 cadastro envia 'create' e oferece liberar (palpite) ou bloqueia (vendeu)", ops.includes("putSellerName(matricula, name.trim(), { create: allowCodeEdit })") && ops.includes("canReleaseHolder(holder)") && ops.includes("/release-code`") && !ops.includes("if (ownerOfMat) { toast.error("));
  check("5.2 cartão da faxina nos dois lugares do 'Vendedores a identificar'", (ops.match(/<GuessedCodesCard \/>/g) || []).length === 2);
  check("5.3 rota recusa reaproveitar cadastro inativo de outra pessoa", route.includes("const otherInactive = Number(current.active) !== 1 && normalizeAlias(name) !== normalizeAlias(current.name)"));

  const passed = results.filter((x) => x.ok).length;
  for (const x of results) if (!x.ok) console.log(`  ✗ ${x.name} ${x.detail ? `(${x.detail})` : ""}`);
  console.log(`\n${failures === 0 ? "✅" : "❌"} retail-seller-code-release: ${passed}/${results.length} checks`);
  if (failures > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* noop */ } });
