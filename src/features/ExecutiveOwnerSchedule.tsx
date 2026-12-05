import React,{useEffect,useState} from 'react';
import {apiFetch,currentOrgId} from '@/src/lib/api';
import {Button} from '@/src/components/ui/button';
type Config={enabled:boolean;weekday:number;hour:number;minute:number};
type Saved=Config&{timezone:string;lastPeriodStart:string|null;lastSuccessAt:string|null;lastStatus:string|null};
const base='/api/executive/owner-schedule';
const days=['Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado','Domingo'];
const statusLabels:Record<string,string>={processing:'Processando',captured:'Relatório registrado',already_recorded:'Semana já registrada',failed:'Falha na captura; nova tentativa prevista enquanto a semana estiver aberta'};
export function ExecutiveOwnerSchedule({orgId,allowed}:{orgId:string;allowed:()=>boolean}){
 const [saved,setSaved]=useState<Saved|null>(null);
 const [draft,setDraft]=useState<Config|null>(null);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 const [error,setError]=useState(false);
 const valid=()=>currentOrgId()===orgId&&allowed();
 const accept=(data:Saved)=>{setSaved(data);setDraft({enabled:data.enabled,weekday:data.weekday,hour:data.hour,minute:data.minute});};
 const load=async(signal?:AbortSignal)=>{
  const r=await apiFetch(base,{cache:'no-store',signal});
  if(!r.ok)throw new Error('Não foi possível consultar o agendamento.');
  const data=await r.json() as Saved;
  if(valid()&&!signal?.aborted)accept(data);
 };
 useEffect(()=>{
  const c=new AbortController();setSaved(null);setDraft(null);setMessage('');
  load(c.signal).catch(()=>{if(valid()&&!c.signal.aborted){setError(true);setMessage('Não foi possível carregar o agendamento.');}});
  return()=>c.abort();
 },[orgId]);
 const run=async(fn:()=>Promise<void>)=>{
  if(!valid()||busy)return;setBusy(true);setMessage('');setError(false);
  try{await fn();}catch(e){if(valid()){setError(true);setMessage(e instanceof Error?e.message:'Falha na operação.');}}finally{setBusy(false);}
 };
 const save=()=>run(async()=>{
  if(!draft)return;
  const r=await apiFetch(base,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(draft),cache:'no-store'});
  if(!r.ok)throw new Error('Não foi possível salvar a configuração.');
  const data=await r.json() as Saved;
  if(valid()){accept(data);setMessage('Configuração salva.');}
 });
 if(!valid())return null;
 const changed=!!draft&&!!saved&&(draft.enabled!==saved.enabled||draft.weekday!==saved.weekday||draft.hour!==saved.hour||draft.minute!==saved.minute);
 const inputCls='mt-1 block rounded border border-zinc-700 bg-zinc-950 p-2 text-zinc-100';
 return <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 space-y-3">
  <h4 className="font-semibold">Agendamento inteligente</h4>
  <p className="text-xs text-zinc-400">Geração semanal e arquivo privado da rede completa, inclusive sem achados. O recebimento de avisos pelo WhatsApp exige autorização separada.</p>
  {!draft&&<p className="text-sm text-zinc-400">{message?'Configuração indisponível.':'Consultando configuração...'}</p>}
  {draft&&saved&&<>
   <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.enabled} disabled={busy} onChange={e=>setDraft({...draft,enabled:e.target.checked})}/>Ativar relatório semanal automático</label>
   <div className="flex flex-wrap gap-3 items-end">
    <label className="text-sm">Dia da semana<select className={inputCls} value={draft.weekday} disabled={busy||!draft.enabled} onChange={e=>setDraft({...draft,weekday:Number(e.target.value)})}>{days.map((d,i)=><option key={d} value={i+1}>{d}</option>)}</select></label>
    <label className="text-sm">Hora<select className={inputCls} value={draft.hour} disabled={busy||!draft.enabled} onChange={e=>setDraft({...draft,hour:Number(e.target.value)})}>{Array.from({length:24},(_,i)=><option key={i} value={i}>{String(i).padStart(2,'0')}</option>)}</select></label>
    <label className="text-sm">Minuto<select className={inputCls} value={draft.minute} disabled={busy||!draft.enabled} onChange={e=>setDraft({...draft,minute:Number(e.target.value)})}>{Array.from({length:60},(_,i)=><option key={i} value={i}>{String(i).padStart(2,'0')}</option>)}</select></label>
   </div>
   <p className="text-xs text-zinc-400">Horário de Brasília. Execução aproximada conforme o passe do agendador; recuperação de atraso somente na mesma semana.</p>
   <p className="text-sm">Configuração salva: {saved.enabled?days[saved.weekday-1]+' às '+String(saved.hour).padStart(2,'0')+':'+String(saved.minute).padStart(2,'0'):'Desativada'}</p>
   <p className="text-sm">Última execução: {saved.lastStatus?statusLabels[saved.lastStatus]||'Não confirmado':'Ainda não registrada'}</p>
   {saved.lastSuccessAt&&<p className="text-xs text-zinc-400">Último registro confirmado: {new Date(saved.lastSuccessAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}</p>}
   {changed&&<p className="text-xs text-amber-300">Alterações ainda não salvas.</p>}
  </>}
  <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy||!changed} onClick={save}>Salvar configuração</Button><Button variant="outline" disabled={busy} onClick={()=>run(()=>load())}>Consultar status</Button></div>
  {message&&<p role={error?'alert':'status'} className={error?'text-sm text-red-300':'text-sm text-emerald-300'}>{message}</p>}
 </section>;
}
