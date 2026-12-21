'use client';

import { Alert, Button, Divider, Group, List, Stack, Text, Tooltip } from '@mantine/core';
import type { Firestore } from 'firebase/firestore';
import {
  type AcaoStatusAnuncio,
  ACAO_STATUS_ANUNCIO,
  ESTADO_PUBLICACAO_ML,
  estadoEncerraAnuncio,
  type ProdutoMercadoLivreLink,
  acaoStatusAnuncio,
} from '@delfrance/schemas';

import type { StockPushRow } from '@/lib/marketplace/estoque/types';
import { anuncioRemovidoPorModeracao, membroParaLink } from '@/lib/mercado-livre/listingLinks';
import { ListingDetails } from './ListingDetails';
import { TabelaMedidasResumo } from './TabelaMedidasResumo';
import { ListingForm } from './ListingForm';
import type { ListingSaveFn, MedidasDoAnuncioPorModelo } from './ListingForm';
import { ListingStatusStrip, type MotivoReverificacao } from './ListingStatusStrip';
import { VariacoesAnuncioTable } from './VariacoesAnuncioTable';
import { useMembrosDoAnuncio } from './useMembrosDoAnuncio';

/**
 * ONE Mercado Livre anúncio: its live status, the last stock-push outcome, the
 * read-only publication facts, and the editable listing form.
 *
 * Purely presentational — every piece of state and every handler belongs to
 * `MercadoLivreEditor`, which owns them because they are either cross-account
 * (the dirty/loading sets and the flush registry feed the produto page's save
 * and leave-guard) or single-flight locks that a second, off-screen listing must
 * not be able to fire in parallel.
 *
 * ⚠️ ONE documented exception: this block subscribes to its own member links
 * (`useMembrosDoAnuncio`), read by {@link VariacoesAnuncioTable} and by the
 * strip's "ver no Mercado Livre". Neither reason above reaches it — a read-only
 * per-listing query is not cross-account and is not a lock — and the editor
 * could not hold it anyway: it renders N listings, so subscribing per listing up
 * there would mean N hooks for a variable N. See that hook's docblock.
 */
export interface AnuncioBlockProps {
  produtoId: string;
  /** The `produtoMercadoLivre` doc id — this listing's identity everywhere. */
  linkDocId: string;
  /** The ML account this listing belongs to. */
  integracaoId: string;
  link: ProdutoMercadoLivreLink;
  db: Firestore;
  produtoNome: string;
  produtoEhUsado: boolean;
  produtoCondicao: number | null;
  /**
   * For `ListingForm`; for a kit it carries the computed values (#2358), per
   * listing model — this block picks by the link's `isUserProductModel`.
   */
  produtoMedidas: MedidasDoAnuncioPorModelo | null;
  /** `extraData.marca` — same tier as `produtoCondicao`; null while it loads. */
  produtoMarca: string | null;
  /**
   * The produto's tabela de medidas — `null` when it names none, or while the
   * doc loads. Drives {@link TabelaMedidasResumo}, which is the only place on
   * this tab that says whether the tabela can bind here at all (#1087).
   */
  tabelaMedidas: { nome: string; chartsMap: Record<string, unknown> | null } | null;
  /** `null` while the produto doc is still loading — NOT 0. */
  produtoFotoCount: number | null;
  canWrite: boolean;
  /** Whether the ML HTTP client exists (no authenticated user ⇒ null). */
  hasClient: boolean;
  disabled?: boolean;
  /** Anything this listing's controls must wait for. */
  loading: boolean;
  /** Separates this listing from the one above it in the same account. */
  showDivider?: boolean;
  /** Errors keyed by control — ML's rejection, its moderação, our 422. */
  serverErrors: Record<string, string[]>;
  /** The last stock-push outcome for THIS listing, if any. */
  stockResult?: StockPushRow;
  /** Resolved this session, for a User-Products listing. */
  urlResolvida: string | null;
  rechecking: boolean;
  /** True while ANY listing's re-check is in flight — the action is single-flight. */
  recheckBusy: boolean;
  abrindo: boolean;
  /** Re-read this listing from ML; the reason travels up to pick the toast. */
  onReverificar: (motivo: MotivoReverificacao) => void;
  /** Undefined with no client: reading a public URL still needs one. */
  onAbrirAnuncio?: () => void;
  onDirtyChange: (linkDocId: string, dirty: boolean) => void;
  onLoadingChange: (linkDocId: string, loading: boolean) => void;
  registerFlush: (linkDocId: string, save: ListingSaveFn | null) => void;
  /** Our own 422 pre-flight refusals for THIS listing's last publish. */
  issues: readonly string[];
  /** Why Publicar is disabled, in words — `null` when it is enabled. */
  publishReason: string | null;
  /**
   * A publish is in flight for THIS listing: `true` when it carries prices,
   * `false` when it does not, `null` when nothing is running here. Three states
   * because the two publish actions share one handler, and a plain boolean would
   * spin both buttons and leave the operator unable to tell which one is going.
   */
  publishing: boolean | null;
  onPublish: (withPrices: boolean) => void;
  /**
   * Ask to remove this listing. Undefined hides the control — the operator lacks
   * `PERM.produto.delete`, which is the bit Firestore rules require for a link
   * doc (the subcollection inherits the produto's permissions).
   */
  onExcluir?: () => void;
  excluindo: boolean;
  /**
   * Ask to drop this listing's dead Mercado Livre identity and keep the draft
   * (#1226). Undefined hides the control, same gate as {@link onExcluir}:
   * `PERM.produto.delete`, the bit Firestore rules require to write a link doc's
   * removal — both actions destroy the listing's link to ML.
   */
  onDescartar?: () => void;
  descartando: boolean;
  /**
   * Pause or reactivate this listing on Mercado Livre. Undefined hides the
   * control — no client, or the operator lacks `PERM.integracao.write`, the bit
   * the backend route enforces.
   *
   * ⚠️ WHICH action is offered is not this component's decision: it comes from
   * `acaoStatusAnuncio`, the same predicate the backend refuses by. A local rule
   * here would be the drift that offers a button the server rejects.
   */
  onDefinirStatus?: (acao: AcaoStatusAnuncio) => void;
  /** This listing's status change is in flight. */
  alterandoStatus: boolean;
  /** ANY listing's status change is in flight — the action is single-flight. */
  statusBusy: boolean;
  /**
   * (Re-)send this listing's per-SKU fiscal data to ML's Faturador without
   * republishing (#745) — after an imposto edit, say. Undefined hides the
   * control: no client, or the operator lacks `PERM.integracao.write`, the bit
   * the backend route enforces.
   */
  onEnviarDadosFiscais?: () => void;
  onMigrar?: (acao: 'iniciar' | 'reverificar') => void;
  migrando?: boolean;
  migrationStartDisabled?: boolean;
  /** This listing's fiscal-data send is in flight. */
  enviandoDadosFiscais: boolean;
}

export function AnuncioBlock({
  produtoId,
  linkDocId,
  integracaoId,
  link,
  db,
  produtoNome,
  produtoEhUsado,
  produtoCondicao,
  produtoMedidas,
  produtoMarca,
  tabelaMedidas,
  produtoFotoCount,
  canWrite,
  hasClient,
  disabled,
  loading,
  showDivider,
  serverErrors,
  stockResult,
  urlResolvida,
  rechecking,
  recheckBusy,
  abrindo,
  onReverificar,
  onAbrirAnuncio,
  onDirtyChange,
  onLoadingChange,
  registerFlush,
  issues,
  publishReason,
  publishing,
  onPublish,
  onExcluir,
  excluindo,
  onDescartar,
  descartando,
  onDefinirStatus,
  alterandoStatus,
  statusBusy,
  onEnviarDadosFiscais,
  enviandoDadosFiscais,
  onMigrar,
  migrando,
  migrationStartDisabled,
}: AnuncioBlockProps) {
  // A listing ML has never accepted. `''` counts as never published, matching
  // the backend's own `link.id !== ''` test: the schema permits it and the
  // migrated corpus contains it.
  const isFirstPublish = (link.id ?? '') === '';
  const isUserProducts = link.isUserProductModel === true;
  const membros = useMembrosDoAnuncio(db, produtoId, linkDocId, isUserProducts);
  // Recomputed per render on purpose: the picker is a few comparisons over at
  // most `MAX_MEMBROS` rows, and memoising it would only add a dependency list.
  // ⚠️ Not for an unpublished parent: "Descartar anúncio removido" clears the
  // parent's id while its old member links may still sit on disk, and linking
  // to one of those would advertise the listing ML removed.
  const membroItemId =
    isUserProducts && !isFirstPublish
      ? membroParaLink((membros.data ?? []).map((m) => m.data))
      : null;
  // #1226. Read from the LINK for the same reason `acaoDeStatus` below is: the
  // controls repaint from the live snapshot the backend just wrote.
  const removido = anuncioRemovidoPorModeracao(link);
  // ⚠️ Read from the LINK, so the control repaints from the live snapshot the
  // backend just wrote — the same feedback model "Reverificar" relies on.
  const acaoDeStatus = acaoStatusAnuncio(link as unknown as Record<string, unknown>);
  const migrationPending = link.estado === ESTADO_PUBLICACAO_ML.aguardandoMigracao;
  const showMigration =
    onMigrar &&
    link.isUserProductModel !== true &&
    /^MLB\d+$/.test(link.id ?? '') &&
    (migrationPending || !estadoEncerraAnuncio(link.estado));
  return (
    <Stack gap="sm" data-testid={`ml-anuncio-${linkDocId}`}>
      {showDivider && <Divider />}
      <ListingStatusStrip
        link={link}
        canWrite={hasClient && canWrite}
        disabled={Boolean(disabled) || recheckBusy || loading}
        rechecking={rechecking}
        onReverificar={onReverificar}
        urlResolvida={urlResolvida}
        membroItemId={membroItemId}
        abrindo={abrindo}
        onAbrirAnuncio={onAbrirAnuncio}
      />
      {/* Directly under the strip it explains: the family status above is a FOLD
          over these, so an operator who sees "pausado" can find WHICH variation
          ML paused without leaving the tab (#1142). Renders nothing for a legacy
          listing or one with no member links. */}
      <VariacoesAnuncioTable
        membros={membros}
        isUserProducts={isUserProducts}
        linkStatus={link.status ?? null}
        linkSubStatus={link.sub_status ?? null}
      />
      {stockResult && (
        <Text
          size="xs"
          c={
            stockResult.outcome === 'enviado'
              ? 'green'
              : stockResult.outcome === 'falha'
                ? 'red'
                : 'dimmed'
          }
          data-testid={`ml-envio-estoque-${linkDocId}`}
        >
          {stockResult.mensagem}
        </Text>
      )}
      {/* The read-only publication facts come BEFORE the editable form: they are
          what the operator opens the tab to check (is it live? at what price?
          what did ML reject?), and they were previously buried under a long
          form. */}
      <ListingDetails link={link} produtoFotoCount={produtoFotoCount} />
      {/* Beside the read-only facts and ABOVE the form: it explains a publish
          that has not happened yet, so it belongs with what the operator
          checks rather than with what they edit. */}
      {tabelaMedidas != null && (
        <TabelaMedidasResumo
          integracaoId={integracaoId}
          categoryId={link.category_id ?? null}
          nomeDaTabela={tabelaMedidas.nome}
          chartsMap={tabelaMedidas.chartsMap}
          linkAttributes={link.attributes ?? []}
        />
      )}
      <ListingForm
        produtoId={produtoId}
        linkDocId={linkDocId}
        integracaoId={integracaoId}
        produtoNome={produtoNome}
        produtoEhUsado={produtoEhUsado}
        produtoCondicao={produtoCondicao}
        produtoMedidas={
          produtoMedidas == null
            ? null
            : link.isUserProductModel === true
              ? produtoMedidas.userProducts
              : produtoMedidas.legado
        }
        produtoMarca={produtoMarca}
        link={link}
        db={db}
        canWrite={canWrite}
        disabled={disabled}
        serverErrors={serverErrors}
        onDirtyChange={onDirtyChange}
        onLoadingChange={onLoadingChange}
        registerFlush={registerFlush}
      />
      {issues.length > 0 && (
        <Alert color="red" variant="light" title="Publicação bloqueada">
          <List size="sm">
            {issues.map((issue) => (
              <List.Item key={issue}>{issue}</List.Item>
            ))}
          </List>
        </Alert>
      )}
      <Group align="flex-end" gap="sm">
        {/* ⚠️ The <span> is load-bearing: Mantine turns pointer events OFF on a
            disabled button, so a Tooltip wrapping it directly never fires.
            Wrapping an inline-block element instead is the idiom that works —
            see `PermGate`.
            ⚠️ A wrapper does not change the button's accessible name (`Publicar
            no Mercado Livre` / `Republicar`), which the vendas e2e locates by
            role+name. An `aria-label` here would silently break it. */}
        <Tooltip
          label={publishReason}
          disabled={publishReason == null}
          withArrow
          position="bottom"
          multiline
          w={260}
        >
          <span style={{ display: 'inline-block' }}>
            <Button
              type="button"
              variant={isFirstPublish ? 'filled' : 'light'}
              onClick={() => onPublish(false)}
              loading={publishing === false}
              disabled={publishReason != null}
            >
              {isFirstPublish ? 'Publicar no Mercado Livre' : 'Republicar'}
            </Button>
          </span>
        </Tooltip>
        {/* The paired action (#798). A publish never carries prices, so without
            this the operator has no way to say "and the price too" from the
            produto screen. Shares `publishReason` — it is the same publish with
            one extra call, so every guard that blocks one blocks the other by
            definition.

            ⚠️ The price half is still account-scoped: `enviarPrecos` takes
            `{integracaoId, produtoIds}` and the plan resolves one price per
            (produto, conta), so every listing of this account on this produto
            lands on the same value. Scoping it per listing would be a
            difference with no effect. */}
        <Tooltip
          label={publishReason}
          disabled={publishReason == null}
          withArrow
          position="bottom"
          multiline
          w={260}
        >
          <span style={{ display: 'inline-block' }}>
            <Button
              type="button"
              variant="light"
              onClick={() => onPublish(true)}
              loading={publishing === true}
              disabled={publishReason != null}
            >
              {isFirstPublish ? 'Publicar e atualizar preços' : 'Republicar e atualizar preços'}
            </Button>
          </span>
        </Tooltip>
        {/* Pause / reactivate — the only lifecycle control this app has over a
            LIVE listing. `acaoStatusAnuncio` decides which one is offered (and
            whether any is), and it is the SAME predicate the backend route
            refuses by, so the button can never promise what the server declines.

            ⚠️ It is deliberately NOT rendered for a cancelled listing: `closed`
            is terminal on ML, so both directions would only earn a 400. */}
        {onDefinirStatus && acaoDeStatus != null && (
          <Button
            type="button"
            variant="default"
            onClick={() => onDefinirStatus(acaoDeStatus)}
            loading={alterandoStatus}
            disabled={Boolean(disabled) || loading || (statusBusy && !alterandoStatus)}
          >
            {acaoDeStatus === ACAO_STATUS_ANUNCIO.pausar ? 'Pausar anúncio' : 'Reativar anúncio'}
          </Button>
        )}
        {showMigration && (
          <Button
            type="button"
            variant="default"
            loading={migrando}
            disabled={Boolean(disabled) || loading || (!migrationPending && migrationStartDisabled)}
            onClick={() => onMigrar(migrationPending ? 'reverificar' : 'iniciar')}
          >
            {migrationPending ? 'Verificar migração' : 'Migrar para User Products (UPtin)'}
          </Button>
        )}
        {/* #745 — every publish already sends the fiscal data; this re-sends it
            after an imposto edit, which ML would otherwise never hear about.
            Only for a listing ML knows: there is no item to link a SKU to yet. */}
        {onEnviarDadosFiscais && !isFirstPublish && !removido && !migrationPending && (
          <Button
            type="button"
            variant="default"
            onClick={onEnviarDadosFiscais}
            loading={enviandoDadosFiscais}
            disabled={Boolean(disabled) || loading}
          >
            Enviar dados fiscais
          </Button>
        )}
        {/* For a listing Mercado Livre has never seen, or one it has REMOVED.
            Removing a listing that is still LIVE would orphan it:
            `itemsStatusSync` would stop resolving it, both sweeps would stop
            reaching it, and its child `variacaoMercadoLivre` docs would dangle.
            Deleting a produto in the ERP deliberately leaves the marketplace
            untouched (#476, closed by decision) — the operator's way to take a
            live listing off the air is "Pausar anúncio" above, never a delete.
            ⚠️ That argument is exactly what admits `removido` (#1226): ML already
            took the listing down, so there is nothing live left to orphan, and
            the delete carries the member links with it. */}
        {/* #1226, and it is offered BEFORE the delete deliberately: the produto
            is almost always publishable again after fixing whatever ML objected
            to (the case that motivated the issue is a wrong category), and this
            is the action that keeps the título, categoria, atributos, descrição
            and tabela de medidas the operator already wrote. */}
        {removido && onDescartar && (
          <Button
            type="button"
            variant="light"
            color="orange"
            onClick={onDescartar}
            loading={descartando}
            disabled={Boolean(disabled) || loading}
          >
            Descartar anúncio removido
          </Button>
        )}
        {(isFirstPublish || removido) && onExcluir && (
          <Button
            type="button"
            variant="subtle"
            color="red"
            onClick={onExcluir}
            loading={excluindo}
            disabled={Boolean(disabled) || loading}
          >
            Excluir anúncio
          </Button>
        )}
        {publishReason != null && (
          // Repeated below the buttons, not only in the tooltip: the vendas e2e
          // asserts the categoria one as visible page text, and a tooltip is not
          // reachable without a hover.
          <Text size="xs" c="dimmed">
            {publishReason}
          </Text>
        )}
      </Group>
    </Stack>
  );
}
