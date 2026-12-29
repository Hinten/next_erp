'use client';

import { useState, type ReactNode } from 'react';
import { ActionIcon, CloseButton, Divider, Group, NativeSelect, TextInput } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';

export interface OpcaoBusca<M extends string> {
  value: M;
  /** Name in the type selector. */
  label: string;
  /** Accessible name of the text field while this type is selected. */
  campo: string;
  descricao?: string;
  placeholder?: string;
  numerico?: boolean;
}

interface Props<M extends string> {
  /** Accessible name of the search region. */
  nome: string;
  /** One option hides the selector and shows `icone` in its place. */
  opcoes: readonly [OpcaoBusca<M>, ...OpcaoBusca<M>[]];
  icone?: ReactNode;
  /** The applied search, or `null` when there is none. */
  aplicada: { modo: M; termo: string } | null;
  loading: boolean;
  validar?: (modo: M, termo: string) => string | undefined;
  onBuscar: (modo: M, termo: string) => void;
  onLimpar: () => void;
}

const LARGURA_SELETOR = 124;
const LARGURA_ICONE = 36;
const LARGURA_SETA = 28;

/** The search field above the pedidos lists: type, text and actions in one line. */
export function PedidoBusca<M extends string>({
  nome,
  opcoes,
  icone,
  aplicada,
  loading,
  validar,
  onBuscar,
  onLimpar,
}: Props<M>) {
  const [modo, setModo] = useState<M>(aplicada?.modo ?? opcoes[0].value);
  const [termo, setTermo] = useState(aplicada?.termo ?? '');
  const [erro, setErro] = useState<string>();

  // The applied search also changes from outside (chip removed, "Limpar
  // filtros", restored list). Adopt it here instead of remounting, which would
  // drop the focus on every search. A cleared search keeps the selected type.
  const chave = aplicada ? aplicada.modo + ':' + aplicada.termo : '';
  const [sincronizada, setSincronizada] = useState(chave);
  if (chave !== sincronizada) {
    setSincronizada(chave);
    if (aplicada) setModo(aplicada.modo);
    setTermo(aplicada?.termo ?? '');
    setErro(undefined);
  }

  const opcao = opcoes.find((item) => item.value === modo) ?? opcoes[0];
  const comSeletor = opcoes.length > 1;

  const limpar = () => {
    setTermo('');
    setErro(undefined);
    if (aplicada) onLimpar();
  };

  return (
    <form
      role="search"
      aria-label={nome}
      onSubmit={(event) => {
        event.preventDefault();
        const texto = termo.trim();
        if (!texto) {
          limpar();
          return;
        }
        const mensagem = validar?.(modo, texto);
        setErro(mensagem);
        if (!mensagem) onBuscar(modo, texto);
      }}
    >
      <TextInput
        maw={560}
        radius="md"
        label={opcao.campo}
        description={opcao.descricao}
        placeholder={opcao.placeholder}
        inputMode={opcao.numerico ? 'numeric' : 'text'}
        autoComplete="off"
        value={termo}
        error={erro}
        onChange={(event) => {
          setTermo(event.currentTarget.value);
          setErro(undefined);
        }}
        leftSectionWidth={comSeletor ? LARGURA_SELETOR : LARGURA_ICONE}
        leftSectionPointerEvents={comSeletor ? 'all' : 'none'}
        leftSection={
          comSeletor ? (
            <Group gap={0} wrap="nowrap" w="100%" h="100%" pr="xs">
              <NativeSelect
                flex={1}
                variant="unstyled"
                size="sm"
                aria-label="Buscar por"
                data={opcoes.map(({ value, label }) => ({ value, label }))}
                value={modo}
                onChange={(event) => {
                  const proximo = opcoes.find((item) => item.value === event.currentTarget.value);
                  if (proximo) setModo(proximo.value);
                  setErro(undefined);
                }}
                // Mantine sizes are inherited CSS variables, so a nested input takes
                // the outer field's: its button space (cutting this text), its left
                // section's position (moving the arrow over the text) and its margin
                // when there is an error. Each one is reset here.
                rightSectionWidth={LARGURA_SETA}
                styles={{
                  wrapper: { marginBlock: 0 },
                  section: { insetInlineStart: 'auto' },
                  input: { paddingInlineStart: 'var(--mantine-spacing-sm)' },
                }}
              />
              <Divider orientation="vertical" my={6} />
            </Group>
          ) : (
            icone
          )
        }
        rightSectionWidth={68}
        rightSection={
          <Group gap={2} wrap="nowrap" justify="flex-end" w="100%" pr={4}>
            {(termo || aplicada) && (
              <CloseButton size="sm" aria-label="Limpar busca" onClick={limpar} />
            )}
            <ActionIcon type="submit" variant="subtle" aria-label="Buscar" loading={loading}>
              <IconSearch size={18} aria-hidden />
            </ActionIcon>
          </Group>
        }
      />
    </form>
  );
}
