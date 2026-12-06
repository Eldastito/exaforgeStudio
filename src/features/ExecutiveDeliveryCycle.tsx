import React,{useState,useRef,useEffect} from 'react';
import {apiFetch,currentOrgId} from '@/src/lib/api';
import {Button} from '@/src/components/ui/button';
import type {readDelivery,DeliveryKind} from '@/src/server/ExecutiveInterventionDeliveryRead';
type Data=NonNullable<ReturnType<typeof readDelivery>>;
const labels:Record<string,string>={not_submitted:'Em execução — sem entrega',submitted:'Aguardando validação',correction_requested:'Correção solicitada',validated:'Entrega validada',impact_assessed:'Resultado avaliado'};
export function ExecutiveDeliveryCycle({orgId,missionId,assignedAt,startedAt,data,owner,enabled,allowed,onUpdated}:{orgId:string;missionId:string;assignedAt:string;startedAt:string;data:Data;owner:boolean;enabled:boolean;allowed:()=>boolean;onUpdated:()=>void}){
 const [choice,setChoice]=useState<DeliveryKind|null>(null),[note,setNote]=useState(''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const req=useRef<AbortController|null>(null);
 useEffect(()=>{setChoice(null);setNote('');setConfirmed(false);setError('');return()=>{req.current?.abort();req.current=null;};},[orgId,missionId,assignedAt,startedAt,data.sequence]);
 const options:DeliveryKind[]=owner?(data.state==='submitted'?['validated','correction_requested']:data.state==='validated'?['impact_assessed']:[]):['not_submitted','correction_requested'].includes(data.state)?['submitted']:[];
 async function send(){
  if(!enabled||!allowed()||currentOrgId()!==orgId||req.current||!choice||!options.includes(choice)||!confirmed||note.trim().length<10||note.length>2000)return;
  const c=new AbortController();req.current=c;setBusy(true);setError('');
  try{
   const endpoint=owner?'/api/executive/owner-interventions/':'/api/my-interventions/';
   const r=await apiFetch(endpoint+encodeURIComponent(missionId)+'/delivery',{method:'POST',cache:'no-store',signal:c.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:choice,note,confirm:true,assignedAt,startedAt,expectedSequence:data.sequence,requestId:crypto.randomUUID()})});
   if(!r.ok)throw Error('Registro não confirmado. Atualize os dados antes de repetir.');
   const result=await r.json();
   if(result.delivery?.sequence!==data.sequence+1||result.delivery?.state!==choice)throw Error('Resposta inesperada. Atualize a consulta.');
   if(!c.signal.aborted&&allowed()&&currentOrgId()===orgId)onUpdated();
  }catch(e){if(!c.signal.aborted&&allowed())setError(e instanceof Error?e.message:'Falha de registro.');}
  finally{if(req.current===c){req.current=null;setBusy(false);setConfirmed(false);}}
 }
 if(!allowed()||currentOrgId()!==orgId)return null;
 return <section className="rounded border border-zinc-700 p-3 space-y-2"><h5 className="font-semibold text-sm">Entrega e avaliação</h5><p className="text-sm">{labels[data.state]||'Estado indisponível'}</p>
 {data.truncated&&<p className="text-xs text-amber-300">Últimos 100 eventos.</p>}
 {data.history.map(e=><div key={e.sequence} className="border-l border-zinc-600 pl-2 text-sm"><strong>{labels[e.kind]}</strong><p className="text-xs text-zinc-400">{new Date(e.recordedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}</p><p className="whitespace-pre-wrap break-words">{e.note}</p></div>)}
 {enabled&&options.length>0&&<><label className="block text-sm">Ação<select className="block w-full rounded border border-zinc-600 bg-zinc-900 p-2" value={choice??''} disabled={busy} onChange={e=>{setChoice((e.target.value||null) as DeliveryKind|null);setConfirmed(false);}}><option value="">Selecione</option>{options.map(k=><option key={k} value={k}>{k==='submitted'?'Apresentar entrega e evidências':k==='validated'?'Validar entrega':k==='correction_requested'?'Solicitar correção':'Registrar avaliação qualitativa do resultado'}</option>)}</select></label>
 {choice&&<><label className="block text-sm">{choice==='submitted'?'Descreva o trabalho e as evidências verificáveis':choice==='impact_assessed'?'Descreva resultados observados, fontes e limitações':'Fundamente a decisão'}<textarea className="block w-full rounded border border-zinc-600 bg-zinc-900 p-2" value={note} maxLength={2000} disabled={busy} onChange={e=>{setNote(e.target.value);setConfirmed(false);}}/></label><p className="text-xs text-zinc-400">Não inclua dados pessoais, credenciais ou informações de clientes. Texto declarado não é verificação automática de evidência.</p><label className="flex gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>Confirmo este registro.</label><Button disabled={busy||!confirmed||note.trim().length<10} onClick={()=>{void send();}}>{busy?'Registrando...':'Registrar'}</Button></>}</>}
 {error&&<p role="alert" className="text-sm text-red-300">{error}</p>}
 </section>;
}
