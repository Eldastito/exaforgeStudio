import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { apiFetch } from '@/src/lib/api';
import { toast } from '@/src/lib/toast';
import { defaultReleaseSelection, releaseTargetLabel } from './sellerCodeLabels';

// Faxina das matrículas de PALPITE: pessoas cuja matrícula oficial nunca vendeu no caixa (número antigo da
// "próxima matrícula"). Enquanto ficam nesses números, o vendedor novo que recebe o mesmo número da Alterdata não
// consegue ser cadastrado. Liberar não apaga ninguém. Some sozinho quando não há palpite.
export function GuessedCodesCard({ onChanged }: { onChanged?: () => void }) {
  const [people, setPeople] = useState<any[] | null>(null);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  // Vendas do caixa atrasadas: "nunca vendeu" não é confiável — o servidor recusa liberar (sales_stale).
  const [salesStale, setSalesStale] = useState<{ lastOkAt: string | null } | null>(null);
  const load = useCallback(() => {
    apiFetch('/api/retailops/sellers/identity/guessed-codes').then(r => (r.ok ? r.json() : null))
      .then(d => { const list = Array.isArray(d?.people) ? d.people : []; setPeople(list); setPicked(new Set(defaultReleaseSelection(list))); setSalesStale(d?.salesFreshness?.stale ? { lastOkAt: d.salesFreshness.lastOkAt || null } : null); })
      .catch(() => setPeople([]));
  }, []);
  useEffect(() => { load(); }, [load]);
  if (!people || people.length === 0) return null;

  const toggle = (id: string) => setPicked(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const release = async () => {
    const ids = [...picked];
    if (!ids.length) { toast.error('Marque quem vai ter o código liberado.'); return; }
    if (!window.confirm(`Liberar a matrícula de ${ids.length} pessoa${ids.length === 1 ? '' : 's'}?\n\nNinguém é apagado: cada uma continua com nome, lojas, escala e histórico. Quem tem um código do caixa ligado passa para ele; quem não tem fica "sem código do caixa" até o código real vender.`)) return;
    setBusy(true);
    try {
      const r = await apiFetch('/api/retailops/sellers/identity/release-codes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sellerIds: ids }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { toast.error(d.error || 'Não foi possível liberar.'); return; }
      const results: any[] = Array.isArray(d.results) ? d.results : [];
      const ok = results.filter(x => x.ok).length, fail = results.filter(x => !x.ok);
      if (ok) toast.success(`${ok} matrícula${ok === 1 ? '' : 's'} liberada${ok === 1 ? '' : 's'}.`);
      for (const f of fail.slice(0, 3)) toast.error(f.error || 'Não foi possível liberar uma delas.');
      load(); onChanged?.();
    } finally { setBusy(false); }
  };
  const old = people.filter(p => !p.recent).length;
  return (
    <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/5 p-3">
      <div className="text-sm font-medium text-zinc-200">Matrículas de palpite <span className="text-[11px] font-normal text-zinc-500">— {people.length} pessoa{people.length === 1 ? '' : 's'} com matrícula que nunca vendeu no caixa{old !== people.length ? ` · ${people.length - old} cadastrada${people.length - old === 1 ? '' : 's'} há menos de 30 dias` : ''}</span></div>
      <p className="mt-1 text-[11px] text-zinc-400">Esses números vieram da antiga sugestão de "próxima matrícula". A Alterdata dá os mesmos números aos vendedores novos, e aí o cadastro do novo é recusado. Liberar tira a pessoa do número sem apagar nada dela.</p>
      {salesStale && (
        <p className="mt-1 text-[11px] text-amber-300">As vendas do caixa não chegam da Alterdata {salesStale.lastOkAt ? `desde ${new Date(`${salesStale.lastOkAt.replace(' ', 'T')}Z`).toLocaleString('pt-BR')}` : 'há mais de 24 horas'}. Liberar fica travado até a sincronização voltar: sem as vendas em dia, um código real pode parecer palpite.</p>
      )}
      <button onClick={() => setOpen(v => !v)} className="mt-1 text-[11px] text-rose-300 hover:underline">{open ? 'Esconder' : 'Ver e liberar'}</button>
      {open && (
        <div className="mt-2 space-y-1">
          {people.map((p: any) => (
            <label key={p.sellerId} className="flex flex-wrap items-center gap-2 text-[12px] text-zinc-300">
              <input type="checkbox" checked={picked.has(p.sellerId)} onChange={() => toggle(p.sellerId)} />
              <span className="font-medium text-zinc-200">{p.name}</span>
              <span className="font-mono text-zinc-400">{p.matricula}</span>
              {p.stores?.length > 0 && <span className="text-zinc-500">· {p.stores.join(', ')}</span>}
              <span className="text-zinc-500">· {releaseTargetLabel(p)}</span>
              {p.recent && <span className="text-amber-300">· cadastrado há {p.ageDays} dia{p.ageDays === 1 ? '' : 's'}: pode ser código real que ainda não vendeu</span>}
            </label>
          ))}
          <button disabled={busy || picked.size === 0 || !!salesStale} onClick={release} className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-rose-700/80 px-2.5 py-1 text-[12px] text-white hover:bg-rose-600 disabled:opacity-40">
            {busy && <Loader2 className="h-3 w-3 animate-spin" />} Liberar {picked.size} marcada{picked.size === 1 ? '' : 's'}
          </button>
        </div>
      )}
    </div>
  );
}
