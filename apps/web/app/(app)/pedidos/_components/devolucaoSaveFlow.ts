/** Confirm stock receipt first. Emission happens only after the atomic save. */
export interface DevolucaoDialogAnswers {
  /** False only when dialog 1 (duplicate devolução) was declined. */
  prosseguir: boolean;
  /** Create the entrada devolução atomically with the saída. */
  criarDevolucao: boolean;
  /** Emit the devolução NF-e after the commit. */
  emitirNfe: boolean;
}

export interface DevolucaoConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export type DevolucaoConfirmFn = (opts: DevolucaoConfirmOptions) => Promise<boolean>;

/** The slice of `DevolucaoSavePrepared` the dialog chain consumes. */
export interface DevolucaoDialogsInput {
  temOutraDevolucao: boolean;
  entradas: readonly {
    operacao: { nome: string | null; fiscalCapable: boolean };
    movimentaEstoque: boolean;
    referenciasPendentes: number;
  }[];
}

export function podeEmitirDevolucao(entrada: DevolucaoDialogsInput['entradas'][number]) {
  return entrada.operacao.fiscalCapable && entrada.referenciasPendentes === 0;
}

export async function runDevolucaoDialogs(
  prepared: DevolucaoDialogsInput,
  confirm: DevolucaoConfirmFn,
  warn: (msg: string) => void,
): Promise<DevolucaoDialogAnswers> {
  if (prepared.temOutraDevolucao) {
    const prosseguir = await confirm({
      title: 'Devolução duplicada',
      message:
        'Já existe uma devolução vinculada. Deseja prosseguir com a troca? Se escolher Não, nada será salvo.',
    });
    if (!prosseguir) return { prosseguir: false, criarDevolucao: false, emitirNfe: false };
  }

  const { entradas } = prepared;
  const quantidade = entradas.length;
  const comBaixa = entradas.filter((e) => e.movimentaEstoque).length;
  const estoque =
    comBaixa === 0
      ? 'Não houve baixa física na origem. A entrada não repõe estoque.'
      : comBaixa === quantidade
        ? 'Confirme o recebimento para repor os itens no estoque.'
        : `Apenas ${comBaixa} de ${quantidade} entradas vão repor estoque. Confira o recebimento.`;
  const criarDevolucao = await confirm({
    title: 'Criar devolução',
    message:
      (quantidade === 1
        ? 'Deseja criar uma devolução para os itens devolvidos?'
        : `Deseja criar ${quantidade} entradas separadas para os itens devolvidos?`) +
      ` ${estoque} A opção “Não” salva apenas a troca, sem entrada nem NF-e de devolução.`,
  });
  if (!criarDevolucao) return { prosseguir: true, criarDevolucao: false, emitirNfe: false };

  const aptas = entradas.filter(podeEmitirDevolucao).length;
  const semFiscal = entradas.find((e) => !e.operacao.fiscalCapable);
  if (semFiscal) {
    warn(
      `A operação "${semFiscal.operacao.nome ?? 'sem operação'}" não permite emissão de NF-e ` +
        'de devolução (não fiscal ou finNFe ≠ 4) — a emissão automática será ignorada.',
    );
  }

  const n = entradas.reduce((total, e) => total + e.referenciasPendentes, 0);
  if (n > 0) {
    warn(
      `${n} ${n === 1 ? 'item da devolução está' : 'itens da devolução estão'} sem a referência ` +
        'ao item da NF-e de origem — a devolução será criada sem NF-e. Complete na aba Fiscal ' +
        'da devolução ("Preencher a partir das NF-e de origem") e emita por lá.',
    );
  }
  if (!aptas) return { prosseguir: true, criarDevolucao: true, emitirNfe: false };

  const emitirNfe = await confirm({
    title: 'Emitir NF-e',
    message:
      aptas < quantidade
        ? `Há ${aptas} de ${quantidade} entradas prontas para emissão. Deseja emitir NF-e apenas para as entradas prontas?`
        : quantidade === 1
          ? 'Deseja emitir uma NF-e para a devolução?'
          : `Deseja emitir as ${quantidade} NF-e de devolução após salvar a troca?`,
  });
  return { prosseguir: true, criarDevolucao: true, emitirNfe };
}
