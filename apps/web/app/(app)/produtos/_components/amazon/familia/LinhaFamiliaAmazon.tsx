'use client';

import { Badge, Group, Paper, Stack, Text } from '@mantine/core';
import {
  CLASSE_DOC_AMAZON,
  MOTIVO_DOC_AMAZON_ILEGIVEL,
  RESULTADO_ENVIO_ESTOQUE_AMAZON,
  type MotivoDocAmazonIlegivel,
  type ResultadoEnvioEstoqueAmazon,
} from '@delfrance/schemas';

import type {
  DocSemSkuDaLinhaAmazon,
  FonteEnvioAmazon,
  LinhaFamiliaAmazon as Linha,
  SkuDaLinhaAmazon,
} from '@/lib/amazon/familia';
import { formatarInstanteJob } from '@/lib/marketplace/contaJobs/cadencia';

const ROTULO_DO_RESULTADO: Record<ResultadoEnvioEstoqueAmazon, string> = {
  [RESULTADO_ENVIO_ESTOQUE_AMAZON.aceito]: 'Aceito',
  [RESULTADO_ENVIO_ESTOQUE_AMAZON.recusado]: 'Recusado',
  [RESULTADO_ENVIO_ESTOQUE_AMAZON.aceitoComAvisos]: 'Aceito com avisos',
  [RESULTADO_ENVIO_ESTOQUE_AMAZON.incerto]: 'Sem resposta confirmada',
};

const ROTULO_DA_CLASSE: Record<DocSemSkuDaLinhaAmazon['classe'], string> = {
  [CLASSE_DOC_AMAZON.familia]: 'Família',
  [CLASSE_DOC_AMAZON.rascunho]: 'Rascunho',
  [CLASSE_DOC_AMAZON.ilegivel]: 'Ilegível',
};

const ROTULO_DO_MOTIVO: Record<MotivoDocAmazonIlegivel, string> = {
  [MOTIVO_DOC_AMAZON_ILEGIVEL.naoObjeto]: 'o documento não é um objeto',
  [MOTIVO_DOC_AMAZON_ILEGIVEL.contaInvalida]: 'o id não termina com um id de conta',
  [MOTIVO_DOC_AMAZON_ILEGIVEL.contaDiferente]: 'o documento indica outra conta',
  [MOTIVO_DOC_AMAZON_ILEGIVEL.skuInesperado]: 'SKU inesperado para este id',
  [MOTIVO_DOC_AMAZON_ILEGIVEL.semFicha]: 'sem ficha',
  [MOTIVO_DOC_AMAZON_ILEGIVEL.fichaInvalida]: 'ficha ilegível',
  [MOTIVO_DOC_AMAZON_ILEGIVEL.papelDiferente]: 'ficha de outro papel para este id',
};

/** Amazon's and the stored texts are shown as they are: long codes must wrap, not overflow. */
const QUEBRAR = { minWidth: 0, overflowWrap: 'anywhere' } as const;

/** A count, with `+` when a list is at its cap and Amazon may have reported more. */
const contagem = (n: number, noLimite: boolean) => `${String(n)}${noLimite ? '+' : ''}`;

const noLimite = (fonte: FonteEnvioAmazon) => fonte.estado === 'lida' && fonte.noLimite;

/** One flow's stored outcome, as one line: its state, the send's date and its count. */
function textoDaFonte(fonte: FonteEnvioAmazon): string {
  if (fonte.estado === 'ausente') return 'nenhum envio guardado · problemas: 0';
  if (fonte.estado === 'ilegivel') {
    return 'O resultado guardado não pôde ser lido · problemas: 1';
  }
  const rotulo =
    fonte.resultado === RESULTADO_ENVIO_ESTOQUE_AMAZON.recusado && fonte.lista.length === 0
      ? 'Recusado sem detalhe'
      : ROTULO_DO_RESULTADO[fonte.resultado];
  const data =
    fonte.emMs === null
      ? 'Envio com data ilegível'
      : `Envio de ${formatarInstanteJob(fonte.emMs, { comAno: true })}`;
  const aoLado =
    fonte.ilegiveisAoLado > 0
      ? ` · ${String(fonte.ilegiveisAoLado)} resultado(s) ilegível(is) em outros documentos`
      : '';
  return `${rotulo} · ${data} · problemas: ${contagem(fonte.problemas, fonte.noLimite)}${aoLado}`;
}

function rotuloDoPapel(linha: Linha, produtoSimples: boolean): string {
  if (linha.papel === 'raiz-e-membro') return 'Pai e membro único';
  if (linha.papel === 'filho') return 'Variação';
  return produtoSimples ? 'Produto' : 'Pai';
}

function SkuAmazon({ sku }: { sku: SkuDaLinhaAmazon }) {
  // SKUs are grouped by exact text, and HTML hides a space at either end: quote such a SKU, so
  // two entries never look the same.
  const pontas = sku.sku !== sku.sku.trim();
  return (
    <Stack gap={0} style={QUEBRAR} data-testid="sku-amazon">
      <Text size="sm" fw={500}>
        SKU <span style={{ whiteSpace: 'pre-wrap' }}>{pontas ? `“${sku.sku}”` : sku.sku}</span>
        {pontas && ' (com espaço nas pontas)'}
        {sku.docs.length > 1 && ` · ${String(sku.docs.length)} documentos`}
      </Text>
      <Text size="sm">Estoque: {textoDaFonte(sku.estoque)}</Text>
      <Text size="sm">Preço: {textoDaFonte(sku.preco)}</Text>
    </Stack>
  );
}

/**
 * One row of the family page: the ERP unit, its Amazon SKUs of this conta (one entry per exact
 * SKU) with the stored stock and price outcomes, its docs with no SKU, and the issue count. The
 * imported issues have their own counter, outside that count.
 *
 * @param produtoSimples the row's root has no family to show (a simple produto, or a child whose
 *   parent is gone): its role reads "Produto", not "Pai".
 */
export function LinhaFamiliaAmazon({
  linha,
  produtoSimples = false,
}: {
  linha: Linha;
  produtoSimples?: boolean;
}) {
  const problemasNoLimite = linha.skus.some((s) => noLimite(s.estoque) || noLimite(s.preco));
  return (
    <Paper withBorder p="sm" data-testid={`amazon-familia-linha-${linha.produtoIds.join('+')}`}>
      <Stack gap="xs">
        <Group justify="space-between" gap="sm" wrap="nowrap" align="flex-start">
          <Stack gap={2} style={QUEBRAR}>
            <Group gap="xs">
              <Text fw={600}>{linha.nome ?? linha.produtoIds.join(' + ')}</Text>
              <Badge variant="light">{rotuloDoPapel(linha, produtoSimples)}</Badge>
              {linha.ehKit && (
                <Badge variant="light" color="grape">
                  Kit
                </Badge>
              )}
            </Group>
            <Text size="sm" c="dimmed">
              SKU ERP: {linha.skuErp ?? 'não informado'}
            </Text>
          </Stack>
          <Text fw={600} data-testid="problemas-da-linha">
            Problemas: {contagem(linha.problemas, problemasNoLimite)}
          </Text>
        </Group>

        {linha.skus.length === 0 ? (
          <Text size="sm" c="dimmed">
            sem anúncio
          </Text>
        ) : (
          linha.skus.map((sku) => <SkuAmazon key={sku.sku} sku={sku} />)
        )}

        {linha.docsSemSku.map((doc) => (
          <Text key={`${doc.produtoId}/${doc.linkId}`} size="sm" style={QUEBRAR}>
            {ROTULO_DA_CLASSE[doc.classe]}
            {doc.motivo !== null && ` (${ROTULO_DO_MOTIVO[doc.motivo]})`} · documento {doc.linkId}
          </Text>
        ))}

        {(linha.importados > 0 || linha.importadoInvalido) && (
          <Text size="sm" data-testid="importados-da-linha">
            Importados (sem data): {linha.importados}
            {linha.importadoInvalido && ' · status importado: inválido'}
          </Text>
        )}
        {linha.semConta > 0 && (
          <Text size="sm" c="orange">
            {linha.semConta} documento(s) sem conta legível
          </Text>
        )}
        {linha.outro > 0 && (
          <Text size="sm" c="orange">
            {linha.outro} documento(s) sem formato reconhecido
          </Text>
        )}
      </Stack>
    </Paper>
  );
}
