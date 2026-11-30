---
paths:
  - "src/server/Clinic*"
  - "src/server/routes/clinic*"
  - "src/features/Clinic*"
  - "src/features/clinic/**"
  - "scripts/test-clinic*"
---

## ADR-145 — CLÍNICA JORNADA DE TRATAMENTO (fechado 2026-08-01)

Cliente: clínica multiespecialidade com salas compartilhadas, terapia em grupo, ciclos renováveis de 10 sessões, alta pelo médico, guia emitida pela recepção. Antes da ADR-145 o cliente operava com gambiarras (`force=true` pra grupo, "esquecer" paciente pra fingir alta, recadastrar pra outra especialidade). Depois da ADR-145 tudo é primeira classe.

**5 fases entregues em 15 fatias / 15 PRs / 0 breaking changes:**

- **Fase 1 — Fundação normalizada** (F35–F36): `clinic_specialties` + N:N `clinic_professional_specialties` + `clinic_care_episodes` longitudinal com unique parcial (1 episódio ativo por paciente/especialidade).
- **Fase 2 — Ciclos + PIN** (F37–F40): aditivos em `appointments` (care_episode_id, treatment_cycle_id, specialty_id, schedule_session_id); `clinic_treatment_cycles` renováveis com **saldo derivado por query (RN-004, nunca contador mutável)**; alta com PIN do médico (RN-007, reusa Fase 28); métricas + fila operacional.
- **Fase 3 — Grupo primeira classe** (F41–F43): `clinic_schedule_sessions`; RN-006 (5 pacientes em grupo = 1 ocupação do profissional, não 5); portal do paciente sem vazar outros participantes (RN-013 §3).
- **Fase 4 — Guia da recepção** (F44–F46): `clinical_guides` polimorfo (3 tipos: TISS + encaminhamento + pedido médico) com numeração série própria + snapshot canônico Fase 29 + PDF por tipo + envio HMAC + LGPD + integração bidirecional guide↔cycle (RN-005 §8: ciclo pending_authorization até guia emitida).
- **Fase 5 — IA operacional** (F47–F48): `ClinicScheduleSessionService.availability` (sugere 3 horários do MESMO profissional); `ClinicRenewalTaskService` publica sinais no `business_signals`; `ClinicGuideService.draft` pré-preenche rascunho de guia com o que existe e marca `missing:true` no que falta.

**Guardrails RN-014 duros** (documentados no header dos services + testados):

A IA operacional **nunca**:
- Sugere outro profissional (RN-003 profissional fixo).
- Renova ciclo (recepção decide + humano confirma).
- Dá alta (RN-007, alta é do médico com PIN).
- Emite guia sem PIN (F44/46).
- Inventa TUSS, carteirinha, `authorizationNumber` ou `validUntil` (F48).
- Herda `referralReason` de encaminhamento anterior (motivo é sempre novo).
- Fabrica lista de itens em pedido médico (F48).

**Retrocompatibilidade 100%** — appointments legados sem episódio/ciclo/sessão continuam operando como consulta avulsa. Migração puramente aditiva.

**Números:** 6 tabelas novas + 6 aditivos + 7 services novos + ~35 rotas + 13 scripts de teste (todos PASS 100% na CI matrix).
