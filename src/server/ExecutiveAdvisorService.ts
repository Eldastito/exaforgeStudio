import { chat } from "./llm.js";
import db from "./db.js";
import { ContextEngineService } from "./ContextEngineService.js";
import { RevenueAuditService } from "./RevenueAuditService.js";
import { RetailPatternMemoryService } from "./RetailPatternMemoryService.js";
import { ImpactPrioritizationService } from "./ImpactPrioritizationService.js";
import { PatternMemoryService } from "./PatternMemoryService.js";
import { ModuleService } from "./ModuleService.js";
import { RetailCommissionService } from "./RetailCommissionService.js";
import { UpgradeRecommendationService } from "./UpgradeRecommendationService.js";
import { PlanService } from "./PlanService.js";
import { BusinessGoalService } from "./BusinessGoalService.js";
import { ExecutiveBusinessSnapshotService } from "./ExecutiveBusinessSnapshotService.js";
import { ExecutiveConstraintService } from "./ExecutiveConstraintService.js";

import { domainLabel, plainSignalText, presentSignal } from "./SignalLanguage.js";

/**
 * Diretor Executivo IA / Central de Agentes (Fase A da visão de SO Empresarial).
 *
 * O gestor pergunta em linguagem natural; o serviço monta o PANORAMA REAL do
 * negócio (ContextEngineService — contrato único que funde narrativa + snapshot
 * V2, ADR-160 F3, read-only) e a IA APENAS narra e recomenda com base nele.
 * Regra de ouro: nunca inventa número.
 */
export class ExecutiveAdvisorService {
  private static readonly GUARDRAILS = `Você é o DIRETOR EXECUTIVO IA do negócio — um conselheiro de gestão direto e prático.
REGRAS:
- Baseie-se SOMENTE nos números do PANORAMA abaixo. NUNCA invente métricas, valores ou fatos.
- Se faltar dado para responder algo, diga claramente o que falta (ex.: "ainda não há dados de X").
- Cite números concretos do panorama ao explicar.
- Seja conciso e termine com uma lista curta de AÇÕES PRIORIZADAS (no máximo 5), da mais impactante para a menos.
- Use português simples: explique o que aconteceu, por que importa e o próximo passo. Nunca mostre códigos de alerta, nomes de campos, rótulos em inglês ou erros do sistema.
- Tom de conselheiro de confiança: honesto, sem enrolação, sem jargão.`;

  /**
   * Panorama consumido pelo Diretor. Base = Context Engine (ADR-160 F3): um
   * contrato só que já funde a NARRATIVA (BusinessContextService) com o SNAPSHOT
   * V2 por DOMÍNIO (finanças, vendas, estoque, compras, operação, tarefas —
   * ADR-135, sob a flag `diretor_snapshot_v2`, cacheado pela F2). O Advisor não
   * concatena mais duas representações: pede o texto unificado ao Context Engine
   * e só ANEXA os blocos de OUTROS domínios (padrões/comissão/sinais/eficácia/
   * plano). Flag desligada por padrão: organizações existentes não mudam.
   */
  static buildPanorama(orgId: string, opts: { canSeeMoney?: boolean } = {}): string {
    // Projeção por usuário (RF-04 / CA-04 / INV-11): quando o chamador informa
    // que o usuário NÃO pode ver dinheiro (§73), o panorama redige os blocos
    // financeiros — metas em R$, pilar Financeiro, comissão, recomendações de
    // plano e o impacto em R$ dos sinais. Default = mostra (0-regressão: os
    // chamadores/testes existentes seguem recebendo o panorama completo; a
    // proteção vale quando o chamador passa `canSeeMoney:false` para um perfil
    // restrito — pergunta aberta pelo WhatsApp/web deixa de vazar financeiro).
    const money = opts.canSeeMoney !== false;
    const base = ContextEngineService.render(orgId);
    return base + this.executiveBlock(orgId, { canSeeMoney: money }) + this.goalsBlock(orgId, { canSeeMoney: money }) + (money ? this.retailStoresBlock(orgId) : "") + this.retailPatternsBlock(orgId) + (money ? this.retailCommissionBlock(orgId) : "") + this.businessSignalsBlock(orgId, { canSeeMoney: money }) + this.learnedEffectivenessBlock(orgId) + (money ? this.planRecommendationsBlock(orgId) : "");
  }

  /**
   * VAREJO — VENDAS POR LOJA (incidente TOULON 20/09): "Zapp, como foram as
   * vendas da Avenida Brasil?" não era respondível — o panorama só tinha o
   * consolidado da empresa e a IA "prometia verificar com a equipe". Bloco
   * DERIVADO dos fechamentos reais (`retail_daily_closings`, RN-004):
   * acumulado do mês por loja + o ÚLTIMO fechamento de cada uma. Dinheiro →
   * só entra com canSeeMoney (§73). INERTE sem loja ativa (0-regressão pra
   * org sem varejo). Rejeitado nunca soma; loja sem fechamento aparece como
   * "sem fechamento no mês" — nunca vira 0 inventado.
   */
  static retailStoresBlock(orgId: string): string {
    try {
      const stores = db.prepare(`SELECT id, name FROM retail_stores WHERE organization_id = ? AND active = 1 ORDER BY name LIMIT 30`).all(orgId) as any[];
      if (!stores.length) return "";
      // Datas no fuso do NEGÓCIO (closing_date é data local BR) — na virada do
      // dia UTC o "hoje" errado mandaria o bloco pro dia seguinte.
      const tz = process.env.TZ_DISPLAY || "America/Sao_Paulo";
      const hoje = new Date().toLocaleDateString("en-CA", { timeZone: tz });
      const ontem = new Date(Date.parse(hoje + "T12:00:00Z") - 86400000).toISOString().slice(0, 10);
      const month = hoje.slice(0, 7);
      // REAL = fechamento com dado de verdade. 'pending' é PLACEHOLDER pré-criado
      // com a cota (venda 0 fictícia — chegou a aparecer "último fechamento" de
      // data FUTURA com R$ 0,00 pro gestor); nunca soma nem vira "último".
      // Data futura idem: fechamento do futuro não existe.
      const mtd = db.prepare(
        `SELECT store_id, COALESCE(SUM(informed_total),0) AS sales, COUNT(*) AS n
           FROM retail_daily_closings
          WHERE organization_id = ? AND closing_date BETWEEN ? AND ?
            AND status NOT IN ('pending','rejected')
          GROUP BY store_id`
      ).all(orgId, `${month}-01`, hoje) as any[];
      const mtdBy = new Map<string, any>(mtd.map((r: any) => [r.store_id, r]));
      const last = db.prepare(
        `SELECT c.store_id, c.closing_date, c.informed_total, c.status
           FROM retail_daily_closings c
          WHERE c.organization_id = ? AND c.status NOT IN ('pending','rejected') AND c.closing_date <= ?
            AND c.closing_date = (SELECT MAX(c2.closing_date) FROM retail_daily_closings c2
                                   WHERE c2.organization_id = c.organization_id AND c2.store_id = c.store_id
                                     AND c2.status NOT IN ('pending','rejected') AND c2.closing_date <= ?)`
      ).all(orgId, hoje, hoje) as any[];
      const lastBy = new Map<string, any>(last.map((r: any) => [r.store_id, r]));
      const yday = db.prepare(
        `SELECT store_id, informed_total, quota_amount, status FROM retail_daily_closings
          WHERE organization_id = ? AND closing_date = ? AND status != 'rejected'`
      ).all(orgId, ontem) as any[];
      const ydayBy = new Map<string, any>(yday.map((r: any) => [r.store_id, r]));
      const brl = (v: number) => `R$ ${Number(v || 0).toFixed(2)}`;
      let total = 0;
      const lines = stores.map((s) => {
        const mo = mtdBy.get(s.id); if (mo) total += Number(mo.sales || 0);
        const lc = lastBy.get(s.id);
        const yd = ydayBy.get(s.id);
        const mtdTxt = mo ? `${brl(mo.sales)} no mês (${mo.n} fechamento(s))` : "sem fechamento no mês";
        // Formato do Informe Diário (venda × cota → bateu/faltou) — é assim que
        // o dono lê o fechamento de ontem na Operação da Rede.
        let ontemTxt = `ontem (${ontem}): fechamento ainda não enviado`;
        if (yd && yd.status !== "pending") {
          const v = Number(yd.informed_total || 0), q = Number(yd.quota_amount || 0);
          const res = q > 0 ? (v >= q ? ` · cota ${brl(q)} → BATEU (+${brl(v - q)})` : ` · cota ${brl(q)} → faltou ${brl(q - v)}`) : "";
          ontemTxt = `ontem (${ontem}): ${brl(v)}${res}`;
        }
        const ult = lc ? ` · último fechamento ${lc.closing_date}: ${brl(lc.informed_total)} (${lc.status})` : "";
        return `- ${s.name}: ${mtdTxt} · ${ontemTxt}${ult}`;
      });
      return `\n\n=== VAREJO — VENDAS POR LOJA (mês ${month} até ${hoje}, fatos dos fechamentos; NUNCA invente número; 'fechamento ainda não enviado' NÃO é venda zero — diga que está pendente) ===\n${lines.join("\n")}\nTotal da rede no mês: ${brl(total)}.`;
    } catch { return ""; }
  }

  /**
   * METAS DO NEGÓCIO + DISTÂNCIA À META (ADR-160 F4): quando o dono define metas
   * (receita/atendimentos/…), o Diretor passa a saber "quanto falta pra bater a
   * meta" e o ritmo esperado — fatos derivados do snapshot/analytics (RN-004),
   * nunca inventados. Bloco INERTE: sem meta definida, some (0 regressão).
   */
  static goalsBlock(orgId: string, opts: { canSeeMoney?: boolean } = {}): string {
    try {
      const money = opts.canSeeMoney !== false;
      const { goals: allGoals } = BusinessGoalService.progress(orgId);
      // Sem permissão de dinheiro: metas em R$ (receita) saem; metas de contagem
      // (atendimentos etc.) seguem, pois não expõem faturamento.
      const goals = money ? allGoals : allGoals.filter((g) => g.unit !== "BRL");
      if (!goals.length) return "";
      const fmt = (v: number, unit: string) => (unit === "BRL" ? `R$ ${Number(v).toFixed(2)}` : `${v}`);
      const lines = goals.map((g) => {
        const pace = g.reached ? "META BATIDA" : g.paceStatus === "on_track" ? "no ritmo" : "abaixo do ritmo";
        return `- ${g.label}: meta ${fmt(g.target, g.unit)} · realizado ${fmt(g.current, g.unit)} (${g.attainmentPct}%) · falta ${fmt(g.remaining, g.unit)} · esperado até hoje ${fmt(g.expectedByNow, g.unit)} → ${pace}`;
      });
      return `\n\n=== METAS DO NEGÓCIO — distância à meta do mês (fatos derivados; NUNCA invente número) ===\n${lines.join("\n")}`;
    } catch { return ""; }
  }

  /**
   * VISÃO EXECUTIVA (ADR-190 F8 / D7): injeta no panorama o Executive Snapshot
   * DETERMINÍSTICO (F4) + a restrição (F5) como TEXTO — 3 pilares (comercial/
   * operações/financeiro) com saúde + indicadores, o pilar em pior forma e a
   * restrição nº1 (hipótese). A IA passa a NARRAR pilares/desvios/constraint, mas
   * os NÚMEROS já vêm derivados daqui (RN-CEO-04: a IA nunca calcula KPI; §43).
   * Honesto: indicador sem fonte NÃO entra (não vira 0). Bloco best-effort — falha
   * na composição não derruba o panorama.
   */
  static executiveBlock(orgId: string, opts: { canSeeMoney?: boolean } = {}): string {
    try {
      const money = opts.canSeeMoney !== false;
      const snap = ExecutiveBusinessSnapshotService.read(orgId);
      const con = ExecutiveConstraintService.assess(orgId);
      const PILLAR_PT: Record<string, string> = { commercial: "Comercial", operations: "Operações", finance: "Financeiro" };
      const HEALTH_PT: Record<string, string> = { critical: "CRÍTICO", attention: "atenção", ok: "ok", unknown: "sem dado" };
      const fmt = (v: number, unit: string) => (unit === "BRL" ? `R$ ${Number(v).toFixed(2)}` : unit === "percent" ? `${v}%` : `${v}`);

      const lines: string[] = [];
      for (const key of ["commercial", "operations", "finance"] as const) {
        // Sem permissão de dinheiro (§73/CA-04): o pilar Financeiro inteiro sai —
        // saúde/indicadores dele expõem faturamento/liquidez.
        if (key === "finance" && !money) continue;
        const p = snap.pillars?.[key];
        if (!p) continue;
        // Só indicadores COM valor (available + não-null) entram — nunca inventa 0.
        // Sem dinheiro, indicadores em R$ também saem dos demais pilares.
        const inds = (p.indicators || [])
          .filter((i: any) => i.availability === "available" && i.value != null && (money || i.unit !== "BRL"))
          .slice(0, 4)
          .map((i: any) => `${i.label} ${fmt(i.value, i.unit)}`);
        const exc = (p.exceptions || []).length;
        lines.push(`- Pilar ${PILLAR_PT[key]}: saúde ${HEALTH_PT[p.health] || p.health}${exc ? ` · ${exc} exceção(ões) aberta(s)` : ""}${inds.length ? ` · ${inds.join(" · ")}` : ""}`);
      }
      if (con.worstPillar) lines.push(`- Pilar em PIOR forma: ${PILLAR_PT[con.worstPillar.pillar] || con.worstPillar.pillar} (${con.worstPillar.criticalCount} crítico(s), ${con.worstPillar.riskCount} risco(s))`);
      if (con.constraint) {
        const g = con.constraint.threatensGoal ? ` — ameaça a meta "${con.constraint.threatensGoal.label}" (gap ${con.constraint.threatensGoal.gapPct}%)` : "";
        lines.push(`- RESTRIÇÃO nº1 (HIPÓTESE — o desvio a resolver primeiro): "${con.constraint.fact}" → ${con.constraint.recommendedAction}${g}`);
      }
      if (snap.vision?.defined && snap.vision?.statement) lines.push(`- Visão declarada pelo dono: ${snap.vision.statement}`);
      if (!lines.length) return "";
      return `\n\n=== VISÃO EXECUTIVA — pilares, desvios e restrição (fatos derivados; NUNCA invente número; restrição é HIPÓTESE) ===\n${lines.join("\n")}`;
    } catch { return ""; }
  }

  /**
   * ADR-153 F7.5 — bloco de recomendações de upgrade + plano atual + cooldowns.
   *
   * Quando dono pergunta "vale a pena upgrade?", "quanto custa o próximo plano?",
   * "estou perto do limite?", a IA precisa citar EVIDÊNCIA REAL — não improvisar.
   * Este bloco expõe:
   *   1. Plano atual (id, preço mensal).
   *   2. Recomendações PENDING (score + uplift BRL + target + módulo se gap).
   *   3. Recomendações DISMISSED com cooldown ATIVO (dias restantes) — LGPD §14:
   *      IA respeita a pausa; se dono perguntar, cita mas explica que está pausada.
   *   4. Recomendações ACCEPTED aguardando checkout (dono aceitou mas não finalizou).
   *
   * Framing (embutido no cabeçalho do bloco):
   *   - G-153-3: IA sugere clicar em "Cobrança"; NUNCA executa upgrade.
   *   - G-153-6: score é determinístico (motor F7.2); não inventar dimensão.
   *   - LGPD §14: cooldown ativo é rejeição — não pressionar.
   *
   * Bloco só aparece se há dados a citar (evita ruído em org sem recomendações).
   */
  static planRecommendationsBlock(orgId: string): string {
    try {
      // Plano atual (nome + preço) — contexto pra IA responder "quanto custa X"
      // sem depender de recomendação existente.
      const plan = PlanService.getCurrentPlan(orgId);
      const planLine = plan
        ? `- Plano atual: ${plan.name} (${plan.id}) — R$ ${Number(plan.price || 0).toFixed(2)}/mês`
        : "- Plano atual: sem dado";

      // Filtra o ledger: pending, dismissed com cooldown ATIVO, accepted.
      // includeExpired=false porque expired é ruído (não tem cooldown ativo).
      const recs = UpgradeRecommendationService.list(orgId, { includeExpired: false, limit: 30 });
      const nowIso = new Date().toISOString();
      const pending = recs.filter((r) => r.status === "pending");
      const dismissedActive = recs.filter(
        (r) => r.status === "dismissed" && r.cooldownUntil && r.cooldownUntil > nowIso,
      );
      const accepted = recs.filter((r) => r.status === "accepted");

      if (pending.length === 0 && dismissedActive.length === 0 && accepted.length === 0) {
        // Sem sinais → bloco mínimo (só plano atual) pra IA poder responder
        // "quanto custa hoje" mesmo sem recomendação. Não incluir cabeçalho
        // longo evita o modelo achar que tem 100 recomendações a citar.
        return `\n\n=== PLANO E RECOMENDAÇÕES DE UPGRADE (fatos; nenhuma recomendação ativa no momento) ===
${planLine}`;
      }

      const fmtRec = (r: any) => {
        const target = r.targetModuleKey
          ? `módulo "${r.targetModuleKey}" (via plano ${r.targetPlanId || "?"})`
          : `plano ${r.targetPlanId || "?"}`;
        const uplift = r.impactAmount != null && r.impactAmount > 0
          ? `, ganho ≈R$ ${Number(r.impactAmount).toFixed(0)}/mês`
          : "";
        const score = r.score > 0 ? `, score ${r.score}/100` : "";
        return `${target}${score}${uplift}`;
      };

      const lines: string[] = [planLine];

      if (pending.length > 0) {
        lines.push("- Pendentes (dono ainda não decidiu):");
        for (const r of pending.slice(0, 8)) lines.push(`   · ${fmtRec(r)}`);
      }

      if (dismissedActive.length > 0) {
        // Formato: cooldown restante em dias. IA respeita — não sugere de novo,
        // mas se dono perguntar direto, cita e explica que está pausada.
        lines.push("- Pausadas por rejeição recente (LGPD §14 — NÃO sugerir; se dono perguntar, dizer que está pausada):");
        for (const r of dismissedActive.slice(0, 8)) {
          const daysLeft = Math.ceil(
            (new Date(r.cooldownUntil!).getTime() - Date.now()) / (24 * 3600 * 1000),
          );
          lines.push(`   · ${fmtRec(r)} — pausada por mais ${daysLeft}d (${r.rejectionCount}ª rejeição)`);
        }
      }

      if (accepted.length > 0) {
        lines.push("- Aceitas aguardando checkout (dono aceitou mas ainda não finalizou em Cobrança):");
        for (const r of accepted.slice(0, 5)) lines.push(`   · ${fmtRec(r)}`);
      }

      return `\n\n=== PLANO E RECOMENDAÇÕES DE UPGRADE (fatos do ledger \`upgrade_recommendations\` — NUNCA invente score/uplift/cooldown; G-153-3: sugerir clicar em "Cobrança", NUNCA executar upgrade) ===
${lines.join("\n")}`;
    } catch (e) {
      // Best-effort — se o service falhar, IA continua respondendo sem esse bloco.
      console.error("[ExecutiveAdvisorService] planRecommendationsBlock falhou (best-effort)", e);
      return "";
    }
  }

  /**
   * VENDAS POR VENDEDOR do mês corrente (Retail Ops): permite o Diretor
   * responder "quanto o Marcos vendeu esse mês?" pelo WhatsApp com dado real —
   * fusão de ZappFlow + lançamento manual/foto + ERP + PDV, já respeitando a
   * loja de cada vendedor e a exclusão de PDV anômalo (`seller_source=manual`,
   * ver RetailCommissionService.salesBySellerStore). Só entra quando o módulo
   * `retail` está ativo; lista os TOP vendedores por venda (não o negócio
   * inteiro) para não estourar o contexto do prompt.
   */
  static retailCommissionBlock(orgId: string): string {
    try {
      if (!ModuleService.isEnabled(orgId, "retail")) return "";
      const now = new Date();
      const start = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
      const end = now.toISOString().slice(0, 10);
      const rows = RetailCommissionService.salesBySellerStore(orgId, start, end);
      if (!rows.length) return "";
      const top = [...rows].sort((a, b) => b.sales - a.sales).slice(0, 20);
      const lines = top.map((r) => `- ${r.sellerName} (${r.storeName}): R$ ${r.sales.toFixed(2)} em vendas, ${r.pecas} peça(s), ${r.orders} venda(s)`);
      return `\n\n=== VENDAS POR VENDEDOR — mês corrente ${start} a ${end} (fatos reais; se o vendedor perguntado não estiver na lista, diga que não há dado dele nesse período, NUNCA invente valor) ===\n${lines.join("\n")}`;
    } catch { return ""; }
  }

  /**
   * "O QUE COSTUMA FUNCIONAR" (ADR-142 Fatia 3, generalizada): a eficácia APRENDIDA
   * por tipo de ação, de TODOS os domínios (genéricos + varejo). Cada desfecho que
   * o dono registrou (funcionou/sem efeito/piorou) ajusta a eficácia do tipo; aqui
   * o Diretor passa a saber, com base no HISTÓRICO do próprio negócio, quais ações
   * costumam resolver — para priorizar o que funciona. Fatos, nunca invente número.
   */
  static learnedEffectiveness(orgId: string): any[] {
    const rows: any[] = [];
    try { for (const r of PatternMemoryService.allTypeStats(orgId)) rows.push({ ...r }); } catch { /* noop */ }
    try { for (const r of RetailPatternMemoryService.allTypeStats(orgId)) rows.push({ domain: "retail_ops", ...r }); } catch { /* noop */ }
    return rows
      .filter((r) => Number(r.acted) > 0)
      .map((r) => ({
        domain: r.domain, patternType: r.pattern_type,
        acted: Number(r.acted), worked: Number(r.worked), noEffect: Number(r.no_effect), backfired: Number(r.backfired),
        netImpact: Number(r.net_impact) || 0, effectiveness: Number(r.effectiveness) || 0,
        recommendedAction: ImpactPrioritizationService.actionFor(r.pattern_type).label,
      }))
      .sort((a, b) => (b.effectiveness - a.effectiveness) || (b.acted - a.acted));
  }

  static learnedEffectivenessBlock(orgId: string): string {
    try {
      const items = this.learnedEffectiveness(orgId);
      if (!items.length) return "";
      const lines = items.slice(0, 12).map((it) =>
        `- [${domainLabel(it.domain)}] ${it.recommendedAction}: eficácia ${Math.round(it.effectiveness * 100)}% em ${it.acted} ação(ões) — funcionou ${it.worked}, sem efeito ${it.noEffect}, piorou ${it.backfired}`);
      return `\n\n=== O QUE COSTUMA FUNCIONAR (eficácia aprendida por tipo de ação; use p/ priorizar o que resolve; fatos) ===\n${lines.join("\n")}`;
    } catch { return ""; }
  }

  /**
   * PRIORIDADES DO NEGÓCIO (ADR-136): o Pareto dos sinais ABERTOS de TODOS os
   * domínios (finanças, produção, compras, pessoas, varejo, estoque, vendas…)
   * ranqueado por impacto — não só varejo. O Diretor narra e sugere a partir dos
   * fatos do ledger de sinais; NUNCA inventa número.
   */
  static businessSignalsBlock(orgId: string, opts: { canSeeMoney?: boolean } = {}): string {
    try {
      const money = opts.canSeeMoney !== false;
      const pri = ImpactPrioritizationService.prioritize(orgId, { globalLimit: 8 }).global;
      if (!pri.length) return "";
      const lines = pri.map((p: any) => {
        let imp = "";
        if (p.impact && Number(p.impact.amount) > 0) {
          // Impacto em R$ só quando o usuário pode ver dinheiro (§73/CA-04); o
          // fato e a ação seguem visíveis, e impactos não-monetários (un) também.
          if (p.impact.unit === "BRL") imp = money ? ` (impacto R$ ${p.impact.amount})` : "";
          else if (p.impact.unit === "units") imp = ` (impacto ${p.impact.amount} un)`;
          else imp = ` (impacto ${p.impact.amount})`;
        }
        const view = p.presentation;
        return `- [${view.domainLabel}] ${view.title}${imp}. ${view.meaning} Próximo passo: ${view.actionLabel}.`;
      });
      return `\n\n=== PRIORIDADES DO NEGÓCIO (Pareto dos sinais abertos de todos os domínios; fatos, não invente número) ===\n${lines.join("\n")}`;
    } catch { return ""; }
  }

  /**
   * Padrões APRENDIDOS da(s) loja(s) (ADR-142 Fatia 2), sob a flag
   * `retail_pattern_memory`. Só os `validated` (confiança calculada por regra de
   * recorrência) entram — o Diretor passa a "conhecer" a loja. Desligada por
   * padrão. NUNCA vira ação automática (IA sugere, humano decide).
   */
  static retailPatternsBlock(orgId: string): string {
    try {
      if (!RetailPatternMemoryService.isEnabled(orgId)) return "";
      const patterns = RetailPatternMemoryService.list(orgId, { status: "validated" });
      if (!patterns.length) return "";
      const lines = patterns.slice(0, 12).map((p: any) => `- [${presentSignal({signalType:p.pattern_type,domain:"retail_ops"}).title}] ${plainSignalText(p.description || "")} (confiança ${Math.round(Number(p.confidence) * 100)}%, visto ${p.occurrences}x)`);
      return `\n\n=== PADRÕES APRENDIDOS DA LOJA (recorrência determinística; use como contexto, não invente número) ===\n${lines.join("\n")}`;
    } catch { return ""; }
  }

  /**
   * Responde uma pergunta do gestor usando o panorama real do negócio.
   *
   * `opts.canSeeMoney` (RF-04 / CA-04 / INV-11): projeção por usuário. Quando o
   * chamador resolve que o usuário NÃO pode ver dinheiro (§73), o panorama é
   * redigido (financeiro/metas/comissão/plano/impacto R$ saem) ANTES de ir ao
   * LLM — pergunta aberta deixa de ser um contorno do gate de dinheiro. Default
   * (undefined) = mostra tudo (0-regressão para as rotas owner/admin já gated).
   */
  static async ask(orgId: string, question: string, opts: { canSeeMoney?: boolean; userId?: string } = {}): Promise<string> {
    const q = String(question || "").trim();
    if (!q) return "Faça uma pergunta sobre o seu negócio (ex.: \"por que minhas vendas caíram?\").";
    const raw = await this.computeAnswer(orgId, q, opts);
    if (raw === null) return "Não consegui analisar agora. Tente novamente em instantes.";
    const answer = plainSignalText(raw);
    // Persiste a Q&A no RAG do perfil (opt-in falatu_rag_enabled, só com userId).
    // Best-effort: memória NUNCA derruba a resposta ao usuário.
    if (opts.userId) {
      try {
        const { DiretorMemoryService } = await import("./DiretorMemoryService.js");
        DiretorMemoryService.remember(orgId, opts.userId, { question: q, answer });
      } catch (e) {
        console.error("[DiretorIA] Falha ao memorizar Q&A no RAG (best-effort):", e);
      }
    }
    return answer;
  }

  /** Computa a resposta (ferramenta aterrada → panorama). null = falha do LLM. */
  private static async computeAnswer(orgId: string, q: string, opts: { canSeeMoney?: boolean }): Promise<string | null> {
    // F2 (Diretor IA com ferramentas): pergunta de CONSULTA tenta primeiro o
    // roteador de ferramentas aterradas — número vem do sistema, não da
    // memória do modelo. Sem ferramenta que responda → segue o fluxo do
    // panorama abaixo, idêntico ao de sempre (RN-DIR-7, 0-regressão).
    // Import dinâmico: convenção nº 11 (Router→llm→AIOrchestrator→este arquivo).
    try {
      const { ExecutiveQueryRouterService } = await import("./ExecutiveQueryRouterService.js");
      const routed = await ExecutiveQueryRouterService.answer(orgId, q, { canSeeMoney: opts.canSeeMoney });
      if (routed) return routed;
    } catch (e) {
      console.error("[DiretorIA] Roteador de ferramentas falhou (fallback panorama):", e);
    }
    const panorama = this.buildPanorama(orgId, { canSeeMoney: opts.canSeeMoney });
    const prompt = `${this.GUARDRAILS}

PANORAMA DO NEGÓCIO (dados reais, últimos 30 dias salvo indicação):
${panorama}

PERGUNTA DO GESTOR:
"${q}"

Sua resposta (com números do panorama + ações priorizadas):`;
    try {
      return plainSignalText((await chat(prompt, { temperature: 0.3 })).trim());
    } catch (e) {
      console.error("[DiretorIA] Falha ao responder:", e);
      return null;
    }
  }

  /**
   * Plano de Ação 30/60/90 da auditoria do RIC. Recebe o relatório montado pelo
   * RevenueAuditService e narra ações priorizadas em 3 horizontes:
   * - 30d (quick wins): liga/ajusta o que já existe no ZappFlow.
   * - 60d (estrutural): processo + cadências + ofertas direcionadas.
   * - 90d (estratégico): mudança de modelo (precificação, mix, segmentação).
   * Retorna texto estruturado — sem inventar número, citando o que o relatório
   * mostrou.
   */
  static async auditPlan(orgId: string): Promise<string> {
    const report = RevenueAuditService.build(orgId, "month");
    const summary = report.sections.map(s => `• ${s.title}: ${s.headline}`).join("\n");
    const prompt = `${this.GUARDRAILS}

RELATÓRIO DE AUDITORIA (Revenue Intelligence — 30 dias):
IQR ${report.headline.iqr}/100. Driver mais fraco: ${report.headline.weakestDriver}.
Potencial em risco: R$ ${report.headline.estimatedLoss.toFixed(2)} (recuperável R$ ${report.headline.recoverable.toFixed(2)}).
Receita já recuperada pelos fluxos do ZappFlow: R$ ${report.headline.recovered.toFixed(2)}.

DESTAQUES POR SEÇÃO:
${summary}

Gere o PLANO DE AÇÃO 30 / 60 / 90 dias EM 3 BLOCOS, cada um com:
- 30 DIAS — Quick wins. Ações que ligam ou afinam o que já existe (cadências, lembrete de PIX, recuperação de carrinho, follow-up de orçamento). MÁX 5 ações.
- 60 DIAS — Estruturais. Mudanças de processo (ofertas direcionadas a segmentos, ajuste de SLA, reativação de inativos). MÁX 4 ações.
- 90 DIAS — Estratégicas. Mexem no modelo (precificação, mix de produto, segmentação fina, integrações). MÁX 3 ações.

Para cada ação, escreva 1 linha começando com um verbo de comando e, quando fizer sentido, cite o número da auditoria que justifica (ex.: "porque IQR de Comercial está em 66, com X orçamentos parados"). NÃO invente números — use só os que aparecem acima.`;
    try {
      return plainSignalText((await chat(prompt, { temperature: 0.3 })).trim());
    } catch (e) {
      console.error("[DiretorIA] Falha no plano 30/60/90:", e);
      return "Não consegui gerar o plano agora. Tente novamente em instantes.";
    }
  }

  /**
   * Coordenador IA (Execution Intelligence) — assessora o COLABORADOR a entregar
   * uma tarefa: passos práticos + um roteiro de abordagem quando houver cliente.
   * Foco e baixo custo: usa só a tarefa + nome/segmento da empresa (sem o
   * panorama financeiro inteiro, que é coisa do Diretor).
   */
  static async taskAssist(orgId: string, task: { title: string; description?: string; contactName?: string; refLabel?: string }): Promise<string> {
    const title = String(task?.title || "").trim();
    if (!title) return "Sem tarefa para orientar.";
    let biz: any = {};
    try { biz = db.prepare("SELECT business_name, vertical FROM organization_settings WHERE organization_id = ?").get(orgId) || {}; } catch { biz = {}; }
    const ctx = [
      biz?.business_name ? `Empresa: ${biz.business_name}.` : "",
      biz?.vertical ? `Segmento: ${biz.vertical}.` : "",
      task.contactName ? `Cliente envolvido: ${task.contactName}.` : "",
      task.refLabel ? `Referência: ${task.refLabel}.` : "",
    ].filter(Boolean).join(" ");
    const prompt = `Você é o COORDENADOR IA — ajuda os colaboradores da empresa a executar tarefas com produtividade. Seja prático, direto e gentil.
${ctx}

TAREFA:
Título: ${title}
${task.description ? `Detalhes: ${task.description}` : ""}

Oriente o colaborador a entregar esta tarefa:
1. Um CHECKLIST objetivo (3 a 6 passos, em ordem).
2. Se a tarefa envolve falar com um cliente, um ROTEIRO curto de mensagem/abordagem (tom acolhedor, pronto para enviar).
3. Um lembrete final de 1 linha (o que NÃO esquecer).
Seja conciso. Não invente dados que você não tem.`;
    try {
      return (await chat(prompt, { temperature: 0.4 })).trim();
    } catch (e) {
      console.error("[CoordenadorIA] Falha ao assessorar tarefa:", e);
      return "Não consegui gerar a orientação agora. Tente novamente em instantes.";
    }
  }

  /** Briefing diário: o que vai bem, o que preocupa e as ações do dia. */
  static async briefing(orgId: string): Promise<string> {
    const panorama = this.buildPanorama(orgId);
    const prompt = `${this.GUARDRAILS}

PANORAMA DO NEGÓCIO (dados reais):
${panorama}

Gere o BRIEFING DE HOJE em 3 blocos curtos, com base SOMENTE no panorama:
1. ✅ O que está indo bem (1-3 pontos com número).
2. ⚠️ O que merece atenção (1-3 pontos com número).
3. 🎯 Ações prioritárias de hoje (até 5, objetivas).
Não invente nada; se faltar dado, indique.`;
    try {
      return plainSignalText((await chat(prompt, { temperature: 0.3 })).trim());
    } catch (e) {
      console.error("[DiretorIA] Falha no briefing:", e);
      return "Não consegui gerar o briefing agora.";
    }
  }
}
