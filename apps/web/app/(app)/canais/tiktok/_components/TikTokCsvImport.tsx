'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import {
  Alert,
  Anchor,
  Button,
  FileInput,
  Group,
  Paper,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { FunctionsError, httpsCallable } from 'firebase/functions';
import { PERMISSOES_IMPORTAR_TIKTOK } from '@delfrance/auth';
import {
  MAX_TIKTOK_CSV_BYTES,
  TIKTOK_IMPORT_CALLABLE,
  TIKTOK_IMPORT_TIMEOUT_MS,
  type TikTokImportInput,
  type TikTokImportOrderResult,
  type TikTokImportResult,
} from '@delfrance/schemas';
import { usePermission } from '@/lib/auth';
import { getFirebaseFunctions } from '@/lib/firebase/client';

const formatoReais = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const status = { importado: 'Importado', existente: 'Já importado', rejeitado: 'Rejeitado' };

function detalhe(resultado: TikTokImportOrderResult): string {
  if (resultado.status === 'rejeitado') return resultado.motivo;
  if (resultado.status === 'existente') return '';
  const valores: string[] = [];
  if (resultado.skusSemVinculo?.length) {
    valores.push('SKUs sem vínculo: ' + resultado.skusSemVinculo.join(', '));
  }
  if (resultado.freteExcluidoCentavos > 0) {
    valores.push(
      'Frete FOB excluído: ' + formatoReais.format(resultado.freteExcluidoCentavos / 100),
    );
  }
  if (resultado.diferencaExcluidaCentavos > 0) {
    valores.push(
      'Diferença do total excluída: ' +
        formatoReais.format(resultado.diferencaExcluidaCentavos / 100),
    );
  }
  return valores.join(' · ');
}

export function TikTokCsvImport({ integracaoId }: { integracaoId: string }) {
  const { allowed } = usePermission(PERMISSOES_IMPORTAR_TIKTOK);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TikTokImportResult | null>(null);
  if (!allowed) return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || busy) return;
    setError(null);
    setResult(null);
    if (file.size === 0 || file.size > MAX_TIKTOK_CSV_BYTES) {
      setError('Escolha um arquivo CSV de até 1 MB.');
      return;
    }

    setBusy(true);
    try {
      const bytes = await file.arrayBuffer();
      let csv: string;
      try {
        csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch (err) {
        if (!(err instanceof TypeError)) throw err;
        setError('O arquivo precisa estar em UTF-8. Exporte o CSV novamente no TikTok Shop.');
        return;
      }
      const importar = httpsCallable<TikTokImportInput, TikTokImportResult>(
        getFirebaseFunctions(),
        TIKTOK_IMPORT_CALLABLE,
        { timeout: TIKTOK_IMPORT_TIMEOUT_MS },
      );
      setResult((await importar({ integracaoId, csv })).data);
    } catch (err) {
      if (err instanceof FunctionsError) {
        setError(
          err.code === 'functions/not-found' ||
            err.code === 'functions/unavailable' ||
            err.code === 'functions/internal' ||
            err.code === 'functions/deadline-exceeded'
            ? 'Não foi possível confirmar o resultado da importação. Tente o mesmo CSV novamente.'
            : err.message,
        );
      } else if (err instanceof DOMException) {
        setError('Não foi possível ler o arquivo selecionado.');
      } else {
        throw err;
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Paper withBorder p="md">
      <Stack gap="sm">
        <Title order={3}>Importar pedidos por CSV</Title>
        <form onSubmit={submit}>
          <Group align="end">
            <FileInput
              label="Arquivo de pedidos do TikTok Shop"
              description="Exporte os pedidos aguardando envio. Até 200 pedidos por arquivo."
              accept=".csv,text/csv"
              value={file}
              onChange={setFile}
              disabled={busy}
              clearable
              flex={1}
            />
            <Button type="submit" disabled={!file} loading={busy}>
              Importar pedidos
            </Button>
          </Group>
        </form>
        {error && <Alert color="red">{error}</Alert>}
        {result && (
          <>
            <Text role="status" size="sm">
              {result.pedidos.filter((p) => p.status === 'importado').length} importados,{' '}
              {result.pedidos.filter((p) => p.status === 'existente').length} já importados,{' '}
              {result.pedidos.filter((p) => p.status === 'rejeitado').length} rejeitados.
            </Text>
            <Table.ScrollContainer minWidth={520}>
              <Table>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Pedido</Table.Th>
                    <Table.Th>Resultado</Table.Th>
                    <Table.Th>Detalhes</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {result.pedidos.map((p) => (
                    <Table.Tr key={p.orderId}>
                      <Table.Td>
                        {p.status === 'rejeitado' ? (
                          p.orderId
                        ) : (
                          <Anchor component={Link} href={'/pedidos/' + p.pedidoId + '/editar'}>
                            {p.orderId}
                          </Anchor>
                        )}
                      </Table.Td>
                      <Table.Td>{status[p.status]}</Table.Td>
                      <Table.Td>{detalhe(p)}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          </>
        )}
      </Stack>
    </Paper>
  );
}
