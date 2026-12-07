import React,{useState,useRef,useEffect} from 'react';
import {apiFetch,currentOrgId} from '@/src/lib/api';
import {Button} from '@/src/components/ui/button';
import {ExecutiveMeasurementFields,emptyMeasurement,measurementComplete,measurementPayload} from './ExecutiveMeasurementFields';
import type {readDelivery,DeliveryKind} from '@/src/server/ExecutiveInterventionDeliveryRead';
type Data=NonNullable<ReturnType<typeof readDelivery>>;
const labels:Record<string,string>={not_submitted:'Em execução — sem entrega',submitted:'Aguardando validação',correction_requested:'Correção solicitada',validated:'Entrega validada',impact_assessed:'Resultado avaliado'};
export function ExecutiveDeliveryCycle({orgId,missionId,assignedAt,startedAt,data,owner,enabled,quotaBaseline=null,evidenceEnabled=false,allowed,onUpdated}:{orgId:string;missionId:string;assignedAt:string;startedAt:string;data:Data;owner:boolean;enabled:boolean;quotaBaseline?:{target:number;before:{start:string;end:string;value:number|null}}|null;evidenceEnabled?:boolean;allowed:()=>boolean;onUpdated:()=>void}){
 const [choice,setChoice]=useState<DeliveryKind|null>(null),[note,setNote]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [quotaPeriod,setQuotaPeriod]=useState('');
 const [measure,setMeasure]=useState(false),[draft,setDraft]=useState(emptyMeasurement);
 const [files,setFiles]=useState<File[]>([]),[fileError,setFileError]=useState('');
 const req=useRef<AbortController|null>(null);
 useEffect(()=>{setChoice(null);setNote('');setConfirmed(false);setMeasure(false);setQuotaPeriod('');setDraft(emptyMeasurement());setFiles([]);setFileError('');setBusy(false);setError('');return()=>{req.current?.abort();req.current=null;};},[orgId,missionId,assignedAt,startedAt,data.sequence]);
 const options:DeliveryKind[]=owner?(data.state==='submitted'?['validated','correction_requested']:data.state==='validated'?['impact_assessed']:[]):['not_submitted','correction_requested'].includes(data.state)?['submitted']:[];
 const endpoint=(owner?'/api/executive/owner-interventions/':'/api/my-interventions/')+encodeURIComponent(missionId);
 async function downloadEvidence(id:string,name:string){
  if(!allowed()||currentOrgId()!==orgId)return;
  try{
   const r=await apiFetch(endpoint+'/evidence/'+encodeURIComponent(id),{cache:'no-store'});
   if(!r.ok)throw Error('Evidência indisponível.');
   const file=await r.blob();
   if(!allowed()||currentOrgId()!==orgId)return;
   const url=URL.createObjectURL(file),a=document.createElement('a');
   a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch{if(allowed())setError('Não foi possível baixar a evidência.');}
 }
 async function send(){
  if(!enabled||!allowed()||currentOrgId()!==orgId||req.current||!choice||!options.includes(choice)||!confirmed||note.trim().length<10||note.length>2000||!!fileError||(choice==='impact_assessed'&&measure&&!measurementComplete(draft)))return;
  const c=new AbortController();req.current=c;setBusy(true);setError('');
  try{
   const payload=JSON.stringify({kind:choice,note,confirm:true,assignedAt,startedAt,expectedSequence:data.sequence,requestId:crypto.randomUUID(),...(choice==='impact_assessed'&&quotaPeriod?{quotaPeriod}:choice==='impact_assessed'&&measure?{measurement:measurementPayload(draft)}:{})});
   const multipart=!owner&&choice==='submitted'&&files.length>0;
   const form=new FormData();
   if(multipart){form.append('delivery',payload);files.forEach(f=>form.append('evidence',f));}
   const r=await apiFetch(endpoint+(multipart?'/delivery-with-evidence':'/delivery'),{method:'POST',cache:'no-store',signal:c.signal,
    ...(multipart?{body:form}:{headers:{'Content-Type':'application/json'},body:payload})});
   if(!r.ok){const problem=await r.json().catch(()=>null);throw Error(typeof problem?.error==='string'?problem.error:'Registro não confirmado. Atualize os dados antes de repetir.');}
   const result=await r.json();
   if(result.delivery?.sequence!==data.sequence+1||result.delivery?.state!==choice)throw Error('Resposta inesperada. Atualize a consulta.');
   if(!c.signal.aborted&&allowed()&&currentOrgId()===orgId)onUpdated();
  }catch(e){if(!c.signal.aborted&&allowed())setError(e instanceof Error?e.message:'Falha de registro.');}
  finally{if(req.current===c){req.current=null;setBusy(false);setConfirmed(false);}}
 }
 if(!allowed()||currentOrgId()!==orgId)return null;
 return <section className="rounded border border-zinc-700 p-3 space-y-2"><h5 className="font-semibold text-sm">Entrega e avaliação</h5><p className="text-sm">{labels[data.state]||'Estado indisponível'}</p>
 {owner&&data.measurement&&<div className="text-sm border border-zinc-700 rounded p-2">
 <strong>{data.measurement.kind==='official_quota_comparison'?'Comparação com a linha de base do ZapFlow':'Comparação retrospectiva declarada'}</strong><p>{({improved:'Melhorou',worsened:'Piorou',stable:'Estável',not_comparable:'Não comparável',insufficient_data:'Dados insuficientes'} as Record<string,string>)[data.measurement.result]}</p>
 <p>Antes: {data.measurement.before.value??'sem dado'} · Depois: {data.measurement.after.value??'sem dado'} · Variação: {data.measurement.delta??'indisponível'} {data.measurement.delta!==null?data.measurement.deltaUnit:''}</p>
 <p>Fonte: {data.measurement.source}. Sem atribuição causal.</p>
 {data.measurement.target!==undefined&&<p>Meta: {data.measurement.target}% · {data.measurement.targetReached===null?'Sem base comparável':data.measurement.targetReached?'Atingida':'Não atingida'}</p>}
 {data.measurement.limitations&&<p>Limitações: {data.measurement.limitations}</p>}
 </div>}
 {data.truncated&&<p className="text-xs text-amber-300">Últimos 100 eventos.</p>}
 {data.history.map(e=><div key={e.sequence} className="border-l border-zinc-600 pl-2 text-sm"><strong>{labels[e.kind]}</strong><p className="text-xs text-zinc-400">{new Date(e.recordedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}</p><p className="whitespace-pre-wrap break-words">{e.note}</p>{e.attachments?.map(f=><Button key={f.id} size="sm" variant="outline" onClick={()=>{void downloadEvidence(f.id,f.name);}}>Baixar {f.name}</Button>)}</div>)}
 {enabled&&options.length>0&&<><label className="block text-sm">Ação<select className="block w-full rounded border border-zinc-600 bg-zinc-900 p-2" value={choice??''} disabled={busy} onChange={e=>{setChoice((e.target.value||null) as DeliveryKind|null);setConfirmed(false);}}><option value="">Selecione</option>{options.map(k=><option key={k} value={k}>{k==='submitted'?'Apresentar entrega e evidências':k==='validated'?'Validar entrega':k==='correction_requested'?'Solicitar correção':'Registrar avaliação qualitativa do resultado'}</option>)}</select></label>
 {choice&&<><label className="block text-sm">{choice==='submitted'?'Descreva o trabalho e as evidências verificáveis':choice==='impact_assessed'?'Descreva resultados observados, fontes e limitações':'Fundamente a decisão'}<textarea className="block w-full rounded border border-zinc-600 bg-zinc-900 p-2" value={note} maxLength={2000} disabled={busy} onChange={e=>{setNote(e.target.value);setConfirmed(false);}}/></label><p className="text-xs text-zinc-400">Não inclua dados pessoais, credenciais ou informações de clientes. Texto declarado não é verificação automática de evidência.</p>{!owner&&evidenceEnabled&&choice==='submitted'&&<div className="space-y-1">
 <label className="block text-sm">Evidências opcionais (até 2, de 1 MiB cada)<input type="file" multiple accept=".pdf,.jpg,.jpeg,.png" disabled={busy} className="block w-full" onChange={(e:React.ChangeEvent<HTMLInputElement>)=>{const selected=Array.from<File>(e.currentTarget.files??[]);setConfirmed(false);setFiles([]);if(selected.length>2||selected.some(f=>f.size>1024*1024)){setFileError('Envie até dois arquivos de 1 MiB cada.');return;}setFileError('');setFiles(selected);}}/></label>
 {files.length>0&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>{setFiles([]);setConfirmed(false);}}>Remover seleção</Button>}
 {fileError&&<p role="alert" className="text-xs text-red-300">{fileError}</p>}</div>}
 {owner&&choice==='impact_assessed'&&quotaBaseline&&<label className="block text-sm">Segunda-feira da semana posterior para comparar (opcional)
 <input type="date" className="block rounded border border-zinc-600 bg-zinc-900 p-2" disabled={busy} value={quotaPeriod} onChange={e=>{setQuotaPeriod(e.target.value);setMeasure(false);setConfirmed(false);}}/>
 <span className="block text-xs text-zinc-400">Linha de base: {quotaBaseline.before.start} a {quotaBaseline.before.end} ({quotaBaseline.before.value}%). Meta: {quotaBaseline.target}%.</span></label>}
 {owner&&choice==='impact_assessed'&&!quotaPeriod&&<><label className="flex gap-2 text-sm"><input type="checkbox" checked={measure} disabled={busy} onChange={e=>{setMeasure(e.target.checked);setConfirmed(false);}}/>Incluir comparação quantitativa declarada</label>{measure&&<ExecutiveMeasurementFields draft={draft} disabled={busy} onChange={d=>{setDraft(d);setConfirmed(false);}}/>}</>}<label className="flex gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>Confirmo este registro.</label><Button disabled={busy||!confirmed||note.trim().length<10||!!fileError||(choice==='impact_assessed'&&measure&&!measurementComplete(draft))} onClick={()=>{void send();}}>{busy?'Registrando...':'Registrar'}</Button></>}</>}
 {error&&<p role="alert" className="text-sm text-red-300">{error}</p>}
 </section>;
}
