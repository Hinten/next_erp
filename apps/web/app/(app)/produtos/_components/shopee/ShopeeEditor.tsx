'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { FirebaseError } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';
import {
  keepPreviousData,
  skipToken,
  useQueries,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useFormContext, useFormState } from 'react-hook-form';
import { Alert, Anchor, Badge, Button, Group, Loader, Modal, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { PERM } from '@delfrance/auth';
import { parseIsoToMillis } from '@delfrance/core/datetime';
import {
  ACAO_STATUS_ANUNCIO,
  ALVO_EDICAO_SHOPEE,
  CAMPO_RASCUNHO_SHOPEE,
  ESPERA_MAXIMA_CRIACAO_KIT_SHOPEE_MS,
  INTEGRACAO_TIPO,
  PRODUTO_EXTRA_DATA_DOC_ID,
  anuncioShopeeEditavel,
  edicaoErpPendenteShopee,
  ehKitVirtualEfetivo,
  ehRascunhoShopee,
  idDoRef,
  janelaDaCriacaoIncertaShopee,
  lerRefTabelaDeMedidas,
  naoDocId,
  primeiraPublicacaoEhKitNativoShopee,
  produtoParaDimensoesArmazenado,
  revisaoDeEdicaoErpShopee,
  temComposicaoDeKit,
  vinculoShopeeEhDaConta,
  type AcaoStatusAnuncio,
  type AlvoEdicaoShopee,
  type ArvoreAtributosShopee,
  type CamposRascunhoShopee,
  type EstadoPublicacaoRascunhoShopee,
  type Integracao,
  type ProdutoShopeeLink,
} from '@delfrance/schemas';
import { buildQuery, limit, whereEqual } from '@delfrance/data';
import { useDocSnapshot, useSnapshot } from '@delfrance/data/hooks';
import { useRecordPresence } from '@delfrance/ui';

import { CATEGORIAS_SHOPEE_STALE_MS } from '@/components/shopee/ShopeeCategoriaBrowser';
import { usePermission } from '@/lib/auth';
import { integracaoCollection } from '@/lib/data/integracaoCollection';
import { lerDocConferido } from '@/lib/data/lerDocConferido';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { produtoExtraDataCollection } from '@/lib/data/produtoExtraDataCollection';
import { produtoShopeeLinkCollection } from '@/lib/data/produtoShopeeLinkCollection';
import { tabelaDeMedidasCollection } from '@/lib/data/tabelaDeMedidasCollection';
import {
  DIALOGO_DESCARTE_CRIACAO_INCERTA_SHOPEE,
  FRASE_ANUNCIO_EDICAO_SALVA_SHOPEE,
  FRASE_FORMULARIO_SUJO_BLOQUEIA_ACOES_SHOPEE,
  FRASE_ANUNCIO_EDICAO_SEM_MUDANCA_SHOPEE,
  FRASE_CONFIRMAR_DESCARTE_EDICOES_SHOPEE,
  FRASE_CONFIRMAR_DESCARTE_LOCAL_SHOPEE,
  FRASE_CONFIRMAR_DESCARTE_SHOPEE,
  FRASE_EDICOES_DESCARTADAS_SHOPEE,
  FRASE_LIMITE_NA_CRIACAO_DE_KIT,
  FRASE_NADA_A_DESCARTAR_SHOPEE,
  FRASE_RASCUNHO_CRIADO_SHOPEE,
  FRASE_RASCUNHO_DESCARTADO_INCERTO_SHOPEE,
  FRASE_RASCUNHO_DESCARTADO_SHOPEE,
  FRASE_RASCUNHO_SALVO_SHOPEE,
  FRASE_RASCUNHO_SEM_MUDANCA_SHOPEE,
  ROTULO_CONFIRMAR_DESCARTE_EDICOES_SHOPEE,
  ROTULO_CONFIRMAR_SEGUNDO_ANUNCIO_SHOPEE,
  TITULO_DESCARTAR_EDICOES_SHOPEE,
  TITULO_SEGUNDO_ANUNCIO_SHOPEE,
  criacaoDeKitIncerta,
  ehFraseDeTerminal,
  esperaDoKitIncerto,
  formatarInstanteShopee,
  fraseDosAtributosNaoLidosShopee,
  gravarIncerto,
  itemIdDoAnuncioShopee,
  lerIncerto,
  limiteNaCriacaoDeKit,
  resumoDaReverificacaoShopee,
  textoDoSegundoAnuncioShopee,
  type IncertoKitShopee,
  type OperacaoRascunhoShopee,
} from '@/lib/shopee/anuncioProduto';
import {
  linhasDoEditorDeAtributosShopee,
  type ArgsDoEditorDeAtributosShopee,
  type EdicaoDoAtributoShopee,
} from '@/lib/shopee/atributosRascunho';
import {
  ShopeeClientHttpError,
  ShopeeClientNetworkError,
  ShopeeRecriacaoPendenteError,
  useShopeeClient,
  type PublicarShopeeInput,
  type ShopeeClient,
} from '@/lib/shopee/client';
import { CODIGO_FALHA_SHOPEE, descreverFalhaShopee, shopeeQueryRetry } from '@/lib/shopee/erros';
import { logisticaEscolhidaNoRascunhoShopee } from '@/lib/shopee/logisticaRascunho';
import {
  algumRascunhoShopeeSujo,
  categoriaAceitaNoBlocoShopee,
  comAtributoRascunhoShopee,
  comCampoRascunhoShopee,
  conciliarEdicaoRascunhoShopee,
  conflitosAntesDeSalvarShopee,
  conflitosAtualizadosDoRascunhoShopee,
  corpoAtualizarRascunhoShopee,
  corpoCriarRascunhoShopee,
  corpoDescartarRascunhoShopee,
  corpoPublicarRascunhoShopee,
  divergenciasDoServidorShopee,
  edicaoDoRascunhoGuardadoShopee,
  edicaoRascunhoShopeeSuja,
  estadoDoBlocoRascunhoShopee,
  existentesDosVinculosShopee,
  falhaDaPublicacaoDoRascunhoShopee,
  falhaDoDescarteDasEdicoesShopee,
  falhaDoRascunhoShopee,
  fraseDoRascunhoJaPublicadoNaPublicacaoShopee,
  idDeCategoriaShopeeValido,
  idDeNovoRascunhoShopee,
  marcarRascunhoShopeeSalvo,
  novaEdicaoRascunhoShopee,
  projecaoGuardadaDoRascunhoShopee,
  publicacaoDoRascunhoShopee,
  rascunhosIrmaosIncertosShopee,
  rebasearEdicaoRascunhoShopee,
  segundoAnuncioNaContaShopee,
  type BlocoRascunhoShopee,
  type CampoSimplesDoFormularioRascunhoShopee,
  type DescarteDoRascunhoShopee,
  type EdicaoRascunhoShopee,
  type ExistentesNaContaShopee,
  type FormularioDoAnuncioShopee,
  type FormularioRascunhoShopee,
  type PublicacaoDoRascunhoShopee,
  type SaidaDoProblemaShopee,
} from '@/lib/shopee/rascunho';
import { useReceitaKitShopee } from '@/lib/shopee/useReceitaKitShopee';
import type { RespostaAtributosShopee } from '@/lib/shopee/wire';
import { ContaTabs, type ContaTabItem } from '../marketplace/ContaTabs';
import {
  chaveDaContaShopee,
  type AcaoDoAnuncioShopee,
  type AcoesShopee,
  type ArmaKitShopee,
  type EdicaoDoAnuncioNaTela,
  type IncertoKitNaTela,
} from './AcoesAnuncioShopee';
import {
  TIPO_LEITURA_ATRIBUTOS_RASCUNHO_SHOPEE,
  ensaioDaAdicaoAtributoShopee,
  leituraDaRespostaDeAtributosShopee,
} from './AtributosRascunhoShopee';
import {
  ContaShopeePanel,
  type AvisoDeRascunhoShopee,
  type ContaShopee,
  type EstadoNovoAnuncioShopee,
  type RascunhosShopee,
  type TabelaMedidasDoProduto,
  type VinculoShopee,
} from './ContaShopeePanel';
import { textoPreenchido } from './campos';
import {
  ConflitoRascunhoShopeeModal,
  type ConflitoRascunhoShopeeAberto,
} from './ConflitoRascunhoShopeeModal';
import type {
  DesfechoAcaoShopee,
  DesfechoDoRascunhoShopee,
  DestinosDasSuperficiesShopee,
} from './DesfechoAcaoShopee';
import { composicaoDeKitDaFamiliaShopee } from './DesfechoAcaoShopee';
import { KitNativoShopeeModal, type AlvoDoKitShopee } from './KitNativoShopeeModal';
import {
  RecriarVariacoesShopeeModal,
  type RecriacaoPendenteShopee,
} from './RecriarVariacoesShopeeModal';
import type {
  AcaoDoBlocoRascunhoShopee,
  AtributosDoRascunhoShopee,
  ConfirmacaoDePublicacaoShopee,
  FalhaDaLeituraDoRascunhoShopee,
  PropsDoAnuncioShopee,
  PropsDoFormularioShopee,
  RascunhoShopeeProps,
  ResultadoDoRascunhoShopee,
  TextosDoProdutoRascunhoShopee,
} from './RascunhoShopee';

/**
 * The produto editor's **Shopee** tab (step 21-3, #1529): one tab per Shopee
 * conta, each holding every listing that conta has on this produto — its state,
 * the refusals Shopee or the ERP stored on it, the violations, the template
 * entry the produto's tabela de medidas holds for it (never what a publish
 * sent — residual 7), the storefront link, the native kit (its badge, the ERP
 * recipe and its warnings), on demand its models, and the actions on it: pause
 * / reactivate, re-verify, republish, recriar / converter em kit nativo, and a
 * virtual kit's FIRST publish as a native kit («Publicar como kit nativo», a
 * conta-level button offered by the dispatcher's own rule, #1912) — and
 * (#1911 P10) the listing DRAFTS of a first publish, authored here.
 *
 * NO CLIENT WRITE. Every listing document is written by apps/shopee — publish,
 * the import, the stock and price senders, pause/re-list, the re-verify, the
 * listing pushes and the listing DRAFT route — so the link docs are read LIVE:
 * the tab repaints from the same snapshot those writers land in. An action
 * here names ONE listing and calls the apps/shopee route DIRECTLY
 * (`useShopeeClient`), never the registry rows — those back the /produtos
 * selection-wide pushes (the Mercado Livre tab's per-listing actions do the
 * same; its per-conta stock push goes through `enviarEstoqueParaIntegracao`).
 *
 * ## The listing DRAFT (#1911 P10) — authored here, written by apps/shopee
 *
 * A draft is a link with no listing yet (`ehRascunhoShopee`). «Novo anúncio»
 * opens a LOCAL draft (a minted id, nothing written) — behind the
 * second-listing confirmation when the conta already holds one of the
 * produto's listings or drafts (D15); its block edits Título, Descrição,
 * Categoria, Marca and (#1911 P13) Atributos — over the attribute tree of the
 * category the draft is EDITED to, which this tab reads beside its bands;
 * «Salvar rascunho» sends a create or an edit, «Descartar» a discard, each
 * through the draft route (P8's client methods) and the SAME one-write lock as
 * every other action.
 *
 * «Publicar» (#1911 P11) sends the STORED draft to the `publicar` route by its
 * `linkDocId` — never a `categoryId`, never a kit flag — under that lock too.
 * It acts only on `publicacaoDoRascunhoShopee`'s yes: saved, clean, the
 * produto FORM clean as well (the route reads the stored produto, K2-7 — read
 * from the surrounding ObjectView form, plus the page's staged variation
 * edits it threads in, see {@link ShopeeEditor}), no
 * pendência, the bands loaded, the category's attribute tree loaded (P13: a
 * mandatory attribute left empty is a pendência only the tree can show), a
 * reading that is not `em-andamento`, and no
 * OTHER draft of the produto on the conta that may have created a listing
 * (`irmao-incerto`, `rascunhosIrmaosIncertosShopee` over the same links
 * snapshot — the server refuses every publish meanwhile). The
 * click opens a confirmation (with «Criar pausado») and sends nothing; that
 * confirmation carries the second-listing warning (D15) whenever
 * `segundoAnuncioNaContaShopee` — P10's ONE count, the draft itself left out —
 * names one, and then sends `confirmarSegundoAnuncio`. Three things open it,
 * and only it: the block's button, a 409 `rascunhoContaJaTemAnuncio` (re-asked
 * from `detalhes.vinculos`), and a refusal row's Seller-Centre attestation
 * exit (`confirmarCriacaoIncerta`) — so no path skips its gate (K2-13). Every
 * answer is `falhaDaPublicacaoDoRascunhoShopee`'s reading first: a 202, a
 * network failure, an unreadable 2xx or a codeless 5xx is never «falhou» —
 * its wait is the block's CURRENT reading, worded on every render, never a
 * constant (rev. 2a #7, #15) — and a 200 never says «criado» (#14).
 *
 * Every decision is `@/lib/shopee/rascunho`'s — what is dirty, what each body
 * carries, what each refusal means, what a block may do now
 * (`estadoDoBlocoRascunhoShopee`); this file holds the STATE and routes the
 * answers. Rule 7: the create is tier 0 (a client id the route `create()`s);
 * an edit and a discard carry the `base` the operator SAW (tier 3 — a loser is
 * a 409 the operator resolves, never a silent overwrite).
 *
 *  - **The entry** (`edicoes`, by link doc id) exists only while the operator
 *    edits; a stored draft with no entry renders its snapshot. The first edit
 *    is allowed only once the links snapshot came from the SERVER
 *    (`fromCache === false`), so a cached pre-write copy never becomes the
 *    `base`.
 *  - **Reconciled during render, never in an effect**: every render reads each
 *    entry through `conciliarEdicaoRascunhoShopee` against the current
 *    snapshot — a clean one is dropped (the snapshot is always current), a
 *    dirty one is kept over a concurrent write, a dirty one whose draft got
 *    published or discarded elsewhere is dropped WITH a notice the operator
 *    dismisses (never a silent drop). A SILENT drop read on server truth is
 *    final — the entry leaves the state in that render (no `setEdicoes` runs
 *    in a transition, which React could rebase) — so a later write never
 *    reconciles it again into a dirty entry nobody typed.
 *  - **After a 2xx** the entry shows what was saved, read-only, until THIS
 *    draft's echo: its document's stamp moves past the one it had when the
 *    request LEFT (a create: its document arrives) — another link's write is
 *    no echo (`conciliarEdicaoRascunhoShopee`). The echo then repaints the
 *    block. An answer that wrote nothing drops the entry at once: no echo
 *    will come. Nor may one come while the bounded links query is FULL
 *    (`MAX_LINKS`): then any newer snapshot releases the entry (`saturado`),
 *    never a block stuck read-only.
 *  - **The publish reading** (`estadoPublicacaoRascunhoShopee`, through the
 *    block decision) is taken against `relogioRascunho`, a clock re-read by a
 *    timer at the instant the reading changes (`releituraEmMs` = `aguardarMs`
 *    + 1 s) — never `agoraMs`, which is frozen at mount and would never see
 *    `em-andamento` turn into `incerta`. A clock that is behind only ever
 *    reads a lock as still in progress (the reading moves one way in time),
 *    and the timer fires at the ABSOLUTE instant the reading changes, so it
 *    costs at most one immediate re-read.
 *  - **A draft whose conta document is gone** (a «não encontrada» tab whose
 *    id a document could carry) is read-only and offers «Descartar» alone —
 *    the discard route reads only the link — so it never blocks the produto's
 *    delete for good; nothing is read for that conta (no tree, no bands, no
 *    brand shortlist). A LOCAL draft keeps such a tab too — no link names its
 *    conta, so that conta is read by id from the entry — and its «Descartar»
 *    drops it here: nothing was written, nothing is sent.
 *  - **Unsaved work** is reported through `onDirtyChange` with NO cleanup (see
 *    `ShopeeTab`) and marks the conta's tab; the page blocks its own save's
 *    navigation on it (`exigirRascunhosShopeeSalvos`).
 *
 * ## A PUBLISHED listing's content, edited here (PR3, save-only)
 *
 * A live link apps/shopee lets the ERP edit (`anuncioShopeeEditavel`) gets the
 * SAME form in its `'anuncio'` mode — Título, Descrição, Categoria, Marca,
 * Atributos and, over an ERP-stamped channel list, Logística — through the
 * SAME machinery as a draft: one entry per link (its `alvo` fixed for life),
 * the draft route's edit (`alvo: 'anuncio'` in the body, never on a draft's),
 * the SAME conflict modal and lock. «Salvar» writes only the ERP-side copy:
 * nothing reaches Shopee until the action row's «Republicar», which waits
 * while this link's form is dirty. Such a block exists only while the operator
 * may author it on a found conta — or while an entry for it is still held, so
 * unsaved work is never invisible. It has no «Publicar», no «Descartar» and no
 * pendências: `decisoesDePublicar` skips it, and the publish handlers then
 * refuse it. «Descartar alterações não enviadas» (the action row, the
 * listing's `edicaoErpPendenteEm`) sends the revision the operator SAW when
 * the confirmation opened — a revision that moved meanwhile sends nothing.
 *
 * ## One write at a time, and a kit create that may have happened
 *
 * Every write runs through `executar`, which holds a `useRef` lock set
 * SYNCHRONOUSLY before its first `await` and released in `finally` — two clicks
 * landing before a re-render (a double click on a confirm) send ONE request —
 * and every write button is disabled while it is held. That matters most for
 * the three kit CREATE arms: `add_kit_item` is not idempotent. The lock covers
 * ONE browser tab; across tabs, operators and the CLI the server's create lease
 * answers 409 `SHOPEE_KIT_CRIACAO_EM_ANDAMENTO` (#1912), which the tab waits
 * out exactly like an uncertain create (the lease's own `aguardarMs`).
 *
 * A kit create (first create, recriar or converter) that ends without a definite answer — the 202, a
 * network error, a 2xx it cannot read, a 5xx other than a rate-limited 502
 * (`criacaoDeKitIncerta`) — may still have created the kit. It is UNCERTAIN,
 * never "falhou": the conta's kit buttons wait out `aguardarMs` (or the schemas'
 * `AGUARDAR_KIT_INCERTO_SHOPEE_MS`), after which "Repetir" re-sends the
 * IDENTICAL body — the only safe re-send, since a plain publish would reach a
 * different arm. (A rate-limited 502 is definite — the kit's link is written
 * before any call that can hit the limit, so a re-send resumes it — but the
 * kit may already exist, and the outcome says so: `limiteNaCriacaoDeKit`.)
 *
 * The wait is kept in this tab's `sessionStorage` (`lerIncerto` /
 * `gravarIncerto`) and written AHEAD: a provisional wait is stored before the
 * request leaves and the answer replaces it, so a reload — or the page left and
 * re-opened — WHILE the request is in flight finds the conta still waiting
 * instead of an enabled "Converter". A blocked store keeps it for this page
 * only. What no browser lock covers — a second tab, a second operator, the CLI —
 * is the server-lease follow-up's (#1912).
 *
 * ## Which conta a link belongs to
 *
 * `vinculoShopeeEhDaConta` (`@delfrance/schemas`), the fold the stock and price
 * planners attribute a link with — so the two stored encodings of one conta ref
 * (`documents/integracao/X`, `integracao/X`) land in the SAME tab here exactly
 * as they do there.
 *
 * The contas query is BOUNDED (`MAX_CONTAS`, unordered) while the links are not
 * bounded by it, so a conta a link names that the query did not return is read
 * BY ID — one document lookup each, never a new query shape (root `CLAUDE.md`
 * rule 1) — and gets its real tab: name, `shop_id`, storefront link. Only a conta
 * whose document does NOT exist (or whose id no document can carry) gets
 * "Conta … (não encontrada)" ("carregando…" while its read is in flight): an
 * orphan is shown, never dropped, and never called missing when it is merely
 * past the bound (#1951 review).
 *
 * ## The two rules a non-persistent section needs
 *
 * The tab is NOT in `PRODUTO_PERSISTENT_SECTIONS` (it stages nothing in the
 * produto form and registers no flush — its drafts are saved by their own
 * button; see `ShopeeTab`), so `<Activity mode="hidden">` unmounts its effects
 * on every tab switch and re-runs them on return:
 *
 *  - **R1 — the spinner gates on `data === undefined`, never on `loading`.**
 *    `useSnapshot` keeps the last `data` while it re-listens (`loading: true`),
 *    so a re-show never unmounts `ContaTabs` — which would lose the selected
 *    conta — or the listing blocks.
 *  - **R2 — every piece of UI state lives HERE, keyed by link doc id**
 *    (`modelosAbertos`, `kitAbertos`, `desfechos`, the write in flight, the
 *    pause and the kit create being confirmed, the principal picked, the
 *    drafts being edited and their last sentence, the draft conflict, discard,
 *    second-listing and Publicar confirmations) or by conta (`incertos`), never inside
 *    a block: React keeps a hidden Activity's state, and one map at the top
 *    survives anything a child's remount could throw away — an in-flight
 *    handler's `setState` lands here normally.
 */

/**
 * How many Shopee contas the live query returns — the `/medidas` Shopee tab's
 * bound. A conta past it that HOLDS a listing here is still shown: it is read by
 * id (`lerContasPorId`). Only a conta past it with no listing gets no tab.
 */
const MAX_CONTAS = 50;

/**
 * How many listing links the tab reads for one produto. Not `MAX_CONTAS`: one
 * conta can hold several listings on one produto (a native kit beside the
 * ordinary listing it superseded, a recriar's old and new kit). The alert below
 * says so out loud when the cap is reached, rather than truncating quietly —
 * Mercado Livre's `MAX_LINKS` reasoning.
 */
const MAX_LINKS = MAX_CONTAS * 4;

/**
 * The tab of the links whose conta ref names no readable id. Firestore forbids
 * a document id of the `__…__` form, so no real conta can collide with it.
 */
const CHAVE_SEM_CONTA = '__sem_conta__';

/** Firestore reserves every `__…__` id, so no conta can carry one — and none is read. */
const ID_RESERVADO = /^__.*__$/;

/**
 * Can a document with this id exist at all? For a conta: if not, "não
 * encontrada" is the truth and nothing is read; for a variation group, no
 * `/variacoes/<id>` page is offered.
 */
function idDeDocumentoLegivel(id: string): boolean {
  return !naoDocId(id) && !ID_RESERVADO.test(id);
}

/** One `integracao` document as a tab — the same mapping for the query's rows and the by-id reads. */
function contaShopeeDoDoc(id: string, dados: Integracao): ContaShopee {
  return {
    id,
    // A soft-read hands over the RAW document when it does not parse.
    nome: textoPreenchido(dados.nome) ?? `Conta ${id}`,
    shopId: dados.shop_id,
    ativo: dados.ativo !== false,
    encontrada: true,
    carregando: false,
  };
}

/**
 * The contas the links name that the live query did NOT return, read BY ID —
 * one read of each document, no query. `null` = no SHOPEE conta has that id: the
 * SERVER says it does not exist, or it is another channel's `integracao` — the
 * query's own `tipo` filter, applied to the one document, so a by-id read never
 * counts a conta the query would not.
 *
 * No `catch`: a failed read (offline with nothing cached, a damaged cache, a permission change)
 * fails the whole lookup, and the tab shows the error instead of calling a conta
 * it could not read "não encontrada".
 */
async function lerContasPorId(
  db: Firestore,
  ids: readonly string[],
): Promise<ReadonlyMap<string, ContaShopee | null>> {
  const lidas = await Promise.all(
    ids.map(async (id) => {
      const dados = await lerDocConferido(integracaoCollection.docRef(db, {}, id));
      const ehShopee = dados !== null && dados.tipo === INTEGRACAO_TIPO.shopee;
      return [id, ehShopee ? contaShopeeDoDoc(id, dados) : null] as const;
    }),
  );
  return new Map(lidas);
}

/**
 * The contas the draft entries name whose document no row of `links` holds —
 * a LOCAL draft (nothing written yet), a notice of one discarded elsewhere —
 * sorted. No link names these contas, so the conta query alone gave them a
 * tab: one deleted in another tab would leave its draft unreachable.
 */
function contasDasEdicoesSemLink(
  edicoes: ReadonlyMap<string, EdicaoRascunhoShopee>,
  links: readonly VinculoShopee[] | undefined,
): string[] {
  if (links === undefined) return [];
  const listados = new Set(links.map((l) => l.id));
  const ids = new Set<string>();
  for (const [linkDocId, { contaId }] of edicoes) if (!listados.has(linkDocId)) ids.add(contaId);
  return [...ids].sort();
}

export interface ShopeeEditorProps {
  produtoId: string;
  db: Firestore;
  /** The produto form is read-only: every action button is disabled, every draft read-only. */
  disabled?: boolean;
  /**
   * Whether any listing draft of this produto holds unsaved work — reported on
   * every change and on every re-show, and NEVER reset by a cleanup (a hidden
   * Activity unmounts effects; a cleanup reporting `false` would disarm the
   * page's leave-guard while the typed draft is still there).
   */
  onDirtyChange?: (dirty: boolean) => void;
  /**
   * The produto PAGE holds unsaved edits the publish reads but the produto
   * form's `isDirty` cannot see (#1911 P11 review, KNOWN #9): an independent
   * variation price, a variation child staged (added, marked for deletion, or
   * a saved child's nome/SKU/options patched), a per-variation kit
   * composition staged in the Kit tab's grid (round 3: the publish derives a
   * kit model's stock from the STORED composition) — each flushed only by the
   * produto's own save. ORed into the «Publicar»
   * gate's `produtoSujo` beside the form's `isDirty`: the publish reads the
   * STORED children, so a draft published over them would silently miss them.
   * Never this tab's own drafts (a dirty draft is its own impediment, and
   * feeding the page's `shopeeDirty` back would read as "salve o produto").
   * Absent ⇔ `false`.
   */
  produtoSujoForaDoFormulario?: boolean;
}

/** The pause being confirmed: a pause stops a live sale, so it is asked first. */
interface AlvoDaPausa {
  readonly contaId: string;
  readonly linkDocId: string;
}

/** The second-listing confirmation being shown (D15). */
interface PedidoDeSegundoAnuncio {
  readonly contaId: string;
  readonly existentes: ExistentesNaContaShopee;
  /**
   * `null` — «Novo anúncio»: a LOCAL draft follows the confirmation. A link doc
   * id — the create the route refused with 409 `rascunhoContaJaTemAnuncio`,
   * re-sent with `confirmarSegundoAnuncio` on confirm.
   */
  readonly reenviar: string | null;
}

/** The discard being confirmed. */
interface DescarteAberto {
  readonly contaId: string;
  readonly linkDocId: string;
  readonly tipo: DescarteDoRascunhoShopee;
  /**
   * The HELD projection when «Descartar» was clicked — what the operator SAW,
   * sent as the discard's `base` (`null` for a local draft: nothing is sent).
   * Never re-read at confirm: a draft changed meanwhile is a 409, not a delete
   * of something unseen.
   */
  readonly projecao: CamposRascunhoShopee | null;
  /**
   * The discard a refusal row's Seller-Centre exit asked for (#1911 P11 —
   * `saidasDoProblemaShopee`'s `descartar-atestando`): the operator already
   * attested (the listing IS the attempt's), so the plain confirmation reads
   * {@link FRASE_CONFIRMAR_DESCARTE_ATESTADO_SHOPEE} — never «Nada foi
   * publicado» — shows `aviso` (what stays on Shopee) and the confirm sends
   * `confirmarCriacaoIncerta: true`. `null` for the block's own «Descartar».
   */
  readonly atestado: { readonly aviso: string | null } | null;
}

/**
 * A published listing's «Descartar alterações não enviadas» confirmation while
 * it is open — at most one (R2).
 */
interface DescarteDasEdicoesAberto {
  readonly contaId: string;
  readonly linkDocId: string;
  /**
   * The listing's `edicaoErpRevisao` when the confirmation OPENED — what the
   * operator SAW, and what the route compares (critique #6). Never re-read at
   * confirm: a newer edit saved meanwhile (another tab) would be discarded
   * unseen. A live revision that differs at confirm sends nothing.
   */
  readonly revisao: number;
}

/**
 * The confirmation closed with nothing sent: the listing changed while it was
 * open (another save moved its revision, a «Republicar» left nothing pending,
 * or it stopped being editable).
 */
export const FRASE_DESCARTE_EDICOES_ANUNCIO_MUDOU_SHOPEE =
  'O anúncio mudou enquanto a confirmação estava aberta: nada foi descartado. Confira as ' +
  'alterações e tente de novo.';

/** A draft's «Publicar» confirmation while it is open — at most one (R2). */
interface PublicacaoAberta {
  readonly linkDocId: string;
  readonly confirmacao: ConfirmacaoDePublicacaoShopee;
}

/**
 * One draft block — or (PR3) one PUBLISHED listing's edit block, its
 * `bloco.alvo` saying which — as this render decides it.
 */
interface BlocoDoEditor {
  readonly contaId: string;
  /** The stored document, or `null` for a local draft. */
  readonly link: Record<string, unknown> | null;
  readonly podeEditar: boolean;
  /** The operator may discard it — also on a tab whose conta document is gone (`decidirBloco`). */
  readonly permiteDescarte: boolean;
  readonly bloco: BlocoRascunhoShopee;
}

/**
 * The writes a draft block starts — its two draft writes and its «Publicar»:
 * `emVoo` naming one of these on a DRAFT's link is that block's spinner (a
 * draft has no action row, so `'publicar'` there is never a republish).
 */
function ehAcaoDoBlocoRascunho(acao: AcaoDoAnuncioShopee): acao is AcaoDoBlocoRascunhoShopee {
  return acao === 'salvar-rascunho' || acao === 'descartar-rascunho' || acao === 'publicar';
}

/**
 * Where the produto's STORED variation group is fixed — `/variacoes/<id>` when
 * `grupoDeVariacoesUid` names exactly ONE readable group (a refusal row names
 * no group, so with two the page cannot pick one), else `null`: the row then
 * keeps its sentence, which names the group, and gets no button.
 */
function destinoDasVariacoes(grupoDeVariacoesUid: unknown): string | null {
  if (!Array.isArray(grupoDeVariacoesUid)) return null;
  const ids = new Set<string>();
  for (const bruto of grupoDeVariacoesUid) {
    const id = idDoRef(bruto);
    if (id !== null && idDeDocumentoLegivel(id)) ids.add(id);
  }
  const [unico] = ids;
  return ids.size === 1 && unico !== undefined ? `/variacoes/${unico}` : null;
}

/** One conta's category — the key of its bands read and of its attribute tree read (the SAME request set). */
function chaveDaCategoria(contaId: string, categoryId: number): string {
  return `${contaId}/${String(categoryId)}`;
}

/** Whether a category read failed, and its re-read — the bands' and the tree's ONE rule. */
interface FalhaDaConsultaShopee {
  /** `descreverFalhaShopee`'s sentence of a FAILED read (never a pending one), else `null`. */
  readonly falha: string | null;
  readonly relendo: boolean;
  readonly lerDeNovo: () => void;
}

/**
 * A category read's {@link FalhaDaConsultaShopee}: FAILED with nothing to show
 * — never while pending, so a failed read is never left reading as "still
 * loading" (review R7-roundtrip#3); and its own refetch, since
 * `shopeeQueryRetry` never repeats a 502 and the app never refetches on focus
 * (without it only a reload would ask again).
 */
function falhaDaConsultaShopee(q: UseQueryResult<unknown> | undefined): FalhaDaConsultaShopee {
  return {
    falha:
      q !== undefined && q.isError && q.data === undefined
        ? descreverFalhaShopee(q.error, { desconhecido: '' }).mensagem
        : null,
    relendo: q?.isFetching === true,
    lerDeNovo: () => {
      void q?.refetch();
    },
  };
}

/** One category's bands read: the slice, and — only when the read FAILED with nothing to show — why. */
interface LeituraDosLimitesShopee extends FalhaDaConsultaShopee {
  readonly limites: RascunhoShopeeProps['limites'];
}

/** One category's attribute tree read (#1911 P13): the answer, and — only when the read FAILED with nothing to show — why. */
interface LeituraDaArvoreShopee extends FalhaDaConsultaShopee {
  readonly resposta: RespostaAtributosShopee | null;
}

/**
 * The tree an answer stands for: a NON-LEAF category's is the complete EMPTY
 * one (apps/shopee answers it empty, and the listing assembly refuses a
 * non-leaf on its own — P10's posture), never `null`: `null` is a tree NOT
 * READ, which holds «Publicar» (`atributos-desconhecidos`).
 */
function arvoreDaRespostaShopee(resposta: RespostaAtributosShopee): ArvoreAtributosShopee {
  return resposta.leaf
    ? { atributos: resposta.atributos, truncated: resposta.truncated }
    : { atributos: [], truncated: false };
}

/**
 * «Publicar» waits on the category's bands and their read FAILED (review
 * R7-roundtrip#3 / R8-copy#9): what the button says instead of the pending
 * «Publicar fica disponível quando os limites … forem lidos», which nothing
 * would make true. `causa` is `descreverFalhaShopee`'s sentence (it names its
 * own exit — wait, reconnect, pick another category); terminal text is never
 * printed.
 */
export function fraseDosLimitesNaoLidosShopee(causa: string): string {
  const base =
    'Publicar fica indisponível: os limites de título e descrição da categoria não puderam ser ' +
    'lidos da Shopee.';
  const texto = causa.trim();
  return texto === '' || ehFraseDeTerminal(texto) ? base : `${base} ${texto}`;
}

/**
 * «Publicar» waits on the stored produto description (the pendências read it)
 * and its listener FAILED — a listener re-subscribes only when the page does.
 */
export const FRASE_DESCRICAO_DO_PRODUTO_NAO_LIDA_SHOPEE =
  'Publicar fica indisponível: a descrição salva do produto (aba Descrição) não pôde ser lida — ' +
  'recarregue a página.';

/** The stored description exists, but this browser's damaged cache reports it as missing: a reload does not help. */
export const FRASE_DESCRICAO_DO_PRODUTO_FORA_DO_CACHE_SHOPEE =
  'Publicar fica indisponível: a descrição do produto está salva, mas o cache deste navegador ' +
  'está desatualizado e não a mostra. Não a escreva de novo: use «Limpar cache» → «Limpeza ' +
  'completa», no menu lateral.';

/**
 * An uncertain kit create as this page holds it: the stored wait and body, plus
 * Shopee's refusal sentence when the 202 carried one (never stored — a reload
 * keeps the wait, not the sentence).
 */
type IncertoNaPagina = IncertoKitShopee & { readonly fraseShopee: string | null };

/** A token refresh that could not reach the network: nothing was sent, and a retry is safe. */
export const FRASE_SESSAO_SEM_CONEXAO_SHOPEE =
  'Sem conexão para renovar a sessão — nada foi enviado. Confira a conexão e tente de novo.';

/** Any other token-refresh failure: nothing was sent, and only signing in again helps. */
export const FRASE_SESSAO_NAO_RENOVADA_SHOPEE =
  'A sessão não pôde ser renovada — nada foi enviado. Entre novamente para continuar.';

/**
 * A failed ID-token refresh (`getAuthToken()`, awaited BEFORE any request
 * leaves) worded for the operator. The SDK's own message is English and
 * developer-shaped (`Firebase: Error (auth/network-request-failed).`), so it
 * is never shown: the code picks one of two pt-BR sentences — a network
 * failure can be retried, any other code (an expired or revoked session, a
 * disabled user) needs a new sign-in. Both say nothing was sent, which holds:
 * the refresh precedes the request.
 */
export function fraseDaSessaoShopee(err: FirebaseError): string {
  return err.code === 'auth/network-request-failed'
    ? FRASE_SESSAO_SEM_CONEXAO_SHOPEE
    : FRASE_SESSAO_NAO_RENOVADA_SHOPEE;
}

/**
 * The discard confirmation a refusal row's «É o anúncio da tentativa» exit
 * opens (`saidasDoProblemaShopee`'s `descartar-atestando`, review R8-copy#1):
 * the operator has just attested that the attempt's listing EXISTS and is the
 * one already linked in the ERP — so never the plain `livre` sentence
 * («Nada foi publicado na Shopee»), its opposite. True in both shapes that
 * offer the exit — every candidate linked, or one linked beside an unlinked
 * one, whose warning (the exit's `aviso`) follows it. A row with NO linked
 * candidate (the §I1 refusal of a create that found a free listing) offers no
 * such exit (`saidasDoProblemaShopee`, review round 2): there «vinculado no
 * ERP» would be false, and the block's own Descartar keeps its three-case
 * dialog. The discard route reads only the link, so nothing on Shopee changes.
 */
export const FRASE_CONFIRMAR_DESCARTE_ATESTADO_SHOPEE =
  'O rascunho será excluído. O anúncio da tentativa continua na Shopee, vinculado no ERP — o ' +
  'descarte não o altera.';

/**
 * Why a VIRTUAL kit's conta shows no «Novo anúncio» (#2168), when the conta
 * offers the native kit's first create (#1912): the button beside it.
 */
export const MOTIVO_KIT_VIRTUAL_COM_PRIMEIRO_KIT_SHOPEE =
  'Este produto é um kit virtual: na Shopee ele é publicado como kit nativo — use «Publicar ' +
  'como kit nativo».';

/** The same, when the conta already holds a listing of it (no first create to offer). */
export const MOTIVO_KIT_VIRTUAL_SHOPEE =
  'Este produto é um kit virtual: na Shopee ele é publicado como kit nativo, não como um ' +
  'anúncio comum.';

/** A link that is not (or no longer) this conta's — the 404s of publish and re-verify. */
const MENSAGEM_VINCULO_FORA_DA_CONTA =
  'Este vínculo não pertence mais a esta conta — a lista foi atualizada.';

/** Which kit create arm a publish input is, or `null` for any other publish. */
function armaDoPedido(pedido: PublicarShopeeInput | undefined): ArmaKitShopee | null {
  if (pedido?.criarKitNativo === true) return 'criar';
  if (pedido?.recriar === true) return 'recriar';
  if (pedido?.converterEmKit === true) return 'converter';
  return null;
}

/**
 * #1912: a first native-kit create refused because the conta now holds a live
 * listing — often the very kit an earlier, uncertain attempt created and
 * linked. Nothing was sent.
 */
export const FRASE_KIT_VINCULOS_MUDARAM_SHOPEE =
  'Este produto já tem um anúncio ativo nesta conta — pode ser o kit criado pela tentativa ' +
  'anterior. Nada foi enviado: confira o bloco do anúncio nesta aba.';

/**
 * A failed action, worded for the operator. The publish 422s keep their rows
 * (each with its `acao`) and, after a kit create arm, which arm on which link
 * was refused; the link-addressing codes get the tab's own sentence;
 * everything else is `descreverFalhaShopee`, the channel's one ladder.
 */
function desfechoDaFalha(
  err: ShopeeClientHttpError | ShopeeClientNetworkError,
  pedido: PublicarShopeeInput | undefined,
): DesfechoAcaoShopee {
  if (err instanceof ShopeeClientHttpError) {
    const { code, detalhes } = err;
    if (
      code === CODIGO_FALHA_SHOPEE.publicacaoBloqueada ||
      code === CODIGO_FALHA_SHOPEE.publicacaoRecusada
    ) {
      const arma = armaDoPedido(pedido);
      return {
        tipo: 'recusado',
        // The ERP's own 422 — never "before any Shopee write": the model leg
        // refuses on an update AFTER `update_item` (review R7-roundtrip#0).
        bloqueadaPeloErp: code === CODIGO_FALHA_SHOPEE.publicacaoBloqueada,
        recusadaPelaShopee: detalhes.recusadaPelaShopee,
        // An attested publish's look-up rows answer a CHANGED situation (§I1).
        respondeAtestacao: pedido?.confirmarCriacaoIncerta === true,
        etapa: detalhes.etapa,
        problemas: detalhes.problemas ?? [],
        mensagem: err.message,
        // A first create (#1912) names no link: its `informar-principal` row
        // re-opens the conta's confirmation.
        pedidoKit: arma === null ? null : { arma, linkDocId: pedido?.linkDocId ?? null },
      };
    }
    if (code === CODIGO_FALHA_SHOPEE.kitCriacaoVinculosMudaram) {
      return { tipo: 'falha', mensagem: FRASE_KIT_VINCULOS_MUDARAM_SHOPEE };
    }
    if (
      code === CODIGO_FALHA_SHOPEE.anuncioNaoEncontrado ||
      code === CODIGO_FALHA_SHOPEE.anuncioSemVinculo
    ) {
      return { tipo: 'falha', mensagem: MENSAGEM_VINCULO_FORA_DA_CONTA };
    }
    if (code === CODIGO_FALHA_SHOPEE.anuncioNaoPublicado) {
      return { tipo: 'falha', mensagem: 'Este vínculo ainda não foi publicado na Shopee.' };
    }
    if (code === CODIGO_FALHA_SHOPEE.contaPausada) {
      const ms = detalhes.pausadoAte === null ? null : parseIsoToMillis(detalhes.pausadoAte);
      const ate = ms === null ? null : formatarInstanteShopee(ms);
      return {
        tipo: 'falha',
        mensagem:
          'A cota diária da Shopee desta conta se esgotou' +
          (ate === null ? '.' : ` — até ${ate}.`),
      };
    }
  }
  // Definite, but NOT "nothing ran": the limited call may follow a successful
  // `add_kit_item` (`limiteNaCriacaoDeKit`).
  if (armaDoPedido(pedido) !== null && limiteNaCriacaoDeKit(err)) {
    return { tipo: 'falha', mensagem: FRASE_LIMITE_NA_CRIACAO_DE_KIT };
  }
  return {
    tipo: 'falha',
    mensagem: descreverFalhaShopee(err, { desconhecido: 'Falha ao falar com a Shopee.' }).mensagem,
  };
}

/**
 * The tab's editor — read with the SURROUNDING produto form's `isDirty`, which
 * a draft's «Publicar» is gated on: the route publishes the STORED produto
 * (weight, photos, SKU, price, stock, the Descrição tab's text — every one of
 * them a field of that form, `extraData` / `estoques` / `impostos` included as
 * its transient fields), so unsaved produto edits would silently not be
 * published (K2-7). Read through the form context, as `MercadoLivreEditor`'s
 * `OuterFormDirty` does — the page threads nothing — and `false` outside one
 * (component tests).
 *
 * Two components because hooks cannot be called conditionally and
 * `useFormState` needs a control: `useFormContext` is TYPED non-null but
 * returns `null` outside a provider. Subscribing through `useFormState` — not
 * reading `form.formState` — is what re-renders this when the produto form
 * turns dirty or clean. Inside the page the provider is always there, so the
 * tree under it never changes shape (the editor's state is never remounted).
 *
 * The form's `isDirty` is not every unsaved produto edit: the page threads
 * the ones that live OUTSIDE it (`produtoSujoForaDoFormulario` — staged
 * variation prices and children, and the Kit tab's staged per-variation
 * compositions, KNOWN #9), ORed in here, never instead.
 */
export function ShopeeEditor(props: ShopeeEditorProps) {
  const form = useFormContext();
  // `useFormContext` answers `null` outside a provider, whatever its type says.
  const control = form?.control;
  const sujoForaDoFormulario = props.produtoSujoForaDoFormulario === true;
  if (!control) return <EditorShopee {...props} produtoSujo={sujoForaDoFormulario} />;
  return (
    <FormularioDoProdutoSujo control={control}>
      {(sujo) => <EditorShopee {...props} produtoSujo={sujo || sujoForaDoFormulario} />}
    </FormularioDoProdutoSujo>
  );
}

function FormularioDoProdutoSujo({
  control,
  children,
}: {
  control: NonNullable<ReturnType<typeof useFormContext>>['control'];
  children: (sujo: boolean) => ReactNode;
}) {
  const { isDirty } = useFormState({ control });
  return <>{children(isDirty)}</>;
}

function EditorShopee({
  produtoId,
  db,
  disabled,
  onDirtyChange,
  produtoSujo,
}: ShopeeEditorProps & { readonly produtoSujo: boolean }) {
  // `integracao` is integracao.read-protected while the links follow the
  // produto's permissions, so the contas query is gated on the bit — without
  // it Firestore would answer a raw permission-denied. `loading` first: the
  // hook answers `allowed: false` while the claims resolve.
  const { allowed: canRead, loading: permLoading } = usePermission(PERM.integracao.read);

  // Memoised: `docRef()` returns a fresh object per call, and `useDocSnapshot`
  // re-subscribes on ref identity. The page already listens to this document,
  // so the SDK serves both from one watch.
  const produtoDocRef = useMemo(() => produtoCollection.docRef(db, {}, produtoId), [db, produtoId]);
  const produtoSnap = useDocSnapshot(produtoDocRef);
  const produto = produtoSnap.data?.data;
  // A variation child carries no listing of its own — its MODEL lives on the
  // parent's listing — so the tab sends the operator there and reads nothing.
  // ⚠️ "Child" is the publish dispatcher's test (`publicarShopee.ts`: any
  // non-empty string), NOT a trim: the tab's Republicar reaches that gate, so a
  // whitespace-only `paiId` the dispatcher refuses as `produto-e-filho` must
  // not be offered as a root here either. `''` is a root for every rule.
  const paiBruto: unknown = produto?.paiId;
  const paiId = typeof paiBruto === 'string' && paiBruto !== '' ? paiBruto : null;
  const ehRaiz = produtoSnap.data !== undefined && paiId === null;

  // #2358: a kit's weight and box are COMPUTED from its components, so a
  // parcel refusal (`weight` / `dimension` / the `logistic_info` weight
  // fallback) must route to «Kit», never to the measure fields the kit's
  // form hides. The produto's own recipe answers that alone; a FAMILY whose
  // recipes live on the variations needs its children — and so does ANY root
  // without a recipe of its own, `ehKit` or not: a kit-variation child carries
  // its recipe under an unreliable `ehKit`, and a plain root over such
  // children ships their COMPUTED parcel just the same. The read is the same
  // `paiId ==` query the produto page (`editar/page.tsx`) already listens to
  // for every produto, so the SDK serves both from one watch — no extra read.
  const produtoParaKit = useMemo(
    () => (produto ? produtoParaDimensoesArmazenado(produto) : null),
    [produto],
  );
  const precisaDosFilhosParaKit = ehRaiz && !temComposicaoDeKit(produtoParaKit);
  const filhosDoKitQuery = useMemo(
    () =>
      precisaDosFilhosParaKit
        ? buildQuery(produtoCollection.ref(db, {}), [whereEqual('paiId', produtoId)])
        : null,
    [db, produtoId, precisaDosFilhosParaKit],
  );
  const filhosDoKitSnap = useSnapshot(filhosDoKitQuery);
  const composicaoDeKit = useMemo(
    () =>
      composicaoDeKitDaFamiliaShopee(
        produtoParaKit,
        (filhosDoKitSnap.data ?? []).map((f) => produtoParaDimensoesArmazenado(f.data)),
      ),
    [produtoParaKit, filhosDoKitSnap.data],
  );

  const contasQuery = useMemo(
    () =>
      canRead
        ? buildQuery(integracaoCollection.ref(db, {}), [
            whereEqual('tipo', INTEGRACAO_TIPO.shopee),
            limit(MAX_CONTAS),
          ])
        : null,
    [db, canRead],
  );
  const contasSnap = useSnapshot(contasQuery);

  // Gated on the same bit: without the contas there is no tab to hold a link.
  const linksQuery = useMemo(
    () =>
      ehRaiz && canRead
        ? buildQuery(produtoShopeeLinkCollection.ref(db, { produtoId }), [limit(MAX_LINKS)])
        : null,
    [db, produtoId, ehRaiz, canRead],
  );
  const linksSnap = useSnapshot(linksQuery);

  // R2: the drafts being edited (#1911 P10), by link doc id — declared here:
  // the conta lookup below reads the contas they name.
  const [edicoes, setEdicoes] = useState<ReadonlyMap<string, EdicaoRascunhoShopee>>(
    () => new Map(),
  );
  // As ONE key, so a keystroke rebuilds neither the lookup nor the tabs.
  const chaveDasContasSemLink = contasDasEdicoesSemLink(edicoes, linksSnap.data).join('/');
  const contasSemLink = useMemo(
    () => (chaveDasContasSemLink === '' ? [] : chaveDasContasSemLink.split('/')),
    [chaveDasContasSemLink],
  );

  // The conta ids the links name that the bounded contas query did not return —
  // sorted, so the lookup's key is the SET. Read only once both snapshots are in.
  const contasDaPagina = contasSnap.data;
  const vinculosLidos = linksSnap.data;
  const contaIdsFora = useMemo<readonly string[]>(() => {
    if (contasDaPagina === undefined || vinculosLidos === undefined) return [];
    const naPagina = new Set(contasDaPagina.map((c) => c.id));
    const ids = new Set<string>();
    for (const l of vinculosLidos) {
      const id = idDoRef(l.data.contaProdutoShopeeOuterRef);
      if (id !== null && !naPagina.has(id) && idDeDocumentoLegivel(id)) ids.add(id);
    }
    // …and the contas of the drafts no link holds. Each came from a conta
    // document (a draft is authored only on a found conta), so it is an id a
    // document can carry.
    for (const id of contasSemLink) if (!naPagina.has(id)) ids.add(id);
    return [...ids].sort();
  }, [contasDaPagina, vinculosLidos, contasSemLink]);
  const contasForaQuery = useQuery({
    queryKey: ['shopee-contas-por-id', contaIdsFora],
    queryFn: contaIdsFora.length === 0 ? skipToken : () => lerContasPorId(db, contaIdsFora),
    // A new id arriving while the tab is open changes the key: the contas already
    // read keep their names (and tab places) while the new set is read, and only
    // the new id reads "carregando…".
    placeholderData: keepPreviousData,
  });
  const contasFora = contasForaQuery.data;

  // The produto's tabela de medidas: each listing block says which Shopee
  // template entry it holds for that listing's conta and category. The ref is
  // resolved by `lerRefTabelaDeMedidas` — the rule the Shopee publish resolves
  // it with — so a ref into another collection reads NOTHING here, as it reads
  // nothing there. Memoised for the reason `produtoDocRef` is.
  const tabelaModaUid: unknown = produto?.tabelaDeMedidasModaUid;
  const refTabela = useMemo(() => lerRefTabelaDeMedidas(tabelaModaUid), [tabelaModaUid]);
  const tabelaDocId = refTabela.tipo === 'tabela' ? refTabela.id : null;
  const tabelaDocRef = useMemo(
    () =>
      ehRaiz && tabelaDocId !== null ? tabelaDeMedidasCollection.docRef(db, {}, tabelaDocId) : null,
    [db, ehRaiz, tabelaDocId],
  );
  const tabelaSnap = useDocSnapshot(tabelaDocRef);
  const presencaDaTabela = useRecordPresence(tabelaSnap, tabelaDocRef);
  const tabelaMedidas = useMemo<TabelaMedidasDoProduto>(() => {
    if (refTabela.tipo === 'sem-tabela') return { estado: 'sem-tabela' };
    if (refTabela.tipo === 'ref-invalida') return { estado: 'ref-invalida', ref: refTabela.ref };
    if (tabelaSnap.data != null) {
      return {
        estado: 'tabela',
        id: refTabela.id,
        nome: tabelaSnap.data.data.nome,
        entradasShopee: tabelaSnap.data.data.tabelasMedidasShopee,
      };
    }
    if (presencaDaTabela === 'unanswered' || presencaDaTabela === 'outdated') {
      return {
        estado: 'nao-conferida',
        id: refTabela.id,
        existe: presencaDaTabela === 'outdated',
      };
    }
    return tabelaSnap.data === null && presencaDaTabela === 'missing'
      ? { estado: 'ausente', id: refTabela.id }
      : { estado: 'carregando' };
  }, [refTabela, tabelaSnap.data, presencaDaTabela]);

  // R2: which listings have their "Variações" open, by link doc id.
  const [modelosAbertos, setModelosAbertos] = useState<ReadonlySet<string>>(() => new Set());
  const alternarModelos = useCallback((linkDocId: string) => {
    setModelosAbertos((prev) => {
      const next = new Set(prev);
      if (next.has(linkDocId)) next.delete(linkDocId);
      else next.add(linkDocId);
      return next;
    });
  }, []);

  // The instant the stock skip set is read against (`pularPorRecusaAnterior`
  // takes its clock as a parameter). Fixed when the editor mounts: a skip whose
  // time half expires while the tab is open reads as armed until the next
  // open, which is the cheap direction for a notice. ⚠️ NEVER the draft's
  // publish reading's clock: that one must move (`relogioRascunho`).
  const [agoraMs] = useState(() => Date.now());

  // ---- The actions (PR 7). Every route below is `integracao.write`. --------
  const { allowed: podeEscrever, loading: escritaCarregando } = usePermission(
    PERM.integracao.write,
  );
  const client = useShopeeClient();
  const queryClient = useQueryClient();
  // R2: the write in flight, each link's last outcome and the pause being
  // confirmed — all here, never inside a block.
  const [emVoo, setEmVoo] = useState<AcoesShopee['emVoo']>(null);
  const [desfechos, setDesfechos] = useState<ReadonlyMap<string, DesfechoAcaoShopee>>(
    () => new Map(),
  );
  const [alvoDaPausa, setAlvoDaPausa] = useState<AlvoDaPausa | null>(null);
  const [recriacaoPendente, setRecriacaoPendente] = useState<RecriacaoPendenteShopee | null>(null);
  /**
   * THE single-flight lock: set synchronously before the first `await`, so a
   * second click that lands before React re-renders (both handlers reading the
   * same stale `emVoo`) finds it held. `emVoo` only paints the buttons.
   */
  const travaRef = useRef(false);

  const registrarDesfecho = useCallback((linkDocId: string, d: DesfechoAcaoShopee | null) => {
    setDesfechos((prev) => {
      const next = new Map(prev);
      if (d === null) next.delete(linkDocId);
      else next.set(linkDocId, d);
      return next;
    });
  }, []);

  /**
   * Run ONE write on ONE link: take the lock (a write already in flight from
   * this tab makes this a no-op), clear the link's last outcome, record what
   * came back. A failure is narrowed by the client's two classes and becomes
   * the link's outcome — a refused kit create remembering its `pedido`; so does
   * a `FirebaseError` (below); anything else is not ours and rethrows (root
   * rule 6).
   */
  async function executar(
    linkDocId: string,
    acao: AcaoDoAnuncioShopee,
    tarefa: (c: ShopeeClient) => Promise<DesfechoAcaoShopee | null>,
    pedido?: PublicarShopeeInput,
  ) {
    if (client === null || travaRef.current) return;
    travaRef.current = true;
    setEmVoo({ linkDocId, acao });
    registrarDesfecho(linkDocId, null);
    try {
      registrarDesfecho(linkDocId, await tarefa(client));
    } catch (err) {
      if (err instanceof ShopeeClientHttpError || err instanceof ShopeeClientNetworkError) {
        registrarDesfecho(linkDocId, desfechoDaFalha(err, pedido));
        return;
      }
      // ⚠️ A failed ID-token refresh: `getAuthToken()` is awaited OUTSIDE the
      // client's try (`client.ts`), so it is none of the client's classes, and
      // rethrown from these `void`-ed handlers it would end a confirmed pause in
      // silence. Nothing was sent, so it is a definite answer — never uncertain
      // — worded in pt-BR by its code (`fraseDaSessaoShopee`), never the SDK's
      // English `err.message`: every arm that lands here (pause / reactivate,
      // re-verify, republish, the kit arms, a draft's Publicar) reads the same
      // sentence the draft writes' `falhaDeSessao` does (#1911 review G1).
      if (err instanceof FirebaseError) {
        registrarDesfecho(linkDocId, { tipo: 'falha', mensagem: fraseDaSessaoShopee(err) });
        return;
      }
      throw err;
    } finally {
      travaRef.current = false;
      setEmVoo(null);
    }
  }

  /**
   * Re-read what a publish can change: each listing's models (the prefix of
   * every key) and the produto editor's live-native-kit notice.
   */
  function invalidarModelos() {
    void queryClient.invalidateQueries({ queryKey: ['shopee-modelos', produtoId] });
    void queryClient.invalidateQueries({ queryKey: ['shopee-kit-nativo'] });
  }

  /**
   * Pause or reactivate ONE listing — the link is NAMED, so a produto holding
   * several listings on the conta moves only this one. 200 even when Shopee
   * refused it: the run's own per-listing sentence becomes the outcome.
   */
  function definirStatus(contaId: string, linkDocId: string, acao: AcaoStatusAnuncio) {
    void executar(linkDocId, acao, async (c) => ({
      tipo: 'status',
      resposta: await c.definirStatusAnuncios({
        integracaoId: contaId,
        produtoIds: [produtoId],
        acao,
        linkDocId,
      }),
    }));
  }

  /** Re-read ONE listing from Shopee. The toast says what the ERP did; the snapshot repaints the rest. */
  function reverificar(contaId: string, linkDocId: string) {
    void executar(linkDocId, 'reverificar', async (c) => {
      const resposta = await c.reverificarAnuncio({ integracaoId: contaId, produtoId, linkDocId });
      const resumo = resumoDaReverificacaoShopee(resposta);
      notifications.show({ color: resumo.cor, title: resumo.titulo, message: resumo.mensagem });
      invalidarModelos();
      return null;
    });
  }

  /**
   * Republish an EXISTING link, named — with no kit option, ever: a plain
   * republish never reaches a create arm, so the uncertain-create rules do not
   * apply to it.
   *
   * Re-checked at the click (PR3): a published listing whose form holds
   * UNSAVED changes is not republished — the republish sends the STORED copy,
   * so the typed text would silently not go (the button is disabled too; a
   * handler re-checks its gate, as every other one here does). Saved and
   * awaiting its echo is fine: the server already holds the edit.
   *
   * A republish that would RE-CREATE the listing's variations comes back asking
   * ({@link ShopeeRecriacaoPendenteError}): no outcome, the confirmation opens.
   */
  function republicar(contaId: string, linkDocId: string) {
    enviarRepublicacao(contaId, linkDocId, {});
  }

  function enviarRepublicacao(
    contaId: string,
    linkDocId: string,
    confirmacao: Pick<PublicarShopeeInput, 'confirmarRecriarVariacoes' | 'baixarPreco'>,
  ) {
    const edicao = efetivas.get(linkDocId);
    if (edicao !== undefined && edicaoRascunhoShopeeSuja(edicao)) {
      // A step button of a refusal row can reach this while the form is
      // dirty; it is never a silent no-op.
      notifications.show({ color: 'orange', message: FRASE_FORMULARIO_SUJO_BLOQUEIA_ACOES_SHOPEE });
      return;
    }
    void executar(linkDocId, 'publicar', async (c) => {
      try {
        const resposta = await c.publicar({
          integracaoId: contaId,
          produtoId,
          linkDocId,
          ...confirmacao,
        });
        invalidarModelos();
        // A live link's republish: never a draft's (that is `enviarPublicacao`).
        return { tipo: 'publicado', resposta, pedidoRascunho: null };
      } catch (err) {
        if (!(err instanceof ShopeeRecriacaoPendenteError)) throw err;
        setRecriacaoPendente({ contaId, linkDocId, resumo: err.resumo });
        return null;
      }
    });
  }

  function confirmarRecriacao(baixarPreco: boolean) {
    if (recriacaoPendente === null) return;
    const { contaId, linkDocId, resumo } = recriacaoPendente;
    setRecriacaoPendente(null);
    enviarRepublicacao(contaId, linkDocId, {
      confirmarRecriarVariacoes: resumo.assinatura,
      ...(baixarPreco ? { baixarPreco } : {}),
    });
  }

  // ---- The native kit (PR 8): recriar / converter, and an uncertain create. --
  // R2: which kit sections show their composition, the create being confirmed
  // and the principal picked for each link.
  const [kitAbertos, setKitAbertos] = useState<ReadonlySet<string>>(() => new Set());
  const alternarKit = useCallback((linkDocId: string) => {
    setKitAbertos((prev) => {
      const next = new Set(prev);
      if (next.has(linkDocId)) next.delete(linkDocId);
      else next.add(linkDocId);
      return next;
    });
  }, []);
  const [alvoDoKit, setAlvoDoKit] = useState<AlvoDoKitShopee | null>(null);
  // Keyed by the link — or, for a first create (#1912), by the conta's key.
  const [principais, setPrincipais] = useState<ReadonlyMap<string, string | null>>(() => new Map());
  /** «Criar pausado» of the first-create confirmation (#1912) — reset on every opening. */
  const [kitPausado, setKitPausado] = useState(false);
  // The recipe the confirmation previews — read only while it is open.
  const receitaDoKit = useReceitaKitShopee({ db, produtoId, enabled: alvoDoKit !== null });

  /**
   * R2, by conta: the uncertain kit create THIS page recorded — `null` once it
   * was answered here. A conta this page has not touched reads the tab's store
   * instead ({@link armazenados}), which is what a reload finds.
   */
  const [incertos, setIncertos] = useState<ReadonlyMap<string, IncertoNaPagina | null>>(
    () => new Map(),
  );
  // Read on EVERY render (one `getItem` per conta), never memoised: another
  // instance of this editor in the same browser tab — the page left and
  // re-opened while a kit create was in flight — writes the same keys when ITS
  // answer lands, and this one must see that on its next render (the wait
  // timer below re-renders it, at the latest, when the stored `ate` ends).
  const armazenados = new Map(
    (contasSnap.data ?? []).map((c) => [c.id, lerIncerto(c.id, produtoId)] as const),
  );
  function incertoGuardado(contaId: string): IncertoNaPagina | null {
    if (incertos.has(contaId)) return incertos.get(contaId) ?? null;
    const lido = armazenados.get(contaId) ?? null;
    return lido === null ? null : { ...lido, fraseShopee: null };
  }

  // The clock an uncertain create's wait is read against. It ticks ONCE, when
  // the earliest pending wait ends — nothing re-renders every second.
  const [relogio, setRelogio] = useState(() => Date.now());
  const ates: number[] = [];
  for (const [contaId, lido] of armazenados) {
    if (!incertos.has(contaId) && lido !== null) ates.push(lido.ate);
  }
  for (const i of incertos.values()) if (i !== null) ates.push(i.ate);
  const pendentes = ates.filter((ate) => ate > relogio);
  const proximoFim = pendentes.length === 0 ? null : Math.min(...pendentes);
  useEffect(() => {
    if (proximoFim === null) return;
    // ⚠️ `Math.max`: the timer runs on a monotonic clock and `Date.now()` is the
    // wall clock, which can be slewed back during the wait. A tick that landed
    // BEFORE the deadline it was armed for would leave `proximoFim` unchanged —
    // and with it this effect, so nothing would ever tick again.
    const espera = setTimeout(
      () => setRelogio(Math.max(Date.now(), proximoFim)),
      Math.max(0, proximoFim - Date.now()),
    );
    return () => clearTimeout(espera);
  }, [proximoFim]);

  function marcarIncerto(contaId: string, incerto: IncertoKitShopee, fraseShopee: string | null) {
    // A store that refuses it (blocked, full) leaves the wait in memory: it still
    // holds for this page — only a reload loses it.
    gravarIncerto(contaId, produtoId, incerto);
    setIncertos((prev) => new Map(prev).set(contaId, { ...incerto, fraseShopee }));
  }
  function limparIncerto(contaId: string) {
    gravarIncerto(contaId, produtoId, null);
    setIncertos((prev) => new Map(prev).set(contaId, null));
  }

  /**
   * Send ONE native-kit create — the confirmation's and "Repetir"'s — under the
   * lock. It ends in exactly one of three ways:
   *
   *  - UNCERTAIN (the 202, or a failure `criacaoDeKitIncerta` cannot rule out):
   *    the conta waits, the body is kept for the identical re-send, and no
   *    "falhou" is ever shown — the kit may exist;
   *  - a definite refusal: the link's outcome, as any other failure (a refused
   *    create also answers an earlier uncertainty — the server read the shop);
   *  - the 200: the link's outcome, and the uncertainty is over.
   */
  function enviarKit(contaId: string, corpo: PublicarShopeeInput) {
    const arma = armaDoPedido(corpo);
    // A first create (#1912) names no link: its outcome and spinner live under
    // the conta's key. recriar / converter always name theirs.
    const linkDocId =
      corpo.linkDocId ?? (arma === 'criar' ? chaveDaContaShopee(contaId) : undefined);
    if (arma === null || linkDocId === undefined) return;
    // What the conta reads NOW — what a send that never left restores.
    const anterior = incertoGuardado(contaId);
    void executar(
      linkDocId,
      arma,
      async (c) => {
        // ⚠️ WRITE AHEAD (rule 7): the provisional wait reaches the store BEFORE
        // the request leaves — the lock is a ref and dies with this instance, and
        // `publicar` takes no signal, so a reload mid-flight leaves the server
        // running. Every answer below replaces it. This page keeps reading
        // `anterior` (its own state wins over the store): its spinner, not the
        // uncertain alert, says a create is in flight.
        setIncertos((prev) => new Map(prev).set(contaId, anterior));
        gravarIncerto(contaId, produtoId, {
          ate: Date.now() + esperaDoKitIncerto(undefined),
          corpo,
        });
        let resposta: Awaited<ReturnType<ShopeeClient['publicar']>>;
        try {
          resposta = await c.publicar(corpo);
        } catch (err) {
          // #1912: another run (a second tab, another operator, the CLI) holds
          // this kit's create lease — or an earlier uncertain create's hold is
          // still running. NOTHING was sent, but a kit may be on its way: the
          // conta waits the lease's own `aguardarMs`, and "Repetir" is offered
          // after it, exactly like an uncertain create.
          if (
            err instanceof ShopeeClientHttpError &&
            err.code === CODIGO_FALHA_SHOPEE.kitCriacaoEmAndamento
          ) {
            marcarIncerto(
              contaId,
              {
                ate: Date.now() + (err.detalhes.aguardarMs ?? ESPERA_MAXIMA_CRIACAO_KIT_SHOPEE_MS),
                corpo,
              },
              null,
            );
            return null;
          }
          if (err instanceof ShopeeClientHttpError || err instanceof ShopeeClientNetworkError) {
            if (criacaoDeKitIncerta(err)) {
              marcarIncerto(
                contaId,
                { ate: Date.now() + esperaDoKitIncerto(undefined), corpo },
                null,
              );
              return null;
            }
            limparIncerto(contaId);
          } else if (err instanceof FirebaseError) {
            // A failed ID-token refresh sent NOTHING (`getAuthToken()` runs
            // before the request): the store goes back to what the conta read
            // before the click. Rethrown, it is `executar`'s definite outcome.
            gravarIncerto(
              contaId,
              produtoId,
              anterior === null ? null : { ate: anterior.ate, corpo: anterior.corpo },
            );
          }
          // Anything else is not ours (rule 6): the provisional wait stands in
          // the store — the safe direction, whatever the request did.
          throw err;
        }
        if (resposta.tipo === 'kit' && resposta.desfecho === 'incerto') {
          marcarIncerto(
            contaId,
            { ate: Date.now() + esperaDoKitIncerto(resposta.aguardarMs), corpo },
            resposta.recusa?.fraseShopee ?? null,
          );
          return null;
        }
        limparIncerto(contaId);
        invalidarModelos();
        return { tipo: 'publicado', resposta, pedidoRascunho: null };
      },
      corpo,
    );
  }

  /**
   * The confirmation's send: the arm's flag, the link (none for a first
   * create), the principal only when one was picked, and — a first create only
   * — `status: 'UNLIST'` when «Criar pausado» is ticked.
   */
  function confirmarKit() {
    if (alvoDoKit === null) return;
    const { contaId, linkDocId, arma } = alvoDoKit;
    const principal = principais.get(linkDocId ?? chaveDaContaShopee(contaId)) ?? null;
    const comPrincipal = principal === null ? {} : { principal };
    setAlvoDoKit(null);
    if (arma === 'criar') {
      enviarKit(contaId, {
        integracaoId: contaId,
        produtoId,
        // #1912: never a link — the route refuses one beside this flag (400).
        criarKitNativo: true,
        ...(kitPausado ? { status: 'UNLIST' as const } : {}),
        ...comPrincipal,
      });
      return;
    }
    if (linkDocId === null) return;
    enviarKit(contaId, {
      integracaoId: contaId,
      produtoId,
      linkDocId,
      // Exactly ONE arm flag: the route refuses two together (400).
      ...(arma === 'recriar' ? { recriar: true as const } : { converterEmKit: true as const }),
      ...comPrincipal,
    });
  }

  /**
   * Whether the conta offers a native kit's FIRST create (#1912): the server
   * dispatcher's own rule over the conta's links (`@delfrance/schemas`), on the
   * STORED produto — never the form's unsaved flags.
   */
  function ofereceKitNativo(contaId: string, vinculos: readonly ProdutoShopeeLink[]): boolean {
    void contaId;
    if (produto == null) return false;
    return primeiraPublicacaoEhKitNativoShopee({
      produto: { paiId: produto.paiId, ehKit: produto.ehKit, ehKitVirtual: produto.ehKitVirtual },
      vinculosDaConta: vinculos.map((v): Record<string, unknown> => ({ ...v })),
    });
  }

  /** The same question asked of the LIVE snapshot — the open confirmation's gate. */
  function ofereceKitNativoAgora(contaId: string): boolean {
    return ofereceKitNativo(
      contaId,
      (linksSnap.data ?? [])
        .filter((l) => vinculoShopeeEhDaConta(l.data, contaId))
        .map((l) => l.data),
    );
  }

  /** The conta's uncertain create as the buttons read it: still waiting while `relogio` is before `ate`. */
  function incertoNaTela(contaId: string): IncertoKitNaTela | null {
    const incerto = incertoGuardado(contaId);
    return incerto === null ? null : { ...incerto, pendente: incerto.ate > relogio };
  }

  /**
   * "Repetir": the stored body, VERBATIM — never rebuilt from what the tab shows
   * now — and only once the wait the button shows is over.
   */
  function repetirKit(contaId: string) {
    const incerto = incertoNaTela(contaId);
    if (incerto === null || incerto.pendente) return;
    enviarKit(contaId, incerto.corpo);
  }

  // Read in THIS render as a plain value: the handlers below hold the lock ref.
  const bloqueadas = disabled === true || client === null || emVoo !== null;

  /**
   * The loaded links whose `item_id` can address a Shopee listing — what
   * `AcoesShopee.enderecavel` answers from. The live snapshot, so a link
   * rewritten while a refusal row, a kit aviso's step, or the pause or kit
   * confirmation is on screen loses its button there too. (The one button that
   * sends a link id without asking is "Repetir" — see `IncertoDoKit`.)
   */
  const enderecaveis = useMemo(
    () =>
      new Set(
        (linksSnap.data ?? [])
          .filter((l) => itemIdDoAnuncioShopee(l.data.item_id) !== null)
          .map((l) => l.id),
      ),
    [linksSnap.data],
  );
  const acoes: AcoesShopee = {
    permitidas: !escritaCarregando && podeEscrever,
    bloqueadas,
    emVoo,
    desfechoDe: (linkDocId) => desfechos.get(linkDocId) ?? null,
    enderecavel: (linkDocId) => enderecaveis.has(linkDocId),
    pedirPausa: (contaId, linkDocId) => setAlvoDaPausa({ contaId, linkDocId }),
    reativar: (contaId, linkDocId) =>
      definirStatus(contaId, linkDocId, ACAO_STATUS_ANUNCIO.reativar),
    reverificar,
    republicar,
    abrirKit: (contaId, linkDocId, arma, focarPrincipal = false) => {
      setKitPausado(false);
      setAlvoDoKit({ contaId, linkDocId, arma, focarPrincipal });
    },
    ofereceKitNativo,
    incertoDe: incertoNaTela,
    repetirKit,
    kitAberto: (linkDocId) => kitAbertos.has(linkDocId),
    alternarKit,
    pedirDescarteDasEdicoes,
  };
  /** A tab built from a link's conta ref alone names no conta the operator can act on. */
  const semAcoes: AcoesShopee = { ...acoes, permitidas: false };

  /**
   * The contas, by name: the query's rows plus the ones read by id — a
   * client-side sort over ≤ `MAX_CONTAS` (+ the by-id few) rows leaves the live
   * query untouched.
   */
  const contas = useMemo<ContaShopee[]>(() => {
    const daPagina = (contasDaPagina ?? []).map((c) => contaShopeeDoDoc(c.id, c.data));
    // Only the ids still wanted: a placeholder answer may hold one no link names now.
    const lidasPorId = contaIdsFora.flatMap((id) => {
      const conta = contasFora?.get(id);
      return conta ? [conta] : [];
    });
    return [...daPagina, ...lidasPorId].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  }, [contasDaPagina, contaIdsFora, contasFora]);

  /**
   * Every tab, with its links: the contas (in name order), then one tab per
   * conta id a link names that has no conta document — or whose by-id read is
   * still in flight — then the links whose conta ref is unreadable. Nothing a
   * snapshot holds is left without a tab.
   */
  const abas = useMemo(() => {
    const links: VinculoShopee[] = linksSnap.data ?? [];
    const saida: { conta: ContaShopee; vinculos: VinculoShopee[] }[] = contas.map((conta) => ({
      conta,
      vinculos: links.filter((l) => vinculoShopeeEhDaConta(l.data, conta.id)),
    }));
    const conhecidas = new Set(contas.map((c) => c.id));
    const orfas = new Map<string, VinculoShopee[]>();
    for (const l of links) {
      const contaId = idDoRef(l.data.contaProdutoShopeeOuterRef) ?? CHAVE_SEM_CONTA;
      if (conhecidas.has(contaId)) continue;
      const daConta = orfas.get(contaId);
      if (daConta) daConta.push(l);
      else orfas.set(contaId, [l]);
    }
    // A conta only a draft of THIS screen names (a LOCAL one, or the notice of
    // one discarded elsewhere — no link holds it) keeps a tab once deleted in
    // another tab, read like any orphan (Codex review of #2085): a local
    // draft's unsaved work holds the produto's save, so its «Descartar» must
    // stay reachable.
    for (const contaId of contasSemLink) {
      if (!conhecidas.has(contaId) && !orfas.has(contaId)) orfas.set(contaId, []);
    }
    // Insertion order, except the unreadable-ref tab, which always goes last.
    const ultimaSemConta = (id: string) => (id === CHAVE_SEM_CONTA ? 1 : 0);
    const orfasOrdenadas = [...orfas].sort(([a], [b]) => ultimaSemConta(a) - ultimaSemConta(b));
    for (const [contaId, vinculos] of orfasOrdenadas) {
      const semConta = contaId === CHAVE_SEM_CONTA;
      // Its by-id read has not answered yet: never called missing before it
      // says so. Same tab id either way, so the selection survives the answer.
      const lendo =
        !semConta && idDeDocumentoLegivel(contaId) && !(contasFora?.has(contaId) ?? false);
      saida.push({
        conta: {
          id: contaId,
          nome: semConta
            ? 'Sem conta legível'
            : lendo
              ? `Conta ${contaId} (carregando…)`
              : `Conta ${contaId} (não encontrada)`,
          shopId: null,
          ativo: false,
          encontrada: false,
          carregando: lendo,
        },
        vinculos,
      });
    }
    return saida;
  }, [contas, linksSnap.data, contasFora, contasSemLink]);

  // ---- The listing DRAFTS (#1911 P10). Every rule is `@/lib/shopee/rascunho`'s.
  // Authoring one needs BOTH bits (D6) — the route enforces `integracao.write`,
  // and the draft is produto content — and an editable produto form.
  const { allowed: podeEscreverProduto, loading: escritaProdutoCarregando } = usePermission(
    PERM.produto.write,
  );
  let motivoEdicaoBloqueada: string | null = null;
  if (escritaCarregando || escritaProdutoCarregando) {
    motivoEdicaoBloqueada = 'Aguarde a verificação das permissões para criar um anúncio.';
  } else if (!podeEscrever || !podeEscreverProduto) {
    const permissoesAusentes = [];
    if (!podeEscreverProduto) permissoesAusentes.push('editar produtos');
    if (!podeEscrever) permissoesAusentes.push('editar integrações');
    motivoEdicaoBloqueada = `Para criar um anúncio, solicite permissão para ${permissoesAusentes.join(' e ')}.`;
  } else if (disabled) {
    motivoEdicaoBloqueada = 'O formulário do produto está em modo somente leitura.';
  }
  const podeEditarRascunhos = motivoEdicaoBloqueada === null;
  /** A write of this tab is in flight, or there is no client to send one with. */
  const ocupado = client === null || emVoo !== null;
  const kitVirtual = produto != null && ehKitVirtualEfetivo(produto);

  // The STORED produto description: the pendências read what the publish reads
  // (the documents `preparar` loads), never the produto form's unsaved text.
  // Memoised for `produtoDocRef`'s reason; a child reads nothing.
  const extraDataDocRef = useMemo(
    () =>
      ehRaiz
        ? produtoExtraDataCollection.docRef(db, { produtoId }, PRODUTO_EXTRA_DATA_DOC_ID)
        : null,
    [db, produtoId, ehRaiz],
  );
  const extraDataSnap = useDocSnapshot(extraDataDocRef);
  // A produto without this document has no description, which is a pendência. One that this
  // browser merely cannot find is unread: it must not send the operator to write it again.
  const presencaDoExtraData = useRecordPresence(extraDataSnap, extraDataDocRef);
  // `!= null` first: a re-listen keeps its data while the presence reads `loading` (R1).
  const extraDataLido =
    extraDataSnap.data != null ||
    (extraDataSnap.data === null && presencaDoExtraData === 'missing');
  const textosDoProduto = useMemo<TextosDoProdutoRascunhoShopee | null>(() => {
    // Either document unread ⇒ no pendência from missing knowledge. A soft-read
    // may hand over a raw document: anything but a string is "none".
    if (produtoSnap.data === undefined || !extraDataLido) return null;
    const nome: unknown = produtoSnap.data?.data.nome;
    const descricao: unknown = extraDataSnap.data?.data.descricao;
    return {
      nomeProduto: typeof nome === 'string' ? nome : null,
      descricaoProduto: typeof descricao === 'string' ? descricao : null,
    };
  }, [produtoSnap.data, extraDataSnap.data, extraDataLido]);

  // R2: each draft's last sentence and the three draft confirmations — never
  // inside a block (the drafts being edited, `edicoes`, are declared above).
  const [resultadosRascunho, setResultadosRascunho] = useState<
    ReadonlyMap<string, ResultadoDoRascunhoShopee>
  >(() => new Map());
  const [conflitoRascunho, setConflitoRascunho] = useState<ConflitoRascunhoShopeeAberto | null>(
    null,
  );
  // How many times «Desfazer alterações» ran on each draft — the key that
  // remounts its «Atributos» section (screen-only state starts over).
  const [desfeitos, setDesfeitos] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [segundoAnuncio, setSegundoAnuncio] = useState<PedidoDeSegundoAnuncio | null>(null);
  const [descarte, setDescarte] = useState<DescarteAberto | null>(null);
  /** The drafts whose second listing the operator confirmed: their create carries `confirmarSegundoAnuncio`. */
  const [segundosConfirmados, setSegundosConfirmados] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  /** The «Publicar» confirmation being shown (#1911 P11) — at most one at a time. */
  const [publicacaoAberta, setPublicacaoAberta] = useState<PublicacaoAberta | null>(null);
  /** A published listing's «Descartar alterações não enviadas» confirmation (PR3) — at most one. */
  const [descarteDasEdicoes, setDescarteDasEdicoes] = useState<DescarteDasEdicoesAberto | null>(
    null,
  );
  // The clock the drafts' publish reading is taken against — re-read by the
  // timer below at the instant a reading changes (see the docblock).
  const [relogioRascunho, setRelogioRascunho] = useState(() => Date.now());

  // Reconciled DURING RENDER: an entry the snapshot overtook is read as gone
  // here, every render, so nothing stale is ever painted (no effect, no
  // flicker). A dirty one dropped this way keeps its notice until dismissed.
  const servidorConfirmado = linksSnap.fromCache === false;
  // The bounded links query is full: a just-saved draft's document may never
  // be in it, so its echo may never come — the bridge must not stay read-only.
  const linksSaturados = (vinculosLidos?.length ?? 0) >= MAX_LINKS;
  const vinculoPorId = new Map((vinculosLidos ?? []).map((l) => [l.id, l] as const));
  const efetivas = new Map<string, EdicaoRascunhoShopee>();
  const avisosSobreBloco = new Map<string, string>();
  const avisosSemBloco: (AvisoDeRascunhoShopee & { readonly contaId: string })[] = [];
  const largadasEmSilencio = new Set<string>();
  for (const [linkDocId, edicao] of edicoes) {
    const link = vinculoPorId.get(linkDocId)?.data;
    const conciliacao = conciliarEdicaoRascunhoShopee(edicao, {
      link,
      snapshot: vinculosLidos,
      servidorConfirmado,
      saturado: linksSaturados,
    });
    if (conciliacao.acao === 'manter') {
      efetivas.set(linkDocId, edicao);
    } else if (conciliacao.aviso !== null) {
      if (link === undefined) {
        avisosSemBloco.push({ contaId: edicao.contaId, linkDocId, mensagem: conciliacao.aviso });
      } else {
        avisosSobreBloco.set(linkDocId, conciliacao.aviso);
      }
    } else if (servidorConfirmado) {
      largadasEmSilencio.add(linkDocId);
    }
  }
  // A SILENT drop read on server truth is FINAL: the entry leaves `edicoes`
  // in this very render — a render-phase update, applied to the state this
  // render read before anything is painted (no effect, no stale frame). Only
  // re-read, a later write by anyone could reconcile the same old entry as
  // `manter` and bring already-saved text back, dirty, over a stale base
  // (Codex review of #2085). A drop WITH a notice stays until dismissed; a
  // cache-served read makes nothing final. "Final" holds while no
  // `setEdicoes` runs in a transition (none does): React would rebase a
  // pending lower-priority update onto a state that still holds the entry.
  if (largadasEmSilencio.size > 0) {
    setEdicoes((prev) => new Map([...prev].filter(([id]) => !largadasEmSilencio.has(id))));
  }

  // Every draft block of this render: the stored drafts of each tab, then the
  // LOCAL ones (an entry `novo` whose document the snapshot does not hold).
  const contaPorId = new Map(abas.map((a) => [a.conta.id, a.conta] as const));
  const blocos = new Map<string, BlocoDoEditor>();
  const locais = new Map<string, string[]>();
  const decidirBloco = (
    linkDocId: string,
    contaId: string,
    link: Record<string, unknown> | null,
    alvo: AlvoEdicaoShopee,
  ): BlocoDoEditor => {
    // A tab built from a link's conta ref alone names no conta to write to.
    const conta = contaPorId.get(contaId);
    const podeEditar = podeEditarRascunhos && (conta?.encontrada ?? false);
    // …but the DISCARD route reads only the link (no conta document, no Shopee
    // call), so a draft whose conta was DELETED can still go — never left to
    // block the produto's delete forever. Not while the conta's read is in
    // flight, and never for an id no document can carry (the route would
    // refuse it, and no such conta ever existed).
    const contaApagada =
      conta !== undefined &&
      !conta.encontrada &&
      !conta.carregando &&
      contaId !== CHAVE_SEM_CONTA &&
      idDeDocumentoLegivel(contaId);
    // A published listing has no discard of its own (its unsent edits are
    // dropped from the action row, `pedirDescarteDasEdicoes`).
    const permiteDescarte =
      alvo === ALVO_EDICAO_SHOPEE.rascunho && podeEditarRascunhos && (podeEditar || contaApagada);
    return {
      contaId,
      link,
      podeEditar,
      permiteDescarte,
      bloco: estadoDoBlocoRascunhoShopee({
        link,
        edicao: efetivas.get(linkDocId) ?? null,
        nowMs: relogioRascunho,
        kitVirtual,
        servidorConfirmado,
        podeEditar,
        permiteDescarte,
        ocupado,
        alvo,
      }),
    };
  };
  for (const { conta, vinculos } of abas) {
    for (const v of vinculos) {
      if (ehRascunhoShopee(v.data)) {
        blocos.set(v.id, decidirBloco(v.id, conta.id, v.data, ALVO_EDICAO_SHOPEE.rascunho));
      } else if (
        // A PUBLISHED listing apps/shopee lets the ERP edit (L1): only while
        // the operator may author it on a found conta — or while an entry is
        // still held for it, so unsaved work is never left invisible. Never
        // while a dropped entry's notice is held for the link (a draft that
        // got published mid-edit): a keystroke in the new form would replace
        // that entry and erase the notice unseen — it opens once dismissed.
        anuncioShopeeEditavel(v.data) &&
        !avisosSobreBloco.has(v.id) &&
        ((podeEditarRascunhos && conta.encontrada) || efetivas.has(v.id))
      ) {
        blocos.set(v.id, decidirBloco(v.id, conta.id, v.data, ALVO_EDICAO_SHOPEE.anuncio));
      }
    }
  }
  for (const [linkDocId, edicao] of efetivas) {
    // A local draft just CREATED (saved, not `novo`) keeps its block — showing
    // what was saved — until the snapshot brings the stored draft in. A
    // published listing's entry is never a local draft: with no document in
    // the snapshot it has no block (its reconcile drops it on server truth).
    if (
      edicao.alvo === ALVO_EDICAO_SHOPEE.anuncio ||
      vinculoPorId.has(linkDocId) ||
      (!edicao.novo && edicao.salvo === null)
    ) {
      continue;
    }
    blocos.set(
      linkDocId,
      decidirBloco(linkDocId, edicao.contaId, null, ALVO_EDICAO_SHOPEE.rascunho),
    );
    locais.set(edicao.contaId, [...(locais.get(edicao.contaId) ?? []), linkDocId]);
  }

  // Unsaved work: the page's leave-guard and each conta tab's mark.
  const sujo = algumRascunhoShopeeSujo(efetivas.values());
  const contasSujas = new Set(
    [...efetivas.values()].filter((e) => edicaoRascunhoShopeeSuja(e)).map((e) => e.contaId),
  );
  // ⚠️ NO cleanup, on purpose: `<Activity mode="hidden">` unmounts this effect
  // on every tab switch, and a cleanup reporting `false` would disarm the
  // page's guard while the typed draft is still here. A re-show re-reports.
  useEffect(() => {
    onDirtyChange?.(sujo);
  }, [sujo, onDirtyChange]);

  // ONE timer for every draft: at the earliest ABSOLUTE instant a reading
  // changes (`relogioRascunho + releituraEmMs`). `Math.max` for the kit wait's
  // reason: the wall clock may be slewed back during the wait.
  const proximaReleitura = [...blocos.values()].reduce<number | null>((menor, { bloco }) => {
    if (bloco.releituraEmMs === null) return menor;
    const quando = relogioRascunho + bloco.releituraEmMs;
    return menor === null || quando < menor ? quando : menor;
  }, null);
  useEffect(() => {
    if (proximaReleitura === null) return;
    const espera = setTimeout(
      () => setRelogioRascunho(Math.max(Date.now(), proximaReleitura)),
      Math.max(0, proximaReleitura - Date.now()),
    );
    return () => clearTimeout(espera);
  }, [proximaReleitura]);

  // The bands of the category each draft is EDITED to — only while one is set
  // (a draft with no category asks apps/shopee nothing on render), and only
  // for a conta whose document was found: apps/shopee can only answer 404 for
  // a «não encontrada» / unreadable / still-loading tab's conta.
  const pedidosDaCategoria: { readonly contaId: string; readonly categoryId: number }[] = [];
  for (const { contaId, bloco } of blocos.values()) {
    if (contaPorId.get(contaId)?.encontrada !== true) continue;
    const categoryId = bloco.valores.category_id;
    // A positive id only: the picker offers leaves, and a legacy `0` asks nothing.
    if (!idDeCategoriaShopeeValido(categoryId)) continue;
    const chave = chaveDaCategoria(contaId, categoryId);
    if (pedidosDaCategoria.some((p) => chaveDaCategoria(p.contaId, p.categoryId) === chave)) {
      continue;
    }
    pedidosDaCategoria.push({ contaId, categoryId });
  }
  const limitesLidos = useQueries({
    queries: pedidosDaCategoria.map(({ contaId, categoryId }) => ({
      queryKey: ['shopee', 'limitesDoItem', contaId, categoryId],
      queryFn:
        client === null
          ? skipToken
          : () => client.limitesDoItem({ integracaoId: contaId, categoryId }),
      staleTime: CATEGORIAS_SHOPEE_STALE_MS,
      retry: shopeeQueryRetry,
    })),
  });
  const leiturasDosLimites = new Map<string, LeituraDosLimitesShopee>(
    pedidosDaCategoria.map(({ contaId, categoryId }, i) => {
      const q = limitesLidos[i];
      return [
        chaveDaCategoria(contaId, categoryId),
        { limites: q?.data?.limites ?? null, ...falhaDaConsultaShopee(q) },
      ];
    }),
  );
  // #1911 P13 — the attribute tree of the SAME categories, over the SAME
  // request set (a draft with no category, a legacy `0` or a conta that cannot
  // answer asks nothing), kept as long as apps/shopee's own cache keeps it.
  // Keyed by the EDITED category: after a pick the new key starts unread, so
  // the held category's tree is never read for the new one.
  const arvoresLidas = useQueries({
    queries: pedidosDaCategoria.map(({ contaId, categoryId }) => ({
      queryKey: ['shopee', 'atributos', contaId, categoryId],
      queryFn:
        client === null ? skipToken : () => client.atributos({ integracaoId: contaId, categoryId }),
      staleTime: CATEGORIAS_SHOPEE_STALE_MS,
      retry: shopeeQueryRetry,
    })),
  });
  const leiturasDasArvores = new Map<string, LeituraDaArvoreShopee>(
    pedidosDaCategoria.map(({ contaId, categoryId }, i) => {
      const q = arvoresLidas[i];
      return [
        chaveDaCategoria(contaId, categoryId),
        { resposta: q?.data ?? null, ...falhaDaConsultaShopee(q) },
      ];
    }),
  );
  /**
   * The bands read of one block: its EDITED category's, or `null` for a draft
   * with no category (or a legacy `0`). That `null` is deliberate (rev. 2a
   * B.7(b): such a draft asks apps/shopee nothing on render): it always
   * carries the `categoria-ausente` pendência (`categoria-inexistente` for the
   * `0`), which disables «Publicar» before unknown bands could, so the
   * shop-wide bands would add list rows but never change the gate. «Publicar»
   * is therefore never enabled on bands not loaded.
   */
  const leituraDosLimitesDoBloco = ({
    contaId,
    bloco,
  }: BlocoDoEditor): LeituraDosLimitesShopee | null => {
    const categoryId = bloco.valores.category_id;
    return categoryId === null
      ? null
      : (leiturasDosLimites.get(chaveDaCategoria(contaId, categoryId)) ?? null);
  };
  /** The bands one block is read against — `null` while they load, after a failed read, or with none asked. */
  const limitesDoBloco = (entrada: BlocoDoEditor): RascunhoShopeeProps['limites'] =>
    leituraDosLimitesDoBloco(entrada)?.limites ?? null;
  /**
   * The attribute tree read of one block (#1911 P13): its EDITED category's,
   * or `null` with none asked — the bands' twin, for the same reason (a draft
   * with no category, or a legacy `0`, is held by `categoria-ausente` /
   * `categoria-inexistente` before an unknown tree could hold it).
   */
  const leituraDaArvoreDoBloco = ({
    contaId,
    bloco,
  }: BlocoDoEditor): LeituraDaArvoreShopee | null => {
    const categoryId = bloco.valores.category_id;
    return categoryId === null
      ? null
      : (leiturasDasArvores.get(chaveDaCategoria(contaId, categoryId)) ?? null);
  };
  /** The tree one block is read against — `null` while it loads, after a failed read, or with none asked. */
  const arvoreDoBloco = (entrada: BlocoDoEditor): ArvoreAtributosShopee | null => {
    const resposta = leituraDaArvoreDoBloco(entrada)?.resposta ?? null;
    return resposta === null ? null : arvoreDaRespostaShopee(resposta);
  };

  /**
   * The READ whose failure is why a block's «Publicar» waits, or `null`
   * (review R7-roundtrip#3 / R8-copy#9 — every disabled state shows its TRUE
   * reason; the gate itself stays the lib's and stays closed):
   *
   *  - `faixas-desconhecidas` after the bands read FAILED: the failure's own
   *    sentence and «Ler de novo» — never the pending «Publicar fica
   *    disponível quando os limites … forem lidos», a promise nothing keeps;
   *  - `atributos-desconhecidos` after the attribute tree read FAILED (#1911
   *    P13): the same, in the tree's words (`fraseDosAtributosNaoLidosShopee`);
   *  - `carregando` after the stored produto description (the pendências need it)
   *    could not be read: its listener FAILED, which re-subscribes only on a
   *    reload, or it found nothing and the server did not confirm that.
   */
  function falhaDaLeituraDoBloco(
    entrada: BlocoDoEditor,
    decisao: PublicacaoDoRascunhoShopee,
  ): FalhaDaLeituraDoRascunhoShopee | null {
    if (decisao.impedimento === 'faixas-desconhecidas') {
      const leitura = leituraDosLimitesDoBloco(entrada);
      if (leitura === null || leitura.falha === null) return null;
      return {
        mensagem: fraseDosLimitesNaoLidosShopee(leitura.falha),
        lerDeNovo: leitura.lerDeNovo,
        relendo: leitura.relendo,
      };
    }
    if (decisao.impedimento === 'atributos-desconhecidos') {
      const leitura = leituraDaArvoreDoBloco(entrada);
      if (leitura === null || leitura.falha === null) return null;
      return {
        mensagem: fraseDosAtributosNaoLidosShopee(leitura.falha),
        lerDeNovo: leitura.lerDeNovo,
        relendo: leitura.relendo,
      };
    }
    if (decisao.impedimento === 'carregando') {
      const mensagem =
        presencaDoExtraData === 'outdated'
          ? FRASE_DESCRICAO_DO_PRODUTO_FORA_DO_CACHE_SHOPEE
          : extraDataSnap.error != null || presencaDoExtraData === 'unanswered'
            ? FRASE_DESCRICAO_DO_PRODUTO_NAO_LIDA_SHOPEE
            : null;
      if (mensagem !== null) return { mensagem, lerDeNovo: null, relendo: false };
    }
    return null;
  }

  // THE «Publicar» decision of every draft block, this render — the form's
  // button, the refusal rows' attestation exits and every handler below read
  // this one value (the handlers re-read it at click time: a reading can move
  // while a confirmation is open). A PUBLISHED listing's block gets none: it
  // has no «Publicar» (its republish is the action row's), so every publish
  // handler below — which asks `podePublicarAgora` — refuses it.
  const decisoesDePublicar = new Map<string, PublicacaoDoRascunhoShopee>();
  for (const [linkDocId, entrada] of blocos) {
    if (entrada.bloco.alvo === ALVO_EDICAO_SHOPEE.anuncio) continue;
    decisoesDePublicar.set(
      linkDocId,
      publicacaoDoRascunhoShopee({
        bloco: entrada.bloco,
        podeEditar: entrada.podeEditar,
        ocupado,
        servidorConfirmado,
        produtoSujo,
        textosDoProduto,
        limites: limitesDoBloco(entrada),
        // The EDITED category's tree (P13): its mandatory attributes are
        // pendências, and `null` (not read yet, or failed) holds Publicar.
        arvore: arvoreDoBloco(entrada),
        // The SAME links snapshot the D15 count reads (`abrirPublicacao`):
        // another draft that may have created a listing holds this one back.
        rascunhosIrmaosIncertos: rascunhosIrmaosIncertosShopee(
          vinculosLidos ?? [],
          entrada.contaId,
          linkDocId,
        ),
      }),
    );
  }
  const podePublicarAgora = (linkDocId: string) =>
    decisoesDePublicar.get(linkDocId)?.podePublicar === true;

  // Where a refusal row's `variacoes` / `medidas` surface leads — the STORED
  // produto's group and size chart (`null` ⇒ that row gets no button).
  const destinosDasSuperficies: DestinosDasSuperficiesShopee = {
    variacoes: destinoDasVariacoes(produto?.grupoDeVariacoesUid),
    medidas: tabelaMedidas.estado === 'tabela' ? `/medidas/${tabelaMedidas.id}` : null,
    composicaoDeKit,
  };

  function definirResultado(linkDocId: string, resultado: ResultadoDoRascunhoShopee | null) {
    setResultadosRascunho((prev) => {
      if (resultado === null && !prev.has(linkDocId)) return prev;
      const next = new Map(prev);
      if (resultado === null) next.delete(linkDocId);
      else next.set(linkDocId, resultado);
      return next;
    });
  }

  /** Forget a draft's entry — its block then renders the snapshot (or is gone with it). */
  function largarEdicao(linkDocId: string) {
    setEdicoes((prev) => {
      if (!prev.has(linkDocId)) return prev;
      const next = new Map(prev);
      next.delete(linkDocId);
      return next;
    });
    setSegundosConfirmados((prev) => {
      if (!prev.has(linkDocId)) return prev;
      const next = new Set(prev);
      next.delete(linkDocId);
      return next;
    });
  }

  /**
   * After a 2xx: the entry shows what was saved until THIS draft's echo — its
   * document in `enviadoContra` (the snapshot the request left against) is
   * what the echo must move past (`marcarRascunhoShopeeSalvo`).
   */
  function marcarSalvo(linkDocId: string, enviadoContra: unknown) {
    setEdicoes((prev) => {
      const edicao = prev.get(linkDocId);
      if (edicao === undefined) return prev;
      return new Map(prev).set(linkDocId, marcarRascunhoShopeeSalvo(edicao, enviadoContra));
    });
  }

  function fecharConflito(linkDocId: string) {
    setConflitoRascunho((aberto) => (aberto?.linkDocId === linkDocId ? null : aberto));
  }

  /**
   * A refused draft call, as `falhaDoRascunhoShopee` reads it: the conflict
   * modal, the second-listing or the three-case confirmation, a draft that is
   * no longer one (its entry dropped — the outcome lands on whatever block the
   * link still has, and a toast covers one that is gone), or the block's
   * sentence. Returns the link's outcome, for `executar` to record.
   * `alvoDaEdicao` — the ENTRY's (a published listing's edit reads its own
   * refusals: not editable any more, gone, the server's 422 sentence).
   */
  function aplicarFalhaDoRascunho(
    err: ShopeeClientHttpError | ShopeeClientNetworkError,
    operacao: OperacaoRascunhoShopee,
    alvo: { readonly contaId: string; readonly linkDocId: string },
    projecao: CamposRascunhoShopee | null,
    alvoDaEdicao: AlvoEdicaoShopee,
  ): DesfechoAcaoShopee | null {
    const { contaId, linkDocId } = alvo;
    const falha = falhaDoRascunhoShopee(err, operacao, alvoDaEdicao);
    if (falha.tipo !== 'conflito') fecharConflito(linkDocId);
    switch (falha.tipo) {
      case 'conflito':
        if (operacao !== 'descartar') {
          setConflitoRascunho({ linkDocId, operacao, conflitos: falha.conflitos });
        }
        return null;
      case 'segundo-anuncio':
        setSegundoAnuncio({
          contaId,
          existentes: existentesDosVinculosShopee(falha.vinculos),
          reenviar: linkDocId,
        });
        return null;
      case 'criacao-incerta':
        setDescarte({ contaId, linkDocId, tipo: 'atestar', projecao, atestado: null });
        return null;
      case 'largar':
        largarEdicao(linkDocId);
        notifications.show({ color: 'orange', message: falha.mensagem });
        return { tipo: 'falha', mensagem: falha.mensagem };
      case 'mensagem':
        definirResultado(linkDocId, { mensagem: falha.mensagem, incerto: falha.incerto });
        return null;
    }
  }

  /**
   * A failed ID-token refresh on a draft call: `getAuthToken()` runs before the
   * request leaves, so NOTHING was sent — a definite sentence on the block,
   * in pt-BR ({@link fraseDaSessaoShopee}): never the SDK's raw English
   * `FirebaseError.message`.
   */
  function falhaDeSessao(linkDocId: string, err: FirebaseError): null {
    fecharConflito(linkDocId);
    definirResultado(linkDocId, { mensagem: fraseDaSessaoShopee(err), incerto: false });
    return null;
  }

  /**
   * «Salvar rascunho» of ONE entry, under the one-write lock: the create of a
   * `novo` entry, else the edit — each body built by `@/lib/shopee/rascunho`
   * from the entry as it is NOW, against the block's publish reading `estado`.
   * Returns whether there was a body to send.
   */
  function enviarSalvar(
    edicao: EdicaoRascunhoShopee,
    contaId: string,
    estado: EstadoPublicacaoRascunhoShopee,
    confirmarSegundoAnuncio: boolean,
  ): boolean {
    const { linkDocId } = edicao;
    // The snapshot current as the request LEAVES: THIS draft's document there
    // is what its echo moves past (never just any newer snapshot — another
    // link's write is no echo), which then repaints the block.
    const enviadoContra = vinculosLidos;
    const docListado = vinculoPorId.has(linkDocId);

    if (edicao.novo) {
      const corpo = corpoCriarRascunhoShopee(edicao, estado, {
        produtoId,
        confirmarSegundoAnuncio,
      });
      if (corpo === null) return false;
      void executar(linkDocId, 'salvar-rascunho', async (c) => {
        definirResultado(linkDocId, null);
        try {
          const resposta = await c.criarRascunho(corpo);
          fecharConflito(linkDocId);
          // 200 `criado: false`: the same draft was already stored. If the
          // snapshot already held it, no echo will come — show it as stored.
          if (!resposta.criado && docListado) largarEdicao(linkDocId);
          else marcarSalvo(linkDocId, enviadoContra);
          notifications.show({ color: 'green', message: FRASE_RASCUNHO_CRIADO_SHOPEE });
          return null;
        } catch (err) {
          if (err instanceof ShopeeClientHttpError || err instanceof ShopeeClientNetworkError) {
            return aplicarFalhaDoRascunho(
              err,
              'criar',
              { contaId, linkDocId },
              null,
              ALVO_EDICAO_SHOPEE.rascunho,
            );
          }
          if (err instanceof FirebaseError) return falhaDeSessao(linkDocId, err);
          throw err;
        }
      });
      return true;
    }

    const corpo = corpoAtualizarRascunhoShopee(edicao, estado, { produtoId });
    if (corpo === null) return false;
    // A PUBLISHED listing's save writes only the ERP-side copy: its toasts say
    // so (nothing reached Shopee until «Republicar»).
    const doAnuncio = edicao.alvo === ALVO_EDICAO_SHOPEE.anuncio;
    void executar(linkDocId, 'salvar-rascunho', async (c) => {
      definirResultado(linkDocId, null);
      try {
        const resposta = await c.atualizarRascunho(corpo);
        fecharConflito(linkDocId);
        // `gravados: []`: the stored document already held every value —
        // nothing was written, so no echo will come.
        if (resposta.gravados.length === 0) {
          largarEdicao(linkDocId);
          notifications.show({
            color: 'blue',
            message: doAnuncio
              ? FRASE_ANUNCIO_EDICAO_SEM_MUDANCA_SHOPEE
              : FRASE_RASCUNHO_SEM_MUDANCA_SHOPEE,
          });
        } else {
          marcarSalvo(linkDocId, enviadoContra);
          notifications.show({
            color: 'green',
            message: doAnuncio ? FRASE_ANUNCIO_EDICAO_SALVA_SHOPEE : FRASE_RASCUNHO_SALVO_SHOPEE,
          });
        }
        return null;
      } catch (err) {
        if (err instanceof ShopeeClientHttpError || err instanceof ShopeeClientNetworkError) {
          return aplicarFalhaDoRascunho(
            err,
            'atualizar',
            { contaId, linkDocId },
            null,
            edicao.alvo,
          );
        }
        if (err instanceof FirebaseError) return falhaDeSessao(linkDocId, err);
        throw err;
      }
    });
    return true;
  }

  /**
   * The gates of a save that a MODAL re-sends (the second-listing confirmation,
   * «Salvar mesmo assim») and `salvarDoBloco` reads through `podeSalvar`: the
   * operator may author it now, and the produto is no virtual kit (the route
   * refuses one). Not `podeSalvar` itself: its plan was computed before the
   * modal's rebase or flag; the body builders re-plan.
   */
  function podeReenviarRascunho(entrada: BlocoDoEditor): boolean {
    return entrada.podeEditar && !entrada.bloco.kitVirtual;
  }

  /**
   * «Salvar rascunho» on a block — only what its decision allows. An edited
   * attribute list whose category another writer moved is refused HERE
   * (`conflitosAntesDeSalvarShopee`): the route would refuse it too (the base
   * of an attributes-only patch names the category, P13 Q1), so nothing is
   * sent — the request is spared, and the conflict modal shows the rows.
   */
  function salvarDoBloco(linkDocId: string) {
    const entrada = blocos.get(linkDocId);
    const edicao = efetivas.get(linkDocId);
    if (entrada === undefined || edicao === undefined || !entrada.bloco.podeSalvar) return;
    const antes =
      entrada.link === null || edicao.novo
        ? null
        : conflitosAntesDeSalvarShopee(edicao, entrada.link);
    if (antes !== null) {
      setConflitoRascunho({ linkDocId, operacao: 'atualizar', conflitos: antes });
      return;
    }
    enviarSalvar(
      edicao,
      entrada.contaId,
      entrada.bloco.publicacao,
      segundosConfirmados.has(linkDocId),
    );
  }

  /**
   * One field typed or picked. The FIRST one of a stored draft creates its
   * entry from the snapshot — only under server truth, which the block's
   * `camposEditaveis` says (and the category only as the block accepts it:
   * any pick while `categoriaEditavel`; in `incerta`, only the held category
   * put back — `categoriaAceitaNoBlocoShopee`; and the channels only while
   * `logisticaEditavel` — a SAVED draft: a local new one never holds a
   * channel list, which its create would drop behind a 201, D-13 / D16-5).
   * Never `attributes`: the type refuses it, a list goes only through
   * {@link definirAtributo}.
   */
  function definirCampo<C extends CampoSimplesDoFormularioRascunhoShopee>(
    linkDocId: string,
    campo: C,
    valor: FormularioRascunhoShopee[C],
  ) {
    const entrada = blocos.get(linkDocId);
    if (entrada === undefined || !entrada.bloco.camposEditaveis) return;
    if (
      campo === CAMPO_RASCUNHO_SHOPEE.categoryId &&
      !categoriaAceitaNoBlocoShopee(entrada.bloco, typeof valor === 'number' ? valor : null)
    ) {
      return;
    }
    if (campo === CAMPO_RASCUNHO_SHOPEE.logisticInfo && !entrada.bloco.logisticaEditavel) return;
    // «Automática» exists only on a draft: a published listing's channels are
    // always a chosen list (the route refuses `logistic_info: null` there).
    if (
      campo === CAMPO_RASCUNHO_SHOPEE.logisticInfo &&
      valor === null &&
      entrada.bloco.alvo === ALVO_EDICAO_SHOPEE.anuncio
    ) {
      return;
    }
    const { contaId, link } = entrada;
    const { alvo } = entrada.bloco;
    const naRender = edicoes.get(linkDocId);
    const efetiva = efetivas.get(linkDocId) ?? null;
    setEdicoes((prev) => {
      const anterior = prev.get(linkDocId);
      // Set since this render (a second call in the same tick): build on it.
      const edicao =
        anterior !== undefined && anterior !== naRender
          ? anterior
          : (efetiva ??
            (link === null
              ? null
              : edicaoDoRascunhoGuardadoShopee({ linkDocId, contaId, link, alvo })));
      if (edicao === null) return prev;
      return new Map(prev).set(linkDocId, comCampoRascunhoShopee(edicao, campo, valor));
    });
  }

  /**
   * One attribute edited (#1911 P13): `comAtributoRascunhoShopee` over the
   * tree of the category the block is EDITED to, and only once that tree is
   * LOADED — never the held category's after a change, never a tree still
   * loading or failed: the visible filter would judge the list against the
   * wrong walk. The same entry rule as {@link definirCampo} (under
   * `camposEditaveis` only; the first edit of a stored draft creates its entry
   * from the snapshot), except that an edit the model refuses or that changes
   * nothing (it answers the entry ITSELF) stores nothing.
   */
  function definirAtributo(
    linkDocId: string,
    attributeId: number,
    edicaoDoAtributo: EdicaoDoAtributoShopee,
  ) {
    const entrada = blocos.get(linkDocId);
    if (entrada === undefined || !entrada.bloco.camposEditaveis) return;
    const arvore = arvoreDoBloco(entrada);
    if (arvore === null) return;
    const categoryId = entrada.bloco.valores.category_id;
    const { contaId, link } = entrada;
    const { alvo } = entrada.bloco;
    const naRender = edicoes.get(linkDocId);
    const efetiva = efetivas.get(linkDocId) ?? null;
    setEdicoes((prev) => {
      const anterior = prev.get(linkDocId);
      // Set since this render (a second call in the same tick): build on it.
      const edicao =
        anterior !== undefined && anterior !== naRender
          ? anterior
          : (efetiva ??
            (link === null
              ? null
              : edicaoDoRascunhoGuardadoShopee({ linkDocId, contaId, link, alvo })));
      if (edicao === null) return prev;
      // A category picked since this render: the tree above is another category's.
      if (edicao.atual.category_id !== categoryId) return prev;
      const editada = comAtributoRascunhoShopee(edicao, arvore, attributeId, edicaoDoAtributo);
      return editada === edicao ? prev : new Map(prev).set(linkDocId, editada);
    });
  }

  /**
   * The «Atributos» section of one block (#1911 P13): the reading of its
   * EDITED category's tree and, once the tree ANSWERED, the rows over the SAME
   * state {@link definirAtributo} edits — the entry's form list, its HELD base
   * and its typings; with no entry, the snapshot's list as both and no typing
   * (what the first edit's entry starts from). So the rows and the composer's
   * dry run are exactly what an edit applies to. A JUST-SAVED entry shows what
   * was saved, read-only, until its echo: nothing is pending, so its list is
   * its own base (no «Serão removidos ao salvar» for a save already made).
   *
   * The reading, in order: no conta that can answer ⇒ `sem-conta` with the
   * held list's count (nothing is read); no valid category ⇒ `sem-categoria`;
   * the read FAILED with nothing to show ⇒ `falha` with its cause and re-read;
   * an answer ⇒ the answer's own reading; else `carregando`.
   */
  function atributosDoBloco(
    entrada: BlocoDoEditor,
    edicao: EdicaoRascunhoShopee | null,
    contaEncontrada: boolean,
  ): AtributosDoRascunhoShopee {
    const { bloco, link } = entrada;
    const semLinhas = {
      linhas: [],
      semLugar: [],
      removidosAoSalvar: [],
      ensaiarAdicao: () => null,
    } as const satisfies Omit<AtributosDoRascunhoShopee, 'leitura'>;
    if (!contaEncontrada) {
      const guardados =
        link === null
          ? (edicao?.base.attributes ?? null)
          : projecaoGuardadaDoRascunhoShopee(edicao, link).attributes;
      return {
        leitura: {
          tipo: TIPO_LEITURA_ATRIBUTOS_RASCUNHO_SHOPEE.semConta,
          gravados: guardados?.length ?? 0,
        },
        ...semLinhas,
      };
    }
    if (!idDeCategoriaShopeeValido(bloco.valores.category_id)) {
      return {
        leitura: { tipo: TIPO_LEITURA_ATRIBUTOS_RASCUNHO_SHOPEE.semCategoria },
        ...semLinhas,
      };
    }
    const leitura = leituraDaArvoreDoBloco(entrada);
    const resposta = leitura?.resposta ?? null;
    if (resposta === null) {
      return {
        leitura:
          leitura !== null && leitura.falha !== null
            ? {
                tipo: TIPO_LEITURA_ATRIBUTOS_RASCUNHO_SHOPEE.falha,
                causa: leitura.falha,
                relendo: leitura.relendo,
                onLerDeNovo: leitura.lerDeNovo,
              }
            : { tipo: TIPO_LEITURA_ATRIBUTOS_RASCUNHO_SHOPEE.carregando },
        ...semLinhas,
      };
    }
    const estado: ArgsDoEditorDeAtributosShopee =
      edicao === null
        ? {
            arvore: arvoreDaRespostaShopee(resposta),
            lista: bloco.valores.attributes,
            guardados: bloco.valores.attributes,
            digitacoes: {},
          }
        : {
            arvore: arvoreDaRespostaShopee(resposta),
            lista: edicao.atual.attributes,
            guardados: edicao.salvo === null ? edicao.base.attributes : edicao.atual.attributes,
            digitacoes: edicao.digitacoesAtributos,
          };
    return {
      leitura: leituraDaRespostaDeAtributosShopee(resposta),
      ...linhasDoEditorDeAtributosShopee(estado),
      ensaiarAdicao: ensaioDaAdicaoAtributoShopee(estado),
    };
  }

  /**
   * «Desfazer alterações»: the entry is dropped; nothing is sent. The block's
   * «Atributos» section is remounted too (`revisaoDoDesfazer`), so its
   * screen-only state — «Outro valor…» chosen, a composer's un-added text —
   * starts over with the stored draft.
   */
  function desfazerRascunho(linkDocId: string) {
    if (blocos.get(linkDocId)?.bloco.podeDesfazer !== true) return;
    largarEdicao(linkDocId);
    definirResultado(linkDocId, null);
    setDesfeitos((prev) => new Map(prev).set(linkDocId, (prev.get(linkDocId) ?? 0) + 1));
  }

  /** «Descartar»: its confirmation, holding what the operator SAW now. */
  function pedirDescarte(linkDocId: string, tipo: DescarteDoRascunhoShopee) {
    const entrada = blocos.get(linkDocId);
    if (entrada === undefined || !entrada.bloco.podeDescartar) return;
    const { contaId, link } = entrada;
    setDescarte({
      contaId,
      linkDocId,
      tipo,
      projecao:
        tipo === 'local' || link === null
          ? null
          : projecaoGuardadaDoRascunhoShopee(efetivas.get(linkDocId) ?? null, link),
      atestado: null,
    });
  }

  /**
   * The discard confirmation as THIS render may still show it — and send it —
   * or `null` when it is no longer offered: the draft is no block here any
   * more (published, adopted or discarded elsewhere while the dialog was
   * open; a local one saved meanwhile), or a publish holds its lock
   * (`em-andamento`: every draft route answers 409, and «Nada foi publicado»
   * is no longer known). A plain confirmation whose draft turned `incerta`
   * meanwhile becomes the three-case dialog: the route would answer exactly
   * that, and the plain sentence would no longer be true. The `base` stays the
   * one the operator SAW at the click.
   */
  function descarteAindaOferecido(alvo: DescarteAberto | null): DescarteAberto | null {
    if (alvo === null) return null;
    const entrada = blocos.get(alvo.linkDocId);
    // A draft published meanwhile keeps a block now — a PUBLISHED listing's
    // form — but its discard is no longer offered: the dialog closes.
    if (
      entrada === undefined ||
      entrada.bloco.alvo !== ALVO_EDICAO_SHOPEE.rascunho ||
      entrada.bloco.publicacao.tipo === 'em-andamento'
    ) {
      return null;
    }
    if (alvo.tipo === 'local') return entrada.bloco.descarte === 'local' ? alvo : null;
    if (entrada.bloco.descarte === 'local') return null;
    if (alvo.tipo === 'confirmar' && entrada.bloco.descarte === 'atestar') {
      return { ...alvo, tipo: 'atestar' };
    }
    return alvo;
  }

  /** The discard confirmed: a local draft is dropped here, a saved one goes to the route. */
  function confirmarDescarte(clicado: DescarteAberto, confirmarCriacaoIncerta: boolean) {
    setDescarte(null);
    // Re-read: the dialog may be one render behind the snapshot.
    const alvo = descarteAindaOferecido(clicado);
    if (alvo === null) return;
    const { contaId, linkDocId, projecao } = alvo;
    if (alvo.tipo === 'local' || projecao === null) {
      largarEdicao(linkDocId);
      definirResultado(linkDocId, null);
      return;
    }
    const corpo = corpoDescartarRascunhoShopee({
      contaId,
      linkDocId,
      produtoId,
      projecao,
      confirmarCriacaoIncerta,
    });
    void executar(linkDocId, 'descartar-rascunho', async (c) => {
      definirResultado(linkDocId, null);
      try {
        const resposta = await c.descartarRascunho(corpo);
        largarEdicao(linkDocId);
        notifications.show({
          color: 'green',
          message: resposta.criacaoIncerta
            ? FRASE_RASCUNHO_DESCARTADO_INCERTO_SHOPEE
            : FRASE_RASCUNHO_DESCARTADO_SHOPEE,
        });
        return null;
      } catch (err) {
        if (err instanceof ShopeeClientHttpError || err instanceof ShopeeClientNetworkError) {
          return aplicarFalhaDoRascunho(
            err,
            'descartar',
            { contaId, linkDocId },
            projecao,
            ALVO_EDICAO_SHOPEE.rascunho,
          );
        }
        if (err instanceof FirebaseError) return falhaDeSessao(linkDocId, err);
        throw err;
      }
    });
  }

  function estadoNovoAnuncio(contaId: string): EstadoNovoAnuncioShopee {
    const conta = contaPorId.get(contaId);
    if (conta?.carregando) {
      return {
        tipo: 'oculto',
        motivo: 'Aguarde o carregamento da conta Shopee para criar um anúncio.',
      };
    }
    if (!conta?.encontrada) {
      return {
        tipo: 'oculto',
        motivo:
          contaId === CHAVE_SEM_CONTA
            ? 'Estes anúncios não indicam uma conta Shopee legível para criar um anúncio.'
            : 'Não é possível criar um anúncio nesta conta Shopee. Ela não está cadastrada ou você não tem acesso a ela.',
      };
    }
    if (kitVirtual) {
      // #1912: a virtual kit is published as a NATIVE kit — from this tab when
      // the conta offers its first create (the dispatcher's own rule), never as
      // the ordinary listing a draft becomes.
      return {
        tipo: 'oculto',
        motivo: ofereceKitNativoAgora(contaId)
          ? MOTIVO_KIT_VIRTUAL_COM_PRIMEIRO_KIT_SHOPEE
          : MOTIVO_KIT_VIRTUAL_SHOPEE,
      };
    }
    if (motivoEdicaoBloqueada !== null) {
      return { tipo: 'oculto', motivo: motivoEdicaoBloqueada };
    }
    if (client === null) {
      return {
        tipo: 'desabilitado',
        motivo: 'Sua sessão está indisponível. Entre novamente para criar um anúncio.',
      };
    }
    if (emVoo !== null) {
      return {
        tipo: 'desabilitado',
        motivo: 'Aguarde a conclusão da operação em andamento para criar um anúncio.',
      };
    }
    return { tipo: 'habilitado' };
  }

  /** A LOCAL draft: ONE id per click, reused by every retry of its create. Nothing is sent. */
  function abrirRascunhoLocal(contaId: string, segundoConfirmado: boolean) {
    const linkDocId = idDeNovoRascunhoShopee();
    const edicao = novaEdicaoRascunhoShopee({ linkDocId, contaId, nomeProduto: produto?.nome });
    setEdicoes((prev) => new Map(prev).set(linkDocId, edicao));
    if (segundoConfirmado) setSegundosConfirmados((prev) => new Set(prev).add(linkDocId));
  }

  function novoAnuncio(contaId: string) {
    if (estadoNovoAnuncio(contaId).tipo !== 'habilitado' || travaRef.current) return;
    // The set the draft route's create and the publish re-check refuse with
    // (a `removido` link is not in it), plus this screen's own local drafts.
    const existentes = segundoAnuncioNaContaShopee(vinculosLidos ?? [], contaId, efetivas.values());
    if (existentes !== null) {
      setSegundoAnuncio({ contaId, existentes, reenviar: null });
      return;
    }
    abrirRascunhoLocal(contaId, false);
  }

  /** The second listing confirmed: a new local draft, or the refused create re-sent with the flag. */
  function confirmarSegundoAnuncio() {
    if (segundoAnuncio === null) return;
    const { contaId, reenviar } = segundoAnuncio;
    if (estadoNovoAnuncio(contaId).tipo !== 'habilitado' || travaRef.current) return;
    setSegundoAnuncio(null);
    if (reenviar === null) {
      abrirRascunhoLocal(contaId, true);
      return;
    }
    const edicao = efetivas.get(reenviar);
    const entrada = blocos.get(reenviar);
    if (edicao === undefined || entrada === undefined || !edicao.novo) return;
    if (!podeReenviarRascunho(entrada)) return;
    setSegundosConfirmados((prev) => new Set(prev).add(reenviar));
    enviarSalvar(edicao, contaId, entrada.bloco.publicacao, true);
  }

  // The conflict modal reads the STORED draft at its id from the live snapshot
  // — both resolving buttons rebase on it, never on the 409's `conflitos`.
  const conflitoAberto =
    conflitoRascunho !== null && efetivas.has(conflitoRascunho.linkDocId) ? conflitoRascunho : null;
  // A published listing's conflict rebases on the stored LISTING while it is
  // still one the ERP may edit (a draft's, on the stored draft).
  const guardadoDoConflito =
    conflitoAberto === null ? undefined : vinculoPorId.get(conflitoAberto.linkDocId)?.data;
  const conflitoNoAnuncio =
    conflitoAberto !== null &&
    efetivas.get(conflitoAberto.linkDocId)?.alvo === ALVO_EDICAO_SHOPEE.anuncio;
  const servidorDoConflito =
    guardadoDoConflito !== undefined &&
    (conflitoNoAnuncio
      ? anuncioShopeeEditavel(guardadoDoConflito)
      : ehRascunhoShopee(guardadoDoConflito))
      ? guardadoDoConflito
      : null;

  /**
   * «Salvar mesmo assim»: re-send, rebased on the stored draft (an edit, even
   * after a create retry — rev. 2a #19) — but ONLY over what the modal showed.
   *
   * 1. The rows must still show what the re-send would overwrite
   *    (`conflitosAtualizadosDoRascunhoShopee` against the CURRENT snapshot's
   *    document). A writer that landed while the modal was open makes it
   *    answer the rows to show NOW: the modal refreshes (`renovado`) and
   *    NOTHING is sent — never an overwrite of a value nobody showed (rule 7).
   * 2. The rebase moves only the rows' fields (`listados`): an untouched field
   *    takes the stored value and never enters the patch; a changed field the
   *    rows do not name keeps the base the operator loaded, so a writer there
   *    is another 409, never a revert.
   *
   * The block's own gates are re-read too (the produto may have become a
   * virtual kit, the bits gone): this send skips `salvarDoBloco`.
   */
  function salvarMesmoAssim() {
    if (conflitoAberto === null || servidorDoConflito === null) return;
    const { linkDocId, conflitos } = conflitoAberto;
    const edicao = efetivas.get(linkDocId);
    const entrada = blocos.get(linkDocId);
    if (edicao === undefined || entrada === undefined) return;
    if (!podeReenviarRascunho(entrada)) {
      // The entry stays as typed; the block says why it cannot be saved now.
      setConflitoRascunho(null);
      return;
    }
    const atualizados = conflitosAtualizadosDoRascunhoShopee(edicao, servidorDoConflito, conflitos);
    if (atualizados !== null) {
      setConflitoRascunho({ ...conflitoAberto, conflitos: atualizados, renovado: true });
      return;
    }
    const campos = conflitos.map((c) => c.campo);
    const rebaseada = rebasearEdicaoRascunhoShopee(edicao, servidorDoConflito, [], campos);
    setEdicoes((prev) => new Map(prev).set(linkDocId, rebaseada));
    // Nothing left to send (the stored draft holds what was typed): close; the
    // clean entry is then read as gone and the block shows the stored draft.
    if (!enviarSalvar(rebaseada, entrada.contaId, entrada.bloco.publicacao, false)) {
      setConflitoRascunho(null);
    }
  }

  /**
   * «Usar o que está salvo»: the rows' fields take the stored values (base AND
   * form); an untouched field follows the stored draft too, so it never reads
   * as an edit. Nothing is sent.
   */
  function usarOQueEstaSalvo() {
    if (conflitoAberto === null || servidorDoConflito === null) return;
    const { linkDocId, conflitos } = conflitoAberto;
    const edicao = efetivas.get(linkDocId);
    setConflitoRascunho(null);
    if (edicao === undefined) return;
    const campos = conflitos.map((c) => c.campo);
    setEdicoes((prev) =>
      new Map(prev).set(
        linkDocId,
        rebasearEdicaoRascunhoShopee(edicao, servidorDoConflito, campos, campos),
      ),
    );
  }

  // ---- «Publicar» on a draft (#1911 P11). Every decision is `@/lib/shopee/rascunho`'s.

  /**
   * Open ONE draft's «Publicar» confirmation — from the block's button
   * (`atestacao: null`) or a refusal row's attestation exit — only while the
   * gate says yes NOW. The second-listing count is taken as it opens, by P10's
   * one function with the draft itself left out: a conta holding only REMOVED
   * listings is asked nothing (the route's set). Nothing is sent.
   */
  function abrirPublicacao(
    linkDocId: string,
    atestacao: ConfirmacaoDePublicacaoShopee['atestacao'],
  ) {
    const entrada = blocos.get(linkDocId);
    if (entrada === undefined || !podePublicarAgora(linkDocId)) return;
    setPublicacaoAberta({
      linkDocId,
      confirmacao: {
        segundoAnuncio: segundoAnuncioNaContaShopee(
          vinculosLidos ?? [],
          entrada.contaId,
          efetivas.values(),
          linkDocId,
        ),
        pausado: false,
        atestacao,
      },
    });
  }

  /**
   * The confirmation confirmed: sent only while it is THIS draft's, its block
   * still is one, and the gate still says yes (the reading may have moved).
   * A confirmation whose block is gone (published or discarded elsewhere) is
   * neither painted — no form renders it — nor sent: `blocos` no longer holds
   * the link.
   */
  function confirmarPublicacao(linkDocId: string, pausado: boolean) {
    const aberta = publicacaoAberta;
    const entrada = blocos.get(linkDocId);
    if (aberta?.linkDocId !== linkDocId || entrada === undefined) return;
    if (!podePublicarAgora(linkDocId)) return;
    setPublicacaoAberta(null);
    enviarPublicacao(entrada.contaId, linkDocId, { ...aberta.confirmacao, pausado });
  }

  function cancelarPublicacao(linkDocId: string) {
    setPublicacaoAberta((aberta) => (aberta?.linkDocId === linkDocId ? null : aberta));
  }

  /**
   * Send ONE draft's publish under the one-write lock — by `linkDocId` alone
   * (`corpoPublicarRascunhoShopee`), each flag only because the operator gave
   * it: `confirmarSegundoAnuncio` after the D15 warning, and — after a
   * Seller-Centre attestation — the attestation ITSELF, so the body carries
   * `confirmarCriacaoIncerta` WITH the outcome the exit promised
   * (`criacaoIncertaAdota`: the listing it adopts, `[]` for a create — §I1):
   * a look-up that sees otherwise now refuses with nothing sent, and its fresh
   * row replaces this outcome (`respondeAtestacao` words it). Every answer
   * ends in exactly one of:
   *
   *  - a 2xx — the 200 or the 202 — recorded with the REQUEST's «Criar
   *    pausado» (`pedidoRascunho`): once published the link is no draft, and a
   *    200 is no proof of a create (#14); the 202's wait is the block's
   *    reading, worded on every render (#7);
   *  - a 409 `rascunhoContaJaTemAnuncio` — the SAME confirmation again, its
   *    count from `detalhes.vinculos`, everything else as sent (K1-4);
   *  - no answer to trust — `sem-resposta`, never «falhou» (#15);
   *  - a 409 `publicacaoExpirada` or a coded non-limit 502 — `parada`, held
   *    WITHOUT a sentence: the panel words it on every render over the block's
   *    CURRENT reading (`livre` and `incerta` need opposite exits, §I2);
   *  - a 409 `rascunhoJaPublicado` — the link is no draft any more; worded by
   *    whether THIS request was attested (§I4: the confirmation had no effect,
   *    nothing was created or changed), never re-sent;
   *  - a definite answer about the draft (`falhaDaPublicacaoDoRascunhoShopee`),
   *    else the publish's own reading (`desfechoDaFalha`: the 422 rows, the
   *    quota pause, the channel's ladder) — so a draft's 404 never reads as a
   *    live link's «não pertence mais a esta conta».
   *
   * A failed ID-token refresh is `executar`'s pt-BR outcome (G1).
   */
  function enviarPublicacao(
    contaId: string,
    linkDocId: string,
    pedido: ConfirmacaoDePublicacaoShopee,
  ) {
    const corpo = corpoPublicarRascunhoShopee({
      contaId,
      produtoId,
      linkDocId,
      pausado: pedido.pausado,
      confirmarSegundoAnuncio: pedido.segundoAnuncio !== null,
      atestacao: pedido.atestacao,
    });
    void executar(
      linkDocId,
      'publicar',
      async (c) => {
        definirResultado(linkDocId, null);
        try {
          const resposta = await c.publicar(corpo);
          invalidarModelos();
          return { tipo: 'publicado', resposta, pedidoRascunho: { pausado: pedido.pausado } };
        } catch (err) {
          if (err instanceof ShopeeClientHttpError || err instanceof ShopeeClientNetworkError) {
            const falha = falhaDaPublicacaoDoRascunhoShopee(err);
            if (falha === null) return desfechoDaFalha(err, corpo);
            switch (falha.tipo) {
              case 'segundo-anuncio':
                setPublicacaoAberta({
                  linkDocId,
                  confirmacao: {
                    ...pedido,
                    segundoAnuncio: existentesDosVinculosShopee(falha.vinculos),
                  },
                });
                return null;
              case 'sem-resposta':
                return { tipo: 'sem-resposta' };
              case 'expirada':
              case 'interrompida':
                return { tipo: 'parada', parada: falha };
              case 'ja-publicado':
                // Worded by what THIS request was (§I4): an attested one's
                // confirmation had no effect. The confirmation is already
                // closed and the refusal rows (with their exits) are replaced,
                // so nothing offers the same attestation again.
                return {
                  tipo: 'falha',
                  mensagem: fraseDoRascunhoJaPublicadoNaPublicacaoShopee(pedido.atestacao !== null),
                };
              case 'mensagem':
                return { tipo: 'falha', mensagem: falha.mensagem };
              default: {
                // Exhaustive: a reading added to the lib is a TYPE error here,
                // never a silent fall-through into `throw err` below.
                const semLeitura: never = falha;
                return semLeitura;
              }
            }
          }
          // A `FirebaseError` (the ID token, refreshed before the request
          // leaves) is `executar`'s definite outcome, in pt-BR
          // (`fraseDaSessaoShopee`); anything else is not ours.
          throw err;
        }
      },
      corpo,
    );
  }

  /**
   * A refusal row's Seller-Centre exit (`saidasDoProblemaShopee`):
   * `publicar-atestando` opens the SAME confirmation and gate as the block's
   * «Publicar» — never a bare re-send (K2-13); `descartar-atestando` opens the
   * discard confirmation with its warning, then sends the HELD projection with
   * `confirmarCriacaoIncerta: true`.
   */
  function saidaDoProblema(linkDocId: string, saida: SaidaDoProblemaShopee) {
    if (saida.tipo === 'publicar-atestando') {
      abrirPublicacao(linkDocId, saida);
      return;
    }
    const entrada = blocos.get(linkDocId);
    if (entrada === undefined || entrada.link === null || !entrada.bloco.podeDescartar) return;
    setDescarte({
      contaId: entrada.contaId,
      linkDocId,
      tipo: entrada.bloco.descarte,
      projecao: projecaoGuardadaDoRascunhoShopee(efetivas.get(linkDocId) ?? null, entrada.link),
      atestado: { aviso: saida.aviso },
    });
  }

  /**
   * A draft block's outcome inputs — `null` once the link is no draft this tab
   * decides, and for a PUBLISHED listing's block (its refusal rows are a live
   * listing's: no attestation exit, no draft wording).
   */
  function desfechoDoRascunhoDe(linkDocId: string): DesfechoDoRascunhoShopee | null {
    const entrada = blocos.get(linkDocId);
    if (entrada === undefined || entrada.bloco.alvo !== ALVO_EDICAO_SHOPEE.rascunho) return null;
    return {
      publicacao: entrada.bloco.publicacao,
      nowMs: relogioRascunho,
      // The SKU the uncertain attempt SENT — the schemas' reading, never the
      // record's field read raw (`null` = unknown, `''` = sent with none).
      skuEnviado: janelaDaCriacaoIncertaShopee(entrada.link)?.sku ?? null,
      podePublicar: podePublicarAgora(linkDocId),
      podeDescartar: entrada.bloco.podeDescartar,
      // The STORED draft's channels (what its «Publicar» sent) — never the
      // form's: an unsaved switch to «Automática» routes nothing differently.
      logisticaEscolhida: entrada.link !== null && logisticaEscolhidaNoRascunhoShopee(entrada.link),
      onSaida: (saida) => saidaDoProblema(linkDocId, saida),
    };
  }

  /**
   * ONE block's form: a draft's (its decision, the inputs it reads and its
   * handlers) or — branched on the block's `alvo` BEFORE the publish decision
   * is looked up, since a published listing has none (critique #1) — a
   * PUBLISHED listing's, which shares every field and handler but «Publicar»,
   * «Descartar» and the pendências.
   */
  function propsDoRascunho(conta: ContaShopee, linkDocId: string): PropsDoFormularioShopee | null {
    const entrada = blocos.get(linkDocId);
    if (entrada === undefined) return null;
    if (entrada.bloco.alvo === ALVO_EDICAO_SHOPEE.anuncio) {
      return propsDoAnuncio(conta, linkDocId, entrada);
    }
    const decisaoDePublicar = decisoesDePublicar.get(linkDocId);
    if (decisaoDePublicar === undefined) return null;
    const { link, bloco, podeEditar, permiteDescarte } = entrada;
    const edicao = efetivas.get(linkDocId) ?? null;
    // Typed as the DRAFT's props (never the union): its handlers are contextually typed by it.
    const props: RascunhoShopeeProps = {
      modo: 'rascunho',
      db,
      // A tab whose conta document is not found (or not read yet) hands NO
      // conta: the pickers then read nothing apps/shopee could only 404.
      contaId: conta.encontrada ? conta.id : null,
      contaNome: conta.nome,
      linkDocId,
      produtoId,
      // The WATCHED produto document's stamp (`saveRecord` writes it on every
      // save): the Logística section reads the channels again after a save.
      revisaoDoProduto: produto?.ultimaModificacao ?? null,
      bloco,
      // §H Q1's "stored" brand: the HELD projection's (a local draft has none).
      marcaGuardada: link === null ? null : projecaoGuardadaDoRascunhoShopee(edicao, link).marca,
      textosDoProduto,
      limites: limitesDoBloco(entrada),
      divergencias:
        edicao === null || link === null ? [] : divergenciasDoServidorShopee(edicao, link),
      podeEditar,
      somenteDescartar: !podeEditar && permiteDescarte,
      emVoo:
        emVoo !== null && emVoo.linkDocId === linkDocId && ehAcaoDoBlocoRascunho(emVoo.acao)
          ? emVoo.acao
          : null,
      resultado: resultadosRascunho.get(linkDocId) ?? null,
      onCampo: <C extends CampoSimplesDoFormularioRascunhoShopee>(
        campo: C,
        valor: FormularioRascunhoShopee[C],
      ) => definirCampo(linkDocId, campo, valor),
      atributos: atributosDoBloco(entrada, edicao, conta.encontrada),
      onAtributo: (attributeId, edicaoDoAtributo) =>
        definirAtributo(linkDocId, attributeId, edicaoDoAtributo),
      onSalvar: () => salvarDoBloco(linkDocId),
      onDesfazer: () => desfazerRascunho(linkDocId),
      revisaoDoDesfazer: desfeitos.get(linkDocId) ?? 0,
      onDescartar: (tipo) => pedirDescarte(linkDocId, tipo),
      decisaoDePublicar,
      falhaDaLeitura: falhaDaLeituraDoBloco(entrada, decisaoDePublicar),
      onPublicar: () => abrirPublicacao(linkDocId, null),
      confirmacaoDePublicacao:
        publicacaoAberta?.linkDocId === linkDocId ? publicacaoAberta.confirmacao : null,
      onConfirmarPublicacao: (pausado) => confirmarPublicacao(linkDocId, pausado),
      onCancelarPublicacao: () => cancelarPublicacao(linkDocId),
    };
    return props;
  }

  /**
   * A PUBLISHED listing's form (PR3). Its `emVoo` maps ONLY its save: the
   * action row's «Republicar» is `'publicar'` on this same link, and its
   * spinner must never land on the form's «Salvar».
   */
  function propsDoAnuncio(
    conta: ContaShopee,
    linkDocId: string,
    entrada: BlocoDoEditor,
  ): PropsDoAnuncioShopee {
    const { link, bloco, podeEditar } = entrada;
    const edicao = efetivas.get(linkDocId) ?? null;
    return {
      modo: 'anuncio',
      db,
      contaId: conta.encontrada ? conta.id : null,
      contaNome: conta.nome,
      linkDocId,
      produtoId,
      revisaoDoProduto: produto?.ultimaModificacao ?? null,
      bloco,
      marcaGuardada: link === null ? null : projecaoGuardadaDoRascunhoShopee(edicao, link).marca,
      limites: limitesDoBloco(entrada),
      divergencias:
        edicao === null || link === null ? [] : divergenciasDoServidorShopee(edicao, link),
      podeEditar,
      emVoo:
        emVoo !== null && emVoo.linkDocId === linkDocId && emVoo.acao === 'salvar-rascunho'
          ? 'salvar-rascunho'
          : null,
      resultado: resultadosRascunho.get(linkDocId) ?? null,
      onCampo: <C extends CampoSimplesDoFormularioRascunhoShopee>(
        campo: C,
        valor: FormularioRascunhoShopee[C],
      ) => definirCampo(linkDocId, campo, valor),
      atributos: atributosDoBloco(entrada, edicao, conta.encontrada),
      onAtributo: (attributeId, edicaoDoAtributo) =>
        definirAtributo(linkDocId, attributeId, edicaoDoAtributo),
      onSalvar: () => salvarDoBloco(linkDocId),
      onDesfazer: () => desfazerRascunho(linkDocId),
      revisaoDoDesfazer: desfeitos.get(linkDocId) ?? 0,
    };
  }

  /** The published-listing block of `linkDocId` this render, or `undefined`. */
  function blocoDoAnuncio(linkDocId: string): BlocoDoEditor | undefined {
    const entrada = blocos.get(linkDocId);
    return entrada?.bloco.alvo === ALVO_EDICAO_SHOPEE.anuncio ? entrada : undefined;
  }

  /** What a refusal row offers on a published listing's form — `null` with no such form. */
  function formularioDoAnuncioDe(linkDocId: string): FormularioDoAnuncioShopee | null {
    const entrada = blocoDoAnuncio(linkDocId);
    return entrada === undefined
      ? null
      : { logisticaConfiavel: !entrada.bloco.logisticaPorImportar };
  }

  /** The published listing's ERP-side edit as its action row reads it — `null` with no such form. */
  function edicaoDoAnuncioDe(linkDocId: string): EdicaoDoAnuncioNaTela | null {
    const entrada = blocoDoAnuncio(linkDocId);
    if (entrada === undefined) return null;
    return {
      suja: entrada.bloco.sujo,
      aguardandoEco: (efetivas.get(linkDocId)?.salvo ?? null) !== null,
    };
  }

  /**
   * «Descartar alterações não enviadas»: its confirmation, holding the
   * revision the operator SAW now (critique #6) — only on an editable listing
   * that holds unsent edits with a readable revision, and never while its form
   * is dirty or a save awaits its echo (the revision read here could be stale:
   * the route would answer 409, and a dirty entry would sit over the reloaded
   * content). Nothing is sent.
   */
  function pedirDescarteDasEdicoes(contaId: string, linkDocId: string) {
    const link = vinculoPorId.get(linkDocId)?.data ?? null;
    const revisao = revisaoDeEdicaoErpShopee(link);
    if (revisao === null || !anuncioShopeeEditavel(link) || !edicaoErpPendenteShopee(link)) return;
    const tela = edicaoDoAnuncioDe(linkDocId);
    if (tela === null || tela.suja || tela.aguardandoEco) return;
    setDescarteDasEdicoes({ contaId, linkDocId, revisao });
  }

  /**
   * The unsent edits' discard confirmed: re-read against the LIVE listing — a
   * listing that changed while the dialog was open (its revision moved, it
   * holds nothing unsent, it stopped being editable) closes it with a notice
   * and sends NOTHING; otherwise the CAPTURED revision goes to the route under
   * the one-write lock. A 2xx is a toast (`descartado` or not); a refusal is
   * the form's sentence (`falhaDoDescarteDasEdicoesShopee`: the route's own
   * sentence, or «sem resposta confirmada» when nothing can be known).
   */
  function confirmarDescarteDasEdicoes() {
    const aberto = descarteDasEdicoes;
    setDescarteDasEdicoes(null);
    if (aberto === null) return;
    const { contaId, linkDocId, revisao } = aberto;
    const link = vinculoPorId.get(linkDocId)?.data ?? null;
    if (
      !anuncioShopeeEditavel(link) ||
      !edicaoErpPendenteShopee(link) ||
      revisaoDeEdicaoErpShopee(link) !== revisao
    ) {
      notifications.show({ color: 'orange', message: FRASE_DESCARTE_EDICOES_ANUNCIO_MUDOU_SHOPEE });
      return;
    }
    const tela = edicaoDoAnuncioDe(linkDocId);
    if (tela === null || tela.suja || tela.aguardandoEco || bloqueadas) return;
    void executar(linkDocId, 'descartar-edicoes', async (c) => {
      definirResultado(linkDocId, null);
      try {
        const resposta = await c.descartarEdicoesAnuncio({
          integracaoId: contaId,
          produtoId,
          linkDocId,
          revisao,
        });
        notifications.show(
          resposta.descartado
            ? { color: 'green', message: FRASE_EDICOES_DESCARTADAS_SHOPEE }
            : { color: 'blue', message: FRASE_NADA_A_DESCARTAR_SHOPEE },
        );
        return null;
      } catch (err) {
        if (err instanceof ShopeeClientHttpError || err instanceof ShopeeClientNetworkError) {
          definirResultado(linkDocId, falhaDoDescarteDasEdicoesShopee(err));
          return null;
        }
        if (err instanceof FirebaseError) return falhaDeSessao(linkDocId, err);
        throw err;
      }
    });
  }

  const rascunhos: RascunhosShopee = {
    estadoNovoAnuncio,
    novoAnuncio,
    locaisDe: (contaId) => locais.get(contaId) ?? [],
    propsDe: propsDoRascunho,
    avisoDe: (linkDocId) => avisosSobreBloco.get(linkDocId) ?? null,
    avisosSemBlocoDe: (contaId) => avisosSemBloco.filter((a) => a.contaId === contaId),
    dispensarAviso: (linkDocId) => largarEdicao(linkDocId),
    desfechoDoRascunhoDe,
    formularioDoAnuncioDe,
    edicaoDoAnuncioDe,
    destinosDasSuperficies,
  };

  // Plain, not memoised: the dirty marks change with every keystroke.
  const tabItems: ContaTabItem[] = abas.map(({ conta, vinculos }) => ({
    id: conta.id,
    label: conta.nome,
    badge: (
      <Badge color="gray" variant="light" size="sm">
        {vinculos.length === 0 ? 'Sem anúncio' : `${String(vinculos.length)} anúncio(s)`}
      </Badge>
    ),
    dirty: contasSujas.has(conta.id),
  }));

  /** The first tab holding a listing opens first — beats the first name with nothing. */
  const contaInicial = useMemo(
    () => abas.find((a) => a.vinculos.length > 0)?.conta.id ?? null,
    [abas],
  );

  if (permLoading || (produtoSnap.data === undefined && produtoSnap.error == null)) {
    return <Carregando mensagem="Carregando o produto e as permissões da Shopee…" />;
  }

  if (produtoSnap.error) {
    return (
      <Alert color="red" variant="light">
        Erro ao carregar o produto: {produtoSnap.error.message}
      </Alert>
    );
  }

  if (paiId !== null) {
    return (
      <Alert color="blue" variant="light" data-testid="shopee-variacao-filha">
        Os anúncios da Shopee ficam no produto pai.{' '}
        <Anchor component={Link} href={`/produtos/${paiId}/editar`} size="sm">
          Abrir o produto pai
        </Anchor>
      </Alert>
    );
  }

  if (!canRead) {
    return (
      <Text size="sm" c="dimmed">
        Requer permissão de leitura em integrações para ver os anúncios da Shopee.
      </Text>
    );
  }

  const erro = contasSnap.error ?? linksSnap.error ?? contasForaQuery.error;
  if (erro) {
    return (
      <Alert color="red" variant="light">
        Erro ao carregar os anúncios da Shopee: {erro.message}
      </Alert>
    );
  }

  // R1: `data === undefined` — a re-listen after a hidden spell keeps `data`.
  // ⚠️ The by-id lookup gates NOTHING: its key changes whenever a link names a
  // new off-page conta, and a spinner there would unmount `ContaTabs` (losing
  // the selected conta) on a data change. Its pending ids read "carregando…".
  if (contasSnap.data === undefined || linksSnap.data === undefined) {
    return <Carregando mensagem="Carregando as contas e os anúncios da Shopee…" />;
  }

  if (abas.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        Nenhuma conta Shopee cadastrada.{' '}
        <Anchor component={Link} href="/canais/shopee" size="sm">
          Cadastrar em Canais de venda
        </Anchor>
        .
      </Text>
    );
  }

  const contasPorId = new Map(abas.map((a) => [a.conta.id, a]));
  // The discard confirmation is painted only while this render still offers
  // it (`descarteAindaOferecido`): one that is no longer offered CLOSES —
  // never a dead button under a sentence that stopped being true. The block
  // itself then says why (published, or the publish notice). Closed for good:
  // a lock released later never re-opens it on its own.
  const descarteNaTela = descarteAindaOferecido(descarte);
  if (descarte !== null && descarteNaTela === null) setDescarte(null);
  // A saved draft's discard is a write: held by the lock.
  const descarteBloqueado =
    descarteNaTela !== null && descarteNaTela.tipo !== 'local' && bloqueadas;
  const estadoSegundoAnuncio =
    segundoAnuncio === null ? null : estadoNovoAnuncio(segundoAnuncio.contaId);

  return (
    <Stack gap="sm">
      {linksSnap.data.length >= MAX_LINKS && (
        <Alert color="yellow" variant="light" data-testid="shopee-limite-anuncios">
          Este produto tem {MAX_LINKS} anúncios da Shopee ou mais. A lista abaixo está truncada —
          nem todos aparecem.
        </Alert>
      )}
      <ContaTabs
        items={tabItems}
        defaultId={contaInicial}
        testIdPrefix="shopee"
        renderPanel={(contaId) => {
          const aba = contasPorId.get(contaId);
          if (!aba) return null;
          return (
            <ContaShopeePanel
              db={db}
              produtoId={produtoId}
              conta={aba.conta}
              vinculos={aba.vinculos}
              contaDoAnuncioLegivel={aba.conta.id !== CHAVE_SEM_CONTA}
              tabelaMedidas={tabelaMedidas}
              agoraMs={agoraMs}
              modelosAbertos={modelosAbertos}
              onAlternarModelos={alternarModelos}
              produtoEhKit={produto?.ehKit === true}
              acoes={aba.conta.encontrada ? acoes : semAcoes}
              rascunhos={rascunhos}
            />
          );
        }}
      />
      {/* A pause stops a live sale, so it is confirmed. It is immediate on
          confirm and never staged behind the produto's save: the write is not
          the form's — it is Shopee's, through apps/shopee. */}
      <Modal
        opened={alvoDaPausa !== null}
        onClose={() => setAlvoDaPausa(null)}
        title="Pausar anúncio"
        centered
      >
        <Stack gap="md">
          <Text size="sm">
            O anúncio deixa de vender na Shopee até ser reativado. Na Shopee o anúncio é a família
            inteira: todas as variações dele param juntas.
          </Text>
          <Group justify="flex-end" gap="sm">
            <Button type="button" variant="default" onClick={() => setAlvoDaPausa(null)}>
              Cancelar
            </Button>
            <Button
              type="button"
              color="orange"
              // The link may have been rewritten since "Pausar anúncio" opened this.
              // The plain Set, never `acoes.enderecavel`: `acoes` carries the
              // handlers that hold the lock ref, which a render must not read.
              disabled={
                bloqueadas || alvoDaPausa === null || !enderecaveis.has(alvoDaPausa.linkDocId)
              }
              onClick={() => {
                if (alvoDaPausa === null) return;
                setAlvoDaPausa(null);
                definirStatus(
                  alvoDaPausa.contaId,
                  alvoDaPausa.linkDocId,
                  ACAO_STATUS_ANUNCIO.pausar,
                );
              }}
            >
              Pausar
            </Button>
          </Group>
        </Stack>
      </Modal>
      <RecriarVariacoesShopeeModal
        pendente={recriacaoPendente}
        // The plain Set, for the pause confirmation's reason.
        bloqueado={
          bloqueadas || recriacaoPendente === null || !enderecaveis.has(recriacaoPendente.linkDocId)
        }
        onConfirmar={confirmarRecriacao}
        onFechar={() => setRecriacaoPendente(null)}
      />
      {/* A kit create makes a NEW listing on Shopee, so it is confirmed — with
          the recipe it will send and the principal pick. */}
      <KitNativoShopeeModal
        alvo={alvoDoKit}
        link={
          alvoDoKit === null || alvoDoKit.linkDocId === null
            ? null
            : (linksSnap.data.find((l) => l.id === alvoDoKit.linkDocId)?.data ?? null)
        }
        receita={receitaDoKit}
        principal={
          alvoDoKit === null
            ? null
            : (principais.get(alvoDoKit.linkDocId ?? chaveDaContaShopee(alvoDoKit.contaId)) ?? null)
        }
        onPrincipal={(principal) => {
          if (alvoDoKit === null) return;
          const chave = alvoDoKit.linkDocId ?? chaveDaContaShopee(alvoDoKit.contaId);
          setPrincipais((prev) => new Map(prev).set(chave, principal));
        }}
        pausado={kitPausado}
        onPausado={setKitPausado}
        // Every kit create reads the SAVED produto and freezes its recipe.
        produtoSujo={produtoSujo}
        // The link may have been rewritten since the arm opened this — the
        // plain Set again, for the pause confirmation's reason. A first create
        // (#1912) instead re-asks the dispatcher's rule of the live snapshot.
        bloqueado={
          bloqueadas ||
          (alvoDoKit !== null &&
            ((incertoNaTela(alvoDoKit.contaId)?.pendente ?? false) ||
              (alvoDoKit.linkDocId === null
                ? !ofereceKitNativoAgora(alvoDoKit.contaId)
                : !enderecaveis.has(alvoDoKit.linkDocId))))
        }
        onConfirmar={confirmarKit}
        onFechar={() => setAlvoDoKit(null)}
      />
      {/* The draft's 409 field diff — its buttons rebase on the STORED draft. */}
      <ConflitoRascunhoShopeeModal
        conflito={conflitoAberto}
        edicao={conflitoAberto === null ? null : (efetivas.get(conflitoAberto.linkDocId) ?? null)}
        servidorCarregado={servidorDoConflito !== null}
        salvando={
          conflitoAberto !== null &&
          emVoo !== null &&
          emVoo.linkDocId === conflitoAberto.linkDocId &&
          emVoo.acao === 'salvar-rascunho'
        }
        onSalvarMesmoAssim={salvarMesmoAssim}
        onUsarOQueEstaSalvo={usarOQueEstaSalvo}
        onCancelar={() => setConflitoRascunho(null)}
      />
      {/* D15: a second listing of the produto on one conta risks a duplicate
          (spam) mark, so it is confirmed — before «Novo anúncio», or after the
          create route refused it (409 `rascunhoContaJaTemAnuncio`). */}
      <Modal
        opened={segundoAnuncio !== null}
        onClose={() => setSegundoAnuncio(null)}
        title={TITULO_SEGUNDO_ANUNCIO_SHOPEE}
        centered
      >
        {segundoAnuncio !== null && estadoSegundoAnuncio !== null && (
          <Stack gap="md">
            <Text size="sm">{textoDoSegundoAnuncioShopee(segundoAnuncio.existentes)}</Text>
            {estadoSegundoAnuncio.tipo !== 'habilitado' && (
              <Text size="sm" c="dimmed">
                {estadoSegundoAnuncio.motivo}
              </Text>
            )}
            <Group justify="flex-end" gap="sm">
              <Button type="button" variant="default" onClick={() => setSegundoAnuncio(null)}>
                Cancelar
              </Button>
              <Button
                type="button"
                color="orange"
                disabled={estadoSegundoAnuncio.tipo !== 'habilitado'}
                onClick={confirmarSegundoAnuncio}
              >
                {ROTULO_CONFIRMAR_SEGUNDO_ANUNCIO_SHOPEE}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
      {/* A discard deletes the draft: confirmed. `atestar` (the reading is
          `incerta`, or the route said so) is the three-case Seller-Centre
          dialog: (a) and (b) re-send the SAME discard attested, (c) is text
          only — discarding there would lose the record the import adopts. A
          refusal row's attestation exit (#1911 P11, `atestado`) already IS
          the operator's case (b): the plain confirmation, with what stays on
          Shopee, sent attested. */}
      <Modal
        opened={descarteNaTela !== null}
        onClose={() => setDescarte(null)}
        title={
          descarteNaTela?.tipo === 'atestar' && descarteNaTela.atestado === null
            ? DIALOGO_DESCARTE_CRIACAO_INCERTA_SHOPEE.titulo
            : 'Descartar rascunho'
        }
        centered
      >
        {descarteNaTela !== null &&
          (descarteNaTela.tipo === 'atestar' && descarteNaTela.atestado === null ? (
            <Stack gap="md">
              <Text size="sm">{DIALOGO_DESCARTE_CRIACAO_INCERTA_SHOPEE.texto}</Text>
              {[
                DIALOGO_DESCARTE_CRIACAO_INCERTA_SHOPEE.naoExiste,
                DIALOGO_DESCARTE_CRIACAO_INCERTA_SHOPEE.existeVinculado,
              ].map((rotulo) => (
                <Button
                  key={rotulo}
                  type="button"
                  color="red"
                  variant="light"
                  disabled={descarteBloqueado}
                  onClick={() => confirmarDescarte(descarteNaTela, true)}
                  styles={ROTULO_EM_LINHAS}
                >
                  {rotulo}
                </Button>
              ))}
              <Alert color="blue" variant="light">
                {DIALOGO_DESCARTE_CRIACAO_INCERTA_SHOPEE.existeSemVinculo}
              </Alert>
              <Group justify="flex-end">
                <Button type="button" variant="default" onClick={() => setDescarte(null)}>
                  Cancelar
                </Button>
              </Group>
            </Stack>
          ) : (
            <Stack gap="md">
              <Text size="sm">
                {descarteNaTela.tipo === 'local'
                  ? FRASE_CONFIRMAR_DESCARTE_LOCAL_SHOPEE
                  : descarteNaTela.atestado !== null
                    ? FRASE_CONFIRMAR_DESCARTE_ATESTADO_SHOPEE
                    : FRASE_CONFIRMAR_DESCARTE_SHOPEE}
              </Text>
              {descarteNaTela.atestado?.aviso != null && (
                <Alert color="orange" variant="light">
                  {descarteNaTela.atestado.aviso}
                </Alert>
              )}
              <Group justify="flex-end" gap="sm">
                <Button type="button" variant="default" onClick={() => setDescarte(null)}>
                  Cancelar
                </Button>
                <Button
                  type="button"
                  color="red"
                  disabled={descarteBloqueado}
                  onClick={() =>
                    confirmarDescarte(descarteNaTela, descarteNaTela.atestado !== null)
                  }
                >
                  Descartar rascunho
                </Button>
              </Group>
            </Stack>
          ))}
      </Modal>
      {/* A published listing's unsent ERP edits (PR3): the discard replaces
          the stored content with Shopee's, so it is confirmed. The confirm
          sends the revision captured when this opened. */}
      <Modal
        opened={descarteDasEdicoes !== null}
        onClose={() => setDescarteDasEdicoes(null)}
        title={TITULO_DESCARTAR_EDICOES_SHOPEE}
        centered
      >
        <Stack gap="md" data-testid="shopee-descartar-edicoes-modal">
          <Text size="sm">{FRASE_CONFIRMAR_DESCARTE_EDICOES_SHOPEE}</Text>
          <Group justify="flex-end" gap="sm">
            <Button type="button" variant="default" onClick={() => setDescarteDasEdicoes(null)}>
              Cancelar
            </Button>
            <Button
              type="button"
              color="red"
              disabled={bloqueadas}
              onClick={confirmarDescarteDasEdicoes}
            >
              {ROTULO_CONFIRMAR_DESCARTE_EDICOES_SHOPEE}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

/** A long button label wraps instead of being cut (the three-case dialog's sentences). */
const ROTULO_EM_LINHAS = {
  root: { height: 'auto', paddingBlock: 6 },
  label: { whiteSpace: 'normal', textAlign: 'left' },
} as const;

function Carregando({ mensagem }: { mensagem: string }) {
  return (
    <Group justify="center" py="md" role="status">
      <Loader size="sm" />
      <Text size="sm" c="dimmed">
        {mensagem}
      </Text>
    </Group>
  );
}
