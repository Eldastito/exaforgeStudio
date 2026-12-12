import db from "./db.js";
import { EncryptionService } from "./EncryptionService.js";
import { AlterdataProfileService, type AlterdataEnvironment } from "./AlterdataProfileService.js";
import { BusinessSignalService } from "./BusinessSignalService.js";

/**
 * Conector Alterdata/ModaUp — FACHADA legada (ADR-105 + ADR-198).
 *
 * A partir de PRD-ZF-ALTERDATA-GOLIVE-01 PR 2, este serviço vira uma
 * FACHADA ADITIVA sobre {@link AlterdataProfileService}. Preserva a API antiga
 * (chamadas por `orgId` sem `environment`) resolvendo o environment corrente
 * a partir de `alterdata_integration_settings.environment` e delegando todas
 * as operações env-escopadas (token, cursor, URL, credencial) pro profile
 * correspondente.
 *
 * Resultado prático:
 *   - Trocar `environment` no dropdown troca INSTANTANEAMENTE token, cursor,
 *     credencial e URL usados — antes ficavam grudados no que foi salvo uma
 *     vez.
 *   - Homolog e prod ficam isolados: cursor que avançou em homolog NUNCA é
 *     lido em prod.
 *   - `enabled` e `sync_interval_minutes` seguem globais por org (não
 *     env-escopados) — continuam na tabela legada.
 *
 * Compatibilidade:
 *   - Callers antigos (`AlterdataSyncRunner`, `AlterdataSyncService`, UI)
 *     continuam chamando `getCursor(org, mod, res, fil)` sem alteração.
 *   - Backfill on-demand: primeira leitura do profile do env corrente
 *     copia a linha do legado (idempotente).
 */

// Os microserviços da ModaUp e o subdomínio padrão (o base_pattern substitui
// {module} por estes valores). rede/filial vão nos paths, não aqui.
export const ALTERDATA_MODULES: Record<string, string> = {
  supply: "supply",
  price: "price",
  crm: "crm",
  sales: "sales",
  ecommerce: "ecommerce",
  tributario: "tributary",
  receber: "receber",
  logistic: "logistic",
  purchase: "purchase",
  humanresources: "humanresources",
  financial: "financial",
};

export interface AlterdataSettingsInput {
  enabled?: boolean;
  environment?: AlterdataEnvironment;
  rede?: string | null;
  filiais?: string[];
  basePattern?: string | null;        // ex.: 'toulon-{module}.apimodaup.com.br'
  moduleBaseUrls?: Record<string, string>;
  authConfig?: Record<string, any> | null; // client_id/secret ou api key — cifrado
  syncIntervalMinutes?: number;
  priceTable?: string | null;               // nº da tabela de preço da rede (módulo Price)
}

export class AlterdataConnectorService {
  private static row(orgId: string): any {
    return db.prepare(`SELECT * FROM alterdata_integration_settings WHERE organization_id = ?`).get(orgId) as any;
  }

  /**
   * Environment corrente da org (baseado na linha legada, que é a "seleção
   * ativa" do dropdown). Fallback pra 'homolog' quando não há linha.
   */
  private static currentEnv(orgId: string): AlterdataEnvironment {
    const r = this.row(orgId);
    return r?.environment === "prod" ? "prod" : "homolog";
  }

  static isEnabled(orgId: string): boolean {
    const r = this.row(orgId);
    return !!(r && r.enabled);
  }

  /**
   * Cria/atualiza a config. `enabled` e `sync_interval_minutes` são globais
   * por org (permanecem na tabela legada). O restante é env-escopado e vai
   * pro profile do env resolvido (input.environment ou o corrente).
   */
  static saveSettings(orgId: string, input: AlterdataSettingsInput): void {
    const cur = this.row(orgId);
    const nextEnv: AlterdataEnvironment = input.environment && ["homolog", "prod"].includes(input.environment)
      ? input.environment
      : (cur?.environment === "prod" ? "prod" : "homolog");

    const legacyNext = {
      enabled: input.enabled != null ? (input.enabled ? 1 : 0) : (cur?.enabled ?? 0),
      environment: nextEnv,
      rede: input.rede !== undefined ? (input.rede || null) : (cur?.rede ?? null),
      filiais_json: input.filiais !== undefined ? JSON.stringify(input.filiais || []) : (cur?.filiais_json ?? null),
      base_pattern: input.basePattern !== undefined ? (input.basePattern || null) : (cur?.base_pattern ?? null),
      module_base_urls_json: input.moduleBaseUrls !== undefined ? JSON.stringify(input.moduleBaseUrls || {}) : (cur?.module_base_urls_json ?? null),
      auth_config_enc: input.authConfig !== undefined ? (input.authConfig ? EncryptionService.encrypt(JSON.stringify(input.authConfig)) : null) : (cur?.auth_config_enc ?? null),
      sync_interval_minutes: input.syncIntervalMinutes != null ? Math.max(1, Math.floor(input.syncIntervalMinutes)) : (cur?.sync_interval_minutes ?? 15),
      price_table: input.priceTable !== undefined ? (input.priceTable ? String(input.priceTable).trim() : null) : (cur?.price_table ?? null),
    };
    if (cur) {
      db.prepare(
        `UPDATE alterdata_integration_settings SET enabled=?, environment=?, rede=?, filiais_json=?, base_pattern=?, module_base_urls_json=?, auth_config_enc=?, sync_interval_minutes=?, price_table=?, updated_at=CURRENT_TIMESTAMP WHERE organization_id=?`
      ).run(legacyNext.enabled, legacyNext.environment, legacyNext.rede, legacyNext.filiais_json, legacyNext.base_pattern, legacyNext.module_base_urls_json, legacyNext.auth_config_enc, legacyNext.sync_interval_minutes, legacyNext.price_table, orgId);
    } else {
      db.prepare(
        `INSERT INTO alterdata_integration_settings (organization_id, enabled, environment, rede, filiais_json, base_pattern, module_base_urls_json, auth_config_enc, sync_interval_minutes, price_table) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(orgId, legacyNext.enabled, legacyNext.environment, legacyNext.rede, legacyNext.filiais_json, legacyNext.base_pattern, legacyNext.module_base_urls_json, legacyNext.auth_config_enc, legacyNext.sync_interval_minutes, legacyNext.price_table);
    }

    // Espelha os campos env-escopados no profile do env resolvido. Só
    // repassa o que veio no input — não sobrescreve outros campos do profile.
    const profilePatch: Parameters<typeof AlterdataProfileService.saveProfile>[2] = {};
    if (input.basePattern !== undefined) profilePatch.basePattern = input.basePattern;
    if (input.moduleBaseUrls !== undefined) profilePatch.moduleBaseUrls = input.moduleBaseUrls;
    if (input.authConfig !== undefined) profilePatch.authConfig = input.authConfig;
    if (input.rede !== undefined) profilePatch.rede = input.rede;
    if (input.filiais !== undefined) profilePatch.filiais = input.filiais;
    if (input.priceTable !== undefined) profilePatch.priceTable = input.priceTable;
    if (Object.keys(profilePatch).length > 0) {
      AlterdataProfileService.saveProfile(orgId, nextEnv, profilePatch);
    }
  }

  /** Visão SEM segredos (para a UI/API) — nunca devolve token/credencial em texto. */
  static publicSettings(orgId: string): any {
    const r = this.row(orgId);
    if (!r) {
      return { configured: false, enabled: false, environment: "homolog", rede: null, filiais: [], hasCredentials: false, hasToken: false, tokenExpiresAt: null, syncIntervalMinutes: 15, modules: Object.keys(ALTERDATA_MODULES) };
    }
    const env: AlterdataEnvironment = r.environment === "prod" ? "prod" : "homolog";
    // Prefere dados do profile do env corrente; cai no legado se profile não existir.
    const profile = AlterdataProfileService.publicProfileFor(orgId, env);
    let legacyFiliais: string[] = [];
    try { legacyFiliais = JSON.parse(r.filiais_json || "[]"); } catch { /* noop */ }
    return {
      configured: true,
      enabled: !!r.enabled,
      environment: env,
      rede: profile.configured ? profile.rede : (r.rede || null),
      filiais: profile.configured ? profile.filiais : legacyFiliais,
      basePattern: profile.configured ? profile.basePattern : (r.base_pattern || null),
      priceTable: profile.configured ? profile.priceTable : (r.price_table || null),
      hasCredentials: profile.hasCredentials || !!r.auth_config_enc,
      hasToken: profile.hasToken || !!r.access_token_enc,
      tokenExpiresAt: profile.tokenExpiresAt || r.token_expires_at || null,
      syncIntervalMinutes: r.sync_interval_minutes || 15,
      modules: Object.keys(ALTERDATA_MODULES),
    };
  }

  /**
   * Diagnóstico em LINGUAGEM DE NEGÓCIO: "a GRADE (tamanho/cor) está chegando
   * da Alterdata?" — hoje isso só dá pra inferir do resumo técnico da última
   * sync ("890 variantes"). Aqui responde direto, derivado por query (RN-004):
   * grade = variantes importadas do catálogo (external_ref preenchido, com
   * tamanho ou cor). Também diz se há estoque por loja da Alterdata. Read-only,
   * isolado por org. É o que a loja virtual precisa como fonte única.
   */
  static catalogGradeStatus(orgId: string): { connected: boolean; gradeFlowing: boolean; variantsWithGrade: number; productsFromAlterdata: number; storeStockRows: number } {
    const pub = this.publicSettings(orgId);
    const connected = !!pub.enabled && !!pub.hasToken;
    const count = (sql: string): number => { try { return Number((db.prepare(sql).get(orgId) as any)?.c || 0); } catch { return 0; } };
    const variantsWithGrade = count(`SELECT COUNT(*) c FROM product_variants WHERE organization_id = ? AND external_ref IS NOT NULL AND TRIM(external_ref) <> '' AND (size IS NOT NULL OR color IS NOT NULL)`);
    const productsFromAlterdata = count(`SELECT COUNT(*) c FROM products_services WHERE organization_id = ? AND external_ref IS NOT NULL AND TRIM(external_ref) <> ''`);
    const storeStockRows = count(`SELECT COUNT(*) c FROM retail_store_inventory WHERE organization_id = ?`);
    return { connected, gradeFlowing: variantsWithGrade > 0, variantsWithGrade, productsFromAlterdata, storeStockRows };
  }

  /**
   * Credencial decifrada do env corrente. Prefere profile (isolado por env);
   * cai no legado se profile ainda não tem — mantém zero-regressão.
   */
  static getAuthConfig(orgId: string): Record<string, any> | null {
    const env = this.currentEnv(orgId);
    const fromProfile = AlterdataProfileService.getAuthConfig(orgId, env);
    if (fromProfile) return fromProfile;
    const r = this.row(orgId);
    if (!r?.auth_config_enc) return null;
    const dec = EncryptionService.decrypt(r.auth_config_enc);
    if (!dec) return null;
    try { return JSON.parse(dec); } catch { return null; }
  }

  /**
   * Grava o token corrente (cifrado) + validade NO PROFILE do env corrente.
   * Homolog e prod ficam isolados: nunca mais sobrescreve o token do outro.
   */
  static setAccessToken(orgId: string, token: string, expiresAt: Date | string | null): void {
    if (!this.row(orgId)) this.saveSettings(orgId, {}); // garante a linha legada
    const env = this.currentEnv(orgId);
    AlterdataProfileService.setAccessToken(orgId, env, token, expiresAt);
  }

  /**
   * Token válido do env corrente. Prefere profile; cai no legado só se
   * ninguém escreveu no profile ainda (compat).
   */
  static getAccessToken(orgId: string): string | null {
    const env = this.currentEnv(orgId);
    const fromProfile = AlterdataProfileService.getAccessToken(orgId, env);
    if (fromProfile) return fromProfile;
    const r = this.row(orgId);
    if (!r?.access_token_enc) return null;
    if (r.token_expires_at && new Date(r.token_expires_at).getTime() <= Date.now()) return null;
    return EncryptionService.decrypt(r.access_token_enc);
  }

  /** Base URL (https) de um módulo no env corrente. */
  static moduleBaseUrl(orgId: string, moduleKey: string): string | null {
    const env = this.currentEnv(orgId);
    const fromProfile = AlterdataProfileService.moduleBaseUrl(orgId, env, moduleKey, ALTERDATA_MODULES);
    if (fromProfile) return fromProfile;
    // Fallback pro legado (zero-regressão pra org que ainda não tem profile).
    const sub = ALTERDATA_MODULES[moduleKey];
    if (!sub) return null;
    const r = this.row(orgId);
    if (r?.module_base_urls_json) {
      try { const map = JSON.parse(r.module_base_urls_json); if (map[moduleKey]) return String(map[moduleKey]).replace(/\/$/, ""); } catch { /* noop */ }
    }
    const pattern = r?.base_pattern;
    if (!pattern) return null;
    const host = String(pattern).replace("{module}", sub);
    return `https://${host.replace(/^https?:\/\//, "").replace(/\/$/, "")}`;
  }

  // ---- Fechamento automático pelo PDV (Fase 2) ----
  // Quando ligado, o sync preenche o fechamento diário PENDENTE com o total (e
  // formas de pagamento) do PDV — a loja não precisa digitar; quem informar
  // manualmente antes continua valendo (modo supervisionado por fechamento).
  static isPdvAutoClosing(orgId: string): boolean {
    return this.getCursor(orgId, "_meta", "pdvAutoClosing", "") === "1";
  }
  static setPdvAutoClosing(orgId: string, on: boolean): void {
    this.setCursor(orgId, "_meta", "pdvAutoClosing", "", on ? "1" : "0");
  }

  // Importar a base de CLIENTES do PDV (ClienteMalote → retail_pdv_customers).
  // Opt-in por LGPD: dado pessoal só entra com autorização explícita, e numa
  // base SEPARADA (não polui os contatos/inbox do WhatsApp).
  static isPdvCustomerImport(orgId: string): boolean {
    return this.getCursor(orgId, "_meta", "pdvCustomerImport", "") === "1";
  }
  static setPdvCustomerImport(orgId: string, on: boolean): void {
    this.setCursor(orgId, "_meta", "pdvCustomerImport", "", on ? "1" : "0");
  }

  // Escopar a IMPORTAÇÃO de clientes do PDV às filiais configuradas na conta
  // (ADR TOULON "PDV por loja", Caminho 2a). O stream `ClienteMalote` traz a REDE
  // inteira; com esta flag ligada, só entram os clientes cuja `filial` está na
  // lista de `filiais` desta conta. Opt-in (default OFF) → 0-regressão: a conta
  // guarda-chuva (TOULON) segue importando TODOS. Uma conta de loja liga a flag +
  // configura `filiais=[só a dela]` e passa a importar SÓ os seus clientes.
  static isPdvFilialScoped(orgId: string): boolean {
    return this.getCursor(orgId, "_meta", "pdvFilialScoped", "") === "1";
  }
  static setPdvFilialScoped(orgId: string, on: boolean): void {
    this.setCursor(orgId, "_meta", "pdvFilialScoped", "", on ? "1" : "0");
  }
  /**
   * Conjunto de filiais permitidas na importação de clientes desta conta, ou
   * `null` (= sem filtro, importa a rede inteira). Retorna Set só quando a conta
   * OPTOU pelo escopo (`isPdvFilialScoped`) E tem filiais configuradas. Códigos
   * normalizados (trim + maiúsculas) para casar com o `filial` do cliente. Puro/
   * testável; usado pelo sync de clientes (Caminho 2a "PDV por loja").
   */
  static pdvFilialAllowSet(orgId: string, filiais: any): Set<string> | null {
    if (!this.isPdvFilialScoped(orgId)) return null;
    const list = Array.isArray(filiais) ? filiais.map((f: any) => String(f).trim().toUpperCase()).filter(Boolean) : [];
    return list.length ? new Set(list) : null;
  }

  // ---- cursor do delta-sync (env-escopado via profile) ----

  static getCursor(orgId: string, module: string, resource: string, filial = ""): string {
    const env = this.currentEnv(orgId);
    return AlterdataProfileService.getCursor(orgId, env, module, resource, filial);
  }

  /**
   * Zera os cursores de delta do ENV CORRENTE (menos o `_meta`/lastRun). O
   * outro env fica intacto — troca no dropdown pra limpar aquele.
   */
  static clearCursors(orgId: string): number {
    const env = this.currentEnv(orgId);
    return AlterdataProfileService.clearCursors(orgId, env);
  }

  static setCursor(orgId: string, module: string, resource: string, filial: string, version: string | number): void {
    const env = this.currentEnv(orgId);
    AlterdataProfileService.setCursor(orgId, env, module, resource, filial, version);
  }

  /**
   * Emissão/renovação do token pelo GUARDIAN da ModaUp (ADR-105 — contrato
   * recebido). Fluxo OAuth2 `client_credentials`:
   *   POST https://guardian.apimodaup.com.br/connect/token
   *   grant_type=client_credentials, client_id=<e-mail>, client_secret=<senha>,
   *   scope=<módulos>  (application/x-www-form-urlencoded)
   * O client_id/secret são o e-mail/senha de um usuário de RETAGUARDA com acesso
   * total (Cadastros › ...). Grava o access_token cifrado + validade e o devolve.
   * O cliente HTTP é injetável (teste offline, sem tocar a rede).
   */
  static async acquireToken(orgId: string): Promise<{ accessToken: string; expiresAt: string }> {
    const auth = this.getAuthConfig(orgId);
    const clientId = auth?.clientId || auth?.client_id;
    const clientSecret = auth?.clientSecret || auth?.client_secret;
    if (!clientId || !clientSecret) {
      // Sem credencial o sync inteiro morre em silêncio e TODO fechamento novo
      // fica sem system_total (caso Toulon 19-23/09: senha da retaguarda
      // trocada e ninguém percebeu até os números divergirem). Registra a
      // falha ANTES de lançar pra ela aparecer no Radar e na conferência.
      this.recordAuthFailure(orgId, "credenciais ausentes (client_id/client_secret de usuário de retaguarda)");
      throw new Error("Alterdata Guardian: credenciais ausentes. Informe client_id (e-mail) e client_secret (senha) de um usuário de retaguarda com acesso total.");
    }
    const tokenUrl = auth?.tokenUrl || auth?.token_url || GUARDIAN_TOKEN_URL;
    const scope = auth?.scope || GUARDIAN_DEFAULT_SCOPE;
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: String(clientId),
      client_secret: String(clientSecret),
      scope: String(scope),
    }).toString();

    const http: TokenHttp = _tokenHttp || ((url, init) => fetch(url, init) as any);
    // Guardian que não responde não é credencial errada: não registra falha de
    // autenticação, só desiste no limite de tempo (ver withAlterdataTimeout).
    const res = await withAlterdataTimeout("Alterdata Guardian (token)", (signal) => http(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body,
      signal,
    }));
    if (!res.ok) {
      // O corpo da resposta do Guardian pode carregar detalhe sensível e a
      // exceção pode ir parar em log fora do Radar: não embutir o corpo cru.
      // Extrai só o CÓDIGO OAuth (`error`), whitelist [a-z_], e descarta o resto.
      const txt = await res.text().catch(() => "");
      const oauthErr = (txt.match(/"error"\s*:\s*"([a-z_]{1,40})"/i)?.[1] || "").toLowerCase();
      this.recordAuthFailure(orgId, `falha ao emitir token (HTTP ${res.status}${oauthErr ? `, ${oauthErr}` : ""})`);
      throw new Error(`Alterdata Guardian: falha ao emitir token (HTTP ${res.status}${oauthErr ? `, ${oauthErr}` : ""}).`);
    }
    const data: any = await res.json();
    const accessToken = data?.access_token;
    if (!accessToken) { this.recordAuthFailure(orgId, "resposta do Guardian sem access_token"); throw new Error("Alterdata Guardian: resposta sem access_token."); }
    const expiresIn = Number(data?.expires_in || 3600);
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
    this.setAccessToken(orgId, accessToken, expiresAt);
    this.clearAuthFailure(orgId);
    return { accessToken, expiresAt };
  }

  /**
   * FALHA DE AUTENTICAÇÃO visível (caso Toulon): grava a última falha no
   * cursor `_meta`/`lastAuthError` (a conferência de valores lê e mostra o
   * banner) e publica um sinal deduplicado no Radar. Best-effort: registrar a
   * falha nunca pode quebrar o fluxo que já vai lançar o erro real.
   */
  static recordAuthFailure(orgId: string, message: string): void {
    const at = new Date().toISOString();
    try { this.setCursor(orgId, "_meta", "lastAuthError", "", JSON.stringify({ message, at })); } catch { /* noop */ }
    try {
      BusinessSignalService.publish(orgId, {
        domain: "retail_ops", signalType: "alterdata_auth_falha", severity: "critical",
        basis: "fact", confidence: 1, sourceService: "alterdata_sync",
        sourceEntityType: "integration", sourceEntityId: "alterdata",
        evidence: { summary: `Integração Alterdata sem autenticação: ${message}. Fechamentos novos ficam sem total do sistema até corrigir as credenciais.`, message, at },
        dedupeKey: `alterdata:auth:${orgId}`,
      } as any);
    } catch { /* radar indisponível não pode derrubar o sync */ }
  }

  /**
   * Autenticação voltou: limpa o marcador E resolve o sinal aberto no Radar —
   * senão o alerta crítico vermelho ficava preso depois da integração voltar
   * (o banner sumia, mas o Radar continuava acusando). resolveByDedupe só toca
   * o sinal 'open' desta org; se já estava resolvido, é no-op.
   */
  static clearAuthFailure(orgId: string): void {
    try { this.setCursor(orgId, "_meta", "lastAuthError", "", ""); } catch { /* noop */ }
    try { BusinessSignalService.resolveByDedupe(orgId, `alterdata:auth:${orgId}`); } catch { /* radar indisponível não bloqueia a recuperação */ }
  }

  /** Última falha de autenticação registrada (ou null). Leitura barata, sem rede. */
  static getAuthFailure(orgId: string): { message: string; at: string } | null {
    try {
      const raw = this.getCursor(orgId, "_meta", "lastAuthError", "");
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed?.message ? { message: String(parsed.message), at: String(parsed.at || "") } : null;
    } catch { return null; }
  }

  /** Token válido, renovando pelo Guardian se ausente/expirado (uso na Fase 1). */
  static async getOrRefreshToken(orgId: string): Promise<string> {
    const cached = this.getAccessToken(orgId);
    if (cached) return cached;
    const { accessToken } = await this.acquireToken(orgId);
    return accessToken;
  }
}

// Endpoint do Guardian (OpenID Connect token endpoint) e escopo padrão com todos
// os módulos licenciáveis da ModaUp (a TOULON usa um subconjunto; o escopo pode
// ser sobrescrito em auth_config.scope).
export const GUARDIAN_TOKEN_URL = "https://guardian.apimodaup.com.br/connect/token";
export const GUARDIAN_DEFAULT_SCOPE = [
  "APIHumanResourcesModule", "APILogisticModule", "APISalesModule", "APISupplyModule",
  "ReportViewModule", "MaestroServer", "APIPurchaseModule", "APICRMModule",
  "APIPriceModule", "APIeCommerceModule", "APITributaryModule",
].join(" ");

// Cliente HTTP do token — injetável para testes (sem tocar a rede).
export type TokenHttp = (url: string, init: any) => Promise<{ ok: boolean; status: number; json: () => Promise<any>; text: () => Promise<string> }>;
let _tokenHttp: TokenHttp | null = null;
export function __setAlterdataTokenHttpForTests(fn: TokenHttp | null): void { _tokenHttp = fn; }

/**
 * LIMITE DE TEMPO por chamada à ModaUp/Guardian (auditoria da integração,
 * 12/2026). Sem ele, uma chamada sem resposta ficava presa até o limite interno
 * do Node (~5 min) e era repetida 4 vezes — uma rodada do sync passava de 10 min,
 * a fila a dava por morta e disparava cópias que falhavam com "já existe uma
 * sincronização em andamento". O `signal` aborta o fetch real (inclusive a
 * leitura do corpo); o `race` garante o limite mesmo com cliente HTTP que
 * ignore o sinal (os fakes de teste). Padrão 30s; `ALTERDATA_HTTP_TIMEOUT_MS`
 * ajusta (teste usa milissegundos).
 */
export class AlterdataTimeoutError extends Error {
  constructor(what: string, ms: number) {
    super(`${what}: sem resposta em ${ms >= 1000 ? `${Math.round(ms / 1000)}s` : `${ms}ms`}.`);
    this.name = "AlterdataTimeoutError";
  }
}

export function alterdataHttpTimeoutMs(): number {
  const n = Number(process.env.ALTERDATA_HTTP_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 30_000;
}

/** Tempo esgotado (nosso ou o AbortSignal.timeout do fetch real)? */
export function isAlterdataTimeout(e: any): boolean {
  return e instanceof AlterdataTimeoutError || e?.name === "TimeoutError";
}

export async function withAlterdataTimeout<T>(what: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ms = alterdataHttpTimeoutMs();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AlterdataTimeoutError(what, ms)), ms);
  });
  try {
    return await Promise.race([fn(AbortSignal.timeout(ms)), timeout]);
  } catch (e: any) {
    if (e?.name === "TimeoutError" && !(e instanceof AlterdataTimeoutError)) throw new AlterdataTimeoutError(what, ms);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
