'use client';

import { useState } from 'react';
import { Alert, Button, Checkbox, Group, Modal, Stack, Table, Text } from '@mantine/core';
import { formatReais } from '@delfrance/core/money';
import {
  MOTIVO_RECRIACAO_SHOPEE,
  PRECO_NA_RECRIACAO_SHOPEE,
  type PrecoNaRecriacaoShopee,
  type RespostaRecriarVariacoesShopee,
} from '@delfrance/schemas';

/** A republish waiting for the operator: which listing, and what it would do to it. */
export interface RecriacaoPendenteShopee {
  readonly contaId: string;
  readonly linkDocId: string;
  readonly resumo: RespostaRecriarVariacoesShopee;
}

export interface RecriarVariacoesShopeeModalProps {
  pendente: RecriacaoPendenteShopee | null;
  /** A write is in flight, the form is read-only, or the link no longer names a listing. */
  bloqueado: boolean;
  onConfirmar: (baixarPreco: boolean) => void;
  onFechar: () => void;
}

export const TITULO_RECRIAR_VARIACOES_SHOPEE = 'Recriar as variações na Shopee';

export const FRASE_RECRIACAO_MUDOU_SHOPEE =
  'As variações ou os preços mudaram depois da sua confirmação. Confira de novo.';

export const FRASE_RECRIACAO_PAUSA_SHOPEE =
  'Há variação com menos estoque do que o mínimo da Shopee. O anúncio fica pausado durante a ' +
  'troca e volta a vender no fim, já com o estoque real.';

export const FRASE_RECRIACAO_CONTEUDO_SHOPEE =
  'Como em toda republicação, o título e a descrição salvos no ERP também são enviados, e as ' +
  'fotos do anúncio são trocadas pelas do ERP.';

/** Why no tick lets this re-creation through. `null`: no limit to name, as for a rise. */
export function fraseDoPrecoBloqueadoShopee(maxQuedaPct: number | null): string {
  const limite = maxQuedaPct === null ? '' : ` (queda máxima de ${String(maxQuedaPct)} %)`;
  return (
    `Há preço que muda mais do que o limite de segurança permite${limite}. ` +
    'Confira o preço no ERP e na Shopee, corrija o que estiver errado e republique.'
  );
}

/**
 * The confirmation of a republish that RE-CREATES the listing's variations: the
 * server's summary (`respostaRecriarVariacoesShopeeSchema`), Shopee now → after.
 * It decides nothing the server does not check again: the confirmation carries
 * the summary's signature, and another reading asks again.
 */
export function RecriarVariacoesShopeeModal({
  pendente,
  bloqueado,
  onConfirmar,
  onFechar,
}: RecriarVariacoesShopeeModalProps) {
  return (
    <Modal
      opened={pendente !== null}
      onClose={onFechar}
      title={TITULO_RECRIAR_VARIACOES_SHOPEE}
      centered
      size="xl"
    >
      {pendente !== null && (
        // Mounted per opening, so "Permitir baixar preços" always starts off.
        <Confirmacao
          resumo={pendente.resumo}
          bloqueado={bloqueado}
          onConfirmar={onConfirmar}
          onFechar={onFechar}
        />
      )}
    </Modal>
  );
}

function Confirmacao({
  resumo,
  bloqueado,
  onConfirmar,
  onFechar,
}: {
  resumo: RespostaRecriarVariacoesShopee;
  bloqueado: boolean;
  onConfirmar: (baixarPreco: boolean) => void;
  onFechar: () => void;
}) {
  const [baixarPreco, setBaixarPreco] = useState(false);
  const algum = (preco: PrecoNaRecriacaoShopee) => resumo.variacoes.some((v) => v.preco === preco);
  const precoBloqueado = algum(PRECO_NA_RECRIACAO_SHOPEE.bloqueado);
  const precisaPermitir = algum(PRECO_NA_RECRIACAO_SHOPEE.autorizar);
  // The summary carries only the limit on drops, so a blocked rise must not name it.
  const quedaBloqueada = resumo.variacoes.some(
    ({ preco, antes, depois }) =>
      preco === PRECO_NA_RECRIACAO_SHOPEE.bloqueado &&
      antes?.preco != null &&
      depois?.preco != null &&
      depois.preco < antes.preco,
  );

  return (
    <Stack gap="md">
      {resumo.motivo === MOTIVO_RECRIACAO_SHOPEE.mudou && (
        <Alert color="yellow" variant="light">
          {FRASE_RECRIACAO_MUDOU_SHOPEE}
        </Alert>
      )}
      <Text size="sm">
        Na Shopee, o anúncio varia por <b>{listaDeTiers(resumo.tiersAntes)}</b>. No ERP, por{' '}
        <b>{listaDeTiers(resumo.tiersDepois)}</b>. Para ficar igual ao ERP, todas as variações do
        anúncio são trocadas:
      </Text>
      {/* `maxHeight`, not `mah`: `mah` cuts the table without a scroll. `auto` keeps the bar visible. */}
      <Table.ScrollContainer
        minWidth={560}
        maxHeight={360}
        scrollAreaProps={{ type: 'auto', offsetScrollbars: true }}
      >
        <Table withTableBorder verticalSpacing={4}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Na Shopee</Table.Th>
              <Table.Th>Depois</Table.Th>
              <Table.Th>Preço</Table.Th>
              <Table.Th>Estoque</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {resumo.variacoes.map((v, i) => (
              // The rows never reorder, and a removed variation has no id.
              <Table.Tr key={v.produtoId ?? `removida-${String(i)}`}>
                <Table.Td>{v.antes?.nome ?? 'Nova'}</Table.Td>
                <Table.Td>{v.depois?.nome ?? 'Sai do anúncio'}</Table.Td>
                <Table.Td c={COR_DO_PRECO[v.preco]}>
                  {mudanca(v.antes, v.depois, (l) => l.preco, formatReais)}
                </Table.Td>
                <Table.Td>{mudanca(v.antes, v.depois, (l) => l.estoque, String)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {resumo.pausaDuranteATroca && (
        <Alert color="yellow" variant="light">
          {FRASE_RECRIACAO_PAUSA_SHOPEE}
        </Alert>
      )}
      <Text size="sm" c="dimmed">
        {FRASE_RECRIACAO_CONTEUDO_SHOPEE}
      </Text>
      {precoBloqueado ? (
        <Alert color="red" variant="light">
          {fraseDoPrecoBloqueadoShopee(quedaBloqueada ? resumo.maxQuedaPct : null)}
        </Alert>
      ) : (
        precisaPermitir && (
          <Checkbox
            label="Permitir baixar preços"
            description="Há preço que diminui, ou que a Shopee não informou."
            checked={baixarPreco}
            onChange={(e) => setBaixarPreco(e.currentTarget.checked)}
          />
        )
      )}
      <Group justify="flex-end" gap="sm">
        <Button type="button" variant="default" onClick={onFechar}>
          Cancelar
        </Button>
        <Button
          type="button"
          color="orange"
          disabled={bloqueado || precoBloqueado || (precisaPermitir && !baixarPreco)}
          onClick={() => onConfirmar(baixarPreco)}
        >
          Recriar variações
        </Button>
      </Group>
    </Stack>
  );
}

const COR_DO_PRECO: Readonly<Record<PrecoNaRecriacaoShopee, string | undefined>> = {
  livre: undefined,
  autorizar: 'orange',
  bloqueado: 'red',
};

function listaDeTiers(tiers: readonly string[]): string {
  return tiers.length === 0 ? 'nada' : tiers.join(' e ');
}

type Lado = NonNullable<RespostaRecriarVariacoesShopee['variacoes'][number]['antes']>;

/** «antes → depois», one value when both sides read the same, `?` for one Shopee did not send. */
function mudanca(
  antes: Lado | null,
  depois: Lado | null,
  ler: (lado: Lado) => number | null,
  escrever: (valor: number) => string,
): string {
  const lados = [antes, depois].flatMap((lado) => {
    if (lado === null) return [];
    const valor = ler(lado);
    return [valor === null ? '?' : escrever(valor)];
  });
  return [...new Set(lados)].join(' → ');
}
