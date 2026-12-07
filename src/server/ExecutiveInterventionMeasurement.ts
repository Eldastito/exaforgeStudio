export const interventionMetrics={
 closing_discrepancy_days:{label:"Dias com divergência de fechamento",unit:"dias",direction:"lower"},
 paired_quota_percent:{label:"Atingimento de cota em dias pareados",unit:"%",direction:"higher"},
} as const;
type Metric=keyof typeof interventionMetrics;
type Window={start:string;end:string;value:number|null;coveredDays:number};
const day=86_400_000;
const localDay=(d:Date)=>new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(d);
function date(s:unknown){
 if(typeof s!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(s))throw Error("MEASUREMENT_INVALID");
 const x=Date.parse(s+"T00:00:00Z");
 if(!Number.isFinite(x)||new Date(x).toISOString().slice(0,10)!==s)throw Error("MEASUREMENT_INVALID");
 return x;
}
function period(value:unknown,metric:Metric,today:string){
 const v=value as Partial<Window>|null;
 if(!v||typeof v!=="object")throw Error("MEASUREMENT_INVALID");
 const days=(date(v.end)-date(v.start))/day+1;
 if(days<1||days>92||v.end!>=today||typeof v.coveredDays!=="number"||!Number.isInteger(v.coveredDays)||v.coveredDays<0||v.coveredDays>days)throw Error("MEASUREMENT_INVALID");
 if(v.value!==null&&(typeof v.value!=="number"||!Number.isFinite(v.value)||v.value<0||v.value>1e6||
  (metric==="closing_discrepancy_days"&&(!Number.isInteger(v.value)||v.value>v.coveredDays))))throw Error("MEASUREMENT_INVALID");
 return {start:v.start!,end:v.end!,value:v.value as number|null,coveredDays:v.coveredDays,days};
}
/** Versioned retrospective human declaration. No implicit zero or causal attribution. */
export function evaluateInterventionMeasurement(input:unknown,startedAt:string,now=new Date()){
 const v=input as {metric?:unknown;before?:unknown;after?:unknown;source?:unknown;limitations?:unknown}|null;
 if(!v||typeof v.metric!=="string"||!Object.prototype.hasOwnProperty.call(interventionMetrics,v.metric)||
 typeof v.source!=="string"||v.source.trim().length<3||v.source.length>200||
 (v.limitations!==undefined&&(typeof v.limitations!=="string"||v.limitations.length>500)))throw Error("MEASUREMENT_INVALID");
 const metric=v.metric as Metric;
 const def=interventionMetrics[metric];
 const today=localDay(now);
 const before=period(v.before,metric,today),after=period(v.after,metric,today);
 const start=localDay(new Date(startedAt));
 if(before.end>=start||after.start<start||before.end>=after.start)throw Error("MEASUREMENT_INVALID");
 const coverageComplete=before.coveredDays===before.days&&after.coveredDays===after.days;
 const comparable=before.days===after.days&&coverageComplete&&before.value!==null&&after.value!==null;
 const delta=comparable?Math.round((after.value!-before.value!)*10000)/10000:null;
 const quality=!coverageComplete||before.value===null||after.value===null?"insufficient_data":before.days!==after.days?"not_comparable":"comparable";
 const result=delta===null?quality:Math.abs(delta)<(metric==="paired_quota_percent"?0.01:1)?"stable":(def.direction==="higher"?delta>0:delta<0)?"improved":"worsened";
 return {version:1,kind:"retrospective_owner_declaration" as const,metric,unit:def.unit,direction:def.direction,before,after,
  quality,result,delta,deltaUnit:def.unit==="%"?"p.p.":def.unit,relativePercent:delta!==null&&def.unit!=="%"&&before.value!>0?Math.round(delta/before.value!*10000)/100:null,
  source:v.source.trim(),limitations:typeof v.limitations==="string"?v.limitations.trim():""};
}
