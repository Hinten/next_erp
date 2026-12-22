/**
 * Map NF-e HTTP-client outcomes (success + typed errors) to Mantine
 * notification shapes — title, message, color — in PT-BR. The UI
 * layer pipes the result of `notificationForNFeResult` or
 * `notificationForNFeError` straight into `notifications.show(...)`.
 *
 * Kept separate from the React component so the mapping can be unit
 * tested without a DOM.
 *
 * This is also the ONE place a cStat maps to operator guidance: the toast
 * helpers, the NF column's HoverCard and the lote dialog all call
 * `orientacaoRejeicaoNFe` here rather than keeping a second mapper (#852).
 */
import {
  NFeAuthError,
  NFeBadRequestError,
  NFeBlockedError,
  NFeCertificateError,
  NFeNetworkError,
  NFePedidoNotFoundError,
  NFeRejectedError,
  NFeRuntimeNotReadyError,
  NFeSchemaError,
  NFeServerError,
  NFeTimeoutError,
  NFeXsdValidationFailedError,
  type NFeEmitResult,
} from '@delfrance/integrations-nfe/http-provider';
import { resumirCampos } from '@delfrance/core/wire';
import {
  ESTADO_NFE,
  ESTADO_NFE_LABELS,
  IE_SENTINELA,
  TIPO_CLIENTE,
  normalizarIe,
  type TipoCliente,
} from '@delfrance/schemas';
import { z } from 'zod';

import { ID_DEST, IND_IE_DEST, type DestinatarioNFe, type IdDest } from './destinatarioNFe';
import { CODIGO_ENVIO_SEM_RESPOSTA } from './envioSemResposta';
import { isRuntimeNotReadyBeforeSend } from './withNFeRetry';

/** An in-app route the notification offers under its message. */
export interface NotificationLink {
  readonly href: string;
  readonly label: string;
}

export interface NotificationShape {
  readonly title: string;
  readonly message: string;
  readonly color: 'green' | 'teal' | 'blue' | 'yellow' | 'red' | 'gray';
  /**
   * Optional navigation rendered below the message — today only the cliente's
   * cadastro on a cStat 805 rejection (#852). Absent on every other shape.
   */
  readonly link?: NotificationLink | null;
}

/**
 * cStat 805 — "A SEFAZ do destinatário não permite Contribuinte Isento de
 * Inscrição Estadual". Rule E16a-30 (Obrig.; NT 2025.001 v1.03 widened it to
 * idDest 1 OR 2 in 17 UFs, keyed on the destinatário's UF) plus E16a-35
 * (Facult., idDest=1 at the UF's discretion). The one rejection whose guidance
 * needs more than the error itself: WHAT was sent (the signed XML) and WHO the
 * cliente is (the cadastro) — see `.claude/skills/nfe/references/`.
 */
export const CSTAT_DESTINATARIO_ISENTO_RECUSADO = '805';

// The server's classifyCStat (integrations/nfe/src/state) groups these as serviço paralisado.
const CSTAT_SEFAZ_PARALISADA = new Set(['108', '109']);
const CSTAT_SVC_INDISPONIVEL = new Set(['113', '114']);

/**
 * Does this cStat's guidance need the rejected NF-e + cliente context? An
 * EXACT match — `'8050'`, `' 805'` and `'085'` are other codes, not this one.
 * The gate that keeps every other rejection from paying for extra reads.
 */
export function rejeicaoPrecisaContexto(cStat: string | null | undefined): boolean {
  return cStat === CSTAT_DESTINATARIO_ISENTO_RECUSADO;
}

/** What the cliente cadastro says TODAY — each field `null` when unknown or not a string. */
export interface CadastroClienteRejeicao {
  readonly nome: string | null;
  /** The EFFECTIVE kind (`tipoClienteEfetivo`): the stored `tipo`, else deduced from `cpf_cnpj`. */
  readonly tipo: TipoCliente | null;
  readonly ie: string | null;
}

export interface ClienteDaRejeicao {
  /** The `d_cliente` doc id, from the pedido's `clientePedidoOuterRef`. */
  readonly id: string;
  /** `null` = the read failed or the doc is missing — the id-only link survives. */
  readonly cadastro: CadastroClienteRejeicao | null;
}

export interface ContextoRejeicaoNFe {
  /** From the rejected nfev4 doc's signed XML; `null` = unreadable → generic toast. */
  readonly destinatario: DestinatarioNFe | null;
  /** `null` = the pedido has no cliente ref (or it did not resolve) → no link. */
  readonly cliente: ClienteDaRejeicao | null;
}

export interface OrientacaoRejeicao {
  /**
   * `corrigirCadastro` — the cadastro still declares ISENTO (or is unknown): fix it.
   * `reemitir` — the cadastro was already changed: only a new emission is missing.
   */
  readonly situacao: 'corrigirCadastro' | 'reemitir';
  readonly titulo: string;
  readonly texto: string;
  readonly cor: 'red' | 'yellow';
  readonly link: NotificationLink | null;
}

/**
 * Would the cadastro AS IT STANDS still produce `indIEDest='2'`? The web mirror
 * of the generator's ladder — `classifyIe` + `buildDest` in
 * `packages/integrations/nfe/src/generator/parties.ts`: '2' is reachable ONLY
 * for a pessoa jurídica — the EFFECTIVE kind, which `cadastroClienteRejeicao`
 * derives through the same `tipoClienteEfetivo` the generator reads — whose
 * `ie` normalises to `IE_SENTINELA.isento`. A
 * PF/estrangeiro, a `NAO CONTRIBUINTE` or a blank `ie` all yield '9', and
 * anything else yields '1'. (The ladder's first rung — exterior → '9' — is
 * idDest=3, which never gets this far: see `ID_DEST_COM_ORIENTACAO_805`.)
 *
 * Mirrored, not imported: `apps/web` cannot import the generator (only the
 * http-provider subpath is allowed), and moving the predicate into
 * `packages/schemas` would widen this web-only change's CI into the NF-e lanes.
 * ⚠️ If that ladder changes, change this with it — the near-miss tests in
 * `errors.test.ts` pin both sides of the fold. A drift costs a wrong "já
 * alterado" hint, never a wrong fiscal document.
 */
export function cadastroAindaDeclaraIsento(c: CadastroClienteRejeicao): boolean {
  return c.tipo === TIPO_CLIENTE.pessoaJuridica && normalizarIe(c.ie) === IE_SENTINELA.isento;
}

/**
 * Which operations get the 805 guidance — the owner-decision knob (#852):
 * internal AND interstate, following NT 2025.001 v1.03 E16a-30 (idDest 1 ou 2).
 * idDest=3 (exterior) and anything unknown fall back to the generic toast.
 */
const ID_DEST_COM_ORIENTACAO_805: ReadonlySet<IdDest> = new Set<IdDest>([
  ID_DEST.interna,
  ID_DEST.interestadual,
]);

/**
 * Operator guidance for a rejection that needs context — today only cStat 805
 * sent with `indIEDest='2'` on an internal or interstate operation. `null` for
 * everything else, which keeps the caller on its generic text.
 *
 * The copy is PAST tense about what was sent ("A NF-e foi enviada com …") and
 * never states today's cadastro as fact: when the cadastro no longer declares
 * ISENTO it switches to the `reemitir` variant; when it is unknown it falls
 * back to the fix-it text, which is true either way.
 */
export function orientacaoRejeicaoNFe(
  cStat: string | null | undefined,
  contexto: ContextoRejeicaoNFe | null,
): OrientacaoRejeicao | null {
  if (!rejeicaoPrecisaContexto(cStat)) return null;
  const destinatario = contexto?.destinatario ?? null;
  if (destinatario == null) return null;
  if (destinatario.indIEDest !== IND_IE_DEST.isento) return null;
  if (!ID_DEST_COM_ORIENTACAO_805.has(destinatario.idDest)) return null;

  const cliente = contexto?.cliente ?? null;
  const nomeCadastro = cliente?.cadastro?.nome?.trim() ?? '';
  const nome = nomeCadastro === '' ? null : nomeCadastro;
  const uf = destinatario.uf;

  const quem = nome ? `o cliente ${nome}` : 'o cliente deste pedido';
  const sefaz = uf ? `a SEFAZ-${uf}` : 'a SEFAZ do destinatário';
  const onde =
    destinatario.idDest === ID_DEST.interna
      ? ' não aceita em operação interna'
      : uf
        ? ', UF do destinatário, não aceita em operação interestadual'
        : ' não aceita em operação interestadual';
  const fato =
    `A NF-e foi enviada com ${quem} marcado como Isento de inscrição estadual, ` +
    `o que ${sefaz}${onde}.`;

  const link: NotificationLink | null = cliente
    ? {
        href: `/clientes/${cliente.id}`,
        label: nome ? `Abrir cadastro de ${nome}` : 'Abrir cadastro do cliente',
      }
    : null;

  if (cliente?.cadastro != null && !cadastroAindaDeclaraIsento(cliente.cadastro)) {
    return {
      situacao: 'reemitir',
      titulo: 'Cadastro do cliente já alterado',
      texto: `${fato} O cadastro já não está como Isento: emita a NF-e novamente.`,
      cor: 'yellow',
      link,
    };
  }
  return {
    situacao: 'corrigirCadastro',
    titulo: 'Inscrição estadual do cliente recusada pela SEFAZ',
    texto:
      `${fato} Corrija o cadastro: informe a inscrição estadual do cliente (o botão ` +
      '"Buscar dados do CNPJ" do cadastro tenta obtê-la na SEFAZ) ou, se ele não for ' +
      'contribuinte do ICMS, preencha o campo Inscrição estadual com ' +
      `"${IE_SENTINELA.naoContribuinte}" (venda a não contribuinte exige operação de ` +
      'consumidor final). Depois emita a NF-e novamente.',
    cor: 'red',
    link,
  };
}

/**
 * Map a decoded `emitir` result to a notification. HTTP 200 also carries
 * non-authorized estados, including terminal errors. A reused result reports
 * the live doc after either pre-send dedup or a guarded write refused after
 * sending, so its estado is the fact we can show.
 */
export function notificationForNFeResult(result: NFeEmitResult): NotificationShape {
  const detalheSefaz = result.cStat ? `cStat=${result.cStat}: ${result.xMotivo}` : result.xMotivo;
  const sufixoSefaz = detalheSefaz ? ` — ${detalheSefaz}` : '';

  if (result.estado === ESTADO_NFE.enviando || result.estado === ESTADO_NFE.aguardandoResposta) {
    return {
      title: 'NF-e em processamento',
      message: result.reused
        ? `Acompanhe o processamento pela coluna NF do pedido.${sufixoSefaz}`
        : `Lote enviado a SEFAZ; aguardando protocolo (cStat=${result.cStat} ${result.xMotivo}).`,
      color: 'blue',
    };
  }
  if (result.estado === ESTADO_NFE.error) {
    return {
      title: 'NF-e com erro',
      message: `cStat=${result.cStat}: ${result.xMotivo}`,
      color: 'red',
    };
  }
  // Keep a reused EPEC result on the tracking path. The fresh EPEC outcomes
  // below carry their own guidance about when to send the full NF-e.
  if (result.reused && result.estado === ESTADO_NFE.epecAprovado) {
    return {
      title: 'EPEC registrado',
      message:
        'Acompanhe a transmissão da NF-e completa pela coluna NF do pedido. ' +
        `A transmissão pode aguardar a desativação da contingência.${sufixoSefaz}`,
      color: 'teal',
    };
  }
  if (result.reused) {
    if (result.estado === ESTADO_NFE.aprovada) {
      return {
        title: 'NF-e já autorizada',
        message: detalheSefaz || 'A NF-e vinculada ao pedido está autorizada.',
        color: 'yellow',
      };
    }
    // The slot still holds a closed note, so this pedido cannot get a new one
    // until "Desvincular NF-e" moves it onto a copy pedido.
    if (
      result.estado === ESTADO_NFE.cancelada ||
      result.estado === ESTADO_NFE.numeracaoInutilizada
    ) {
      return {
        title: `NF-e ${ESTADO_NFE_LABELS[result.estado].toLowerCase()}`,
        message:
          `A NF-e deste pedido está ${ESTADO_NFE_LABELS[result.estado].toLowerCase()}. ` +
          'Para emitir outra, use "Desvincular NF-e" na lista de pedidos: a nota antiga ' +
          `passa para um pedido cópia e este pedido fica livre para uma nova NF-e.${sufixoSefaz}`,
        color: 'yellow',
      };
    }
    return {
      title: 'Situação da NF-e',
      message: `Estado registrado no pedido — ${ESTADO_NFE_LABELS[result.estado]}${sufixoSefaz}`,
      color: 'yellow',
    };
  }
  if (result.estado === ESTADO_NFE.aprovada) {
    const protocol = result.nRec ?? result.chave.slice(-15);
    return {
      title: 'NF-e autorizada',
      message: `Protocolo ${protocol} — cStat=${result.cStat} ${result.xMotivo}`,
      color: 'green',
    };
  }
  if (result.estado === ESTADO_NFE.rejeitada) {
    return {
      title: 'NF-e rejeitada',
      message: `cStat=${result.cStat}: ${result.xMotivo}`,
      color: 'red',
    };
  }
  if (result.estado === ESTADO_NFE.epecAprovado) {
    // 485/573 on a resend of the same bytes (#1675): the EPEC was registered by
    // an earlier send whose reply was lost — no protocol to print a DANFE from.
    if (result.cStat === '485' || result.cStat === '573') {
      return {
        title: 'EPEC já registrado — protocolo não recuperado',
        message:
          `cStat=${result.cStat}: ${result.xMotivo} — a DANFE só sai após a transmissão da ` +
          'NF-e completa, quando a SEFAZ normalizar.',
        color: 'yellow',
      };
    }
    // 468 — the pós-EPEC transmission ran but the home SEFAZ hasn't pulled
    // the EPEC from the Ambiente Nacional yet. The doc stays 'p'; the
    // operator just waits a few minutes and emits again.
    if (result.cStat === '468') {
      return {
        title: 'EPEC ainda não sincronizado na SEFAZ',
        message:
          `cStat=468: ${result.xMotivo} — a SEFAZ autorizadora ainda não recebeu o EPEC ` +
          'do Ambiente Nacional. Aguarde alguns minutos e emita novamente para transmitir ' +
          'a NF-e completa.',
        color: 'yellow',
      };
    }
    // 135/136 — the EPEC summary was registered at the Ambiente Nacional.
    return {
      title: 'EPEC registrado',
      message:
        `cStat=${result.cStat}: ${result.xMotivo} — NF-e em contingência EPEC. A DANFE já ` +
        'pode ser impressa; com o modo EPEC ainda ativo, emita novamente quando a SEFAZ ' +
        'normalizar para transmitir a NF-e completa (mesma chave).',
      color: 'teal',
    };
  }
  return {
    title: 'NF-e enviada',
    message: `Estado: ${result.estado} (cStat=${result.cStat} ${result.xMotivo}).`,
    color: 'gray',
  };
}

export function tituloErroEmissao(code: unknown): string | null {
  return code === 'OPERACAO_FISCAL_AUSENTE' ? 'Operação fiscal não informada' : null;
}

/**
 * Map a thrown NF-e client error to a notification.
 * Narrows via `instanceof` on the typed error classes exported from
 * `@delfrance/integrations-nfe`. Returns a generic fallback for
 * anything that doesn't match.
 *
 * `contexto` only matters for an `NFeRejectedError` whose cStat has
 * contextual guidance (`orientacaoRejeicaoNFe`). Outages and rejections
 * both keep the verbatim `cStat=…: <xMotivo>` prefix for copying.
 */
export function notificationForNFeError(
  err: unknown,
  contexto: ContextoRejeicaoNFe | null = null,
): NotificationShape {
  if (err instanceof NFeRejectedError) {
    const detalheSefaz = `cStat=${err.cStat}: ${err.xMotivo}`;
    if (CSTAT_SEFAZ_PARALISADA.has(err.cStat)) {
      return {
        title: 'SEFAZ indisponível',
        message:
          `${detalheSefaz} — Aguarde a normalização da SEFAZ antes de emitir novamente. ` +
          'Se mantiver o mesmo modo de emissão, o mesmo número será reutilizado. ' +
          'Se a indisponibilidade persistir, confira a contingência da filial.',
        color: 'yellow',
      };
    }
    if (CSTAT_SVC_INDISPONIVEL.has(err.cStat)) {
      return {
        title: 'Contingência SVC indisponível',
        message:
          `${detalheSefaz} — Confira o modo de contingência da filial em Configurações → Filiais ` +
          'antes de emitir novamente.',
        color: 'yellow',
      };
    }
    const orientacao = orientacaoRejeicaoNFe(err.cStat, contexto);
    if (orientacao != null) {
      return {
        title: orientacao.titulo,
        message: `${detalheSefaz} — ${orientacao.texto}`,
        color: 'red',
        link: orientacao.link,
      };
    }
    return {
      title: 'SEFAZ rejeitou a NF-e',
      message: detalheSefaz,
      color: 'red',
    };
  }
  if (err instanceof NFeCertificateError) {
    // A per-filial cert pre-flight failure — resolved BEFORE any SEFAZ contact
    // (no stored cert / wrong key / expired). The message is the route's pt-BR
    // text; never frame it as a SEFAZ rejection.
    return {
      title: 'Certificado digital da filial',
      message: err.message,
      color: 'red',
    };
  }
  if (err instanceof NFeBlockedError) {
    return {
      title: 'Pedido bloqueado',
      message: 'A emissão de NF-e está bloqueada para este pedido (campo bloquearEmissaoNFe).',
      color: 'yellow',
    };
  }
  if (err instanceof NFePedidoNotFoundError) {
    return {
      title: 'Pedido não encontrado',
      message: `O pedido ${err.pedidoId} não foi encontrado pelo servidor de NF-e.`,
      color: 'red',
    };
  }
  if (err instanceof NFeAuthError) {
    if (err.status === 403) {
      return {
        title: 'Sem permissão',
        message: err.message || 'Você não tem permissão para emitir NF-e (fiscal.write).',
        color: 'red',
      };
    }
    return {
      title: 'Sessão inválida',
      message: err.message || 'Faça login novamente para emitir NF-e.',
      color: 'red',
    };
  }
  if (err instanceof NFeRuntimeNotReadyError) {
    // `apps/nfe`'s 503 response puts the underlying error message in
    // `body.code` (route `apps/nfe/app/api/nfe/emitir/route.ts:62-66`).
    // Surface it so cert / chain / env issues are diagnosable from the
    // toast alone.
    const detail =
      err.body !== null && typeof err.body === 'object' && 'code' in err.body
        ? String((err.body as { code: unknown }).code)
        : null;
    return {
      title: 'Servidor NF-e indisponível',
      message:
        detail ||
        'O serviço de emissão não está pronto (certificado, chain TLS ou runtime). ' +
          'Tente novamente em alguns instantes.',
      color: 'red',
    };
  }
  if (err instanceof NFeBadRequestError) {
    const code =
      err.body && typeof err.body === 'object' && 'code' in err.body ? err.body.code : null;
    return {
      title: tituloErroEmissao(code) ?? 'Requisição inválida',
      message: err.message,
      color: 'red',
    };
  }
  // ⚠️ BEFORE the NFeNetworkError arm — it is a subclass (#1094). "Não foi
  // possível alcançar o servidor" would be false here: the request may have
  // reached `apps/nfe` and still be running, so the error's own message says
  // what to check before repeating. Yellow, not red: the outcome is unknown,
  // not a failure, and a red toast is what invites the re-click.
  if (err instanceof NFeTimeoutError) {
    return { title: 'Tempo esgotado', message: err.message, color: 'yellow' };
  }
  if (err instanceof NFeNetworkError) {
    return {
      title: 'Erro de rede',
      message:
        'Não foi possível alcançar o servidor de NF-e. Verifique a conexão e tente novamente.',
      color: 'red',
    };
  }
  if (err instanceof NFeXsdValidationFailedError) {
    // Deterministic: the XML (ours, or SEFAZ's reply) failed the SEFAZ schema on
    // the server. Repeating the action replays it; the message names the element.
    return {
      title: 'XML fora do schema da SEFAZ',
      message: err.message,
      color: 'red',
    };
  }
  // SEFAZ never answered the send (apps/nfe's `NFeEnvioSemRespostaError`): the
  // NF-e is saved and nothing retries it, so the server's own pt-BR text says
  // what to do. Yellow, like every unknown outcome — never the red that invites
  // a re-click while SEFAZ is still down.
  if (envioSemRespostaDoServidor(err)) {
    return { title: 'Sem resposta da SEFAZ', message: err.message, color: 'yellow' };
  }
  if (err instanceof NFeServerError) {
    return {
      title: 'Erro no servidor de NF-e',
      message: err.message,
      color: 'red',
    };
  }
  return {
    title: 'Erro inesperado',
    message: err instanceof Error ? err.message : 'Falha desconhecida ao emitir NF-e.',
    color: 'red',
  };
}

/**
 * Loads the context `orientacaoRejeicaoNFe` needs for one rejected emission.
 * Injected so this module stays pure; the Firestore-backed implementation is
 * `carregadorContextoRejeicao` (`./contextoRejeicao`).
 */
export type CarregarContextoRejeicao = (alvo: {
  readonly pedidoId: string;
  readonly nfeId: string;
}) => Promise<ContextoRejeicaoNFe>;

/**
 * The two ids the 422 emit body carries (the route returns the full
 * `EmitResult`). Validated locally: `nfeEmitResultSchema` is not re-exported
 * from the http-provider subpath, and exporting it would touch an nfe-live path.
 */
const alvoRejeicaoSchema = z.object({
  pedidoId: z.string().min(1),
  nfeId: z.string().min(1),
});

/**
 * True for apps/nfe's answer to a send SEFAZ never answered: a 5xx whose body
 * carries `code: 'NFeEnvioSemRespostaError'`. The NF-e is saved in flight with
 * its signed XML and an `error` mark; the operator re-sends it later.
 */
function envioSemRespostaDoServidor(err: unknown): err is NFeServerError {
  return (
    err instanceof NFeServerError &&
    err.body !== null &&
    typeof err.body === 'object' &&
    'code' in err.body &&
    (err.body as { code: unknown }).code === CODIGO_ENVIO_SEM_RESPOSTA
  );
}

function notificationForUnknownEmitOutcome(diagnostic: string): NotificationShape {
  return {
    title: 'Resultado da emissão desconhecido',
    message:
      'A NF-e pode ter sido enviada à SEFAZ. Confira a coluna NF do pedido antes de emitir novamente. ' +
      diagnostic,
    color: 'yellow',
  };
}

/**
 * Single-emission errors need check-first guidance when the server may have
 * sent the NF-e. Other errors use the shared mapping. The context loader runs
 * only for a rejection that needs context and names the pedido and nfev4 doc.
 * A loader rejection propagates: the Firestore-backed one already degrades a
 * `FirebaseError` to a partial context, so what reaches here is a bug.
 */
export async function notificationForNFeErrorComContexto(
  err: unknown,
  carregar: CarregarContextoRejeicao,
): Promise<NotificationShape> {
  if (err instanceof NFeTimeoutError) return notificationForNFeError(err);
  // Not an unknown outcome to the server: it KNOWS SEFAZ did not answer and
  // already recorded it — its message says what to do.
  if (envioSemRespostaDoServidor(err)) return notificationForNFeError(err);
  if (err instanceof NFeNetworkError) {
    return notificationForUnknownEmitOutcome('Falha de comunicação com a integração fiscal.');
  }
  if (err instanceof NFeSchemaError) {
    const campos = err.campos.length ? ` Campos inválidos: ${resumirCampos(err.campos)}.` : '';
    return notificationForUnknownEmitOutcome(
      `HTTP ${String(err.status)} — resposta de emissão inválida.${campos}`,
    );
  }
  if (
    err instanceof NFeServerError ||
    (err instanceof NFeRuntimeNotReadyError && !isRuntimeNotReadyBeforeSend(err))
  ) {
    return notificationForUnknownEmitOutcome(`HTTP ${String(err.status)}.`);
  }
  if (!(err instanceof NFeRejectedError) || !rejeicaoPrecisaContexto(err.cStat)) {
    return notificationForNFeError(err);
  }
  const alvo = alvoRejeicaoSchema.safeParse(err.body);
  if (!alvo.success) return notificationForNFeError(err);
  const contexto = await carregar({ pedidoId: alvo.data.pedidoId, nfeId: alvo.data.nfeId });
  return notificationForNFeError(err, contexto);
}
