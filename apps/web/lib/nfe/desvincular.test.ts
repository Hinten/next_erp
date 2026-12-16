import { describe, expect, it } from 'vitest';
import { ESTADO_NFE, type EstadoNFe, type NotaFiscalEletronica } from '@delfrance/schemas';

import {
  confirmacaoDesvinculo,
  escolherNotaParaDesvincular,
  JANELA_CANCELAMENTO_RECOMENDADO_MS,
  type NotaDoPedido,
} from './desvincular';

function nota(id: string, ultima: number | null): NotaDoPedido {
  return {
    id,
    data: { ultima_modificacao: ultima } as NotaFiscalEletronica,
  };
}

describe('escolherNotaParaDesvincular', () => {
  it('picks the most recently modified note — the one the NF column shows', () => {
    const notas = [nota('s1', 100), nota('s4', 300), nota('s6', 200)];
    expect(escolherNotaParaDesvincular(notas)?.id).toBe('s4');
  });

  it('a note with no ultima_modificacao (imported legacy) loses to any dated one', () => {
    expect(escolherNotaParaDesvincular([nota('s1', null), nota('s4', 1)])?.id).toBe('s4');
    expect(escolherNotaParaDesvincular([nota('s4', 1), nota('s1', null)])?.id).toBe('s4');
  });

  it('a tie keeps read order (near-miss: never flips on equal stamps)', () => {
    expect(escolherNotaParaDesvincular([nota('s1', 5), nota('s4', 5)])?.id).toBe('s1');
  });

  it('a named nfeId wins over recency, and a missing one is null — never another note', () => {
    const notas = [nota('s1', 100), nota('s4', 300)];
    expect(escolherNotaParaDesvincular(notas, 's1')?.id).toBe('s1');
    expect(escolherNotaParaDesvincular(notas, 's7')).toBeNull();
  });

  it('no notes → null', () => {
    expect(escolherNotaParaDesvincular([])).toBeNull();
  });
});

describe('confirmacaoDesvinculo', () => {
  const agora = 1_800_000_000_000;
  function texto(
    estado: EstadoNFe,
    { pedidoCancelado = false, autorizadaHaMs = null as number | null } = {},
  ) {
    return confirmacaoDesvinculo({
      nota: {
        estado,
        numeracao: 1234,
        serie: 1,
        data_autorizacao: autorizadaHaMs === null ? null : agora - autorizadaHaMs,
      },
      pedidoCancelado,
      agoraMs: agora,
    });
  }
  const tudo = (t: ReturnType<typeof texto>) => t.paragrafos.join('\n');

  it.each([
    ESTADO_NFE.aprovada,
    ESTADO_NFE.cancelada,
    ESTADO_NFE.numeracaoInutilizada,
    ESTADO_NFE.rejeitada,
    ESTADO_NFE.error,
  ])('every message (%s) names the note, the copy and the new emission', (estado) => {
    const t = tudo(texto(estado));
    expect(t).toContain('NF-e nº 1234 (série 1)');
    expect(t).toContain('pedido cópia');
    expect(t).toContain('Cancelado');
    expect(t).toContain('pode emitir uma nova');
  });

  it('aprovada: says it stays VALID at SEFAZ and demands the risk tick', () => {
    const t = texto(ESTADO_NFE.aprovada, {
      autorizadaHaMs: 3 * JANELA_CANCELAMENTO_RECOMENDADO_MS,
    });
    expect(t.ciencia).toBe(true);
    expect(tudo(t)).toMatch(/AUTORIZADA e continua válida na SEFAZ/);
    expect(tudo(t)).toMatch(/devolução integral/);
    expect(tudo(t)).not.toMatch(/menos de 24 horas/);
  });

  it('aprovada within 24 h recommends cancelling first; one ms past it does not', () => {
    const dentro = texto(ESTADO_NFE.aprovada, {
      autorizadaHaMs: JANELA_CANCELAMENTO_RECOMENDADO_MS - 1,
    });
    const fora = texto(ESTADO_NFE.aprovada, { autorizadaHaMs: JANELA_CANCELAMENTO_RECOMENDADO_MS });
    expect(tudo(dentro)).toMatch(/menos de 24 horas/);
    expect(tudo(fora)).not.toMatch(/menos de 24 horas/);
  });

  it('aprovada with no data_autorizacao (legacy) gives no 24 h advice', () => {
    expect(tudo(texto(ESTADO_NFE.aprovada))).not.toMatch(/menos de 24 horas/);
  });

  it.each([
    ESTADO_NFE.cancelada,
    ESTADO_NFE.numeracaoInutilizada,
    ESTADO_NFE.rejeitada,
    ESTADO_NFE.error,
  ])('%s needs no risk tick — the note is not valid at SEFAZ', (estado) => {
    expect(texto(estado).ciencia).toBe(false);
    expect(tudo(texto(estado))).not.toMatch(/continua válida/);
  });

  it('cancelada keeps its DANFE on the copy', () => {
    expect(tudo(texto(ESTADO_NFE.cancelada))).toMatch(/DANFE continua disponível/);
  });

  it('error warns to "Verificar novamente" first; rejeitada does not (near-miss)', () => {
    expect(tudo(texto(ESTADO_NFE.error))).toMatch(/Verificar novamente/);
    expect(tudo(texto(ESTADO_NFE.rejeitada))).not.toMatch(/Verificar novamente/);
    expect(tudo(texto(ESTADO_NFE.rejeitada))).toMatch(/1234 da NF-e rejeitada não será/);
  });

  it('inutilizada says the number is never used again', () => {
    expect(tudo(texto(ESTADO_NFE.numeracaoInutilizada))).toMatch(
      /número 1234 não volta a ser usado/,
    );
  });

  it('a cancelled pedido is told to reopen before emitting; an open one is not', () => {
    expect(tudo(texto(ESTADO_NFE.cancelada, { pedidoCancelado: true }))).toMatch(/reabra-o/);
    expect(tudo(texto(ESTADO_NFE.cancelada))).not.toMatch(/reabra-o/);
  });
});
