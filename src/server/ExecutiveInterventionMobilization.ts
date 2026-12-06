/** Descriptive timing only; no SLA, ranking, working-hours assumption or causal claim. */
export type MobilizationItem={
 approved:boolean;approvedAt:string|null;acknowledgedAt:string|null;startedAt:string|null;
 needsReview:boolean;closed:boolean;approvalConsistent:boolean;scopeAuthorized:boolean;
 responsible:{id:string|null;name:string|null;active:boolean}|null;
 scope:{kind:"network"|"store"|"unknown";storeId:string|null;storeName:string|null};
};
function stats(values:number[]){
 const sorted=[...values].sort((a,b)=>a-b),n=sorted.length;
 return {samples:n,meanMinutes:n?sorted.reduce((s,v)=>s+v,0)/n/60000:null,
 medianMinutes:n?(sorted[Math.floor((n-1)/2)]+sorted[Math.ceil((n-1)/2)])/2/60000:null};
}
function stamp(value:string|null,now:number){
 if(!value)return null;
 const t=Date.parse(value);
 return Number.isFinite(t)&&t<=now?t:null;
}
export function summarizeMobilization(items:MobilizationItem[],now:number){
 const received:number[]=[],mobilized:number[]=[],total:number[]=[];
 let approved=0,excludedReview=0,invalidChronology=0,awaitingReceipt=0,awaitingStart=0,closedIncomplete=0;
 for(const i of items){
  if(!i.approved)continue;
  approved++;
  if(i.needsReview||!i.approvalConsistent||!i.scopeAuthorized||!i.responsible?.active){excludedReview++;continue;}
  const a=stamp(i.approvedAt,now),r=stamp(i.acknowledgedAt,now),s=stamp(i.startedAt,now);
  if(a===null||(i.acknowledgedAt!==null&&(r===null||r<a))||(i.startedAt!==null&&(s===null||r===null||s<r))){invalidChronology++;continue;}
  if(r!==null)received.push(r-a);
  if(r!==null&&s!==null){mobilized.push(s-r);total.push(s-a);}
  else if(i.closed)closedIncomplete++;
  else if(r===null)awaitingReceipt++;
  else awaitingStart++;
 }
 return {approved,excludedReview,invalidChronology,awaitingReceipt,awaitingStart,closedIncomplete,
  receipt:stats(received),mobilization:stats(mobilized),totalResponse:stats(total)};
}
export function buildMobilization(items:MobilizationItem[],generatedAt:string,truncated:boolean){
 const now=Date.parse(generatedAt);
 const scopeGroups=new Map<string,{label:string;items:MobilizationItem[]}>();
 const people=new Map<string,{label:string;items:MobilizationItem[]}>();
 function add(groups:Map<string,{label:string;items:MobilizationItem[]}>,key:string,label:string,i:MobilizationItem){
  const group=groups.get(key)??{label,items:[]};group.items.push(i);groups.set(key,group);
 }
 for(const i of items){
  if(!i.approved)continue;
  const scope=i.scope;
  const key=scope.kind==="store"&&scope.storeId?"store:"+scope.storeId:scope.kind==="network"?"network":"unknown";
  add(scopeGroups,key,key==="network"?"Rede (escopo geral)":key==="unknown"?"Escopo não comprovado":scope.storeName||"Unidade indisponível",i);
  if(i.responsible?.id)add(people,i.responsible.id,i.responsible.name||"Usuário sem nome",i);
 }
 const project=(groups:Map<string,{label:string;items:MobilizationItem[]}>)=>Array.from(groups.entries()).map(([id,g])=>({id,label:g.label,...summarizeMobilization(g.items,now)})).sort((a,b)=>a.label.localeCompare(b.label,"pt-BR")||a.id.localeCompare(b.id));
 return {generatedAt,truncated,company:summarizeMobilization(items,now),byScope:project(scopeGroups),byResponsible:project(people),
 limitations:["Últimas 500 vinculações consultadas, sem recorte semanal; apenas aprovações listadas.","Intervalos corridos entre declarações registradas, não horas trabalhadas. Médias e medianas incluem somente pares válidos; ausência não vale zero.","Registros com revisão de autorização/contrato ou cronologia inválida são excluídos das medidas; históricos encerrados completos permanecem elegíveis.","Sem ranking, SLA ou inferência sobre comprometimento ou produtividade."]};
}
