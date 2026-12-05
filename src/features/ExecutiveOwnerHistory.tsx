import React,{useEffect,useState} from 'react';
import {apiFetch,currentOrgId} from '@/src/lib/api';
import {Button} from '@/src/components/ui/button';
type Item={id:string;createdAt:string;period:{start:string;end:string};expiresAt:string};
type Finding={code:string;storeId:string|null;priority:string;observation:string};
type Detail=Item&{findings:Finding[];recurring:Finding[];limitations:string[]};
const base='/api/executive/owner-history';
const date=(s:string)=>s.slice(0,10).split('-').reverse().join('/');
export function ExecutiveOwnerHistory({orgId,allowed}:{orgId:string;allowed:()=>boolean}){
  const [items,setItems]=useState<Item[]>([]);
  const [detail,setDetail]=useState<Detail|null>(null);
  const [busy,setBusy]=useState(false);
  const [loaded,setLoaded]=useState(false);
  const [message,setMessage]=useState('');
  const valid=()=>currentOrgId()===orgId&&allowed();
  const load=async(signal?:AbortSignal)=>{
    const r=await apiFetch(base,{cache:'no-store',signal});
    if(!r.ok)throw new Error('Histórico indisponível.');
    const data=await r.json();
    if(valid()&&!signal?.aborted){setItems(data.items);setLoaded(true);}
  };
  useEffect(()=>{
    const c=new AbortController();setItems([]);setDetail(null);setLoaded(false);setMessage('');
    load(c.signal).catch(()=>{if(valid()&&!c.signal.aborted)setMessage('Não foi possível consultar o histórico.');});
    return()=>c.abort();
  },[orgId]);
  const run=async(fn:()=>Promise<void>)=>{
    if(!valid()||busy)return;
    setBusy(true);setMessage('');
    try{await fn();}catch(e){if(valid())setMessage(e instanceof Error?e.message:'Falha na operação.');}finally{setBusy(false);}
  };
  const capture=()=>run(async()=>{
    const r=await apiFetch(base,{method:'POST',cache:'no-store'});
    if(!r.ok)throw new Error('Não foi possível registrar a semana.');
    const data=await r.json();
    if(!valid())return;
    setMessage(data.created?'Relatório registrado.':'Já existe um registro desta semana; conteúdo anterior preservado.');
    await load();
  });
  const inspect=(id:string)=>run(async()=>{
    setDetail(null);
    const r=await apiFetch(base+'/'+encodeURIComponent(id),{cache:'no-store'});
    if(!r.ok)throw new Error('Relatório indisponível.');
    const d=await r.json();if(valid())setDetail(d);
  });
  const download=(id:string)=>run(async()=>{
    const r=await apiFetch(base+'/'+encodeURIComponent(id)+'/pdf',{cache:'no-store'});
    if(!r.ok||!r.headers.get('content-type')?.includes('application/pdf'))throw new Error('Não foi possível baixar o PDF histórico.');
    const blob=await r.blob();if(!valid())return;
    const url=URL.createObjectURL(blob);const a=document.createElement('a');
    a.href=url;a.download='relatorio-executivo-historico.pdf';document.body.appendChild(a);
    try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  });
  if(!valid())return null;
  return <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 space-y-3">
    <h4 className="font-semibold">Memória Executiva Empresarial</h4>
    <p className="text-xs text-zinc-400">Captura manual ou agendada da última semana completa e do panorama atual. Um registro por semana, sem sobrescrita. Acesso por 180 dias; exclusão física ainda não automatizada.</p>
    <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={capture}>Registrar semana atualizada</Button><Button variant="outline" disabled={busy} onClick={()=>run(()=>load())}>Atualizar histórico</Button></div>
    {message&&<p role="status" className="text-sm text-zinc-300">{message}</p>}
    {!loaded&&!message&&<p className="text-sm text-zinc-400">Consultando histórico...</p>}
    {loaded&&items.length===0&&<p className="text-sm text-zinc-400">Nenhum relatório registrado.</p>}
    {items.map(i=><article key={i.id} className="border-t border-zinc-800 pt-3 flex flex-wrap items-center justify-between gap-2"><div><p className="text-sm">{date(i.period.start)} a {date(i.period.end)}</p><p className="text-xs text-zinc-400">Capturado em {date(i.createdAt)} · acesso até {date(i.expiresAt)}</p></div><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={busy} onClick={()=>inspect(i.id)}>Consultar</Button><Button variant="outline" size="sm" disabled={busy} onClick={()=>download(i.id)}>PDF histórico</Button></div></article>)}
    {detail&&<div className="border border-zinc-700 rounded-lg p-3 space-y-2"><h5 className="font-medium">Achados de {date(detail.period.start)} a {date(detail.period.end)}</h5><p className="text-sm">{detail.findings.length} achados · {detail.recurring.length} registrados também na semana imediatamente anterior.</p>{detail.findings.map(f=><p key={f.code+':'+f.storeId} className="text-sm">{f.priority} — {f.observation} {detail.recurring.some(x=>x.code===f.code&&x.storeId===f.storeId)&&<span className="text-amber-300">· Recorrente</span>}</p>)}{detail.limitations.map((l,i)=><p key={i} className="text-xs text-zinc-400">{l}</p>)}<Button variant="outline" size="sm" onClick={()=>setDetail(null)}>Fechar detalhes</Button></div>}
  </section>;
}
