import { ExecutiveBusinessSnapshotService, type ExecutiveSnapshot } from "./ExecutiveBusinessSnapshotService.js";

import { ExecutiveRetailWeeklyService } from "./ExecutiveRetailWeeklyService.js";

import { ExecutiveSellerEvidenceService } from "./ExecutiveSellerEvidenceService.js";

import { ExecutiveCommissionEvidenceService } from "./ExecutiveCommissionEvidenceService.js";

import { ExecutiveStockEvidenceService } from "./ExecutiveStockEvidenceService.js";

import { ExecutiveCustomerEvidenceService } from "./ExecutiveCustomerEvidenceService.js";

import {interventionDeclaredLearning,interventionWeeklyEvidence} from "./ExecutiveInterventionReportEvidence.js";
import {readInterventionOutcomeSummary} from "./ExecutiveInterventionOutcomeSummary.js";
import { diagnoseOwnerReport } from "./ExecutiveOwnerDiagnosisService.js";

const pillars = ["commercial", "operations", "finance"] as const;

/** Read-only owner report. Snapshot metrics retain their original measurement window.
 * Never label current-state metrics as weekly totals. No delivery or scheduling here.
 * Caller MUST authorize owner and derive orgId from authenticated context.
 */
export function composeExecutiveOwnerReport(snapshot: ExecutiveSnapshot) {
  const sections = pillars.map(key => {
    const p = snapshot.pillars[key];
    const indicators = p.indicators.map(i => ({
      metricKey: i.metricKey ?? null, label: typeof i.label === "string" ? i.label : null, unit: i.unit ?? null,
      value: i.availability === "available" && i.basis !== "unknown" && !i.redacted && typeof i.value === "number" && Number.isFinite(i.value) ? i.value : null,
      basis: i.basis ?? "unknown", availability: i.availability ?? "unavailable",
      evidence: i.source ?? null,
    }));
    return { pillar: key, health: p.health, indicators, goals: p.goals,
      exceptions: p.exceptions, recommendations: p.priorities,
      missingIndicators: indicators.filter(i => i.value === null).length };
  });
  return {
    schemaVersion: 1, organization: snapshot.organization,
    generatedAt: snapshot.generatedAt, referenceMonth: snapshot.period.month,
    reportKind: "current_snapshot" as const,
    limitations: [
      "Indicadores usam a janela original de cada fonte; não representam necessariamente os últimos sete dias.",
      "Ausência de sinais não comprova ausência de problemas; fontes podem estar incompletas.",
      "Indicadores semanais por loja estão no bloco retailWeekly; conciliação completa ainda depende da cobertura das fontes.",
      "Recomendações são propostas para validação humana, não ações executadas.",
    ],
    sections,
    attention: snapshot.attention,
    missingIndicators: sections.reduce((n, s) => n + s.missingIndicators, 0),
  };
}

export class ExecutiveOwnerReportService {
  static read(orgId: string) {
    if (!orgId || !orgId.trim()) throw new Error("Organization required");
    const report = composeExecutiveOwnerReport(ExecutiveBusinessSnapshotService.read(orgId, { includeMoney: true }));
    const now = new Date();
    const evidence = { retailWeekly: ExecutiveRetailWeeklyService.read(orgId, now), sellerEvidence: ExecutiveSellerEvidenceService.read(orgId, now), commissionEvidence: ExecutiveCommissionEvidenceService.read(orgId, now), stockEvidence: ExecutiveStockEvidenceService.read(orgId, now), customerEvidence: ExecutiveCustomerEvidenceService.read(orgId, now) };
    const diagnosis=diagnoseOwnerReport(evidence);
    return {...report,...evidence,diagnosis,interventionOutcomes:readInterventionOutcomeSummary(orgId),
      interventionWeek:interventionWeeklyEvidence(orgId,evidence.retailWeekly.periods.current),
      interventionLearning:interventionDeclaredLearning(orgId,diagnosis.findings)};
  }
}
