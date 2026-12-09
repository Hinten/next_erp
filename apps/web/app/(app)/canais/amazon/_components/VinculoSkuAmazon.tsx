'use client';

import { useState, type FormEvent } from 'react';
import { Alert, Box, Button, Card, Group, Stack, Text, TextInput } from '@mantine/core';
import { PERM } from '@delfrance/auth';
import { MAX_UNIDADES_SKU_VINCULO_AMAZON, skuVinculoAmazonSchema } from '@delfrance/schemas';

import {
  PainelVinculoAmazon,
  useSugestoesProdutoAmazon,
  useVinculoAmazon,
} from '@/components/amazon/VinculoProdutoAmazon';
import { MENSAGEM_SEM_CLIENTE_AMAZON } from '@/lib/amazon/envioManual';
import { mensagemVinculoSkuAmazon } from '@/lib/amazon/vinculo';
import { usePermission } from '@/lib/auth';
import { getFirebaseFirestore } from '@/lib/firebase/client';

/**
 * "Vincular anúncio a um produto" on `/canais/amazon/[id]` (master plan step 9):
 * the operator types ONE seller SKU, searches, picks a produto and links them.
 *
 * Renders nothing, and reads nothing, without BOTH of the route's bits
 * (`usePermission` requires every bit it is given). The SKU is used exactly as
 * typed: an edge space is a field error, never a trim.
 */
export function VinculoSkuAmazon({ integracaoId }: { integracaoId: string }) {
  const { allowed } = usePermission(PERM.produto.write | PERM.integracao.write);
  if (!allowed) return null;
  return <SecaoVinculoSku integracaoId={integracaoId} />;
}

const TITULO = 'Vincular anúncio a um produto';

/** The field's error, or `null` for a SKU the route accepts. */
function erroDoSku(sku: string): string | null {
  if (skuVinculoAmazonSchema.safeParse(sku).success) return null;
  if (sku === '') return 'Digite o SKU do anúncio.';
  if (sku.length > MAX_UNIDADES_SKU_VINCULO_AMAZON) {
    return `O SKU tem no máximo ${String(MAX_UNIDADES_SKU_VINCULO_AMAZON)} caracteres.`;
  }
  return 'O SKU não pode começar nem terminar com espaço.';
}

function SecaoVinculoSku({ integracaoId }: { integracaoId: string }) {
  const db = getFirebaseFirestore();
  const [texto, setTexto] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  // ⚠️ The SEARCHED SKU is the one posted. Every edit of the field drops it with
  // its results, so a produto picked for one SKU never goes out with another.
  const [busca, setBusca] = useState<{ readonly sku: string; readonly vez: number } | null>(null);
  const sugestoes = useSugestoesProdutoAmazon(db, busca?.sku ?? null, busca?.vez);
  const vinculo = useVinculoAmazon({
    titulo: `Vínculo na Amazon: SKU ${busca?.sku ?? ''}`,
    visivel: true,
    postar: (client, pedido) => {
      if (busca === null) throw new Error('sem SKU buscado');
      return client.vincularSku({ integracaoId, sku: busca.sku, ...pedido });
    },
    mensagem: mensagemVinculoSkuAmazon,
  });

  function editar(novo: string) {
    setTexto(novo);
    setErro(null);
    setBusca(null);
    vinculo.limpar();
  }

  function buscar(e: FormEvent) {
    e.preventDefault();
    if (vinculo.semCliente || vinculo.enviando || sugestoes.isFetching) return;
    const invalido = erroDoSku(texto);
    setErro(invalido);
    vinculo.limpar();
    // A new `vez` each time: the produto may have been created since the last search.
    setBusca((antes) => (invalido === null ? { sku: texto, vez: (antes?.vez ?? 0) + 1 } : null));
  }

  const vinculado = vinculo.desfecho?.tipo === 'vinculado' ? vinculo.desfecho : null;

  return (
    // A named `region`, as the sections above: the page title stays the only heading.
    <Box component="section" aria-label={TITULO}>
      <Card withBorder padding="md">
        <Stack gap="sm">
          <Text fw={600}>{TITULO}</Text>
          <Text size="sm" c="dimmed">
            Liga um SKU desta conta da Amazon a um produto do ERP: os pedidos, o estoque e o preço
            deste anúncio passam a usar esse produto.
          </Text>
          <form noValidate onSubmit={buscar}>
            <Group align="flex-start" gap="sm">
              <TextInput
                label="SKU do anúncio"
                description="Exatamente como na Seller Central: maiúsculas, minúsculas e espaços contam."
                inputWrapperOrder={['label', 'input', 'description', 'error']}
                value={texto}
                onChange={(e) => editar(e.currentTarget.value)}
                error={erro}
                // One link at a time: the answer on screen is always the field's SKU.
                disabled={vinculo.enviando}
                autoComplete="off"
                spellCheck={false}
                style={{ flex: 1, minWidth: 220 }}
              />
              <Button
                type="submit"
                variant="light"
                mt={25}
                loading={sugestoes.isFetching}
                disabled={vinculo.semCliente || vinculo.enviando}
              >
                Buscar produtos
              </Button>
            </Group>
          </form>
          {vinculado !== null && (
            <Alert color="blue" variant="light">
              {vinculado.mensagem}
            </Alert>
          )}
          {busca !== null && vinculado === null ? (
            <PainelVinculoAmazon db={db} sku={busca.sku} sugestoes={sugestoes} vinculo={vinculo} />
          ) : (
            vinculo.semCliente && (
              <Text size="sm" c="red">
                {MENSAGEM_SEM_CLIENTE_AMAZON}
              </Text>
            )
          )}
        </Stack>
      </Card>
    </Box>
  );
}
