'use client';

import { useEffect, useRef } from 'react';
import { Alert, Button, Group, Modal, Stack, Text } from '@mantine/core';
import type { CorpoDesvincularLi, RespostaAnuncioLi } from '@delfrance/schemas';

import { ehVinculadoLi, principalLi } from '@/lib/loja-integrada/anuncio';

export interface DesvincularLiModalProps {
  readonly aberto: boolean;
  /** The whole family, or the one variation. */
  readonly alvo: CorpoDesvincularLi['alvo'];
  readonly card: RespostaAnuncioLi;
  readonly nomeDe: (produtoId: string) => string;
  /** The card's Pausar can be clicked, so the text may send a person to it. */
  readonly pausarLigado: boolean;
  readonly enviando: boolean;
  /** Why the last try was refused. */
  readonly falha: string | null;
  readonly onConfirmar: () => void;
  readonly onCancelar: () => void;
  /** Where the focus goes instead of the button that opened this, which may be gone. */
  readonly onSaida: (() => void) | undefined;
}

/**
 * What an unlink leaves behind, before it happens. It is immediate, never staged behind the
 * produto's save: a link is a channel record of its own, not a field of the form around this card.
 * It stays open while it sends, and shows a refusal inside.
 */
export function DesvincularLiModal({
  aberto,
  alvo,
  card,
  nomeDe,
  pausarLigado,
  enviando,
  falha,
  onConfirmar,
  onCancelar,
  onSaida,
}: DesvincularLiModalProps) {
  const familia = alvo === 'familia';
  const cancelarRef = useRef<HTMLButtonElement>(null);
  // While it sent both buttons were off, so the focus had nowhere to stay inside the dialog.
  useEffect(() => {
    if (falha !== null) cancelarRef.current?.focus();
  }, [falha]);
  return (
    <Modal
      opened={aberto}
      onClose={onCancelar}
      title={
        familia ? 'Desvincular da Loja Integrada?' : `Desvincular ${alvo.map(nomeDe).join(', ')}?`
      }
      centered
      returnFocus={onSaida === undefined}
      onExitTransitionEnd={onSaida}
    >
      <Stack gap="md">
        {familia ? <TextoDaFamilia card={card} pausarLigado={pausarLigado} /> : <TextoDaVariacao />}
        {falha !== null && (
          <Alert color="red" variant="light">
            {falha}
          </Alert>
        )}
        <Group justify="flex-end" gap="sm">
          <Button
            ref={cancelarRef}
            type="button"
            variant="default"
            data-autofocus
            disabled={enviando}
            onClick={onCancelar}
          >
            Cancelar
          </Button>
          <Button type="button" color="red" loading={enviando} onClick={onConfirmar}>
            {familia ? 'Desvincular produto' : 'Desvincular variação'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function TextoDaFamilia({
  card,
  pausarLigado,
}: {
  card: RespostaAnuncioLi;
  pausarLigado: boolean;
}) {
  // Hidden by the ERP: by a pause, or by a first send that did not get there. ⚠️ A link with a
  // problem does not say WHICH product that is, and one on sale must never be told as hidden.
  const oculto = ehVinculadoLi(principalLi(card).tipo) && (card.pausado || !card.primeiraTerminada);
  return (
    <>
      {oculto ? (
        <Text size="sm">
          O ERP deixou este produto oculto na loja. Se ninguém o mostrou pelo painel, ele continua
          oculto; enquanto estiver desvinculado, só o painel da loja pode mostrá-lo.
        </Text>
      ) : (
        <>
          <Text size="sm">
            Desvincular não muda nada na loja: se o produto está à venda,{' '}
            <strong>continua à venda</strong>, com o último preço e o último estoque. O ERP para de
            enviar os dois.
          </Text>
          <Text size="sm">
            {pausarLigado
              ? 'Se quiser parar as vendas, pause antes.'
              : 'Para parar as vendas, oculte o produto no painel da loja.'}
          </Text>
        </>
      )}
      <Text size="sm">
        Se o produto ainda existe na loja, importe com «Só vincular»{' '}
        <strong>antes de qualquer Enviar</strong> para ligar de novo, com o mesmo SKU que está na
        loja. Um Enviar com o SKU do produto principal alterado publica um <strong>segundo</strong>{' '}
        produto.
      </Text>
      <Text size="sm">Até lá, um pedido deste produto é reconhecido só pelo SKU.</Text>
    </>
  );
}

function TextoDaVariacao() {
  return (
    <>
      <Text size="sm">
        Se esta variação está à venda, continua à venda com o último preço e o último estoque; o ERP
        para de enviar os dois. As outras variações continuam vinculadas.
      </Text>
      <Text size="sm">
        O próximo Enviar tenta criar esta variação de novo. Se ela ainda existe na loja, importe com
        «Só vincular» antes.
      </Text>
    </>
  );
}
