'use client';

/**
 * The rail's "Atualizar preços na loja" dialog for the selected conta
 * (`useAtualizarPrecosLiAction`): the conta named first, then the confirm step
 * the conta page shows too (`FormularioAtualizacaoPrecoLi`). Page-level and
 * mounted unconditionally (portalled); the action opens it.
 */
import { Modal } from '@mantine/core';

import { ContasSelecionadas } from '@/components/contaJobs/ContasSelecionadas';
import { ROTULO_ATUALIZAR_PRECOS_LI } from '@/lib/loja-integrada/atualizacaoPreco';
import { FormularioAtualizacaoPrecoLi } from './FormularioAtualizacaoPrecoLi';
import type { AtualizarPrecosLiActionState } from './useAtualizarPrecosLiAction';

export function AtualizarPrecosLiDialog({ state }: { state: AtualizarPrecosLiActionState }) {
  const { enviando } = state;
  return (
    <Modal
      opened={state.aberto}
      onClose={state.fechar}
      title={ROTULO_ATUALIZAR_PRECOS_LI}
      centered
      size="lg"
      // While the request is in flight there is no way out: the answer of a
      // request that was queued must not be lost.
      closeOnEscape={!enviando}
      closeOnClickOutside={!enviando}
      withCloseButton={!enviando}
    >
      <FormularioAtualizacaoPrecoLi
        cabecalho={state.conta !== null ? <ContasSelecionadas contas={[state.conta]} /> : null}
        permitirBaixar={state.permitirBaixar}
        enviando={enviando}
        falha={state.falha}
        indisponivel={state.indisponivel}
        podeConfirmar={state.podeConfirmar && state.conta !== null}
        onPermitirBaixar={state.definirPermitirBaixar}
        onVoltar={state.fechar}
        onConfirmar={() => void state.confirmar()}
      />
    </Modal>
  );
}
