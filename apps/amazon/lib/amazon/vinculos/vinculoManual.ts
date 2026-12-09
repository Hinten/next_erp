/**
 * The body of the two Amazon listing LINK routes (master plan step 9): `POST
 * /api/marketplace/amazon/vincular` (the conta screen: a SKU of the conta and the produto the
 * operator picked) and `POST /api/marketplace/amazon/vincular-pedido` (an order line with no
 * produto: the line's STORED SKU and the picked produto). One ladder serves both; the route
 * files only verify the caller (both bits of their mask), bind the deps and answer what this
 * module returns. It CREATES one link doc, `produtos/<holder>/prodAmazon/<id>`, the first App
 * Hosting writer of that subcollection, and nothing else in Firestore (a failed re-import
 * enqueue persists its failure document, the receiver's tier-0 write).
 *
 * The decisions are the pure module's (`decisaoVinculoAmazon.ts`); the reads are the shared
 * readers (the order import's link lookup and dono read, the children seek of the listings
 * flows, the ONE listings caller's two reads); the id is `idVinculoAmazon.ts`'s. This module
 * reads, asks, and writes in the ladder's order.
 *
 * ## The ladder, in order
 *
 * 1. the body, STRICTLY: `{ integracaoId, sku, produtoId, confirmarPacote? }` on the conta
 *    screen (the SKU 1–80 UTF-16 units, its exact bytes, no edge whitespace), `{ pedidoId,
 *    orderItemId, produtoId, confirmarPacote? }` on the pedido route (no `sku` key: the stored
 *    line's bytes are used) ⇒ 400 `AMAZON_VINCULO_CORPO_INVALIDO` with the field PATHS;
 * 2. the read switch not exactly `on` ⇒ 503 `AMAZON_CHAMADAS_DESLIGADAS` (one blocked-call
 *    line), NOTHING read;
 * 3. with a queue valve open, the queues' region, resolved and validated as the producers will
 *    (the stock queue; on the pedido route the reads queue too) ⇒ missing or malformed: ONE
 *    ERROR line naming `AMAZON_TASKS_REGION`, then the error PROPAGATES (500), NOTHING read;
 * 4. (pedido route) the pedido, ONE masked read: absent ⇒ 404 `pedido`; its id not proved by
 *    its conta ref and number ⇒ 409 `pedido-nao-amazon`; the stored line whose `mktplaceId` is
 *    the `orderItemId`: absent ⇒ 404 `item`; its resolved `produtoUid` set ⇒ 409
 *    `item-ja-vinculado` (UNBOUND means that resolved value is null — never "sits under
 *    `'NONE'`": a `'NONE'` line with its own `produtoUid` is bound); no SKU ⇒ 409
 *    `item-sem-sku`. A frozen pedido (`hasUserInteraction === true`) is noted for rung 14;
 * 5. the SKU readable by the listings API (searchable, or with a path) ⇒ else 409
 *    `sku-ilegivel`, pure;
 * 6. the conta, RAW and UNCACHED (one masked read — never the context's cached conta reader):
 *    absent, not Amazon or inactive ⇒ 404 `conta`; no valid `selling_partner_id` ⇒ 503
 *    `AMAZON_VINCULO_CONTA_INDISPONIVEL`. The seller id of the reads and the re-import is this
 *    read's. Run on EVERY path, the `existente` one included;
 * 7. the SKU's link docs of the conta: the order import's lookup (both conta-ref forms, the
 *    exact SKU, its limit as the ambiguity detector), projected to `asin`;
 * 8. the donos and the picked produto, ONE masked `getAll`: the picked one absent ⇒ 404
 *    `produto`; the HOLDER (the picked produto's sellable unit, plus the kit-member hop's one
 *    masked parent read, unless that parent is a dono already read), a 404 `produto` too when
 *    it is no document id (a root's malformed `filhoUnicoId`); then the donos decide: none ⇒
 *    create; one on the holder, or on the picked produto's plain unit ⇒ `existente`, straight
 *    to rung 14; one on another unit ⇒ 409 `ja-vinculado` with that unit's `produtoId`
 *    (posting again with it answers `existente`, or 404 `produto` when that unit's own document
 *    is gone); two, or the limit reached ⇒ 409 `vinculo-ambiguo`;
 * 9. the holder's own doc: in hand when it is the picked produto or the kit parent, else (a
 *    family-of-one root picked: its member holds the link) ONE masked read ⇒ absent, 404
 *    `produto`: nothing is ever linked under a produto that does not exist. Then refusal 4: the
 *    holder's children (the keys-only seek, limit 2) ⇒ 409 `unidade-com-variacoes`.
 *    ⚠️ Rungs 1–9 load NO context and call Amazon NEVER;
 * 10. the context (its own cached conta and the credential): a conta or a credential that
 *    cannot be used ⇒ 503 `AMAZON_VINCULO_CONTA_INDISPONIVEL`; what the shared class ladder
 *    does not name (the LWA pair missing from the deploy, a Firestore failure, a bug)
 *    PROPAGATES, sanitized (500), after ONE ERROR line when its class is one this route names;
 * 11. the live listing: a searchable SKU ⇒ ONE search, the hit the item whose `sku` is EXACTLY
 *    the SKU; a miss (whole page or truncated) ⇒ ONE listing read when the SKU has a path (its
 *    404 is "not listed"), else not listed; an unsearchable SKU with a path ⇒ the listing read
 *    alone. A throttle, a refusal, a 5xx, a timeout or an unreadable answer ⇒ 503
 *    `AMAZON_VINCULO_AMAZON_INDISPONIVEL`; a credential refused ⇒ 503
 *    `AMAZON_VINCULO_CONTA_INDISPONIVEL`; what the ladder does not name propagates, as in 10;
 * 12. the stock flow's gate with no stored ASIN ⇒ 409 `nao-listado`, `pai`, `afn`; a
 *    `PACKAGE_HIERARCHY` container on a non-kit holder, unconfirmed ⇒ 409
 *    `AMAZON_VINCULO_CONFIRMAR_PACOTE`;
 * 13. the CREATE at the deterministic id (`idVinculoAmazon`): ALREADY_EXISTS (and only that) ⇒
 *    `existente`;
 * 14. the stock task, then (pedido route) the order's re-import;
 * 15. 200 `respostaVinculoAmazonSchema`, built by name: `produtoId` is the HOLDER (on an
 *    `existente` of rung 8, the unit of the produto the link sits under).
 *
 * Every coded answer means NOTHING was linked. What propagates after the create (a Firestore
 * failure, a bug) is the platform's 500: uncertain, and a repeat answers `existente`.
 *
 * ## The stock task (rung 14)
 *
 * On `criado`, and on `existente` ONLY when the found link's id is this route's own
 * (`idVinculoAmazon(conta, sku)`: a retry after a crash between the create and the enqueue, or
 * a double click) — a link this route did not create already has the tick and the daily
 * reconcile, so it answers `ja-coberto` with no enqueue. ONE named patch task, `origem:
 * 'manual'`, a FRESH reference (never the link id: a relink inside the name tombstone window
 * would be dropped), through the stock producer. A pathless SKU, or one no payload can carry ⇒
 * `pulado`; the valve ⇒ `nao-tentado`. Unlike the manual push, a Cloud Tasks transient and a
 * RAW SDK failure are CONTAINED ⇒ `nao-enfileirado` (the line at WARNING, ERROR for the raw
 * class) and the answer stays 200: the link exists, and a 500 would say it does not. Anything
 * else propagates.
 *
 * ## The re-import (rung 14, pedido route)
 *
 * The poll's own payload (`notificacaoDoPoll`), `lastUpdatedUs` the stored read floor
 * (`pisoDoPedidoAmazon`, `0` on a pedido this importer never wrote), UNNAMED, onto the reads
 * queue: the importer binds the line on its next pass. A frozen pedido is never re-imported
 * (`congelado`: the importer keeps every stored line of it). The receiver's containment: the
 * valve, a transient or a raw SDK failure ⇒ the failure document (tier 0; ALREADY_EXISTS is
 * already durable) ⇒ `adiada`. Anything else propagates.
 *
 * ## Rule 7
 *
 * Tier 0: the deterministic id and `create` (two clicks, two tabs, a retry ⇒ one link,
 * `existente`). Two produtos linked to one SKU at once: both creates land, and the shared
 * lookup reads two donos ⇒ ambiguous everywhere (tier 3: the stock and price flows refuse, the
 * aviso is raised, the next click answers 409). No read-then-write is guarded by anything but
 * the create itself: a holder deleted after rung 9 leaves a link under a gone produto, which
 * every lookup ignores.
 *
 * ## Logs
 *
 * ONE line per answer, through the app's one logger: the switch refusal is the shared
 * `chamada-bloqueada` line; every other answer is ONE `evento: 'vinculo'` line (`fluxo` the
 * route), with `rota`, `resultado` (a code, `criado`, `existente` or `falhou`), `motivo`,
 * `estoque`, `reimportacao`, the two enqueue failures and the stock task's reference — INFO,
 * WARNING for a 503 or an enqueue not made, ERROR for a raw SDK failure or a propagated
 * failure the route names. Never a SKU, an ASIN, a name or a produto id.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { MissingRegionError } from '@delfrance/core/region';
import {
  integracaoCollection,
  pedidoCollection,
  produtoAmazonLinkCollection,
} from '@delfrance/data/admin/collections';
import { isAlreadyExists, isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import {
  AmazonError,
  type ListingAmazon,
  skuBuscavelAmazon,
  skuTemCaminhoAmazon,
} from '@delfrance/integrations-amazon-sp-api';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_VINCULO_AMAZON,
  type CodigoErroVinculoAmazon,
  ESTOQUE_VINCULO_AMAZON,
  type ErroVinculoAmazon,
  type EstoqueVinculoAmazon,
  ID_LOTE_FEED_AMAZON_REGEX,
  INTEGRACAO_TIPO,
  MOTIVO_NAO_ENCONTRADO_VINCULO_AMAZON,
  MOTIVO_RECUSA_VINCULO_AMAZON,
  type MotivoNaoEncontradoVinculoAmazon,
  type MotivoRecusaVinculoAmazon,
  REIMPORTACAO_VINCULO_AMAZON,
  RESULTADO_VINCULO_AMAZON,
  type ReimportacaoVinculoAmazon,
  type RespostaVinculoAmazon,
  type ResultadoVinculoAmazon,
  corpoVinculoItemPedidoAmazonSchema,
  corpoVinculoSkuAmazonSchema,
  type integracaoSchema,
  naoDocId,
  type pedidoSchema,
  sellingPartnerIdValido,
} from '@delfrance/schemas';
import type { ZodError, z } from 'zod';

import { type ContextoAmazon, type ContextoAmazonDeps, loadAmazonContext } from '../core/contexto';
import { ConfigAmazonAusenteError } from '../core/erros';
import {
  AmazonTarefasTransitoriasError,
  descreverFalhaDoSdkDeTarefasAmazon,
  ehFalhaDoSdkDeTarefasAmazon,
} from '../core/filaTarefas';
import { type LoggerAmazon, type SeveridadeAmazon, registrarEventoAmazon } from '../core/log';
import {
  CHAMADAS_ENV_AMAZON,
  lerChaveDeChamadasAmazon,
  registrarChamadaBloqueadaAmazon,
} from '../core/valvulas';
import { type AmbienteAmazon, TASKS_REGION_ENV } from '../env';
import { DADOS_LEITURA_ESTOQUE_AMAZON } from '../estoque/gateListing';
import {
  AmazonEstoqueTarefasDesligadasError,
  type ProdutorEstoqueAmazon,
  caminhoDaFilaEstoqueAmazon,
} from '../estoque/produtorEstoque';
import {
  ORIGEM_TAREFA_ESTOQUE_AMAZON,
  VERSAO_TAREFA_ESTOQUE_AMAZON,
  tarefaEstoqueAmazonSchema,
} from '../estoque/tarefaEstoque';
import {
  NAO_LISTADO_AMAZON,
  buscarListingsNaAmazon,
  lerListingNaAmazon,
} from '../listings/listingsAmazon';
import { lerFilhosDaUnidadeListingAmazon } from '../listings/selecaoManual';
import { pisoDoPedidoAmazon, provaDeIdentidadeAmazon } from '../nfe/pedidoNfe';
import {
  type AgendadorAmazon,
  AmazonTarefasDesligadasError,
  caminhoDaFilaAmazon,
  descreverFalhaDeEnfileiramentoAmazon,
} from '../notificacoes/agendador';
import { lerCorpoLimitado } from '../notificacoes/corpo';
import {
  persistirFalhaNotificacaoAmazon,
  sanitizarFalhaDaTarefaAmazon,
} from '../notificacoes/notificacao';
import { lerResumoArmazenadoAmazon } from '../pedidos/estadoPedidoAmazon';
import {
  FALHA_LEITURA_AMAZON,
  classificarFalhaDeLeituraAmazon,
} from '../pedidos/falhaLeituraAmazon';
import { linhasArmazenadasAmazon } from '../pedidos/itensAmazon';
import { notificacaoDoPoll } from '../pedidos/notificacaoSintetica';
import {
  type DonoLidoAmazon,
  donosDosVinculosAmazon,
  lerDonosAmazon,
  lerVinculosDoSkuAmazon,
} from '../pedidos/vinculoProdutoAmazon';
import {
  decisaoDoListingVinculoAmazon,
  decisaoDoPacoteVinculoAmazon,
  desfechoDosDonosVinculoAmazon,
  detentorDoMembroDeKitVinculoAmazon,
  docVinculoAmazon,
  itemDaBuscaVinculoAmazon,
  passoDoDetentorVinculoAmazon,
  recusaDeVariacoesVinculoAmazon,
} from './decisaoVinculoAmazon';
import { idVinculoAmazon } from './idVinculoAmazon';

/** The conta screen's route: the `rota` of its lines, and its call lines' `fluxo`. */
export const ROTA_VINCULO_SKU_AMAZON = 'vincular';

/** The pedido line's route: the `rota` of its lines, and its call lines' `fluxo`. */
export const ROTA_VINCULO_PEDIDO_AMAZON = 'vincular-pedido';

export type RotaVinculoAmazon = typeof ROTA_VINCULO_SKU_AMAZON | typeof ROTA_VINCULO_PEDIDO_AMAZON;

/**
 * The largest body read: 16 KiB. A bound on the READ, far above an 80-unit SKU and three
 * document ids.
 */
export const MAX_CORPO_VINCULO_AMAZON_BYTES = 16 * 1024;

/** The conta fields rung 6 reads (its by-id read is masked to them). */
export const CAMPOS_CONTA_VINCULO_AMAZON = [
  'tipo',
  'ativo',
  'selling_partner_id',
] as const satisfies ReadonlyArray<keyof typeof integracaoSchema.shape>;

/** The pedido fields rung 4 reads: the identity proof, the frozen flag, the floor, the lines. */
export const CAMPOS_PEDIDO_VINCULO_AMAZON = [
  'integracaoPedidoOuterRef',
  'numero',
  'marketplace',
  'hasUserInteraction',
  'lastMarketplaceUpdate',
  'itens',
] as const satisfies ReadonlyArray<keyof typeof pedidoSchema.shape>;

/** The ONE link field the lookup projects to (rung 7): the answer's `asin` on `existente`. */
export const CAMPOS_VINCULO_LIDOS_AMAZON = ['asin'] as const;

/** Everything one link needs — injected, so a test drives the ladder with doubles. */
export interface DepsVinculoSkuAmazon {
  /** The process environment: the read switch, and the context's LWA pair. */
  readonly ambiente: AmbienteAmazon;
  /** Resolved LAZILY: a refusal before the first read never builds the handle. */
  readonly db: () => Firestore;
  /** The stock queue's valve, as the App Hosting root read it (exactly `'1'` closes it). */
  readonly filaEstoqueDesligada: boolean;
  /** The queues' region, as the App Hosting root resolves it (`MissingRegionError` when unset). */
  readonly regiao: () => string;
  /** The stock producer, built only at the enqueue, and never with the valve closed. */
  readonly produtor: () => ProdutorEstoqueAmazon;
  /** Now, in milliseconds: the context's clock. */
  readonly agora: () => number;
  /** A fresh id per call: the stock task's `referencia` (the feed core's id grammar). */
  readonly gerarReferencia: () => string;
  readonly logger: LoggerAmazon;
  /** Test seams, forwarded to the context as-is. */
  readonly fetch?: typeof globalThis.fetch;
  readonly gerarCorrelationId?: () => string;
}

/** The pedido route's deps: the conta screen's, plus the reads queue for the re-import. */
export interface DepsVinculoPedidoAmazon extends DepsVinculoSkuAmazon {
  /** The reads queue's valve, as the App Hosting root read it. */
  readonly filaLeituraDesligada: boolean;
  /** The reads queue's producer; with the valve closed it rejects every enqueue. */
  readonly agendador: () => AgendadorAmazon;
}

/** What the route answers: a status and the JSON body, both built here. */
export type ResultadoVinculoManualAmazon =
  | { readonly status: 200; readonly corpo: RespostaVinculoAmazon }
  | { readonly status: 400 | 404 | 409 | 503; readonly corpo: ErroVinculoAmazon };

/** The `resultado` of the ERROR line a propagated failure writes. */
const FALHOU = 'falhou';

/** The issue path of a refusal with no field of its own (no JSON, not an object, too big). */
const CORPO = '(corpo)';

/** A produto or conta document as read (masked). */
type Raw = Readonly<Record<string, unknown>>;

/* -------------------------------------------------------------------------- */
/*                                  the lines                                 */
/* -------------------------------------------------------------------------- */

/** What every line of one answer carries, as the ladder learns it. */
interface Linha {
  readonly rota: RotaVinculoAmazon;
  contaId: string | null;
  /** The Amazon order id (pedido route, once proved). */
  pedido: string | null;
}

/** What an answer's line adds. */
interface CamposDaLinha {
  readonly motivo?: string | null;
  readonly estoque?: EstoqueVinculoAmazon | null;
  readonly reimportacao?: ReimportacaoVinculoAmazon | null;
  readonly falhaEstoque?: string | null;
  readonly falhaReimportacao?: string | null;
  readonly referencia?: string | null;
}

/** The ONE `evento: 'vinculo'` line of an answer (module header, "Logs"). */
function registrar(
  deps: DepsVinculoSkuAmazon,
  linha: Linha,
  severidade: SeveridadeAmazon,
  resultado: string,
  campos: CamposDaLinha = {},
): void {
  registrarEventoAmazon(
    deps.logger,
    'vinculo',
    severidade,
    `[amazon] ${linha.rota} ${resultado}`,
    {
      rota: linha.rota,
      resultado,
      motivo: campos.motivo ?? null,
      pedido: linha.pedido,
      estoque: campos.estoque ?? null,
      reimportacao: campos.reimportacao ?? null,
      falhaEstoque: campos.falhaEstoque ?? null,
      falhaReimportacao: campos.falhaReimportacao ?? null,
      referencia: campos.referencia ?? null,
    },
    { fluxo: linha.rota, ...(linha.contaId === null ? {} : { conta: linha.contaId }) },
  );
}

const PESO: Readonly<Record<SeveridadeAmazon, number>> = { INFO: 0, WARNING: 1, ERROR: 2 };

/** The graver of two severities. */
function maisGrave(a: SeveridadeAmazon, b: SeveridadeAmazon): SeveridadeAmazon {
  return PESO[b] > PESO[a] ? b : a;
}

/* -------------------------------------------------------------------------- */
/*                                 the answers                                */
/* -------------------------------------------------------------------------- */

const STATUS_DO_CODIGO: Readonly<Record<CodigoErroVinculoAmazon, 400 | 404 | 409 | 503>> = {
  AMAZON_VINCULO_CORPO_INVALIDO: 400,
  AMAZON_VINCULO_NAO_ENCONTRADO: 404,
  AMAZON_VINCULO_RECUSADO: 409,
  AMAZON_VINCULO_CONFIRMAR_PACOTE: 409,
  AMAZON_VINCULO_AMAZON_INDISPONIVEL: 503,
  AMAZON_VINCULO_CONTA_INDISPONIVEL: 503,
};

/** The pt-BR sentence of each 404 (the backend owns this wording). */
const FRASE_NAO_ENCONTRADO: Readonly<Record<MotivoNaoEncontradoVinculoAmazon, string>> = {
  conta: 'Conta da Amazon não encontrada, ou inativa; nada foi vinculado.',
  produto: 'Produto não encontrado; nada foi vinculado.',
  pedido: 'Pedido não encontrado; nada foi vinculado.',
  item: 'Item não encontrado neste pedido; nada foi vinculado.',
};

/** The pt-BR sentence of each refusal. */
const FRASE_RECUSA: Readonly<Record<MotivoRecusaVinculoAmazon, string>> = {
  'ja-vinculado':
    'Este SKU já está vinculado a outro produto nesta conta da Amazon; nada foi vinculado.',
  'vinculo-ambiguo':
    'Este SKU já está vinculado a mais de um produto nesta conta da Amazon: corrija os ' +
    'vínculos antes. Nada foi vinculado.',
  'unidade-com-variacoes':
    'O produto escolhido tem variações: vincule o anúncio a uma das variações. Nada foi ' +
    'vinculado.',
  'nao-listado': 'A Amazon não tem anúncio deste SKU nesta conta; nada foi vinculado.',
  pai:
    'Este SKU é o anúncio pai de variações na Amazon, que não vende sozinho; nada foi ' +
    'vinculado.',
  afn: 'Este anúncio é atendido pela Amazon: o estoque dele não é do ERP. Nada foi vinculado.',
  'sku-ilegivel': 'A API da Amazon não consegue ler este SKU; nada foi vinculado.',
  'pedido-nao-amazon': 'Este pedido não é um pedido da Amazon; nada foi vinculado.',
  'item-ja-vinculado': 'Este item do pedido já tem um produto; nada foi vinculado.',
  'item-sem-sku': 'Este item do pedido não tem SKU; nada foi vinculado.',
};

const FRASE_CONFIRMAR_PACOTE =
  'Este anúncio da Amazon é um pacote (vende mais de uma unidade) e o produto escolhido não é ' +
  'um kit: confirme para vincular mesmo assim. Nada foi vinculado.';

const FRASE_AMAZON_INDISPONIVEL =
  'A Amazon não respondeu à leitura do anúncio (limite, falha ou tempo esgotado); nada foi ' +
  'vinculado. Tente de novo.';

const FRASE_CONTA_INDISPONIVEL =
  'A conta da Amazon não está conectada, ou a credencial dela não pode ser usada; nada foi ' +
  'vinculado.';

/** An error answer: the envelope, built by name, and its ONE line. */
function recusar(
  deps: DepsVinculoSkuAmazon,
  linha: Linha,
  code: CodigoErroVinculoAmazon,
  error: string,
  extras: {
    readonly issues?: readonly string[];
    readonly motivo?: string;
    readonly produtoId?: string;
  } = {},
): ResultadoVinculoManualAmazon {
  const status = STATUS_DO_CODIGO[code];
  registrar(deps, linha, status >= 500 ? 'WARNING' : 'INFO', code, {
    motivo: extras.motivo ?? null,
  });
  return {
    status,
    corpo: {
      error,
      code,
      ...(extras.issues === undefined ? {} : { issues: [...extras.issues] }),
      ...(extras.motivo === undefined ? {} : { motivo: extras.motivo }),
      ...(extras.produtoId === undefined ? {} : { produtoId: extras.produtoId }),
    },
  };
}

function naoEncontrado(
  deps: DepsVinculoSkuAmazon,
  linha: Linha,
  motivo: MotivoNaoEncontradoVinculoAmazon,
): ResultadoVinculoManualAmazon {
  return recusar(
    deps,
    linha,
    CODIGO_ERRO_VINCULO_AMAZON.NAO_ENCONTRADO,
    FRASE_NAO_ENCONTRADO[motivo],
    {
      motivo,
    },
  );
}

function recusado(
  deps: DepsVinculoSkuAmazon,
  linha: Linha,
  motivo: MotivoRecusaVinculoAmazon,
  produtoId?: string,
): ResultadoVinculoManualAmazon {
  return recusar(deps, linha, CODIGO_ERRO_VINCULO_AMAZON.RECUSADO, FRASE_RECUSA[motivo], {
    motivo,
    ...(produtoId === undefined ? {} : { produtoId }),
  });
}

function contaIndisponivel(
  deps: DepsVinculoSkuAmazon,
  linha: Linha,
  motivo: string,
): ResultadoVinculoManualAmazon {
  return recusar(
    deps,
    linha,
    CODIGO_ERRO_VINCULO_AMAZON.CONTA_INDISPONIVEL,
    FRASE_CONTA_INDISPONIVEL,
    {
      motivo,
    },
  );
}

/** Rung 2's answer: the shared blocked-call line, and the shared switch code. */
function chamadasDesligadas(
  deps: DepsVinculoSkuAmazon,
  linha: Linha,
): ResultadoVinculoManualAmazon {
  registrarChamadaBloqueadaAmazon(deps.logger, {
    rota: linha.rota,
    valor: deps.ambiente[CHAMADAS_ENV_AMAZON],
  });
  return {
    status: 503,
    corpo: {
      error:
        'As chamadas à Amazon estão desligadas neste backend (até a migração, ou por ' +
        'configuração); nada foi vinculado.',
      code: CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS,
    },
  };
}

/* -------------------------------------------------------------------------- */
/*                              rung 1: the body                              */
/* -------------------------------------------------------------------------- */

type LeituraCorpo<T> =
  | { readonly ok: true; readonly corpo: T }
  | { readonly ok: false; readonly issues: readonly string[] };

/** The field PATHS a refusal names — an unknown KEY is a path too; never a value. */
function caminhosDosProblemas(err: ZodError): string[] {
  const caminhos = new Set<string>();
  for (const issue of err.issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const chave of issue.keys) caminhos.add(chave);
    } else {
      caminhos.add(issue.path.length === 0 ? CORPO : issue.path.map(String).join('.'));
    }
  }
  return [...caminhos].sort();
}

/** Rung 1: the bounded read, the JSON, the strict shape. */
async function lerCorpo<T>(req: Request, schema: z.ZodType<T>): Promise<LeituraCorpo<T>> {
  const lido = await lerCorpoLimitado(
    req.body,
    req.headers.get('content-length'),
    MAX_CORPO_VINCULO_AMAZON_BYTES,
  );
  if (lido.tipo === 'grande') return { ok: false, issues: [CORPO] };
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(lido.dados));
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    return { ok: false, issues: [CORPO] };
  }
  const corpo = schema.safeParse(json);
  return corpo.success
    ? { ok: true, corpo: corpo.data }
    : { ok: false, issues: caminhosDosProblemas(corpo.error) };
}

/* -------------------------------------------------------------------------- */
/*                           rung 3: the queues' region                       */
/* -------------------------------------------------------------------------- */

/**
 * Rung 3: each queue whose valve is open resolves its path as its producer will. A missing or
 * malformed region ⇒ ONE ERROR line, then the error propagates (500). `leitura` is the reads
 * queue's valve on the pedido route, `null` on the conta screen (it enqueues no read).
 */
function conferirRegiao(
  deps: DepsVinculoSkuAmazon,
  linha: Linha,
  leituraDesligada: boolean | null,
): void {
  const estoque = !deps.filaEstoqueDesligada;
  const leitura = leituraDesligada === false;
  if (!estoque && !leitura) return;
  try {
    const regiao = deps.regiao();
    if (estoque) caminhoDaFilaEstoqueAmazon(regiao);
    if (leitura) caminhoDaFilaAmazon(regiao);
  } catch (err) {
    // `caminhoDaFilaAmazon` refuses with a plain TypeError; the stock one with a subclass.
    if (err instanceof MissingRegionError || err instanceof TypeError) {
      registrar(deps, linha, 'ERROR', FALHOU, { motivo: `${TASKS_REGION_ENV}/${err.name}` });
    }
    throw err;
  }
}

/* -------------------------------------------------------------------------- */
/*                      rungs 10 and 11: the read side                        */
/* -------------------------------------------------------------------------- */

/** A named failure's CLASS, with its gRPC code; `null` for what this route does not name. */
function classeNomeada(err: unknown): string | null {
  if (isGrpcStatusError(err)) return `Firestore/${String(err.code)}`;
  if (err instanceof ConfigAmazonAusenteError || err instanceof AmazonError) return err.name;
  return null;
}

/**
 * What leaves as a 500: ONE ERROR line for a failure this route names, then the failure
 * itself, sanitized. For the caller to `throw`.
 */
function falhaQueSai(deps: DepsVinculoSkuAmazon, linha: Linha, err: unknown): unknown {
  const classe = classeNomeada(err);
  if (classe !== null) registrar(deps, linha, 'ERROR', FALHOU, { motivo: classe });
  return sanitizarFalhaDaTarefaAmazon(err);
}

/**
 * A failure of the context or of the live read, through the shared class ladder: the conta
 * or its credential ⇒ `CONTA_INDISPONIVEL`; Amazon's answer (or its absence) ⇒
 * `AMAZON_INDISPONIVEL`; the read switch ⇒ the shared switch code. `null` for what the ladder
 * does not name: the caller throws it ({@link falhaQueSai}).
 */
function falhaDeLeitura(
  deps: DepsVinculoSkuAmazon,
  linha: Linha,
  err: unknown,
): ResultadoVinculoManualAmazon | null {
  const falha = classificarFalhaDeLeituraAmazon(err);
  switch (falha) {
    case FALHA_LEITURA_AMAZON.authLwa:
    case FALHA_LEITURA_AMAZON.authSpApi:
    case FALHA_LEITURA_AMAZON.contaInativa:
    case FALHA_LEITURA_AMAZON.contaIndisponivel:
      return contaIndisponivel(deps, linha, falha);
    case FALHA_LEITURA_AMAZON.pausa:
    case FALHA_LEITURA_AMAZON.transitorio:
    case FALHA_LEITURA_AMAZON.naoEncontrado:
    case FALHA_LEITURA_AMAZON.httpDefinitivo:
    case FALHA_LEITURA_AMAZON.esquema:
    case FALHA_LEITURA_AMAZON.ilegivel:
      return recusar(
        deps,
        linha,
        CODIGO_ERRO_VINCULO_AMAZON.AMAZON_INDISPONIVEL,
        FRASE_AMAZON_INDISPONIVEL,
        { motivo: falha },
      );
    case FALHA_LEITURA_AMAZON.chamadasDesligadas:
      return chamadasDesligadas(deps, linha);
    case FALHA_LEITURA_AMAZON.relancar:
      return null;
  }
}

/**
 * Rung 11 (module header): the live listing of `sku`, or `null` when Amazon has none.
 * Failures are thrown untouched, for {@link falhaDeLeitura}.
 */
async function lerListingDoVinculo(
  contexto: ContextoAmazon,
  sellerId: string,
  sku: string,
): Promise<ListingAmazon | null> {
  if (skuBuscavelAmazon(sku)) {
    const busca = await buscarListingsNaAmazon(contexto, {
      sellerId,
      skus: [sku],
      incluir: DADOS_LEITURA_ESTOQUE_AMAZON,
    });
    const item = itemDaBuscaVinculoAmazon(busca.itens, sku);
    if (item !== null) return item;
    // A miss — on a whole page or a truncated one — is confirmed by the one listing read.
    if (!skuTemCaminhoAmazon(sku)) return null;
  }
  const lido = await lerListingNaAmazon(contexto, {
    sellerId,
    sku,
    incluir: DADOS_LEITURA_ESTOQUE_AMAZON,
  });
  return lido === NAO_LISTADO_AMAZON ? null : lido;
}

/* -------------------------------------------------------------------------- */
/*                         rung 14: the two enqueues                          */
/* -------------------------------------------------------------------------- */

/** What one enqueue of rung 14 answered, for the answer and its line. */
interface DesfechoDoEnfileiramento<T> {
  readonly valor: T;
  readonly severidade: SeveridadeAmazon;
  /** `enfileiramento/<class>[/<code>]` of a contained failure, else `null`. */
  readonly falha: string | null;
}

/** The stock task's outcome, with the reference it carried (`null` when none was built). */
interface DesfechoEstoque extends DesfechoDoEnfileiramento<EstoqueVinculoAmazon> {
  readonly referencia: string | null;
}

function semFalha<T>(valor: T): DesfechoDoEnfileiramento<T> {
  return { valor, severidade: 'INFO', falha: null };
}

const PULADO: DesfechoEstoque = { ...semFalha(ESTOQUE_VINCULO_AMAZON.pulado), referencia: null };

/** Rung 14's stock task (module header, "The stock task"). */
async function enfileirarEstoque(
  deps: DepsVinculoSkuAmazon,
  contaId: string,
  sku: string,
): Promise<DesfechoEstoque> {
  if (!skuTemCaminhoAmazon(sku)) return PULADO;
  const referencia = deps.gerarReferencia();
  if (!ID_LOTE_FEED_AMAZON_REGEX.test(referencia)) {
    throw new RangeError('vinculoManual.ts: referência gerada fora da gramática');
  }
  // Identities only: no quantity, no depósito (the task reads both when it runs).
  const tarefa = tarefaEstoqueAmazonSchema.safeParse({
    v: VERSAO_TAREFA_ESTOQUE_AMAZON,
    contaId,
    sku,
    origem: ORIGEM_TAREFA_ESTOQUE_AMAZON.manual,
    referencia,
    depositoId: null,
  });
  if (!tarefa.success) return PULADO;
  const naoTentado: DesfechoEstoque = {
    valor: ESTOQUE_VINCULO_AMAZON.naoTentado,
    severidade: 'WARNING',
    falha: null,
    referencia,
  };
  if (deps.filaEstoqueDesligada) return naoTentado;
  try {
    await deps.produtor().enfileirar(tarefa.data);
  } catch (err) {
    // The valve closed between the root's read and the enqueue: nothing was enqueued.
    if (err instanceof AmazonEstoqueTarefasDesligadasError) return naoTentado;
    if (err instanceof AmazonTarefasTransitoriasError) {
      return {
        valor: ESTOQUE_VINCULO_AMAZON.naoEnfileirado,
        severidade: 'WARNING',
        falha: `enfileiramento/${err.name}/${err.codigo}`,
        referencia,
      };
    }
    if (ehFalhaDoSdkDeTarefasAmazon(err)) {
      return {
        valor: ESTOQUE_VINCULO_AMAZON.naoEnfileirado,
        severidade: 'ERROR',
        falha: `enfileiramento/${descreverFalhaDoSdkDeTarefasAmazon(err)}`,
        referencia,
      };
    }
    throw err;
  }
  return { ...semFalha(ESTOQUE_VINCULO_AMAZON.enfileirado), referencia };
}

/** The pedido route's pedido, as rung 4 proved it. */
interface PedidoDoVinculo {
  readonly orderId: string;
  readonly raw: Raw;
  readonly congelado: boolean;
}

/** Rung 14's re-import (module header, "The re-import"). */
async function reimportar(
  deps: DepsVinculoPedidoAmazon,
  db: Firestore,
  pedido: PedidoDoVinculo,
  conta: { readonly contaId: string; readonly sellerId: string },
): Promise<DesfechoDoEnfileiramento<ReimportacaoVinculoAmazon>> {
  if (pedido.congelado) return semFalha(REIMPORTACAO_VINCULO_AMAZON.congelado);
  const lastUpdatedUs = pisoDoPedidoAmazon(pedido.raw) ?? 0;
  const payload = notificacaoDoPoll(
    { integracaoId: conta.contaId, sellingPartnerId: conta.sellerId },
    { orderId: pedido.orderId, lastUpdatedUs },
  );
  try {
    await deps.agendador().enfileirar(payload);
  } catch (err) {
    if (
      !(
        err instanceof AmazonTarefasDesligadasError ||
        err instanceof AmazonTarefasTransitoriasError ||
        ehFalhaDoSdkDeTarefasAmazon(err)
      )
    ) {
      throw err;
    }
    const falha = `enfileiramento/${descreverFalhaDeEnfileiramentoAmazon(err)}`;
    await persistirFalhaNotificacaoAmazon(db, payload, falha);
    return {
      valor: REIMPORTACAO_VINCULO_AMAZON.adiada,
      // A raw SDK error is deploy-shaped: the sweep drains it, but someone must look.
      severidade: ehFalhaDoSdkDeTarefasAmazon(err) ? 'ERROR' : 'WARNING',
      falha,
    };
  }
  return semFalha(REIMPORTACAO_VINCULO_AMAZON.enfileirada);
}

/* -------------------------------------------------------------------------- */
/*                         the ladder (rungs 5 to 14)                         */
/* -------------------------------------------------------------------------- */

/** What the shared ladder links. */
interface AlvoDoVinculo {
  readonly contaId: string;
  /** The SKU's exact bytes: the body's, or the stored line's. */
  readonly sku: string;
  /** The produto the operator picked. */
  readonly produtoId: string;
  readonly confirmarPacote: boolean | null | undefined;
}

/** A link that exists after rung 13, and the stock task's outcome. */
interface Vinculado {
  readonly vinculo: ResultadoVinculoAmazon;
  /** The answer's `produtoId` (module header, rung 15). */
  readonly unidadeId: string;
  readonly asin: string | null;
  readonly estoque: DesfechoEstoque;
  readonly sellerId: string;
}

/** A non-empty string, else `null`. */
function textoOuNulo(valor: unknown): string | null {
  return typeof valor === 'string' && valor !== '' ? valor : null;
}

/**
 * Rungs 5 to 14's stock task, shared by both routes: a coded answer (nothing linked), or the
 * link and its stock outcome. Throws what it must not answer (module header).
 */
async function vincular(
  deps: DepsVinculoSkuAmazon,
  linha: Linha,
  db: Firestore,
  alvo: AlvoDoVinculo,
): Promise<ResultadoVinculoManualAmazon | Vinculado> {
  const { contaId, sku, produtoId } = alvo;

  // ---- 5. the SKU readable by the listings API — pure. ----
  if (!skuBuscavelAmazon(sku) && !skuTemCaminhoAmazon(sku)) {
    return recusado(deps, linha, MOTIVO_RECUSA_VINCULO_AMAZON.skuIlegivel);
  }

  // ---- 6. the conta, raw and uncached. ----
  const [snapConta] = await db.getAll(integracaoCollection.docRef(db, {}, contaId), {
    fieldMask: [...CAMPOS_CONTA_VINCULO_AMAZON],
  });
  const conta: Raw | null = snapConta?.exists === true ? (snapConta.data() ?? {}) : null;
  if (conta === null || conta.tipo !== INTEGRACAO_TIPO.amazon || conta.ativo === false) {
    return naoEncontrado(deps, linha, MOTIVO_NAO_ENCONTRADO_VINCULO_AMAZON.conta);
  }
  const sellerId = conta.selling_partner_id;
  if (!sellingPartnerIdValido(sellerId)) {
    return contaIndisponivel(deps, linha, 'conta-nao-conectada');
  }

  // ---- 7. the SKU's link docs of the conta. ----
  const leitura = await lerVinculosDoSkuAmazon(db, contaId, sku, {
    campos: CAMPOS_VINCULO_LIDOS_AMAZON,
  });

  // ---- 8. the donos and the picked produto, ONE masked getAll; the holder. ----
  const donoIds = leitura.tipo === 'docs' ? donosDosVinculosAmazon(leitura.docs) : [];
  const ids = [...new Set([...donoIds, produtoId])];
  const lidos = await lerDonosAmazon(db, ids, { campos: [] });
  const porId = new Map<string, DonoLidoAmazon>();
  for (const lido of lidos) if (lido !== null) porId.set(lido.id, lido);
  const escolhido = porId.get(produtoId);
  if (escolhido === undefined) {
    return naoEncontrado(deps, linha, MOTIVO_NAO_ENCONTRADO_VINCULO_AMAZON.produto);
  }
  let detentorId: string;
  const passo = passoDoDetentorVinculoAmazon(produtoId, escolhido.raw);
  if (passo.tipo === 'detentor') {
    detentorId = passo.detentorId;
  } else {
    let pai: Raw | null = porId.get(passo.paiId)?.raw ?? null;
    if (pai === null) {
      const [lido] = await lerDonosAmazon(db, [passo.paiId], { campos: [] });
      pai = lido?.raw ?? null;
      if (lido !== null && lido !== undefined) porId.set(lido.id, lido);
    }
    detentorId = detentorDoMembroDeKitVinculoAmazon(produtoId, escolhido.raw, passo.paiId, pai);
  }
  // A unit no document can have: `.doc()` would throw on it, or name another path.
  if (naoDocId(detentorId)) {
    return naoEncontrado(deps, linha, MOTIVO_NAO_ENCONTRADO_VINCULO_AMAZON.produto);
  }
  const desfecho = desfechoDosDonosVinculoAmazon(leitura, lidos, {
    detentorId,
    unidadeId: escolhido.unidadeId,
  });
  const linkId = idVinculoAmazon(contaId, sku);
  if (desfecho.tipo === 'recusado') {
    return desfecho.motivo === MOTIVO_RECUSA_VINCULO_AMAZON.jaVinculado
      ? recusado(deps, linha, desfecho.motivo, desfecho.produtoId)
      : recusado(deps, linha, desfecho.motivo);
  }
  if (desfecho.tipo === 'existente') {
    // Our own link first, whatever its id sorts as; the docs are the live dono's alone.
    const nosso = desfecho.docs.find((d) => d.linkId === linkId);
    return {
      vinculo: RESULTADO_VINCULO_AMAZON.existente,
      unidadeId: desfecho.produtoId,
      asin: textoOuNulo((nosso ?? desfecho.docs[0])?.dados.asin),
      // ---- 14. our own link's stock task; one this route did not create is covered. ----
      estoque:
        nosso === undefined
          ? { ...semFalha(ESTOQUE_VINCULO_AMAZON.jaCoberto), referencia: null }
          : await enfileirarEstoque(deps, contaId, sku),
      sellerId,
    };
  }

  // ---- 9. the holder exists, then refusal 4 — before any context or Amazon call. ----
  const detentor =
    porId.get(detentorId) ?? (await lerDonosAmazon(db, [detentorId], { campos: [] }))[0] ?? null;
  if (detentor === null) {
    return naoEncontrado(deps, linha, MOTIVO_NAO_ENCONTRADO_VINCULO_AMAZON.produto);
  }
  const filhosIds = await lerFilhosDaUnidadeListingAmazon(db, detentorId);
  const recusa = recusaDeVariacoesVinculoAmazon(detentorId, detentor.raw, filhosIds);
  if (recusa !== null) return recusado(deps, linha, recusa);

  // ---- 10. the context. ----
  const depsDoContexto: ContextoAmazonDeps = {
    ambiente: deps.ambiente,
    agora: deps.agora,
    logger: deps.logger,
    registro: { fluxo: linha.rota, tentativa: null, idTarefa: null },
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    ...(deps.gerarCorrelationId === undefined
      ? {}
      : { gerarCorrelationId: deps.gerarCorrelationId }),
  };
  let contexto: ContextoAmazon;
  try {
    contexto = await loadAmazonContext(db, contaId, depsDoContexto);
  } catch (err) {
    const r = falhaDeLeitura(deps, linha, err);
    if (r === null) throw falhaQueSai(deps, linha, err);
    return r;
  }

  // ---- 11. the live listing. ----
  let listing: ListingAmazon | null;
  try {
    listing = await lerListingDoVinculo(contexto, sellerId, sku);
  } catch (err) {
    const r = falhaDeLeitura(deps, linha, err);
    if (r === null) throw falhaQueSai(deps, linha, err);
    return r;
  }

  // ---- 12. the gate, and the container rule. ----
  const decisao = decisaoDoListingVinculoAmazon(listing);
  if (decisao.tipo === 'recusado') return recusado(deps, linha, decisao.motivo);
  const veredicto = decisaoDoPacoteVinculoAmazon({
    pacote: decisao.pacote,
    confirmarPacote: alvo.confirmarPacote,
    detentorEhKit: detentor.raw.ehKit === true,
  });
  if (veredicto === 'confirmar-pacote') {
    return recusar(
      deps,
      linha,
      CODIGO_ERRO_VINCULO_AMAZON.CONFIRMAR_PACOTE,
      FRASE_CONFIRMAR_PACOTE,
    );
  }

  // ---- 13. the create, at the deterministic id. ----
  const doc = docVinculoAmazon({ contaId, sku, listing: decisao.listing });
  let vinculo: ResultadoVinculoAmazon = RESULTADO_VINCULO_AMAZON.criado;
  try {
    await produtoAmazonLinkCollection.docRef(db, { produtoId: detentorId }, linkId).create(doc);
  } catch (err) {
    // Rule 6: only the deterministic id's own "already there" is an answer.
    if (!isAlreadyExists(err)) throw err;
    vinculo = RESULTADO_VINCULO_AMAZON.existente;
  }

  // ---- 14. the stock task: the link is this route's own either way. ----
  return {
    vinculo,
    unidadeId: detentorId,
    asin: doc.asin,
    estoque: await enfileirarEstoque(deps, contaId, sku),
    sellerId,
  };
}

/** Rung 15: the 200, built by name, and its ONE line. */
function vinculado(
  deps: DepsVinculoSkuAmazon,
  linha: Linha,
  v: Vinculado,
  reimportacao: DesfechoDoEnfileiramento<ReimportacaoVinculoAmazon> | null,
): ResultadoVinculoManualAmazon {
  const severidade =
    reimportacao === null
      ? v.estoque.severidade
      : maisGrave(v.estoque.severidade, reimportacao.severidade);
  registrar(deps, linha, severidade, v.vinculo, {
    estoque: v.estoque.valor,
    reimportacao: reimportacao?.valor ?? null,
    falhaEstoque: v.estoque.falha,
    falhaReimportacao: reimportacao?.falha ?? null,
    referencia: v.estoque.referencia,
  });
  return {
    status: 200,
    corpo: {
      vinculo: v.vinculo,
      produtoId: v.unidadeId,
      asin: v.asin,
      estoque: v.estoque.valor,
      reimportacao: reimportacao?.valor ?? null,
    },
  };
}

/* -------------------------------------------------------------------------- */
/*                                 the routes                                 */
/* -------------------------------------------------------------------------- */

/**
 * `POST vincular`: link ONE SKU of a conta to a produto (module header). Throws only what it
 * must not answer.
 */
export async function vincularSkuAmazon(
  req: Request,
  deps: DepsVinculoSkuAmazon,
): Promise<ResultadoVinculoManualAmazon> {
  const linha: Linha = { rota: ROTA_VINCULO_SKU_AMAZON, contaId: null, pedido: null };

  // ---- 1. the body, strictly — before anything else is read. ----
  const corpo = await lerCorpo(req, corpoVinculoSkuAmazonSchema);
  if (!corpo.ok) {
    return recusar(
      deps,
      linha,
      CODIGO_ERRO_VINCULO_AMAZON.CORPO_INVALIDO,
      'Corpo inválido: envie apenas { integracaoId, sku, produtoId, confirmarPacote? } — o ' +
        'SKU exato do anúncio, sem espaços nas pontas. Nada foi vinculado.',
      { issues: corpo.issues },
    );
  }
  linha.contaId = corpo.corpo.integracaoId;

  // ---- 2. the read switch — nothing read before it answers. ----
  if (!lerChaveDeChamadasAmazon(deps.ambiente)) return chamadasDesligadas(deps, linha);

  // ---- 3. the stock queue's region. ----
  conferirRegiao(deps, linha, null);

  const db = deps.db();
  const r = await vincular(deps, linha, db, {
    contaId: corpo.corpo.integracaoId,
    sku: corpo.corpo.sku,
    produtoId: corpo.corpo.produtoId,
    confirmarPacote: corpo.corpo.confirmarPacote,
  });
  return 'status' in r ? r : vinculado(deps, linha, r, null);
}

/**
 * `POST vincular-pedido`: link an order line's stored SKU to a produto, then re-import the
 * order (module header). Throws only what it must not answer.
 */
export async function vincularItemPedidoAmazon(
  req: Request,
  deps: DepsVinculoPedidoAmazon,
): Promise<ResultadoVinculoManualAmazon> {
  const linha: Linha = { rota: ROTA_VINCULO_PEDIDO_AMAZON, contaId: null, pedido: null };

  // ---- 1. the body, strictly — before anything else is read. ----
  const corpo = await lerCorpo(req, corpoVinculoItemPedidoAmazonSchema);
  if (!corpo.ok) {
    return recusar(
      deps,
      linha,
      CODIGO_ERRO_VINCULO_AMAZON.CORPO_INVALIDO,
      'Corpo inválido: envie apenas { pedidoId, orderItemId, produtoId, confirmarPacote? }. ' +
        'Nada foi vinculado.',
      { issues: corpo.issues },
    );
  }
  const { pedidoId, orderItemId, produtoId, confirmarPacote } = corpo.corpo;

  // ---- 2. the read switch — nothing read before it answers. ----
  if (!lerChaveDeChamadasAmazon(deps.ambiente)) return chamadasDesligadas(deps, linha);

  // ---- 3. the stock and reads queues' region. ----
  conferirRegiao(deps, linha, deps.filaLeituraDesligada);

  // ---- 4. the pedido and its line. ----
  const db = deps.db();
  const [snapPedido] = await db.getAll(pedidoCollection.docRef(db, {}, pedidoId), {
    fieldMask: [...CAMPOS_PEDIDO_VINCULO_AMAZON],
  });
  if (snapPedido?.exists !== true) {
    return naoEncontrado(deps, linha, MOTIVO_NAO_ENCONTRADO_VINCULO_AMAZON.pedido);
  }
  const raw: Raw = snapPedido.data() ?? {};
  const prova = provaDeIdentidadeAmazon(pedidoId, raw);
  if (prova === null) {
    return recusado(deps, linha, MOTIVO_RECUSA_VINCULO_AMAZON.pedidoNaoAmazon);
  }
  linha.contaId = prova.contaId;
  linha.pedido = prova.orderId;
  const item = linhasArmazenadasAmazon(raw.itens).find((l) => l.mktplaceId === orderItemId);
  if (item === undefined) {
    return naoEncontrado(deps, linha, MOTIVO_NAO_ENCONTRADO_VINCULO_AMAZON.item);
  }
  // Unbound = the RESOLVED produtoUid is null (module header, rung 4).
  if (item.produtoUid !== null) {
    return recusado(deps, linha, MOTIVO_RECUSA_VINCULO_AMAZON.itemJaVinculado);
  }
  if (item.sku === null) return recusado(deps, linha, MOTIVO_RECUSA_VINCULO_AMAZON.itemSemSku);
  const pedido: PedidoDoVinculo = {
    orderId: prova.orderId,
    raw,
    congelado: lerResumoArmazenadoAmazon(raw).congelado,
  };

  const r = await vincular(deps, linha, db, {
    contaId: prova.contaId,
    sku: item.sku,
    produtoId,
    confirmarPacote,
  });
  if ('status' in r) return r;
  const reimportacao = await reimportar(deps, db, pedido, {
    contaId: prova.contaId,
    sellerId: r.sellerId,
  });
  return vinculado(deps, linha, r, reimportacao);
}
