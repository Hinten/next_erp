'use client';

import { useRef } from 'react';
import { Alert, Button, Checkbox, Group, SimpleGrid, Stack, Text, Textarea } from '@mantine/core';
import {
  type FichaAnuncioLi as ValoresDaFichaLi,
  MAX_DESCRICAO_FICHA_LI,
  type RespostaAnuncioLi,
  ROTULO_CAMPO_PRODUTO_LI,
} from '@delfrance/schemas';

import { ehNovoLi, principalLi } from '@/lib/loja-integrada/anuncio';
import {
  digitadaENaoEnviadaLi,
  type EdicaoFichaLi,
  editarFichaLi,
  juntarFichaLi,
  resumoDaDescricaoLi,
} from '@/lib/loja-integrada/fichaAnuncio';
import { semEnviarOFormularioDoProduto } from '../shopee/semEnviarOFormularioDoProduto';

export interface FichaAnuncioLiProps {
  readonly card: RespostaAnuncioLi;
  /** What was typed over the stored values and still differs from them. */
  readonly edicao: EdicaoFichaLi | null;
  /** The stored fields that changed under it. */
  readonly conflito: readonly (keyof ValoresDaFichaLi)[];
  readonly travada: boolean;
  /** A click of this card is under way: until its answer, what it took must not be dropped. */
  readonly emVoo: boolean;
  readonly onEdicao: (atualizar: (edicao: EdicaoFichaLi | null) => EdicaoFichaLi | null) => void;
}

/**
 * What this product has of its own in this store, sent together with the ERP's own data: the stored
 * values, or what was typed over them (`lib/loja-integrada/fichaAnuncio.ts`).
 */
export function FichaAnuncioLi({
  card,
  edicao,
  conflito,
  travada,
  emVoo,
  onEdicao,
}: FichaAnuncioLiProps) {
  const descricaoRef = useRef<HTMLTextAreaElement>(null);
  const usadoRef = useRef<HTMLInputElement>(null);
  const novo = ehNovoLi(principalLi(card).tipo);
  const { destaque, usado, descricao } = edicao?.valores ?? card.ficha;
  const aviso = avisoDaFichaLi(card, edicao !== null);

  const editar = (mudanca: Partial<ValoresDaFichaLi>) =>
    onEdicao((antes) => editarFichaLi(card, antes, mudanca));
  /** The button that was clicked goes away, so the focus goes to what it changed. */
  const decidir = (depois: (antes: EdicaoFichaLi | null) => EdicaoFichaLi | null) => {
    onEdicao(depois);
    descricaoRef.current?.focus();
  };
  const responderUsado = (resposta: boolean) => {
    editar({ usado: resposta });
    usadoRef.current?.focus();
  };

  return (
    <Stack role="group" aria-label="Ficha nesta loja" gap="sm">
      <Group gap="sm">
        <Text fw={600}>Ficha nesta loja</Text>
        {aviso !== null && (
          <Text size="sm" c="dimmed">
            {aviso}
          </Text>
        )}
        {edicao !== null && (
          <Button
            type="button"
            size="compact-sm"
            variant="subtle"
            disabled={emVoo}
            onClick={() => decidir(() => null)}
          >
            Desfazer alterações
          </Button>
        )}
      </Group>

      {conflito.length > 0 && (
        <Alert color="orange" variant="light" title="A ficha guardada mudou">
          <Stack gap="xs" align="flex-start">
            <Text size="sm">
              Mudou na ficha guardada:{' '}
              {conflito.map((campo) => ROTULO_CAMPO_PRODUTO_LI[campo]).join(', ')}. O que você
              digitou continua abaixo.
            </Text>
            <Group gap="sm">
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={emVoo}
                onClick={() => decidir((antes) => antes && juntarFichaLi(card, antes))}
              >
                Ficar com o que eu digitei
              </Button>
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={emVoo}
                onClick={() => decidir(() => null)}
              >
                Usar a ficha guardada
              </Button>
            </Group>
            <Text size="sm">
              «Ficar com o que eu digitei» mantém os campos que você mudou e pega os outros da ficha
              guardada.
            </Text>
          </Stack>
        </Alert>
      )}

      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        {/* Nobody types these two here, so the stored ones are always the ones that go. */}
        <ValorGuardadoLi
          vazio="Categoria: nenhuma"
          rotulo="Categoria guardada"
          valor={card.ficha.categorias?.join(' > ') ?? ''}
          novo={novo}
        />
        <ValorGuardadoLi
          vazio="Marca: nenhuma"
          rotulo="Marca guardada"
          valor={card.ficha.marca === null ? '' : String(card.ficha.marca)}
          novo={novo}
        />
        <Checkbox
          label="Produto em destaque"
          description={
            destaque !== null
              ? undefined
              : novo
                ? 'Sem resposta: vai sem destaque.'
                : 'Sem resposta: fica como está na loja.'
          }
          checked={destaque === true}
          indeterminate={destaque === null}
          disabled={travada}
          onKeyDown={semEnviarOFormularioDoProduto}
          onChange={(e) => editar({ destaque: e.currentTarget.checked })}
        />
        <Stack gap="xs">
          <Checkbox
            ref={usadoRef}
            label="Produto usado"
            description={
              usado === null && !novo ? 'Sem resposta: fica como está na loja.' : undefined
            }
            checked={usado === true}
            indeterminate={usado === null}
            disabled={travada}
            onKeyDown={semEnviarOFormularioDoProduto}
            onChange={(e) => editar({ usado: e.currentTarget.checked })}
          />
          {usado === null && novo && (
            <Group gap="xs">
              <Text size="sm" fw={600}>
                O produto é usado?
              </Text>
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={travada}
                onClick={() => responderUsado(false)}
              >
                Não, é novo
              </Button>
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={travada}
                onClick={() => responderUsado(true)}
              >
                Sim, é usado
              </Button>
            </Group>
          )}
        </Stack>
      </SimpleGrid>

      {/* Locked it is read-only, never disabled: a long text is still read, scrolled and copied. */}
      <Textarea
        ref={descricaoRef}
        label="Descrição só para esta loja"
        description="Vazio: vale a descrição do ERP."
        autosize
        minRows={3}
        maxRows={12}
        maxLength={MAX_DESCRICAO_FICHA_LI}
        value={descricao ?? ''}
        readOnly={travada}
        onChange={(e) => editar({ descricao: e.currentTarget.value })}
      />
      <Text size="sm" c="dimmed">
        {resumoDaDescricaoLi(card, descricao)}
      </Text>
    </Stack>
  );
}

function ValorGuardadoLi({
  rotulo,
  vazio,
  valor,
  novo,
}: {
  rotulo: string;
  vazio: string;
  valor: string;
  novo: boolean;
}) {
  return (
    <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      <Text size="sm">{valor === '' ? vazio : `${rotulo}: ${valor}`}</Text>
      {valor === '' && (
        <Text size="xs" c="dimmed">
          {novo ? 'A loja exige uma no primeiro envio.' : 'Vazio: fica como está na loja.'}
        </Text>
      )}
    </div>
  );
}

/** How far these values are from the store, in one line. */
function avisoDaFichaLi(card: RespostaAnuncioLi, digitada: boolean): string | null {
  if (digitada) {
    return card.emAndamento
      ? 'A ação em andamento não leva o que você digitou. Quando ela terminar, clique em Enviar.'
      : 'Alterações ainda não enviadas.';
  }
  if (digitadaENaoEnviadaLi(card)) return 'Guardada, ainda não enviada.';
  return card.fichaEm === null && Object.values(card.ficha).some((valor) => valor !== null)
    ? 'Estes valores vieram da loja ou do cadastro do ERP. Confira antes de enviar.'
    : null;
}
