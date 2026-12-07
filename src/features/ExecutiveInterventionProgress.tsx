import React,{useEffect,useRef,useState} from 'react';
import {apiFetch,currentOrgId} from '@/src/lib/api';
import {Button} from '@/src/components/ui/button';
import {ExecutiveDeliveryCycle} from './ExecutiveDeliveryCycle';
import type {ExecutiveAssignedInterventionService as Assigned} from '@/src/server/ExecutiveAssignedInterventionService';
import type {ProgressKind} from '@/src/server/ExecutiveInterventionProgressService';
type Item=NonNullable<ReturnType<typeof Assigned.detail>>;
type Progress=Item['progress'];
const labels:Record<ProgressKind,string>={progress_reported:'Progresso informado',impediment_reported:'Impedimento informado',impediment_cleared:'Resolução declarada'};
const actions:Record<ProgressKind,string>={progress_reported:'Registrar progresso',impediment_reported:'Informar impedimento',impediment_cleared:'Declarar resolução'};
const fmt=(s:string)=>new Date(s).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'});
export function InterventionProgressHistory({progress}:{progress:Progress|undefined}){
 if(!progress)return <p className="text-xs text-amber-300">Histórico de progresso indisponível ou início não registrado.</p>;
 return <div className="space-y-2">
 <p className={progress.blocked?'text-sm text-amber-300':'text-sm text-zinc-300'}>{progress.blocked?'Última situação declarada: impedimento ativo':progress.sequence?'Sem impedimento ativo declarado':'Nenhuma atualização de progresso registrada'}</p>
 {progress.historyTruncated&&<p className="text-xs text-amber-300">Exibindo os últimos 100 eventos. Registros anteriores permanecem armazenados.</p>}
 {!!progress.history.length&&<ol className="border-l border-zinc-700 pl-3 space-y-2">{progress.history.map(e=><li key={e.sequence} className="text-sm"><strong>#{e.sequence} · {labels[e.kind]||'Evento desconhecido'}</strong><p className="text-xs text-zinc-400">{fmt(e.recordedAt)}</p>{e.note&&<p className="whitespace-pre-wrap break-words">{e.note}</p>}</li>)}</ol>}
 <p className="text-xs text-zinc-400">Declarações do responsável; não comprovam conclusão ou resultado.</p>
 </div>;
}
export function AssignedInterventionProgress({orgId,missionId,assignedAt,startedAt,evidenceEnabled=false,allowed,onUpdated}:{orgId:string;missionId:string;assignedAt:string;startedAt:string;evidenceEnabled?:boolean;allowed:()=>boolean;onUpdated:()=>void}){
 const [detail,setDetail]=useState<Item|null>(null);
 const [choice,setChoice]=useState<ProgressKind|null>(null);
 const [confirmed,setConfirmed]=useState(false);
 const [note,setNote]=useState("");
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [message,setMessage]=useState('');
 const [revision,setRevision]=useState(0);
 const request=useRef<AbortController|null>(null);
 const endpoint='/api/my-interventions/'+encodeURIComponent(missionId);
 const valid=()=>currentOrgId()===orgId&&allowed();
 useEffect(()=>{
  const c=new AbortController();setDetail(null);setChoice(null);setNote("");setConfirmed(false);setError('');
  async function load(){
   try{
    const r=await apiFetch(endpoint,{cache:'no-store',signal:c.signal});
    if(!r.ok)throw Error('Histórico indisponível.');
    const d=await r.json() as Item;
    if(d.missionId!==missionId||d.assignedAt!==assignedAt||d.startedAt!==startedAt||!d.progress||!Number.isSafeInteger(d.progress.sequence)||d.progress.sequence<0||!Array.isArray(d.progress.history)||typeof d.progress.blocked!=='boolean')throw Error('Atribuição ou histórico mudou. Atualize a consulta.');
    if(valid()&&!c.signal.aborted)setDetail(d);
   }catch(e){if(valid()&&!c.signal.aborted)setError(e instanceof Error?e.message:'Consulta indisponível.');}
  }
  if(valid())void load();
  return()=>c.abort();
 },[orgId,missionId,assignedAt,startedAt,revision]);
 useEffect(()=>()=>{request.current?.abort();request.current=null;},[orgId,missionId,assignedAt,startedAt]);
 async function record(){
  const p=detail?.progress;
  if(!valid()||request.current||busy||!detail||detail.closed||detail.missionStatus!=='ready'||!p||!choice||!confirmed||(p.blocked?choice!=='impediment_cleared':choice==='impediment_cleared'))return;
  const c=new AbortController();request.current=c;
  setBusy(true);setConfirmed(false);setError('');setMessage('');
  let saved=false;
  try{
   const requestId=crypto.randomUUID();
   const r=await apiFetch(endpoint+'/progress',{method:'POST',cache:'no-store',signal:c.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmUpdate:true,assignedAt,startedAt,requestId,expectedSequence:p.sequence,kind:choice,note})});
   if(!r.ok)throw Error('Atualização não confirmada. Consulte o histórico antes de repetir.');
   const result=await r.json();
   if(!valid()||c.signal.aborted)return;
   if(result.missionId!==missionId||result.assignedAt!==assignedAt||result.startedAt!==startedAt||result.event?.sequence!==p.sequence+1||result.event?.kind!==choice||result.event?.requestId!==requestId||!Number.isFinite(Date.parse(result.event?.recordedAt)))throw Error('Registro não confirmado. Consulte o histórico antes de repetir.');
   saved=true;setMessage('Atualização registrada.');
  }catch(e){if(valid()&&!c.signal.aborted)setError(e instanceof Error?e.message:'Registro indisponível.');}
  finally{if(request.current===c){request.current=null;if(valid()&&!c.signal.aborted){setBusy(false);setChoice(null);setConfirmed(false);setDetail(null);setRevision(n=>n+1);if(saved)onUpdated();}}}
 }
 if(!valid())return null;
 const p=detail?.progress;
 const options:ProgressKind[]=p?.blocked?['impediment_cleared']:['progress_reported','impediment_reported'];
 return <section className="rounded border border-zinc-700 p-3 space-y-2">
 <h4 className="text-sm font-semibold">Progresso e impedimentos</h4>
 {error&&<p role="alert" className="text-sm text-red-300">{error}</p>}
 {message&&<p role="status" className="text-sm text-emerald-300">{message}</p>}
 {!detail&&!error&&<p className="text-xs text-zinc-400">Consultando histórico...</p>}
 <Button size="sm" variant="outline" disabled={busy} onClick={()=>setRevision(n=>n+1)}>Atualizar histórico</Button>
 {detail&&p&&<><InterventionProgressHistory progress={p}/>{!detail.closed&&detail.missionStatus==='ready'&&!!detail.delivery&&['not_submitted','correction_requested'].includes(detail.delivery.state)&&<div className="space-y-2">
 <label className="block text-sm">Atualização<select className="block w-full rounded border border-zinc-700 bg-zinc-900 p-2" disabled={busy} value={choice??''} onChange={e=>{setChoice((e.target.value||null) as ProgressKind|null);setConfirmed(false);}}><option value="">Selecione</option>{options.map(k=><option key={k} value={k}>{actions[k]}</option>)}</select></label>
 {choice&&<label className="block text-sm">{choice==="impediment_reported"?"Descreva a dificuldade e o apoio necessário":"Descreva o avanço ou a resolução (opcional)"}<textarea className="block w-full rounded border border-zinc-700 bg-zinc-900 p-2" value={note} maxLength={2000} disabled={busy} onChange={e=>{setNote(e.target.value);setConfirmed(false);}}/><span className="text-xs text-zinc-400">Não inclua dados pessoais, senhas ou informações de clientes.</span></label>}
 {choice&&<label className="flex gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>Confirmo que esta declaração corresponde à situação atual.</label>}
 <Button disabled={busy||!choice||!confirmed} onClick={()=>{void record();}}>{busy?'Registrando...':choice?actions[choice]:'Registrar atualização'}</Button>
 </div>}{detail.delivery&&<ExecutiveDeliveryCycle orgId={orgId} missionId={missionId} assignedAt={assignedAt} startedAt={startedAt} data={detail.delivery} owner={false} evidenceEnabled={evidenceEnabled} enabled={!detail.closed&&detail.missionStatus==='ready'&&!p.blocked} allowed={valid} onUpdated={()=>{setRevision(n=>n+1);onUpdated();}}/>}</>}
 </section>;
}
