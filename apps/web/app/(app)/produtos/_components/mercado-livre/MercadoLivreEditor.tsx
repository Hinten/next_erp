'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useFormContext, useFormState } from 'react-hook-form';
import type { Firestore } from 'firebase/firestore';
import { FirebaseError } from 'firebase/app';
import { Alert, Anchor, Badge, Button, Group, Loader, Modal, Stack, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { notifications } from '@mantine/notifications';
import { PERM } from '@delfrance/auth';
import {
  ACAO_STATUS_ANUNCIO,
  INTEGRACAO_TIPO,
  PRODUTO_EXTRA_DATA_DOC_ID,
  type AcaoStatusAnuncio,
  type ProdutoMercadoLivreLink,
  type RecusaDimensoes,
  chaveComposicao,
  componentesValidosDoKit,
  dimensoesEfetivas,
  idFromRef,
  planejarDimensoesPublicacaoMl,
  produtoParaDimensoesArmazenado,
  temComposicaoDeKit,
  type FormaDimensoesMl,
} from '@delfrance/schemas';
import { buildQuery, limit, whereEqual } from '@delfrance/data';
import { useDocSnapshot, useSnapshot } from '@delfrance/data/hooks';

import { usePermission } from '@/lib/auth';
import { integracaoCollection } from '@/lib/data/integracaoCollection';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { produtoExtraDataCollection } from '@/lib/data/produtoExtraDataCollection';
import { produtoMercadoLivreLinkCollection } from '@/lib/data/produtoMercadoLivreLinkCollection';
import { tabelaDeMedidasCollection } from '@/lib/data/tabelaDeMedidasCollection';
import {
  MercadoLivreClientHttpError,
  MercadoLivreClientNetworkError,
  type MercadoLivreEnvioPrecoListing,
  type MercadoLivreReverificarMembro,
  useMercadoLivreClient,
} from '@/lib/mercado-livre/client';
import { isHttpUrl } from '@/lib/http/httpUrl';
import { flushListings } from '@/lib/mercado-livre/flushListings';
import {
  createListingDraft,
  descartarAnuncioRemovido,
  removeListing,
} from '@/lib/mercado-livre/listingDraft';
import { DEFAULT_LISTING_TYPE } from '@/lib/mercado-livre/listingFields';
import {
  anuncioRemovidoPorModeracao,
  dadosFiscaisSummary,
  estadoLabel,
  publishSummary,
  refMatchesIntegracao,
} from '@/lib/mercado-livre/listingLinks';
import { enviarEstoqueParaIntegracao } from '@/lib/marketplace/estoque/registry';
import type { StockPushIntegracao, StockPushRow } from '@/lib/marketplace/estoque/types';
import {
  resumoSalvarAnuncios,
  type ListingSaveOutcome,
} from '@/lib/mercado-livre/listingSaveOutcome';
import {
  avisoEnvioPrecos,
  avisoPrecoNaoEnviado,
  precoErpDaLinha,
  reducoesRetidas,
  type FamiliaParaPreco,
} from '@/lib/mercado-livre/precoRepublicar';
import { fetchMedidasParaDimensoes, medidasParaDimensoesQueryKey } from '@/lib/produtos/medidas';
import type { ListingSaveFn, MedidasDoAnuncio, MedidasDoAnuncioPorModelo } from './ListingForm';
import { BaixarPrecoModal } from './BaixarPrecoModal';
import { ContaPanel } from './ContaPanel';
import type { MotivoReverificacao } from './ListingStatusStrip';
import { ContaTabs } from '../marketplace/ContaTabs';
import { NovoAnuncioModal } from './NovoAnuncioModal';

/**
 * The produto editor's **Mercado Livre** tab: one card per registered ML account
 * (integração tipo 1) holding every listing that account has on this produto —
 * its live status, its editable fields, and the Publicar/Republicar action that
 * drives `POST /publicar` on the apps/mercado-livre backend.
 *
 * The link docs are read live and edited through their own transaction, so
 * listing edits are decoupled from the produto form's save — but they still ride
 * along with it, through the flush ref the page wires into `ObjectView`'s
 * `onAfterSave`. Live because the backend mutates these docs while the tab is
 * open: the `/publicar` route, the `items` status sync, and the price and stock
 * senders all write the same link doc.
 */

const SEM_MEDIDAS = {
  alturaCm: null,
  larguraCm: null,
  profundidadeCm: null,
  pesoBrutoKg: null,
  pesoLiquidoKg: null,
} as const;

/** Why a kit's weight/box cannot be published — the publish refusal, ahead of time (#2358). */
function recusaDoKit(r: RecusaDimensoes): string {
  const ids = r.ids.join(', ');
  switch (r.motivo) {
    case 'semCaixa':
      return `Nenhum componente tem altura, largura e profundidade, então a caixa do kit não pode ser calculada e a publicação será recusada. Preencha as medidas dos componentes: ${ids}.`;
    case 'ciclo':
      return `A composição contém o próprio kit (${r.ids.join(' → ')}) e a publicação será recusada. Corrija os componentes na aba Kit.`;
    case 'profundidade':
      return `Kits dentro de kits além do limite (${r.ids.join(' → ')}) — a publicação será recusada. Simplifique a composição na aba Kit.`;
    case 'naoCarregado':
      return `Não foi possível ler os componentes do kit (${ids}).`;
  }
}

/** How many Mercado Livre accounts the tab strip will show. */
const MAX_CONTAS = 50;

/**
 * How many link docs the tab reads for one produto.
 *
 * ⚠️ Deliberately NOT `MAX_CONTAS`. The two used to be one constant, on the
 * reasoning that "they must match, or an account past the link-doc cap would
 * falsely render as 'Não publicado'" — which held only while a produto carried
 * at most one anúncio per account. It no longer does, so a shared bound of 50
 * would start dropping links well before the 50th account, and the failure is
 * silent in exactly the way that comment warned about: a listing that exists
 * renders as absent, and "Novo anúncio" offers to make another one.
 *
 * Four per account is generous for a real catalogue, and the alert below says so
 * out loud when the cap is actually reached rather than truncating quietly.
 */
const MAX_LINKS = MAX_CONTAS * 4;

export interface MercadoLivreEditorProps {
  produtoId: string;
  db: Firestore;
  disabled?: boolean;
  /** True while any listing holds unsaved edits — feeds ObjectView's `extraDirty`. */
  onDirtyChange?: (dirty: boolean) => void;
  /**
   * Receives a closure that commits every pending listing edit, so the produto's
   * "Salvar alterações" saves the Mercado Livre tab too. Left null while the tab
   * has never been opened, which the page's `?.` call handles.
   */
  flushRef?: React.MutableRefObject<(() => Promise<void>) | null>;
}

export function MercadoLivreEditor({
  produtoId,
  db,
  disabled,
  onDirtyChange,
  flushRef,
}: MercadoLivreEditorProps) {
  const client = useMercadoLivreClient();
  // The backend publicar route is PERM.integracao.write-gated — gate the button
  // by the same bit so a viewer isn't offered an action that will 403.
  // `loading` is load-bearing: `usePermission` answers `allowed: false` WHILE it
  // loads, so without it the publish tooltip tells a fully-privileged operator
  // they lack permission on every page load (`publishDisabled.ts`).
  const { allowed: canPublish, loading: permLoading } = usePermission(PERM.integracao.write);
  // ⚠️ A DIFFERENT bit from the one above. Firestore gates a `produtoMercadoLivre`
  // doc by the parent produto's permissions (`subcollections.ts` copies
  // `produtoMeta.permissions` wholesale), so deleting a link doc needs
  // `d_produto` delete — not `integracao.write`, which governs the ML API calls.
  // Offering the control on the wrong bit would put the failure in the rules.
  const { allowed: canDelete } = usePermission(PERM.produto.delete);

  const contasQuery = useMemo(
    () =>
      buildQuery(integracaoCollection.ref(db, {}), [
        whereEqual('tipo', INTEGRACAO_TIPO.mercadoLivre),
        limit(MAX_CONTAS),
      ]),
    [db],
  );
  const contasSnap = useSnapshot(contasQuery);
  // Memoised so `contasOrdenadas` below re-sorts only when the snapshot does;
  // a bare `?? []` is a new array on every render.
  const contas = useMemo(() => contasSnap.data ?? [], [contasSnap.data]);

  const linksQuery = useMemo(
    () => buildQuery(produtoMercadoLivreLinkCollection.ref(db, { produtoId }), [limit(MAX_LINKS)]),
    [db, produtoId],
  );
  const linksSnap = useSnapshot(linksQuery);
  const links = useMemo(() => linksSnap.data ?? [], [linksSnap.data]);

  // Listing pictures are DERIVED from the produto's fotos at publish time — the
  // link doc has no picture field — so the count is what tells the operator, up
  // front, whether the publish will be blocked for "produto sem fotos" or will
  // silently drop everything past the 10th.
  //
  // The ref MUST be memoized: `useDocSnapshot`'s effect depends on `[ref]` and
  // `docRef()` returns a fresh object every call, so an inline ref tears the
  // `onSnapshot` listener down and re-subscribes on every render.
  const produtoDocRef = useMemo(() => produtoCollection.docRef(db, {}, produtoId), [db, produtoId]);
  const produtoSnap = useDocSnapshot(produtoDocRef);
  // `null` while the snapshot is still loading — NOT 0. Collapsing the two made
  // the "produto sem fotos" alert flash on every open (see `ListingDetails`).
  const produtoFotoCount = produtoSnap.loading ? null : (produtoSnap.data?.data.fotos?.length ?? 0);
  // Seeds a draft's title and the category suggestions. Empty until the
  // snapshot lands, which is why "Preparar anúncio" waits for it: the link
  // schema requires a non-empty `title`, so a draft built from '' would fail
  // its write-side parse rather than save something blank.
  const produtoNome = produtoSnap.data?.data.nome ?? '';
  // The listing's condição is derived from this, not edited per listing. Read
  // from the SAVED doc deliberately: publish sends the saved produto, so showing
  // an unsaved toggle would promise a value publish would not use — the same
  // reason the card already warns "a publicação envia os dados salvos".
  const produtoEhUsado = produtoSnap.data?.data.ehUsado ?? false;
  // The five fields publish turns into `WEIGHT` + `SELLER_PACKAGE_*`, shown
  // read-only per listing (`DimensoesPesoField`). Read from the SAVED doc for
  // the same reason as `produtoEhUsado` above.
  //
  // ⚠️ `null` while the snapshot loads — NOT an empty object. The field warns
  // when a value is missing, and an empty object is indistinguishable from a
  // produto nobody measured, so it would flash the warning on every open (the
  // `produtoFotoCount` lesson, three lines up).
  //
  // ⚠️ A kit with components (#2358) shows what publish SENDS: values COMPUTED
  // from its components, never the kit's stored copy. Read on demand through
  // the shared client loader, keyed on the recipes so editing the Kit tab
  // re-reads; still `null` while that read is pending, for the same flash reason.
  //
  // ⚠️ A kit FAMILY too: when any variation carries a recipe, publish replaces
  // the parent's values (`planejarDimensoesPublicacaoMl`, the SAME function
  // publish runs) — a legacy listing ships the heaviest/largest member, a User
  // Products one ships each kit member's own values. The children come from the
  // same `paiId ==` query the produto page already listens to (one SDK watch).
  const produtoRaiz = produtoSnap.data != null && !produtoSnap.data.data.paiId;
  const filhosQuery = useMemo(
    () =>
      produtoRaiz
        ? buildQuery(produtoCollection.ref(db, {}), [whereEqual('paiId', produtoId)])
        : null,
    [db, produtoId, produtoRaiz],
  );
  const filhosSnap = useSnapshot(filhosQuery);
  const filhosCarregados = !produtoRaiz || filhosSnap.data !== undefined;
  /** What the price sender would read for this produto — saved values only. */
  const familiaParaPreco: FamiliaParaPreco = {
    produtoId,
    precos: produtoRaiz ? produtoSnap.data?.data.precos : null,
    propagatePriceToChildren: produtoSnap.data?.data.propagatePriceToChildren,
    filhos: (filhosSnap.data ?? []).map((f) => ({ id: f.id, precos: f.data.precos })),
  };
  function tabelaDaConta(contaId: string): string | null {
    const ref = contas.find((c) => c.id === contaId)?.data.tabelaNormalOuterRef;
    return ref ? idFromRef(ref) : null;
  }
  const filhosKit = useMemo(
    () =>
      (filhosSnap.data ?? []).filter((f) =>
        temComposicaoDeKit(produtoParaDimensoesArmazenado(f.data)),
      ),
    [filhosSnap.data],
  );
  const chaveKit = useMemo(() => {
    const p = produtoSnap.data?.data;
    if (!p) return null;
    const propria = temComposicaoDeKit(produtoParaDimensoesArmazenado(p))
      ? chaveComposicao(Object.fromEntries(componentesValidosDoKit(p.componentesKit)))
      : null;
    if (propria == null && filhosKit.length === 0) return null;
    return [
      propria ?? '',
      ...filhosKit.map(
        (f) =>
          `${f.id}=${chaveComposicao(Object.fromEntries(componentesValidosDoKit(f.data.componentesKit)))}`,
      ),
    ].join('|');
  }, [produtoSnap.data, filhosKit]);
  const idsDaFamilia = useMemo(
    () =>
      filhosKit.length === 0
        ? [produtoId]
        : [produtoId, ...(filhosSnap.data ?? []).map((f) => f.id)],
    [produtoId, filhosKit, filhosSnap.data],
  );
  const kitQuery = useQuery({
    queryKey: [...medidasParaDimensoesQueryKey(idsDaFamilia), chaveKit] as const,
    queryFn: () => fetchMedidasParaDimensoes(db, idsDaFamilia),
    enabled: chaveKit != null,
  });
  const produtoMedidas = useMemo<MedidasDoAnuncioPorModelo | null>(() => {
    const p = produtoSnap.data?.data;
    if (!p || !filhosCarregados) return null;
    const ambos = (m: MedidasDoAnuncio): MedidasDoAnuncioPorModelo => ({
      legado: m,
      userProducts: m,
    });
    if (chaveKit == null) {
      return ambos({
        alturaCm: p.alturaCm,
        larguraCm: p.larguraCm,
        profundidadeCm: p.profundidadeCm,
        pesoBrutoKg: p.pesoBrutoKg,
        pesoLiquidoKg: p.pesoLiquidoKg,
      });
    }
    if (kitQuery.isError) {
      return ambos({
        ...SEM_MEDIDAS,
        calculadoDoKit: {
          recusa: 'Não foi possível ler os componentes do kit para calcular o peso e a caixa.',
        },
      });
    }
    if (!kitQuery.data) return null;
    const mapa = kitQuery.data;
    // `exigirCaixa`: the same question publish asks, so a kit publish would
    // refuse shows that refusal here instead of a package.
    if (filhosKit.length === 0) {
      const ef = dimensoesEfetivas(produtoId, mapa, { exigirCaixa: true });
      if (ef.origem === 'recusado') {
        return ambos({ ...SEM_MEDIDAS, calculadoDoKit: { recusa: recusaDoKit(ef) } });
      }
      const { alturaCm, larguraCm, profundidadeCm, pesoBrutoKg, pesoLiquidoKg } = ef.dimensoes;
      return ambos({
        alturaCm,
        larguraCm,
        profundidadeCm,
        pesoBrutoKg,
        pesoLiquidoKg,
        ...(ef.origem === 'kit' ? { calculadoDoKit: { recusa: null } } : {}),
      });
    }
    const pai = { id: produtoId, nome: p.nome ?? '', ehKit: p.ehKit };
    const filhos = (filhosSnap.data ?? []).map((f) => ({ id: f.id, nome: f.data.nome ?? f.id }));
    const deForma = (forma: FormaDimensoesMl, nota: string): MedidasDoAnuncio => {
      const plano = planejarDimensoesPublicacaoMl({
        forma,
        pai,
        filhos,
        efetiva: (id) => dimensoesEfetivas(id, mapa, { exigirCaixa: true }),
      });
      return {
        ...plano.pai,
        calculadoDoKit: {
          recusa: plano.issues.length > 0 ? plano.issues.join(' · ') : null,
          nota,
        },
      };
    };
    return {
      legado: deForma(
        'variacoes-legado',
        'Este anúncio envia um único pacote para todas as variações: o maior peso e a maior caixa entre elas, calculados pelos componentes de cada variação kit.',
      ),
      userProducts: deForma(
        'user-products',
        'Cada variação kit envia o peso e o pacote calculados pelos seus próprios componentes; estes são os valores do produto, usados pelas variações que não são kit.',
      ),
    };
  }, [
    produtoSnap.data,
    filhosCarregados,
    chaveKit,
    kitQuery.data,
    kitQuery.isError,
    produtoId,
    filhosKit,
    filhosSnap.data,
  ]);
  // ⚠️ `extraData.condicao` is the SECOND input publish resolves the condition
  // from (`resolveCondicaoAnuncio`), and it lives in its own singleton
  // subcollection — nothing about it is derivable from the produto doc. Without
  // it this tab showed "Novo" for a produto marked **Recondicionado** two tabs
  // away while the first publish sent `used`. Memoized for the same reason as
  // `produtoDocRef`: `docRef()` returns a fresh object per call, which would
  // re-subscribe the listener on every render.
  const extraDataRef = useMemo(
    () => produtoExtraDataCollection.docRef(db, { produtoId }, PRODUTO_EXTRA_DATA_DOC_ID),
    [db, produtoId],
  );
  const extraDataSnap = useDocSnapshot(extraDataRef);
  // null while loading, so the derivation falls through to the next tier rather
  // than asserting "novo" for a beat and flipping.
  const produtoCondicao = extraDataSnap.data?.data.condicao ?? null;
  // `extraData.marca` is the FIRST input publish resolves the listing's `BRAND`
  // from (`resolveMarcaAnuncio`), with the link's stored `BRAND` behind it.
  //
  // ⚠️ The two empties are NOT the same, and this is the one field where it
  // shows. `null` means the singleton has not landed — the comment on
  // `carregandoGeral` below is explicit that extraData resolves AFTER the first
  // render — while `''` means it landed and Marca is genuinely blank. Only the
  // second may raise "Falta preencher"; collapsing them flashes that warning on
  // every open, which is the `produtoMedidas` lesson above verbatim.
  //
  // ⚠️ An ERRORED snapshot is a THIRD state and must read as `null` too. It
  // stops loading with no data, so `?? ''` alone would report "landed and
  // blank" and nag the operator to fill a Marca that may well be filled — we
  // simply did not manage to read it.
  const produtoMarca =
    extraDataSnap.loading || extraDataSnap.error != null
      ? null
      : (extraDataSnap.data?.data.marca ?? '');

  // ⚠️ The produto's tabela de medidas — the third saved-doc input publish uses,
  // and the one that had NO surface on this tab at all (#1087). Without it a
  // domain mismatch between the tabela's guia and the anúncio's category was
  // invisible here and only spoke as ML's `Attribute [SIZE_GRID_ID] is missing`,
  // which names neither domain. Memoized ref for the same reason as
  // `produtoDocRef` above: a fresh object re-subscribes on every render.
  const tabelaDeMedidasId = produtoSnap.data?.data.tabelaDeMedidasModaUid
    ? idFromRef(produtoSnap.data.data.tabelaDeMedidasModaUid)
    : null;
  const tabelaDocRef = useMemo(
    () =>
      tabelaDeMedidasId == null
        ? null
        : tabelaDeMedidasCollection.docRef(db, {}, tabelaDeMedidasId),
    [db, tabelaDeMedidasId],
  );
  const tabelaSnap = useDocSnapshot(tabelaDocRef);
  /**
   * `null` = this produto names no tabela, or the doc has not landed yet — the
   * panel is not rendered either way. A produto that names one but whose doc is
   * MISSING is the same `null` here on purpose: publish reports that dangling
   * ref itself, with the doc id, and inventing a second half-informed message
   * for it on screen would only disagree with the first.
   */
  const tabelaMedidas = useMemo(
    () =>
      tabelaSnap.data == null
        ? null
        : {
            nome: tabelaSnap.data.data.nome,
            chartsMap: tabelaSnap.data.data.tabelasDeMedidasMercadoLivre ?? null,
          },
    [tabelaSnap.data],
  );

  /**
   * The publish in flight, if any.
   *
   * Names the LISTING, not just the account: a produto can carry several
   * anúncios on one account, so a bare conta id would spin every one of their
   * buttons. `withPrices` narrows it further — the two publish actions share one
   * handler, and without it both of a listing's buttons would light up and leave
   * the operator unable to tell which is running.
   *
   * `contaId` rides along because the account-level gates still read it.
   */
  const [publishing, setPublishing] = useState<{
    contaId: string;
    linkDocId: string;
    withPrices: boolean;
  } | null>(null);
  /** The conta whose draft is being created, if any. */
  const [criando, setCriando] = useState<string | null>(null);
  /** The conta whose "Novo anúncio" dialog is open, if any. */
  const [novoAnuncioConta, setNovoAnuncioConta] = useState<string | null>(null);
  /** The link doc the operator is being asked to confirm removing, if any. */
  const [excluirAlvo, setExcluirAlvo] = useState<string | null>(null);
  /** The link doc whose delete is in flight, if any. */
  const [excluindo, setExcluindo] = useState<string | null>(null);
  /** The link doc the operator is being asked to confirm discarding (#1226). */
  const [descartarAlvo, setDescartarAlvo] = useState<string | null>(null);
  /** The link doc whose descarte is in flight, if any. */
  const [descartando, setDescartando] = useState<string | null>(null);
  /** The link doc id currently being re-checked against ML (#781), if any. */
  const [rechecking, setRechecking] = useState<string | null>(null);
  /** The link doc whose status change is in flight, if any — single-flight. */
  const [alterandoStatus, setAlterandoStatus] = useState<string | null>(null);
  /** The link doc whose fiscal-data send is in flight, if any (#745). */
  const [enviandoDadosFiscais, setEnviandoDadosFiscais] = useState<string | null>(null);
  const [migrando, setMigrando] = useState<string | null>(null);
  const [migrarAlvo, setMigrarAlvo] = useState<{
    integracaoId: string;
    linkDocId: string;
    itemId: string;
  } | null>(null);
  /**
   * The pause the operator is being asked to confirm, if any.
   *
   * ⚠️ Only a PAUSE is confirmed. It stops a live sale, so it earns the extra
   * click; reactivating puts a listing back on air, which is both the safer
   * direction and the one an operator reaches for to undo a mistake.
   */
  const [pausarAlvo, setPausarAlvo] = useState<{ contaId: string; linkDocId: string } | null>(null);
  /** The price decreases waiting for the operator's yes, if any. */
  const [reducaoAlvo, setReducaoAlvo] = useState<{
    integracaoId: string;
    linhas: MercadoLivreEnvioPrecoListing[];
  } | null>(null);
  /** Is the confirmed decrease being sent? */
  const [baixandoPreco, setBaixandoPreco] = useState(false);
  /** The link doc id whose public ML URL is being resolved, if any. */
  const [abrindoAnuncio, setAbrindoAnuncio] = useState<string | null>(null);
  /**
   * Listing URLs resolved from ML this session, keyed by link doc id.
   *
   * Only User-Products listings ever land here — a legacy one is a pure string
   * transform the strip does itself. It is component state and not a Firestore
   * field on purpose — see the ⚠️ in `apps/mercado-livre/lib/marketplace/anuncios/anuncioUrl.ts`: a persisted
   * URL is a cache that can go stale silently, and it costs one request to
   * resolve.
   */
  const [urlPorLink, setUrlPorLink] = useState<Record<string, string>>({});
  /** The conta whose stock push is in flight (#819), if any. */
  const [sendingStock, setSendingStock] = useState<string | null>(null);
  /**
   * The last push outcome per LISTING, keyed by link doc id. Rendered inline in
   * each anúncio block rather than as a toast, because a conta can hold several
   * listings on one produto and one toast could only describe one of them.
   */
  const [stockResultByLink, setStockResultByLink] = useState<Record<string, StockPushRow>>({});
  /**
   * 422 ML_PUBLISH_BLOCKED issue lists, keyed by LINK DOC id so they render
   * inline beside the listing that was refused instead of as a transient toast.
   *
   * Per listing rather than per account since publishing became per listing: a
   * 422 describes one publish, and keying it by conta painted every sibling
   * listing's fields red for a rejection that was never about them.
   */
  const [blockedIssues, setBlockedIssues] = useState<Record<string, string[]>>({});
  /** What "Novo anúncio" will use, per conta, while its dialog is open. */
  const [listingTypeByConta, setListingTypeByConta] = useState<Record<string, string>>({});

  // Which listings hold unsaved edits. A Set rather than a boolean because the
  // publish gate is per-account: an unsaved edit on account A must not block a
  // publish to account B.
  const [dirtyIds, setDirtyIds] = useState<ReadonlySet<string>>(() => new Set());
  const handleDirtyChange = useCallback((linkDocId: string, dirty: boolean) => {
    setDirtyIds((prev) => {
      // Returning the SAME set when nothing changed keeps this out of the render
      // loop — every ListingForm reports on mount and after every reset.
      if (prev.has(linkDocId) === dirty) return prev;
      const next = new Set(prev);
      if (dirty) next.add(linkDocId);
      else next.delete(linkDocId);
      return next;
    });
  }, []);

  // Which listings are still loading the metadata their form is made of. Same
  // shape as `dirtyIds` above and for the same reason: the gate is per-account,
  // so account A's half-loaded attribute grid must not block a publish to B.
  const [loadingIds, setLoadingIds] = useState<ReadonlySet<string>>(() => new Set());
  const handleLoadingChange = useCallback((linkDocId: string, loading: boolean) => {
    setLoadingIds((prev) => {
      // Identity-preserving, exactly like `handleDirtyChange`: every ListingForm
      // reports on mount and on every query transition, and a fresh Set each
      // time is an infinite render loop.
      if (prev.has(linkDocId) === loading) return prev;
      const next = new Set(prev);
      if (loading) next.add(linkDocId);
      else next.delete(linkDocId);
      return next;
    });
  }, []);

  const anyDirty = dirtyIds.size > 0;
  useEffect(() => {
    onDirtyChange?.(anyDirty);
  }, [anyDirty, onDirtyChange]);
  useEffect(
    () => () => {
      // Unmounting the tab must not leave the page's leave-guard armed forever.
      onDirtyChange?.(false);
    },
    [onDirtyChange],
  );

  // Each listing form registers ONE save closure, invoked with the mode that
  // decides how a failure is reported: `'flush'` throws `AfterSaveBlockedError`
  // for `ObjectView`'s `onAfterSave`, `'button'` notifies and swallows.
  const flushesRef = useRef(new Map<string, ListingSaveFn>());
  const registerFlush = useCallback((linkDocId: string, save: ListingSaveFn | null) => {
    if (save) flushesRef.current.set(linkDocId, save);
    else flushesRef.current.delete(linkDocId);
  }, []);

  useEffect(() => {
    if (!flushRef) return;
    flushRef.current = () =>
      flushListings([...flushesRef.current.values()].map((save) => () => save('flush')));
    const ref = flushRef;
    return () => {
      ref.current = null;
    };
  }, [flushRef]);

  /** The conta whose "Salvar anúncio" is in flight, if any. */
  const [savingConta, setSavingConta] = useState<string | null>(null);

  /**
   * Save every dirty listing in ONE conta card.
   *
   * Per-card rather than per-listing because the button now sits beside
   * Publicar, which is itself a conta-level action — and a conta can hold several
   * listings on one produto (#781), so a single button that saved only the first
   * would silently discard edits to the others.
   *
   * `'button'` mode: each form reports its own failure (notification or conflict
   * modal) and does not throw, so one conflict cannot abandon a sibling's save.
   *
   * ⚠️ …with ONE exception, and it is why the outcomes are collected. A listing
   * whose fields are invalid returns silently — its errors render inline, above
   * this button. Driving N listings from one click means listing A can be skipped
   * that way while listing B fires an unqualified green "Anúncio salvo." for the
   * same click, so the operator reads success for a save that did half the job.
   * A per-listing button could not produce that; a conta-level one can, so the
   * shortfall has to be said out loud.
   */
  const handleSalvarAnuncios = useCallback(async (contaId: string, linkIds: readonly string[]) => {
    setSavingConta(contaId);
    try {
      const outcomes: ListingSaveOutcome[] = [];
      for (const linkId of linkIds) {
        const save = flushesRef.current.get(linkId);
        if (save) outcomes.push(await save('button'));
      }
      const resumo = resumoSalvarAnuncios(outcomes);
      if (resumo) notifications.show({ color: resumo.color, message: resumo.message });
    } finally {
      setSavingConta(null);
    }
  }, []);

  /**
   * Create the link doc a fresh produto has never had.
   *
   * This is a plain Firestore write, not a call to the ML backend — nothing
   * reaches Mercado Livre until Publicar. The live `useSnapshot` above swaps the
   * card over to the full editor as soon as the write lands.
   */
  /**
   * Push this produto's price through the shared marketplace price rail (#804) —
   * the same `POST /enviar-precos` the produtos table's row action uses, not the
   * account-wide `atualizar-precos` job. Synchronous and bounded, so it reports a
   * per-listing outcome instead of a job id, and it cannot collide with a running
   * bulk job the way a second job-doc would.
   *
   * ⚠️ The first send NEVER allows a decrease. Increases go out at once; a
   * listing whose live price is above the ERP's comes back held, and
   * `BaixarPrecoModal` asks before a second send with `baixarPreco: true`. The
   * button used to send `true` straight away, which cut prices with no question
   * while every other surface has a "Permitir baixar preços" tick.
   *
   * `incluirNaoPublicados: true`, by contrast, is fixed: there is nowhere to put
   * that tick, and this is the surface where a silent `NAO_PUBLICADO` skip is
   * worst — the operator is looking at THIS produto's ML tab and would be told
   * "nenhum anúncio elegível" about a listing that is live and selling. Passed
   * explicitly even though the route already defaults it on, so the intent
   * survives a change of default.
   */
  async function pushPrices(integracaoId: string, baixarPreco: boolean) {
    if (!client) return;
    try {
      const result = await client.enviarPrecos({
        integracaoId,
        produtoIds: [produtoId],
        baixarPreco,
        incluirNaoPublicados: true,
      });
      const aviso = avisoEnvioPrecos(result, baixarPreco);
      if (aviso) notifications.show({ ...aviso });
      const retidas = reducoesRetidas(result.listings);
      setReducaoAlvo(retidas.length > 0 ? { integracaoId, linhas: retidas } : null);
    } catch (err) {
      if (err instanceof MercadoLivreClientHttpError) {
        notifications.show({
          color: 'yellow',
          title: 'Anúncio publicado, preços não',
          message: err.message,
        });
        return;
      }
      if (err instanceof MercadoLivreClientNetworkError) {
        notifications.show({
          color: 'yellow',
          title: 'Anúncio publicado, preços não',
          message: 'Não foi possível contatar o serviço do Mercado Livre.',
        });
        return;
      }
      throw err;
    }
  }

  /**
   * Create a draft listing for an account, from the "Novo anúncio" dialog.
   *
   * The `modo` is decided from what the account already holds, not from which
   * button was pressed — there is only one button now. An account with nothing
   * gets the deterministic, transaction-guarded first draft; one that already
   * has an anúncio gets a fresh auto-id, because a second listing is intent and
   * has nothing to be deduplicated against (`listingDraft.ts`).
   */
  async function handleNovoAnuncio(integracaoId: string) {
    setCriando(integracaoId);
    try {
      const jaTem = links.some((l) => refMatchesIntegracao(l.data.contaOuterRef, integracaoId));
      const { outcome } = await createListingDraft(db, produtoId, {
        integracaoId,
        produtoNome,
        listingTypeId: listingTypeByConta[integracaoId] ?? DEFAULT_LISTING_TYPE,
        nowMs: Date.now(),
        modo: jaTem ? 'adicional' : 'primeiro',
      });
      setNovoAnuncioConta(null);
      notifications.show({
        color: outcome === 'created' ? 'green' : 'yellow',
        message:
          outcome === 'created'
            ? 'Rascunho criado. Escolha a categoria e revise os dados antes de publicar.'
            : 'Este anúncio já estava preparado.',
      });
    } catch (err) {
      if (err instanceof FirebaseError) {
        notifications.show({ color: 'red', message: err.message });
        return;
      }
      throw err;
    } finally {
      setCriando(null);
    }
  }

  /**
   * Remove a draft listing the operator confirmed.
   *
   * The guard lives in the transaction, not here: a publish landing between the
   * confirm opening and this call would make the listing live, and deleting it
   * then orphans a real Mercado Livre anúncio. `'published'` is that race,
   * caught — it is reported, not retried.
   */
  async function handleExcluirAnuncio(linkDocId: string) {
    setExcluindo(linkDocId);
    try {
      const outcome = await removeListing(db, produtoId, linkDocId);
      setExcluirAlvo(null);
      // ⚠️ Drop the listing's 422 issues with the listing itself. `blockedIssues`
      // is keyed by link doc id and otherwise only cleared at the START of a
      // publish for that same id — and the FIRST draft on an account takes the
      // integração id as its doc id (deliberately; `listingDraft.ts`). So
      // publicar → 422 → excluir → novo anúncio lands the fresh draft on the
      // same key and greets the operator with a red "Publicação bloqueada" from
      // a publish that was never attempted on it, with its form fields painted
      // to match. Cosmetic, but exactly where they are deciding whether to
      // publish.
      if (outcome === 'removed') {
        setBlockedIssues((prev) => {
          if (!(linkDocId in prev)) return prev;
          const { [linkDocId]: _descartado, ...resto } = prev;
          return resto;
        });
      }
      if (outcome === 'published') {
        notifications.show({
          color: 'yellow',
          message: 'O anúncio foi publicado enquanto você confirmava — não foi excluído.',
        });
        return;
      }
      notifications.show({
        color: outcome === 'removed' ? 'green' : 'yellow',
        message: outcome === 'removed' ? 'Anúncio excluído.' : 'Este anúncio já não existe.',
      });
    } catch (err) {
      if (err instanceof FirebaseError) {
        notifications.show({ color: 'red', message: err.message });
        return;
      }
      throw err;
    } finally {
      setExcluindo(null);
    }
  }

  /**
   * Drop the dead Mercado Livre identity of a listing ML removed, keeping the
   * draft (#1226).
   *
   * The guard lives in the transaction for the same reason the delete's does: a
   * publish or an `items` webhook landing between the confirm opening and this
   * call can move the listing off the removed state, and discarding then would
   * abandon a LIVE anúncio. `'nao-removido'` is that race, caught — reported,
   * never retried.
   */
  async function handleDescartarAnuncio(linkDocId: string) {
    setDescartando(linkDocId);
    try {
      const outcome = await descartarAnuncioRemovido(db, produtoId, linkDocId);
      setDescartarAlvo(null);
      // Same reasoning as the delete's clear: the listing keeps its doc id, so a
      // stale "Publicação bloqueada" from the refused republish would otherwise
      // greet the operator on the draft they are about to publish — with its
      // form fields painted red for a publish that is now a different anúncio.
      if (outcome === 'descartado') {
        setBlockedIssues((prev) => {
          if (!(linkDocId in prev)) return prev;
          const { [linkDocId]: _descartado, ...resto } = prev;
          return resto;
        });
      }
      if (outcome === 'nao-removido') {
        notifications.show({
          color: 'yellow',
          message: 'O anúncio mudou de estado enquanto você confirmava — nada foi descartado.',
        });
        return;
      }
      notifications.show({
        color: outcome === 'descartado' ? 'green' : 'yellow',
        message:
          outcome === 'descartado'
            ? 'Anúncio descartado. Ajuste o que o Mercado Livre apontou e publique de novo.'
            : 'Este anúncio já não existe.',
      });
    } catch (err) {
      if (err instanceof FirebaseError) {
        notifications.show({ color: 'red', message: err.message });
        return;
      }
      throw err;
    } finally {
      setDescartando(null);
    }
  }

  /**
   * Send again, this time allowed to lower the prices the dialog listed.
   *
   * The backend re-reads every listing and still refuses a cut above its own
   * limit; `avisoEnvioPrecos` then shows that reason.
   */
  async function handleBaixarPreco(integracaoId: string) {
    setBaixandoPreco(true);
    try {
      await pushPrices(integracaoId, true);
    } finally {
      setReducaoAlvo(null);
      setBaixandoPreco(false);
    }
  }

  /**
   * Publish, optionally followed by a price push for THIS produto.
   *
   * The two are separate calls on purpose. A publish deliberately does not carry
   * prices — the PUT it sends per listing omits them (#798), so a republish to
   * fix a photo, a title or an attribute cannot silently bypass the price flow's
   * "Permitir baixar preços" guard, and cannot 400 on an item whose seller opted
   * it into ML's own price automation. `withPrices` is the operator saying they
   * meant the price too.
   */
  async function handlePublish(integracaoId: string, linkDocId: string, withPrices = false) {
    if (!client) return;
    setPublishing({ contaId: integracaoId, linkDocId, withPrices });
    setBlockedIssues((prev) => ({ ...prev, [linkDocId]: [] }));
    try {
      // ⚠️ `linkDocId` is what makes a SECOND anúncio on this account
      // publishable at all. Without it the backend resolves the account's first
      // link doc, so publishing the second would silently re-publish the first
      // (`publish.ts`). The route 404s an id this produto does not have or that
      // belongs to another account.
      //
      // `listingTypeId` is deliberately absent: every listing reaching this
      // point has a link doc, whose persisted `listing_type_id` the backend
      // prefers on a re-publish anyway. The parameter that used to sit here was
      // gated on a branch that only ever passed `false`.
      const result = await client.publicar({ integracaoId, produtoId, linkDocId });
      // A FIRST publish creates the listing with its price; only a republish
      // leaves it behind, so only a republish says so.
      const link = links.find((l) => l.id === linkDocId)?.data;
      const precoFicouParaTras = !withPrices && (link?.id ?? '') !== '';
      notifications.show({
        color: 'green',
        title: 'Publicado no Mercado Livre',
        message: precoFicouParaTras
          ? `${publishSummary(result)} ${avisoPrecoNaoEnviado({
              precoErp: precoErpDaLinha(
                { produtoId, variacaoProdutoId: null },
                familiaParaPreco,
                tabelaDaConta(integracaoId),
              ),
              precoRegistrado: link?.precoPublicado ?? null,
            })}`
          : publishSummary(result),
        ...(precoFicouParaTras ? { autoClose: 10_000 } : {}),
      });
      // Only after the publish SUCCEEDED: pricing a listing that failed to
      // publish either 404s or updates the stale version.
      if (withPrices) await pushPrices(integracaoId, false);
    } catch (err) {
      if (err instanceof MercadoLivreClientHttpError) {
        if (err.code === 'ML_PUBLISH_BLOCKED' && err.issues && err.issues.length > 0) {
          setBlockedIssues((prev) => ({ ...prev, [linkDocId]: err.issues! }));
        } else if (err.status === 409) {
          notifications.show({
            color: 'red',
            message:
              'Conta Mercado Livre não conectada — reconecte em Canais de venda → Mercado Livre.',
          });
        } else {
          notifications.show({ color: 'red', message: err.message });
        }
        return;
      }
      if (err instanceof MercadoLivreClientNetworkError) {
        notifications.show({
          color: 'red',
          message: 'Não foi possível contatar o serviço do Mercado Livre.',
        });
        return;
      }
      throw err;
    } finally {
      setPublishing(null);
    }
  }

  /**
   * Re-read ONE listing from ML and record its real state. The live `useSnapshot`
   * above repaints the row as soon as the server write lands — which is this
   * handler's entire feedback model, since the route returns the new state but
   * never the `moderacoes` it also writes.
   *
   * ⚠️ TWO entry points, hence `motivo`; the branch is on the toast, not the
   * call, because both want the same re-read.
   *  - `'latch'` (#781) — the stock escape hatch. The stock sender stops sending
   *    to a listing stamped `estado 'E'`, and writes that only after ML confirmed
   *    the anúncio is healthy, so the payload was at fault. An `items` webhook
   *    normally clears it, but a listing nobody touches never fires one, and this
   *    is the manual way out.
   *  - `'moderacao'` (#1239) — "Consultar motivo" in the not-consulted notice.
   *    Nothing here is about stock: the listing may be `active` the whole time.
   */
  async function handleMigrar(
    integracaoId: string,
    linkDocId: string,
    acao: 'iniciar' | 'reverificar',
  ) {
    if (!client || migrando != null) return;
    setMigrando(linkDocId);
    try {
      const result = await client.migrarAnuncio({ integracaoId, produtoId, linkDocId, acao });
      const mensagens = {
        iniciada: 'Migração solicitada. Acompanhe a situação neste anúncio.',
        pendente: 'Aguardando a conclusão da migração no Mercado Livre.',
        incerta:
          'O Mercado Livre ainda não confirmou a migração. Use “Verificar migração” novamente.',
        liberada:
          'O Mercado Livre não iniciou a migração. Você pode solicitar a migração novamente.',
        concluida: 'Migração concluída. Os novos anúncios estão vinculados ao produto.',
      };
      notifications.show({
        color: result.estado === 'concluida' ? 'green' : 'blue',
        message: mensagens[result.estado],
      });
      setMigrarAlvo(null);
    } catch (err) {
      if (
        err instanceof MercadoLivreClientHttpError ||
        err instanceof MercadoLivreClientNetworkError
      ) {
        notifications.show({ color: 'red', message: err.message });
        setMigrarAlvo(null);
        return;
      }
      throw err;
    } finally {
      setMigrando(null);
    }
  }

  async function handleReverificar(
    integracaoId: string,
    linkDocId: string,
    motivo: MotivoReverificacao,
  ) {
    if (!client) return;
    setRechecking(linkDocId);
    try {
      const result = await client.reverificarAnuncio({ integracaoId, produtoId, linkDocId });
      notifications.show({
        // ⚠️ The two entry points ask different questions, so they get different
        // answers (#1239). Someone who pressed "Consultar motivo" wants ML's
        // moderation reason; telling them the stock sweep resumed answers
        // something they did not ask, and on an `active` `poor_quality_thumbnail`
        // listing — whose stock was never stopped — it is actively misleading.
        //
        // ⚠️ The moderation message stays vague about WHAT ML said because it has
        // to: `reverificarAnuncio` answers `{estado, status, subStatus, enviavel}`
        // and no `moderacoes`. The route does write the field, so the real answer
        // arrives through the live `useSnapshot` repainting the strip — which is
        // this handler's whole feedback model anyway.
        color: motivo === 'moderacao' ? 'blue' : result.enviavel ? 'green' : 'yellow',
        title: `Anúncio reverificado — ${estadoLabel(result.estado)}`,
        message:
          resumoDosMembros(result.membros) +
          (motivo === 'moderacao'
            ? 'Se o Mercado Livre informou um motivo, ele aparece abaixo.'
            : result.enviavel
              ? 'O envio de estoque volta a rodar no próximo ciclo (até 15 minutos) — ou clique em ' +
                'Enviar estoque para enviar agora.'
              : 'O Mercado Livre ainda não aceita envio de estoque para este anúncio.'),
      });
    } catch (err) {
      if (err instanceof MercadoLivreClientHttpError) {
        notifications.show({ color: 'red', message: err.message });
        return;
      }
      if (err instanceof MercadoLivreClientNetworkError) {
        notifications.show({
          color: 'red',
          message: 'Não foi possível contatar o serviço do Mercado Livre.',
        });
        return;
      }
      throw err;
    } finally {
      setRechecking(null);
    }
  }

  /**
   * (Re-)send ONE listing's per-SKU fiscal data to ML's Faturador (#745).
   *
   * Every publish already does this; the button exists for the change ML never
   * hears about otherwise — an imposto edit. A SKU ML refuses or that we skip
   * is DATA in the answer, not an HTTP error, so the toast is yellow rather
   * than red: the listing itself is fine, and the line names what to fix.
   */
  async function handleEnviarDadosFiscais(integracaoId: string, linkDocId: string) {
    if (!client) return;
    setEnviandoDadosFiscais(linkDocId);
    try {
      const { dadosFiscais } = await client.enviarDadosFiscais({
        integracaoId,
        produtoId,
        linkDocId,
      });
      const limpo = dadosFiscais.omitidos.length === 0 && dadosFiscais.erros.length === 0;
      notifications.show({
        color: limpo ? 'green' : 'yellow',
        title: 'Dados fiscais enviados ao Mercado Livre',
        message: dadosFiscaisSummary(dadosFiscais),
      });
    } catch (err) {
      if (err instanceof MercadoLivreClientHttpError) {
        notifications.show({ color: 'red', message: err.message });
        return;
      }
      if (err instanceof MercadoLivreClientNetworkError) {
        notifications.show({
          color: 'red',
          message: 'Não foi possível contatar o serviço do Mercado Livre.',
        });
        return;
      }
      throw err;
    } finally {
      setEnviandoDadosFiscais(null);
    }
  }

  /**
   * Pause or reactivate ONE listing on Mercado Livre.
   *
   * ⚠️ The toast reports what ML CONFIRMED, never the action requested: the
   * backend's per-listing `mensagem` already says so (a reactivate ML answered
   * `paused` + `out_of_stock` for comes back saying the listing is still
   * paused), and repeating "Anúncio pausado" from the request would be a green
   * message over a listing that did not move.
   *
   * The lasting feedback is the live `useSnapshot` repainting the strip — the
   * same model `handleReverificar` relies on. This handler only says what
   * happened and, on a pause, that an ordinary save undoes it.
   */
  async function handleDefinirStatus(
    integracaoId: string,
    linkDocId: string,
    acao: AcaoStatusAnuncio,
  ) {
    if (!client) return;
    setPausarAlvo(null);
    setAlterandoStatus(linkDocId);
    try {
      const res = await client.definirStatusAnuncios({
        integracaoId,
        produtoIds: [produtoId],
        acao,
        linkDocId,
      });
      // One listing was addressed, so there is at most one row; a produto with
      // no eligible link answers through `produtosSemAnuncio` instead.
      const linha = res.listings[0] ?? res.produtosSemAnuncio[0] ?? null;
      const ok = res.resumo.aplicados > 0;
      notifications.show({
        color: ok ? 'green' : res.resumo.falhas > 0 ? 'red' : 'yellow',
        title: acao === ACAO_STATUS_ANUNCIO.pausar ? 'Pausar anúncio' : 'Reativar anúncio',
        message:
          (linha?.mensagem ?? 'Nenhum anúncio foi alterado.') +
          // Only on a pause that landed: the reactivation-on-save behaviour is
          // kept deliberately, so the operator has to be told about it.
          (ok && acao === ACAO_STATUS_ANUNCIO.pausar
            ? ' Salvar ou republicar este anúncio o reativa no Mercado Livre.'
            : ''),
      });
    } catch (err) {
      if (err instanceof MercadoLivreClientHttpError) {
        notifications.show({ color: 'red', message: err.message });
        return;
      }
      if (err instanceof MercadoLivreClientNetworkError) {
        notifications.show({
          color: 'red',
          message: 'Não foi possível contatar o serviço do Mercado Livre.',
        });
        return;
      }
      throw err;
    } finally {
      setAlterandoStatus(null);
    }
  }

  /**
   * Open this listing's public Mercado Livre page in a new tab, resolving the
   * URL from ML first — ported from the old Flutter screen's link button
   * (`cadastroProdutoMLNew.dart:134-156`).
   *
   * Only reached for a **User-Products** listing: its link doc holds a FAMILY
   * id, which addresses nothing public, so the strip has nothing to build an
   * href from. A legacy listing already renders a plain anchor.
   *
   * ⚠️ The tab is opened SYNCHRONOUSLY, before the await. A `window.open` that
   * runs after one has lost the user activation the click granted and is
   * popup-blocked — the one hazard the Flutter original never had to handle.
   * The blank tab is navigated once the URL lands, and closed if it never does.
   *
   * The answer is cached in `urlPorLink`, which turns the strip's control back
   * into an ordinary anchor — so this runs at most once per listing, and a
   * browser that refused the tab outright (`aba == null`) still leaves the
   * operator that anchor to click.
   */
  async function handleAbrirAnuncio(integracaoId: string, linkDocId: string) {
    if (!client) return;
    const aba = window.open('', '_blank');
    setAbrindoAnuncio(linkDocId);
    try {
      const { url } = await client.linkAnuncio({ integracaoId, produtoId, linkDocId });
      // The client already validates this; checked again here because the value
      // becomes both a tab's destination and the strip's anchor `href`.
      if (!isHttpUrl(url)) {
        aba?.close();
        notifications.show({
          color: 'red',
          message: 'O Mercado Livre respondeu com um endereço inválido para este anúncio.',
        });
        return;
      }
      setUrlPorLink((prev) => ({ ...prev, [linkDocId]: url }));
      abrir(aba, url);
    } catch (err) {
      aba?.close();
      if (err instanceof MercadoLivreClientHttpError) {
        notifications.show({ color: 'red', message: err.message });
        return;
      }
      if (err instanceof MercadoLivreClientNetworkError) {
        notifications.show({
          color: 'red',
          message: 'Não foi possível contatar o serviço do Mercado Livre.',
        });
        return;
      }
      throw err;
    } finally {
      setAbrindoAnuncio(null);
    }
  }

  /**
   * Push this produto's CURRENT stock to every listing this conta holds on it
   * (#819) — the on-demand twin of the 15-minute sweep.
   *
   * Per CONTA, not per listing: the backend takes `{ integracaoId, produtoIds }`
   * and the sender loops every anúncio the conta holds (the link join
   * deliberately has no `limit(1)` — see the comment below and #781). A
   * per-listing button would imply an endpoint that does not exist.
   *
   * `reenviarComErro` is passed for a LATCHED listing only. An explicit click on
   * a listing the UI is already showing as "parado" is unambiguous consent, so
   * the tab does not need the bulk dialog's checkbox.
   */
  async function handleEnviarEstoque(
    // The registry's own type, not a hand-rolled shape with `tipo: number`.
    // Widening it to `number` forced an `as never` at the call below, which
    // silenced exactly the check that keeps an invalid tipo from reaching
    // `resolveStockPushProvider`.
    conta: StockPushIntegracao,
    temLatched: boolean,
  ) {
    setSendingStock(conta.id);
    try {
      const result = await enviarEstoqueParaIntegracao({
        integracao: conta,
        produtoIds: [produtoId],
        nomePorProdutoId: new Map(),
        reenviarComErro: temLatched,
        // This tab dispatches only to its own Mercado Livre conta.
        deps: { mercadoLivre: client, shopee: null, lojaIntegrada: null, amazon: null },
      });
      setStockResultByLink((prev) => {
        const next = { ...prev };
        for (const row of result.rows) {
          if (row.linkDocId != null) next[row.linkDocId] = row;
        }
        return next;
      });
      // A row that names no listing (conta-level failure, or a produto with no
      // anúncio here) has nowhere inline to land — surface it as a toast.
      const semAnuncio = result.rows.filter((r) => r.linkDocId == null);
      for (const row of semAnuncio) {
        notifications.show({
          color: row.outcome === 'enviado' ? 'green' : row.outcome === 'falha' ? 'red' : 'yellow',
          message: row.mensagem,
        });
      }
    } finally {
      setSendingStock(null);
    }
  }

  /**
   * Editor-wide data the write actions depend on that has NOT arrived.
   *
   * `contasSnap`/`linksSnap` are absent on purpose — the early return below
   * means we never render at all while those two load. These three do not stop
   * a render: the produto doc (`fotos`/`nome`/`ehUsado`), its extraData
   * (`condicao` for `resolveCondicaoAnuncio`, `marca` for `resolveMarcaAnuncio`)
   * and the tenant
   * claims all resolve AFTER the buttons are on screen, which is the window a
   * publish could previously be fired in.
   */
  /**
   * The accounts, in the order their tabs appear.
   *
   * Sorted by name here rather than with an `orderBy` on the query: the rows are
   * already in memory and bounded at `MAX_CONTAS`, so a client-side sort costs
   * nothing and leaves the live query untouched. Without it the strip inherits
   * Firestore's doc-id order — invisible when the cards were stacked, arbitrary
   * as a row of tabs.
   */
  const contasOrdenadas = useMemo(
    () => [...contas].sort((a, b) => a.data.nome.localeCompare(b.data.nome, 'pt-BR')),
    [contas],
  );
  const contasPorId = useMemo(
    () => new Map(contasOrdenadas.map((c) => [c.id, c])),
    [contasOrdenadas],
  );

  /**
   * Each account's link docs, grouped once instead of re-filtered per render of
   * every panel. Accounts with no anúncio are absent, not empty — the panel
   * falls back to `[]`.
   */
  const linksPorConta = useMemo(() => {
    const porConta = new Map<string, { id: string; data: ProdutoMercadoLivreLink }[]>();
    for (const conta of contasOrdenadas) {
      // The stock sweep loops EVERY listing this conta holds on the produto
      // (bulkEstoquePlan's link join deliberately has no `limit(1)`), so
      // rendering only the first one hid a latched sibling completely (#781).
      const doConta = links.filter((l) => refMatchesIntegracao(l.data.contaOuterRef, conta.id));
      if (doConta.length > 0) porConta.set(conta.id, doConta);
    }
    return porConta;
  }, [contasOrdenadas, links]);

  const tabItems = useMemo(
    () =>
      contasOrdenadas.map((conta) => {
        const doConta = linksPorConta.get(conta.id) ?? [];
        return {
          id: conta.id,
          label: conta.data.nome,
          badge:
            doConta.length === 0 ? (
              <Badge color="gray" variant="light" size="sm">
                Não publicado
              </Badge>
            ) : doConta.length > 1 ? (
              <Badge color="gray" variant="light" size="sm">
                {doConta.length}
              </Badge>
            ) : undefined,
          // With one account on screen at a time, an unsaved edit can sit behind
          // a tab the operator is not looking at — and the produto's own save
          // would report a failure pointing at a tab they are already on. The
          // mark is what makes that edit findable.
          dirty: doConta.some((l) => dirtyIds.has(l.id)),
        };
      }),
    [contasOrdenadas, linksPorConta, dirtyIds],
  );

  /**
   * Is the listing the delete modal is confirming one ML REMOVED? (#1226)
   *
   * The modal serves two states now and its copy differs sharply between them,
   * so the answer comes from the live `links` snapshot rather than from what the
   * button knew when it opened it. A listing that moves out of the removed state
   * mid-confirm therefore reads as the ordinary draft case — and the delete's
   * own transaction refuses it anyway.
   */
  const excluirAlvoRemovido = useMemo(
    () =>
      excluirAlvo != null &&
      anuncioRemovidoPorModeracao(links.find((l) => l.id === excluirAlvo)?.data ?? {}),
    [excluirAlvo, links],
  );

  /**
   * Which account opens first: the first one that already has an anúncio on this
   * produto, else the first account. Opening the tab onto a live listing beats
   * opening it onto whichever account happens to sort first and has nothing.
   */
  const contaInicial = useMemo(
    () => contasOrdenadas.find((c) => linksPorConta.has(c.id))?.id ?? null,
    [contasOrdenadas, linksPorConta],
  );

  const carregandoGeral = produtoSnap.loading || extraDataSnap.loading || permLoading;

  if (contasSnap.loading || linksSnap.loading) {
    return (
      <Group justify="center" py="md">
        <Loader size="sm" />
      </Group>
    );
  }

  const snapshotError = contasSnap.error ?? linksSnap.error;
  if (snapshotError) {
    return (
      <Alert color="red" variant="light">
        Erro ao carregar as contas Mercado Livre: {snapshotError.message}
      </Alert>
    );
  }

  if (contas.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        Nenhuma conta Mercado Livre cadastrada.{' '}
        <Anchor component={Link} href="/canais/mercado-livre" size="sm">
          Cadastrar em Canais de venda
        </Anchor>
        .
      </Text>
    );
  }

  return (
    <OuterFormDirty>
      {(produtoDirty) => (
        <Stack gap="sm">
          <Text size="sm" c="dimmed">
            A publicação envia os dados <strong>salvos</strong> do produto — salve as alterações
            antes de publicar.
          </Text>
          {/* The alert `MAX_LINKS` exists for. Splitting the bound stopped the
              cap being reached at 50 links, but a cap reached is still a cap:
              past it the tail is dropped, an account whose anúncios all landed
              there reads "Não publicado", and "Novo anúncio" offers to make
              another. Saying so is the difference between a limit and a lie. */}
          {links.length >= MAX_LINKS && (
            <Alert color="yellow" variant="light" data-testid="ml-limite-anuncios">
              Este produto tem {MAX_LINKS} anúncios ou mais. A lista abaixo está truncada — nem
              todos aparecem, e uma conta pode aparecer como não publicada mesmo tendo anúncio.
            </Alert>
          )}
          <ContaTabs
            items={tabItems}
            defaultId={contaInicial}
            testIdPrefix="ml"
            renderPanel={(contaId) => {
              const conta = contasPorId.get(contaId);
              if (!conta) return null;
              return (
                <ContaPanel
                  produtoId={produtoId}
                  db={db}
                  conta={{
                    id: conta.id,
                    nome: conta.data.nome,
                    tipo: conta.data.tipo,
                    ativo: conta.data.ativo !== false,
                  }}
                  contaLinks={linksPorConta.get(contaId) ?? []}
                  produtoNome={produtoNome}
                  produtoEhUsado={produtoEhUsado}
                  produtoCondicao={produtoCondicao}
                  produtoMedidas={produtoMedidas}
                  produtoMarca={produtoMarca}
                  tabelaMedidas={tabelaMedidas}
                  produtoFotoCount={produtoFotoCount}
                  produtoDirty={produtoDirty}
                  carregandoGeral={carregandoGeral}
                  canPublish={canPublish}
                  hasClient={client != null}
                  disabled={disabled}
                  dirtyIds={dirtyIds}
                  loadingIds={loadingIds}
                  issuesByLink={blockedIssues}
                  stockResultByLink={stockResultByLink}
                  urlPorLink={urlPorLink}
                  rechecking={rechecking}
                  abrindoAnuncio={abrindoAnuncio}
                  publishing={publishing}
                  savingConta={savingConta}
                  sendingStock={sendingStock}
                  criando={criando}
                  onPublish={(cId, linkDocId, withPrices) =>
                    void handlePublish(cId, linkDocId, withPrices)
                  }
                  onNovoAnuncio={setNovoAnuncioConta}
                  onExcluirAnuncio={canDelete ? setExcluirAlvo : undefined}
                  excluindo={excluindo}
                  onDescartarAnuncio={canDelete ? setDescartarAlvo : undefined}
                  descartando={descartando}
                  onSalvarAnuncios={(cId, linkIds) => void handleSalvarAnuncios(cId, linkIds)}
                  onEnviarEstoque={(alvo, temLatch) => void handleEnviarEstoque(alvo, temLatch)}
                  onReverificar={handleReverificar}
                  // Gated on the SAME bit the backend route enforces, so a
                  // viewer is never offered something that will 403.
                  onDefinirStatus={
                    client && canPublish
                      ? (contaId, linkId, acao) =>
                          acao === ACAO_STATUS_ANUNCIO.pausar
                            ? setPausarAlvo({ contaId, linkDocId: linkId })
                            : void handleDefinirStatus(contaId, linkId, acao)
                      : undefined
                  }
                  alterandoStatus={alterandoStatus}
                  // Same bit the backend route enforces (#745).
                  onEnviarDadosFiscais={
                    client && canPublish
                      ? (contaId, linkId) => void handleEnviarDadosFiscais(contaId, linkId)
                      : undefined
                  }
                  enviandoDadosFiscais={enviandoDadosFiscais}
                  migrando={migrando}
                  onMigrar={
                    client && canPublish
                      ? (integracaoId, linkDocId, acao) => {
                          if (acao === 'reverificar') {
                            void handleMigrar(integracaoId, linkDocId, acao);
                            return;
                          }
                          const itemId = linksPorConta
                            .get(integracaoId)
                            ?.find((link) => link.id === linkDocId)?.data.id;
                          if (itemId) setMigrarAlvo({ integracaoId, linkDocId, itemId });
                        }
                      : undefined
                  }
                  onAbrirAnuncio={(integracaoId, linkDocId) =>
                    void handleAbrirAnuncio(integracaoId, linkDocId)
                  }
                  onDirtyChange={handleDirtyChange}
                  onLoadingChange={handleLoadingChange}
                  registerFlush={registerFlush}
                />
              );
            }}
          />
          {migrarAlvo && (
            <Modal
              opened
              centered
              title="Migrar para User Products (UPtin)"
              onClose={() => {
                if (!migrando) setMigrarAlvo(null);
              }}
            >
              <Stack gap="md">
                <Text size="sm">
                  Anúncio <strong>{migrarAlvo.itemId}</strong> da conta{' '}
                  <strong>{contasPorId.get(migrarAlvo.integracaoId)?.data.nome}</strong>. O Mercado
                  Livre verifica se o anúncio pode ser migrado e cria um anúncio por variação. Ao
                  concluir, ele encerra o anúncio original.
                </Text>
                <Group justify="flex-end">
                  <Button
                    type="button"
                    variant="default"
                    disabled={migrando != null}
                    onClick={() => setMigrarAlvo(null)}
                  >
                    Cancelar
                  </Button>
                  <Button
                    type="button"
                    loading={migrando != null}
                    onClick={() =>
                      void handleMigrar(migrarAlvo.integracaoId, migrarAlvo.linkDocId, 'iniciar')
                    }
                  >
                    Migrar anúncio
                  </Button>
                </Group>
              </Stack>
            </Modal>
          )}
          {novoAnuncioConta != null && (
            <NovoAnuncioModal
              opened
              onClose={() => setNovoAnuncioConta(null)}
              contaNome={contasPorId.get(novoAnuncioConta)?.data.nome ?? ''}
              adicional={linksPorConta.has(novoAnuncioConta)}
              listingTypeId={listingTypeByConta[novoAnuncioConta] ?? DEFAULT_LISTING_TYPE}
              onListingTypeChange={(v) =>
                setListingTypeByConta((prev) => ({ ...prev, [novoAnuncioConta]: v }))
              }
              onConfirm={() => void handleNovoAnuncio(novoAnuncioConta)}
              criando={criando === novoAnuncioConta}
            />
          )}
          {/* Immediate on confirm, not staged behind the produto's save. This tab
              is self-contained — its documents are created and written directly,
              never through the produto form — so a delete that waited for
              "Salvar alterações" would disagree with the create beside it.
              `MacrosTab` is the in-repo precedent. */}
          <BaixarPrecoModal
            opened={reducaoAlvo != null}
            reducoes={(reducaoAlvo?.linhas ?? []).map((l) => ({
              anuncioId: l.anuncioId ?? '',
              precoAtual: l.precoAnterior,
              // Derived on render, from the live snapshots: a price edited while
              // the dialog is open shows here before the operator says yes.
              precoErp: precoErpDaLinha(
                l,
                familiaParaPreco,
                tabelaDaConta(reducaoAlvo?.integracaoId ?? ''),
              ),
            }))}
            enviando={baixandoPreco}
            onCancelar={() => setReducaoAlvo(null)}
            onConfirmar={() => reducaoAlvo && void handleBaixarPreco(reducaoAlvo.integracaoId)}
          />
          {/* A pause stops a live sale, so it is confirmed. Immediate on
              confirm, never staged behind the produto's save — the same rule
              the delete modal below states: this tab writes its own documents
              directly, and here the write is not even ours, it is Mercado
              Livre's. */}
          <Modal
            opened={pausarAlvo != null}
            onClose={() => setPausarAlvo(null)}
            title="Pausar anúncio"
            centered
          >
            <Stack gap="md">
              <Text size="sm">
                O anúncio deixa de vender no Mercado Livre até ser reativado. As variações
                publicadas como família são pausadas junto.
              </Text>
              <Text size="sm" c="dimmed">
                Salvar ou republicar este anúncio depois o reativa no Mercado Livre.
              </Text>
              <Group justify="flex-end" gap="sm">
                <Button
                  type="button"
                  variant="default"
                  onClick={() => setPausarAlvo(null)}
                  disabled={alterandoStatus != null}
                >
                  Cancelar
                </Button>
                <Button
                  type="button"
                  color="orange"
                  onClick={() =>
                    pausarAlvo &&
                    void handleDefinirStatus(
                      pausarAlvo.contaId,
                      pausarAlvo.linkDocId,
                      ACAO_STATUS_ANUNCIO.pausar,
                    )
                  }
                  loading={alterandoStatus != null}
                >
                  Pausar
                </Button>
              </Group>
            </Stack>
          </Modal>
          {/* #1226: the delete now serves TWO states, so its copy can no longer
              assert one of them. "Este anúncio nunca foi publicado" was false —
              and reassuring — on a listing ML had removed, which is precisely
              the case where the operator is deleting something that once
              existed and carries member links with it. */}
          <Modal
            opened={excluirAlvo != null}
            onClose={() => setExcluirAlvo(null)}
            title="Excluir anúncio"
            centered
          >
            <Stack gap="md">
              {excluirAlvoRemovido ? (
                <>
                  <Text size="sm">
                    O Mercado Livre removeu este anúncio, então não há nada publicado para encerrar.
                    Excluí-lo apaga o anúncio e os vínculos das suas variações neste produto.
                  </Text>
                  <Text size="sm" c="dimmed">
                    Você perde o título, a categoria, os atributos e a descrição deste anúncio. Para
                    manter tudo isso e publicar um novo, use “Descartar anúncio removido”.
                  </Text>
                </>
              ) : (
                <Text size="sm">
                  Este anúncio nunca foi publicado no Mercado Livre. Excluí-lo remove apenas o
                  rascunho deste produto.
                </Text>
              )}
              <Group justify="flex-end" gap="sm">
                <Button
                  type="button"
                  variant="default"
                  onClick={() => setExcluirAlvo(null)}
                  disabled={excluindo != null}
                >
                  Cancelar
                </Button>
                <Button
                  type="button"
                  color="red"
                  onClick={() => excluirAlvo && void handleExcluirAnuncio(excluirAlvo)}
                  loading={excluindo != null}
                >
                  Excluir
                </Button>
              </Group>
            </Stack>
          </Modal>
          {/* Confirmed like the pause and the delete, and for the same reason:
              it is not undoable. Immediate on confirm, never staged behind
              "Salvar alterações" — this tab writes its own documents directly. */}
          <Modal
            opened={descartarAlvo != null}
            onClose={() => setDescartarAlvo(null)}
            title="Descartar anúncio removido"
            centered
          >
            <Stack gap="md">
              <Text size="sm">
                O anúncio volta a ser um rascunho: o vínculo com o anúncio que o Mercado Livre
                removeu é apagado, e o título, a categoria, os atributos e a descrição continuam
                aqui.
              </Text>
              <Text size="sm" c="dimmed">
                Corrija o que o Mercado Livre apontou — normalmente a categoria — e publique de
                novo. A publicação cria um anúncio novo, com um novo código.
              </Text>
              <Group justify="flex-end" gap="sm">
                <Button
                  type="button"
                  variant="default"
                  onClick={() => setDescartarAlvo(null)}
                  disabled={descartando != null}
                >
                  Cancelar
                </Button>
                <Button
                  type="button"
                  color="orange"
                  onClick={() => descartarAlvo && void handleDescartarAnuncio(descartarAlvo)}
                  loading={descartando != null}
                >
                  Descartar
                </Button>
              </Group>
            </Stack>
          </Modal>
        </Stack>
      )}
    </OuterFormDirty>
  );
}

/**
 * Send a tab that was opened synchronously at click time to its destination.
 *
 * `window.open('', '_blank')` cannot carry `noopener`: that flag makes it return
 * null, and the handle is exactly what is needed to navigate the tab once the
 * URL arrives. The opener link is therefore severed by hand, before the
 * destination loads.
 *
 * Only an absolute http(s) address is a destination. Anything else closes the
 * tab instead: a blank tab navigated to another scheme would run in a document
 * this app opened.
 */
function abrir(aba: Window | null, url: string): void {
  if (!aba) return;
  if (!isHttpUrl(url)) {
    aba.close();
    return;
  }
  aba.opener = null;
  aba.location.replace(url);
}

/**
 * The one-line preamble a FAMILY's re-check earns, or `''` for a single listing.
 *
 * Under User Products the button re-reads N listings, not one, and the title only
 * ever shows the FOLD — so without this the operator cannot tell a family from a
 * simple anúncio, nor that the summary above is a summary. The count of members
 * ML could not answer for is named rather than hidden: those keep their stored
 * status, so a silent partial refresh would read as a complete one.
 *
 * The member VALUES are not repeated here — the table below repaints from the
 * live snapshot, which is this handler's whole feedback model.
 */
function resumoDosMembros(membros: MercadoLivreReverificarMembro[] | undefined): string {
  if (!membros || membros.length === 0) return '';
  const total = membros.length;
  const naoLidos = membros.filter((m) => !m.lido).length;
  const cabeca =
    total === 1 ? '1 variação reverificada' : `${String(total)} variações reverificadas`;
  const cauda =
    naoLidos === 0
      ? ''
      : naoLidos === 1
        ? ' (1 não respondeu e manteve o status anterior)'
        : ` (${String(naoLidos)} não responderam e mantiveram o status anterior)`;
  return `${cabeca}${cauda}. `;
}

/**
 * `isDirty` of the SURROUNDING produto form, or `false` when this editor is
 * rendered outside one (component tests).
 *
 * Two components because hooks cannot be called conditionally and
 * `useFormState` needs a control: `useFormContext` is TYPED non-null but
 * actually returns `null` outside a provider (its context default), the same
 * caveat `VariationManager` documents. Subscribing through `useFormState` — not
 * reading `form.formState` — is what makes this re-render when the produto form
 * becomes dirty; the proxy only tracks reads in the component that created it.
 */
function OuterFormDirty({ children }: { children: (dirty: boolean) => ReactNode }) {
  const form = useFormContext();
  const control = form?.control;
  if (!control) return <>{children(false)}</>;
  return <SubscribedDirty control={control}>{children}</SubscribedDirty>;
}

function SubscribedDirty({
  control,
  children,
}: {
  control: NonNullable<ReturnType<typeof useFormContext>>['control'];
  children: (dirty: boolean) => ReactNode;
}) {
  const { isDirty } = useFormState({ control });
  return <>{children(isDirty)}</>;
}
