import React,{useEffect,useState} from 'react';
import {apiFetch,currentOrgId} from '@/src/lib/api';
import {Button} from '@/src/components/ui/button';
import {ExecutiveNetworkDelegates} from './ExecutiveNetworkDelegates';
import {ExecutiveOwnerApproval} from './ExecutiveOwnerApproval';
import {ExecutiveOwnerMobilization} from './ExecutiveOwnerMobilization';
import type {ExecutiveOwnerInterventionGovernanceService as G} from '@/src/server/ExecutiveOwnerInterventionGovernanceService';
type Snapshot=ReturnType<typeof G.monitoring>;
type Item=Snapshot['items'][number];
const stateLabels:Record<string,string>={awaiting_approval:'Aguardando aprovação',delegated:'Delegada',acknowledged:'Recebida',in_progress:'Em execução (início declarado)',blocked:'Impedida',awaiting_validation:'Aguardando validação',correction_requested:'Correção solicitada',validated:'Entrega validada',outcome_assessed:'Resultado avaliado',approved_other_state:'Aprovada — consultar estado',review_required:'Revisão necessária',closed_unverified:'Encerrada — resultado não comprovado'};
const dueLabels:Record<string,string>={overdue:'Prazo vencido',due_today:'Vence hoje',due_soon:'Vencimento próximo',within_deadline:'Dentro do prazo',not_applicable:'Prazo não aplicável'};
const fmt=(date:string)=>date.split('-').reverse().join('/');
const endpoint='/api/executive/owner-interventions/monitoring';
export function ExecutiveOwnerMonitoring({orgId,allowed}:{orgId:string;allowed:()=>boolean}){
 const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const [state,setState]=useState('all');
 const [due,setDue]=useState('all');
 const [person,setPerson]=useState('all');
 const [scopeFilter,setScopeFilter]=useState('all');
 const [receiptFilter,setReceiptFilter]=useState('all');
 const [executionFilter,setExecutionFilter]=useState('all');
 const [blockedOnly,setBlockedOnly]=useState(false);
 const [expanded,setExpanded]=useState<string|null>(null);
 const valid=()=>currentOrgId()===orgId&&allowed();
 async function load(signal?:AbortSignal){
  if(!valid())return;
  const r=await apiFetch(endpoint,{cache:'no-store',signal});
  if(!r.ok)throw Error('Não foi possível consultar o acompanhamento.');
  const d=await r.json() as Snapshot;
  if(!Array.isArray(d.items)||!d.counts||!Array.isArray(d.limitations))throw Error('Resposta de monitoramento inválida.');
  if(valid()&&!signal?.aborted){setSnapshot(d);setError('');}
 }
 useEffect(()=>{
  const c=new AbortController();
  setSnapshot(null);setError('');setExpanded(null);setState('all');setDue('all');setPerson('all');setScopeFilter('all');setReceiptFilter('all');setExecutionFilter('all');setBlockedOnly(false);
  load(c.signal).catch(()=>{if(valid()&&!c.signal.aborted)setError('Monitoramento indisponível.');});
  return()=>c.abort();
 },[orgId]);
 async function refresh(){
  if(!valid()||busy)return;
  setBusy(true);setError('');
  try{await load();}catch{if(valid()){setSnapshot(null);setExpanded(null);setError('Não foi possível atualizar o monitoramento.');}}
  finally{setBusy(false);}
 }
 if(!valid())return null;
 const people=new Map<string,string>();
 for(const item of snapshot?.items??[])if(item.responsible?.id)people.set(item.responsible.id,item.responsible.name||'Usuário sem nome');
 const scopes=new Map<string,string>();
 const scopeKey=(i:Item)=>i.scope?.kind==='store'?'store:'+i.scope.storeId:i.scope?.kind==='network'?'network':'unknown';
 const scopeName=(i:Item)=>i.scope?.kind==='store'?(i.scope.storeName||'Unidade indisponível')+(i.scope.storeActive?'':' (inativa)'):i.scope?.kind==='network'?'Rede':'Escopo não comprovado';
 for(const i of snapshot?.items??[])scopes.set(scopeKey(i),scopeName(i));
 const receiptState=(i:Item)=>!i.approved?'not_applicable':i.acknowledgedAt?'confirmed':i.closed?'closed_without_receipt':i.needsReview?'review_required':'pending';
 const receiptCounts={confirmed:(snapshot?.items??[]).filter(i=>receiptState(i)==='confirmed').length,pending:(snapshot?.items??[]).filter(i=>receiptState(i)==='pending').length,review:(snapshot?.items??[]).filter(i=>receiptState(i)==='review_required').length,closed:(snapshot?.items??[]).filter(i=>receiptState(i)==='closed_without_receipt').length};
 const executionState=(i:Item)=>!i.approved?'not_applicable':i.startedAt?'started':i.closed?'closed_without_start':i.needsReview?'review_required':i.acknowledgedAt?'awaiting_start':'awaiting_receipt';
 const executionCounts={started:(snapshot?.items??[]).filter(i=>executionState(i)==='started').length,awaiting:(snapshot?.items??[]).filter(i=>executionState(i)==='awaiting_start').length,review:(snapshot?.items??[]).filter(i=>executionState(i)==='review_required').length,closed:(snapshot?.items??[]).filter(i=>executionState(i)==='closed_without_start').length};
 const blockedCount=(snapshot?.items??[]).filter(i=>!i.closed&&!i.needsReview&&i.progress?.blocked).length;
 const filtered=(snapshot?.items??[]).filter(i=>(!blockedOnly||(!i.closed&&!i.needsReview&&i.progress?.blocked))&&(executionFilter==='all'||executionState(i)===executionFilter)&&(receiptFilter==='all'||receiptState(i)===receiptFilter)&&(scopeFilter==='all'||scopeKey(i)===scopeFilter)&&(state==='all'||i.operationalState===state)&&(due==='all'||i.dueState===due)&&(person==='all'||(person==='unassigned'?!i.responsible:i.responsible?.id===person)));
 const priority=(i:Item)=>i.needsReview?0:i.dueState==='overdue'?1:i.dueState==='due_today'?2:i.dueState==='due_soon'?3:i.closed?5:4;
 filtered.sort((a,b)=>priority(a)-priority(b)||(a.daysRemaining??Infinity)-(b.daysRemaining??Infinity)||a.missionId.localeCompare(b.missionId));
 return <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 space-y-3">
 <div className="flex justify-between gap-2 flex-wrap items-center"><h4 className="font-semibold">Monitoramento de Intervenções</h4><Button variant="outline" disabled={busy} onClick={refresh}>{busy?'Atualizando...':'Atualizar acompanhamento'}</Button></div>
 <div key={orgId}><ExecutiveNetworkDelegates orgId={orgId} allowed={allowed} onChange={()=>{setExpanded(null);void refresh();}}/></div>
 <p className="text-xs text-zinc-400">Acompanhe missões vinculadas mesmo quando o diagnóstico original deixar de aparecer. Aprovação e prazo não comprovam execução ou resultado.</p>
 {error&&<p role="alert" className="text-sm text-red-300">{error}</p>}
 {!snapshot&&!error&&<p className="text-sm text-zinc-400">Consultando registros...</p>}
 {snapshot&&<>
 <p className="text-xs text-zinc-400">Referência: {fmt(snapshot.today)} (São Paulo). Última leitura: {new Date(snapshot.generatedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}</p>
 {!snapshot.missionLayerEnabled&&<p className="text-amber-300 text-sm">Módulo de missões desativado. Histórico preservado para consulta.</p>}
 {snapshot.truncated&&<p role="alert" className="text-amber-300 text-sm">Lista parcial: últimas 500 vinculações. Os totais não representam toda a empresa.</p>}
 <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
 {([['Vinculações',snapshot.counts.listed],['Aguardando aprovação',snapshot.counts.awaitingApproval],['Aprovadas',snapshot.counts.approved],['Delegadas, aguardando recebimento',snapshot.counts.readyForPlanning],['Atrasadas',snapshot.counts.overdue],['Vencem hoje',snapshot.counts.dueToday],['Vencem em até 2 dias',snapshot.counts.dueSoon],['Exigem revisão',snapshot.counts.needsReview],['Encerradas sem comprovação',snapshot.counts.closedUnverified]] as [string,number][]).map(([label,n])=><div key={label} className="rounded border border-zinc-700 p-2"><p className="text-xs text-zinc-400">{label}</p><p className="text-xl font-semibold">{n}</p></div>)}
 </div>
 <p className="text-xs text-zinc-400">Contagens dos registros listados; categorias podem se sobrepor.</p>
 <h5 className="text-sm font-semibold">Ciência das atribuições</h5>
 <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">{([['Recebimentos confirmados',receiptCounts.confirmed],['Aguardando confirmação',receiptCounts.pending],['Sem confirmação — revisar',receiptCounts.review],['Encerradas sem confirmação',receiptCounts.closed]] as [string,number][]).map(([label,n])=><div key={label} className="rounded border border-zinc-700 p-2"><p className="text-xs text-zinc-400">{label}</p><p className="text-xl font-semibold">{n}</p></div>)}</div>
 <p className="text-xs text-zinc-400">Contagens das atribuições aprovadas listadas. Confirmações históricas não restabelecem permissões revogadas e não comprovam execução.</p>
 <h5 className="text-sm font-semibold">Início declarado da execução</h5>
 <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">{([['Início registrado',executionCounts.started],['Recebidas sem início declarado',executionCounts.awaiting],['Sem início — revisar',executionCounts.review],['Encerradas sem início',executionCounts.closed]] as [string,number][]).map(([label,n])=><div key={label} className="rounded border border-zinc-700 p-2"><p className="text-xs text-zinc-400">{label}</p><p className="text-xl font-semibold">{n}</p></div>)}</div>
 <p className="text-xs text-zinc-400">Início registrado é declaração histórica, não comprovação de atividade em andamento ou conclusão.</p>
 <ExecutiveOwnerMobilization data={snapshot.mobilization}/>
 <p className="text-sm">Impedimentos ativos declarados em atribuições vigentes consultadas: <strong>{blockedCount}</strong></p>
 <label className="flex gap-2 text-sm"><input type="checkbox" checked={blockedOnly} onChange={e=>setBlockedOnly(e.target.checked)}/>Mostrar somente impedimentos ativos em atribuições vigentes</label>
 <div className="grid gap-2 md:grid-cols-4">
 <label className="text-sm">Situação<select className="block w-full rounded border border-zinc-700 bg-zinc-900 p-2" value={state} onChange={e=>setState(e.target.value)}><option value="all">Todas</option>{Object.entries(stateLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
 <label className="text-sm">Prazo<select className="block w-full rounded border border-zinc-700 bg-zinc-900 p-2" value={due} onChange={e=>setDue(e.target.value)}><option value="all">Todos</option>{Object.entries(dueLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
 <label className="text-sm">Responsável<select className="block w-full rounded border border-zinc-700 bg-zinc-900 p-2" value={person} onChange={e=>setPerson(e.target.value)}><option value="all">Todos</option><option value="unassigned">Sem responsável</option>{Array.from(people.entries()).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
 <label className="text-sm">Unidade / escopo<select className="block w-full rounded border border-zinc-700 bg-zinc-900 p-2" value={scopeFilter} onChange={e=>setScopeFilter(e.target.value)}><option value="all">Todos</option>{Array.from(scopes.entries()).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
 </div>
 <label className="block text-sm">Recebimento<select className="block w-full rounded border border-zinc-700 bg-zinc-900 p-2" value={receiptFilter} onChange={e=>setReceiptFilter(e.target.value)}><option value="all">Todos</option><option value="confirmed">Confirmados</option><option value="pending">Aguardando confirmação</option><option value="review_required">Sem confirmação — revisar autorização ou contrato</option><option value="closed_without_receipt">Encerradas sem confirmação</option><option value="not_applicable">Sem aprovação</option></select></label>
 <label className="block text-sm">Início da execução<select className="block w-full rounded border border-zinc-700 bg-zinc-900 p-2" value={executionFilter} onChange={e=>setExecutionFilter(e.target.value)}><option value="all">Todos</option><option value="started">Início declarado</option><option value="awaiting_start">Recebidas sem início declarado</option><option value="awaiting_receipt">Aguardando recebimento</option><option value="review_required">Sem início — revisar</option><option value="closed_without_start">Encerradas sem início</option><option value="not_applicable">Sem aprovação</option></select></label>
 <p className="text-xs text-zinc-400">{filtered.length} de {snapshot.items.length} vinculações</p>
 {!filtered.length&&<p className="text-sm text-zinc-400">Nenhum registro corresponde aos filtros.</p>}
 {filtered.map(i=><article key={i.missionId} className="rounded-lg border border-zinc-700 p-3 space-y-1">
 <div className="flex justify-between gap-2 flex-wrap"><strong>{i.title}</strong><span className={i.needsReview||i.dueState==='overdue'?'text-red-300 text-sm':'text-zinc-300 text-sm'}>{stateLabels[i.operationalState]||'Situação não informada'}</span></div>
 <p className="text-xs text-zinc-400">Origem: {fmt(i.sourcePeriod.start)} a {fmt(i.sourcePeriod.end)} · Estado cadastrado: {i.humanStatus}</p>
 <p className="text-sm">Escopo: {scopeName(i)}</p>
 {i.approved&&!i.scopeAuthorized&&<p role="alert" className="text-xs text-amber-300">Autorização de escopo não comprovada.</p>}
 <p className="text-sm">Responsável: {i.responsible?.name|| (i.responsible?'Usuário indisponível':'Não atribuído')}{i.responsible&&!i.responsible.active?' (inativo)':''}</p>
 <p className={i.dueState==='overdue'?'text-red-300 text-sm':i.dueState==='due_today'||i.dueState==='due_soon'?'text-amber-300 text-sm':'text-sm'}>{dueLabels[i.dueState]||i.dueState}{i.deadline?' · '+fmt(i.deadline):''}{i.dueState!=='not_applicable'&&i.daysRemaining!==null?' · '+(i.daysRemaining<0?Math.abs(i.daysRemaining)+' dia(s) de atraso':i.daysRemaining+' dia(s) restantes'):''}</p>
 {i.approved&&<p className={i.acknowledgedAt?'text-sm text-emerald-300':'text-sm text-zinc-400'}>{i.acknowledgedAt?'Ciência registrada em '+new Date(i.acknowledgedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}):i.closed?'Encerrada sem confirmação registrada':i.needsReview?'Sem confirmação — verificar autorização ou contrato':'Aguardando confirmação de recebimento'}</p>}
 {i.approved&&<p className={i.startedAt?'text-sm text-emerald-300':'text-sm text-zinc-400'}>{i.startedAt?'Início declarado em '+new Date(i.startedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}):'Sem início declarado registrado'}</p>}
 {i.delivery&&<p className="text-sm">Entrega: {({not_submitted:'Não apresentada',submitted:'Aguardando validação',correction_requested:'Correção solicitada',validated:'Validada',impact_assessed:'Resultado avaliado'} as Record<string,string>)[i.delivery.state]||'Indisponível'}</p>}
 {i.progress?.lastEvent&&<p className={i.progress.blocked?'text-sm text-amber-300':'text-xs text-zinc-400'}>{i.progress.blocked?'Último estado declarado: impedimento':'Última atualização de progresso registrada'} · {new Date(i.progress.lastEvent.recordedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}{i.closed||i.needsReview?' (histórico — revisar estado atual)':''}</p>}
 {i.needsReview&&<p className="text-sm text-amber-300">Verifique o contrato, a aprovação ou a disponibilidade do responsável.</p>}
 {i.missionStatus!=='unavailable'&&<Button size="sm" variant="outline" onClick={()=>setExpanded(expanded===i.missionId?null:i.missionId)}>{expanded===i.missionId?'Fechar governança':'Consultar governança'}</Button>}
 {expanded===i.missionId&&<div key={i.missionId}><ExecutiveOwnerApproval orgId={orgId} missionId={i.missionId} allowed={allowed} onApproved={()=>{void refresh();}}/></div>}
 </article>)}
 <details className="text-xs text-zinc-400"><summary>Limitações</summary>{snapshot.limitations.map((l,i)=><p key={i}>{l}</p>)}</details>
 </>}
 </section>;
}
