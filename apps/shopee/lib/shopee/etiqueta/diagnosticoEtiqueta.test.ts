import { describe, expect, it } from 'vitest';

import {
  MAX_EVENTOS_DIAGNOSTICO,
  coletorDiagnosticoEtiqueta,
  textoDoEvento,
} from './diagnosticoEtiqueta';
import type { ResultadoEtiqueta } from './executarEtiqueta';
import { MOTIVO_ETIQUETA_SHOPEE } from './motivosEtiqueta';

const PROGRESSO = { total: 1, organizados: 1, comRastreio: 1, prontos: 0 };

describe('textoDoEvento', () => {
  it('cada tipo vira uma string curta', () => {
    expect(textoDoEvento({ tipo: 'acao', acao: 'criar-documento' })).toBe('acao:criar-documento');
    expect(
      textoDoEvento({
        tipo: 'falha',
        op: 'criar-documento',
        origem: 'linha',
        code: 'tracking_number_invalid',
        httpStatus: null,
        veredito: 'fase-desatualizada',
      }),
    ).toBe('falha:criar-documento:linha:tracking_number_invalid=>fase-desatualizada');
    expect(
      textoDoEvento({
        tipo: 'falha',
        op: 'baixar',
        origem: 'http',
        code: null,
        httpStatus: 502,
        veredito: 'aguardar',
      }),
    ).toBe('falha:baixar:http:-:http502=>aguardar');
    expect(textoDoEvento({ tipo: 'tipo-documento', tipoDocumento: 'THERMAL_AIR_WAYBILL' })).toBe(
      'tipo-documento:THERMAL_AIR_WAYBILL',
    );
    expect(textoDoEvento({ tipo: 'documento', status: 'PROCESSING' })).toBe('documento:PROCESSING');
  });
});

describe('coletorDiagnosticoEtiqueta', () => {
  it('a linha de um 202 leva a fase, a espera, o progresso e os eventos em ordem', () => {
    const c = coletorDiagnosticoEtiqueta();
    c.registrar({ tipo: 'acao', acao: 'ler-tudo' });
    c.registrar({ tipo: 'acao', acao: 'criar-documento' });
    const r: ResultadoEtiqueta = {
      tipo: 'pendente',
      corpo: {
        acao: 'aguardar',
        fase: 'gerando-documento',
        tentarEmMs: 10_000,
        mensagem: 'Envio organizado; a Shopee está gerando a etiqueta.',
        progresso: PROGRESSO,
      },
    };
    expect(c.linha(r)).toStrictEqual({
      resultado: 'pendente',
      acao: 'aguardar',
      fase: 'gerando-documento',
      tentarEmMs: 10_000,
      progresso: PROGRESSO,
      eventos: ['acao:ler-tudo', 'acao:criar-documento'],
      eventosOmitidos: 0,
    });
  });

  it('⚠️ PII: os bytes da etiqueta viram só o tamanho; a frase do 202 e o endereço não entram', () => {
    const c = coletorDiagnosticoEtiqueta();
    const bytes: ResultadoEtiqueta = {
      tipo: 'bytes',
      bytes: new TextEncoder().encode('%PDF-1.7 Rua Exemplo 123'),
      formato: 'pdf',
      contentType: 'application/pdf',
      extensao: 'pdf',
      indice: null,
      total: 1,
    };
    expect(c.linha(bytes)).toStrictEqual({
      resultado: 'bytes',
      formato: 'pdf',
      bytes: 24,
      eventos: [],
      eventosOmitidos: 0,
    });
    const pergunta: ResultadoEtiqueta = {
      tipo: 'pendente',
      corpo: {
        acao: 'escolher-envio',
        fase: 'programando',
        pacote: 'OFG000000000001',
        pacoteRotulo: null,
        mensagem: 'Escolha como enviar o pacote',
        enderecos: [],
        permiteDropoff: true,
        escolhaInvalida: false,
        progresso: PROGRESSO,
      },
    };
    const texto = JSON.stringify(c.linha(pergunta));
    for (const proibido of ['OFG000000000001', 'Escolha', 'Rua']) {
      expect(texto, proibido).not.toContain(proibido);
    }
  });

  it('a recusa leva o motivo, a operação e o código; o erro lançado vira `erro`', () => {
    const c = coletorDiagnosticoEtiqueta();
    expect(
      c.linha({
        tipo: 'recusa',
        motivo: MOTIVO_ETIQUETA_SHOPEE.recusaDesconhecida,
        operacao: 'criar-documento',
        shopeeCode: 'algum_codigo',
      }),
    ).toMatchObject({
      resultado: 'recusa',
      motivo: MOTIVO_ETIQUETA_SHOPEE.recusaDesconhecida,
      operacao: 'criar-documento',
      shopeeCode: 'algum_codigo',
    });
    expect(c.linha(null)).toStrictEqual({ resultado: 'erro', eventos: [], eventosOmitidos: 0 });
  });

  it('guarda no máximo MAX_EVENTOS_DIAGNOSTICO e conta o resto — o limite exato e um a mais', () => {
    const noLimite = coletorDiagnosticoEtiqueta();
    for (let i = 0; i < MAX_EVENTOS_DIAGNOSTICO; i += 1) {
      noLimite.registrar({ tipo: 'acao', acao: 'ler-resultado' });
    }
    const a = noLimite.linha({ tipo: 'nfe-pendente' });
    expect(a.eventos).toHaveLength(MAX_EVENTOS_DIAGNOSTICO);
    expect(a.eventosOmitidos).toBe(0);
    noLimite.registrar({ tipo: 'acao', acao: 'baixar' });
    const b = noLimite.linha({ tipo: 'nfe-pendente' });
    expect(b.eventos).toHaveLength(MAX_EVENTOS_DIAGNOSTICO);
    expect(b.eventos).not.toContain('acao:baixar');
    expect(b.eventosOmitidos).toBe(1);
  });
});
