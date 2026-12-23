'use client';

import { Alert, Select, Text } from '@mantine/core';
import type { OrigemAgencia } from '@/lib/freight/agenciaPostagem';
import type { AgenciasPostagem } from '@/lib/freight/useAgenciasPostagem';

const DESCRICAO: Record<OrigemAgencia, string> = {
  padrao: 'Agência padrão da integração.',
  pedido: 'Agência usada na compra anterior deste pedido.',
  unica: 'Unidade da transportadora onde o pacote será postado.',
  primeira: 'Unidade da transportadora onde o pacote será postado.',
};

/**
 * "Agência de postagem" of a label purchase, and everything the operator must
 * know about the agency shown: where the suggestion came from, that it was
 * picked arbitrarily, that the default is gone, or that the list failed.
 *
 * Renders nothing for a carrier without agencies (Correios).
 */
export function AgenciaPostagemField({
  agencias,
  escolha,
  onChange,
  reverso = false,
  disabled,
}: {
  agencias: AgenciasPostagem;
  /** The operator's own pick; `null` → the suggestion. */
  escolha: string | null;
  onChange: (id: string | null) => void;
  /** The CUSTOMER posts this package, so the integration's default is no advice. */
  reverso?: boolean;
  disabled?: boolean;
}) {
  const { opcoes, sugestao, padrao, assentando, falhou } = agencias;
  if (assentando && opcoes.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        Buscando agências de postagem…
      </Text>
    );
  }
  const valor = escolha ?? (sugestao.id !== null ? String(sugestao.id) : null);
  return (
    <>
      {opcoes.length > 0 && (
        <Select
          label="Agência de postagem"
          description={
            escolha === null && sugestao.origem !== null
              ? DESCRICAO[sugestao.origem]
              : DESCRICAO.unica
          }
          data={opcoes.map((o) => ({ value: String(o.id), label: o.label }))}
          value={valor}
          onChange={onChange}
          searchable
          allowDeselect={false}
          disabled={disabled}
        />
      )}
      {!assentando && sugestao.padraoAusente && padrao !== null && (
        <Alert color="orange" variant="light">
          A agência padrão “{padrao.agenciaNome}” não aparece mais na lista do Melhor Envio. Escolha
          outra e atualize a integração em Logística › Melhor Envios › Agências de postagem.
        </Alert>
      )}
      {!assentando && escolha === null && sugestao.origem === 'primeira' && (
        <Alert color="yellow" variant="light">
          Esta agência foi escolhida automaticamente: é só a primeira da lista do Melhor Envio.{' '}
          {reverso
            ? 'Confira com o cliente onde ele vai postar antes de comprar.'
            : 'Confira se é onde o pacote será entregue antes de comprar, ou defina a agência padrão em Logística › Melhor Envios › Agências de postagem.'}
        </Alert>
      )}
      {!assentando && falhou && sugestao.id === null && (
        <Alert color="yellow" variant="light">
          Não foi possível consultar as agências de postagem. Se a transportadora exigir uma, ela
          será escolhida automaticamente.
        </Alert>
      )}
    </>
  );
}
