import db from "./db.js";
import {completedWeeks,readRetailWeekForStore} from "./ExecutiveRetailWeeklyService.js";
import {officialSaleSourceOf} from "./RetailSalesPolicy.js";
import {evaluateInterventionMeasurement} from "./ExecutiveInterventionMeasurement.js";
import type {Measurement} from "./ExecutiveInterventionMeasurementStore.js";
const day=86400000;
const storeExists=()=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executive_intervention_quota_baselines'").get();
type Baseline={storeId:string;target:number;salesSource:"folha"|"system";before:{start:string;end:string;value:number|null;coveredDays:number}};
export function readQuotaBaseline(org:string,mission:string,assigned:string):Baseline|null{
 if(!storeExists())return null;
 const row=db.prepare("SELECT snapshot FROM executive_intervention_quota_baselines WHERE organization_id=? AND mission_id=? AND assigned_at=?").get(org,mission,assigned) as {snapshot:string}|undefined;
 return row?JSON.parse(row.snapshot) as Baseline:null;
}
const quotaValue=(r:ReturnType<typeof readRetailWeekForStore>,p:{start:string;end:string})=>({
 ...p,value:r.pairedAttainmentPercent,coveredDays:r.pairedDays
});
export function freezeQuotaBaseline(org:string,mission:string,assigned:string,storeId:string,target:unknown){
 if(typeof target!=="number"||!Number.isFinite(target)||target<=0||target>1000)throw Error("INVALID_QUOTA_BASELINE");
 const p=completedWeeks(new Date(assigned)).current,salesSource=officialSaleSourceOf(org);
 const window=readRetailWeekForStore(org,storeId,p,salesSource,true);
 // Legacy fallback does not certify which amount covered an otherwise missing day.
 const before=quotaValue(window,p);
 if(before.coveredDays!==7||before.value===null||window.fallbackDays||window.ambiguousDays)throw Error("QUOTA_BASELINE_INCOMPLETE");
 const row:Baseline={storeId,target,salesSource,before};
 db.exec(`CREATE TABLE IF NOT EXISTS executive_intervention_quota_baselines(
  organization_id TEXT NOT NULL,mission_id TEXT NOT NULL,assigned_at TEXT NOT NULL,snapshot TEXT NOT NULL,
  PRIMARY KEY(organization_id,mission_id,assigned_at))`);
 db.prepare("INSERT INTO executive_intervention_quota_baselines VALUES(?,?,?,?)").run(org,mission,assigned,JSON.stringify(row));
}
export function evaluateOfficialQuota(org:string,baseline:Baseline,started:string,monday:unknown,now=new Date()):Measurement{
 if(typeof monday!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(monday))throw Error("MEASUREMENT_INVALID");
 const stamp=Date.parse(monday+"T00:00:00Z");
 if(!Number.isFinite(stamp)||new Date(stamp).toISOString().slice(0,10)!==monday||new Date(stamp).getUTCDay()!==1)throw Error("MEASUREMENT_INVALID");
 const p={start:monday,end:new Date(stamp+6*day).toISOString().slice(0,10)};
 const currentSource=officialSaleSourceOf(org);
 const raw=readRetailWeekForStore(org,baseline.storeId,p,currentSource,true);
 const sourceMismatch=currentSource!==baseline.salesSource||raw.fallbackDays>0||raw.ambiguousDays>0;
 const after=quotaValue(raw,p);
 if(sourceMismatch)after.value=null;
 const comparable=evaluateInterventionMeasurement({metric:"paired_quota_percent",before:baseline.before,after,source:baseline.salesSource==="folha"?"Fechamento gerencial (folha) e cotas":"Vendas do sistema e cotas",limitations:sourceMismatch?"A política de fonte mudou, houve fallback ou duplicidade.":"Compara apenas semanas civis completas com sete dias pareados; não comprova causalidade."},started,now);
 return {...comparable,kind:"official_quota_comparison",target:baseline.target,
  targetReached:comparable.quality==="comparable"&&after.value!==null?after.value>=baseline.target:null};
}
