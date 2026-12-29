/**
 * What the "Atualizar preços na loja" card says, stage by stage: each number inside its own unit,
 * a sent count only ever against the sends' own total, and when the card stops asking.
 */
import { FirebaseError } from 'firebase/app';
import { describe, expect, it } from 'vitest';
import {
  ETAPA_ATUALIZACAO_PRECO_LI,
  MOTIVO_PARADA_PRECO_LI,
  SITUACAO_ATUALIZACAO_PRECO_LI,
  type AndamentoAtualizacaoPrecoLi,
} from '@delfrance/schemas';

import {
  andamentoPrecoLiFalso as andamento,
  enviosPrecoLiFalsos as envios,
} from '@/lib/testing/andamentoPrecoLiFalso';
import { formatarInstanteJob } from '@/lib/marketplace/contaJobs/cadencia';
import {
  INTERVALO_ANDAMENTO_PRECO_LI_MS,
  descreverFalhaAndamentoPrecoLi,
  intervaloAndamentoPrecoLi,
  textosAndamentoPrecoLi,
} from './andamentoPreco';
import { LojaIntegradaClientHttpError, LojaIntegradaClientNetworkError } from './client';

describe('the texts', () => {
  it('⭐ reading: a bar of VARIAÇÕES, and no word about sends', () => {
    const t = textosAndamentoPrecoLi(
      andamento({
        situacao: SITUACAO_ATUALIZACAO_PRECO_LI.lendo,
        etapa: ETAPA_ATUALIZACAO_PRECO_LI.loja,
        leitura: { variacoes: 1500, lidas: 300, comparadas: 290, iguais: 200, diferentes: 90 },
      }),
    );
    expect(t.barra).toEqual({
      rotulo: '300 de 1.500 variações lidas na loja',
      feitos: 300,
      total: 1500,
    });
    expect(t.linhas).toEqual([
      'Lendo os preços da loja.',
      '290 variações comparadas com a loja: 200 já iguais, 90 com preço diferente.',
    ]);
  });

  it('⚠️ reading the ERP: the total is not known, so no bar and no "de"', () => {
    const t = textosAndamentoPrecoLi(
      andamento({
        situacao: SITUACAO_ATUALIZACAO_PRECO_LI.lendo,
        etapa: ETAPA_ATUALIZACAO_PRECO_LI.erp,
        leitura: { vinculosLidos: 40 },
      }),
    );
    expect(t.barra).toBeNull();
    expect(t.linhas).toEqual([
      'Lendo os produtos e preços do ERP: 40 vínculos lidos até agora, de todas as contas.',
    ]);
  });

  it('⭐ sending: a bar of PREÇOS over the sends’ own total, never over the variações read', () => {
    const t = textosAndamentoPrecoLi(
      andamento({
        situacao: SITUACAO_ATUALIZACAO_PRECO_LI.enviando,
        etapa: ETAPA_ATUALIZACAO_PRECO_LI.fila,
        leitura: { variacoes: 1500, lidas: 1500, comparadas: 1500, iguais: 1400, diferentes: 100 },
        envios: envios({
          total: 100,
          enviados: 1,
          iguais: 2,
          naoBaixados: 1,
          falhas: 1,
          pendentes: 95,
        }),
      }),
    );
    expect(t.barra).toEqual({ rotulo: '5 de 100 preços com resultado', feitos: 5, total: 100 });
    expect(t.linhas.slice(1)).toEqual([
      '1 preço enviado',
      '2 preços sem envio: a loja já tinha o mesmo valor',
      '1 preço sem envio: menor que o da loja',
      '1 preço com falha',
    ]);
    expect(t.aviso).toBeNull();
  });

  it('⭐ sending: the end foreseen, and only while it sends', () => {
    const previstoAteMs = 1_800_000_000_000;
    const de = (situacao: AndamentoAtualizacaoPrecoLi['situacao'], previsto: number | null) =>
      textosAndamentoPrecoLi(
        andamento({
          situacao,
          envios: envios({ total: 9, enviados: 3, pendentes: 6, previstoAteMs: previsto }),
        }),
      ).linhas.filter((l) => l.includes('Término previsto'));
    expect(de(SITUACAO_ATUALIZACAO_PRECO_LI.enviando, previstoAteMs)).toEqual([
      `Os envios saem um de cada vez. Término previsto: por volta de ${formatarInstanteJob(previstoAteMs)}.`,
    ]);
    expect(de(SITUACAO_ATUALIZACAO_PRECO_LI.enviando, null)).toEqual([]);
    expect(de(SITUACAO_ATUALIZACAO_PRECO_LI.parada, previstoAteMs)).toEqual([]);
  });

  it('says what was held because the request may not lower', () => {
    const { linhas } = textosAndamentoPrecoLi(
      andamento({
        situacao: SITUACAO_ATUALIZACAO_PRECO_LI.lendo,
        leitura: { variacoes: 9, comparadas: 9, iguais: 6, naoBaixadas: 3, diferentes: 0 },
      }),
    );
    expect(linhas).toContain(
      '3 variações com preço menor no ERP, fora do envio: esta atualização não permite baixar preços.',
    );
  });

  it.each([
    ['all sent', { total: 2, enviados: 2 }, 'green', /^Terminou\.$/],
    ['a failure', { total: 2, enviados: 1, falhas: 1 }, 'yellow', /1 preço que não foi atualizado/],
    ['nothing to send', { total: 0 }, 'green', /nenhum preço para enviar/],
  ] as const)('finished, %s', (_c, e, cor, texto) => {
    const { aviso } = textosAndamentoPrecoLi(
      andamento({ situacao: SITUACAO_ATUALIZACAO_PRECO_LI.concluida, envios: envios(e) }),
    );
    expect(aviso?.cor).toBe(cor);
    expect(aviso?.texto).toMatch(texto);
  });

  it('⚠️ finished under a test-mode valve never reads as "nothing to send"', () => {
    const { aviso } = textosAndamentoPrecoLi(
      andamento({
        situacao: SITUACAO_ATUALIZACAO_PRECO_LI.concluida,
        modo: 'dry-run',
        envios: envios({ total: 0 }),
      }),
    );
    expect(aviso?.texto).toMatch(/modo de teste/);
  });

  it.each([
    ['outra-execucao', /Outra conferência começou antes.*nenhum preço foi enviado/],
    ['preco-inativo', /desligado ou mal configurado/],
    ['conta-fora-da-execucao', /começou sem esta conta/],
  ] as const)('dropped for %s: says why, and shows no number', (causaDescarte, texto) => {
    const t = textosAndamentoPrecoLi(
      andamento({ situacao: SITUACAO_ATUALIZACAO_PRECO_LI.descartada, causaDescarte }),
    );
    expect(t.barra).toBeNull();
    expect(t.linhas).toEqual([]);
    expect(t.aviso?.texto).toMatch(texto);
  });

  it('stopped while sending: how many preços have no result', () => {
    const t = textosAndamentoPrecoLi(
      andamento({
        situacao: SITUACAO_ATUALIZACAO_PRECO_LI.parada,
        motivoParada: MOTIVO_PARADA_PRECO_LI.enviosSemResultado,
        envios: envios({ total: 10, enviados: 7, pendentes: 3 }),
      }),
    );
    expect(t.linhas).toContain('3 preços sem resultado');
    expect(t.aviso).toMatchObject({ cor: 'red' });
  });
});

describe('when it reads again', () => {
  const lido = (atualizacao: AndamentoAtualizacaoPrecoLi | null) =>
    ({ status: 'success', data: { atualizacao }, error: null }) as const;
  const falha = (error: unknown) => ({ status: 'error', data: undefined, error }) as const;

  it.each([
    ['aguardando', INTERVALO_ANDAMENTO_PRECO_LI_MS],
    ['lendo', INTERVALO_ANDAMENTO_PRECO_LI_MS],
    ['enviando', INTERVALO_ANDAMENTO_PRECO_LI_MS],
    ['parada', INTERVALO_ANDAMENTO_PRECO_LI_MS],
    ['concluida', false],
    ['descartada', false],
  ] as const)('%s ⇒ %s', (situacao, esperado) => {
    expect(intervaloAndamentoPrecoLi(lido(andamento({ situacao })), true)).toBe(esperado);
  });

  it('nothing recorded: waited for when this tab asked, not for a ticked conta', () => {
    expect(intervaloAndamentoPrecoLi(lido(null), true)).toBe(INTERVALO_ANDAMENTO_PRECO_LI_MS);
    expect(intervaloAndamentoPrecoLi(lido(null), false)).toBe(false);
  });

  it('a passing failure keeps asking; one that will not change stops', () => {
    const rede = new LojaIntegradaClientNetworkError(new TypeError('Failed to fetch'));
    expect(intervaloAndamentoPrecoLi(falha(rede), false)).toBe(INTERVALO_ANDAMENTO_PRECO_LI_MS);
    const proibido = new LojaIntegradaClientHttpError('x', 403, null);
    expect(intervaloAndamentoPrecoLi(falha(proibido), true)).toBe(false);
  });
});

it('⚠️ only a 404 with NO code is a backend without the route', () => {
  const de = (status: number, code: string | null) =>
    descreverFalhaAndamentoPrecoLi(new LojaIntegradaClientHttpError('x', status, code)).semRota;
  expect(de(404, null)).toBe(true);
  expect(de(404, 'LI_CONTA_NAO_ENCONTRADA')).toBe(false);
  expect(de(503, null)).toBe(false);
  expect(descreverFalhaAndamentoPrecoLi(new FirebaseError('auth/x', 'x')).repetivel).toBe(true);
});
