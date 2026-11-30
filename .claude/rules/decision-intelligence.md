---
paths:
  - "src/server/DecisionEngine*"
  - "src/server/Decision*Service*"
  - "src/server/EvidencePackage*"
  - "src/server/ImpactPrioritization*"
  - "src/server/VerticalIntelligence*"
  - "src/server/Research*"
  - "src/server/researchAnonymize*"
  - "src/server/routes/decisionIntelligence*"
  - "src/server/ExternalResearchProvider*"
  - "src/features/NicheIntelligence*"
  - "scripts/test-decision-intelligence*"
---

## Decision Intelligence — consolidação transversal (fechado 2026-08-08)

Origem: PRD "ZapFlow Decision Intelligence Fabric 2.0". A Fase 0 (análise comparativa, `docs/decision-intelligence/ANALISE-COMPARATIVA-PRD-vs-REPO.md`) provou que ~85% já existia — então a consolidação é **aditiva sobre ADR-135 (Snapshot/Evidence) + ADR-136 (Decision & Action Ledger) + ADR-152 (Runtime)**, **sem** abrir módulo/motor paralelo e **sem** duplicar alertas/tarefas/scheduler/memória. Plano e status em `docs/decision-intelligence/PLANO-E-FATIAS.md`.

**Fatias entregues (todas determinísticas — rodam em CI sem chave de IA):**

- **DI-1** — Classificação de impacto **L0–L4** + perfil de análise (roteador de profundidade) em `ImpactPrioritizationService.levelFor` (aditivo, campos extras no Pareto); **Evidence Package v1** (`EvidencePackageService`) — embrulha o Snapshot V2 num pacote cacheável (`evidence_packages`, opt-in `evidence_layer_enabled`) com freshness/confidence/sources.
- **DI-2** — `DecisionEngine.analyze({ mode })`: **Pre-Mortem / Red Team / Advocate como MODOS** (não agentes, não motor novo — PRD §13/§37), + banda de cenários (`DecisionSimulatorService.scenarios`) + `decision_risks`/`DecisionRiskService` (riscos previstos publicam em `business_signals`, convenção nº 12). Síntese **advisória** — o gate real segue no RBAC/`ApprovalPolicyService` (RN §35).
- **DI-3** — `DecisionMetricsService`: loop fechado com **valor protegido** (PRD §36), acurácia de previsão, materialização de risco, aceitação de recomendações e cache hit-rate (`evidence_cache_events`) — tudo **derivado por query** (RN-004).
- **DI-4 (External Intelligence, ADR-156)** — inteligência de vertical **compartilhada e anonimizada**. Duas camadas fisicamente separadas: `vertical_intelligence` (COMPARTILHADA, **sem `organization_id`**, só pesquisa do mundo externo) vs `organization_contextualization` (POR-ORG, isolada). Escrita **só pelo admin master** (D5); tenant é **read-only** (`ResearchBrokerService`, nunca chama provider). Filtro de anonimização (`researchAnonymize`) barra PII/id de tenant antes de gravar. Provider **manual** (`runManual` — admin cola; `ExternalResearchProvider` fica pronto p/ web-search futuro). Orçamento de pesquisa de **plataforma** (`ResearchBudgetService`, `research_usage_log`). Lembrete **semanal** (`VerticalIntelligenceReminderService` no Scheduler → `business_signals`, nunca roda pesquisa sozinho).
- **UI** — sem inflar o menu do lojista (PRD §31): painel master **"Inteligência de Nicho"** (`NicheIntelligenceView`), card **"Valor protegido"** na Central de Saúde e aba **"Analisar decisão"** no Diretor IA (`ExecutiveView`).

**Guardrails duros (RN-156, no header dos services + testados):** camada compartilhada carrega **zero** dado por-org/pessoal; query externa deriva só de `(vertical, topic, region, timeframe)`; provider só no miss + opt-in + budget + L3+; ADR-156 supersede a ADR-079 D4 **apenas** para inteligência externa de mercado (`prospect_learning_memory` segue por-tenant).

**Rotas:** `/api/decision-intelligence/*` (evidence, priorities, analyze, risks, metrics, vertical-intelligence[/manual/run], external-evidence, research-budget, research-refresh-due). Testes: `scripts/test-decision-intelligence-*.ts` (di1..di4-reminder).
