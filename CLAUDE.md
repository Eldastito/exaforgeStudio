# ExaforgeStudio — Contexto pra sessões Claude Code

Repositório monolítico (frontend React + backend Node/Express + SQLite via `better-sqlite3`) que roda 15+ módulos verticais isolados por `organization_id`.

## Como o trabalho é organizado

- **ADRs** em `docs/adr/ADR-XXX-*.md` — cada módulo grande tem um ADR próprio. Toda decisão arquitetural relevante vive lá (nunca no código nem em wiki externa).
- **Fatias** — unidade de PR. Cada ADR é fatiado em N incrementos numerados (Fatia 1..N). Cada fatia = 1 PR draft → CI verde → merge → next fatia. Testes por fatia em `scripts/test-*.ts` (rodam via `npm run test:<nome>`), matrix em `.github/workflows/ci.yml`.
- **Serviços** em `src/server/*Service.ts` — 1 arquivo por domínio, `static` methods, `orgId` sempre 1º arg (tenant isolation obrigatório).
- **Rotas** em `src/server/routes/*.ts` — Express, com `AuthRequest` + `requireRole` + `actor(req)`.
- **DB** em `src/server/db.ts` — CREATE-then-ALTER estrito (aditivos no fim; nunca reorderar). Colunas opt-in em `organization_settings`.

## Módulos (resumo — detalhe em `docs/STATUS-MODULOS.md`)

O histórico fatia por fatia de cada módulo saiu daqui (era ~120 KB carregados em toda sessão) e foi, sem cortes, para **`docs/STATUS-MODULOS.md`**. **Antes de mexer num módulo, leia a linha dele lá e o ADR dele.** Regras que só valem para uma área carregam sozinhas, por caminho, de `.claude/rules/` (Clínica Jornada, Decision Intelligence).

| ADR | Módulo | Status | Runbook |
| --- | --- | --- | --- |
| ADR-080 | Clínica base (agenda, prontuário, docs, LGPD, PIN, snapshot, retenção, relatório) | em produção (33 fatias) | — |
| ADR-145 | Clínica: Jornada de Tratamento multiespecialidade | FECHADO (F34–48) · regra `.claude/rules/clinica-jornada.md` | `clinic-jornada-golive.md` |
| ADR-144 | Escola — conector família + resumo diário | em produção | — |
| ADR-136 | Decision-Action Ledger (`business_signals`) | em produção | — |
| ADR-136/156 | Decision Intelligence (consolidação transversal) | FECHADO · regra `.claude/rules/decision-intelligence.md` | — |
| ADR-161 | Radar Empresarial | FECHADO (F1–F12) | `radar-operacao.md` |
| ADR-162 | Customer Recovery & Reputation (PRD 5) | FECHADO (F0–F14) | `reputation-operacao.md` |
| ADR-163 | Invisible UX & Zero-Training (PRD 6) | FECHADO (F0–F16) | `ux-operacao.md` |
| ADR-164 | Platform Trust, Reliability & Capacity (PRD 7) | FECHADO (F0–F14 + ambiente) | `platform-operacao.md` |
| ADR-165 | Closed Loop & Outcome Assurance (PRD 8) | FECHADO (F0–F13) | `outcome-assurance-operacao.md` |
| ADR-166 | Enterprise Learning & External Intelligence (PRD 9) | FECHADO (F0–F14) | `learning-operacao.md` |
| ADR-167 | Social Intelligence & Commercial Proof (PRD 10) | FECHADO (F0–F18) | `social-intelligence-operacao.md` |
| ADR-168 | Content & Growth Intelligence Loop (PRD 11) | FECHADO (F0–F18) | `growth-operacao.md` |
| Vertical Petshop | Petshop / Veterinário (loja + clínica vet + banho & tosa) | em produção (F1–F9) | — |
| ADR-180 | Agenda Federada (identidade do profissional) | FECHADO (F0–F10) | `agenda-federada-operacao.md` |
| ADR-199 | ZapFlow Grupo (multi-org, 1 login N operações) | FECHADO atrás de `FEATURE_ORG_GROUPS` | `org-groups-operacao.md` |
| ADR-132 | Sinais finos | em produção | — |
| ADR-081 | Conectores TISS | roadmap | — |
| ADR-151 | FalaTu — captura multimodal | núcleo fechado + F6 | — |
| ADR-160 | Onda A — Percepção & Contexto | FECHADO (F1–F10) | — |
| ADR-170..178 | Moda/TOULON v1.0 | em produção; Sicredi e base trabalhista aguardam terceiro | — |
| ADR-179 | Tutor de Ajuda & Treinamento | FECHADO (F0–F7) | `ajuda-operacao.md` |
| ADR-203 | Fase 2 — Arquitetura de Experiência | ENCERRADA com pendências (piloto não evidenciado, §7) | `fase2-experiencia-operacao.md` |
| ADR-204 | Fase 3 — Gestão Autônoma Progressiva | ENCERRADA com pendências (§28) | — |
| ADR-205 | Fase 4 — Gêmeo Digital e Planejamento | código F4.1–F4.14 em produção; piloto não rodou (§17) | — |
| ADR-206 | Fase 5 — Playbooks e Escala Multiempresa | ENCERRADA com pendências (§18) | — |
| ADR-207 | Commerce Growth Loop | EM ANDAMENTO (F1–F14) | `piloto-6a-bruno-checklist.md`, `video-operacao.md` |

Runbooks em `docs/runbook/`. ADRs em `docs/adr/`.

## Padrões que se repetem em todos os PRDs (não regredir)

- **Nada paralelo:** nunca crie 2º motor, scheduler, fila, policy, confirmação, tabela de alerta ou tela de credenciais. Reuse o que existe (registry, `business_signals`, `Scheduler.tick`, `JobQueueService`).
- **Recomendar ≠ executar:** efeito real passa por comando governado `DecisionAction → ApprovalPolicy → CommandExecutor → ConfirmationEngine`, nascendo `awaiting_approval`.
- **Honestidade de número:** null ≠ zero; nunca inventa dinheiro, lei, estoque ou vaga; `fact` e `estimate` nunca somados; DONE ≠ RESULTADO; PUBLICADO ≠ RESULTADO.
- **Determinístico antes de LLM** (roda em CI sem chave); dado externo é não confiável.
- **Dinheiro role-gated** (owner/admin); sinal para a operação carrega faixa qualitativa, não R$.
- **Opt-in por flag, aditivo e reversível;** shadow antes de autonomia.

## Convenções críticas (não regredir)

1. **Isolamento multi-tenant** — TODA query filtra `organization_id`. Toda função service recebe `orgId` como 1º arg. Cross-tenant é bug de segurança.
2. **CREATE-then-ALTER estrito em `db.ts`** — bug histórico das Fases L/T/U. Nunca reorderar; sempre append no fim.
3. **Snapshot canônico + `computeDocumentHash`** — docs emitidos (prescrição/atestado/recibo/guia) congelam snapshot (Fase 29); renomear paciente/negócio depois NÃO altera doc. Hash recursivo canonicaliza JSON.
4. **HMAC signed URLs** — segredo derivado `sha256(JWT_SECRET:{scope}_v1)`, TTL 15min, `timingSafeEqual`, basename-only, `X-Content-Type-Options: nosniff`. Padrão Fases K/18/33/45.
5. **PIN com lockout** — `verifyPin` reusa `timingSafeEqual` + 5 tentativas / 15min. Fase 28.
6. **LGPD** — `dados_sensiveis` (Art.11) pra leitura clínica + `comunicacoes` (Art.7) pra envio. `maskIdentifier` em audit metadata (Fase 32).
7. **Best-effort services** (deliveries, notifications) — nunca throw pro caller; dedup via unique index + try/catch `SQLITE_CONSTRAINT_UNIQUE`.
8. **Race conditions** — transação atômica com SELECT COUNT dentro da tx antes do INSERT (padrão AC-012 da Fatia 41).
9. **Retenção CFM 20 anos** — nunca `DELETE`. Cancelamento é UPDATE status='cancelled' (preserva histórico).
10. **Feature flags opt-in** — `organization_settings.{modulo}_{feature}_enabled INTEGER DEFAULT 0`.
11. **Import dinâmico** pra quebrar ciclos entre services: `import("./X.js").then(m => m.X.method(...))`.
12. **BusinessSignal** (ADR-136) — quando um detector precisa alertar a operação, publica em `business_signals` com `dedupe_key` — nunca cria tabela própria de "alertas".
13. **IP do cliente** — sempre `clientIp(req)` de `src/server/clientIp.ts`; NUNCA ler `X-Forwarded-For`/`req.ip` direto (o cabeçalho é do cliente e burla rate-limit/lockout). Proxies de confiança: `TRUSTED_PROXY_HOPS` (padrão 1). Guardado por `test:security-update-oct2026`; contexto em `docs/runbook/seguranca-atualizacao-2026-10.md`.

## Fluxo padrão de uma fatia

1. Ler ADR do módulo (`docs/adr/ADR-XXX.md`).
2. Implementar service em `src/server/`. Comentários em PT-BR no header explicando decisões e regras (RN-xxx).
3. Rota em `src/server/routes/`. `AuthRequest`, `requireRole` quando aplicável, `actor(req)` no audit.
4. Teste em `scripts/test-<nome>.ts` — sempre com `tmpDir` isolado, `check(name, ok)` helper, cobre happy path + edge cases + audit + isolamento multi-tenant.
5. Wiring: `package.json` scripts, `.github/workflows/ci.yml` matrix, atualizar seção "Status" do ADR marcando fatia como MERGED e a linha do módulo em `docs/STATUS-MODULOS.md` (no `CLAUDE.md`, só o resumo, se o status mudar).
6. `git commit` com corpo detalhado (a auditoria de features roda no `git log`), push, PR draft.
7. Subscribe PR + esperar CI verde + merge.
8. Reset --hard origin/main + próxima fatia.

## O que evitar

- Comentários que só descrevem o `WHAT` do código — só documente `WHY` não óbvio (invariante, workaround, restrição regulatória).
- Contador mutável no lugar de query derivada. Se surgir necessidade, reveja se é mesmo derivável (RN-004 sempre foi).
- Backward-compat "shims" quando dá pra só editar o código. Aditivo em DB é diferente — é obrigatório (compat com dados existentes).
- Colocar validação em ambos service + rota. Rota valida forma (schema); service valida invariante de negócio.
- Reusar `store_id` como `id`. Sempre `randomUUID()`.
