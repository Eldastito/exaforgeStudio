import React,{useEffect,useState} from 'react';
import {apiFetch,currentOrgId} from '@/src/lib/api';
import {Button} from '@/src/components/ui/button';
type Source={service:string;period:string;generatedAt?:string;reportId?:string};
type Answer={text:string;intent:string|null;sources:Source[];limitations:string[]};
type Entry={question:string;answer:Answer};
const questions=['Quais são minhas prioridades?','Resumo executivo','Vendas e cotas','Problemas no estoque','Comissões','Oportunidades no CRM','Qualidade dos dados','Relatórios anteriores','Problemas recorrentes'];
export function ExecutiveOwnerConversation({orgId,allowed}:{orgId:string;allowed:()=>boolean}){
 const [question,setQuestion]=useState('');
 const [entries,setEntries]=useState<Entry[]>([]);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [history,setHistory]=useState<{id:string;period:{start:string;end:string}}[]>([]);
 const [selected,setSelected]=useState('');
 const valid=()=>currentOrgId()===orgId&&allowed();
 useEffect(()=>{
  const c=new AbortController();setEntries([]);setHistory([]);setSelected('');setError('');
  apiFetch('/api/executive/owner-history',{cache:'no-store',signal:c.signal}).then(async r=>{
   if(!r.ok)return;const d=await r.json();if(valid()&&!c.signal.aborted&&Array.isArray(d.items))setHistory(d.items);
  }).catch(()=>{});
  return()=>c.abort();
 },[orgId]);
 const ask=async(q:string)=>{
  q=q.trim();if(!q||q.length>1000||busy||!valid())return;
  setBusy(true);setError('');
  try{
   const r=await apiFetch('/api/executive/owner-conversation',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:q,...(selected?{reportId:selected}:{})})});
   if(!r.ok)throw new Error('Não foi possível consultar. Confira sua autorização e tente novamente.');
   const a=await r.json() as Answer;
   if(typeof a.text!=='string'||!Array.isArray(a.sources)||!Array.isArray(a.limitations))throw new Error('Resposta indisponível.');
   if(valid()){setEntries(e=>[...e.slice(-19),{question:q,answer:a}]);setQuestion('');}
  }catch(e){if(valid())setError(e instanceof Error?e.message:'Falha na consulta.');}
  finally{setBusy(false);}
 };
 if(!valid())return null;
 return <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 space-y-3">
 <h4 className="font-semibold">Converse com seus relatórios</h4>
 <p className="text-xs text-zinc-400">Consultas fundamentadas, somente leitura. Rede completa; sem análise livre, execução de ações ou memória de conversa entre sessões. Cada pergunta é independente.</p>
 <label className="block text-sm">Relatório de referência<select className="block mt-1 bg-zinc-950 border border-zinc-700 rounded p-2 w-full" value={selected} disabled={busy} onChange={e=>setSelected(e.target.value)}>
 <option value="">Panorama atual / última semana completa</option>
 {history.map(h=><option key={h.id} value={h.id}>{h.period.start} a {h.period.end} (histórico)</option>)}
 </select></label>
 {selected&&<p className="text-xs text-zinc-400">Histórico selecionado: consulte achados e recorrências. Indicadores detalhados ficam no PDF histórico.</p>}
 <div className="flex flex-wrap gap-2">{(selected?['Relatórios anteriores','Problemas recorrentes']:questions).map(q=><Button key={q} variant="outline" size="sm" disabled={busy} onClick={()=>ask(q)}>{q}</Button>)}</div>
 <div className="space-y-3 max-h-[600px] overflow-y-auto" aria-live="polite">{entries.map((e,i)=><article key={i} className="border border-zinc-700 rounded-lg p-3 space-y-2">
 <p className="font-medium text-sm">{e.question}</p><p className="text-sm whitespace-pre-wrap break-words">{e.answer.text}</p>
 {e.answer.sources.length>0&&<details className="text-xs text-zinc-400"><summary>Fontes consultadas</summary>{e.answer.sources.map((s,j)=><p key={j}>{s.service} · {s.period}{s.generatedAt?' · Gerado em '+s.generatedAt:''}</p>)}</details>}
 <details className="text-xs text-zinc-400"><summary>Limitações</summary>{e.answer.limitations.map((l,j)=><p key={j}>{l}</p>)}</details>
 </article>)}</div>
 <textarea className="block w-full bg-zinc-950 border border-zinc-700 rounded p-2 text-sm" rows={2} maxLength={1000} value={question} onChange={e=>setQuestion(e.target.value)} placeholder="Pergunte sobre seus indicadores..." disabled={busy}/>
 <div className="flex flex-wrap gap-2"><Button disabled={busy||!question.trim()} onClick={()=>ask(question)}>{busy?'Consultando...':'Consultar'}</Button><Button variant="outline" disabled={busy||!entries.length} onClick={()=>setEntries([])}>Limpar conversa</Button></div>
 {error&&<p role="alert" className="text-sm text-red-300">{error}</p>}
 </section>;
}
