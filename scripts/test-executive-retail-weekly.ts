import assert from "node:assert/strict";
import { completedWeeks, summarizeStoreWeek } from "../src/server/ExecutiveRetailWeeklyService.js";

assert.deepEqual(completedWeeks(new Date("2026-12-07T02:59:59Z")), {
  current: { start: "2026-11-23", end: "2026-11-29" },
  previous: { start: "2026-11-16", end: "2026-11-22" },
});
assert.deepEqual(completedWeeks(new Date("2026-12-07T03:00:00Z")).current, {start:"2026-11-30",end:"2026-12-06"});
const c = [
  {date:"2026-11-30",folha:100,caixa:120,counted:100,status:"approved"},
  {date:"2026-12-01",folha:0,caixa:150,counted:0,status:"approved"},
  {date:"2026-12-02",folha:80,caixa:80,counted:80,status:"rejected"},
];
const q = [{date:"2026-11-30",amount:200},{date:"2026-12-01",amount:200},{date:"2026-12-03",amount:200}];
const r = summarizeStoreWeek(c,q,"folha");
assert.equal(r.recordedSales,100);
assert.equal(r.recordedQuota,600);
assert.equal(r.missingOfficial,3);
assert.equal(r.pairedAttainmentPercent,50);
assert.equal(r.divergenceDays,1);
assert.equal(summarizeStoreWeek([],[],"folha").recordedSales,null);
assert.equal(summarizeStoreWeek([c[0],c[0]],q,"folha").ambiguousDays,1);
assert.equal(summarizeStoreWeek([ {...c[0],caixa:0} ],q,"system").fallbackDays,1);
console.log("executive-retail-weekly: checks passed");
