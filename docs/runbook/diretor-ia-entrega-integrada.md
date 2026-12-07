# Diretor IA: homologação da entrega integrada

## Ambiente
- Use uma cópia de homologação com banco descartável e dados fictícios. Não habilite avisos de WhatsApp e não use credenciais ou vendas reais da TOULON.
- Crie duas organizações com usuários distintos. Na primeira, um proprietário e um responsável elegível. Na segunda, apenas dados sintéticos independentes.
- O código separa a situação operacional do estado cadastrado da missão. Um resultado avaliado não significa que o resultado foi favorável.

## Fluxo no navegador
1. Na Central de Inteligência Executiva, selecione um achado, gere rascunho, aprove e atribua a intervenção. Confira a situação Delegada.
2. Entre como responsável, abra Minhas Intervenções, confirme a versão da atribuição e declare o início. Registre um impedimento e confira o bloqueio de entrega. Resolva o impedimento e apresente a entrega.
3. Como proprietário, confira o aviso de validação, solicite uma correção, peça nova entrega e valide a nova sequência. O prazo de execução não deve permanecer vencido após a apresentação da entrega.
4. Registre avaliação de resultado. A comparação manual é opcional, retrospectiva e declarada pelo proprietário. Para loja com sete dias pareados, informe uma meta na aprovação para congelar a linha de base da cota. Na avaliação selecione a segunda-feira de uma semana encerrada e posterior ao início para ler a mesma fonte oficialmente configurada. Mudança de fonte, fallback, duplicidade ou cobertura parcial deixa a medição inconclusiva. Confira indicador, datas encerradas, dias cobertos, fonte e variação, inclusive um resultado pior e um caso incomparável. Não use o histórico para afirmar causalidade.
5. Revalide UI, PDF, conversa privada e memória nova/antiga. Diferencie fotografia recente de eventos registrados na semana civil. Ausência de medição não equivale a zero.
6. Revogue a atribuição ou o acesso e confira que a consulta e os anexos ficam indisponíveis para o responsável. Faça a conferência também em outra organização. Use perfis separados, desktop e celular.

## Anexos
A inclusão é desativada por padrão. Em homologação, instale ClamAV com base atualizada no mesmo ambiente do servidor e somente então configure `EXECUTIVE_EVIDENCE_UPLOAD_ENABLED=true`. Sem scanner operacional, o upload é rejeitado e a entrega textual continua disponível. Teste PDF/JPEG/PNG sintéticos (2 por entrega, 1 MiB por arquivo); o limite inicial por organização é 64 MiB. Remover a seleção antes do envio não grava arquivos. Depois de enviado, o anexo fica vinculado à versão e só pode ser baixado após autorização atual, com verificação de integridade. Não há URL pública.
As evidências ficam no banco privado junto à versão da entrega. Antes de piloto real, valide tamanho dos backups, retenção e exclusão com a política do cliente. Não habilite o recurso em produção sem essa aprovação. Não inclua dados pessoais nos arquivos de homologação.

## Limites e reversão
- A avaliação manual não é verificação automática de uma fonte nem uma meta congelada previamente. O histórico por tipo de achado e escopo é descritivo e não muda recomendações ou prioridades automaticamente.
- A retenção/exclusão de binários precisam de política operacional antes de uso amplo. Na Central, em Autorizações da rede, o proprietário concede ou revoga a permissão para cada administrador central sem lotação. O padrão para a rede é proprietário somente; atribuições antigas de rede feitas a administradores sem permissão explícita ficam em revisão, sem perder registros. Confira-as antes de publicar.
- Se necessário, desligue a inclusão de anexos e revogue acessos no procedimento de homologação. Para reverter o código aplique um commit de reversão, não reescreva histórico nem remova as novas tabelas. Preserve os registros e examine os acessos autorizados antes de nova publicação.
