import React,{useEffect,useRef,useState} from 'react';
import {apiFetch,currentOrgId} from '@/src/lib/api';
import {Button} from '@/src/components/ui/button';
import {ExecutiveDeliveryCycle} from './ExecutiveDeliveryCycle';
import {AssignedInterventionProgress} from './ExecutiveInterventionProgress';
import type {ExecutiveAssignedInterventionService as Assigned} from '@/src/server/ExecutiveAssignedInterventionService';

type Snapshot=ReturnType<typeof Assigned.list>&{evidenceEnabled?:boolean};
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
 const [detail,setDetail]=useState<Item|null>(null);
 const [detailError,setDetailError]=useState('');
 const [confirmed,setConfirmed]=useState<string|null>(null);
 const [startConfirmed,setStartConfirmed]=useState<string|null>(null);
 const [sending,setSending]=useState<string|null>(null);
 const [receiptMessage,setReceiptMessage]=useState('');
 const [receiptError,setReceiptError]=useState('');
 const request=useRef<AbortController|null>(null);
 const valid=()=>!!orgId&&currentOrgId()===orgId&&sessionKey()===session;
 useEffect(()=>{
  const c=new AbortController();
  setSnapshot(null);setLoadedSession('');setError('');setConfirmed(null);setStartConfirmed(null);setBusy(true);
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
 useEffect(()=>{
  setSelected(null);setConfirmed(null);setStartConfirmed(null);setSending(null);setReceiptMessage('');setReceiptError('');
  return()=>{request.current?.abort();request.current=null;};
 },[orgId,session]);
 useEffect(()=>{
  setDetail(null);setDetailError('');
  if(!selected||!valid())return;
  const c=new AbortController();
  apiFetch(endpoint+'/'+encodeURIComponent(selected),{cache:'no-store',signal:c.signal}).then(async r=>{
   if(!r.ok)throw Error('Não foi possível consultar as entregas.');
   const item=await r.json() as Item;
   if(valid()&&!c.signal.aborted&&item.missionId===selected)setDetail(item);
  }).catch(()=>{if(valid()&&!c.signal.aborted)setDetailError('Histórico de entregas indisponível.');});
  return ()=>c.abort();
 },[selected,orgId,session,refreshVersion]);
 async function acknowledge(i:Item){
  if(!valid()||busy||request.current||i.closed||i.acknowledgedAt||confirmed!==i.missionId)return;
  const c=new AbortController();request.current=c;
  setSending(i.missionId);setConfirmed(null);setReceiptError('');setReceiptMessage('');
  try{
   const r=await apiFetch(endpoint+'/'+encodeURIComponent(i.missionId)+'/acknowledge',{method:'POST',cache:'no-store',signal:c.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmReceipt:true,assignedAt:i.assignedAt})});
   if(!r.ok)throw Error('Não foi possível confirmar o recebimento. Confira a atribuição atual.');
   const result=await r.json();
   if(!valid()||c.signal.aborted)return;
   if(result.missionId!==i.missionId||result.assignedAt!==i.assignedAt||typeof result.acknowledgedAt!=='string'||!Number.isFinite(Date.parse(result.acknowledgedAt)))throw Error('Registro não confirmado. Consulte novamente antes de repetir.');
   setReceiptMessage('Recebimento registrado. Isso não confirma início nem conclusão da atividade.');
  }catch(e){if(valid()&&!c.signal.aborted)setReceiptError(e instanceof Error?e.message:'Confirmação indisponível.');}
  finally{
   if(request.current===c){request.current=null;if(valid()&&!c.signal.aborted){setSending(null);setRefreshVersion(n=>n+1);}}
  }
 }
 async function startExecution(i:Item){
  if(!valid()||busy||request.current||i.closed||!i.acknowledgedAt||i.startedAt||i.missionStatus!=='ready'||startConfirmed!==i.missionId)return;
  const c=new AbortController();request.current=c;
  setSending(i.missionId);setStartConfirmed(null);setReceiptError('');setReceiptMessage('');
  try{
   const r=await apiFetch(endpoint+'/'+encodeURIComponent(i.missionId)+'/start',{method:'POST',cache:'no-store',signal:c.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmStart:true,assignedAt:i.assignedAt})});
   if(!r.ok)throw Error('Não foi possível registrar o início. Confira a atribuição atual.');
   const result=await r.json();
   if(!valid()||c.signal.aborted)return;
   if(result.missionId!==i.missionId||result.assignedAt!==i.assignedAt||result.acknowledgedAt!==i.acknowledgedAt||typeof result.startedAt!=='string'||!Number.isFinite(Date.parse(result.startedAt))||Date.parse(result.startedAt)<Date.parse(i.acknowledgedAt))throw Error('Início não confirmado. Consulte novamente antes de repetir.');
   setReceiptMessage('Início declarado e registrado. O trabalho realizado ainda precisa ser documentado.');
  }catch(e){if(valid()&&!c.signal.aborted)setReceiptError(e instanceof Error?e.message:'Registro indisponível.');}
  finally{if(request.current===c){request.current=null;if(valid()&&!c.signal.aborted){setSending(null);setRefreshVersion(n=>n+1);}}}
 }
 if(!valid())return null;
 const data=loadedSession===session?snapshot:null;
 const items=data?.items??[];
 const filtered=items.filter(i=>filter==='all'||(filter==='closed'?i.closed:!i.closed)).sort((a,b)=>Number(a.closed)-Number(b.closed)||a.deadline.localeCompare(b.deadline)||a.missionId.localeCompare(b.missionId));
 const scopeName=(i:Item)=>i.scope.kind==='network'?'Rede':i.scope.storeName||'Unidade';
 return <section className="p-4 md:p-6 space-y-4 max-w-5xl mx-auto">
 <div className="flex justify-between gap-3 flex-wrap items-center"><div><h2 className="text-xl font-semibold">Minhas Intervenções</h2><p className="text-sm text-zinc-400">Atribuições formalmente destinadas a você.</p></div><Button variant="outline" disabled={busy} onClick={()=>setRefreshVersion(n=>n+1)}>{busy?'Consultando...':'Atualizar'}</Button></div>
 <p className="text-xs text-zinc-400">Confirme a ciência após consultar a descrição. Declare o início somente quando começar a atividade. A declaração não comprova trabalho realizado.</p>
 {receiptMessage&&<p role="status" className="text-sm text-emerald-300">{receiptMessage}</p>}
 {receiptError&&<p role="alert" className="text-sm text-red-300">{receiptError}</p>}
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
 <p className="text-sm">Prazo original: {formatDate(i.deadline)}</p>
 <p className="text-xs text-zinc-400">Atribuída em {new Date(i.assignedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}</p>
 <p className={i.acknowledgedAt?'text-sm text-emerald-300':'text-sm text-zinc-400'}>{i.acknowledgedAt?'Recebimento confirmado em '+new Date(i.acknowledgedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}):i.closed?'Sem confirmação registrada':'Aguardando confirmação de recebimento'}</p>
 <p className={i.startedAt?'text-sm text-emerald-300':'text-sm text-zinc-400'}>{i.startedAt?'Início declarado em '+new Date(i.startedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}):i.closed?'Sem início declarado registrado':!i.acknowledgedAt?'Início depende da confirmação de recebimento':'Sem início declarado'}</p>
 {i.progress?.blocked&&<p className="text-sm text-amber-300">Impedimento declarado — consulte a atividade.</p>}
 <Button size="sm" variant="outline" aria-expanded={selected===i.missionId} onClick={()=>{setConfirmed(null);setStartConfirmed(null);setSelected(selected===i.missionId?null:i.missionId);}}>{selected===i.missionId?'Ocultar detalhes':'Consultar atividade'}</Button>
 {selected===i.missionId&&<div className="space-y-2 border-t border-zinc-700 pt-2"><p className="text-sm whitespace-pre-wrap">{i.description||'Descrição não informada.'}</p><strong className="text-sm">Critério de sucesso</strong><p className="text-sm whitespace-pre-wrap">{i.successCriterion||'Critério não informado.'}</p><p className="text-xs text-zinc-400">A situação registrada não comprova a execução ou o impacto empresarial.</p>{!i.closed&&!i.acknowledgedAt&&<div className="space-y-2"><label className="flex gap-2 text-sm"><input type="checkbox" checked={confirmed===i.missionId} disabled={busy||!!sending} onChange={e=>setConfirmed(e.target.checked?i.missionId:null)}/>Declaro ciência da atividade e do prazo.</label><Button disabled={busy||!!sending||confirmed!==i.missionId} onClick={()=>{void acknowledge(i);}}>{sending===i.missionId?'Registrando...':'Confirmar recebimento'}</Button></div>}{!i.closed&&i.acknowledgedAt&&!i.startedAt&&i.missionStatus==='ready'&&<div className="space-y-2"><label className="flex gap-2 text-sm"><input type="checkbox" checked={startConfirmed===i.missionId} disabled={busy||!!sending} onChange={e=>setStartConfirmed(e.target.checked?i.missionId:null)}/>Declaro que estou iniciando a atividade.</label><Button disabled={busy||!!sending||startConfirmed!==i.missionId} onClick={()=>{void startExecution(i);}}>{sending===i.missionId?'Registrando...':'Iniciar execução'}</Button></div>}{i.startedAt&&<AssignedInterventionProgress orgId={orgId} missionId={i.missionId} assignedAt={i.assignedAt} startedAt={i.startedAt} allowed={valid} onUpdated={()=>setRefreshVersion(n=>n+1)}/>}
 {detailError&&<p role="alert" className="text-sm text-red-300">{detailError}</p>}
 {orgId&&detail?.missionId===i.missionId&&detail.assignedAt===i.assignedAt&&detail.startedAt&&detail.delivery&&
 <ExecutiveDeliveryCycle orgId={orgId} missionId={i.missionId} assignedAt={detail.assignedAt} startedAt={detail.startedAt} data={detail.delivery}
 owner={false} enabled={!detail.closed&&detail.missionStatus==='ready'&&!!detail.progress&&!detail.progress.blocked}
 evidenceEnabled={data.evidenceEnabled===true} allowed={valid} onUpdated={()=>{setRefreshVersion(n=>n+1);}}/>}</div>}
 </article>)}
 <details className="text-xs text-zinc-400"><summary>Limitações da consulta</summary>{data.limitations.map((l,i)=><p key={i}>{l}</p>)}</details>
 </>}
 </section>;
}
