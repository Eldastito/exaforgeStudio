import React from 'react';
import {interventionMetrics} from '@/src/server/ExecutiveInterventionMeasurement';
type WindowDraft={start:string;end:string;value:string;coveredDays:string};
const windowDraft=():WindowDraft=>({start:'',end:'',value:'',coveredDays:''});
export type MeasurementDraft={metric:keyof typeof interventionMetrics;source:string;limitations:string;before:WindowDraft;after:WindowDraft};
export const emptyMeasurement=():MeasurementDraft=>({metric:'closing_discrepancy_days',source:'',limitations:'',before:windowDraft(),after:windowDraft()});
export const measurementComplete=(d:MeasurementDraft)=>d.source.trim().length>=3&&[d.before,d.after].every(w=>!!(w.start&&w.end&&w.coveredDays));
export const measurementPayload=(d:MeasurementDraft)=>({
 ...d,
 ...Object.fromEntries((['before','after'] as const).map(k=>[k,{...d[k],value:d[k].value===''?null:Number(d[k].value),coveredDays:Number(d[k].coveredDays)}])),
});
const control='block w-full rounded border border-zinc-600 bg-zinc-900 p-2';
export function ExecutiveMeasurementFields({draft,disabled,onChange}:{draft:MeasurementDraft;disabled:boolean;onChange:(d:MeasurementDraft)=>void}){
 return <fieldset disabled={disabled} className="space-y-2 rounded border border-zinc-700 p-2">
  <legend className="text-sm font-semibold">Comparação antes e depois</legend>
  <p className="text-xs text-zinc-400">Declaração retrospectiva do proprietário para o mesmo escopo e critério. Use períodos já encerrados. Deixe o valor vazio quando não houver dado.</p>
  <label className="block text-sm">Indicador<select className={control} value={draft.metric} onChange={e=>onChange({...draft,metric:e.target.value as MeasurementDraft['metric']})}>{Object.entries(interventionMetrics).map(([k,v])=><option key={k} value={k}>{v.label}</option>)}</select></label>
  {(['before','after'] as const).map(k=>{
   const w=draft[k],patch=(key:keyof WindowDraft,value:string)=>onChange({...draft,[k]:{...w,[key]:value}});
   return <fieldset key={k} className="grid gap-2 sm:grid-cols-2">
    <legend className="text-sm font-medium">{k==='before'?'Antes do início':'Depois do início'}</legend>
    <label className="text-xs">Data inicial<input type="date" className={control} value={w.start} onChange={e=>patch('start',e.target.value)}/></label>
    <label className="text-xs">Data final<input type="date" className={control} value={w.end} onChange={e=>patch('end',e.target.value)}/></label>
    <label className="text-xs">Valor ({interventionMetrics[draft.metric].unit})<input type="number" min={0} step={draft.metric==='closing_discrepancy_days'?1:0.01} className={control} value={w.value} onChange={e=>patch('value',e.target.value)}/></label>
    <label className="text-xs">Dias cobertos<input type="number" min={0} max={92} step={1} className={control} value={w.coveredDays} onChange={e=>patch('coveredDays',e.target.value)}/></label>
   </fieldset>;
  })}
  <label className="block text-sm">Fonte consultada<input className={control} maxLength={200} value={draft.source} onChange={e=>onChange({...draft,source:e.target.value})}/></label>
  <label className="block text-sm">Limitações da leitura<input className={control} maxLength={500} value={draft.limitations} onChange={e=>onChange({...draft,limitations:e.target.value})}/></label>
 </fieldset>;
}
