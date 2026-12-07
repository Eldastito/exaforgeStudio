// Public labels only. Do not fall back to the raw value of an internal code.
const label = (catalog: Record<string, string>, key: string, fallback: string) =>
  Object.hasOwn(catalog, key) ? catalog[key] : fallback;

export const executiveEvidenceSource = (key: string) => label({
  retailWeekly: "Fechamentos e cotas das lojas", stockEvidence: "Estoque e pedidos dos clientes",
  sellerEvidence: "Identificação de vendedores", customerEvidence: "Acompanhamento de clientes",
  commissionEvidence: "Apuração de comissões",
}, key, "Dados do ZapFlow");

export const executiveEvidenceMetric = (key: string) => label({
  missingOfficial: "Dias sem fechamento oficial", ambiguousDays: "Dias com registros inconclusivos",
  divergenceDays: "Dias com divergência", fallbackDays: "Dias com fonte alternativa",
  observedDays: "Dias com fechamento registrado", pairedAttainmentPercent: "% da cota nos dias com venda e meta",
  pairedDays: "Dias com venda e cota", registeredEvents: "Pedidos de clientes registrados",
  negativeRows: "Registros com saldo negativo", reviewRows: "Registros para revisão",
  pdvRowsWithoutSellerCode: "Vendas no caixa sem código de vendedor", observedCount: "Oportunidades observadas",
  approvedRuns: "Apurações aprovadas",
}, key, "Indicador");

export const executiveFindingLabel = (key: string) => label({
  sales_data_review: "Conferência de fechamentos",
  quota_demand_investigation: "Cota da loja e pedidos não atendidos",
  negative_stock_review: "Conferência de saldo negativo",
  seller_identity_review: "Identificação de vendedores nas vendas",
  stalled_opportunity_review: "Negociações paradas",
  commission_run_review: "Conferência de comissões",
}, key, "Acompanhamento de resultados");

export const executiveRetailSource = (key: string) => label({
  folha: "Folha informada pelo gerente", system: "Vendas registradas no sistema",
}, key, "Não informada");

export const executiveStockStrategy = (key: string) => label({
  collection_sellout: "Venda da coleção até acabar o estoque",
  continuous_replenishment: "Reposição contínua",
}, key, "Não informada");

export const executiveCommissionSource = (key: string) => label({
  race: "Metas e corridas das lojas", rules: "Regras de comissão configuradas",
}, key, "Não informada");

export const executivePolicyStatus = (key: string) => label({
  active: "Regra em vigor", default: "Regra padrão", pending: "Aguardando confirmação",
  draft: "Rascunho", proposed: "Proposta", confirmed: "Confirmada", rejected: "Rejeitada",
}, key, "Não confirmada");
