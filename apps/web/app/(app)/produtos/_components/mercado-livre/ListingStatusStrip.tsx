'use client';

import { useState } from 'react';
import { Alert, Anchor, Badge, Button, Group, Image, List, Stack, Text } from '@mantine/core';
import {
  ESTADO_PUBLICACAO_ML,
  ESTADO_PUBLICACAO_ML_LABELS,
  type EstadoPublicacaoMl,
  type ProdutoMercadoLivreLink,
} from '@delfrance/schemas';

import {
  isStockLatched,
  listingModel,
  listingPermalink,
  parseEstado,
} from '@/lib/mercado-livre/listingLinks';
import { splitCausas, textoDaCausa } from '@/lib/mercado-livre/listingCausas';
import {
  corDaModeracao,
  fotoDaEvidencia,
  moderacaoNaoConsultada,
  moderacoesDoLink,
  secoesLabel,
  severidadeModeracao,
  type FotoDaEvidencia,
} from '@/lib/mercado-livre/listingModeracoes';

/** How many `evidencias` are worth showing before the list stops being read. */
const MAX_EVIDENCIAS_VISIVEIS = 3;

/** Side of an evidence thumbnail, in px. */
const TAMANHO_MINIATURA = 64;

/** Badge colour per old-shape estado code. */
const ESTADO_COLORS: Record<EstadoPublicacaoMl, string> = {
  r: 'gray',
  a: 'blue',
  ep: 'blue',
  v: 'yellow',
  p: 'green',
  pa: 'yellow',
  c: 'gray',
  E: 'red',
  am: 'orange',
  // RED, not the `cancelado` grey: this one is not a lifecycle end the seller
  // chose, it is revenue lost without anyone being told (#1226).
  rm: 'red',
};

/**
 * Why the operator asked for a re-check. The two entry points want different
 * feedback, so the reason travels with the call instead of being guessed at the
 * far end: `'latch'` is the stock escape hatch (#781), `'moderacao'` is the
 * "consultar motivo" button in the not-consulted notice (#1239).
 *
 * Exported because the callback crosses three components on its way up —
 * strip → {@link AnuncioBlock} → {@link ContaPanel} → the editor — and an
 * inline union repeated four times is a union that drifts.
 */
export type MotivoReverificacao = 'latch' | 'moderacao';

export interface ListingStatusStripProps {
  link: ProdutoMercadoLivreLink;
  /** Enables the latch escape hatch; false for a read-only operator. */
  canWrite: boolean;
  disabled: boolean;
  rechecking: boolean;
  /**
   * Re-read this listing from ML. The argument says WHY, because the two entry
   * points want different feedback: `'latch'` is the stock escape hatch (#781)
   * and talks about stock, `'moderacao'` is the "consultar motivo" button in the
   * not-consulted notice (#1239) and must not.
   */
  onReverificar: (motivo: MotivoReverificacao) => void;
  /**
   * A listing URL the editor has already resolved from Mercado Livre — the
   * User-Products answer {@link listingPermalink} cannot compute on its own.
   * Once present the affordance is a plain anchor again, so a second click
   * costs no round trip.
   */
  urlResolvida?: string | null;
  /**
   * A member's own MLB item id, for a User-Products anúncio whose member links
   * are on hand (`membroParaLink`). Its page is the answer with NO round trip,
   * which is also what keeps the link working when ML no longer resolves the
   * família id stored on the parent — the case where every variation's own link
   * opened and this one said "o anúncio não existe mais".
   */
  membroItemId?: string | null;
  /** True while {@link onAbrirAnuncio} is resolving this listing's URL. */
  abrindo?: boolean;
  /**
   * Ask the backend where this listing lives and open it. Omitted (or absent
   * along with a client) leaves an unresolvable listing with no affordance,
   * which is the pre-existing behaviour.
   */
  onAbrirAnuncio?: () => void;
}

/**
 * The photo ML objected to. The id alone matches nothing the operator can see,
 * so it becomes the alt text and the tooltip, and comes back as plain text when
 * the image does not load.
 */
function EvidenciaFoto({ id, foto }: { id: string; foto: FotoDaEvidencia }) {
  const [falhou, setFalhou] = useState(false);
  if (falhou) {
    return (
      <Text size="xs" c="dimmed">
        {id}
      </Text>
    );
  }
  return (
    <Anchor href={foto.original} target="_blank" rel="noopener noreferrer" title={id}>
      <Image
        src={foto.miniatura}
        alt={`Foto ${id}`}
        w={TAMANHO_MINIATURA}
        h={TAMANHO_MINIATURA}
        fit="contain"
        radius="sm"
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => {
          setFalhou(true);
        }}
      />
    </Anchor>
  );
}

/**
 * What ML matched, up to {@link MAX_EVIDENCIAS_VISIVEIS}: photos as thumbnails,
 * everything else as the text ML sent.
 */
function Evidencias({
  secoes,
  evidencias,
}: {
  secoes: readonly string[];
  evidencias: readonly string[];
}) {
  const textos: string[] = [];
  const fotos: { id: string; foto: FotoDaEvidencia }[] = [];
  for (const evidencia of evidencias.slice(0, MAX_EVIDENCIAS_VISIVEIS)) {
    const foto = fotoDaEvidencia(secoes, evidencia);
    if (foto == null) textos.push(evidencia);
    else fotos.push({ id: evidencia, foto });
  }
  const extras = evidencias.length - MAX_EVIDENCIAS_VISIVEIS;
  const sufixo = extras > 0 ? `(+${String(extras)})` : '';

  if (fotos.length === 0) {
    return (
      <Text size="xs" c="dimmed">
        Detectado: {textos.join(', ')} {sufixo}
      </Text>
    );
  }
  return (
    <Group gap="xs" mt={4}>
      <Text size="xs" c="dimmed">
        Detectado: {textos.join(', ')}
      </Text>
      {fotos.map(({ id, foto }, i) => (
        <EvidenciaFoto key={`${id}-${String(i)}`} id={id} foto={foto} />
      ))}
      {sufixo !== '' && (
        <Text size="xs" c="dimmed">
          {sufixo}
        </Text>
      )}
    </Group>
  );
}

/**
 * Everything the operator needs to know about a listing's current state with ML:
 * which model it uses, where it lives, what ML last said, and whether stock sync
 * is stopped.
 *
 * Split out of the old single-file tab so the same strip can head each listing
 * in the full editor. Three things are new here versus what shipped before:
 *
 *  - the **model badge** (User Products vs the legacy variations shape). Both
 *    coexist indefinitely and they behave differently on publish, so which one a
 *    listing uses must be visible without opening anything.
 *  - the raw **`status` / `sub_status`** ML reports. `estado` is our derived
 *    short code; these are what actually distinguishes "paused by me" from
 *    "paused by ML for `out_of_stock`", which is the difference between waiting
 *    and acting.
 *  - a link to the **live listing**. Legacy listings resolve client-side; a
 *    User-Products family's stored id addresses nothing public, so there the
 *    link goes to a member's own item (`membroItemId`) when the member links are
 *    on hand, and only otherwise asks the backend for the URL on click
 *    (`onAbrirAnuncio`), turning into an ordinary anchor once it has one.
 */
export function ListingStatusStrip({
  link,
  canWrite,
  disabled,
  rechecking,
  onReverificar,
  urlResolvida,
  membroItemId,
  abrindo = false,
  onAbrirAnuncio,
}: ListingStatusStripProps) {
  const estado = parseEstado(link.estado);
  const model = listingModel(link);
  const latched = isStockLatched(link);
  // The resolved URL wins. Next, a member's own item: a User-Products família's
  // stored id addresses nothing public, so without a member `listingPermalink`
  // answers null and the control below asks the backend instead.
  const permalink =
    urlResolvida ?? listingPermalink(link, { firstMemberItemId: membroItemId ?? null });
  // Published under User Products, where the stored id is a FAMILY and no
  // string transform reaches a page — so the affordance asks ML instead. Same
  // words either way: the operator should not have to know which of the two
  // coexisting models produced this listing.
  //
  // Deliberately scoped to that model rather than to "permalink == null": a
  // LEGACY id that yields no URL is malformed, and offering a control that can
  // only come back with "o anúncio não existe mais" would misdescribe it.
  const podeResolver =
    permalink == null &&
    model === 'user-products' &&
    (link.id ?? '') !== '' &&
    onAbrirAnuncio != null;

  // `errors` is written by the publish flow, the price sync AND the stock
  // sender, so the title must not blame any one of them (#781).
  const persistedErrors = (link.errors ?? []).filter(
    (e): e is string => typeof e === 'string' && e.length > 0,
  );
  // The structured half of the same diagnosis. `gerais` is what has no control
  // to sit on; per-field causes are rendered BY the control, inside ListingForm.
  const { gerais, avisos, temCausas } = splitCausas(link);
  const subStatus = (link.sub_status ?? []).filter(
    (s): s is string => typeof s === 'string' && s.length > 0,
  );
  // ML's POLICY verdict on the listing (#1087) — a different thing from `causas`
  // below, which is ML refusing a write of OURS.
  const moderacoes = moderacoesDoLink(link);

  return (
    <Stack gap="xs">
      <Group justify="space-between" wrap="nowrap">
        <Group gap="xs" wrap="wrap">
          <Text size="sm">
            {link.id != null ? `Anúncio ${link.id}` : 'Rascunho — ainda não publicado'}
          </Text>
          {permalink != null && (
            <Anchor href={permalink} target="_blank" rel="noopener noreferrer" size="sm">
              ver no Mercado Livre
            </Anchor>
          )}
          {podeResolver && (
            <Anchor
              component="button"
              type="button"
              size="sm"
              onClick={onAbrirAnuncio}
              disabled={abrindo}
            >
              {abrindo ? 'abrindo…' : 'ver no Mercado Livre'}
            </Anchor>
          )}
        </Group>
        <Group gap="xs" wrap="nowrap">
          <Badge
            variant="light"
            color={model === 'user-products' ? 'teal' : 'gray'}
            data-testid={`ml-modelo-${model}`}
          >
            {model === 'user-products' ? 'User Products' : 'Variações do anúncio'}
          </Badge>
          <Badge color={estado ? ESTADO_COLORS[estado] : 'gray'}>
            {estado ? ESTADO_PUBLICACAO_ML_LABELS[estado] : 'Desconhecido'}
          </Badge>
        </Group>
      </Group>

      {(link.status != null || subStatus.length > 0) && (
        // The raw ML values behind the derived estado — `paused` alone is the
        // seller's own pause, `paused` + `out_of_stock` is ML reacting to zero
        // stock, and only the second one resolves itself.
        <Text size="xs" c="dimmed">
          Mercado Livre: {link.status ?? 'sem status'}
          {subStatus.length > 0 ? ` · ${subStatus.join(', ')}` : ''}
        </Text>
      )}

      {/* ⚠️ The pause is UNDONE BY AN ORDINARY SAVE, and nothing else says so.
          `buildItemPayload`/`buildUserProductItemPayload` send `status: 'active'`
          on every update — legacy parity, kept deliberately — so "Salvar
          anúncios" or "Republicar" reactivates a listing the operator paused on
          purpose, with no message anywhere. Shipping the pause button without
          this line would be shipping a control an unrelated action silently
          reverses.

          Gated on the DERIVED estado rather than the raw status, so it also
          covers a legacy row that carries `estado 'pa'` and no `status`. */}
      {/* ⚠️ The one estado whose remedy is NOT on this listing. Everything else in
          this strip explains a state the operator waits out or fixes in place;
          a removal is terminal on ML's side (REASON, no REMEDY), so the only
          useful sentence names the two controls below the form. Without it the
          operator reads "Removido pelo Mercado Livre", finds Republicar
          disabled, and has nothing to go on. */}
      {estado === ESTADO_PUBLICACAO_ML.removidoPorModeracao && (
        <Text size="xs" c="red" data-testid="ml-aviso-removido">
          O Mercado Livre removeu este anúncio e ele não pode ser reativado. Use “Descartar anúncio
          removido” para publicar um novo com os mesmos dados, ou exclua o anúncio.
        </Text>
      )}

      {estado === ESTADO_PUBLICACAO_ML.pausado && (
        <Text size="xs" c="orange" data-testid="ml-aviso-pausado">
          Anúncio pausado. Salvar ou republicar este anúncio o reativa no Mercado Livre.
        </Text>
      )}

      {/* ML's own moderation (#1087) — the explanation for the status line right
          above it, which is why it sits here and not with the causas below.
          Before this the operator read `paused · moderation_penalty` and had
          nowhere at all to learn what ML actually objected to.

          ⚠️ NOT gated on `estado`/`latched`. A `poor_quality_thumbnail`
          moderation leaves the listing `active` and merely strips its exposure —
          exactly the case that made `moderacoes` a separate field from `errors`
          — so gating on the error states would hide the one moderation the
          operator has no other way to discover.

          ⚠️ EVERY entry is listed, including those `moderacoesPorCampo` also
          pins to a control. See the additive rule in `listingCausas.ts`: this
          repo already shipped a banner that depended on what the form rendered,
          and a rejection pinned to an unrendered control showed up nowhere. */}
      {moderacoes.length > 0 && (
        <Alert
          color={corDaModeracao(moderacoes)}
          variant="light"
          title="Moderação do Mercado Livre"
          data-testid="ml-moderacoes"
        >
          <List size="sm">
            {moderacoes.map((moderacao, i) => {
              const severidade = severidadeModeracao(moderacao);
              const onde = secoesLabel(moderacao.secoes);
              // Already trimmed and blank-free: `moderacoesDoLink` normalises,
              // which is also what makes the `?? …` and `!= null` tests below
              // right rather than nearly-right.
              const evidencias = moderacao.evidencias;
              return (
                <List.Item key={`${moderacao.nome ?? 'sem-filtro'}-${String(i)}`}>
                  {/* `sem-motivo` prints OUR framed sentence, never the bare
                      filter id: a raw SCREAMING_SNAKE token sitting where the
                      operator expects ML's Portuguese reads as a translated
                      reason and is not one. */}
                  {moderacao.motivo ?? 'O Mercado Livre não informou o motivo desta moderação.'}
                  {moderacao.nome != null && (
                    <Text span size="xs" c="dimmed">
                      {' '}
                      · {moderacao.nome}
                    </Text>
                  )}
                  {onde.length > 0 && (
                    <Text size="xs" c="dimmed">
                      Onde: {onde}
                    </Text>
                  )}
                  {/* ⚠️ Gated on the FIELD, never on the severity. `motivo` and
                      `remedio` are independent `wordings` lookups, so ML can send
                      a REMEDY with no REASON — the backend keeps exactly that
                      shape (`mapModeracoes`, "keeps a REMEDY-only entry"). Gating
                      this on `severidade === 'com-conserto'` discarded the one
                      actionable sentence ML did send and left the operator with
                      "não informou o motivo" and nothing to do about it. */}
                  {moderacao.remedio != null && (
                    <Text size="xs">Como corrigir: {moderacao.remedio}</Text>
                  )}
                  {/* ⚠️ Only `sem-conserto` may claim the anúncio is finished:
                      ML gave a REASON and withheld the REMEDY, which its docs say
                      means there is no way back. `sem-motivo` also has no reason,
                      but there ML simply said nothing — telling the operator to
                      give up on a listing that may be fixable is the worse error.
                      Mutually exclusive with the line above by construction:
                      `sem-conserto` implies `remedio == null`. */}
                  {severidade === 'sem-conserto' && (
                    <Text size="xs">
                      O Mercado Livre não indicou correção — este anúncio não pode ser reativado.
                    </Text>
                  )}
                  {evidencias.length > 0 && (
                    <Evidencias secoes={moderacao.secoes} evidencias={evidencias} />
                  )}
                </List.Item>
              );
            })}
          </List>
        </Alert>
      )}

      {/* ML says this listing is moderated, but nobody ever fetched the reason
          (#1239) — the `moderacoes: null` third state. The mass import skips the
          lookup by design and a failed `/moderations` read degrades to the same
          value, so without this the operator reads `paused · moderation_penalty`
          and has no way to learn what ML objected to.

          ⚠️ BLUE, not one of the three moderation severities. Red/orange/yellow
          encode how bad ML's ANSWER is; here there is no answer yet. Borrowing a
          severity would assert a verdict we do not have — the same class of
          mistake as rendering `sem-motivo` as `sem-conserto`.

          ⚠️ Mutually exclusive with the block above by construction
          (`moderacoes == null` vs `length > 0`), so the two can never both show.

          ⚠️ Its own button, NOT the latch one below: that is gated on
          `isStockLatched` (`estado === 'E'`), and a moderated listing is `pa`,
          `v` or an `active` `p` — so the existing affordance renders on none of
          the listings this notice appears on. */}
      {moderacaoNaoConsultada(link) && (
        <Alert
          color="blue"
          variant="light"
          title="Moderação não consultada"
          data-testid="ml-moderacao-nao-consultada"
        >
          <Stack gap="xs" align="flex-start">
            {/* ⚠️ "possível", deliberately. The gate's `under_review` arm fires while ML
                is merely REVIEWING a listing — which can conclude with no moderation at
                all, and is the state every freshly published anúncio passes through
                (publish leaves `moderacoes` null — #1252). Asserting "há uma moderação"
                would be false there, on the most common occurrence of this notice. The
                weaker claim is the only one true of BOTH arms; do not tighten it without
                first splitting the two apart. */}
            <Text size="sm">
              O status deste anúncio no Mercado Livre indica uma possível moderação, mas o motivo
              ainda não foi consultado.
            </Text>
            <Button
              type="button"
              variant="default"
              size="xs"
              onClick={() => {
                onReverificar('moderacao');
              }}
              loading={rechecking}
              disabled={disabled || !canWrite}
            >
              Consultar motivo
            </Button>
          </Stack>
        </Alert>
      )}

      {/* Structured causes when we have them; the raw `errors` strings otherwise
          — a doc written by the Flutter app, or by this app before #1109, has
          `causas: null` and must keep showing what it does have. */}
      {temCausas
        ? gerais.length > 0 && (
            <Alert
              color="red"
              variant="light"
              title="Última falha do Mercado Livre"
              data-testid="ml-causas-gerais"
            >
              <List size="sm">
                {gerais.map((causa, i) => (
                  <List.Item key={`${causa.code ?? 'sem-codigo'}-${String(i)}`}>
                    {textoDaCausa(causa)}
                    {causa.code != null && (
                      <Text span size="xs" c="dimmed">
                        {' '}
                        · {causa.code}
                      </Text>
                    )}
                  </List.Item>
                ))}
              </List>
            </Alert>
          )
        : persistedErrors.length > 0 && (
            <Alert color="red" variant="light" title="Última falha do Mercado Livre">
              <List size="sm">
                {/* Index-qualified: two identical messages are legal and a bare
                    message key would collide. */}
                {persistedErrors.map((e, i) => (
                  <List.Item key={`${e}-${String(i)}`}>{e}</List.Item>
                ))}
              </List>
            </Alert>
          )}

      {/* ML applied these itself (`type: 'warning'` — *Guia para produtos →
          Validações*), so they are context, not work. Deliberately secondary:
          a warning styled like a rejection sends the operator hunting for a
          problem ML already solved. */}
      {avisos.length > 0 && (
        <Alert
          color="yellow"
          variant="light"
          title="Avisos do Mercado Livre"
          data-testid="ml-causas-avisos"
        >
          <Text size="xs" c="dimmed" mb={4}>
            O Mercado Livre ajustou estes pontos automaticamente.
          </Text>
          <List size="sm">
            {avisos.map((causa, i) => (
              <List.Item key={`${causa.code ?? 'sem-codigo'}-${String(i)}`}>
                {textoDaCausa(causa)}
              </List.Item>
            ))}
          </List>
        </Alert>
      )}

      {latched && (
        <Group gap="sm" align="center">
          <Button
            type="button"
            variant="default"
            size="xs"
            onClick={() => {
              onReverificar('latch');
            }}
            loading={rechecking}
            disabled={disabled || !canWrite}
          >
            Reverificar anúncio
          </Button>
          <Text size="xs" c="dimmed">
            O envio de estoque está parado para este anúncio.
          </Text>
        </Group>
      )}
    </Stack>
  );
}
