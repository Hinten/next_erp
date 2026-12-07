'use client';

/**
 * "Atualizar preços na loja" on `/canais/loja-integrada/[id]` (master plan step
 * 13): the operator's request to send this conta's prices now, instead of
 * waiting for the nightly reconcile. One POST (`…/conta/[id]/preco/atualizar`)
 * that only QUEUES a reconcile run; the copy and the failure ladder live in
 * `lib/loja-integrada/atualizacaoPreco.ts`, and the 202's sentence is the
 * backend's.
 *
 * - **Caps first, then permission.** Nothing renders until the caps clear the
 *   channel's price push (the step-22 flip, the verdict "Enviar preços" on
 *   `/produtos` asks too), nor without `PERM.integracao.write`, the route's bit.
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
import { Alert, Button, Checkbox, Group, Modal, Stack, Text } from '@mantine/core';
import { FirebaseError } from 'firebase/app';
import { PERM } from '@delfrance/auth';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';

import { usePermission } from '@/lib/auth';
import {
  AVISO_PEDIDO_PODE_BAIXAR_LI,
  DESCRICAO_PERMITIR_BAIXAR_LI,
  MENSAGEM_FALHA_ATUALIZACAO_PRECO_LI,
  NOTA_RECALCULO_PRECOS_LI,
  PARAGRAFOS_ATUALIZACAO_PRECO_LI,
  ROTULO_ATUALIZAR_PRECOS_LI,
  ROTULO_PERMITIR_BAIXAR_LI,
  descreverFalhaAtualizacaoPrecoLi,
} from '@/lib/loja-integrada/atualizacaoPreco';
import {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  useBackendLojaIntegrada,
} from '@/lib/loja-integrada/client';
import { mensagemBackendIndisponivel } from '@/lib/loja-integrada/erros';
import { suportePrecoDoCanal } from '@/lib/marketplace/preco/registry';

/** The caps verdict both exports ask, before any hook. */
const canalEnviaPreco = (): boolean => suportePrecoDoCanal(INTEGRACAO_TIPO.lojaIntegrada).suportado;

export function AtualizarPrecosLi({ integracaoId }: { integracaoId: string }) {
  if (!canalEnviaPreco()) return null;
  return <AcaoAtualizarPrecosLi integracaoId={integracaoId} />;
}

/** One line under the header: "Recalcular preços" changes the ERP, and the store follows slowly. */
export function NotaRecalculoPrecosLi() {
  if (!canalEnviaPreco()) return null;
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
      const { mensagem } = await client.atualizarPrecos(integracaoId, { permitirBaixar });
      irPara({ tipo: 'enfileirado', mensagem });
    } catch (err) {
      // ⚠️ Nothing may rethrow out of here: this is an ASYNC click handler, so a
      // throw becomes an unhandled rejection no error boundary sees, and the
      // operator would be told nothing.
      let mensagem: string | null = null;
      if (
        err instanceof LojaIntegradaClientHttpError ||
        err instanceof LojaIntegradaClientNetworkError ||
        err instanceof FirebaseError
      ) {
        mensagem = descreverFalhaAtualizacaoPrecoLi(err);
      } else {
        // Not a failure of the call at all: keep the original where it can be read.
        console.error('[loja-integrada] o pedido de atualização de preços falhou', err);
      }
      irPara({ tipo: 'falhou', mensagem: mensagem ?? MENSAGEM_FALHA_ATUALIZACAO_PRECO_LI });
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
          <Stack>
            {PARAGRAFOS_ATUALIZACAO_PRECO_LI.map((paragrafo) => (
              <Text key={paragrafo} size="sm">
                {paragrafo}
              </Text>
            ))}
            <Checkbox
              label={ROTULO_PERMITIR_BAIXAR_LI}
              description={DESCRICAO_PERMITIR_BAIXAR_LI}
              checked={permitirBaixar}
              disabled={enviando}
              onChange={(e) => {
                const marcado = e.currentTarget.checked;
                setDialogo((atual) => ({ ...atual, permitirBaixar: marcado }));
              }}
            />
            {permitirBaixar && (
              <Alert color="orange" variant="light">
                {AVISO_PEDIDO_PODE_BAIXAR_LI}
              </Alert>
            )}
            {indisponivel !== null && (
              <Alert color="yellow" variant="light">
                {mensagemBackendIndisponivel(indisponivel)}
              </Alert>
            )}
            {etapa.tipo === 'falhou' && (
              <Alert color="red" variant="light" role="alert">
                {etapa.mensagem}
              </Alert>
            )}
            <Group justify="flex-end">
              <Button variant="default" onClick={fechar} disabled={enviando}>
                Voltar
              </Button>
              <Button
                onClick={() => void confirmar()}
                loading={enviando}
                disabled={client === null}
              >
                Atualizar preços
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </>
  );
}
