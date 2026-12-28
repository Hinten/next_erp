/**
 * The price vocabulary: pt-BR for every reason a listing can come back unsent.
 *
 * Moved verbatim out of `precoManual.ts` (which re-exports `mensagemDe`, so no
 * caller changed). The reason for the move is import weight, not tidiness: this
 * table is the repo's registry of the price codes, and the next surface that
 * needs it is an HTTP route. Reaching it through `precoManual.ts` would drag
 * `runPool`, `resolverAnchors` and `fetchPrecoFamiliasByIds` — the whole manual
 * push machinery — into a bundle that only wants a string.
 *
 * ⚠️ The backend owns the WORDING, and that is deliberate. A persisted report
 * row stores the `motivo` code only and the copy is rendered at read time, so
 * fixing a message here applies retroactively to runs already recorded. It is
 * also the convention `envioPrecoListingSchema` already sets in apps/web, where
 * the row carries `mensagem` rather than the reader mapping the code itself.
 */

/**
 * pt-BR for every reason a listing can come back unsent. The manual push is the
 * ONLY surface where these codes reach a human — the bulk job persists them raw
 * in a capped `skips` list — so each one names the cause AND the remedy. A bare
 * `PRECO_NAO_MODIFICAVEL` is not actionable.
 */
export const MENSAGEM_POR_MOTIVO: Record<string, string> = {
  // Plan-time (`buildPrecoDrafts`)
  SEM_LINK: 'Este produto não tem anúncio nesta conta.',
  SEM_ITEM_ID: 'O anúncio ainda não foi publicado no Mercado Livre.',
  AGUARDANDO_MIGRACAO: 'Anúncio em migração para User Products — envio suspenso.',
  ANUNCIO_REMOVIDO:
    'O Mercado Livre removeu este anúncio e ele não pode ser reativado. Abra a aba Mercado ' +
    'Livre do produto para descartá-lo e publicar um novo.',
  ANUNCIO_ENCERRADO:
    'O anúncio está encerrado no Mercado Livre e não recebe mais preço. Um anúncio encerrado ' +
    'não volta a ficar ativo; se ele foi republicado, o anúncio novo tem outro código.',
  PRECO_NAO_ENCONTRADO:
    'O produto não tem preço na tabela normal desta conta. Preencha o preço e tente de novo.',
  FAMILIA_MUITO_GRANDE: 'A família tem variações demais para um único envio.',
  // Send-time (`enviarPrecoDraft`)
  PRECO_ANTIGO_IGUAL: 'O anúncio já está com este preço.',
  PRECO_ANTIGO_MAIOR:
    'Pulado: o preço do ERP é MENOR que o do anúncio (ou de uma das variações dele). Marque ' +
    '"Permitir baixar preços" para reduzir o preço no Mercado Livre.',
  PRECO_NAO_MODIFICAVEL:
    'O vendedor ativou a automação de preços do Mercado Livre para este anúncio, então o ML ' +
    'recusa preços vindos daqui. Desative a automação no anúncio para voltar a enviar.',
  PRECO_NAO_ATUALIZADO:
    'O Mercado Livre aceitou o envio mas não confirmou o preço novo. Confira o anúncio.',
  CLOSED: 'O anúncio está encerrado no Mercado Livre.',
  // ⚠️ Same state as `ANUNCIO_REMOVIDO` above, reached at SEND time instead of
  // plan time (the stored estado had not caught up yet). ML's docs are explicit
  // that `under_review` + `forbidden` is a REMOVAL with no remedy, so the old
  // wording — "está em revisão e foi bloqueado" — read as something to wait out.
  FORBIDDEN:
    'O Mercado Livre removeu este anúncio e ele não pode ser reativado. Abra a aba Mercado ' +
    'Livre do produto para descartá-lo e publicar um novo.',
  STATUS_desconhecido: 'O Mercado Livre não informou o status deste anúncio.',
  // The price valve + guards (`precoValvula.ts`, gates 0 / 3b / 4b of
  // `enviarPrecoDraft`, 2026-12-18).
  PRECO_DESLIGADO:
    'O envio de preços para o Mercado Livre está desligado neste servidor ' +
    '(MERCADO_LIVRE_MODO_PRECO). Nada foi enviado.',
  FORA_DO_CANARIO:
    'Não enviado: o envio de preços está liberado só para os anúncios da lista de teste ' +
    '(MERCADO_LIVRE_CANARIO_PRECO), e este não está nela.',
  SIMULADO:
    'Simulação: este preço SERIA enviado ao Mercado Livre. Nada foi alterado no anúncio ' +
    '(MERCADO_LIVRE_MODO_PRECO=dry-run).',
  VARIACAO_SUSPEITA:
    'Não enviado: o preço novo REDUZ o preço do anúncio (ou de uma das variações dele) mais do ' +
    'que o limite permitido (MERCADO_LIVRE_PRECO_VARIACAO_MAX_PCT). Aumentos não têm limite. ' +
    'Confira o preço na tabela; se estiver certo, envie com o limite aumentado.',
  PRECO_ATUAL_DESCONHECIDO:
    'Não enviado: o Mercado Livre não informou o preço atual do anúncio, então não dá para ' +
    'saber se o preço novo é um aumento ou uma redução. Confira o anúncio no Mercado Livre.',
  EM_PROMOCAO:
    'Não enviado: o anúncio está com uma promoção ativa no Mercado Livre, e mudar o preço ' +
    'tiraria o anúncio da promoção. Encerre a promoção no Mercado Livre ou envie depois que ela ' +
    'terminar.',
  DESCONTO_NO_FRETE:
    'Não enviado: o anúncio tem o desconto de frete do Mercado Livre, que é perdido quando o ' +
    'preço muda. Decida no Mercado Livre se quer abrir mão dele.',
  GET_PRODUTO_ERROR: 'Não foi possível ler o anúncio no Mercado Livre.',
  UPDATE_PRECO_ERROR: 'O Mercado Livre recusou o novo preço.',
  // `precoManual.ts`'s own
  NAO_PUBLICADO: 'O produto está oculto (não publicado) no ERP.',
  PRODUTO_NAO_ENCONTRADO: 'Produto não encontrado.',
  FAMILIA_NAO_ENCONTRADA: 'Produto não encontrado ou não é um produto pai.',
  SEM_TABELA_NORMAL: 'A conta não tem tabela de preços normal configurada.',
  CONTA_PAUSADA: 'Não tentado: o Mercado Livre limitou as requisições desta conta.',
  TEMPO_ESGOTADO: 'Não tentado: o tempo do envio se esgotou. Tente com menos produtos.',
  REAUTH: 'Não tentado: a conta precisa ser reconectada ao Mercado Livre.',
  ERRO_CANAL: 'O Mercado Livre não respondeu. Tente novamente.',
  // The account-wide job's reconciliation phase (#1072). Emitted by the shared
  // link walk, `anuncios/linksNaoEnumerados.ts` (`CODIGO_NAO_ENUMERADO`, #1200),
  // which `precoMotivos.test.ts` scans as a named FILE root — it lives outside
  // `preco/`. The manual push never EMITS them — it reads anchors by key, so it
  // has no unenumerated set — but the table is the repo's registry of the price
  // vocabulary, and a code that is not in it is a code nobody can look up. (The
  // monthly stock audit shares the walk but not this wording: it raises
  // `anuncioForaDaSincronizacao` avisos, whose pt-BR lives with the bell.)
  NAO_ENUMERADO_CONTA_FORA_DO_PRODUTO:
    'O anúncio está ativo, mas o produto não registra esta conta — por isso o envio em massa ' +
    'não o alcançou. Envie o preço por aqui, pela tabela de produtos.',
  NAO_ENUMERADO_LINK_EM_VARIACAO:
    'O anúncio está vinculado a uma variação, não ao produto pai. Nenhuma tela consegue enviar ' +
    'preço para ele — corrija o vínculo do anúncio.',
  NAO_ENUMERADO_PAI_ID_INVALIDO:
    'O produto tem um vínculo de pai inválido (nem vazio, nem um produto real), então o envio ' +
    'em massa não o alcança. Corrija o cadastro do produto.',
  NAO_ENUMERADO_PRODUTO_AUSENTE:
    'O anúncio aponta para um produto que não existe mais. Refaça o vínculo ou remova o anúncio.',
  RECONCILIACAO_INCOMPLETA:
    'A conferência de anúncios não enumerados foi interrompida — o relatório está incompleto.',
  // The account-wide job's terminal stops. ONE synthetic row stands for the
  // whole remainder — the count rides `filaRestante` — so each message has to
  // say that the rest was never attempted, not merely that the job ended.
  //
  // ⚠️ Two codes rather than one wording, because the two stops are not the same
  // news: a failure is something to investigate, a cancel is something the
  // operator did on purpose and does not need explained back to them as a fault.
  JOB_INTERROMPIDO:
    'O envio foi interrompido antes do fim. Os itens que ainda estavam na fila não foram ' +
    'enviados — rode o envio de preços de novo para concluí-los.',
  JOB_CANCELADO:
    'O envio foi cancelado. Os itens que ainda estavam na fila não foram enviados — rode o ' +
    'envio de preços de novo para concluí-los.',
};

/**
 * `podeEnviarPreco` emits `STATUS_<x>` for any status outside its accept set,
 * so the table above cannot enumerate them — the prefix arm names the status
 * back to the operator instead of falling through to a useless generic.
 */
export function mensagemDe(motivo: string): string {
  const exata = MENSAGEM_POR_MOTIVO[motivo];
  if (exata !== undefined) return exata;
  if (motivo.startsWith('STATUS_')) {
    return `O Mercado Livre não aceita envio de preço para um anúncio "${motivo.slice(7)}".`;
  }
  return 'Não enviado.';
}
