import React, { useState, useEffect, useCallback } from 'react';
import { initializeApp } from 'firebase/app';
import { getAuth, signInWithPopup, signInWithRedirect, GoogleAuthProvider, onAuthStateChanged, User } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { HardDrive, Webhook as WebhookIcon, Link2, Plus, Download, RefreshCw, X, Play, Trash2, AlertTriangle, ShieldCheck, Copy, Check, RotateCcw, Activity } from 'lucide-react';
import { Button } from '@/src/components/ui/button';
import { apiFetch } from '@/src/lib/api';
import { toast, confirmDialog } from '@/src/lib/toast';
import { FiscalInboundConnectorPanel } from './FiscalInboundConnectorPanel';

let app;
try {
  app = initializeApp(firebaseConfig);
} catch (e: any) {
  // If already initialized
}
const auth = getAuth(app);

const provider = new GoogleAuthProvider();
provider.addScope('https://www.googleapis.com/auth/drive.file');
provider.addScope('https://www.googleapis.com/auth/calendar.events');
provider.addScope('https://www.googleapis.com/auth/spreadsheets');
provider.addScope('https://www.googleapis.com/auth/gmail.send');

// Traduz os erros mais comuns do Firebase Auth para uma mensagem acionável.
function explainAuthError(err: any): string {
  const code = err?.code || '';
  switch (code) {
    case 'auth/unauthorized-domain':
      return `Este domínio (${window.location.hostname}) não está autorizado no projeto Firebase "${(firebaseConfig as any).projectId}". ` +
        `ATENÇÃO: precisa ser exatamente esse projeto (${(firebaseConfig as any).projectId}), não outro. ` +
        `Abra https://console.firebase.google.com/project/${(firebaseConfig as any).projectId}/authentication/settings → Authorized domains → Add domain → "${window.location.hostname}".`;
    case 'auth/operation-not-allowed':
      return 'O provedor Google não está habilitado. Ative em Firebase Console → Authentication → Sign-in method → Google.';
    case 'auth/popup-blocked':
      return 'O navegador bloqueou o popup. Permita popups para este site e tente de novo (vamos tentar via redirecionamento).';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'A janela de login foi fechada antes de concluir. Tente novamente.';
    case 'auth/configuration-not-found':
      return 'Configuração de Authentication não encontrada no projeto Firebase. Habilite o Google Sign-in no console.';
    default:
      return `Não foi possível conectar ao Google${code ? ` (${code})` : ''}: ${err?.message || 'erro desconhecido'}. ` +
        'Se os escopos (Drive/Calendar/Sheets/Gmail) ainda não passaram pela verificação do Google, só "usuários de teste" conseguem entrar.';
  }
}

export function IntegrationsView() {
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [webhooks, setWebhooks] = useState<any[]>([]);
  const [backups, setBackups] = useState<any[]>([]);
  const [showWebhookModal, setShowWebhookModal] = useState(false);
  const [webhookForm, setWebhookForm] = useState({ name: '', url: '', secret: '' });
  const [isBackingUp, setIsBackingUp] = useState(false);
  const [backupCfg, setBackupCfg] = useState<{ enabled: boolean; frequency: string; retention: number; toDrive: boolean; lastRun: string | null }>({ enabled: false, frequency: 'daily', retention: 30, toDrive: true, lastRun: null });
  const [savingBackupCfg, setSavingBackupCfg] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);
  const [googleStatus, setGoogleStatus] = useState<{ configured: boolean; connected: boolean; email: string; name: string } | null>(null);
  const [driveBusy, setDriveBusy] = useState<string | null>(null);
  const [waWebhook, setWaWebhook] = useState<{ url: string; enforced: boolean; usingEnv: boolean; lastHit?: { at: number; ok: boolean; reason: string } | null } | null>(null);
  const [waCopied, setWaCopied] = useState(false);

  const [auto, setAuto] = useState({ logOrders: false, emailAppointments: false, emailOrders: false, liveSync: false });
  const [syncLastRun, setSyncLastRun] = useState<string | null>(null);
  const loadGoogleStatus = () => {
    apiFetch('/api/integrations/google/status').then(r => r.json()).then(setGoogleStatus).catch(() => {});
    apiFetch('/api/integrations/google/automations').then(r => r.json()).then(d => { setAuto({ logOrders: !!d.logOrders, emailAppointments: !!d.emailAppointments, emailOrders: !!d.emailOrders, liveSync: !!d.syncEnabled }); setSyncLastRun(d.syncLastRun || null); }).catch(() => {});
  };
  const toggleAuto = async (key: 'logOrders' | 'emailAppointments' | 'emailOrders' | 'liveSync') => {
    const next = { ...auto, [key]: !auto[key] };
    setAuto(next);
    try {
      await apiFetch('/api/integrations/google/automations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [key]: next[key] }) });
    } catch { setAuto(auto); toast.error('Erro ao salvar.'); }
  };
  const [syncBusy, setSyncBusy] = useState(false);
  const syncNow = async () => {
    setSyncBusy(true);
    try {
      const res = await apiFetch('/api/integrations/google/sheets/sync-now', { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(d.error || 'Falha ao sincronizar.'); return; }
      setAuto((a) => ({ ...a, liveSync: true }));
      setSyncLastRun(new Date().toISOString());
      toast.success('Painel sincronizado! Abrindo a planilha...');
      if (d.sheetUrl) window.open(d.sheetUrl, '_blank');
    } catch { toast.error('Falha ao sincronizar.'); }
    finally { setSyncBusy(false); }
  };
  const connectGoogle = async () => {
    setGoogleError(null);
    try {
      const d = await apiFetch('/api/integrations/google/login-url').then(r => r.json());
      if (d.url) { window.location.href = d.url; } else { setGoogleError(d.error || 'Integração Google não configurada no servidor.'); }
    } catch { setGoogleError('Não foi possível iniciar a conexão com o Google.'); }
  };
  const disconnectGoogle = async () => {
    if (!(await confirmDialog('Desconectar a conta Google?', { danger: true }))) return;
    try { await apiFetch('/api/integrations/google/disconnect', { method: 'POST' }); loadGoogleStatus(); } catch {}
  };
  const [sheetsBusy, setSheetsBusy] = useState<string | null>(null);
  const exportSheets = async (dataset: 'orders' | 'contacts' | 'appointments' | 'summary') => {
    setSheetsBusy(dataset);
    try {
      const res = await apiFetch('/api/integrations/google/sheets/export', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dataset }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(d.error || 'Falha ao exportar.'); return; }
      toast.success(`Planilha criada (${d.count} linhas)! Abrindo...`);
      if (d.url) window.open(d.url, '_blank');
    } catch { toast.error('Falha ao exportar.'); }
    finally { setSheetsBusy(null); }
  };
  const [gmailBusy, setGmailBusy] = useState(false);
  const sendGmailTest = async () => {
    setGmailBusy(true);
    try {
      const res = await apiFetch('/api/integrations/google/gmail/test', { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(d.error || 'Falha ao enviar o e-mail.'); return; }
      toast.success('E-mail de teste enviado! Confira sua caixa de entrada. ✉️');
    } catch { toast.error('Falha ao enviar o e-mail.'); }
    finally { setGmailBusy(false); }
  };
  const sendBackupToDrive = async (id: string) => {
    setDriveBusy(id);
    try {
      const res = await apiFetch(`/api/integrations/backups/${id}/drive`, { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(d.error || 'Falha ao enviar ao Drive.'); return; }
      toast.success('Backup enviado ao Google Drive! ✅');
    } catch { toast.error('Falha ao enviar ao Drive.'); }
    finally { setDriveBusy(null); }
  };

  const loadWaWebhook = () => {
    apiFetch('/api/integrations/whatsapp-webhook').then(r => r.json()).then(setWaWebhook).catch(() => {});
  };
  useEffect(() => { loadWaWebhook(); }, []);

  const copyWaUrl = () => {
    if (!waWebhook) return;
    navigator.clipboard?.writeText(waWebhook.url);
    setWaCopied(true); setTimeout(() => setWaCopied(false), 1800);
  };
  const toggleWaEnforce = async () => {
    if (!waWebhook) return;
    const next = !waWebhook.enforced;
    if (next && !window.confirm('Ativar a exigência do segredo? IMPORTANTE: só ative DEPOIS de colar a URL com ?secret=... na Evolution, senão as mensagens param de entrar. Continuar?')) return;
    try {
      const res = await apiFetch('/api/integrations/whatsapp-webhook/enforce', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: next }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(d.error || 'Erro ao alterar.'); return; }
      toast.success(next ? 'Segredo do webhook EXIGIDO.' : 'Exigência desativada.');
      loadWaWebhook();
    } catch { toast.error('Erro ao alterar.'); }
  };
  const rotateWaSecret = async () => {
    if (!window.confirm('Gerar um novo segredo? A URL antiga deixa de valer; você terá que colar a nova na Evolution.')) return;
    try {
      const res = await apiFetch('/api/integrations/whatsapp-webhook/rotate', { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(d.error || 'Erro ao girar.'); return; }
      toast.success('Novo segredo gerado. Atualize a URL na Evolution.');
      loadWaWebhook();
    } catch { toast.error('Erro ao girar.'); }
  };

  const loadData = () => {
    apiFetch('/api/integrations/webhooks').then(r => r.json()).then(d => setWebhooks(Array.isArray(d) ? d : [])).catch(console.error);
    apiFetch('/api/integrations/backups').then(r => r.json()).then(d => setBackups(Array.isArray(d) ? d : [])).catch(console.error);
    apiFetch('/api/integrations/backups/settings').then(r => r.json()).then(d => { if (d && typeof d === 'object' && !d.error) setBackupCfg({ enabled: !!d.enabled, frequency: d.frequency || 'daily', retention: d.retention ?? 30, toDrive: !!d.toDrive, lastRun: d.lastRun || null }); }).catch(console.error);
  };

  const saveBackupCfg = async (patch: Partial<typeof backupCfg>) => {
    const next = { ...backupCfg, ...patch };
    setBackupCfg(next);
    setSavingBackupCfg(true);
    try {
      const r = await apiFetch('/api/integrations/backups/settings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next.enabled, frequency: next.frequency, retention: next.retention, toDrive: next.toDrive }),
      });
      if (!r.ok) toast.error('Não foi possível salvar a configuração de backup.');
    } catch { toast.error('Não foi possível salvar a configuração de backup.'); }
    finally { setSavingBackupCfg(false); }
  };

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setGoogleUser(user);
    });
    loadData();
    loadGoogleStatus();
    // Retorno do callback OAuth do Google (?google=conectado|erro).
    try {
      const u = new URL(window.location.href);
      const g = u.searchParams.get('google');
      if (g) {
        if (g === 'conectado') toast.success('Google conectado! ✅'); else toast.error('Não foi possível conectar ao Google.');
        u.searchParams.delete('google');
        window.history.replaceState({}, '', u.pathname + u.search);
        loadGoogleStatus();
      }
    } catch {}
    const interval = setInterval(loadData, 5000); // Polling for backup status
    return () => { unsub(); clearInterval(interval); };
  }, []);

  const handleGoogleSignIn = async () => {
    setGoogleError(null);
    try {
      await signInWithPopup(auth, provider);
    } catch (e: any) {
      console.error('[GoogleLogin]', e?.code, e?.message);
      // Popup bloqueado/fechado: tenta o fluxo por redirecionamento (mais robusto).
      if (e?.code === 'auth/popup-blocked' || e?.code === 'auth/cancelled-popup-request') {
        try { await signInWithRedirect(auth, provider); return; } catch (e2: any) {
          setGoogleError(explainAuthError(e2));
          return;
        }
      }
      setGoogleError(explainAuthError(e));
    }
  };

  const handleGoogleSignOut = async () => {
    await auth.signOut();
  };

  const handleGenerateBackup = async () => {
    setIsBackingUp(true);
    try {
      await apiFetch('/api/integrations/backups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'manual' })
      });
      loadData();
    } catch (e) {} finally {
      setIsBackingUp(false);
    }
  };

  // Download autenticado: apiFetch adiciona o Bearer; baixa via blob (window.location
  // não enviava o token, então o download retornava 401).
  const handleDownloadBackup = async (id: string) => {
    try {
      const res = await apiFetch(`/api/integrations/backups/${id}/download`);
      if (!res.ok) { toast.error('Não foi possível baixar o backup.'); return; }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `backup-${id}.json`; a.click();
      URL.revokeObjectURL(url);
    } catch (e) { toast.error('Não foi possível baixar o backup.'); }
  };

  const [restoringId, setRestoringId] = useState<string | null>(null);
  const handleRestoreBackup = async (id: string) => {
    // Dupla confirmação — operação sobrescreve os dados atuais.
    if (!(await confirmDialog('Restaurar este backup vai SUBSTITUIR seus dados atuais (contatos, conversas, pedidos, catálogo) pelo estado deste arquivo. Antes de sobrescrever, geramos um backup de segurança automático. Deseja continuar?', { danger: true, confirmText: 'Continuar' }))) return;
    if (!(await confirmDialog('Tem certeza absoluta? Esta ação substitui os dados atuais da sua conta pelo backup selecionado.', { danger: true, confirmText: 'Restaurar agora' }))) return;
    setRestoringId(id);
    try {
      const r = await apiFetch(`/api/integrations/backups/${id}/restore`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { toast.success('Backup restaurado. Recarregue a página para ver os dados restaurados.'); loadData(); }
      else toast.error(d?.error || 'Falha ao restaurar o backup.');
    } catch { toast.error('Falha ao restaurar o backup.'); }
    finally { setRestoringId(null); }
  };

  const handleDeleteBackup = async (id: string) => {
    if (!(await confirmDialog('Apagar este backup? Esta ação é permanente.', { danger: true, confirmText: 'Excluir' }))) return;
    try {
      await apiFetch(`/api/integrations/backups/${id}`, { method: 'DELETE' });
      loadData();
    } catch (e) {}
  };

  const handleAddWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/integrations/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(webhookForm)
      });
      setShowWebhookModal(false);
      setWebhookForm({ name: '', url: '', secret: '' });
      loadData();
    } catch(e) {}
  };

  const handleTestWebhook = async (id: string) => {
    try {
      const res = await apiFetch(`/api/integrations/webhooks/${id}/test`, { method: 'POST' });
      const data = await res.json();
      toast.info(`Webhook teste: ${data.status}`);
      loadData();
    } catch (e) {}
  };

  return (
    <div className="flex-1 overflow-auto p-6 bg-zinc-950">
      <div className="mb-6">
        <p className="zf-kicker mb-1">Conexões Externas</p>
        <h2 className="zf-page-title flex items-center gap-2">
          <Link2 className="w-6 h-6" style={{ color: 'var(--color-flow)' }} />
          Integrações e Backups
        </h2>
        <p className="text-zinc-400 text-sm mt-1">Gerencie integrações com Google e Webhooks</p>
      </div>

      <AlterdataConnectorPanel />

      <FiscalInboundConnectorPanel />

      {/* Segurança do Webhook do WhatsApp */}
      {waWebhook && (
        <div className="mb-6 p-6 rounded-xl border border-zinc-800 bg-zinc-900/50">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3">
              <ShieldCheck className={`w-6 h-6 ${waWebhook.enforced ? 'text-emerald-400' : 'text-amber-400'}`} />
              <div>
                <h3 className="font-semibold text-zinc-100">Segurança do WhatsApp (Webhook)</h3>
                <p className="text-sm text-zinc-400">
                  {waWebhook.enforced
                    ? 'Protegido: o webhook exige o segredo. ✅'
                    : 'Aberto: qualquer um poderia chamar o webhook. Recomendado proteger.'}
                </p>
              </div>
            </div>
            {!waWebhook.usingEnv && (
              <button onClick={toggleWaEnforce}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${waWebhook.enforced ? 'bg-emerald-600' : 'bg-zinc-700'}`}
                title="Exigir o segredo no webhook">
                <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${waWebhook.enforced ? 'translate-x-6' : 'translate-x-1'}`} />
              </button>
            )}
          </div>

          <div className="mt-4 rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
            <p className="text-xs text-zinc-400 mb-2">
              <strong className="text-zinc-200">Passo a passo:</strong> 1) copie a URL abaixo; 2) cole no campo de webhook da sua <strong>Evolution</strong> (substituindo a URL atual); 3) volte aqui e ative o interruptor.
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 min-w-0 text-[11px] text-indigo-300 bg-zinc-950 border border-zinc-800 rounded px-2 py-1.5 break-all">{waWebhook.url}</code>
              <button onClick={copyWaUrl} className="shrink-0 inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg border border-indigo-500/40 text-indigo-300 hover:bg-indigo-500/10">
                {waCopied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />} {waCopied ? 'Copiado' : 'Copiar'}
              </button>
            </div>
            {!waWebhook.usingEnv ? (
              <button onClick={rotateWaSecret} className="mt-2 text-[11px] text-zinc-500 hover:text-zinc-300">Gerar novo segredo</button>
            ) : (
              <p className="mt-2 text-[11px] text-zinc-500">Segredo definido por variável de ambiente (sempre exigido).</p>
            )}
            {/* Diagnóstico: última chamada recebida do WhatsApp */}
            {waWebhook.lastHit && (
              <p className={`mt-2 text-[11px] ${waWebhook.lastHit.ok ? 'text-emerald-400' : 'text-rose-400'}`}>
                Última chamada do WhatsApp: há {Math.max(0, Math.round((Date.now() - waWebhook.lastHit.at) / 1000))}s — {waWebhook.lastHit.ok
                  ? 'recebida e aceita ✅'
                  : 'REJEITADA ❌ (o segredo na Evolution não confere — copie a URL acima e cole de novo na Evolution).'}
              </p>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Google Integration Card */}
        <div className="p-6 rounded-xl border border-zinc-800 bg-zinc-900/50 flex flex-col gap-4">
          <div className="flex items-center justify-between">
             <div className="flex items-center gap-3">
               <HardDrive className="w-6 h-6 text-blue-400" />
               <div>
                  <h3 className="font-semibold text-zinc-100">Google Workspace</h3>
                  <p className="text-sm text-zinc-400">Drive, Calendar, Sheets, Gmail</p>
               </div>
             </div>
             <div>
                {googleStatus?.connected ? (
                  <span className="text-xs font-semibold px-2 py-1 bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded">Conectado</span>
                ) : (
                  <span className="text-xs font-semibold px-2 py-1 bg-zinc-800 text-zinc-400 rounded">Desconectado</span>
                )}
             </div>
          </div>
          
          <div className="flex-1 mt-4">
            {googleStatus?.connected ? (
               <div className="space-y-4">
                  <div className="flex items-center gap-3 p-3 bg-zinc-950 rounded-lg border border-zinc-800">
                     <div className="flex items-center justify-center w-8 h-8 rounded-full bg-blue-500/20 text-blue-300 text-sm font-bold">
                       {(googleStatus.name || googleStatus.email || 'G').slice(0, 1).toUpperCase()}
                     </div>
                     <div className="flex-1 text-sm min-w-0">
                        <p className="text-zinc-100 truncate">{googleStatus.name || 'Conta Google'}</p>
                        <p className="text-zinc-500 truncate">{googleStatus.email}</p>
                     </div>
                     <Button variant="ghost" size="sm" onClick={disconnectGoogle} className="text-rose-400 hover:text-rose-300">Desconectar</Button>
                  </div>
                  <p className="text-xs text-emerald-400/80 text-center">
                    Conectado com acesso offline — a IA/servidor usa Drive, Agenda, Gmail e Sheets mesmo com você offline. Agendamentos viram eventos no Google Calendar.
                  </p>
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button variant="outline" size="sm" onClick={sendGmailTest} disabled={gmailBusy} className="border-zinc-700 text-zinc-200">
                      {gmailBusy ? <RefreshCw className="w-4 h-4 mr-1 animate-spin" /> : null} Enviar e-mail de teste (Gmail)
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => exportSheets('orders')} disabled={sheetsBusy === 'orders'} className="border-zinc-700 text-zinc-200">
                      {sheetsBusy === 'orders' ? <RefreshCw className="w-4 h-4 mr-1 animate-spin" /> : null} Exportar pedidos p/ Sheets
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => exportSheets('contacts')} disabled={sheetsBusy === 'contacts'} className="border-zinc-700 text-zinc-200">
                      {sheetsBusy === 'contacts' ? <RefreshCw className="w-4 h-4 mr-1 animate-spin" /> : null} Exportar contatos p/ Sheets
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => exportSheets('appointments')} disabled={sheetsBusy === 'appointments'} className="border-zinc-700 text-zinc-200">
                      {sheetsBusy === 'appointments' ? <RefreshCw className="w-4 h-4 mr-1 animate-spin" /> : null} Exportar agendamentos p/ Sheets
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => exportSheets('summary')} disabled={sheetsBusy === 'summary'} className="border-zinc-700 text-zinc-200">
                      {sheetsBusy === 'summary' ? <RefreshCw className="w-4 h-4 mr-1 animate-spin" /> : null} Relatório de vendas (resumo) p/ Sheets
                    </Button>
                  </div>
                  <div className="mt-3 space-y-2">
                    <p className="text-[11px] uppercase tracking-wider text-zinc-500">Automações</p>
                    {([
                      { key: 'logOrders', label: '📊 Registrar novos pedidos numa planilha do Sheets' },
                      { key: 'emailAppointments', label: '📅 Confirmar agendamento por e-mail ao cliente' },
                      { key: 'emailOrders', label: '🛒 Confirmar pedido por e-mail ao cliente' },
                    ] as const).map(({ key, label }) => (
                      <div key={key} className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2">
                        <span className="text-xs text-zinc-300">{label}</span>
                        <button onClick={() => toggleAuto(key)}
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${auto[key] ? 'bg-emerald-600' : 'bg-zinc-700'}`}>
                          <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${auto[key] ? 'translate-x-5' : 'translate-x-1'}`} />
                        </button>
                      </div>
                    ))}
                    <p className="text-[10px] text-zinc-600">As confirmações por e-mail só são enviadas quando o cliente tem e-mail cadastrado (informado no agendamento ou no checkout da vitrine).</p>

                    <div className="rounded-lg border border-emerald-800/40 bg-emerald-950/10 px-3 py-2 mt-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-zinc-200">🔄 Painel vivo no Sheets (Vendas · Estoque · Resumo)</span>
                        <button onClick={() => toggleAuto('liveSync')}
                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${auto.liveSync ? 'bg-emerald-600' : 'bg-zinc-700'}`}>
                          <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${auto.liveSync ? 'translate-x-5' : 'translate-x-1'}`} />
                        </button>
                      </div>
                      <p className="text-[10px] text-zinc-500 mt-1">
                        Uma planilha que se atualiza sozinha (de hora em hora): pedidos com status/pagamento atuais, níveis de estoque e um resumo de 30 dias. Fixe, filtre ou compartilhe como dashboard.
                        {syncLastRun ? ` Última sincronização: ${new Date(syncLastRun).toLocaleString('pt-BR')}.` : ''}
                      </p>
                      <Button variant="outline" size="sm" onClick={syncNow} disabled={syncBusy} className="mt-2 border-zinc-700 text-zinc-200">
                        {syncBusy ? <RefreshCw className="w-4 h-4 mr-1 animate-spin" /> : null} Sincronizar agora e abrir
                      </Button>
                    </div>
                  </div>
               </div>
            ) : (
               <div className="flex flex-col items-center justify-center p-6 bg-zinc-950 rounded-lg border border-zinc-800 h-full">
                  <Button onClick={connectGoogle} className="bg-white text-black hover:bg-zinc-100">
                    Conectar conta Google
                  </Button>
                  <p className="text-xs text-zinc-500 mt-4 text-center">Necessário para Drive, Agenda, Gmail e Sheets (acesso server-side, offline).</p>
                  {googleStatus && !googleStatus.configured && (
                    <div className="mt-4 w-full rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
                      <p className="text-xs text-amber-200/90">Falta configurar no servidor: <code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code> e <code>APP_URL</code> (e cadastrar a URL de callback no Google Cloud).</p>
                    </div>
                  )}
                  {googleError && (
                    <div className="mt-4 w-full rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />
                      <p className="text-xs text-rose-200/90">{googleError}</p>
                    </div>
                  )}
               </div>
            )}
          </div>
        </div>

        {/* Webhooks Card */}
        <div className="p-6 rounded-xl border border-zinc-800 bg-zinc-900/50 flex flex-col gap-4">
          <div className="flex items-center justify-between">
             <div className="flex items-center gap-3">
               <WebhookIcon className="w-6 h-6 text-fuchsia-400" />
               <div>
                  <h3 className="font-semibold text-zinc-100">Webhooks</h3>
                  <p className="text-sm text-zinc-400">Endpoints para envio de eventos</p>
               </div>
             </div>
             <Button size="sm" className="bg-fuchsia-600 hover:bg-fuchsia-700" onClick={() => setShowWebhookModal(true)}>
               <Plus className="w-4 h-4 mr-2" /> Novo
             </Button>
          </div>

          <div className="flex-1 mt-4 space-y-3 overflow-auto max-h-[300px] pr-2">
            {webhooks.length === 0 ? (
               <p className="text-sm text-zinc-500 text-center py-4">Nenhum webhook configurado</p>
            ) : (
               webhooks.map(wh => (
                 <div key={wh.id} className="p-3 bg-zinc-950 rounded-lg border border-zinc-800 flex justify-between items-center group">
                    <div>
                       <p className="text-sm font-medium text-zinc-200">{wh.name}</p>
                       <p className="text-xs text-zinc-500 break-all">{wh.url}</p>
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => handleTestWebhook(wh.id)} className="opacity-0 group-hover:opacity-100">
                       <Play className="w-4 h-4 text-indigo-400" />
                    </Button>
                 </div>
               ))
            )}
          </div>
        </div>
      </div>

      {/* Backups do Banco (real, sem dependência do Google) */}
      <div className="mt-6 p-6 rounded-xl border border-zinc-800 bg-zinc-900/50">
        <div className="flex items-start justify-between flex-wrap gap-3 mb-4">
          <div>
            <h3 className="font-semibold text-zinc-100 flex items-center gap-2">
              <HardDrive className="w-5 h-5 text-emerald-400" /> Backups da Conta
            </h3>
            <p className="text-sm text-zinc-400 mt-1">Snapshot completo dos seus dados em JSON. Fica em disco no servidor; você pode baixar a qualquer momento.</p>
          </div>
          <Button onClick={handleGenerateBackup} disabled={isBackingUp} className="bg-emerald-600 hover:bg-emerald-700">
            {isBackingUp ? <RefreshCw className="w-4 h-4 mr-2 animate-spin" /> : <HardDrive className="w-4 h-4 mr-2" />}
            {isBackingUp ? 'Gerando...' : 'Gerar backup agora'}
          </Button>
        </div>

        <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 flex items-start gap-2 mb-4">
          <AlertTriangle className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
          <p className="text-xs text-amber-200/80">
            O arquivo contém dados sensíveis do seu negócio (contatos, conversas, pedidos). Guarde em local seguro depois de baixar.
          </p>
        </div>

        {/* Backup automático (ADR-097) */}
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-4 mb-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-zinc-100">🔄 Backup automático</p>
              <p className="text-xs text-zinc-500 mt-0.5">Gera backups sozinho e envia ao seu Google Drive. Além disso, guardamos uma cópia de redundância na nossa infraestrutura toda semana.</p>
            </div>
            <button onClick={() => saveBackupCfg({ enabled: !backupCfg.enabled })} disabled={savingBackupCfg}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors shrink-0 ${backupCfg.enabled ? 'bg-emerald-600' : 'bg-zinc-700'}`}>
              <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${backupCfg.enabled ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>

          {backupCfg.enabled && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-4">
              <label className="text-xs text-zinc-400">Frequência
                <select value={backupCfg.frequency} onChange={e => saveBackupCfg({ frequency: e.target.value })}
                  className="mt-1 w-full bg-zinc-950 border border-zinc-800 rounded p-2 text-sm text-zinc-100">
                  <option value="daily">Diário (madrugada)</option>
                  <option value="2x_week">2x por semana</option>
                  <option value="weekly">Semanal</option>
                </select>
              </label>
              <label className="text-xs text-zinc-400">Manter últimos (nº)
                <input type="number" min={1} max={365} defaultValue={backupCfg.retention}
                  onBlur={e => { const v = Math.min(365, Math.max(1, parseInt(e.target.value, 10) || 30)); if (v !== backupCfg.retention) saveBackupCfg({ retention: v }); }}
                  className="mt-1 w-full bg-zinc-950 border border-zinc-800 rounded p-2 text-sm text-zinc-100" />
              </label>
              <label className="text-xs text-zinc-400 flex flex-col justify-between">Enviar ao Google Drive
                <button onClick={() => saveBackupCfg({ toDrive: !backupCfg.toDrive })} disabled={savingBackupCfg}
                  className={`mt-1 relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${backupCfg.toDrive ? 'bg-blue-600' : 'bg-zinc-700'}`}>
                  <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${backupCfg.toDrive ? 'translate-x-6' : 'translate-x-1'}`} />
                </button>
              </label>
            </div>
          )}
          {backupCfg.enabled && backupCfg.toDrive && !googleStatus?.connected && (
            <p className="mt-3 text-xs text-amber-400">⚠️ Conecte sua conta Google acima para o envio automático ao Drive funcionar. Sem isso, o backup fica só no servidor.</p>
          )}
          {backupCfg.lastRun && (
            <p className="mt-3 text-[11px] text-zinc-500">Último backup automático: {new Date(backupCfg.lastRun).toLocaleString('pt-BR')}</p>
          )}
        </div>

        <div className="space-y-2">
          {backups.length === 0 ? (
            <p className="text-zinc-500 text-sm text-center py-6">Nenhum backup gerado ainda. Clique em "Gerar backup agora".</p>
          ) : backups.map(b => {
            const ready = b.status === 'completed' && b.file_url;
            const failed = b.status === 'failed';
            return (
              <div key={b.id} className="flex items-center justify-between gap-3 p-3 border border-zinc-800/50 rounded-lg text-sm bg-zinc-950/40 flex-wrap">
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  {ready ? <HardDrive className="w-4 h-4 text-emerald-400 shrink-0" />
                    : failed ? <X className="w-4 h-4 text-rose-400 shrink-0" />
                    : <RefreshCw className="w-4 h-4 text-amber-400 animate-spin shrink-0" />}
                  <div className="min-w-0">
                    <p className="text-zinc-200 capitalize truncate">{b.type || 'manual'} Backup</p>
                    <p className="text-xs text-zinc-500">{new Date(b.created_at).toLocaleString('pt-BR')}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {ready ? (
                    <span className="text-xs bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-1 rounded">Pronto</span>
                  ) : failed ? (
                    <span className="text-xs bg-rose-500/10 text-rose-400 border border-rose-500/20 px-2 py-1 rounded">Falhou</span>
                  ) : (
                    <span className="text-xs bg-amber-500/10 text-amber-400 border border-amber-500/20 px-2 py-1 rounded">Processando</span>
                  )}
                  {ready && (
                    <Button variant="ghost" size="sm" onClick={() => handleDownloadBackup(b.id)} className="h-7 px-2 text-indigo-300 hover:text-indigo-200" title="Baixar">
                      <Download className="w-4 h-4" />
                    </Button>
                  )}
                  {ready && googleStatus?.connected && (
                    <Button variant="ghost" size="sm" onClick={() => sendBackupToDrive(b.id)} disabled={driveBusy === b.id} className="h-7 px-2 text-blue-300 hover:text-blue-200" title="Salvar no Google Drive">
                      {driveBusy === b.id ? <RefreshCw className="w-4 h-4 animate-spin" /> : <HardDrive className="w-4 h-4" />}
                    </Button>
                  )}
                  {ready && (
                    <Button variant="ghost" size="sm" onClick={() => handleRestoreBackup(b.id)} disabled={restoringId === b.id} className="h-7 px-2 text-amber-300 hover:text-amber-200" title="Restaurar (substitui os dados atuais)">
                      {restoringId === b.id ? <RefreshCw className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" onClick={() => handleDeleteBackup(b.id)} className="h-7 px-2 text-rose-400 hover:text-rose-300" title="Apagar">
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {showWebhookModal && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="bg-zinc-900 border border-zinc-800 p-6 rounded-xl shadow-xl w-[calc(100%-2rem)] max-w-[400px] max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-semibold text-zinc-100">Novo Webhook</h3>
              <button className="text-zinc-400 hover:text-white" onClick={() => setShowWebhookModal(false)}><X className="w-5 h-5"/></button>
            </div>
            <form onSubmit={handleAddWebhook} className="space-y-4">
              <div>
                <label className="text-sm text-zinc-400 mb-1 block">Nome da Integração</label>
                <input required className="w-full bg-zinc-950 border border-zinc-800 rounded p-2 text-sm text-zinc-100" 
                  value={webhookForm.name} onChange={(e) => setWebhookForm({...webhookForm, name: e.target.value})} placeholder="Ex: ERP Integrador" />
              </div>
              <div>
                <label className="text-sm text-zinc-400 mb-1 block">URL do Endpoint</label>
                <input required type="url" className="w-full bg-zinc-950 border border-zinc-800 rounded p-2 text-sm text-zinc-100" 
                  value={webhookForm.url} onChange={(e) => setWebhookForm({...webhookForm, url: e.target.value})} placeholder="https://api.exemplo.com/hook" />
              </div>
              <div>
                <label className="text-sm text-zinc-400 mb-1 block">Secret (Assinatura JWT/HMAC)</label>
                <input className="w-full bg-zinc-950 border border-zinc-800 rounded p-2 text-sm text-zinc-100" 
                  value={webhookForm.secret} onChange={(e) => setWebhookForm({...webhookForm, secret: e.target.value})} placeholder="Autogerado se vazio" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="ghost" onClick={() => setShowWebhookModal(false)}>Cancelar</Button>
                <Button type="submit" variant="default" className="bg-fuchsia-600 hover:bg-fuchsia-700 text-white">Criar Webhook</Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// Conector Alterdata/ModaUp (ADR-105) — cola credenciais CIFRADAS + rede/filial.
// A sincronização real (Fase 1) liga quando a Alterdata fornecer token +
// homologação; aqui é a config, pronta pra plugar. Segredos nunca voltam do
// servidor (só hasCredentials/hasToken).
// ============================================================================
function AlterdataConnectorPanel() {
  const [st, setSt] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [rede, setRede] = useState('');
  const [filiais, setFiliais] = useState('');
  const [environment, setEnvironment] = useState('homolog');
  const [basePattern, setBasePattern] = useState('');
  const [priceTable, setPriceTable] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [testing, setTesting] = useState(false);
  // RF-10/11: readiness do env atual — o card do topo mostra o gate de go-live.
  const [readiness, setReadiness] = useState<any>(null);
  const [readinessOpen, setReadinessOpen] = useState(false);
  const loadReadiness = useCallback(async (env: string) => {
    try {
      const r = await apiFetch(`/api/integrations/alterdata/readiness?environment=${encodeURIComponent(env)}`);
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) setReadiness(j.readiness);
    } catch { /* mantém último estado */ }
  }, []);

  // RF-16: aprovações LGPD para pdvCustomerImport (import de clientes do PDV).
  // Sem uma aprovação ativa, promover pra produção com CRM ligado bloqueia.
  const [lgpdApprovals, setLgpdApprovals] = useState<any[]>([]);
  const [lgpdOpen, setLgpdOpen] = useState(false);
  const [lgpdSaving, setLgpdSaving] = useState(false);
  const [lgpdLegalBasis, setLgpdLegalBasis] = useState('legitimo_interesse');
  const [lgpdEmail, setLgpdEmail] = useState('');
  const [lgpdRetention, setLgpdRetention] = useState('730');
  const [lgpdAccessProfile, setLgpdAccessProfile] = useState('owner,admin,dpo');
  const [lgpdNotes, setLgpdNotes] = useState('');
  const loadLgpd = useCallback(async () => {
    try {
      const r = await apiFetch('/api/integrations/alterdata/lgpd-approvals?purpose=pdvCustomerImport');
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok && Array.isArray(j.approvals)) setLgpdApprovals(j.approvals);
    } catch { /* mantém último estado */ }
  }, []);
  const lgpdActive = lgpdApprovals.length > 0 && !lgpdApprovals[0].revoked_at;
  const saveLgpd = async () => {
    setLgpdSaving(true);
    try {
      const res = await apiFetch('/api/integrations/alterdata/lgpd-approvals', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purpose: 'pdvCustomerImport',
          legalBasis: lgpdLegalBasis,
          approvedByEmail: lgpdEmail.trim() || null,
          retentionDays: lgpdRetention ? Number(lgpdRetention) : null,
          accessProfile: lgpdAccessProfile.trim() || null,
          notes: lgpdNotes.trim() || null,
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.ok) {
        toast.success('Aprovação LGPD registrada.');
        setLgpdNotes('');
        await loadLgpd();
        loadReadiness(environment);
      } else {
        toast.error(d.error || 'Falha ao registrar aprovação LGPD.');
      }
    } catch {
      toast.error('Falha ao registrar aprovação LGPD.');
    } finally { setLgpdSaving(false); }
  };

  const [syncing, setSyncing] = useState(false);
  const [resyncing, setResyncing] = useState(false);
  const [backfilling, setBackfilling] = useState(false);
  const [lastSync, setLastSync] = useState<{ at: string; ok: boolean; text: string } | null>(null);
  const [backfillResult, setBackfillResult] = useState<any>(null);
  // Diagnóstico "a grade (tamanho/cor) está chegando da Alterdata?" — resposta
  // em português claro pro dono, em vez de ler "890 variantes" no resumo técnico.
  const [grade, setGrade] = useState<any>(null);
  useEffect(() => {
    apiFetch('/api/integrations/alterdata/catalog-grade').then(r => r.ok ? r.json() : null).then(setGrade).catch(() => {});
  }, [lastSync]);
  // Monta a mensagem do resumo (com o motivo dos "pulados" e os totais do
  // catálogo — sem isso um "0 saldos" não explica a causa).
  const applySummary = (s: any) => {
    const skips: string[] = [];
    const sNoStore = Number(s.saldos?.skippedNoStore || 0);
    const sNoProd = Number(s.saldos?.skippedNoProduct || 0);
    const pNoProd = Number(s.precos?.skippedNoProduct || 0);
    const sSample = Array.isArray(s.saldos?.sampleNoProduct) && s.saldos.sampleNoProduct.length ? ` (ex.: ${s.saldos.sampleNoProduct.join(', ')})` : '';
    const pSample = Array.isArray(s.precos?.sampleNoProduct) && s.precos.sampleNoProduct.length ? ` (ex.: ${s.precos.sampleNoProduct.join(', ')})` : '';
    if (sNoStore) skips.push(`${sNoStore} saldo(s) sem loja cadastrada (código da filial)`);
    if (sNoProd) skips.push(`${sNoProd} saldo(s) sem produto correspondente${sSample}`);
    if (pNoProd) skips.push(`${pNoProd} preço(s) sem produto correspondente${pSample}`);
    const totals = s.totalProdutos ? ` (catálogo: ${s.totalProdutos} produtos, ${s.totalVariantes || 0} variantes)` : '';
    const pdv = (Number(s.caixas?.applied || 0) ? ` · ${s.caixas.applied} fechamento(s) PDV` : '') + (Number(s.vendas?.imported || 0) ? ` · ${s.vendas.imported} venda(s) PDV` : '');
    const base = `${s.referencias || 0} produtos · ${s.variantes || 0} variantes${totals} · ${s.saldos?.applied || 0} saldos · ${s.precos?.applied || 0} preços${pdv}`;
    const text = skips.length ? `${base} — pulados: ${skips.join('; ')}` : base;
    toast.success(`Sincronizado: ${text}.`);
    setLastSync({ at: s.ranAt || new Date().toISOString(), ok: true, text });
  };

  // Acompanhamento do resync em fila que SOBREVIVE à navegação: o instante do
  // disparo fica no localStorage; ao montar, a tela consulta /last-sync e
  // retoma o polling se o job ainda não terminou (ou mostra o erro se morreu).
  const RESYNC_LS_KEY = 'alterdata_resync_started_at';
  // Resultado de uma rodada em segundo plano: a mensagem honesta do ledger
  // (RF-12) quando o servidor a manda; senão, o resumo numérico de sempre.
  const showSyncResult = (j: any) => {
    if (j?.outcome) {
      const { severity, title, detail } = j.outcome;
      const line = `${title}: ${detail}`;
      if (severity === 'ok') toast.success(line);
      else if (severity === 'partial') toast.info(line);
      else toast.error(line);
      setLastSync({ at: j.summary?.ranAt || new Date().toISOString(), ok: severity === 'ok', text: line });
    } else {
      applySummary(j?.summary || {});
    }
    loadReadiness(environment); // atualiza gate após sync
  };
  const pollResync = (startedAt: number) => {
    const tick = async () => {
      if (Date.now() - startedAt > 60 * 60_000) { localStorage.removeItem(RESYNC_LS_KEY); setResyncing(false); setSyncing(false); return; } // desiste após 1h
      try {
        const r2 = await apiFetch('/api/integrations/alterdata/last-sync');
        const j = await r2.json().catch(() => ({}));
        const ranAt = j?.summary?.ranAt ? new Date(j.summary.ranAt).getTime() : 0;
        const errAt = j?.lastError?.at ? new Date(j.lastError.at).getTime() : 0;
        if (ranAt >= startedAt) { localStorage.removeItem(RESYNC_LS_KEY); showSyncResult(j); setResyncing(false); setSyncing(false); return; }
        if (errAt >= startedAt && !j?.running) {
          localStorage.removeItem(RESYNC_LS_KEY);
          const msg = j.lastError?.message || 'A ressincronização falhou.';
          toast.error(msg);
          setLastSync({ at: new Date().toISOString(), ok: false, text: msg });
          setResyncing(false);
          setSyncing(false);
          return;
        }
      } catch { /* segue tentando */ }
      setTimeout(tick, 10_000);
    };
    setTimeout(tick, 10_000);
  };

  // Ao montar: restaura o último resumo persistido e retoma o acompanhamento
  // de um resync em andamento (as informações não somem mais ao trocar de tela).
  useEffect(() => {
    (async () => {
      try {
        const r = await apiFetch('/api/integrations/alterdata/last-sync');
        const j = await r.json().catch(() => ({}));
        if (j?.backfill) setBackfillResult(j.backfill);
        const startedAt = Number(localStorage.getItem(RESYNC_LS_KEY) || 0);
        const ranAt = j?.summary?.ranAt ? new Date(j.summary.ranAt).getTime() : 0;
        const pending = startedAt > 0 && Date.now() - startedAt < 60 * 60_000 && ranAt < startedAt;
        if (pending || j?.running) {
          setResyncing(true);
          setLastSync({ at: new Date(startedAt || Date.now()).toISOString(), ok: true, text: 'Ressincronização em andamento… (pode levar vários minutos; pode sair desta tela)' });
          pollResync(startedAt || Date.now());
        } else if (j?.summary) {
          if (startedAt) localStorage.removeItem(RESYNC_LS_KEY);
          // Restaura o último resumo sem toast (é histórico, não novidade).
          const s = j.summary;
          const skips: string[] = [];
          if (Number(s.saldos?.skippedNoStore || 0)) skips.push(`${s.saldos.skippedNoStore} saldo(s) sem loja cadastrada (código da filial)`);
          if (Number(s.saldos?.skippedNoProduct || 0)) skips.push(`${s.saldos.skippedNoProduct} saldo(s) sem produto correspondente`);
          if (Number(s.precos?.skippedNoProduct || 0)) skips.push(`${s.precos.skippedNoProduct} preço(s) sem produto correspondente`);
          const totals = s.totalProdutos ? ` (catálogo: ${s.totalProdutos} produtos, ${s.totalVariantes || 0} variantes)` : '';
          const pdv = (Number(s.caixas?.applied || 0) ? ` · ${s.caixas.applied} fechamento(s) PDV` : '') + (Number(s.vendas?.imported || 0) ? ` · ${s.vendas.imported} venda(s) PDV` : '');
          const base = `${s.referencias || 0} produtos · ${s.variantes || 0} variantes${totals} · ${s.saldos?.applied || 0} saldos · ${s.precos?.applied || 0} preços${pdv}`;
          setLastSync({ at: s.ranAt || new Date().toISOString(), ok: true, text: skips.length ? `${base} — pulados: ${skips.join('; ')}` : base });
        }
      } catch { /* sem histórico */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runSync = async (opts: { full?: boolean } = {}) => {
    const full = !!opts.full;
    if (full && !window.confirm('Ressincronizar do zero limpa o controle de versão e reprocessa TODOS os produtos, saldos e preços da Alterdata em SEGUNDO PLANO (pode levar vários minutos). Use quando corrigiu a configuração depois de já ter sincronizado. Continuar?')) return;
    full ? setResyncing(true) : setSyncing(true);
    try {
      const res = await apiFetch(`/api/integrations/alterdata/${full ? 'resync' : 'sync'}`, { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.ok && d.queued) {
        // Resync roda em segundo plano (com o catálogo real ele leva vários
        // minutos). O instante do disparo vai pro localStorage — se o usuário
        // trocar de tela e voltar, o acompanhamento retoma sozinho.
        // "Sincronizar agora" também roda em segundo plano (antes esperava a
        // rodada inteira e estourava o tempo do navegador: "erro de conexão").
        const label = full ? 'Ressincronização' : 'Sincronização';
        toast.success(d.alreadyRunning
          ? 'Já havia uma sincronização em andamento — o resultado aparece aqui quando ela terminar.'
          : `${label} iniciada em segundo plano — o resultado aparece aqui quando terminar.`);
        setLastSync({ at: new Date().toISOString(), ok: true, text: `${label} em andamento… (pode levar vários minutos; pode sair desta tela)` });
        const startedAt = Date.now();
        try { localStorage.setItem(RESYNC_LS_KEY, String(startedAt)); } catch { /* noop */ }
        pollResync(startedAt);
        return; // mantém o botão "em andamento" até o job terminar
      }
      if (res.ok && d.ok) {
        // RF-12: mensagem honesta vem do backend (baseada no ledger).
        if (d.outcome) {
          const { severity, title, detail } = d.outcome;
          const line = `${title}: ${detail}`;
          if (severity === 'ok') toast.success(line);
          else if (severity === 'partial') toast.info(line);
          else toast.error(line);
          setLastSync({ at: (d.summary?.ranAt) || new Date().toISOString(), ok: severity === 'ok', text: line });
        } else {
          applySummary(d.summary || {});
        }
        loadReadiness(environment); // atualiza gate após sync
      } else {
        const err = d.error || 'Falha ao sincronizar.';
        toast.error(err);
        setLastSync({ at: new Date().toISOString(), ok: false, text: err });
      }
      full ? setResyncing(false) : setSyncing(false);
    } catch {
      toast.error('Falha ao sincronizar.');
      setLastSync({ at: new Date().toISOString(), ok: false, text: 'Falha de conexão.' });
      full ? setResyncing(false) : setSyncing(false);
    }
  };

  // Recuperação de FECHAMENTO por filial: para lojas cadastradas DEPOIS do 1º
  // sync, cujos fechamentos recentes o delta global não alcança. Roda em
  // segundo plano; o resultado aparece no histórico "Última sincronização".
  const runBackfillClosings = async () => {
    if (!window.confirm('Recupera os fechamentos dos últimos 90 dias de todas as filiais configuradas, buscando direto no PDV (em SEGUNDO PLANO). Use quando cadastrou uma loja depois de já ter sincronizado e o fechamento dela não aparece. Continuar?')) return;
    setBackfilling(true);
    try {
      const res = await apiFetch('/api/integrations/alterdata/backfill-closings', { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.ok && d.queued) {
        toast.success(`Recuperação de fechamentos iniciada (${(d.filiais || []).length} filial(is), ${d.days} dias) — em segundo plano.`);
        setLastSync({ at: new Date().toISOString(), ok: true, text: 'Recuperando fechamentos do PDV… (pode levar alguns minutos; pode sair desta tela)' });
        // Poll do resultado: o job grava em _meta/lastBackfillClosings; busca por
        // ~3 min até o `at` mudar (job terminou), pra a tela mostrar o que fez.
        const startedAt = Date.now();
        for (let i = 0; i < 36; i++) {
          await new Promise((r) => setTimeout(r, 5000));
          try {
            const rr = await apiFetch('/api/integrations/alterdata/last-sync');
            const jj = await rr.json().catch(() => ({}));
            const at = jj?.backfill?.at ? new Date(jj.backfill.at).getTime() : 0;
            if (jj?.backfill && at >= startedAt) { setBackfillResult(jj.backfill); break; }
          } catch { /* segue tentando */ }
        }
      } else {
        toast.error(d.error || 'Falha ao recuperar fechamentos.');
      }
    } catch {
      toast.error('Falha ao recuperar fechamentos.');
    } finally {
      setBackfilling(false);
    }
  };

  // Filiais órfãs: vendem no ERP mas não têm loja cadastrada — com a última data
  // de movimento. Uma órfã com movimento recente = candidata a loja migrada.
  const [orphansBusy, setOrphansBusy] = useState(false);
  const [orphans, setOrphans] = useState<Array<{ filial: string; totalVenda: number; hasStore: boolean; storeName: string | null; lastMovement: string | null; lastFinalized: boolean | null }> | null>(null);
  const runOrphans = async () => {
    setOrphansBusy(true);
    try {
      const res = await apiFetch('/api/integrations/alterdata/orphan-filiais', { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.ok && Array.isArray(d.rows)) {
        setOrphans(d.rows);
        const orf = d.rows.filter((r: any) => !r.hasStore);
        if (!orf.length) toast.success('Todas as filiais que vendem têm loja cadastrada.');
        else toast.info(`${orf.length} filial(is) vendem no ERP sem loja no ZapFlow.`);
      } else {
        toast.error(d.error || 'Falha ao levantar as filiais órfãs.');
      }
    } catch {
      toast.error('Falha ao levantar as filiais órfãs.');
    } finally {
      setOrphansBusy(false);
    }
  };

  // RAIO-X DO DIA (caso Toulon "faltam R$ 3.108,10 de cartão"): linhas cruas do
  // resumo do caixa (título→valor por turno) × soma das boletas do VendaMalote
  // no banco × o que o fechamento gravou — responde SE o cartão está noutra
  // linha do resumo ou se nem passou no caixa da Alterdata.
  const [xrayBusy, setXrayBusy] = useState(false);
  const [xray, setXray] = useState<any>(null);
  const runXray = async () => {
    const filial = window.prompt('Raio-X do dia — código da filial (ex.: 1082):', '');
    if (filial == null || !filial.trim()) return;
    const date = window.prompt('Data do dia (AAAA-MM-DD):', new Date().toISOString().slice(0, 10));
    if (date == null || !/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) { if (date != null) toast.error('Data inválida (use AAAA-MM-DD).'); return; }
    setXrayBusy(true);
    try {
      const res = await apiFetch('/api/integrations/alterdata/day-xray', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filial: filial.trim(), date: date.trim() }) });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.ok) { setXray(d); toast.success('Raio-X pronto — veja o quadro abaixo.'); }
      else toast.error(d.error || 'Falha no raio-x do dia.');
    } catch { toast.error('Falha no raio-x do dia.'); } finally { setXrayBusy(false); }
  };

  // Linha do tempo da filial: primeiro/último dia com venda de cada código —
  // pra provar uma passagem de bastão (código velho parou ↔ código novo começou).
  const [timelineBusy, setTimelineBusy] = useState(false);
  const [timeline, setTimeline] = useState<any>(null);
  const runTimeline = async () => {
    const input = window.prompt('Comparar a linha do tempo de quais códigos de filial? (separados por vírgula)', '1006,1084');
    if (input == null) return;
    const filiais = input.split(',').map((x) => x.trim()).filter(Boolean);
    if (!filiais.length) { toast.error('Informe ao menos um código de filial.'); return; }
    setTimelineBusy(true);
    try {
      const res = await apiFetch('/api/integrations/alterdata/filial-timeline', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filiais, days: 160 }) });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.ok && d.queued) {
        toast.success(`Linha do tempo iniciada (${(d.filiais || []).length} filial(is)) — em segundo plano.`);
        setTimeline(null);
        // Poll do resultado (job grava em _meta/lastFilialTimeline). Varredura de
        // ~160 dias × turnos × filiais pode levar minutos; busca por ~5 min.
        const startedAt = Date.now();
        for (let i = 0; i < 60; i++) {
          await new Promise((r) => setTimeout(r, 5000));
          try {
            const rr = await apiFetch('/api/integrations/alterdata/last-sync');
            const jj = await rr.json().catch(() => ({}));
            const at = jj?.timeline?.at ? new Date(jj.timeline.at).getTime() : 0;
            if (jj?.timeline && at >= startedAt) { setTimeline(jj.timeline); break; }
          } catch { /* segue tentando */ }
        }
      } else {
        toast.error(d.error || 'Falha ao levantar a linha do tempo.');
      }
    } catch {
      toast.error('Falha ao levantar a linha do tempo.');
    } finally {
      setTimelineBusy(false);
    }
  };

  const [probing, setProbing] = useState(false);
  const [probes, setProbes] = useState<Array<{ resource: string; status: number; ok: boolean; snippet: string; path: string }> | null>(null);
  const runProbe = async () => {
    setProbing(true);
    try {
      const res = await apiFetch('/api/integrations/alterdata/probe', { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.ok && Array.isArray(d.probes)) {
        setProbes(d.probes);
        const bad = d.probes.filter((p: any) => !p.ok);
        if (bad.length === 0) toast.success('Todos os módulos responderam OK.');
        else toast.error(`${bad.length} módulo(s) com falha: ${bad.map((p: any) => `${p.resource} (HTTP ${p.status})`).join(', ')}.`);
      } else {
        toast.error(d.error || 'Falha ao testar os módulos.');
      }
    } catch {
      toast.error('Falha ao testar os módulos.');
    } finally { setProbing(false); }
  };

  const testToken = async () => {
    setTesting(true);
    try {
      const res = await apiFetch('/api/integrations/alterdata/test-token', { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.ok) { toast.success(`Conexão OK! Token emitido pelo Guardian (expira ${new Date(d.tokenExpiresAt).toLocaleString('pt-BR')}).`); if (d.status) setSt(d.status); }
      else toast.error(d.error || 'Falha ao emitir o token no Guardian.');
    } finally { setTesting(false); }
  };

  const load = () => apiFetch('/api/integrations/alterdata/status').then(r => r.json()).then((d) => {
    setSt(d);
    setRede(d.rede || '');
    setFiliais(Array.isArray(d.filiais) ? d.filiais.join(', ') : '');
    setEnvironment(d.environment || 'homolog');
    setBasePattern(d.basePattern || 'toulon-{module}.apimodaup.com.br');
    setPriceTable(d.priceTable || '');
    loadReadiness(d.environment || 'homolog');
    loadLgpd();
  }).catch(() => {});
  useEffect(() => { load(); }, []);
  // Recarrega readiness quando o usuário troca de env no dropdown, mesmo antes
  // de salvar — cada perfil (homolog/prod) tem seu próprio gate.
  useEffect(() => { if (environment) loadReadiness(environment); }, [environment, loadReadiness]);

  const save = async (patch: any = {}) => {
    setSaving(true);
    try {
      const body: any = {
        environment, rede: rede.trim() || null,
        filiais: filiais.split(',').map(s => s.trim()).filter(Boolean),
        basePattern: basePattern.trim() || null,
        priceTable: priceTable.trim() || null,
        ...patch,
      };
      // Só manda credencial se o lojista digitou algo (não sobrescreve com vazio).
      if (clientId.trim() || clientSecret.trim()) body.authConfig = { clientId: clientId.trim(), clientSecret: clientSecret.trim() };
      const res = await apiFetch('/api/integrations/alterdata/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await res.json().catch(() => ({}));
      if (res.ok) { toast.success('Configuração da Alterdata salva.'); setClientId(''); setClientSecret(''); setSt(d); loadReadiness(environment); loadLgpd(); }
      else toast.error(d.error || 'Falha ao salvar.');
    } finally { setSaving(false); }
  };

  const inputCls = 'w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100';
  const Badge = ({ ok, on, off }: { ok: boolean; on: string; off: string }) => (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] ${ok ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/30' : 'bg-zinc-800 text-zinc-400 border border-zinc-700'}`}>{ok ? on : off}</span>
  );

  return (
    <div className="mb-6 p-6 rounded-xl border border-zinc-800 bg-zinc-900/50">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <Link2 className="w-6 h-6 text-indigo-400" />
          <div>
            <h3 className="font-semibold text-zinc-100">ERP Alterdata / ModaUp</h3>
            <p className="text-sm text-zinc-400">Sincroniza produto, estoque e preço do seu ERP (sem digitação dupla).</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge ok={!!st?.hasCredentials} on="Credenciais salvas" off="Sem credenciais" />
          <Badge ok={!!st?.hasToken} on="Token ativo" off="Aguardando token" />
        </div>
      </div>

      <div className="mt-3 rounded-lg border border-sky-500/30 bg-sky-500/5 p-3 text-[12px] text-sky-200/90">
        O token é emitido pelo <strong>Guardian da ModaUp</strong>: o <strong>Client ID é o e-mail</strong> e o <strong>Client Secret é a senha</strong> de um usuário de <strong>retaguarda com acesso total</strong>. Salve as credenciais (guardadas cifradas) e clique em <strong>Testar conexão</strong> para validar.
      </div>

      {/* Resposta clara "a grade está chegando?" — o que a loja virtual precisa
          como fonte única (tamanho/cor por SKU). Derivado do catálogo importado. */}
      {grade && (
        <div className={`mt-3 rounded-lg border p-3 text-[13px] ${grade.gradeFlowing ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-200' : 'border-amber-500/30 bg-amber-500/5 text-amber-200'}`}>
          {grade.gradeFlowing ? (
            <>
              <span className="font-semibold">✅ Grade (tamanho/cor) chegando da Alterdata.</span>
              <span className="text-zinc-400"> {grade.variantsWithGrade} variantes com grade · {grade.productsFromAlterdata} produtos do ERP · {grade.storeStockRows} saldos por loja. A loja virtual tem fonte única — sem digitação dupla.</span>
            </>
          ) : (
            <>
              <span className="font-semibold">⚠️ Ainda sem grade (tamanho/cor) da Alterdata.</span>
              <span className="text-zinc-400"> {grade.connected ? 'A conexão está ativa, mas o catálogo ainda não trouxe variantes com tamanho/cor — clique em “Sincronizar agora” ou verifique com a Alterdata se o módulo de catálogo (Referência/CódigoDeBarras) está liberado.' : 'A Alterdata ainda não está conectada (sem token). A grade e o estoque da loja virtual dependem dessa conexão.'}</span>
            </>
          )}
        </div>
      )}

      {/* RF-10/11: Prontidão do go-live. Cada blocker mostra responsável + ação. */}
      {readiness && (
        <div className={`mt-3 rounded-lg border p-3 text-[12px] ${
          readiness.status === 'ready' ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-200/90'
          : readiness.status === 'blocked' ? 'border-rose-500/30 bg-rose-500/5 text-rose-200/90'
          : 'border-amber-500/30 bg-amber-500/5 text-amber-200/90'
        }`}>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <strong>Prontidão {environment === 'prod' ? 'produção' : 'homologação'}:</strong>{' '}
              {readiness.status === 'ready' ? 'pronto para go-live'
                : readiness.status === 'blocked' ? `${readiness.blockers.filter((b: any) => b.severity === 'blocker').length} bloqueio(s) pendente(s)`
                : 'perfil não configurado'}
              {readiness.lastRun ? (
                <span className="ml-2 text-zinc-400">
                  · última run: {String(readiness.lastRun.status)} em {new Date(readiness.lastRun.startedAt).toLocaleString('pt-BR')}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => setReadinessOpen(v => !v)}
              className="text-zinc-300 hover:text-white underline decoration-dotted underline-offset-2"
            >
              {readinessOpen ? 'ocultar detalhes' : 'ver detalhes'}
            </button>
          </div>
          {readinessOpen && (
            <div className="mt-2 space-y-2">
              {readiness.blockers.length === 0 ? (
                <div className="text-zinc-400">Nenhum bloqueio pendente.</div>
              ) : (
                <ul className="space-y-1">
                  {readiness.blockers.map((b: any, i: number) => (
                    <li key={i} className="flex items-start gap-2">
                      <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${
                        b.severity === 'blocker' ? 'bg-rose-500/20 text-rose-200 border border-rose-500/40'
                        : b.severity === 'warning' ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                        : 'bg-sky-500/20 text-sky-200 border border-sky-500/40'
                      }`}>{b.severity}</span>
                      <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${
                        b.responsible === 'toulon' ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/40'
                        : b.responsible === 'alterdata' ? 'bg-orange-500/20 text-orange-200 border border-orange-500/40'
                        : 'bg-zinc-500/20 text-zinc-200 border border-zinc-500/40'
                      }`}>{b.responsible}</span>
                      <div>
                        <div className="text-zinc-100">{b.message}</div>
                        <div className="text-zinc-400">Ação: {b.action}</div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {readiness.lastRun?.correlationId ? (
                <div className="pt-1 text-[10px] text-zinc-500">
                  correlation_id: <code className="text-zinc-400">{readiness.lastRun.correlationId}</code>
                  {' '}· required_failures: {readiness.lastRun.requiredFailures}
                  {' '}· optional_failures: {readiness.lastRun.optionalFailures}
                </div>
              ) : null}
            </div>
          )}
        </div>
      )}

      {/* RF-16: Aprovação LGPD para import de clientes do PDV (dados pessoais).
          Só aparece quando "Importar clientes do PDV" está ligado — sem uma
          aprovação ativa, promover pra produção bloqueia. */}
      {st?.pdvCustomerImport && (
        <div className={`mt-3 rounded-lg border p-3 text-[12px] ${
          lgpdActive
            ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-200/90'
            : 'border-amber-500/30 bg-amber-500/5 text-amber-200/90'
        }`}>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <strong>Aprovação LGPD (import de clientes do PDV):</strong>{' '}
              {lgpdActive
                ? `ativa desde ${new Date(lgpdApprovals[0].approved_at).toLocaleDateString('pt-BR')} (base: ${lgpdApprovals[0].legal_basis})`
                : 'pendente — dados pessoais só entram em produção com autorização registrada'}
            </div>
            <button
              type="button"
              onClick={() => setLgpdOpen(v => !v)}
              className="text-zinc-300 hover:text-white underline decoration-dotted underline-offset-2"
            >
              {lgpdOpen ? 'ocultar' : (lgpdActive ? 'ver histórico' : 'registrar aprovação')}
            </button>
          </div>
          {lgpdOpen && (
            <div className="mt-3 space-y-3">
              {/* Formulário de nova aprovação */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="text-[11px] text-zinc-400">Base legal
                  <select className={inputCls} value={lgpdLegalBasis} onChange={e => setLgpdLegalBasis(e.target.value)}>
                    <option value="legitimo_interesse">Legítimo interesse</option>
                    <option value="consentimento">Consentimento</option>
                    <option value="execucao_contrato">Execução de contrato</option>
                    <option value="obrigacao_legal">Obrigação legal</option>
                    <option value="protecao_credito">Proteção ao crédito</option>
                  </select>
                </label>
                <label className="text-[11px] text-zinc-400">E-mail do responsável (DPO)
                  <input className={inputCls} value={lgpdEmail} onChange={e => setLgpdEmail(e.target.value)} placeholder="dpo@toulon.com.br" />
                </label>
                <label className="text-[11px] text-zinc-400">Retenção (dias)
                  <input className={inputCls} value={lgpdRetention} onChange={e => setLgpdRetention(e.target.value.replace(/[^0-9]/g, ''))} placeholder="730" />
                </label>
                <label className="text-[11px] text-zinc-400">Perfil de acesso
                  <input className={inputCls} value={lgpdAccessProfile} onChange={e => setLgpdAccessProfile(e.target.value)} placeholder="owner,admin,dpo" />
                </label>
              </div>
              <label className="text-[11px] text-zinc-400 block">Observações (ata/documento de referência)
                <input className={inputCls} value={lgpdNotes} onChange={e => setLgpdNotes(e.target.value)} placeholder="Ata nº XXX de DD/MM/YYYY" />
              </label>
              <Button onClick={saveLgpd} disabled={lgpdSaving} className="zf-button zf-button-secondary">
                {lgpdSaving ? 'Registrando…' : 'Registrar aprovação LGPD'}
              </Button>

              {/* Histórico (trilha de auditoria — nunca some) */}
              {lgpdApprovals.length > 0 && (
                <div className="pt-2 border-t border-zinc-800">
                  <div className="text-[11px] text-zinc-500 mb-1">Histórico ({lgpdApprovals.length}):</div>
                  <ul className="space-y-1">
                    {lgpdApprovals.map((a: any) => (
                      <li key={a.id} className="flex items-start gap-2 text-[11px]">
                        <span className={`inline-flex items-center rounded px-1.5 py-0.5 uppercase tracking-wide ${
                          a.revoked_at
                            ? 'bg-zinc-700/40 text-zinc-400 border border-zinc-600/40'
                            : 'bg-emerald-500/20 text-emerald-200 border border-emerald-500/40'
                        }`}>{a.revoked_at ? 'revogada' : 'ativa'}</span>
                        <span className="text-zinc-300">
                          {new Date(a.approved_at).toLocaleString('pt-BR')} · {a.legal_basis}
                          {a.approved_by_email ? ` · ${a.approved_by_email}` : ''}
                          {a.retention_days ? ` · retenção ${a.retention_days}d` : ''}
                          {a.notes ? ` · ${a.notes}` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="text-xs text-zinc-400">Rede
          <input className={inputCls} value={rede} onChange={e => setRede(e.target.value)} placeholder="rede da TOULON no ERP" />
        </label>
        <label className="text-xs text-zinc-400">Filiais (separadas por vírgula)
          <input className={inputCls} value={filiais} onChange={e => setFiliais(e.target.value)} placeholder="ex.: 1, 2" />
        </label>
        <label className="text-xs text-zinc-400">Ambiente
          <select className={inputCls} value={environment} onChange={e => setEnvironment(e.target.value)}>
            <option value="homolog">Homologação (recomendado no início)</option>
            <option value="prod">Produção</option>
          </select>
        </label>
        <label className="text-xs text-zinc-400">Padrão de URL dos módulos
          <input className={inputCls} value={basePattern} onChange={e => setBasePattern(e.target.value)} placeholder="toulon-fq-grande-rio-{module}.apimodaup.com.br" />
          {basePattern.includes('{module}') ? (
            <div className="mt-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-2 text-[11px] text-zinc-500 space-y-0.5">
              <div>SUPPLY → <span className="text-zinc-300">https://{basePattern.replace('{module}', 'supply').replace(/^https?:\/\//, '').replace(/\/$/, '')}</span></div>
              <div>PRICES → <span className="text-zinc-300">https://{basePattern.replace('{module}', 'price').replace(/^https?:\/\//, '').replace(/\/$/, '')}</span></div>
              <div className="text-zinc-600">Confira se batem com as URLs que a Alterdata enviou (o <code>{'{module}'}</code> vira supply/price automaticamente).</div>
            </div>
          ) : <span className="mt-1 block text-[11px] text-amber-300/80">Use o marcador <code>{'{module}'}</code> — ele vira supply/price. Ex.: toulon-fq-grande-rio-{'{module}'}.apimodaup.com.br</span>}
        </label>
        <label className="text-xs text-zinc-400">Tabela de preço (módulo Price)
          <input className={inputCls} value={priceTable} onChange={e => setPriceTable(e.target.value)} placeholder="nº da tabela de preço da rede (ex.: 1)" />
        </label>
        <label className="text-xs text-zinc-400">Client ID — e-mail do usuário {st?.hasCredentials && <span className="text-emerald-400">(já salvo)</span>}
          <input className={inputCls} value={clientId} onChange={e => setClientId(e.target.value)} placeholder={st?.hasCredentials ? '•••••• (deixe em branco p/ manter)' : 'e-mail do usuário de retaguarda (acesso total)'} autoComplete="off" />
        </label>
        <label className="text-xs text-zinc-400">Client Secret — senha {st?.hasCredentials && <span className="text-emerald-400">(já salvo)</span>}
          <input type="password" className={inputCls} value={clientSecret} onChange={e => setClientSecret(e.target.value)} placeholder={st?.hasCredentials ? '•••••• (deixe em branco p/ manter)' : 'senha do usuário de retaguarda'} autoComplete="new-password" />
        </label>
      </div>

      <div className="mt-4 flex items-center gap-3 flex-wrap">
        <Button onClick={() => save()} disabled={saving} className="zf-button zf-button-primary">
          {saving ? <RefreshCw className="w-4 h-4 mr-2 animate-spin" /> : <ShieldCheck className="w-4 h-4 mr-2" />}
          Salvar configuração
        </Button>
        <Button onClick={testToken} disabled={testing || !st?.hasCredentials} className="zf-button zf-button-secondary" title={!st?.hasCredentials ? 'Salve as credenciais primeiro' : 'Emite um token no Guardian para validar as credenciais'}>
          {testing ? <RefreshCw className="w-4 h-4 mr-2 animate-spin" /> : <Link2 className="w-4 h-4 mr-2" />}
          Testar conexão
        </Button>
        {/* Sync manual funciona com credenciais válidas — não exige a integração
            ativa (o toggle governa só a sincronização automática/agendada). */}
        <Button onClick={() => runSync()} disabled={syncing || resyncing || !st?.hasCredentials} className="zf-button zf-button-secondary" title={!st?.hasCredentials ? 'Salve as credenciais e teste a conexão primeiro' : 'Puxa produtos, variantes, estoque e preços da Alterdata agora (funciona em homologação sem ativar)'}>
          {syncing ? <RefreshCw className="w-4 h-4 mr-2 animate-spin" /> : <RefreshCw className="w-4 h-4 mr-2" />}
          Sincronizar agora
        </Button>
        {/* Ressincronizar do zero: limpa o cursor de delta e reprocessa tudo.
            Necessário quando a config foi corrigida DEPOIS do 1º sync (ex.: lojas
            cadastradas depois) — o cursor só avança, então o saldo antigo não
            voltaria com um sync comum. */}
        <Button onClick={() => runSync({ full: true })} disabled={syncing || resyncing || !st?.hasCredentials} className="zf-button zf-button-secondary" title={!st?.hasCredentials ? 'Salve as credenciais e teste a conexão primeiro' : 'Limpa o controle de versão e reprocessa TODOS os produtos, saldos e preços do zero — use depois de corrigir a configuração (ex.: cadastrar as lojas)'}>
          {resyncing ? <RefreshCw className="w-4 h-4 mr-2 animate-spin" /> : <RefreshCw className="w-4 h-4 mr-2" />}
          Ressincronizar do zero
        </Button>
        {/* Recuperar fechamentos: busca DIRETO no PDV os últimos 90 dias de cada
            filial — resolve a loja cadastrada DEPOIS do 1º sync (o delta global
            do fechamento não volta ao passado recente dela). */}
        <Button onClick={runBackfillClosings} disabled={syncing || resyncing || backfilling || !st?.hasCredentials} className="zf-button zf-button-secondary" title={!st?.hasCredentials ? 'Salve as credenciais e teste a conexão primeiro' : 'Recupera os fechamentos dos últimos 90 dias de cada filial buscando direto no PDV — use quando cadastrou uma loja depois do 1º sync e o fechamento dela não aparece'}>
          {backfilling ? <RefreshCw className="w-4 h-4 mr-2 animate-spin" /> : <RefreshCw className="w-4 h-4 mr-2" />}
          Recuperar fechamentos
        </Button>
        {/* Diagnóstico: probe cada endpoint separadamente para isolar qual está
            devolvendo 500 na homologação (por eliminação). */}
        <Button onClick={runProbe} disabled={probing || !st?.hasCredentials} className="zf-button zf-button-secondary" title={!st?.hasCredentials ? 'Salve as credenciais e teste a conexão primeiro' : 'Testa cada endpoint (produtos, códigos de barras, saldo, preço) separadamente e mostra o HTTP de cada um — para isolar qual falha'}>
          {probing ? <RefreshCw className="w-4 h-4 mr-2 animate-spin" /> : <Activity className="w-4 h-4 mr-2" />}
          Testar módulos
        </Button>
        {/* Filiais órfãs: acha filial que vende no ERP sem loja no ZapFlow — e até
            quando ela movimentou (pra localizar loja que migrou de código). */}
        <Button onClick={runOrphans} disabled={orphansBusy || !st?.hasCredentials} className="zf-button zf-button-secondary" title={!st?.hasCredentials ? 'Salve as credenciais e teste a conexão primeiro' : 'Lista as filiais que vendem no ERP mas não têm loja cadastrada, com a última data de movimento — pra achar pra onde uma loja migrou de código'}>
          {orphansBusy ? <RefreshCw className="w-4 h-4 mr-2 animate-spin" /> : <Activity className="w-4 h-4 mr-2" />}
          Filiais órfãs
        </Button>
        {/* Linha do tempo: primeiro/último dia com venda de cada código — pra
            provar migração de código (velho parou ↔ novo começou). */}
        <Button onClick={runTimeline} disabled={timelineBusy || !st?.hasCredentials} className="zf-button zf-button-secondary" title={!st?.hasCredentials ? 'Salve as credenciais e teste a conexão primeiro' : 'Mostra o primeiro e o último dia com venda de cada código de filial — pra confirmar quando um código parou e o outro começou (loja que migrou de código)'}>
          {timelineBusy ? <RefreshCw className="w-4 h-4 mr-2 animate-spin" /> : <Activity className="w-4 h-4 mr-2" />}
          Linha do tempo
        </Button>
        {/* Raio-X do dia: quando o total do sistema no fechamento não bate com a
            folha da loja — mostra as linhas cruas do resumo do caixa × boletas. */}
        <Button onClick={runXray} disabled={xrayBusy || !st?.hasCredentials} className="zf-button zf-button-secondary" title={!st?.hasCredentials ? 'Salve as credenciais e teste a conexão primeiro' : 'Mostra as linhas cruas do resumo do caixa (título e valor, por turno) e a soma das boletas do dia — pra descobrir onde está o valor que falta quando o total do sistema não bate com a folha'}>
          {xrayBusy ? <RefreshCw className="w-4 h-4 mr-2 animate-spin" /> : <Activity className="w-4 h-4 mr-2" />}
          Raio-X do dia
        </Button>
        <label className="flex items-center gap-2 text-sm text-zinc-300">
          <input type="checkbox" checked={!!st?.enabled} onChange={e => save({ enabled: e.target.checked })} disabled={saving} />
          Integração ativa
        </label>
        <label className="flex items-center gap-2 text-sm text-zinc-300" title="Preenche o fechamento diário PENDENTE de cada loja com o total e as formas de pagamento vindos do PDV — a loja não precisa digitar. Quem informar manualmente antes continua valendo (conferência supervisionada).">
          <input type="checkbox" checked={!!st?.pdvAutoClosing} onChange={e => save({ pdvAutoClosing: e.target.checked })} disabled={saving} />
          Fechamento automático pelo PDV
        </label>
        <label className="flex items-center gap-2 text-sm text-zinc-300" title="Importa a base de CLIENTES do PDV (nome, CPF, celular, e-mail, aniversário) para Operação da Rede → Clientes (PDV). É uma base SEPARADA — não entra nos contatos do WhatsApp nem aciona a IA. Dado pessoal: só ligue com autorização (LGPD).">
          <input type="checkbox" checked={!!st?.pdvCustomerImport} onChange={e => save({ pdvCustomerImport: e.target.checked })} disabled={saving} />
          Importar clientes do PDV
        </label>
        {st?.pdvCustomerImport && (
          <label className="flex items-center gap-2 text-sm text-zinc-300" title="PDV por loja: importa SÓ os clientes das filiais configuradas nesta conta (o stream do Alterdata traz a rede inteira; esta opção filtra pela filial). Use nas contas de loja (filiais = só a da loja). Deixe DESLIGADO na conta consolidada (guarda-chuva), que importa todas as filiais.">
            <input type="checkbox" checked={!!st?.pdvFilialScoped} onChange={e => save({ pdvFilialScoped: e.target.checked })} disabled={saving} />
            Só clientes das filiais desta conta
          </label>
        )}
        {st?.tokenExpiresAt && <span className="text-[11px] text-zinc-500">token expira: {new Date(st.tokenExpiresAt).toLocaleString('pt-BR')}</span>}
      </div>

      {/* Resultado da última sincronização — fica na tela (o toast some rápido). */}
      {lastSync && (
        <div className={`mt-3 rounded-lg border px-3 py-2 text-xs ${lastSync.ok ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-200' : 'border-rose-500/30 bg-rose-500/5 text-rose-200'}`}>
          <span className="font-semibold">{lastSync.ok ? 'Última sincronização: ' : 'Falha na sincronização: '}</span>
          {lastSync.text}
          <span className="text-zinc-500"> · {new Date(lastSync.at).toLocaleString('pt-BR')}</span>
        </div>
      )}

      {/* Resultado do "Recuperar fechamentos" — antes ficava invisível. Mostra o
          que o backfill fez por filial (aplicados / sem loja / erros) pra dar pra
          diagnosticar quando a loja segue zerada. */}
      {backfillResult && (
        <div className="mt-2 rounded-lg border border-sky-500/30 bg-sky-500/5 px-3 py-2 text-xs text-sky-200">
          <span className="font-semibold">Recuperar fechamentos (última): </span>
          {Number(backfillResult.applied || 0)} dia(s) aplicado(s)
          {Number(backfillResult.skippedNoStore || 0) ? ` · ${backfillResult.skippedNoStore} sem loja cadastrada` : ''}
          {backfillResult.at ? <span className="text-zinc-500"> · {new Date(backfillResult.at).toLocaleString('pt-BR')}</span> : null}
          {Array.isArray(backfillResult.results) && backfillResult.results.length > 0 && (
            <div className="mt-1 space-y-0.5 text-[11px] text-sky-300/80">
              {backfillResult.results.map((r: any, i: number) => (
                <div key={i}>
                  <span className="font-medium">filial {r.filial}</span>
                  {r.storeName ? ` → loja "${r.storeName}"` : (Number(r.skippedNoStore || 0) ? ' → sem loja cadastrada' : '')}
                  {': '}{Number(r.applied || 0)} aplicado(s)
                  {r.persisted != null ? ` · ${Number(r.persisted || 0)} no banco c/ sistema>0` : ''}
                  {Number(r.errors || 0) ? ` · ${r.errors} erro(s)` : ''}
                  {Array.isArray(r.sample) && r.sample.length > 0 && (
                    <span className="text-zinc-500"> · ex.: {r.sample.slice(0, 3).map((s: any) => `${s.date}=${Number(s.total).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`).join(', ')}</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Linha do tempo por filial: primeiro/último dia com venda de cada código.
          Se um código PAROU e outro COMEÇOU logo em seguida, é a mesma loja que
          migrou de código. */}
      {timeline && Array.isArray(timeline.results) && (
        <div className="mt-2 rounded-lg border border-violet-500/30 bg-violet-500/5 px-3 py-2 text-xs">
          <div className="font-semibold text-violet-200 mb-2">
            Linha do tempo por filial
            {timeline.at ? <span className="font-normal text-zinc-500"> · {new Date(timeline.at).toLocaleString('pt-BR')}</span> : null}
          </div>
          <div className="space-y-1 text-[11px] text-violet-200/90">
            {timeline.results.map((r: any, i: number) => (
              <div key={i}>
                <span className="font-medium">filial {r.filial}</span>
                {': '}
                {r.firstData
                  ? <>começou <span className="font-semibold">{r.firstData}</span> · parou/último <span className="font-semibold">{r.lastData}</span> · {Number(r.daysWithData || 0)} dia(s) com venda</>
                  : 'sem venda na janela'}
                {r.lastMovement ? <span className="text-zinc-500"> · últ. movimento {r.lastMovement}</span> : ''}
                {Number(r.errors || 0) ? <span className="text-zinc-500"> · {r.errors} erro(s)</span> : ''}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Raio-X do dia: as linhas CRUAS do resumo do caixa × soma das boletas ×
          o que o fechamento gravou — pra achar onde está o valor que falta. */}
      {xray && (
        <div className="mt-2 rounded-lg border border-cyan-500/30 bg-cyan-500/5 px-3 py-2 text-xs">
          <div className="font-semibold text-cyan-200 mb-2">Raio-X do dia — filial {xray.filial} · {xray.date}</div>
          {(xray.queryState === 'auth_error' || xray.queryState === 'request_error') && (
            <p className="mb-2 rounded-lg border border-red-500/40 bg-red-500/10 p-2 font-semibold text-red-300">
              Consulta ao vivo à AlterData FALHOU {xray.queryState === 'auth_error' ? '(credenciais ausentes)' : '(erro de requisição)'}. Os valores abaixo são dados HISTÓRICOS já gravados no ZapFlow — NÃO representam uma consulta atual. Diagnóstico inconclusivo até restabelecer a conexão.
              {xray.lastSystemDataAt ? <span className="block font-normal">Última vez que a AlterData entregou dados p/ esta filial: {new Date(xray.lastSystemDataAt.replace(' ', 'T') + 'Z').toLocaleString('pt-BR')}.</span> : null}
            </p>
          )}
          {xray.queryState === 'partial_success' && (
            <p className="mb-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-amber-200">
              Consulta PARCIAL: responderam os turnos {(xray.turnos || []).filter((t: any) => t.state === 'rows' || t.state === 'empty').map((t: any) => t.turno).join(', ') || '—'}; falharam {(xray.turnos || []).filter((t: any) => t.state === 'auth' || t.state === 'error').map((t: any) => t.turno).join(', ') || '—'}. O total pode estar incompleto.
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <div className="text-[11px] uppercase tracking-wide text-zinc-500 mb-1">Resumo do caixa (linhas cruas, por turno)</div>
              {(xray.resumo || []).length === 0 && (
                xray.queryState === 'success_empty'
                  ? <p className="text-zinc-500">Nenhuma linha devolvida — a AlterData respondeu, mas o caixa do dia não tem movimento fechado.</p>
                  : <p className="text-red-300">Sem linhas porque a consulta ao vivo não completou (veja o aviso acima). Isto NÃO quer dizer "dia sem movimento".</p>
              )}
              <div className="space-y-0.5">
                {(xray.resumo || []).map((r: any, i: number) => (
                  <div key={i} className={/total de vendas/i.test(r.titulo) ? 'text-cyan-200 font-semibold' : 'text-zinc-300'}>
                    <span className="text-zinc-500">T{r.turno}</span> · {r.titulo || '(sem título)'}: {Number(r.valor).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                  </div>
                ))}
              </div>
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wide text-zinc-500 mb-1">Boletas do dia (VendaMalote no banco)</div>
              <p className="text-zinc-200">{xray.boletas?.count || 0} boleta(s) válidas · total <span className="font-semibold">{Number(xray.boletas?.total || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</span>{xray.boletas?.cancelled ? ` · ${xray.boletas.cancelled} cancelada(s)` : ''}</p>
              {xray.closing && (
                <p className="mt-2 text-zinc-400"><span className="text-zinc-500">(dado histórico do banco)</span> Fechamento gravado: sistema {xray.closing.systemTotal != null ? Number(xray.closing.systemTotal).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : '—'}
                  {xray.closing.systemTurnos ? ` (turnos ${JSON.stringify(xray.closing.systemTurnos)})` : ''} · informado {xray.closing.informedTotal != null ? Number(xray.closing.informedTotal).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : '—'} · {xray.closing.status || '—'}</p>
              )}
              {/* Orientação CALCULADA com os valores reais (não afirma que as
                  boletas somam a folha quando não somam). */}
              {(() => {
                const brl = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
                const bol = Number(xray.boletas?.total || 0);
                const sys = xray.closing?.systemTotal, inf = xray.closing?.informedTotal;
                const live = xray.queryState === 'success_with_rows' || xray.queryState === 'partial_success';
                const dSys = sys != null ? Math.round((bol - sys) * 100) / 100 : null;
                const dInf = inf != null ? Math.round((bol - inf) * 100) / 100 : null;
                const dSysInf = sys != null && inf != null ? Math.round((sys - inf) * 100) / 100 : null;
                return (
                  <div className="mt-2 text-[11px] text-zinc-500">
                    <p className="font-medium text-zinc-400">Diferenças (não misture as três):</p>
                    <p>Boletas {brl(bol)} × sistema {sys != null ? brl(sys) : '—'} = {dSys != null ? brl(dSys) : '—'}</p>
                    <p>Boletas {brl(bol)} × informado {inf != null ? brl(inf) : '—'} = {dInf != null ? brl(dInf) : '—'}</p>
                    <p>Sistema × informado = {dSysInf != null ? brl(dSysInf) : '—'}</p>
                    <p className="mt-1">{live
                      ? 'Sistema e boletas vêm de consulta AO VIVO. Se as boletas cobrem o dia e o "Total de Vendas" vem menor, o valor que falta está em OUTRA linha do resumo (mande o print). Se as boletas também vêm menores, as vendas não passaram no caixa — divergência real.'
                      : 'Sistema e boletas são dados HISTÓRICOS do banco. Sem consulta ao vivo (credenciais), a diferença não pode ser atribuída a nenhuma origem — restabeleça a conexão e rode de novo. Para achar a diferença das boletas, abra o quadro de boletas e reconcilie uma a uma (troca/devolução/cancelamento/data).'}</p>
                  </div>
                );
              })()}
            </div>
          </div>
          {Array.isArray(xray.errors) && xray.errors.length > 0 && <p className="mt-2 text-[11px] text-amber-300">{xray.errors.join(' · ')}</p>}
        </div>
      )}

      {/* Filiais órfãs: vendem no ERP sem loja cadastrada, com a última data de
          movimento — a que tiver movimento recente é candidata a loja migrada. */}
      {orphans && (
        <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs">
          <div className="font-semibold text-amber-200 mb-2">Filiais que vendem no ERP × loja cadastrada</div>
          <div className="space-y-1">
            {orphans.map((r, i) => (
              <div key={i} className={r.hasStore ? 'text-zinc-300' : 'text-amber-200'}>
                <span className="font-medium">filial {r.filial}</span> · venda ERP {Number(r.totalVenda).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                {r.hasStore
                  ? <> · loja "{r.storeName}" ✓</>
                  : <> · <span className="font-semibold">SEM loja cadastrada</span>{r.lastMovement ? ` · últ. movimento ${new Date(r.lastMovement + 'T12:00:00Z').toLocaleDateString('pt-BR')}${r.lastFinalized === false ? ' (caixa aberto)' : ''}` : ' · sem movimento recente'}</>}
              </div>
            ))}
          </div>
          <div className="mt-2 text-[11px] text-zinc-500">Uma filial SEM loja com movimento recente é candidata a "pra onde a loja migrou de código" — cadastre uma loja com esse código.</div>
        </div>
      )}

      {/* Diagnóstico por endpoint — verde = OK, vermelho = falha (com o HTTP e um
          trecho do corpo), para isolar por eliminação qual módulo está em 500. */}
      {probes && (
        <div className="mt-3 rounded-lg border border-zinc-700/60 bg-zinc-900/40 px-3 py-2 text-xs">
          <div className="font-semibold text-zinc-200 mb-2">Teste de módulos (por endpoint)</div>
          <div className="space-y-1">
            {probes.map((p, i) => (
              <div key={i} className="flex items-start gap-2">
                <span className={`mt-0.5 inline-block w-2 h-2 rounded-full flex-shrink-0 ${p.ok ? 'bg-emerald-400' : 'bg-rose-400'}`} />
                <div className="min-w-0">
                  <span className={`font-medium ${p.ok ? 'text-emerald-200' : 'text-rose-200'}`}>{p.resource}</span>
                  <span className="text-zinc-500"> · HTTP {p.status || '—'}</span>
                  <span className="text-zinc-600 ml-2 font-mono text-[10px]">{p.path}</span>
                  {/* Mostra sempre um trecho do corpo (não só em erro): um 200 com
                      corpo vazio/num formato inesperado é a causa comum de "0
                      saldos/preços" — ver o corpo revela o envelope de cada API. */}
                  {p.snippet && <div className={`mt-0.5 break-words whitespace-pre-wrap font-mono text-[10px] max-h-24 overflow-auto rounded bg-zinc-950/60 px-1.5 py-1 ${p.ok ? 'text-zinc-400' : 'text-rose-300/80'}`}>{p.snippet || '(corpo vazio)'}</div>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
