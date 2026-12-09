'use client';

import { useState, type FormEvent } from 'react';
import {
  Alert,
  Anchor,
  Button,
  Checkbox,
  FileInput,
  Group,
  Paper,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { FirebaseError } from 'firebase/app';
import { getDocFromServer } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import { depositoDaConta, INTEGRACAO_TIPO } from '@delfrance/schemas';
import { usePermission } from '@/lib/auth';
import { depositoCollection } from '@/lib/data/depositoCollection';
import { integracaoCollection } from '@/lib/data/integracaoCollection';
import { saveBlob } from '@/lib/download/saveBlob';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import {
  conferirEstoqueTikTok,
  gerarRelatorioEstoqueTikTok,
  totaisParaTikTok,
  type LinhaExportacaoEstoqueTikTok,
} from '@/lib/tiktok-stock/report';
import { lerEstoqueTikTok } from '@/lib/tiktok-stock/stock';
import {
  MAX_TIKTOK_STOCK_WORKBOOK_BYTES,
  readTikTokStockWorkbook,
  TikTokStockWorkbookError,
  writeTikTokStockWorkbook,
  type TikTokStockWorkbook,
} from '@/lib/tiktok-stock/workbook';

const SELLER_CENTER_STOCK_URL = 'https://seller-br.tiktok.com/product/stock?shop_region=BR';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const LIMITE_PREVIA = 30;

function consultaDeposito(integracaoId: string) {
  return queryOptions({
    queryKey: ['tiktok-stock-deposito', integracaoId],
    networkMode: 'always',
    retry: false,
    staleTime: 0,
    queryFn: async () => {
      const db = getFirebaseFirestore();
      const conta = (
        await getDocFromServer(integracaoCollection.docRef(db, {}, integracaoId))
      ).data();
      if (conta?.tipo !== INTEGRACAO_TIPO.tiktok || conta.ativo !== true) return null;
      const id = depositoDaConta(conta);
      if (!id) return null;
      const deposito = (await getDocFromServer(depositoCollection.docRef(db, {}, id))).data();
      return deposito?.ativo && deposito.nome ? { id, nome: deposito.nome } : null;
    },
  });
}

interface PreviaEstoque {
  readonly arquivo: string;
  readonly depositoId: string;
  readonly workbook: TikTokStockWorkbook;
  readonly relatorio: readonly LinhaExportacaoEstoqueTikTok[];
}

function TabelaPrevia({ linhas }: { linhas: readonly LinhaExportacaoEstoqueTikTok[] }) {
  const revisar = linhas.filter((linha) => linha.problemas.length > 0);
  const prontas = linhas.filter((linha) => linha.problemas.length === 0);
  const amostra = [...revisar, ...prontas].slice(0, LIMITE_PREVIA);

  return (
    <>
      <Text role="status" size="sm">
        {linhas.length} SKUs analisados. {prontas.length} prontos, {revisar.length} para revisar.
      </Text>
      <Table.ScrollContainer minWidth={520}>
        <Table>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Linha</Table.Th>
              <Table.Th>SKU do vendedor</Table.Th>
              <Table.Th>Disponível no ERP</Table.Th>
              <Table.Th>Status</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {amostra.map(({ linha, quantidadeERP, problemas }) => (
              <Table.Tr key={linha.rowNumber}>
                <Table.Td>{linha.rowNumber}</Table.Td>
                <Table.Td>{linha.sellerSku || '—'}</Table.Td>
                <Table.Td>{quantidadeERP ?? '—'}</Table.Td>
                <Table.Td>{problemas.length ? problemas.join(' / ') : 'Pronto'}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {linhas.length > amostra.length && (
        <Text c="dimmed" size="sm">
          Prévia de {amostra.length} SKUs. O CSV inclui todas as linhas.
        </Text>
      )}
    </>
  );
}

export function TikTokStockExport({ integracaoId }: { integracaoId: string }) {
  const { allowed } = usePermission(PERM.integracao.read | PERM.produto.read | PERM.estoque.read);
  const queryClient = useQueryClient();
  const opcoesDeposito = consultaDeposito(integracaoId);
  const deposito = useQuery({ ...opcoesDeposito, enabled: allowed });
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previa, setPrevia] = useState<PreviaEstoque | null>(null);
  const [depositoConfirmado, setDepositoConfirmado] = useState(false);
  if (!allowed) return null;

  const resultado =
    !deposito.isError && !deposito.isFetching && previa?.depositoId === deposito.data?.id
      ? previa
      : null;
  const totais = resultado ? totaisParaTikTok(resultado.relatorio) : null;

  async function analisar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || busy || !deposito.data) return;
    setPrevia(null);
    setDepositoConfirmado(false);
    setError(null);
    if (
      !/\.xlsx$/i.test(file.name) ||
      file.size === 0 ||
      file.size > MAX_TIKTOK_STOCK_WORKBOOK_BYTES
    ) {
      setError('Escolha a planilha de reposição do TikTok Shop em formato .xlsx, de até 5 MB.');
      return;
    }

    setBusy(true);
    try {
      const workbook = readTikTokStockWorkbook(new Uint8Array(await file.arrayBuffer()));
      const confirmado = await queryClient.fetchQuery(opcoesDeposito);
      if (confirmado?.id !== deposito.data.id) {
        setError(
          'O depósito da conta mudou. Confira o depósito atual e analise a planilha novamente.',
        );
        return;
      }
      const skus = workbook.rows.map((linha) => linha.sellerSku).filter((sku) => sku.trim() !== '');
      const estoque = await lerEstoqueTikTok(getFirebaseFirestore(), confirmado.id, skus);
      setPrevia({
        arquivo: file.name.replace(/\.xlsx$/i, ''),
        depositoId: confirmado.id,
        workbook,
        relatorio: conferirEstoqueTikTok(workbook.rows, estoque),
      });
    } catch (err) {
      if (err instanceof TikTokStockWorkbookError) setError(err.message);
      else if (err instanceof FirebaseError) {
        setError(
          'Não foi possível consultar o estoque no servidor. Tente analisar a planilha novamente.',
        );
      } else if (err instanceof DOMException)
        setError('Não foi possível ler a planilha selecionada.');
      else throw err;
    } finally {
      setBusy(false);
    }
  }

  function baixarPlanilha() {
    if (!resultado || !totais || !depositoConfirmado) return;
    setError(null);
    try {
      const bytes = writeTikTokStockWorkbook(resultado.workbook, totais);
      saveBlob(
        new Blob([Uint8Array.from(bytes)], { type: XLSX_MIME }),
        resultado.arquivo + '_ERP.xlsx',
      );
    } catch (err) {
      if (!(err instanceof TikTokStockWorkbookError)) throw err;
      setError(err.message);
    }
  }

  return (
    <Paper withBorder p="md">
      <Stack gap="sm">
        <Title order={3}>Exportar estoque</Title>
        <Text size="sm">
          Baixe a lista de SKUs em{' '}
          <Anchor href={SELLER_CENTER_STOCK_URL} target="_blank" rel="noreferrer">
            Gerenciar estoque no TikTok Shop
          </Anchor>{' '}
          pela opção Reposição de estoque em massa.
        </Text>
        {deposito.isPending && <Text size="sm">Consultando o depósito da conta…</Text>}
        {deposito.isError && (
          <Group>
            <Alert color="red" role="alert">
              Não foi possível consultar o depósito da conta.
            </Alert>
            <Button variant="default" onClick={() => void deposito.refetch()}>
              Tentar novamente
            </Button>
          </Group>
        )}
        {deposito.isSuccess && !deposito.data && (
          <Alert color="yellow">
            Salve uma conta TikTok Shop ativa com um depósito ativo para exportar o estoque.
          </Alert>
        )}
        {deposito.data && !deposito.isError && (
          <form onSubmit={analisar}>
            <Stack gap="sm">
              <Text size="sm">
                Depósito no ERP <b>{deposito.data.nome}</b>
              </Text>
              <Group align="end">
                <FileInput
                  label="Planilha de reposição do TikTok Shop"
                  description="Use o arquivo original .xlsx com um armazém. Até 5 MB."
                  accept={`.xlsx,${XLSX_MIME}`}
                  value={file}
                  onChange={(selecionado) => {
                    setFile(selecionado);
                    setPrevia(null);
                    setDepositoConfirmado(false);
                    setError(null);
                  }}
                  disabled={busy}
                  clearable
                  flex={1}
                />
                <Button type="submit" disabled={!file} loading={busy}>
                  Analisar estoque
                </Button>
              </Group>
            </Stack>
          </form>
        )}
        {error && (
          <Alert color="red" role="alert">
            {error}
          </Alert>
        )}
        {resultado && (
          <>
            <Text size="sm">
              Armazém no TikTok Shop <b>{resultado.workbook.warehouse}</b>
            </Text>
            <TabelaPrevia linhas={resultado.relatorio} />
            {!totais && (
              <Alert color="yellow">
                Confira as pendências no relatório e baixe no TikTok Shop uma nova planilha com os
                SKUs prontos.
              </Alert>
            )}
            {totais && (
              <Checkbox
                checked={depositoConfirmado}
                onChange={(event) => setDepositoConfirmado(event.currentTarget.checked)}
                label="Confirmo que o depósito do ERP corresponde ao armazém da planilha."
              />
            )}
            <Group>
              <Button
                variant="default"
                onClick={() =>
                  saveBlob(
                    new Blob([gerarRelatorioEstoqueTikTok(resultado.relatorio)], {
                      type: 'text/csv;charset=utf-8',
                    }),
                    resultado.arquivo + '_relatorio.csv',
                  )
                }
              >
                Baixar relatório CSV
              </Button>
              <Button disabled={!totais || !depositoConfirmado} onClick={baixarPlanilha}>
                Baixar planilha para o TikTok
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Paper>
  );
}
