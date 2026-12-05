import React,{useEffect,useState} from 'react';
import {apiFetch,currentOrgId} from '@/src/lib/api';
import {Button} from '@/src/components/ui/button';
type Saved={enabled:boolean;configured:boolean;eligible:boolean;phoneSuffix:string|null;lastStatus:string|null;reason:string|null};
const base='/api/executive/owner-delivery';
const statuses:Record<string,string>={attempting:'Tentativa registrada, resultado ainda não confirmado',provider_accepted:'Aceito pelo provedor (entrega não confirmada)',outcome_unknown:'Resultado desconhecido — exige conferência',blocked:'Bloqueado por política de comunicação'};
export function ExecutiveOwnerDelivery({orgId,allowed}:{orgId:string;allowed:()=>boolean}){
 const [saved,setSaved]=useState<Saved|null>(null);
 const [suffix,setSuffix]=useState('');
 const [consent,setConsent]=useState(false);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 const [error,setError]=useState(false);
 const valid=()=>currentOrgId()===orgId&&allowed();
 const accept=(d:Saved)=>{setSaved(d);setSuffix('');setConsent(false);};
 const load=async(signal?:AbortSignal)=>{
  const r=await apiFetch(base,{cache:'no-store',signal});
  if(!r.ok)throw new Error('Não foi possível consultar as notificações.');
  const d=await r.json() as Saved;if(valid()&&!signal?.aborted)accept(d);
 };
 useEffect(()=>{const c=new AbortController();setSaved(null);setMessage('');load(c.signal).catch(()=>{if(valid()&&!c.signal.aborted){setError(true);setMessage('Configuração indisponível.');}});return()=>c.abort();},[orgId]);
 const run=async(fn:()=>Promise<void>)=>{if(!valid()||busy)return;setBusy(true);setError(false);setMessage('');try{await fn();}catch(e){if(valid()){setError(true);setMessage(e instanceof Error?e.message:'Falha na operação.');}}finally{setBusy(false);}};
 const save=(enabled:boolean)=>run(async()=>{
  if(enabled&&(!consent||suffix!==saved?.phoneSuffix||!saved?.eligible))return;
  const r=await apiFetch(base,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled,confirmPhoneSuffix:enabled?suffix:undefined}),cache:'no-store'});
  if(!r.ok)throw new Error('Não foi possível salvar. Confira o telefone e o canal de gestão.');
  const d=await r.json() as Saved;if(valid()){accept(d);setMessage(enabled?'Notificações autorizadas.':'Notificações desativadas.');}
 });
 if(!valid())return null;
 return <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 space-y-3">
 <h4 className="font-semibold">Recebimento pelo WhatsApp</h4>
 <p className="text-xs text-zinc-400">Notificação semanal sem dados financeiros, PDF ou link de acesso. O relatório permanece no ZapFlow autenticado.</p>
 {saved&&<>
 <p className="text-sm">Status: {saved.enabled?'Autorizado':saved.configured?'Suspenso — revise o telefone':'Desativado'}</p>
 <p className="text-sm">Telefone cadastrado: {saved.phoneSuffix?'•••• '+saved.phoneSuffix:'Indisponível ou sem código do Brasil (+55)'}</p>
 <p className="text-xs text-zinc-400">{saved.eligible?'Canal de gestão Evolution disponível.':'Configure um canal Evolution conectado para Gestão, com saída automática. WhatsApp Cloud ainda não suportado.'}</p>
 {saved.reason==='another_owner_configured'&&<p className="text-sm text-amber-300">Outro proprietário já autorizou o recebimento nesta empresa.</p>}
 {!saved.enabled&&saved.eligible&&saved.phoneSuffix&&saved.reason!=='another_owner_configured'&&<>
 <label className="block text-sm">Confirme os quatro últimos dígitos<input className="mt-1 block rounded border border-zinc-700 bg-zinc-950 p-2" value={suffix} maxLength={4} inputMode="numeric" onChange={e=>setSuffix(e.target.value.replace(/[^0-9]/g,''))} disabled={busy}/></label>
 <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={consent} disabled={busy} onChange={e=>setConsent(e.target.checked)}/>Autorizo receber avisos no número cadastrado. Entendo que a conferência dos dígitos não comprova titularidade.</label>
 <Button variant="outline" disabled={busy||!consent||suffix!==saved.phoneSuffix} onClick={()=>save(true)}>Autorizar notificações</Button>
 </>}
 {saved.configured&&<Button variant="outline" disabled={busy} onClick={()=>save(false)}>Desativar notificações</Button>}
 <p className="text-xs text-zinc-400">Última tentativa: {saved.lastStatus?statuses[saved.lastStatus]||'Não confirmada':'Nenhuma registrada'}</p>
 </>}
 <Button variant="outline" disabled={busy} onClick={()=>run(()=>load())}>Consultar status</Button>
 {message&&<p role={error?'alert':'status'} className={error?'text-sm text-red-300':'text-sm text-emerald-300'}>{message}</p>}
 </section>;
}
