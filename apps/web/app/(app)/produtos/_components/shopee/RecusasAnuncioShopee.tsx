'use client';

import { Alert, List, Stack, Text } from '@mantine/core';
import {
  ehRascunhoShopee,
  mecanismosDaRecusaAnterior,
  recusaEstoqueDoAnuncioShopeeLegivel,
  recusaPrecoDoAnuncioShopeeLegivel,
  type ProdutoShopeeLink,
} from '@delfrance/schemas';

import {
  formatarInstanteShopee,
  textoDaEtapaShopee,
  textosDasRecusasGuardadasShopee,
} from '@/lib/shopee/anuncioProduto';
import { textoPreenchido } from './campos';

export interface RecusasAnuncioShopeeProps {
  link: ProdutoShopeeLink;
  /** The instant the stock skip set is read against (`pularPorRecusaAnterior` takes it as a parameter). */
  agoraMs: number;
}

/**
 * What was REFUSED on this listing, as the senders stored it: the last failed
 * publish, the stock and the price refusals, a failed scheduled publish, and a
 * fiscal block that was left out.
 *
 * ⚠️ WHEN a stored refusal still shows is never decided here (#1369). It is
 * `shopeeLinkLeitura.ts` in `@delfrance/schemas` — a refusal shows while no
 * success stamp is newer, a tie shows it — the module `apps/shopee` reads the
 * same documents with. The stock refusal ALSO shows while the stock gate's skip
 * set is armed (`mecanismosDaRecusaAnterior`, the two halves of the gate's own
 * `pularPorRecusaAnterior`): that skip is the operative fact even when a late
 * success stamp hid the sentence, and WHICH half is armed decides what the
 * notice promises (`fraseDaSuspensao`).
 */
export function RecusasAnuncioShopee({ link, agoraMs }: RecusasAnuncioShopeeProps) {
  const falha = lerFalhaPublicacao(link.falhaPublicacao);
  const estoqueLegivel = recusaEstoqueDoAnuncioShopeeLegivel(link);
  const suspensao = mecanismosDaRecusaAnterior(link, agoraMs);
  const estoqueSuspenso = suspensao.tempo || suspensao.estado;
  const precoLegivel = recusaPrecoDoAnuncioShopeeLegivel(link);
  const agendamentoFalhouEm = formatarInstanteShopee(link.agendamentoFalhouEm);
  const taxInfoOmitido = textoPreenchido(link.taxInfoOmitido);

  if (
    falha === null &&
    !estoqueLegivel &&
    !estoqueSuspenso &&
    !precoLegivel &&
    agendamentoFalhouEm === null &&
    taxInfoOmitido === null
  ) {
    return null;
  }

  return (
    <Stack gap="xs">
      {falha !== null && (
        <Alert color="red" variant="light" title="A última publicação falhou">
          {falha.em !== null && <Text size="sm">Em {falha.em}.</Text>}
          {falha.etapa !== null && (
            // Worded by the outcome panel's own reader — never the raw code
            // (review R8-copy#15) — and by the block's kind: a DRAFT has no
            // «Reverificar» to name (R8-copy#2).
            <Text size="sm">
              {textoDaEtapaShopee(falha.etapa, { ehRascunho: ehRascunhoShopee(link) })}
            </Text>
          )}
          {falha.problemas.length > 0 ? (
            <List size="sm" spacing={2}>
              {falha.problemas.map((p, i) => (
                <List.Item key={i}>{p}</List.Item>
              ))}
            </List>
          ) : (
            falha.mensagem !== null && <Text size="sm">{falha.mensagem}</Text>
          )}
        </Alert>
      )}
      {(estoqueLegivel || estoqueSuspenso) && (
        <Alert color="yellow" variant="light" title="Estoque recusado">
          <Text size="sm">
            {sentencaDaRecusa(
              link.estoqueRecusaEm,
              link.estoqueRecusaMensagem,
              link.estoqueRecusaMotivo,
              link.estoqueRecusaCodigo,
            )}
          </Text>
          {estoqueSuspenso && (
            <Text size="sm" mt={4}>
              {fraseDaSuspensao(suspensao, link.estoqueRecusaAte)}
            </Text>
          )}
        </Alert>
      )}
      {precoLegivel && (
        <Alert color="yellow" variant="light" title="Preço recusado">
          <Text size="sm">
            {sentencaDaRecusa(
              link.precoRecusaEm,
              link.precoRecusaMensagem,
              link.precoRecusaMotivo,
              link.precoRecusaCodigo,
            )}
          </Text>
        </Alert>
      )}
      {agendamentoFalhouEm !== null && (
        <Alert color="orange" variant="light">
          Uma publicação agendada falhou em {agendamentoFalhouEm} — a Shopee não informa o motivo.
        </Alert>
      )}
      {taxInfoOmitido !== null && (
        <Text size="sm" c="dimmed">
          Dados fiscais não enviados na última publicação ({taxInfoOmitido}).
        </Text>
      )}
    </Stack>
  );
}

/**
 * Why the stock sender skips this listing, worded by WHICH of the gate's two
 * mechanisms is armed (`mecanismosDaRecusaAnterior` — never re-derived here):
 *
 * - TIME only — it lifts at the deadline, whatever the listing does meanwhile;
 *   "it comes back when the listing changes" would be false.
 * - STATE only — it lifts when the listing's reading moves. No deadline is
 *   printed: one that is absent or already past is not what holds it.
 * - both — only on a refusal stored before 2026-12-22, when a promotion lock
 *   recorded the fingerprint beside its deadline: after the deadline the STATE
 *   half still holds until the reading moves.
 */
function fraseDaSuspensao(
  { tempo, estado }: { readonly tempo: boolean; readonly estado: boolean },
  ate: unknown,
): string {
  const prazo = formatarInstanteShopee(ate);
  const ateOPrazo = prazo === null ? 'até o prazo registrado' : `até ${prazo}`;
  if (tempo && estado) {
    return (
      `O envio automático de estoque está suspenso para este anúncio ${ateOPrazo}; ` +
      'depois disso, como a Shopee já o recusou neste mesmo estado, só volta quando o anúncio mudar.'
    );
  }
  if (tempo) return `O envio automático de estoque está suspenso para este anúncio ${ateOPrazo}.`;
  return (
    'O envio automático de estoque está suspenso para este anúncio: a Shopee já o recusou ' +
    'neste mesmo estado. Ele volta quando o anúncio mudar.'
  );
}

/**
 * `Em <data>: <mensagem> (código <código>)` — the stored sentence first, the
 * slug when no sentence was stored, and Shopee's code VERBATIM (it is stored
 * unstripped so it can be matched against Shopee's own documentation).
 */
function sentencaDaRecusa(
  em: unknown,
  mensagem: unknown,
  motivo: unknown,
  codigo: unknown,
): string {
  const quando = formatarInstanteShopee(em);
  const texto =
    textoPreenchido(mensagem) ?? textoPreenchido(motivo) ?? 'Recusado sem motivo registrado.';
  const cod = textoPreenchido(codigo);
  return `${quando === null ? '' : `Em ${quando}: `}${texto}${cod === null ? '' : ` (código ${cod})`}`;
}

/**
 * The last failed publish, read field by field from the stored (possibly raw)
 * value. Each stored refusal row reads the tab's OWN copy of its `motivo`
 * first (`textoDaRecusaGuardadaShopee`, #1911 rev. 2a #12) and its stored
 * `mensagem` only as the fallback: a draft's refused `add_item` is stamped
 * here, and Shopee's English prose (`anuncio-semelhante-existente`, its
 * `error_repeated_mtsku`) must not be what stays on screen once the outcome
 * panel is gone. A row with neither is dropped, and so is a later row of a
 * refusal-wide copy already shown (#2015's `logistica-nao-confirmada` and
 * #1911 P14b's (CPY-4) `logistica-sem-valor-gravado`, one row per lost channel, each motivo
 * folded on its own) — `textosDasRecusasGuardadasShopee`. The stored `etapa` is kept
 * as the CODE here and worded at render by `textoDaEtapaShopee` (an
 * own-property label lookup with a neutral fallback): the raw code — `add_item`,
 * an etapa this build does not know, `constructor` — is never printed.
 */
function lerFalhaPublicacao(valor: unknown): {
  em: string | null;
  etapa: string | null;
  mensagem: string | null;
  problemas: string[];
} | null {
  if (typeof valor !== 'object' || valor === null || Array.isArray(valor)) return null;
  const f = valor as Record<string, unknown>;
  const problemas = textosDasRecusasGuardadasShopee(f.problemas);
  return {
    em: formatarInstanteShopee(f.em),
    etapa: textoPreenchido(f.etapa),
    mensagem: textoPreenchido(f.mensagem),
    problemas,
  };
}
