/**
 * Unit tests for the #488 pre-save dialog chain (`runDevolucaoDialogs`).
 * Pure function — fake `confirm`/`warn` fns, no DOM, no Firestore.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  podeEmitirDevolucao,
  runDevolucaoDialogs,
  type DevolucaoDialogsInput,
} from './devolucaoSaveFlow';

function input(
  over: Partial<DevolucaoDialogsInput['entradas'][number]['operacao']> & {
    temOutraDevolucao?: boolean;
    referenciasPendentes?: number;
  } = {},
): DevolucaoDialogsInput {
  return {
    temOutraDevolucao: over.temOutraDevolucao ?? false,
    entradas: [
      {
        movimentaEstoque: true,
        operacao: {
          nome: 'nome' in over ? (over.nome ?? null) : 'Devolução de venda',
          fiscalCapable: over.fiscalCapable ?? true,
        },
        referenciasPendentes: over.referenciasPendentes ?? 0,
      },
    ],
  };
}

/** A confirm fake answering in call order; records the dialog titles. */
function confirmStub(answers: boolean[]) {
  const fn = vi.fn(
    async (_opts: { title: string; message: string }) => answers[fn.mock.calls.length - 1] ?? false,
  );
  const titles = () => fn.mock.calls.map(([opts]) => opts.title);
  return { fn, titles };
}

describe('runDevolucaoDialogs', () => {
  it('accepted chain (with duplicate warning) answers all true', async () => {
    const { fn, titles } = confirmStub([true, true, true]);
    const warn = vi.fn();

    const answers = await runDevolucaoDialogs(input({ temOutraDevolucao: true }), fn, warn);

    expect(answers).toEqual({ prosseguir: true, criarDevolucao: true, emitirNfe: true });
    expect(titles()).toEqual(['Devolução duplicada', 'Criar devolução', 'Emitir NF-e']);
    expect(warn).not.toHaveBeenCalled();
  });

  it('skips dialog 1 when temOutraDevolucao=false', async () => {
    const { fn, titles } = confirmStub([true, true]);

    const answers = await runDevolucaoDialogs(input(), fn, vi.fn());

    expect(answers).toEqual({ prosseguir: true, criarDevolucao: true, emitirNfe: true });
    expect(titles()).toEqual(['Criar devolução', 'Emitir NF-e']);
  });

  it('dialog 1 = Não stops the save (confirm called exactly once)', async () => {
    const { fn, titles } = confirmStub([false]);
    const warn = vi.fn();

    const answers = await runDevolucaoDialogs(input({ temOutraDevolucao: true }), fn, warn);

    expect(answers).toEqual({ prosseguir: false, criarDevolucao: false, emitirNfe: false });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(titles()).toEqual(['Devolução duplicada']);
    expect(warn).not.toHaveBeenCalled();
  });

  it('dialog 2 = Não creates no devolução and never reaches dialog 3', async () => {
    const { fn, titles } = confirmStub([false]);
    const warn = vi.fn();

    const answers = await runDevolucaoDialogs(input(), fn, warn);

    expect(answers).toEqual({ prosseguir: true, criarDevolucao: false, emitirNfe: false });
    expect(titles()).toEqual(['Criar devolução']);
    expect(warn).not.toHaveBeenCalled();
  });

  it('misconfigured operação: no dialog 3, warn called once, emitirNfe=false', async () => {
    const { fn, titles } = confirmStub([true]);
    const warn = vi.fn();

    const answers = await runDevolucaoDialogs(input({ fiscalCapable: false }), fn, warn);

    expect(answers).toEqual({ prosseguir: true, criarDevolucao: true, emitirNfe: false });
    expect(titles()).toEqual(['Criar devolução']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"Devolução de venda"'));
  });

  it('misconfigured operação without nome names it "sem operação"', async () => {
    const { fn } = confirmStub([true]);
    const warn = vi.fn();

    await runDevolucaoDialogs(input({ fiscalCapable: false, nome: null }), fn, warn);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"sem operação"'));
  });

  it('declined dialog 3 keeps the devolução but not the NF-e', async () => {
    const { fn, titles } = confirmStub([true, false]);

    const answers = await runDevolucaoDialogs(input(), fn, vi.fn());

    expect(answers).toEqual({ prosseguir: true, criarDevolucao: true, emitirNfe: false });
    expect(titles()).toEqual(['Criar devolução', 'Emitir NF-e']);
  });

  it('an item without its origin reference skips dialog 3 — SEFAZ would refuse the NF-e (VC02-14, #1683)', async () => {
    const { fn, titles } = confirmStub([true, true]);
    const warn = vi.fn();

    const answers = await runDevolucaoDialogs(input({ referenciasPendentes: 2 }), fn, warn);

    expect(answers).toEqual({ prosseguir: true, criarDevolucao: true, emitirNfe: false });
    expect(titles()).toEqual(['Criar devolução']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('2 itens da devolução estão sem a referência'),
    );
  });

  it('explains a fiscal-only entry without skipping its NF-e prompt', async () => {
    const { fn } = confirmStub([true, true]);
    const en = { ...input().entradas[0]!, movimentaEstoque: false };
    const answers = await runDevolucaoDialogs({ ...input(), entradas: [en] }, fn, vi.fn());
    expect(answers.emitirNfe).toBe(true);
    expect(fn.mock.calls[0]![0].message).toContain('não repõe estoque');
  });

  it('asks once for all receipts and once for all eligible NF-es', async () => {
    const { fn } = confirmStub([true, true]);
    const en = input().entradas[0]!;
    const answers = await runDevolucaoDialogs({ ...input(), entradas: [en, en] }, fn, vi.fn());
    expect(answers.emitirNfe).toBe(true);
    expect(fn.mock.calls[0]![0].message).toContain('2 entradas');
    expect(fn.mock.calls[1]![0].message).toContain('2 NF-e');
  });

  it('allows emission only for the ready entries in a mixed exchange', async () => {
    const { fn } = confirmStub([true, true]);
    const warn = vi.fn();
    const entradas = [
      ...input({ referenciasPendentes: 1 }).entradas,
      ...input().entradas,
      ...input({ fiscalCapable: false }).entradas,
    ];
    const answers = await runDevolucaoDialogs({ ...input(), entradas }, fn, warn);
    expect(answers.emitirNfe).toBe(true);
    expect(fn.mock.calls[1]![0].message).toContain('1 de 3');
    expect(entradas.map(podeEmitirDevolucao)).toEqual([false, true, false]);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('NEAR-MISS: zero pending references still asks dialog 3', async () => {
    const { fn, titles } = confirmStub([true, true]);

    const answers = await runDevolucaoDialogs(input({ referenciasPendentes: 0 }), fn, vi.fn());

    expect(answers.emitirNfe).toBe(true);
    expect(titles()).toEqual(['Criar devolução', 'Emitir NF-e']);
  });
});
