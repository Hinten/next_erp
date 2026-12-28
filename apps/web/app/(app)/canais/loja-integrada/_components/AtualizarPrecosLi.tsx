'use client';

/**
 * "Atualizar preços na loja" on `/canais/loja-integrada/[id]` (master plan step
 * 13): the operator's request to send this conta's prices now, instead of
 * waiting for the nightly reconcile. One POST (`…/conta/[id]/preco/atualizar`)
 * that only QUEUES a reconcile run; the copy and the failure ladder live in
 * `lib/loja-integrada/atualizacaoPreco.ts`, and the 202's sentence is the
 * backend's. The same request is also on the `/canais/loja-integrada` rail
 * (`useAtualizarPrecosLiAction.tsx`); the two share the request
 * (`pedidoAtualizacaoPrecoLi.ts`) and the confirm step
 * (`FormularioAtualizacaoPrecoLi.tsx`). This one stays because the channel's
 * price avisos send the operator to the conta page.
 *
 * - **The price verdict first, then permission.** Nothing renders until the
 *   price registry clears the channel's price push (`suportePrecoDoCanal`, the
 *   verdict "Enviar preços" on `/produtos` asks too — today through its
 *   price-only release ahead of the step-22 caps flip), nor without
 *   `PERM.integracao.write`, the route's bit.
 * - **"Permitir baixar preços" starts OFF on every open**: the open REPLACES the
 *   whole dialog state, so one request's consent never reaches the next. A retry
 *   after a failure happens inside the same opening and keeps the choice: the
 *   other choice is another request, and the first may have landed.
 * - **One request per confirm.** A ref set synchronously refuses a second click
 *   that lands before the re-render. While it is in flight the dialog cannot be
 *   closed and the request is never aborted: the operator would lose the answer
 *   of a run that was queued.
 * - ⚠️ **The state is per conta**, so the page mounts this with a key per conta:
 *   Next reuses the page across a param-only navigation, and a late answer about
 *   conta A must never show on conta B.
 */
import { useRef, useState } from 'react';
import { Alert, Button, Group, Modal, Stack, Text } from '@mantine/core';
import { PERM } from '@delfrance/auth';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';

import { usePermission } from '@/lib/auth';
import {
  NOTA_RECALCULO_PRECOS_LI,
  ROTULO_ATUALIZAR_PRECOS_LI,
} from '@/lib/loja-integrada/atualizacaoPreco';
import { useBackendLojaIntegrada } from '@/lib/loja-integrada/client';
import { suportePrecoDoCanal } from '@/lib/marketplace/preco/registry';
import { FormularioAtualizacaoPrecoLi } from './FormularioAtualizacaoPrecoLi';
import { pedirAtualizacaoPrecoLi } from './pedidoAtualizacaoPrecoLi';

/** The price verdict every Loja Integrada price surface asks, before any hook. */
export const canalLiEnviaPreco = (): boolean =>
  suportePrecoDoCanal(INTEGRACAO_TIPO.lojaIntegrada).suportado;

export function AtualizarPrecosLi({ integracaoId }: { integracaoId: string }) {
  if (!canalLiEnviaPreco()) return null;
  return <AcaoAtualizarPrecosLi integracaoId={integracaoId} />;
}

/** One line under the header: what "Recalcular preços" changes reaches the store too, slowly. */
export function NotaRecalculoPrecosLi() {
  if (!canalLiEnviaPreco()) return null;
  return (
    <Text size="sm" c="dimmed">
      {NOTA_RECALCULO_PRECOS_LI}
    </Text>
  );
}

/** Where ONE opening of the dialog stands. */
type Etapa =
  | { readonly tipo: 'confirmando' }
  | { readonly tipo: 'enviando' }
  /** 202: the backend's own sentence. Nothing left to confirm. */
  | { readonly tipo: 'enfileirado'; readonly mensagem: string }
  /** The operator may try again, in place. */
  | { readonly tipo: 'falhou'; readonly mensagem: string };

interface Dialogo {
  readonly aberto: boolean;
  readonly permitirBaixar: boolean;
  readonly etapa: Etapa;
}

const DIALOGO_FECHADO: Dialogo = {
  aberto: false,
  permitirBaixar: false,
  etapa: { tipo: 'confirmando' },
};

function AcaoAtualizarPrecosLi({ integracaoId }: { integracaoId: string }) {
  // `false` while the claims load: the button appears a beat after mount.
  const { allowed } = usePermission(PERM.integracao.write);
  const { client, indisponivel } = useBackendLojaIntegrada();
  const [dialogo, setDialogo] = useState<Dialogo>(DIALOGO_FECHADO);
  const emVoo = useRef(false);

  if (!allowed) return null;

  const { etapa, permitirBaixar } = dialogo;
  const enviando = etapa.tipo === 'enviando';

  const irPara = (proxima: Etapa): void => setDialogo((atual) => ({ ...atual, etapa: proxima }));

  function fechar(): void {
    if (emVoo.current) return;
    // Only `aberto`: the open is what starts over.
    setDialogo((atual) => ({ ...atual, aberto: false }));
  }

  async function confirmar(): Promise<void> {
    if (client === null || emVoo.current) return;
    emVoo.current = true;
    irPara({ tipo: 'enviando' });
    try {
      // Never rejects (its header): this is an ASYNC click handler.
      const resultado = await pedirAtualizacaoPrecoLi(client, integracaoId, permitirBaixar);
      irPara(
        resultado.tipo === 'enfileirado'
          ? { tipo: 'enfileirado', mensagem: resultado.resposta.mensagem }
          : resultado,
      );
    } finally {
      emVoo.current = false;
    }
  }

  return (
    <>
      <Button
        variant="default"
        // A fresh state, never a patch: this is the re-arm.
        onClick={() => setDialogo({ ...DIALOGO_FECHADO, aberto: true })}
      >
        {ROTULO_ATUALIZAR_PRECOS_LI}
      </Button>

      <Modal
        opened={dialogo.aberto}
        onClose={fechar}
        title={ROTULO_ATUALIZAR_PRECOS_LI}
        centered
        size="lg"
        closeOnEscape={!enviando}
        closeOnClickOutside={!enviando}
        withCloseButton={!enviando}
      >
        {etapa.tipo === 'enfileirado' ? (
          <Stack>
            <Alert color="green" variant="light" role="status">
              {etapa.mensagem}
            </Alert>
            <Group justify="flex-end">
              {/* The confirm button left with the focus on it: take it here. */}
              <Button variant="default" onClick={fechar} autoFocus>
                Fechar
              </Button>
            </Group>
          </Stack>
        ) : (
          <FormularioAtualizacaoPrecoLi
            permitirBaixar={permitirBaixar}
            enviando={enviando}
            falha={etapa.tipo === 'falhou' ? etapa.mensagem : null}
            indisponivel={indisponivel}
            podeConfirmar={client !== null}
            onPermitirBaixar={(marcado) =>
              setDialogo((atual) => ({ ...atual, permitirBaixar: marcado }))
            }
            onVoltar={fechar}
            onConfirmar={() => void confirmar()}
          />
        )}
      </Modal>
    </>
  );
}
