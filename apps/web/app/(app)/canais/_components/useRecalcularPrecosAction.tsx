'use client';

/**
 * "Recalcular preços" (#544) as a TableView action on every canal list
 * (/canais/{amazon,balcao,loja-integrada,mercado-livre,shopee,whatsapp}) — one
 * conta at a time (`maxSelection: 1`). It used to be a header button on each
 * conta's edit page; it moved to the table so it sits with the conta's other
 * actions.
 *
 * The conta's two price-table refs (`tabelaNormalOuterRef` /
 * `tabelaPromocionalOuterRef`) decide what happens:
 *  - neither set → the row is refused, with the reason in the tooltip
 *  - exactly one set → straight to `/produtos/recalcular-precos?listaId=`
 *  - both set → a small dialog to pick which lista to recalculate
 *
 * Both refs are declared in `rowEligibilityFields`: `row.data` is a Pipelines
 * projection, so an undeclared field would arrive `undefined` and refuse every
 * row (see `ActionConfig.rowIneligibleReason`).
 */
import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { PERM } from '@delfrance/auth';
import { idFromRefOrNull, type Integracao } from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';

import { usePermission } from '@/lib/auth';

export interface ListaParaRecalculo {
  readonly rotulo: 'Tabela normal' | 'Tabela promocional';
  readonly listaId: string;
}

export const MOTIVO_SEM_TABELA = 'Esta conta não tem tabela de preços configurada.';

/** The listas a conta can recalculate, normal first. Empty when it has none. */
export function listasParaRecalculo(
  data: Pick<Integracao, 'tabelaNormalOuterRef' | 'tabelaPromocionalOuterRef'>,
): ListaParaRecalculo[] {
  // `idFromRefOrNull`: a ref that names no id (`''`, `'/'`) counts as unset
  // rather than deep-linking to `?listaId=`.
  const normal = idFromRefOrNull(data.tabelaNormalOuterRef);
  const promocional = idFromRefOrNull(data.tabelaPromocionalOuterRef);
  const listas: ListaParaRecalculo[] = [];
  if (normal) listas.push({ rotulo: 'Tabela normal', listaId: normal });
  if (promocional) listas.push({ rotulo: 'Tabela promocional', listaId: promocional });
  return listas;
}

export function hrefRecalculo(listaId: string): string {
  return `/produtos/recalcular-precos?listaId=${encodeURIComponent(listaId)}`;
}

export interface RecalcularPrecosActionState {
  readonly opened: boolean;
  readonly nome: string;
  readonly listas: readonly ListaParaRecalculo[];
  readonly close: () => void;
}

interface DialogState {
  readonly opened: boolean;
  readonly nome: string;
  readonly listas: readonly ListaParaRecalculo[];
}

const CLOSED: DialogState = { opened: false, nome: '', listas: [] };

export function useRecalcularPrecosAction(): {
  readonly action: ActionConfig<Integracao> | null;
  readonly state: RecalcularPrecosActionState;
} {
  const { allowed: canWrite } = usePermission(PERM.produto.write);
  const router = useRouter();
  const [dialog, setDialog] = useState<DialogState>(CLOSED);

  const action = useMemo<ActionConfig<Integracao> | null>(
    () =>
      canWrite
        ? {
            id: 'recalcular-precos',
            label: 'Recalcular preços',
            requiresSelection: true,
            maxSelection: 1,
            // `nome` is read by `run` (the dialog title) — declared for the
            // same projection reason as the two refs.
            rowEligibilityFields: ['tabelaNormalOuterRef', 'tabelaPromocionalOuterRef', 'nome'],
            rowIneligibleReason: (row) =>
              listasParaRecalculo(row.data).length > 0 ? null : MOTIVO_SEM_TABELA,
            run: (rows) => {
              const [row] = rows;
              if (rows.length !== 1 || !row) return;
              const listas = listasParaRecalculo(row.data);
              const [unica] = listas;
              if (listas.length === 1 && unica) {
                router.push(hrefRecalculo(unica.listaId));
                return;
              }
              if (listas.length > 1) {
                // A fresh object, never a patch — nothing from a previous open survives.
                setDialog({ opened: true, nome: row.data.nome, listas });
              }
            },
          }
        : null,
    [canWrite, router],
  );

  const close = useCallback(() => setDialog(CLOSED), []);

  return {
    action,
    state: { opened: dialog.opened, nome: dialog.nome, listas: dialog.listas, close },
  };
}

/** The lista picker for a conta with both tables. Mount it unconditionally. */
export function RecalcularPrecosDialog({ state }: { state: RecalcularPrecosActionState }) {
  return (
    <Modal
      opened={state.opened}
      onClose={state.close}
      title={state.nome ? `Recalcular preços — ${state.nome}` : 'Recalcular preços'}
      centered
    >
      <Stack>
        <Text size="sm" c="dimmed">
          Esta conta usa duas tabelas de preços. Escolha qual delas recalcular.
        </Text>
        <Stack gap="xs">
          {state.listas.map((lista) => (
            <Button
              // `rotulo`, not `listaId`: a conta may point both tables at the
              // same lista, and the two buttons would then share a key.
              key={lista.rotulo}
              component={Link}
              href={hrefRecalculo(lista.listaId)}
              variant="light"
              onClick={state.close}
            >
              {lista.rotulo}
            </Button>
          ))}
        </Stack>
        <Group justify="flex-end">
          <Button variant="default" onClick={state.close}>
            Cancelar
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
