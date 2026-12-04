import assert from "node:assert/strict";
import { composeExecutiveOwnerReport } from "../src/server/ExecutiveOwnerReportService.js";
import type { ExecutiveSnapshot } from "../src/server/ExecutiveBusinessSnapshotService.js";

const pillar = (key: string, indicators: any[] = []) => ({
  pillar: key, health: "unknown", indicators, goals: [], exceptions: [], priorities: [],
});
const snapshot = {
  organization: { id: "test-org" }, period: { month: "2026-12" },
  generatedAt: "2026-12-03T12:00:00Z", vision: null, missions: null,
  attention: { total: 0, bySeverity: {} }, schemaVersion: 1,
  pillars: {
    commercial: pillar("commercial", [
      { metricKey: "zero", value: 0, availability: "available", basis: "fact", unit: "BRL" },
      { metricKey: "missing", value: null, availability: "unavailable", basis: "unknown" },
      { metricKey: "unknown", value: 100, availability: "available", basis: "unknown" },
      { metricKey: "invalid", value: Infinity, availability: "available", basis: "fact" },
      { metricKey: "redacted", value: 50, availability: "available", basis: "fact", redacted: true },
    ]),
    operations: pillar("operations"), finance: pillar("finance"),
  },
} as ExecutiveSnapshot;
const report = composeExecutiveOwnerReport(snapshot);
assert.equal(report.reportKind, "current_snapshot");
assert.equal(report.referenceMonth, "2026-12");
assert.equal(report.organization.id, "test-org");
assert.deepEqual(report.sections[0].indicators.map(i => i.value), [0, null, null, null, null]);
assert.equal(report.missingIndicators, 4);
assert.equal(report.sections[1].health, "unknown");
assert.equal(report.sections.length, 3);
assert.ok(report.limitations.some(s => s.includes("sete dias")));
console.log("executive-owner-report: checks passed");
