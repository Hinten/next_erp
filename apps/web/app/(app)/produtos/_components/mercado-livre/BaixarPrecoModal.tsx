'use client';

import { Button, Group, List, Modal, Stack, Text } from '@mantine/core';

import { MAX_REDUCOES_LISTADAS, descreverReducao } from '@/lib/mercado-livre/precoRepublicar';

export interface ReducaoParaConfirmar {
  anuncioId: string;
  /** The listing's price as the send just read it from Mercado Livre. */
  precoAtual: number | null;
  precoErp: number | null;
}

export interface BaixarPrecoModalProps {
  opened: boolean;
  reducoes: readonly ReducaoParaConfirmar[];
  enviando: boolean;
  onCancelar: () => void;
  onConfirmar: () => void;
}

/**
 * "Republicar e atualizar preços" stops here before it LOWERS a price.
 *
 * By now the listing is republished and every increase is already out; only the
 * decreases wait. Closing the dialog any way but "Baixar preço" keeps the price.
 */
export function BaixarPrecoModal({
  opened,
  reducoes,
  enviando,
  onCancelar,
  onConfirmar,
}: BaixarPrecoModalProps) {
  const listadas = reducoes.slice(0, MAX_REDUCOES_LISTADAS);
  const restantes = reducoes.length - listadas.length;
  return (
    <Modal
      opened={opened}
      onClose={() => {
        if (!enviando) onCancelar();
      }}
      title="Baixar o preço no Mercado Livre?"
      centered
    >
      <Stack gap="md">
        <Text size="sm">
          A publicação foi feita, mas o preço do ERP é <strong>menor</strong> que o do Mercado
          Livre. Nenhum preço foi reduzido ainda.
        </Text>
        <List size="sm">
          {listadas.map((r) => (
            <List.Item key={r.anuncioId}>
              Anúncio {r.anuncioId}: {descreverReducao(r.precoAtual, r.precoErp)}
            </List.Item>
          ))}
          {restantes > 0 && <List.Item>e mais {restantes} anúncio(s)</List.Item>}
        </List>
        <Group justify="flex-end" gap="sm">
          <Button type="button" variant="default" onClick={onCancelar} disabled={enviando}>
            Manter o preço atual
          </Button>
          <Button type="button" color="orange" onClick={onConfirmar} loading={enviando}>
            Baixar preço
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
