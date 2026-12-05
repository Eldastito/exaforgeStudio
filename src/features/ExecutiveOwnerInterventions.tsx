import React,{useEffect,useState} from 'react';
import {apiFetch,currentOrgId} from '@/src/lib/api';
import {Button} from '@/src/components/ui/button';
import {ExecutiveOwnerApproval} from './ExecutiveOwnerApproval';
import type {ExecutiveOwnerInterventionService} from '@/src/server/ExecutiveOwnerInterventionService';
type Snapshot=ReturnType<typeof ExecutiveOwnerInterventionService.list>;
type Proposal=Snapshot['items'][number];
type Created=ReturnType<typeof ExecutiveOwnerInterventionService.createDraft>;
const base='/api/executive/owner-interventions';
export function ExecutiveOwnerInterventions({orgId,allowed}:{orgId:string;allowed:()=>boolean}){
 const [data,setData]=useState<Snapshot|null>(null);
 const [selected,setSelected]=useState<Proposal|null>(null);
 const [confirmed,setConfirmed]=useState(false);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 const [error,setError]=useState('');
 const valid=()=>currentOrgId()===orgId&&allowed();
 const load=async(signal?:AbortSignal)=>{
  const r=await apiFetch(base,{cache:'no-store',signal});
  if(!r.ok)throw new Error('Não foi possível consultar as intervenções.');
  const d=await r.json() as Snapshot;
  if(!Array.isArray(d.items)||!Array.isArray(d.limitations)||typeof d.missionLayerEnabled!=='boolean')throw new Error('Resposta indisponível.');
  if(valid()&&!signal?.aborted){setData(d);setSelected(null);setConfirmed(false);}
 };
 useEffect(()=>{
  const c=new AbortController();setData(null);setSelected(null);setConfirmed(false);setMessage('');setError('');
  load(c.signal).catch(()=>{if(valid()&&!c.signal.aborted)setError('Propostas de intervenção indisponíveis.');});
  return()=>c.abort();
 },[orgId]);
 const refresh=async()=>{
  if(!valid()||busy)return;setBusy(true);setError('');setMessage('');
  try{await load();}catch(e){if(valid()){setSelected(null);setConfirmed(false);setData(null);setError(e instanceof Error?e.message:'Falha na consulta.');}}
  finally{setBusy(false);}
 };
 const create=async()=>{
  if(!valid()||busy||!data?.missionLayerEnabled||!selected||selected.existing||!confirmed)return;
  const proposal=selected;setBusy(true);setError('');setMessage('');
  try{
   const r=await apiFetch(base+'/draft',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({findingKey:proposal.findingKey,evidenceDigest:proposal.evidenceDigest,confirmSharedDraft:true})});
   if(!r.ok){
    if(r.status===409){setData(null);setSelected(null);setConfirmed(false);throw new Error('A proposta ou a habilitação do módulo mudou. Atualize a lista antes de tentar novamente.');}
    throw new Error('Não foi possível confirmar a criação. Atualize a lista antes de repetir.');
   }
   const result=await r.json() as Created;
   if(!valid())return;
   if(!result.mission?.missionId)throw new Error('Resultado não confirmado. Atualize a lista.');
   setData(d=>d?{...d,items:d.items.map(p=>p.findingKey===proposal.findingKey?{...p,existing:result.mission}:p)}:null);
   setSelected(null);setConfirmed(false);
   setMessage(result.created?'Rascunho criado no módulo de missões. Nenhuma execução autorizada.':'Uma missão já estava vinculada a esta proposta.');
  }catch(e){if(valid()){setSelected(null);setConfirmed(false);setError(e instanceof Error?e.message:'Falha na operação.');}}
  finally{setBusy(false);}
 };
 if(!valid())return null;
 return <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 space-y-3">
 <div className="flex items-center justify-between gap-2 flex-wrap"><h4 className="font-semibold">Central de Intervenções</h4><Button variant="outline" disabled={busy} onClick={refresh}>Atualizar propostas</Button></div>
 <p className="text-xs text-zinc-400">Converta achados em rascunhos de missões. Não autoriza execução, atribuição ou alterações operacionais.</p>
 {data&&<>
 <p className="text-xs text-zinc-400">Leitura: {new Date(data.generatedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}</p>
 {!data.missionLayerEnabled&&<p className="text-sm text-amber-300">Módulo de missões desativado. Consulte as recomendações; a criação depende da habilitação pelo proprietário.</p>}
 {!data.items.length&&<p className="text-sm text-zinc-400">Nenhuma proposta registrada nesta leitura; isso não comprova ausência de problemas.</p>}
 <div className="space-y-3">{data.items.map(p=><article key={p.findingKey} className="rounded-lg border border-zinc-700 p-3 space-y-2">
 <div className="flex gap-2 flex-wrap items-center"><span className={p.priority==='P1'?'text-red-300 font-semibold':'text-amber-300 font-semibold'}>{p.priority}</span><span className="font-medium">{p.storeName}</span></div>
 <p className="text-sm">{p.observation}</p>
 {p.hypothesis&&<p className="text-xs text-zinc-400">Hipótese: {p.hypothesis}</p>}
 <p className="text-sm"><strong>Ação sugerida:</strong> {p.action}</p>
 <p className="text-sm"><strong>Papel sugerido:</strong> {p.responsibleRole} · {p.suggestedDays} dias após aprovação</p>
 <p className="text-sm"><strong>Critério de sucesso:</strong> {p.successCriterion}</p>
 <details className="text-xs text-zinc-400"><summary>Evidências e janelas</summary>{p.evidence.map((e,i)=><p key={i}>{e.source} / {e.metric}: {e.value} ({e.window})</p>)}</details>
 {p.existing?<p className="text-sm text-emerald-300">Missão vinculada: {p.existing.humanStatus} · origem {p.existing.sourcePeriod.start} a {p.existing.sourcePeriod.end}. Consulte o módulo de missões. Status não comprova resultado.</p>:<Button size="sm" variant="outline" disabled={busy||!data.missionLayerEnabled} onClick={()=>{setSelected(p);setConfirmed(false);setError('');setMessage('');}}>Preparar rascunho</Button>}
 {p.existing&&p.existing.status!=='unavailable'&&<details className="space-y-2"><summary className="cursor-pointer text-sm">Consultar aprovação e delegação</summary><div key={p.existing.missionId}><ExecutiveOwnerApproval orgId={orgId} missionId={p.existing.missionId} allowed={allowed} onApproved={()=>{void refresh();}}/></div></details>}
 {selected?.findingKey===p.findingKey&&!p.existing&&<div className="rounded border border-amber-700 p-3 space-y-2">
 <p className="text-sm">O rascunho será compartilhável com usuários autorizados do módulo de missões. Os valores e as evidências privadas ficam no relatório executivo.</p>
 <label className="flex gap-2 text-sm items-start"><input type="checkbox" disabled={busy} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>Confirmo a criação do rascunho compartilhável, sem autorização de execução.</label>
 <div className="flex gap-2 flex-wrap"><Button disabled={busy||!confirmed} onClick={create}>{busy?'Registrando...':'Criar rascunho'}</Button><Button variant="outline" disabled={busy} onClick={()=>{setSelected(null);setConfirmed(false);}}>Cancelar</Button></div>
 </div>}
 </article>)}</div>
 <details className="text-xs text-zinc-400"><summary>Limitações</summary>{data.limitations.map((l,i)=><p key={i}>{l}</p>)}</details>
 </>}
 {message&&<p role="status" className="text-sm text-emerald-300">{message}</p>}
 {error&&<p role="alert" className="text-sm text-red-300">{error}</p>}
 </section>;
}
