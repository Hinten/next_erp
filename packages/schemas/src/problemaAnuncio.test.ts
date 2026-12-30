import { describe, expect, it } from 'vitest';
import {
  MAX_MOTIVO_IGNORAR_PROBLEMA,
  comandoProblemasAnuncioSchema,
  CANAL_PROBLEMA_ANUNCIO,
  EFEITO_PROBLEMA_ANUNCIO,
  assinaturaDoProblema,
  idProblemaAnuncio,
  problemaAnuncioSchema,
  problemaDoLinkMl,
  problemaDoLinkShopee,
  problemaDoListingAmazon,
  type LeituraProblemaAnuncio,
} from './problemaAnuncio';

const AGORA = Date.UTC(2026, 11, 30);

function efeito(l: LeituraProblemaAnuncio): string {
  return l.tipo === 'problema' ? l.conteudo.efeito : l.tipo;
}

describe('problemaDoLinkMl', () => {
  it.each([
    ['under_review', ['waiting_for_patch'], 'parado'],
    ['under_review', ['pending_documentation'], 'parado'],
    ['under_review', ['held'], 'em-analise'],
    ['under_review', ['suspended'], 'em-analise'],
    ['under_review', ['um_substatus_novo'], 'em-analise'],
    ['under_review', ['forbidden'], 'removido'],
    ['under_review', ['waiting_for_patch', 'forbidden'], 'removido'],
    ['active', ['poor_quality_thumbnail'], 'penalizado'],
    ['active', ['moderation_penalty'], 'penalizado'],
    ['active', ['warning'], 'penalizado'],
    ['paused', ['moderation_penalty'], 'parado'],
    ['paused', ['moderation_penalty', 'out_of_stock'], 'penalizado'],
    ['paused', ['out_of_stock'], 'saudavel'],
    ['active', [], 'saudavel'],
    ['active', ['picture_download_pending'], 'saudavel'],
    ['closed', ['moderation_penalty'], 'encerrado'],
    [null, null, 'nao-lido'],
  ])('%s + %j ⇒ %s', (status, sub_status, esperado) => {
    expect(efeito(problemaDoLinkMl({ status, sub_status }))).toBe(esperado);
  });

  it('carries ML’s reason, remedy, sections and evidence', () => {
    const lido = problemaDoLinkMl({
      status: 'under_review',
      sub_status: ['waiting_for_patch'],
      moderacoes: [
        {
          nome: 'FILTRO_FICTICIO',
          motivo: ' Há fotos   inadequadas. ',
          remedio: 'Troque as fotos.',
          secoes: ['pictures'],
          evidencias: ['FOTO-1'],
        },
      ],
    });
    expect(lido).toMatchObject({
      tipo: 'problema',
      conteudo: {
        codigos: ['FILTRO_FICTICIO'],
        motivoLido: true,
        problemas: [
          {
            motivo: 'Há fotos inadequadas.',
            remedio: 'Troque as fotos.',
            secoes: ['pictures'],
            evidencias: ['FOTO-1'],
          },
        ],
      },
    });
  });

  it('tells a reason nobody read (null) from a reason ML does not give ([])', () => {
    const base = { status: 'under_review', sub_status: ['waiting_for_patch'] };
    expect(problemaDoLinkMl({ ...base, moderacoes: null })).toMatchObject({
      conteudo: { motivoLido: false, codigos: ['waiting_for_patch'] },
    });
    expect(problemaDoLinkMl({ ...base, moderacoes: [] })).toMatchObject({
      conteudo: { motivoLido: true },
    });
  });

  it('never throws on a malformed document', () => {
    expect(efeito(problemaDoLinkMl({ status: 7 }))).toBe('nao-lido');
    expect(
      efeito(problemaDoLinkMl({ status: 'active', sub_status: 'warning', moderacoes: [1, null] })),
    ).toBe('saudavel');
  });
});

describe('problemaDoLinkShopee', () => {
  it.each([
    [{ estadoAnuncio: 'banido' }, 'parado'],
    [{ estadoAnuncio: 'em_revisao', violations: [{ violation_type: 'Spam' }] }, 'em-analise'],
    [{ estadoAnuncio: 'ativo', deboost: true }, 'penalizado'],
    [{ estadoAnuncio: 'ativo', violations: [{ violation_type: 'Spam' }] }, 'penalizado'],
    [{ estadoAnuncio: 'ativo', violations: [], deboost: false }, 'saudavel'],
    [{ estadoAnuncio: 'removido', item_status: 'SHOPEE_DELETE' }, 'removido'],
    // Near misses: the seller deleted it, or it is only absent.
    [{ estadoAnuncio: 'removido', item_status: 'SELLER_DELETE' }, 'encerrado'],
    [{ estadoAnuncio: 'removido', item_status: 'BANNED' }, 'encerrado'],
    [{ estadoAnuncio: 'removido' }, 'encerrado'],
    [{ estadoAnuncio: 'desconhecido', deboost: true }, 'nao-lido'],
    [{ estadoAnuncio: null }, 'nao-lido'],
    [{ estadoAnuncio: 'estado-novo' }, 'nao-lido'],
    [{ estadoAnuncio: 'pausado', agendamentoFalhouEm: 10 }, 'parado'],
    [{ estadoAnuncio: 'ativo', agendamentoFalhouEm: 10 }, 'saudavel'],
    [
      { estadoAnuncio: 'pausado', agendamentoFalhouEm: 10, ultimaPublicacao: { em: 11 } },
      'saudavel',
    ],
    [{ estadoAnuncio: 'pausado', agendamentoFalhouEm: 10, ultimaPublicacao: { em: 9 } }, 'parado'],
  ])('%j ⇒ %s', (link, esperado) => {
    expect(efeito(problemaDoLinkShopee(link))).toBe(esperado);
  });

  it('takes the earliest real deadline and ignores a zero-filled one', () => {
    expect(
      problemaDoLinkShopee({
        estadoAnuncio: 'banido',
        violations: [
          { violation_type: 'Spam', fix_deadline_time: 0 },
          { violation_type: 'Counterfeit', fix_deadline_time: 2_000 },
          { violation_type: 'Spam', fix_deadline_time: 1_000 },
        ],
      }),
    ).toMatchObject({ conteudo: { prazo: 1_000, codigos: ['Counterfeit', 'Spam'] } });
  });
});

describe('problemaDoListingAmazon', () => {
  const issue = (severity: string, action?: string, exemption?: object) => ({
    code: '99001',
    message: 'texto fictício',
    severity,
    ...(action === undefined
      ? {}
      : { enforcements: { actions: [{ action }], exemption: exemption ?? null } }),
  });

  it.each([
    ['no issue', [], 'saudavel'],
    ['issues absent', undefined, 'saudavel'],
    ['a plain error', [issue('ERROR')], 'erro'],
    ['a warning with no action', [issue('WARNING')], 'saudavel'],
    ['a suppressed listing', [issue('ERROR', 'LISTING_SUPPRESSED')], 'parado'],
    ['a warning that suppresses search', [issue('WARNING', 'SEARCH_SUPPRESSED')], 'penalizado'],
    ['a suppressed attribute', [issue('WARNING', 'ATTRIBUTE_SUPPRESSED')], 'penalizado'],
    ['a removed item', [issue('ERROR', 'CATALOG_ITEM_REMOVED')], 'removido'],
    ['an unknown action on an error', [issue('ERROR', 'ACAO_NOVA')], 'erro'],
    [
      'the worst of several',
      [issue('ERROR'), issue('ERROR', 'SEARCH_SUPPRESSED'), issue('ERROR', 'LISTING_SUPPRESSED')],
      'parado',
    ],
    ['an exempt error', [issue('ERROR', 'LISTING_SUPPRESSED', { status: 'EXEMPT' })], 'erro'],
    [
      'an exempt warning',
      [issue('WARNING', 'LISTING_SUPPRESSED', { status: 'EXEMPT' })],
      'saudavel',
    ],
    [
      'an action not exempt',
      [issue('ERROR', 'LISTING_SUPPRESSED', { status: 'NOT_EXEMPT' })],
      'parado',
    ],
    [
      'an exemption that ended',
      [
        issue('ERROR', 'LISTING_SUPPRESSED', {
          status: 'EXEMPT_UNTIL_EXPIRY_DATE',
          expiryDate: '2026-12-29T00:00:00Z',
        }),
      ],
      'parado',
    ],
  ])('%s ⇒ %s', (_nome, issues, esperado) => {
    expect(efeito(problemaDoListingAmazon(issues, AGORA))).toBe(esperado);
  });

  it('uses the end of a running exemption as the deadline', () => {
    const lido = problemaDoListingAmazon(
      [
        issue('ERROR', 'LISTING_SUPPRESSED', {
          status: 'EXEMPT_UNTIL_EXPIRY_DATE',
          expiryDate: '2027-01-02T00:00:00Z',
        }),
      ],
      AGORA,
    );
    expect(lido).toMatchObject({ conteudo: { efeito: 'erro', prazo: Date.UTC(2027, 0, 2) } });
  });

  it('caps the stored details, keeps every code, and keeps the worst one first', () => {
    const muitos = Array.from({ length: 30 }, (_, i) => ({ code: `c${i}`, severity: 'ERROR' }));
    const lido = problemaDoListingAmazon(
      [...muitos, { ...issue('ERROR', 'LISTING_SUPPRESSED'), code: 'pior' }],
      AGORA,
    );
    if (lido.tipo !== 'problema') throw new Error('expected a problem');
    expect(lido.conteudo.problemas).toHaveLength(20);
    expect(lido.conteudo.problemas[0]?.codigo).toBe('pior');
    expect(lido.conteudo.codigos).toHaveLength(31);
  });
});

describe('assinaturaDoProblema', () => {
  const a = assinaturaDoProblema({
    efeito: EFEITO_PROBLEMA_ANUNCIO.parado,
    codigos: ['B', 'A', 'B'],
  });
  it('is EQUAL whatever the order or repetition of the codes', () => {
    expect(
      assinaturaDoProblema({ efeito: EFEITO_PROBLEMA_ANUNCIO.parado, codigos: ['A', 'B'] }),
    ).toBe(a);
  });
  it.each([
    ['another effect', { efeito: EFEITO_PROBLEMA_ANUNCIO.penalizado, codigos: ['A', 'B'] }],
    ['another code', { efeito: EFEITO_PROBLEMA_ANUNCIO.parado, codigos: ['A', 'C'] }],
    ['one code fewer', { efeito: EFEITO_PROBLEMA_ANUNCIO.parado, codigos: ['A'] }],
    ['another case', { efeito: EFEITO_PROBLEMA_ANUNCIO.parado, codigos: ['a', 'B'] }],
    ['two codes glued into one', { efeito: EFEITO_PROBLEMA_ANUNCIO.parado, codigos: ['A,B'] }],
  ] as const)('NEAR-MISS: %s stays distinct', (_nome, p) => {
    expect(assinaturaDoProblema(p)).not.toBe(a);
  });
});

describe('idProblemaAnuncio', () => {
  const id = (anuncioId: string, contaId = 'c1') =>
    idProblemaAnuncio({ canal: CANAL_PROBLEMA_ANUNCIO.amazon, contaId, anuncioId });

  it('keeps apart SKUs that a folding key would merge', () => {
    const skus = ['a/b', 'a_b', 'a:b', 'a b', 'A_b', 'a%2Fb'];
    expect(new Set(skus.map((s) => id(s))).size).toBe(skus.length);
    expect(id('b', 'c1:a')).not.toBe(id('a:b', 'c1'));
  });
  it('is a valid document id', () => {
    expect(id('../x/..')).not.toContain('/');
  });
});

it('a stored row parses with only its required fields', () => {
  expect(
    problemaAnuncioSchema.parse({
      canal: 'shopee',
      contaId: 'c1',
      anuncioId: '1',
      produtoId: 'p1',
      efeito: 'parado',
      situacao: 'aberto',
      detectadoEm: AGORA,
      atualizadoEm: AGORA,
    }),
  ).toMatchObject({ emAnalise: false, ignorado: null, motivoLido: true, codigos: [] });
});

describe('comandoProblemasAnuncioSchema', () => {
  const itens = [{ id: 'shopee:c1:1', assinatura: '["parado"]' }];
  const aceita = (c: unknown) => comandoProblemasAnuncioSchema.safeParse(c).success;

  it('requires a reason to ignore, and trims it', () => {
    expect(comandoProblemasAnuncioSchema.parse({ acao: 'ignorar', motivo: ' ok ', itens })).toEqual(
      { acao: 'ignorar', motivo: 'ok', itens },
    );
    expect(aceita({ acao: 'ignorar', itens })).toBe(false);
    expect(aceita({ acao: 'ignorar', motivo: '   ', itens })).toBe(false);
    expect(
      aceita({ acao: 'ignorar', motivo: 'x'.repeat(MAX_MOTIVO_IGNORAR_PROBLEMA + 1), itens }),
    ).toBe(false);
  });

  it('refuses an id that would leave the collection, an empty list and an unsigned row', () => {
    expect(aceita({ acao: 'reabrir', itens: [{ id: 'a/b/c' }] })).toBe(false);
    expect(aceita({ acao: 'reabrir', itens: [] })).toBe(false);
    expect(aceita({ acao: 'ignorar', motivo: 'ok', itens: [{ id: 'a' }] })).toBe(false);
    expect(aceita({ acao: 'reabrir', itens: [{ id: 'a' }] })).toBe(true);
  });
});
