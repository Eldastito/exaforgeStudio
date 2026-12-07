import React,{useEffect,useState} from 'react';
import {apiFetch,currentOrgId} from '@/src/lib/api';
import {Button} from '@/src/components/ui/button';
import {ExecutiveDeliveryCycle} from './ExecutiveDeliveryCycle';
import {InterventionProgressHistory} from './ExecutiveInterventionProgress';
import type {ExecutiveOwnerInterventionGovernanceService as G} from '@/src/server/ExecutiveOwnerInterventionGovernanceService';
type Detail=NonNullable<ReturnType<typeof G.detail>>;
type People=ReturnType<typeof G.eligibleResponsibles>;
const base='/api/executive/owner-interventions';
export function ExecutiveOwnerApproval({orgId,missionId,allowed,onApproved}:{orgId:string;missionId:string;allowed:()=>boolean;onApproved:()=>void}){
 const [detail,setDetail]=useState<Detail|null>(null);
 const [people,setPeople]=useState<People|null>(null);
 const [responsibleId,setResponsibleId]=useState('');
 const [deadline,setDeadline]=useState(''),[quotaTarget,setQuotaTarget]=useState('');
 const [confirmed,setConfirmed]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [message,setMessage]=useState('');
 const valid=()=>currentOrgId()===orgId&&allowed();
 const endpoint=base+'/'+encodeURIComponent(missionId);
 async function load(signal?:AbortSignal){
  const [a,b]=await Promise.all([apiFetch(endpoint+'/governance',{cache:'no-store',signal}),apiFetch(endpoint+'/responsibles',{cache:'no-store',signal})]);
  if(!a.ok||!b.ok)throw Error('Não foi possível consultar a governança.');
  const d=await a.json() as Detail,p=await b.json() as People;
  if(!d.mission||d.mission.id!==missionId||!Array.isArray(p.items)||!p.scope||!['unknown','network','store'].includes(p.scope.kind)||d.scope?.kind!==p.scope.kind||d.scope?.storeId!==p.scope.storeId)throw Error('Resposta inválida.');
  if(valid()&&!signal?.aborted){setDetail(d);setPeople(p);setResponsibleId('');setDeadline('');setQuotaTarget('');setConfirmed(false);}
 }
 useEffect(()=>{
  const c=new AbortController();setDetail(null);setPeople(null);setError('');setMessage('');
  load(c.signal).catch(()=>{if(valid()&&!c.signal.aborted)setError('Governança indisponível.');});
  return()=>c.abort();
 },[orgId,missionId]);
 const refresh=async()=>{
  if(!valid()||busy)return;setBusy(true);setError('');setMessage('');
  try{await load();}catch{if(valid()){setDetail(null);setPeople(null);setError('Não foi possível atualizar a governança.');}}
  finally{setBusy(false);}
 };
 const approve=async()=>{
  if(!valid()||busy||!detail||detail.approval||detail.mission.status!=='draft'||detail.mission.autonomyLevel!=='off'||!people?.missionLayerEnabled||!confirmed||!people.items.some(p=>p.id===responsibleId)||!deadline||deadline<people.today)return;
  setBusy(true);setError('');setMessage('');setConfirmed(false);
  try{
   const r=await apiFetch(endpoint+'/approve',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({responsibleId,deadline,confirmApproval:true,...(quotaTarget?{quotaTarget:Number(quotaTarget)}:{})})});
   if(!r.ok){const b=await r.json().catch(()=>null);throw Error(typeof b?.error==='string'?b.error:'A aprovação não foi confirmada. Atualize antes de repetir.');}
   const result=await r.json();
   if(!valid())return;
   if(result.mission?.id!==missionId||!result.approval)throw Error('Resultado não confirmado. Atualize antes de repetir.');
   setDetail(null);setPeople(null);
   setMessage('Aprovação registrada. Missão pronta para planejamento humano; nenhuma execução automática.');
   onApproved();
   await load();
  }catch(e){if(valid()){setDetail(null);setPeople(null);setError(e instanceof Error?e.message:'Falha na consulta.');}}
  finally{setBusy(false);}
 };
 if(!valid())return null;
 const approval=detail?.approval;
 return <div className="rounded-lg border border-zinc-700 p-3 space-y-2">
 <div className="flex gap-2 justify-between items-center flex-wrap"><strong className="text-sm">Aprovação e delegação</strong><Button size="sm" variant="outline" disabled={busy} onClick={refresh}>Atualizar governança</Button></div>
 {detail&&people&&<>
 <p className="text-sm">Missão: {detail.mission.title} · {detail.mission.humanStatus}</p>
 <p className="text-sm">Escopo: {people.scope.kind==='network'?'Rede':people.scope.kind==='store'?(people.scope.storeName||'Unidade indisponível'):'Não comprovado'}{people.scope.kind==='store'&&!people.scope.storeActive?' (inativa ou indisponível)':''}</p>
 {approval?<div className="text-sm space-y-1">
 <p>Aprovada em {new Date(approval.approved_at).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}</p>
 <p>Responsável: {people.assigned?.id===approval.responsible_id?(people.assigned.name||'Usuário sem nome'):'Usuário indisponível'}</p>
 <p>Prazo: {approval.deadline.split('-').reverse().join('/')}</p>
 <p className={detail.acknowledgedAt?'text-emerald-300':'text-zinc-400'}>{detail.acknowledgedAt?'Ciência registrada em '+new Date(detail.acknowledgedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}):'Sem confirmação de recebimento registrada'}</p>
 <p className={detail.startedAt?'text-emerald-300':'text-zinc-400'}>{detail.startedAt?'Início declarado em '+new Date(detail.startedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}):'Sem início declarado registrado'}</p>
 {detail.startedAt&&<InterventionProgressHistory progress={detail.progress}/>}
 {detail.startedAt&&detail.delivery&&<ExecutiveDeliveryCycle orgId={orgId} missionId={missionId} assignedAt={approval.approved_at} startedAt={detail.startedAt} data={detail.delivery} quotaBaseline={detail.quotaBaseline} owner={true} enabled={people.missionLayerEnabled&&detail.approvalConsistent&&!!detail.responsibleActive&&!!detail.scopeAuthorized&&detail.mission.status==='ready'} allowed={valid} onUpdated={()=>{void refresh();onApproved();}}/>}
 {(!detail.approvalConsistent||!detail.responsibleActive||!detail.scopeAuthorized)&&<p role="alert" className="text-amber-300">Aprovação exige revisão: responsável inativo, escopo não autorizado ou contrato divergente.</p>}
 <p className="text-xs text-zinc-400">A aprovação, a ciência e o início declarado não comprovam trabalho realizado ou resultado.</p>
 </div>:detail.mission.status==='draft'&&detail.mission.autonomyLevel==='off'&&people.missionLayerEnabled?<div className="space-y-2">
 <p className="text-xs text-zinc-400">Somente responsáveis elegíveis para este escopo são exibidos. A delegação não envia notificações nem concede acesso adicional.</p>
 {people.items.length===0&&<p role="alert" className="text-sm text-amber-300">Nenhum responsável elegível. Confira as lotações, a unidade e o escopo de origem antes de aprovar.</p>}
 <label className="block text-sm">Responsável elegível<select className="block w-full rounded border border-zinc-600 bg-zinc-900 p-2" value={responsibleId} disabled={busy} onChange={e=>{setResponsibleId(e.target.value);setConfirmed(false);}}><option value="">Selecione</option>{people.items.map(p=><option key={p.id} value={p.id}>{p.name||'Usuário sem nome'} ({p.role})</option>)}</select></label>
 {people.truncated&&<p className="text-xs text-amber-300">Lista limitada a 500 responsáveis elegíveis.</p>}
 <label className="block text-sm">Prazo<input className="block rounded border border-zinc-600 bg-zinc-900 p-2" type="date" min={people.today} value={deadline} disabled={busy} onChange={e=>{setDeadline(e.target.value);setConfirmed(false);}}/></label>
 {people.scope.kind==='store'&&<label className="block text-sm">Meta de atingimento para esta intervenção (%) • opcional
 <input type="number" min={0.01} max={1000} step={0.01} className="block rounded border border-zinc-600 bg-zinc-900 p-2" disabled={busy} value={quotaTarget} onChange={e=>{setQuotaTarget(e.target.value);setConfirmed(false);}}/>
 <span className="block text-xs text-zinc-400">Se preenchida, grava a linha de base da última semana civil completa, com sete dias de venda e cota pareadas.</span></label>}
 <label className="flex gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>Confirmo a aprovação formal e a atribuição para planejamento humano, sem execução automática.</label>
 <Button disabled={busy||!confirmed||!responsibleId||!deadline||deadline<people.today} onClick={approve}>{busy?'Registrando...':'Aprovar e delegar'}</Button>
 </div>:<p className="text-sm text-amber-300">Missão indisponível para aprovação neste estado.</p>}
 </>}
 {message&&<p role="status" className="text-sm text-emerald-300">{message}</p>}
 {error&&<p role="alert" className="text-sm text-red-300">{error}</p>}
 </div>;
}
