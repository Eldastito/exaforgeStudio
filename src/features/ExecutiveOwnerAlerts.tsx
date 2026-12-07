import React,{useEffect,useState} from 'react';
import {apiFetch,currentOrgId} from '@/src/lib/api';
import {Button} from '@/src/components/ui/button';
import type {ExecutiveOwnerInterventionAlertService as A} from '@/src/server/ExecutiveOwnerInterventionAlertService';
type Snapshot=ReturnType<typeof A.list>;
const labels:Record<string,string>={review_required:'Revisão necessária',overdue:'Prazo vencido',due_today:'Vence hoje',due_soon:'Vencimento próximo',receipt_pending:'Recebimento pendente',support_needed:'Apoio gerencial necessário',validation_pending:'Entrega aguardando validação'};
const order:Record<string,number>={review_required:0,support_needed:1,validation_pending:2,overdue:3,due_today:4,due_soon:5,receipt_pending:6};
const endpoint='/api/executive/owner-interventions/alerts';
const time=(s:string)=>new Date(s).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'});
export function ExecutiveOwnerAlerts({orgId,allowed}:{orgId:string;allowed:()=>boolean}){
 const [data,setData]=useState<Snapshot|null>(null);
 const [filter,setFilter]=useState('all');
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const [readAt,setReadAt]=useState<string|null>(null);
 const valid=()=>currentOrgId()===orgId&&allowed();
 async function load(signal?:AbortSignal){
  if(!valid())return;
  const r=await apiFetch(endpoint,{cache:'no-store',signal});
  if(!r.ok)throw Error('Alertas indisponíveis.');
  const d=await r.json() as Snapshot;
  if(!Array.isArray(d.items)||!Array.isArray(d.limitations)||typeof d.paused!=='boolean')throw Error('Resposta inválida.');
  if(valid()&&!signal?.aborted){setData(d);setError('');setReadAt(new Date().toISOString());}
 }
 useEffect(()=>{
  const c=new AbortController();
  setData(null);setError('');setReadAt(null);setFilter('all');
  let inFlight=false;
  async function poll(){
   if(inFlight||c.signal.aborted||!valid())return;
   inFlight=true;
   try{await load(c.signal);}catch{if(valid()&&!c.signal.aborted){setData(null);setError('Não foi possível consultar os alertas.');}}
   finally{inFlight=false;}
  }
  void poll();
  const timer=setInterval(()=>{if(document.visibilityState==='visible')void poll();},60000);
  return()=>{c.abort();clearInterval(timer);};
 },[orgId]);
 async function refresh(){
  if(!valid()||busy)return;
  setBusy(true);
  try{await load();}catch{if(valid()){setData(null);setError('Não foi possível atualizar os alertas.');}}
  finally{setBusy(false);}
 }
 if(!valid())return null;
 const items=(data?.items??[]).filter(i=>filter==='all'||i.kind===filter).sort((a,b)=>(order[a.kind]??99)-(order[b.kind]??99)||b.lastSeenAt.localeCompare(a.lastSeenAt));
 return <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 space-y-3">
 <div className="flex justify-between items-center gap-2 flex-wrap"><h4 className="font-semibold">Alertas privados do Diretor IA</h4><Button variant="outline" disabled={busy} onClick={refresh}>{busy?'Atualizando...':'Atualizar alertas'}</Button></div>
 <p className="text-xs text-zinc-400">Exclusivo do proprietário. Alertas são registrados pelo agendador; esta tela consulta o registro, não envia mensagens.</p>
 {error&&<p role="alert" className="text-sm text-red-300">{error}</p>}
 {!data&&!error&&<p className="text-sm text-zinc-400">Consultando alertas...</p>}
 {data&&<>
 {readAt&&<p className="text-xs text-zinc-400">Última consulta: {time(readAt)}</p>}
 {data.paused&&<p className="text-amber-300 text-sm">Alertas pausados: módulo de missões desativado.</p>}
 {data.truncated&&<p role="alert" className="text-sm text-amber-300">Consulta parcial. Podem existir intervenções não observadas.</p>}
 <div className="grid grid-cols-2 md:grid-cols-4 gap-2">{Object.entries(labels).map(([k,v])=><div className="rounded border border-zinc-700 p-2" key={k}><p className="text-xs text-zinc-400">{v}</p><p className="text-xl font-semibold">{data.items.filter(i=>i.kind===k).length}</p></div>)}</div>
 <label className="text-sm">Tipo de alerta<select className="block w-full rounded border border-zinc-700 bg-zinc-900 p-2" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">Todos</option>{Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
 {!items.length&&<p className="text-sm text-zinc-400">{data.paused?'Monitoramento pausado.':'Nenhum alerta registrado corresponde ao filtro. Novas condições podem aguardar o próximo ciclo do agendador.'}</p>}
 {items.map(i=><article key={i.missionId+':'+i.kind} className="rounded-lg border border-zinc-700 p-3 space-y-1"><p className={i.kind==='overdue'||i.kind==='review_required'?'text-red-300 text-sm font-semibold':'text-amber-300 text-sm font-semibold'}>{labels[i.kind]||i.kind}</p><strong>{i.title}</strong>{i.deadline&&<p className="text-sm">Prazo: {i.deadline.split('-').reverse().join('/')}</p>}<p className="text-xs text-zinc-400">Detectado: {time(i.firstSeenAt)} · verificado: {time(i.lastSeenAt)}</p>{i.kind==='support_needed'&&<div className="space-y-1 text-xs text-zinc-300">{i.impedimentReportedAt&&<p>Impedimento informado em {time(i.impedimentReportedAt)}</p>}<p>Consulte o responsável para identificar a dificuldade, oferecer recursos ou orientação e combinar os próximos passos. A declaração não caracteriza baixo desempenho.</p></div>}{i.kind==='validation_pending'&&<p className="text-xs text-zinc-300">Confira as evidências apresentadas e registre a validação ou solicite correções. O prazo da atribuição não comprova atraso na análise.</p>}{i.kind==='receipt_pending'&&<p className="text-xs text-zinc-400">Ciência ainda não registrada. Alerta informativo; não caracteriza atraso nem ausência de trabalho.</p>}<p className="text-xs text-zinc-400">Consulte a missão no Monitoramento de Intervenções.</p></article>)}
 <details className="text-xs text-zinc-400"><summary>Limitações</summary>{data.limitations.map((l,i)=><p key={i}>{l}</p>)}</details>
 </>}
 </section>;
}
