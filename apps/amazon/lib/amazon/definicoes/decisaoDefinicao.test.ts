/**
 * The pure decisions of the definitions service (`decisaoDefinicao.ts`): the age classes at
 * their edges, the class ladder with its near-misses, and the groups as an ordered list.
 */
import { describe, expect, it } from 'vitest';
import {
  AmazonAuthError,
  AmazonConfigError,
  AmazonDocumentoDefinicaoError,
  AmazonHttpError,
  AmazonNetworkError,
  AmazonNotFoundError,
  AmazonSchemaError,
  AmazonThrottleError,
  AmazonTimeoutError,
  OPERACAO_BUSCAR_TIPOS_PRODUTO,
  OPERACAO_LER_DEFINICAO_PRODUTO,
} from '@delfrance/integrations-amazon-sp-api';
import { MOTIVO_ERRO_DEFINICAO_AMAZON } from '@delfrance/schemas';

import {
  ChamadasAmazonDesligadasError,
  ConfigAmazonAusenteError,
  ContaAmazonInativaError,
  ContaAmazonNaoConectadaError,
  ContaAmazonNaoEncontradaError,
  ContaAmazonParadaError,
  CredencialAmazonAusenteError,
  CredencialAmazonInvalidaError,
} from '../core/erros';
import {
  ESTADO_COPIA_DEFINICAO as ESTADO,
  FRESCOR_DEFINICAO_MS,
  type FalhaDefinicao,
  LIMITE_DEFINICAO_VELHA_MS,
  classificarFalhaDefinicao,
  estadoDaCopiaDefinicao,
  gruposDaDefinicao,
  mesmosGrupos,
} from './decisaoDefinicao';

const AGORA = 1_800_000_000_000;
const DIA = 24 * 60 * 60 * 1000;

/** An HTTP failure of `operacao` with `status`, built the package's way. */
function http(status: number, operacao: string = OPERACAO_LER_DEFINICAO_PRODUTO) {
  return {
    status,
    destino: 'sp-api' as const,
    operacao,
    metodo: 'GET' as const,
    caminho: '/definitions/2020-09-01/productTypes/TIPO_TESTE',
    correlationId: 'corr-teste',
    requestIdAmazon: null,
    refCredencial: 'ref-teste',
  };
}

describe('estadoDaCopiaDefinicao: the age classes', () => {
  it.each<[string, number, string]>([
    ['just confirmed', AGORA, ESTADO.fresca],
    ['24 h − 1 ms', AGORA - FRESCOR_DEFINICAO_MS + 1, ESTADO.fresca],
    ['exactly 24 h', AGORA - FRESCOR_DEFINICAO_MS, ESTADO.velha],
    ['29 days', AGORA - 29 * DIA, ESTADO.velha],
    ['exactly 30 days', AGORA - LIMITE_DEFINICAO_VELHA_MS, ESTADO.velha],
    ['30 days + 1 ms', AGORA - LIMITE_DEFINICAO_VELHA_MS - 1, ESTADO.vencida],
    ['31 days', AGORA - 31 * DIA, ESTADO.vencida],
    // NEAR-MISS: a stamp 1 ms in the future is neither fresh nor servable.
    ['1 ms in the future', AGORA + 1, ESTADO.vencida],
    ['a day in the future', AGORA + DIA, ESTADO.vencida],
    ['not a number', Number.NaN, ESTADO.vencida],
  ])('%s', (_c, verificadoEmMs, estado) => {
    expect(estadoDaCopiaDefinicao(verificadoEmMs, AGORA)).toBe(estado);
  });

  it('pins the two durations', () => {
    expect(FRESCOR_DEFINICAO_MS).toBe(DIA);
    expect(LIMITE_DEFINICAO_VELHA_MS).toBe(30 * DIA);
  });
});

describe('classificarFalhaDefinicao: the class ladder', () => {
  const M = MOTIVO_ERRO_DEFINICAO_AMAZON;

  it.each<[string, unknown, FalhaDefinicao]>([
    [
      'a 429',
      new AmazonThrottleError({ ...http(429), limiteTaxa: null }),
      { tipo: 'amazon', motivo: M.limite },
    ],
    ['a 503', new AmazonHttpError(http(503)), { tipo: 'amazon', motivo: M.transitorio }],
    [
      'a network failure',
      new AmazonNetworkError(http(0), null),
      { tipo: 'amazon', motivo: M.transitorio },
    ],
    [
      'a deadline',
      new AmazonTimeoutError({ ...http(0), prazoMs: 20_000 }, null),
      { tipo: 'amazon', motivo: M.transitorio },
    ],
    [
      'an unreadable answer',
      new AmazonSchemaError({ ...http(200), motivo: 'formato', campos: [] }),
      { tipo: 'amazon', motivo: M.respostaIlegivel },
    ],
    ['a 400', new AmazonHttpError(http(400)), { tipo: 'amazon-definitiva', motivo: M.http }],
    ['a definition 404', new AmazonNotFoundError(http(404)), { tipo: 'tipo-desconhecido' }],
    [
      'NEAR-MISS: a 404 of another operation is not an unknown type',
      new AmazonNotFoundError(http(404, OPERACAO_BUSCAR_TIPOS_PRODUTO)),
      { tipo: 'amazon-definitiva', motivo: M.http },
    ],
    [
      'a 403 after the forced refresh',
      new AmazonAuthError({ ...http(403), codigoLwa: null }),
      { tipo: 'conta', motivo: M.authSpApi },
    ],
    [
      'an LWA refusal',
      new AmazonAuthError({ ...http(400), destino: 'lwa', codigoLwa: 'invalid_grant' }),
      { tipo: 'conta', motivo: M.authLwa },
    ],
    ['calls off', new ChamadasAmazonDesligadasError('c'), { tipo: 'chamadas-desligadas' }],
    [
      'an inactive conta',
      new ContaAmazonInativaError('c'),
      { tipo: 'conta', motivo: M.contaInativa },
    ],
    [
      'no conta',
      new ContaAmazonNaoEncontradaError('c'),
      { tipo: 'conta', motivo: M.contaIndisponivel },
    ],
    [
      'not connected',
      new ContaAmazonNaoConectadaError('c'),
      { tipo: 'conta', motivo: M.contaIndisponivel },
    ],
    [
      'parked',
      new ContaAmazonParadaError('c', 401, 0),
      { tipo: 'conta', motivo: M.contaIndisponivel },
    ],
    [
      'no credential',
      new CredencialAmazonAusenteError('c'),
      { tipo: 'conta', motivo: M.contaIndisponivel },
    ],
    [
      'a broken credential',
      new CredencialAmazonInvalidaError('c', ['x']),
      { tipo: 'conta', motivo: M.contaIndisponivel },
    ],
    // What the ladder does not name leaves as a 500.
    ['the LWA pair missing', new ConfigAmazonAusenteError(['X']), { tipo: 'relancar' }],
    [
      'a request never sent',
      new AmazonConfigError('definicao', { operacao: 'definicao', refCredencial: null }),
      { tipo: 'relancar' },
    ],
    ['a TypeError', new TypeError('x'), { tipo: 'relancar' }],
    ['a Firestore failure', Object.assign(new Error('x'), { code: 14 }), { tipo: 'relancar' }],
  ])('%s', (_c, err, falha) => {
    expect(classificarFalhaDefinicao(err)).toEqual(falha);
  });

  it('★ every download motivo maps one to one, BEFORE any other class (the shared ladder would rethrow it)', () => {
    const motivos = [
      'url-invalida',
      'expirado',
      'http',
      'grande-demais',
      'rede',
      'prazo',
      'json-invalido',
    ] as const;
    const lidos = motivos.map((m) =>
      classificarFalhaDefinicao(new AmazonDocumentoDefinicaoError(m)),
    );
    expect(lidos).toEqual(motivos.map((m) => ({ tipo: 'amazon', motivo: `esquema-${m}` })));
    for (const l of lidos) {
      expect(Object.values(MOTIVO_ERRO_DEFINICAO_AMAZON)).toContain(
        (l as { motivo: string }).motivo,
      );
    }
  });
});

describe('the groups', () => {
  it('an ordered list in the answer’s order, ids and texts kept', () => {
    const grupos = gruposDaDefinicao({
      segundo_grupo: { title: 'B', description: null, propertyNames: ['b'] },
      primeiro_grupo: { title: null, description: 'd', propertyNames: ['a', 'c'] },
    });
    expect(grupos).toEqual([
      { id: 'segundo_grupo', titulo: 'B', descricao: null, atributos: ['b'] },
      { id: 'primeiro_grupo', titulo: null, descricao: 'd', atributos: ['a', 'c'] },
    ]);
  });

  it('NEAR-MISS: the attribute list is a copy: a later change to the answer does not reach it', () => {
    const nomes = ['a'];
    const [grupo] = gruposDaDefinicao({
      g: { title: null, description: null, propertyNames: nomes },
    });
    nomes.push('b');
    expect(grupo?.atributos).toEqual(['a']);
  });

  it('equal lists are the same; a changed label, member or order is NOT (near-misses)', () => {
    const a = [{ id: 'g', titulo: 'T', descricao: null, atributos: ['x', 'y'] }];
    expect(
      mesmosGrupos(a, [{ id: 'g', titulo: 'T', descricao: null, atributos: ['x', 'y'] }]),
    ).toBe(true);
    expect(
      mesmosGrupos(a, [{ id: 'g', titulo: 't', descricao: null, atributos: ['x', 'y'] }]),
    ).toBe(false);
    expect(
      mesmosGrupos(a, [{ id: 'g', titulo: 'T', descricao: null, atributos: ['y', 'x'] }]),
    ).toBe(false);
    expect(mesmosGrupos(a, [{ id: 'g', titulo: 'T', descricao: null, atributos: ['x'] }])).toBe(
      false,
    );
  });
});
