import React, { useEffect, useState } from 'react';
import { apiFetch, currentOrgId } from '@/src/lib/api';
import { Button } from '@/src/components/ui/button';
import { RefreshCw, Download } from 'lucide-react';
import type { ExecutiveOwnerReportService } from '../server/ExecutiveOwnerReportService.js';

import { ExecutiveOwnerHistory } from './ExecutiveOwnerHistory';
import { ExecutiveOwnerSchedule } from './ExecutiveOwnerSchedule';
import { ExecutiveOwnerDelivery } from './ExecutiveOwnerDelivery';
import { ExecutiveOwnerConversation } from './ExecutiveOwnerConversation';
import { ExecutiveOwnerInterventions } from './ExecutiveOwnerInterventions';
import { ExecutiveOwnerMonitoring } from './ExecutiveOwnerMonitoring';
import { ExecutiveOwnerAlerts } from './ExecutiveOwnerAlerts';

type Report = ReturnType<typeof ExecutiveOwnerReportService.read>;
const money=(n:number|null|undefined)=>typeof n==='number'&&Number.isFinite(n)?n.toLocaleString('pt-BR',{style:'currency',currency:'BRL'}):'Não disponível';
const pct=(n:number|null|undefined)=>typeof n==='number'&&Number.isFinite(n)?n.toLocaleString('pt-BR')+'%':'Não disponível';
const date=(s:string)=>s.split('-').reverse().join('/');
const period=(p:{start:string;end:string})=>date(p.start)+' a '+date(p.end);
const panel='rounded-xl border border-zinc-800 bg-zinc-900 p-4 space-y-3';
const metricLabels:Record<string,string>={missingOfficial:'Dias sem fechamento oficial',ambiguousDays:'Dias ambíguos',divergenceDays:'Dias com divergência',fallbackDays:'Dias com fonte alternativa',observedDays:'Dias observados',pairedAttainmentPercent:'Atingimento nos dias conciliáveis',pairedDays:'Dias com venda e cota',registeredEvents:'Demandas registradas',negativeRows:'Registros negativos',reviewRows:'Registros para revisão',pdvRowsWithoutSellerCode:'PDV sem código',observedCount:'Oportunidades observadas',approvedRuns:'Apurações aprovadas'};
export function canShowOwnerCenter():boolean {
  // Cosmetic only; the API enforces the owner role and authenticated tenant.
  try { return JSON.parse(localStorage.getItem('zappflow_user')||'null')?.role==='owner'; } catch { return false; }
}
export function ExecutiveOwnerCenter() {
  const orgId=currentOrgId();
  const [state,setState]=useState<{org:string|null;report:Report|null;error:string|null;loading:boolean}>({org:orgId,report:null,error:null,loading:true});
  const [revision,setRevision]=useState(0);
  const [selected,setSelected]=useState('');
  const [downloading,setDownloading]=useState(false);
  const [downloadError,setDownloadError]=useState<string|null>(null);
  const download=async()=>{
    const requestedOrg=currentOrgId();
    if(!requestedOrg||requestedOrg!==orgId||!canShowOwnerCenter()||downloading)return;
    setDownloading(true);setDownloadError(null);
    try{
      const response=await apiFetch('/api/executive/owner-report/pdf',{cache:'no-store'});
      if(!response.ok||!response.headers.get('content-type')?.includes('application/pdf'))throw new Error('Não foi possível baixar o PDF.');
      const blob=await response.blob();
      if(currentOrgId()!==requestedOrg||!canShowOwnerCenter())return;
      const url=URL.createObjectURL(blob);
      const anchor=document.createElement('a');
      anchor.href=url;anchor.download='relatorio-executivo.pdf';
      document.body.appendChild(anchor);
      try{anchor.click();}finally{anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
    }catch{if(currentOrgId()===requestedOrg)setDownloadError('Falha ao baixar PDF. Confira seu acesso e tente novamente.');}
    finally{setDownloading(false);}
  };
  useEffect(()=>{
    const controller=new AbortController();
    let active=true;
    setSelected('');
    setState({org:orgId,report:null,error:null,loading:true});
    if(!orgId||!canShowOwnerCenter()){setState({org:orgId,report:null,error:'Acesso exclusivo do proprietário.',loading:false});return ()=>controller.abort();}
    apiFetch('/api/executive/owner-report',{signal:controller.signal,cache:'no-store'}).then(async r=>{
      if(!r.ok)throw new Error(r.status===401||r.status===403?'Acesso exclusivo do proprietário.':'Não foi possível gerar o relatório.');
      const data=await r.json() as Report;
      if(data.schemaVersion!==1||!Array.isArray(data.diagnosis?.findings)||!Array.isArray(data.retailWeekly?.stores))throw new Error('Resposta de relatório incompatível.');
      if(active&&currentOrgId()===orgId&&canShowOwnerCenter())setState({org:orgId,report:data,error:null,loading:false});
    }).catch(e=>{if(active&&!controller.signal.aborted)setState({org:orgId,report:null,error:e instanceof Error?e.message:'Falha ao consultar relatório.',loading:false});});
    return ()=>{active=false;controller.abort();};
  },[orgId,revision]);
  const r=state.org===orgId&&canShowOwnerCenter()?state.report:null;
  const stores=r?.retailWeekly.stores||[];
  const filtered=stores.filter(s=>!selected||s.storeId===selected);
  const findings=r?.diagnosis.findings.filter(f=>!selected||f.storeId===selected||f.storeId===null)||[];
  return <div className="flex-1 overflow-y-auto p-4 md:p-6 text-zinc-100 space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-xl font-semibold">Central de Inteligência Executiva</h3><p className="text-sm text-zinc-400">Relatório sob demanda • leitura e recomendações</p></div><Button variant="outline" onClick={()=>setRevision(v=>v+1)} disabled={state.loading}><RefreshCw className="h-4 w-4 mr-2"/>Atualizar</Button></header>
    {r&&<div className="flex flex-wrap items-center gap-2"><Button variant="outline" onClick={download} disabled={downloading}><Download className="h-4 w-4 mr-2"/>{downloading?'Gerando PDF…':'Baixar PDF da rede completa'}</Button><span className="text-xs text-zinc-400">Confidencial • nova leitura dos dados; não aplica o filtro por loja.</span></div>}
    {orgId&&canShowOwnerCenter()&&<div key={orgId}><div className="space-y-4"><ExecutiveOwnerConversation orgId={orgId} allowed={canShowOwnerCenter}/><ExecutiveOwnerInterventions orgId={orgId} allowed={canShowOwnerCenter}/><ExecutiveOwnerAlerts orgId={orgId} allowed={canShowOwnerCenter}/><ExecutiveOwnerMonitoring orgId={orgId} allowed={canShowOwnerCenter}/><ExecutiveOwnerSchedule orgId={orgId} allowed={canShowOwnerCenter}/><ExecutiveOwnerDelivery orgId={orgId} allowed={canShowOwnerCenter}/><ExecutiveOwnerHistory orgId={orgId} allowed={canShowOwnerCenter}/></div></div>}
    {downloadError&&<p role="alert" className="text-sm text-red-300">{downloadError}</p>}
    {!r && <p role="status" className="text-sm text-zinc-400">{state.org!==orgId||state.loading?'Carregando relatório…':state.error||'Relatório indisponível.'}</p>}
    {r&&<>
      <section className={panel}><h4 className="font-semibold">Resumo executivo</h4><p className="text-xs text-zinc-400">Gerado em {new Date(r.generatedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})} • horário de Brasília</p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">{r.sections.map(s=><div key={s.pillar} className="border border-zinc-700 rounded-lg p-3"><div className="font-medium">{{commercial:'Comercial',operations:'Operações',finance:'Financeiro'}[s.pillar]}</div><div className="text-sm text-zinc-300">{({critical:'Crítico',attention:'Atenção',ok:'OK',unknown:'Sem dados'} as Record<string,string>)[s.health]||'Não confirmado'}</div><div className="text-xs text-zinc-400">{s.missingIndicators} indicadores indisponíveis</div></div>)}</div>
        <p className="text-sm">{r.diagnosis.findings.length} recomendações propostas na rede. Ausência de achados não comprova ausência de problemas.</p>
      </section>
      {r.interventionOutcomes&&<section className={panel}><h4 className="font-semibold">Intervenções da rede</h4>
        <p className="text-xs text-zinc-400">Fotografia das últimas 500 aprovações{r.interventionOutcomes.truncated?' (base parcial)':''}. Não representa o total semanal.</p>
        <p className="text-sm">{r.interventionOutcomes.submitted} aguardando validação · {r.interventionOutcomes.blockedDeclared} com impedimento declarado · {r.interventionOutcomes.impactAssessed} com avaliação registrada.</p>
        {r.interventionWeek&&<p className="text-sm">Eventos em {period(r.interventionWeek.period)}: {r.interventionWeek.submitted} entregas e {r.interventionWeek.validated} validações.</p>}
        {!!r.interventionLearning?.length&&<p className="text-sm">Histórico de comparações declaradas para {r.interventionLearning.length} achado(s) atual(is). Consulte a avaliação na intervenção correspondente; não há comprovação de eficácia.</p>}
      </section>}
      <label className="block text-sm">Filtrar por loja<select className="block mt-1 w-full max-w-sm rounded border border-zinc-700 bg-zinc-900 p-2" value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Todas as lojas</option>{stores.map(s=><option key={s.storeId} value={s.storeId}>{s.storeName}</option>)}</select></label>
      <section className={panel}><h4 className="font-semibold">Vendas e cotas por loja</h4><p className="text-xs text-zinc-400">Última semana completa: {period(r.retailWeekly.periods.current)} • anterior: {period(r.retailWeekly.periods.previous)}. Valores parciais, para metas e comissões; não são faturamento contábil. Sem comparação percentual entre semanas sem cobertura confirmada.</p>
        {filtered.length===0?<p className="text-sm text-zinc-400">Nenhuma loja ativa registrada.</p>:<div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-zinc-400"><tr>{['Loja','Vendas registradas','Semana anterior','Cota observada','Atingimento pareado','Dias pareados'].map(t=><th key={t} className="p-2 font-medium">{t}</th>)}</tr></thead><tbody>{filtered.map(s=><tr key={s.storeId} className="border-t border-zinc-800"><td className="p-2">{s.storeName}</td><td className="p-2">{money(s.current.recordedSales)}</td><td className="p-2">{money(s.previous.recordedSales)}</td><td className="p-2">{money(s.current.recordedQuota)}</td><td className="p-2">{pct(s.current.pairedAttainmentPercent)}</td><td className="p-2">{s.current.pairedDays}</td></tr>)}</tbody></table></div>}
      </section>
      <section className={panel}><h4 className="font-semibold">Riscos e oportunidades • plano sugerido</h4><p className="text-xs text-zinc-400">P1: integridade de registros. P2: investigação de oportunidades. Este diagnóstico não cria tarefas. Consulte as intervenções já vinculadas no acompanhamento.</p>
        {findings.length===0&&<p className="text-sm text-zinc-400">Sem achados nesta leitura; cobertura não confirmada.</p>}
        {findings.map(f=><article key={f.code+':'+(f.storeId||'network')} className="border border-zinc-700 rounded-lg p-3 space-y-2"><div className="text-sm font-semibold text-amber-300">{f.priority} · {f.storeId?stores.find(s=>s.storeId===f.storeId)?.storeName||'Loja':'Rede'}</div><p className="text-sm">{f.observation}</p>{f.hypothesis&&<p className="text-sm text-zinc-300">Hipótese: {f.hypothesis}</p>}<p className="text-sm">Ação sugerida: {f.action}</p><p className="text-xs text-zinc-400">Papel sugerido: {f.responsibleRole} · Prazo sugerido: {f.suggestedDays} dias</p><p className="text-sm">Critério de sucesso: {f.successCriterion}</p><details className="text-xs text-zinc-400"><summary className="cursor-pointer">Evidências</summary>{f.evidence.map((e,i)=><p key={i}>{metricLabels[e.metric]||e.metric}: {e.value} · {e.window} · {e.source}</p>)}</details></article>)}
      </section>
      <section className={panel}><h4 className="font-semibold">Estoque, clientes e comissões</h4><p className="text-xs text-zinc-400">Estoque é fotografia atual. CRM é uma amostra da rede. Comissão é do último mês encerrado, não da semana.</p>
        {r.stockEvidence.stores.filter(s=>!selected||s.storeId===selected).map(s=><p key={s.storeId} className="text-sm">{s.storeName}: {s.stock?.negativeRows??'sem dados'} registros negativos · {s.currentDemand.registeredEvents} demandas registradas na última semana (cobertura não confirmada)</p>)}
        <p className="text-sm">Rede: {r.customerEvidence.opportunities.observedCount} oportunidades paradas observadas (amostra limitada).</p><p className="text-sm">Comissão aprovada da rede ({r.commissionEvidence.month}): {money(r.commissionEvidence.runs.approvedAmount)}. Pagamento não confirmado.</p>
      </section>
      <details className={panel}><summary className="cursor-pointer font-medium">Limitações das fontes</summary>{[...r.limitations,...r.retailWeekly.limitations,...r.stockEvidence.limitations,...r.customerEvidence.limitations,...r.commissionEvidence.limitations,...r.sellerEvidence.limitations,...r.diagnosis.limitations].map((s,i)=><p key={i} className="text-sm text-zinc-400">{s}</p>)}</details>
    </>}
  </div>;
}
