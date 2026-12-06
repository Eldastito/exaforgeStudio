import React,{useState} from 'react';
import type {ExecutiveOwnerInterventionGovernanceService as G} from '@/src/server/ExecutiveOwnerInterventionGovernanceService';
type Data=ReturnType<typeof G.monitoring>['mobilization'];
type Summary=Data['company'];
const fmt=(n:number|null)=>n===null||!Number.isFinite(n)?'Sem dados':n.toLocaleString('pt-BR',{maximumFractionDigits:2})+' min';
function Measures({s}:{s:Summary}){
 const measures=[['Recebimento',s.receipt],['Mobilização',s.mobilization],['Resposta total',s.totalResponse]] as const;
 return <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">{measures.map(([label,m])=><div key={label} className="rounded border border-zinc-700 p-3"><p className="text-xs text-zinc-400">{label} · média</p><p className="text-lg font-semibold">{fmt(m.meanMinutes)}</p><p className="text-xs">Mediana: {fmt(m.medianMinutes)}</p><p className="text-xs text-zinc-400">{m.samples} pares válidos / {s.approved} aprovações</p></div>)}</div>;
}
function Coverage({s}:{s:Summary}){
 const rows=[['Aprovações consultadas',s.approved],['Aguardando recebimento',s.awaitingReceipt],['Recebidas sem início',s.awaitingStart],['Encerradas incompletas',s.closedIncomplete],['Excluídas para revisão',s.excludedReview],['Cronologia inválida detectada',s.invalidChronology]] as const;
 return <dl className="grid grid-cols-2 md:grid-cols-3 gap-2 text-sm">{rows.map(([label,n])=><div className="rounded border border-zinc-700 p-2" key={label}><dt className="text-xs text-zinc-400">{label}</dt><dd className="font-semibold">{n}</dd></div>)}</dl>;
}
export function ExecutiveOwnerMobilization({data}:{data:Data|undefined}){
 const [dimension,setDimension]=useState('company');
 const [selected,setSelected]=useState('');
 if(!data?.company||!Array.isArray(data.byScope)||!Array.isArray(data.byResponsible)||!Array.isArray(data.limitations))return <p className="text-xs text-amber-300">Indicadores de mobilização indisponíveis nesta consulta.</p>;
 const groups=dimension==='scope'?data.byScope:dimension==='person'?data.byResponsible:[];
 const group=groups.find(g=>g.id===selected);
 const summary=dimension==='company'?data.company:group;
 return <section className="rounded-lg border border-zinc-700 p-3 space-y-3">
 <h5 className="font-semibold">Capacidade de resposta operacional</h5>
 <p className="text-xs text-zinc-400">Tempo corrido entre registros de delegação, ciência e início declarado. Base independente dos filtros da lista abaixo; sem ranking de desempenho.</p>
 {data.truncated&&<p role="alert" className="text-xs text-amber-300">Amostra parcial: últimas 500 vinculações.</p>}
 <div className="grid gap-2 sm:grid-cols-2"><label className="text-sm">Visão<select className="block w-full rounded border border-zinc-700 bg-zinc-900 p-2" value={dimension} onChange={e=>{setDimension(e.target.value);setSelected('');}}><option value="company">Empresa — consolidado consultado</option><option value="scope">Unidade / escopo</option><option value="person">Responsável</option></select></label>
 {dimension!=='company'&&<label className="text-sm">{dimension==='scope'?'Escopo':'Responsável'}<select className="block w-full rounded border border-zinc-700 bg-zinc-900 p-2" value={group?.id??''} onChange={e=>setSelected(e.target.value)}><option value="">Selecione</option>{groups.map(g=><option key={g.id} value={g.id}>{g.label} ({g.approved} aprovações)</option>)}</select></label>}</div>
 {summary?<><Measures s={summary}/><Coverage s={summary}/></>:<p className="text-sm text-zinc-400">{groups.length?'Selecione um grupo para consultar os indicadores.':'Nenhum grupo disponível nesta consulta.'}</p>}
 <details className="text-xs text-zinc-400"><summary>Metodologia e limitações</summary>{data.limitations.map((l,i)=><p key={i}>{l}</p>)}<p>As três médias podem ter amostras diferentes; não some médias de recebimento e mobilização para obter a resposta total.</p></details>
 </section>;
}
