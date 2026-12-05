import React,{useEffect,useState} from 'react';
import {apiFetch,currentOrgId} from '@/src/lib/api';
import {Button} from '@/src/components/ui/button';
import type {ExecutiveAssignedInterventionService as Assigned} from '@/src/server/ExecutiveAssignedInterventionService';

type Snapshot=ReturnType<typeof Assigned.list>;
type Item=Snapshot['items'][number];
const endpoint='/api/my-interventions';
const formatDate=(s:string)=>s.split('-').reverse().join('/');
function sessionKey(){
 try{return (localStorage.getItem('zappflow_token')||'')+'|'+(localStorage.getItem('zappflow_user')||'');}
 catch{return '';}
}
export function MyInterventionsView(){
 const orgId=currentOrgId();
 const session=sessionKey();
 const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
 const [loadedSession,setLoadedSession]=useState('');
 const [filter,setFilter]=useState('open');
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const [refreshVersion,setRefreshVersion]=useState(0);
 const [selected,setSelected]=useState<string|null>(null);
 const valid=()=>!!orgId&&currentOrgId()===orgId&&sessionKey()===session;
 useEffect(()=>{
  const c=new AbortController();
  setSnapshot(null);setLoadedSession('');setError('');setSelected(null);setBusy(true);
  if(!valid()){setBusy(false);return ()=>c.abort();}
  async function load(){
   try{
    const r=await apiFetch(endpoint,{cache:'no-store',signal:c.signal});
    if(!r.ok)throw Error(r.status===403?'Área indisponível para sua empresa ou sessão.':'Não foi possível consultar suas intervenções.');
    const d=await r.json() as Snapshot;
    if(!Array.isArray(d.items)||!Array.isArray(d.limitations)||typeof d.missionLayerEnabled!=='boolean')throw Error('Resposta inválida.');
    if(valid()&&!c.signal.aborted){setSnapshot(d);setLoadedSession(session);}
   }catch(e){if(valid()&&!c.signal.aborted){setSnapshot(null);setError(e instanceof Error?e.message:'Consulta indisponível.');}}
   finally{if(!c.signal.aborted&&valid())setBusy(false);}
  }
  void load();
  // Refresh on return to the tab so revoked assignments disappear on next read.
  const visible=()=>{if(document.visibilityState==='visible')setRefreshVersion(n=>n+1);};
  document.addEventListener('visibilitychange',visible);
  return()=>{c.abort();document.removeEventListener('visibilitychange',visible);};
 },[orgId,session,refreshVersion]);
 if(!valid())return null;
 const data=loadedSession===session?snapshot:null;
 const items=data?.items??[];
 const filtered=items.filter(i=>filter==='all'||(filter==='closed'?i.closed:!i.closed)).sort((a,b)=>Number(a.closed)-Number(b.closed)||a.deadline.localeCompare(b.deadline)||a.missionId.localeCompare(b.missionId));
 const scopeName=(i:Item)=>i.scope.kind==='network'?'Rede':i.scope.storeName||'Unidade';
 return <section className="p-4 md:p-6 space-y-4 max-w-5xl mx-auto">
 <div className="flex justify-between gap-3 flex-wrap items-center"><div><h2 className="text-xl font-semibold">Minhas Intervenções</h2><p className="text-sm text-zinc-400">Atribuições formalmente destinadas a você.</p></div><Button variant="outline" disabled={busy} onClick={()=>setRefreshVersion(n=>n+1)}>{busy?'Consultando...':'Atualizar'}</Button></div>
 <p className="text-xs text-zinc-400">Área individual de consulta. A confirmação de recebimento e o registro da execução ainda não estão disponíveis.</p>
 {error&&<p role="alert" className="rounded border border-red-900 p-3 text-sm text-red-300">{error}</p>}
 {busy&&<p role="status" className="text-sm text-zinc-400">Consultando suas atribuições...</p>}
 {data&&<>
 {!data.missionLayerEnabled&&<p className="text-sm text-amber-300">Módulo de missões desativado nesta empresa.</p>}
 {data.truncated&&<p role="alert" className="text-sm text-amber-300">Consulta parcial: até 500 atribuições verificadas.</p>}
 <div className="grid grid-cols-3 gap-2">{[['Consultadas',items.length],['Não encerradas',items.filter(i=>!i.closed).length],['Encerradas',items.filter(i=>i.closed).length]].map(([label,n])=><div key={label} className="rounded-lg border border-zinc-700 p-3"><p className="text-xs text-zinc-400">{label}</p><p className="text-xl font-semibold">{n}</p></div>)}</div>
 <label className="block text-sm">Situação<select className="block w-full rounded border border-zinc-700 bg-zinc-900 p-2" value={filter} onChange={e=>{setFilter(e.target.value);setSelected(null);}}><option value="open">Não encerradas</option><option value="closed">Encerradas</option><option value="all">Todas</option></select></label>
 {!filtered.length&&<p className="text-sm text-zinc-400">Nenhuma intervenção autorizada corresponde ao filtro.</p>}
 {filtered.map(i=><article key={i.missionId} className="rounded-xl border border-zinc-700 bg-zinc-900 p-4 space-y-2">
 <div className="flex items-start justify-between gap-2 flex-wrap"><strong>{i.title}</strong><span className="text-xs text-zinc-400">{i.closed?'Encerrada — resultado não comprovado':i.humanStatus}</span></div>
 <p className="text-sm">Escopo: {scopeName(i)}</p>
 <p className="text-sm">Prazo: {formatDate(i.deadline)}</p>
 <p className="text-xs text-zinc-400">Atribuída em {new Date(i.assignedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}</p>
 <Button size="sm" variant="outline" aria-expanded={selected===i.missionId} onClick={()=>setSelected(selected===i.missionId?null:i.missionId)}>{selected===i.missionId?'Ocultar detalhes':'Consultar atividade'}</Button>
 {selected===i.missionId&&<div className="space-y-2 border-t border-zinc-700 pt-2"><p className="text-sm whitespace-pre-wrap">{i.description||'Descrição não informada.'}</p><strong className="text-sm">Critério de sucesso</strong><p className="text-sm whitespace-pre-wrap">{i.successCriterion||'Critério não informado.'}</p><p className="text-xs text-zinc-400">A situação registrada não comprova a execução ou o impacto empresarial.</p></div>}
 </article>)}
 <details className="text-xs text-zinc-400"><summary>Limitações da consulta</summary>{data.limitations.map((l,i)=><p key={i}>{l}</p>)}</details>
 </>}
 </section>;
}
