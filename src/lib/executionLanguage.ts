const commandTitles: Record<string, string> = {
  sales_recovery_propose_message: "Preparar mensagem para retomar uma venda",
  collection_send_reminder: "Enviar lembrete de pagamento",
  retail_reconcile_day: "Conferir o fechamento da loja",
  retail_closing_dispatch: "Preparar o fechamento da loja",
  retail_post_closing: "Registrar o fechamento da loja",
  whatsapp_send: "Enviar mensagem pelo WhatsApp",
};

export const isInternalStepTitle = (title: string) => /^runtime step\b/i.test(title.trim());

export function executionStepTitle(commandType?: string | null): string {
  return commandType && Object.hasOwn(commandTitles, commandType)
    ? commandTitles[commandType]
    : "Etapa automática do ZapFlow";
}

/** Projects historical titles without rewriting saved tasks or internal identifiers. */
export function executionCardTitle(title: string | null | undefined, commandType?: string | null): string {
  const value = typeof title === "string" ? title.trim() : "";
  return isInternalStepTitle(value) ? executionStepTitle(commandType) : value || "Ação sem título";
}
