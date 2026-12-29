import {
  arquivoDeMensagem,
  arquivoIdDeMensagem,
  extractMensagemArquivoIds,
  MENSAGEM_ARQUIVO_REF_FIELDS,
} from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import {
  ARQUIVO_CAMPOS,
  Censo,
  CLASSE,
  type Classe,
  decidirArquivo,
  decidirReversao,
  DONO_CAMPOS,
  donoComIdDeMensagem,
  ficaRestrito,
  FORMA_ID,
  formaDoId,
  FOTO_REF_CAMPOS,
  idDeMensagemNaoReconhecido,
  lerCarimbosDoLog,
  lerRefDeArquivo,
  LINHA_DE_PROJETO,
  OBJETO_MEDIA_DIRETO,
  OBJETO_NA_RAIZ,
  OBJETO_NAO_STORAGE,
  OBJETO_SEM_URL,
  objetoDaUrl,
  PASTA_AUSENTE,
  PASTA_NAO_TEXTO,
  PASTA_VAZIA,
  pastaDeProdutoDoApp,
  patchDeCarimbo,
  primeiraPasta,
  projetoDoLogDiverge,
  type Referencias,
  refsDeDono,
  refsDeFotoReferencia,
  refsDeMensagem,
  REVERSAO,
} from './transform';

/** Invented values only — stand-ins for content hashes, never real ids. */
const H = (letra: string) => letra.repeat(128);
const HASH = H('a');
const HASH_64 = 'c'.repeat(64);

const refs = (produto: string[] = [], mensagem: string[] = []): Referencias => ({
  produto: new Set(produto),
  mensagem: new Set(mensagem),
});

const url = (objeto: string) =>
  `https://firebasestorage.googleapis.com/v0/b/balde-teste.firebasestorage.app/o/` +
  `${encodeURIComponent(objeto)}?alt=media&token=tok-de-teste`;

describe('lerRefDeArquivo', () => {
  it('EQUAL pair: both stored encodings name the same arquivo, by the strict reader', () => {
    expect(lerRefDeArquivo('arquivos/X1')).toEqual({ ids: ['X1'], soTolerante: false });
    expect(lerRefDeArquivo('documents/arquivos/X1')).toEqual({ ids: ['X1'], soTolerante: false });
    expect(lerRefDeArquivo('/arquivos/X1')).toEqual({ ids: ['X1'], soTolerante: false });
  });

  it.each([
    ['a naked id', 'X1', 'X1'],
    ['a ref into another collection', 'outra/X1', 'X1'],
    ['a nested path', 'produtos/p/arquivos/X1', 'X1'],
    ['a resource-name tail', 'databases/d/documents/arquivos/X1', 'X1'],
  ])('lenient ONLY: %s is still read, and flagged', (_caso, ref, id) => {
    expect(lerRefDeArquivo(ref)).toEqual({ ids: [id], soTolerante: true });
  });

  it('⚠️ NEAR-MISS: the id is never folded — case, padding and a longer id stay distinct', () => {
    expect(lerRefDeArquivo('arquivos/x1')?.ids).toEqual(['x1']);
    expect(lerRefDeArquivo('arquivos/X1 ')?.ids).toEqual(['X1 ']);
    expect(lerRefDeArquivo('arquivos/X12')?.ids).toEqual(['X12']);
  });

  it.each([null, undefined, '', '/', 7, {}, ['arquivos/X1']])(
    '⚠️ NEAR-MISS: %j names nothing',
    (ref) => expect(lerRefDeArquivo(ref)).toBeNull(),
  );
});

describe('refsDeDono', () => {
  it('collects ALL FOUR refs of a foto, in both encodings', () => {
    const r = refsDeDono({
      fotos: [
        {
          arquivoOuterRef: 'documents/arquivos/o1',
          arquivo200pxOuterRef: 'arquivos/o1_200',
          arquivo400pxOuterRef: 'documents/arquivos/o1_400',
          arquivoJpegOuterRef: 'arquivos/o1_jpeg',
        },
      ],
    });
    expect(r.ids.sort()).toEqual(['o1', 'o1_200', 'o1_400', 'o1_jpeg']);
    expect(r).toMatchObject({ refs: 4, soTolerante: [], ilegiveis: [] });
    expect([...FOTO_REF_CAMPOS]).toEqual([
      'arquivoOuterRef',
      'arquivo200pxOuterRef',
      'arquivo400pxOuterRef',
      'arquivoJpegOuterRef',
    ]);
  });

  it('collects videos, anexos and the bare ids of fotosArquivosIds', () => {
    const r = refsDeDono({
      videos: [{ arquivoOuterRef: 'documents/arquivos/v1' }],
      anexos: [{ arquivoOuterRef: 'arquivos/a1' }, { arquivoOuterRef: 'documents/arquivos/a2' }],
      fotosArquivosIds: ['f1', 'f2', '', 9],
    });
    expect(r.ids.sort()).toEqual(['a1', 'a2', 'f1', 'f2', 'v1']);
    expect(r.refs).toBe(3);
    // The empty id is absent; the number is a value no reader takes.
    expect(r.ilegiveis).toEqual(['fotosArquivosIds[3]']);
  });

  it('a ref only the lenient reader understands still counts, and is reported with its field', () => {
    const r = refsDeDono({
      fotos: [
        { arquivoOuterRef: 'documents/arquivos/o1', arquivo200pxOuterRef: 'o1_200' },
        { arquivoOuterRef: 'legado/o2' },
      ],
    });
    expect(r.ids.sort()).toEqual(['o1', 'o1_200', 'o2']);
    expect(r.soTolerante).toEqual([
      { campo: 'fotos[0].arquivo200pxOuterRef', id: 'o1_200' },
      { campo: 'fotos[1].arquivoOuterRef', id: 'o2' },
    ]);
  });

  it('null derivative refs are absent, not unreadable; a map or a number is unreadable', () => {
    const r = refsDeDono({
      fotos: [
        {
          arquivoOuterRef: 'documents/arquivos/o1',
          arquivo200pxOuterRef: null,
          arquivo400pxOuterRef: '',
          arquivoJpegOuterRef: { path: 'arquivos/o1_jpeg' },
        },
      ],
      videos: [{ arquivoOuterRef: 12 }],
    });
    expect(r.ids).toEqual(['o1']);
    expect(r.ilegiveis).toEqual(['fotos[0].arquivoJpegOuterRef', 'videos[0].arquivoOuterRef']);
  });

  it('de-duplicates an id named twice', () => {
    const foto = { arquivoOuterRef: 'arquivos/o1' };
    const r = refsDeDono({ fotos: [foto, { arquivoOuterRef: 'documents/arquivos/o1' }] });
    expect(r.ids).toEqual(['o1']);
    expect(r.refs).toBe(2);
  });

  it.each([
    null,
    undefined,
    'x',
    [],
    {},
    { fotos: null, videos: undefined, anexos: '', fotosArquivosIds: null },
    { fotos: [], videos: [], anexos: [], fotosArquivosIds: [] },
    { fotos: [null, undefined, ''], videos: [null], anexos: [undefined], fotosArquivosIds: [null] },
  ])('is total: %j names nothing and reports nothing', (data) =>
    expect(refsDeDono(data)).toEqual({ ids: [], refs: 0, soTolerante: [], ilegiveis: [] }),
  );

  it.each([
    ['a text where the list should be', { fotos: 'x' }, ['fotos']],
    [
      'a map keyed by position',
      { fotos: { 0: { arquivoOuterRef: 'documents/arquivos/o1' } } },
      ['fotos'],
    ],
    ['a list of plain refs', { fotos: ['arquivos/o1'] }, ['fotos[0]']],
    [
      'a number and a list among the elements',
      { fotos: [null, 3, ['x']] },
      ['fotos[1]', 'fotos[2]'],
    ],
    ['videos and anexos that are not lists', { videos: 7, anexos: true }, ['videos', 'anexos']],
    [
      'video and attachment elements that are not maps',
      { videos: ['arquivos/v1'], anexos: [0] },
      ['videos[0]', 'anexos[0]'],
    ],
    ['bare ids that are not a list', { fotosArquivosIds: 'f1' }, ['fotosArquivosIds']],
    [
      'bare ids that are not texts',
      { fotosArquivosIds: [{ id: 'f1' }, 4] },
      ['fotosArquivosIds[0]', 'fotosArquivosIds[1]'],
    ],
  ])(
    'a media field present in another shape names NO id and is reported: %s',
    (_caso, data, ilegiveis) => {
      expect(refsDeDono(data)).toEqual({ ids: [], refs: 0, soTolerante: [], ilegiveis });
    },
  );

  it('a malformed field does not hide the well-formed ones beside it', () => {
    const r = refsDeDono({
      fotos: [{ arquivoOuterRef: 'arquivos/o1' }, 'arquivos/o2'],
      videos: 'x',
      fotosArquivosIds: ['f1', 2],
    });
    expect(r.ids.sort()).toEqual(['f1', 'o1']);
    expect(r.ilegiveis).toEqual(['fotos[1]', 'videos', 'fotosArquivosIds[1]']);
  });

  it('the projection covers every field it reads', () => {
    expect([...DONO_CAMPOS]).toEqual(['fotos', 'videos', 'anexos', 'fotosArquivosIds']);
    // ⚠️ NEAR-MISS: a field outside the projection contributes nothing.
    expect(refsDeDono({ capa: { arquivoOuterRef: 'arquivos/o1' } }).ids).toEqual([]);
  });
});

describe('refsDeFotoReferencia', () => {
  it('the doc id IS an arquivo id, and its four refs count too', () => {
    const r = refsDeFotoReferencia('bare1', {
      arquivoOuterRef: 'documents/arquivos/bare1',
      arquivo200pxOuterRef: 'documents/arquivos/bare1_200',
      arquivo400pxOuterRef: null,
      arquivoJpegOuterRef: 'arquivos/bare1_jpeg',
      arquivadaEm: 1,
      origem: 'operador',
    });
    expect(r.ids.sort()).toEqual(['bare1', 'bare1_200', 'bare1_jpeg']);
    expect(r.refs).toBe(3);
  });

  it('a doc whose id differs from its ref contributes BOTH', () => {
    expect(
      refsDeFotoReferencia('idDoDoc', { arquivoOuterRef: 'arquivos/outroId' }).ids.sort(),
    ).toEqual(['idDoDoc', 'outroId']);
  });

  it('the doc id counts even when the body is unreadable; field names lose the wrapper', () => {
    expect(refsDeFotoReferencia('bare1', null)).toEqual({
      ids: ['bare1'],
      refs: 0,
      soTolerante: [],
      ilegiveis: [],
    });
    expect(refsDeFotoReferencia('bare1', 'nao-e-um-mapa').ilegiveis).toEqual(['(documento)']);
    expect(
      refsDeFotoReferencia('bare1', { arquivoOuterRef: 'bare1', arquivo200pxOuterRef: 4 }),
    ).toEqual({
      ids: ['bare1'],
      refs: 1,
      soTolerante: [{ campo: 'arquivoOuterRef', id: 'bare1' }],
      ilegiveis: ['arquivo200pxOuterRef'],
    });
  });
});

describe('donoComIdDeMensagem (gate G-b)', () => {
  it.each(['chat', 'wa', 'wa_', 'wa_1', 'wa_abc'])('%s makes owner-scoped ids ambiguous', (id) =>
    expect(donoComIdDeMensagem(id)).toBe(true),
  );

  it.each(['chats', 'Chat', 'chat_1', 'xchat', 'wa1', 'WA', 'xwa_1', 'w', '', 'produto1'])(
    '⚠️ NEAR-MISS: %s does not',
    (id) => expect(donoComIdDeMensagem(id)).toBe(false),
  );

  it('agrees with the classifier: the flagged ids are the ones whose photo id reads as chat', () => {
    for (const dono of ['chat', 'wa', 'wa_1', 'chats', 'wa1', 'produto1']) {
      expect(arquivoIdDeMensagem(`${dono}_${HASH}`), dono).toBe(donoComIdDeMensagem(dono));
    }
  });
});

describe('refsDeMensagem', () => {
  it('reads all six fields, in both encodings the sweep matches', () => {
    const data = {
      anexoStorage: 'arquivos/m1',
      audio: { audio: 'documents/arquivos/m2' },
      image: { image: 'arquivos/m3' },
      video: { video: 'documents/arquivos/m4' },
      sticker: { sticker: 'arquivos/m5' },
      genericDocument: { genericDocument: 'documents/arquivos/m6' },
    };
    const r = refsDeMensagem(data);
    expect(r.ids.sort()).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6']);
    expect(r.foraDoPadrao).toEqual([]);
    expect(MENSAGEM_ARQUIVO_REF_FIELDS).toHaveLength(6);
  });

  it.each([
    ['a naked id', 'm1', 'm1'],
    ['a leading slash', '/arquivos/m1', 'm1'],
    ['a trailing slash', 'arquivos/m1/', 'm1'],
    ['another collection', 'outra/m1', 'm1'],
    ['a resource name', 'projects/p/databases/d/documents/arquivos/m1', 'm1'],
    ['the bare collection', 'arquivos/', 'arquivos'],
  ])(
    '⚠️ NEAR-MISS: %s is in NEITHER encoding — reported, never counted',
    (_caso, valor, leitura) => {
      const r = refsDeMensagem({ anexoStorage: valor });
      expect(r.ids).toEqual([]);
      expect(r.foraDoPadrao).toEqual([{ campo: 'anexoStorage', leituraTolerante: leitura }]);
    },
  );

  it('a non-string value is reported with no reading; null, undefined and "" are an absent ref', () => {
    expect(refsDeMensagem({ image: { image: { id: 'm1' } } }).foraDoPadrao).toEqual([
      { campo: 'image.image', leituraTolerante: null },
    ]);
    for (const vazio of [null, undefined, '']) {
      expect(refsDeMensagem({ anexoStorage: vazio, audio: { audio: vazio } })).toEqual({
        ids: [],
        foraDoPadrao: [],
      });
    }
  });

  it('⚠️ NEAR-MISS: a field outside the six, or a flat key spelled with a dot, is not a ref', () => {
    expect(refsDeMensagem({ anexo: 'arquivos/m1', 'audio.audio': 'arquivos/m2' })).toEqual({
      ids: [],
      foraDoPadrao: [],
    });
  });

  it('every id it counts is one extractMensagemArquivoIds counts, and the rest is reported', () => {
    const corpus = [
      { anexoStorage: 'arquivos/m1', image: { image: 'm9' } },
      { video: { video: 'documents/arquivos/m2' }, sticker: { sticker: 'documents/outra/m3' } },
      { genericDocument: { genericDocument: 7 } },
      'nao-e-um-documento',
    ];
    for (const data of corpus) {
      const r = refsDeMensagem(data);
      expect(new Set(r.ids)).toEqual(extractMensagemArquivoIds(data));
      const valores = MENSAGEM_ARQUIVO_REF_FIELDS.length;
      expect(r.ids.length + r.foraDoPadrao.length).toBeLessThanOrEqual(valores);
    }
    expect(refsDeMensagem(corpus[0]).foraDoPadrao).toEqual([
      { campo: 'image.image', leituraTolerante: 'm9' },
    ]);
    expect(refsDeMensagem(corpus[1]).foraDoPadrao).toEqual([
      { campo: 'sticker.sticker', leituraTolerante: 'm3' },
    ]);
  });
});

describe('pastaDeProdutoDoApp', () => {
  it.each([
    'produtos/p1/originals',
    'produtos/p1/videos',
    'produtos/p1/anexos',
    'produtos/p1/derivatives',
    'tabMedi/t1/originals',
    'tabMedi/t1/derivatives',
    'produtos/chat/originals',
  ])('%s is a product folder this app writes', (filepath) =>
    expect(pastaDeProdutoDoApp(filepath)).toBe(true),
  );

  it.each([
    'produtos',
    'produtos/p1',
    'produtos/p1/outra',
    'produtos//originals',
    'produtos/p1/originals/x',
    'produtos/videos',
    'tabMedi/t1/videos',
    'tabMedi/t1/anexos',
    'Produtos/p1/originals',
    'anexos/produtos/p1',
    'media/produtos/p1',
    'chat',
    '',
  ])('⚠️ NEAR-MISS: %s is not', (filepath) => expect(pastaDeProdutoDoApp(filepath)).toBe(false));

  it.each([null, undefined, 3, ['produtos', 'p1', 'originals']])(
    '⚠️ NEAR-MISS: a non-string (%j) is not',
    (filepath) => expect(pastaDeProdutoDoApp(filepath)).toBe(false),
  );
});

describe('decidirArquivo — every branch, in order', () => {
  type Linha = readonly [
    caso: string,
    id: string,
    data: Record<string, unknown>,
    referencias: Referencias,
    classe: Classe,
  ];
  const TABELA: readonly Linha[] = [
    // 1. already stamped — whatever else is true of it.
    [
      'a stamped legacy record',
      HASH,
      { filepath: 'media', acesso: 'mensagem' },
      refs(),
      'ja-marcado',
    ],
    [
      'a stamped record a message still names',
      HASH,
      { filepath: 'chat', acesso: 'mensagem' },
      refs([], [HASH]),
      'ja-marcado',
    ],
    [
      'a stamped record a product names (reported, still ja-marcado)',
      HASH,
      { acesso: 'mensagem' },
      refs([HASH]),
      'ja-marcado',
    ],
    // 2. the classifier recognises it.
    [
      'an inbound WhatsApp record',
      'wa_1',
      { filepath: 'whatsapp/c' },
      refs(),
      'restrito-por-regra',
    ],
    [
      'a composer upload',
      `chat_${HASH}`,
      { filepath: 'chat' },
      refs([], [`chat_${HASH}`]),
      'restrito-por-regra',
    ],
    [
      'a legacy WhatsApp import, by folder',
      HASH,
      { filepath: 'whatsapp/c/conv' },
      refs(),
      'restrito-por-regra',
    ],
    [
      'a Mercado Livre attachment',
      HASH_64,
      { filepath: 'mercado-livre/c/packs/1' },
      refs(),
      'restrito-por-regra',
    ],
    [
      'G-a: recognised by the classifier AND named by a product',
      HASH,
      { filepath: 'whatsapp/c' },
      refs([HASH], [HASH]),
      'restrito-por-regra',
    ],
    // 3. a product names it.
    ['a legacy product photo', HASH, { filepath: 'produtos' }, refs([HASH]), 'produto'],
    [
      'a legacy product photo last uploaded to chat',
      HASH,
      { filepath: 'chat' },
      refs([HASH]),
      'produto',
    ],
    ['a product photo with no folder', HASH, {}, refs([HASH]), 'produto'],
    [
      'a legacy photo a product AND a message name',
      HASH,
      { filepath: 'chat' },
      refs([HASH], [HASH]),
      'compartilhado',
    ],
    [
      'an app product photo a message also names',
      `p1_${HASH}`,
      { filepath: 'produtos/p1/originals' },
      refs([`p1_${HASH}`], [`p1_${HASH}`]),
      'compartilhado',
    ],
    // 4. a product folder this app writes, named by nobody found.
    [
      'an app product photo no gallery names any more',
      `p1_${HASH}`,
      { filepath: 'produtos/p1/originals' },
      refs(),
      'produto-por-forma',
    ],
    [
      'an app product photo only a message names',
      `p1_${HASH}`,
      { filepath: 'produtos/p1/originals' },
      refs([], [`p1_${HASH}`]),
      'produto-por-forma',
    ],
    [
      'a size-chart derivative',
      `t1_${HASH}_jpeg`,
      { filepath: 'tabMedi/t1/derivatives' },
      refs(),
      'produto-por-forma',
    ],
    [
      'a photo of an owner whose id is chat',
      `chat_${HASH}`,
      { filepath: 'produtos/chat/originals' },
      refs([], [`chat_${HASH}`]),
      'produto-por-forma',
    ],
    // 5. a message names it: the stamp list.
    ['a legacy composer upload', HASH, { filepath: 'chat' }, refs([], [HASH]), 'marcar'],
    [
      'a legacy marketplace attachment in media',
      HASH,
      { filepath: 'media' },
      refs([], [HASH]),
      'marcar',
    ],
    ['a legacy record with no folder a message names', HASH, {}, refs([], [HASH]), 'marcar'],
    [
      'a stamp-shaped value that is not the stamp',
      HASH,
      { filepath: 'media', acesso: 'Mensagem' },
      refs([], [HASH]),
      'marcar',
    ],
    [
      'a legacy flat produtos folder only a message names',
      HASH,
      { filepath: 'produtos' },
      refs([], [HASH]),
      'marcar',
    ],
    // 6. nobody names it.
    ['a legacy record in chat nobody names', HASH, { filepath: 'chat' }, refs(), 'sem-referencia'],
    [
      'a legacy record in media nobody names',
      HASH,
      { filepath: 'media' },
      refs(),
      'sem-referencia',
    ],
    ['a record with no folder nobody names', 'qualquer-id', {}, refs(), 'sem-referencia'],
    [
      'a chat-shaped id stored outside chat, named by nobody',
      `chat_${HASH}`,
      { filepath: 'media' },
      refs(),
      'sem-referencia',
    ],
  ];

  it.each(TABELA)('%s → %s', (_caso, id, data, referencias, classe) => {
    expect(decidirArquivo(id, data, referencias).classe).toBe(classe);
  });

  it('every class is reached by the table', () => {
    expect(new Set(TABELA.map((l) => l[4]))).toEqual(new Set(Object.values(CLASSE)));
  });

  it('reports who names the record on every verdict', () => {
    expect(decidirArquivo(HASH, { filepath: 'whatsapp/c' }, refs([HASH], [HASH]))).toEqual({
      classe: 'restrito-por-regra',
      porProduto: true,
      porMensagem: true,
    });
    expect(decidirArquivo(HASH, { filepath: 'chat' }, refs([], [HASH]))).toEqual({
      classe: 'marcar',
      porProduto: false,
      porMensagem: true,
    });
  });

  it('⚠️ NEAR-MISS: references are matched on the exact id', () => {
    const data = { filepath: 'chat' };
    // A message names a DIFFERENT id: one hex apart, another case, a derivative.
    for (const outro of [`${HASH.slice(1)}b`, HASH.toUpperCase(), `${HASH}_200`, ` ${HASH}`]) {
      expect(decidirArquivo(HASH, data, refs([], [outro])).classe).toBe('sem-referencia');
      expect(decidirArquivo(HASH, data, refs([outro], [HASH])).classe).toBe('marcar');
    }
  });

  it('a product reference always wins over a message reference', () => {
    for (const filepath of ['chat', 'media', 'produtos', undefined]) {
      expect(decidirArquivo(HASH, { filepath }, refs([HASH], [HASH])).classe).toBe('compartilhado');
    }
  });

  it('IDEMPOTENT: the stamped record of a marcar verdict is ja-marcado, and nothing else changes', () => {
    const referencias = refs([], [HASH]);
    const antes = { filepath: 'chat', url: url('media/chat/x') };
    expect(decidirArquivo(HASH, antes, referencias).classe).toBe('marcar');
    const depois = { ...antes, ...patchDeCarimbo() };
    expect(depois).toEqual({ ...antes, acesso: 'mensagem' });
    expect(decidirArquivo(HASH, depois, referencias).classe).toBe('ja-marcado');
    expect(arquivoDeMensagem(HASH, depois)).toBe(true);
  });

  it('agrees with the classifier: restricted classes are exactly the ones it (will) recognise', () => {
    for (const [caso, id, data, , classe] of TABELA) {
      const reconhecido = arquivoDeMensagem(id, data);
      expect(ficaRestrito(classe), caso).toBe(reconhecido || classe === 'marcar');
    }
  });

  it('reads only the projected fields', () => {
    const lidos = new Set<string>();
    const espia = (data: Record<string, unknown>) =>
      new Proxy(data, {
        get(alvo, chave) {
          if (typeof chave === 'string') lidos.add(chave);
          return Reflect.get(alvo, chave);
        },
      });
    const censo = new Censo();
    for (const [, id, data, referencias] of TABELA) {
      const doc = espia({ ...data, url: url('media/chat/x'), filename: 'x', outro: 1 });
      censo.somar(id, doc, decidirArquivo(id, doc, referencias));
    }
    for (const campo of lidos) expect(ARQUIVO_CAMPOS as readonly string[]).toContain(campo);
    expect([...ARQUIVO_CAMPOS]).toEqual([
      'filepath',
      'filename',
      'url',
      'filetype',
      'uploadState',
      'acesso',
    ]);
  });
});

describe('idDeMensagemNaoReconhecido', () => {
  it.each([
    ['a wa_ id stored in media', 'wa_def', { filepath: 'media' }],
    ['a wa_ id with no folder', 'wa_def', {}],
    ['a wa_ id in a folder that only looks like the composer one', 'wa_def', { filepath: 'chats' }],
    ['a chat_ id stored in media', `chat_${HASH}`, { filepath: 'media' }],
    ['a chat_ id BELOW the composer folder', `chat_${HASH}`, { filepath: 'chat/x' }],
    ['a chat_ id with no folder', `chat_${HASH}`, { filepath: null }],
    ['a chat_ id in a product folder', `chat_${HASH}`, { filepath: 'produtos/chat/originals' }],
    ['a stamp-shaped value that is not the stamp', 'wa_def', { filepath: 'media', acesso: 'x' }],
  ])('%s is a message-shaped id the classifier does not recognise', (_caso, id, data) => {
    expect(idDeMensagemNaoReconhecido(id, data)).toBe(true);
    expect(arquivoDeMensagem(id, data)).toBe(false);
  });

  it.each([
    // The folder confirms the id.
    ['a wa_ id in its account folder', 'wa_def', { filepath: 'whatsapp/c' }],
    ['a wa_ id in the composer folder', 'wa_def', { filepath: 'chat' }],
    ['a chat_ id in the composer folder', `chat_${HASH}`, { filepath: 'chat' }],
    ['a chat_ id under whatsapp', `chat_${HASH}`, { filepath: 'whatsapp' }],
    // Recognised by another signal.
    ['a wa_ id in media WITH the stamp', 'wa_def', { filepath: 'media', acesso: 'mensagem' }],
    ['a wa_ id in a Mercado Livre folder', 'wa_def', { filepath: 'mercado-livre/c/packs/1' }],
    // Not the shape at all.
    ['a chat_ id one hex short', `chat_${HASH.slice(1)}`, { filepath: 'media' }],
    ['an id that only contains wa_', 'xwa_def', { filepath: 'media' }],
    ['WA_ in capitals', 'WA_def', { filepath: 'media' }],
    ['a bare hash in media', HASH, { filepath: 'media' }],
    ['an owner-scoped photo', `p1_${HASH}`, { filepath: 'produtos/p1/originals' }],
  ])('⚠️ NEAR-MISS: %s is not counted', (_caso, id, data) => {
    expect(idDeMensagemNaoReconhecido(id, data)).toBe(false);
  });
});

describe('formaDoId', () => {
  it.each([
    ['wa_1234567890', FORMA_ID.wa],
    [`wa_${HASH}`, FORMA_ID.wa],
    [`chat_${HASH}`, FORMA_ID.chat],
    [HASH_64, FORMA_ID.hex64],
    [HASH, FORMA_ID.hex128],
    [`p1_${HASH}`, FORMA_ID.dono],
    [`p1_${HASH}_200`, FORMA_ID.dono],
    [`p1_${HASH}_jpeg`, FORMA_ID.dono],
    [`a_b_${HASH}`, FORMA_ID.dono],
    // ⚠️ NEAR-MISSES
    [`chat_${HASH.slice(1)}`, FORMA_ID.outro],
    [`xchat_${HASH}`, FORMA_ID.dono],
    [`${HASH}_200`, FORMA_ID.outro],
    [`_${HASH}`, FORMA_ID.outro],
    [HASH.toUpperCase(), FORMA_ID.outro],
    [`${HASH}0`, FORMA_ID.outro],
    [HASH_64.slice(1), FORMA_ID.outro],
    ['wa', FORMA_ID.outro],
    ['um-id-qualquer', FORMA_ID.outro],
    ['', FORMA_ID.outro],
  ])('%s → %s', (id, forma) => expect(formaDoId(id)).toBe(forma));

  it('the two message-media shapes are exactly the ids the classifier recognises', () => {
    for (const id of ['wa_1', `chat_${HASH}`, HASH, `p1_${HASH}`, `xchat_${HASH}`, 'wa', 'x']) {
      const forma = formaDoId(id);
      expect(forma === FORMA_ID.wa || forma === FORMA_ID.chat, id).toBe(arquivoIdDeMensagem(id));
    }
  });
});

describe('primeiraPasta', () => {
  it.each([
    ['chat', 'chat'],
    ['whatsapp/c/conv', 'whatsapp'],
    ['produtos/p1/originals', 'produtos'],
    ['anexos/produtos/p1', 'anexos'],
    ['', PASTA_VAZIA],
    ['/media', PASTA_VAZIA],
    [null, PASTA_AUSENTE],
    [undefined, PASTA_AUSENTE],
    [7, PASTA_NAO_TEXTO],
    [['chat'], PASTA_NAO_TEXTO],
  ])('%j → %s', (filepath, pasta) => expect(primeiraPasta(filepath)).toBe(pasta));
});

describe('objetoDaUrl', () => {
  it.each([
    ['media/abc.jpg', OBJETO_MEDIA_DIRETO],
    ['media/chat/abc.jpg', 'media/chat'],
    ['media/whatsapp/c/conv/abc', 'media/whatsapp'],
    ['media/produtos/abc', 'media/produtos'],
    ['chat/abc.png', 'chat'],
    ['whatsapp/c/123', 'whatsapp'],
    ['mercado-livre/c/packs/1/f.pdf', 'mercado-livre'],
    ['produtos/p1/originals/abc.jpg', 'produtos'],
    ['abc.jpg', OBJETO_NA_RAIZ],
  ])('an object at %s → %s, name decoded', (objeto, prefixo) => {
    expect(objetoDaUrl(url(objeto))).toEqual({ nome: objeto, prefixo });
  });

  it('⚠️ NEAR-MISS: only ONE segment after media/ is "directly at media"', () => {
    expect(objetoDaUrl(url('media/a')).prefixo).toBe(OBJETO_MEDIA_DIRETO);
    expect(objetoDaUrl(url('media/a/b')).prefixo).toBe('media/a');
    expect(objetoDaUrl(url('medias/a')).prefixo).toBe('medias');
    expect(objetoDaUrl(url('x/media/a')).prefixo).toBe('x');
  });

  it('never carries the token', () => {
    expect(JSON.stringify(objetoDaUrl(url('media/chat/abc')))).not.toContain('tok-de-teste');
  });

  it.each([
    [null, OBJETO_SEM_URL],
    [undefined, OBJETO_SEM_URL],
    ['', OBJETO_SEM_URL],
    [3, OBJETO_SEM_URL],
    ['https://cdn.exemplo.invalid/a.jpg', OBJETO_NAO_STORAGE],
    ['nao-e-uma-url', OBJETO_NAO_STORAGE],
  ])('%j → %s, no name', (valor, prefixo) => {
    expect(objetoDaUrl(valor)).toEqual({ nome: null, prefixo });
  });
});

describe('Censo', () => {
  it('counts verdicts, the shape table, both gates lists and the media/ objects', () => {
    const censo = new Censo();
    const somar = (id: string, data: Record<string, unknown>, r: Referencias) =>
      censo.somar(id, data, decidirArquivo(id, data, r));

    somar('wa_1', { filepath: 'whatsapp/c', url: url('whatsapp/c/1') }, refs());
    somar('wa_2', { filepath: 'whatsapp/c', url: url('whatsapp/c/2') }, refs());
    // G-a: recognised by the classifier and named by a product.
    somar(H('b'), { filepath: 'whatsapp/c/v', url: url('media/whatsapp/c/v/b') }, refs([H('b')]));
    somar(H('c'), { filepath: 'chat', url: url('media/chat/c') }, refs([], [H('c')]));
    // To be stamped, with the object directly at media/.
    somar(H('d'), { filepath: 'media', url: url('media/d') }, refs([], [H('d')]));
    // NEAR-MISS for the media/ count: same object position, but stays catalogue content.
    somar(H('e'), { filepath: 'media', url: url('media/e') }, refs([H('e')], [H('e')]));
    somar(H('f'), { filepath: 'media', url: url('media/f') }, refs());
    somar(H('1'), { url: null }, refs());
    somar(H('2'), { filepath: 'media', acesso: 'mensagem', url: url('media/h') }, refs([H('2')]));

    const r = censo.relatorio();
    expect(r.arquivos).toBe(9);
    expect(r.porClasse).toEqual({
      'ja-marcado': 1,
      'restrito-por-regra': 3,
      produto: 0,
      compartilhado: 1,
      'produto-por-forma': 0,
      marcar: 2,
      'sem-referencia': 2,
    });
    expect(r.gateA).toEqual([H('b')]);
    expect(r.marcadosDeProduto).toEqual([H('2')]);
    expect(r.l1Marcar).toBe(2);
    expect(r.l2Compartilhado).toBe(1);
    expect(r.l3SemReferenciaPorPasta).toEqual({ [PASTA_AUSENTE]: 1, media: 1 });
    // d (marcar) and the stamped one (ja-marcado); e and f sit there too and are not restricted.
    expect(r.restritosEmMediaDireto).toBe(2);
    expect(r.formas).toEqual([
      { forma: FORMA_ID.hex128, pasta: 'media', objeto: OBJETO_MEDIA_DIRETO, n: 4 },
      { forma: FORMA_ID.wa, pasta: 'whatsapp', objeto: 'whatsapp', n: 2 },
      { forma: FORMA_ID.hex128, pasta: PASTA_AUSENTE, objeto: OBJETO_SEM_URL, n: 1 },
      { forma: FORMA_ID.hex128, pasta: 'chat', objeto: 'media/chat', n: 1 },
      { forma: FORMA_ID.hex128, pasta: 'whatsapp', objeto: 'media/whatsapp', n: 1 },
    ]);
    expect(r.formas.reduce((s, f) => s + f.n, 0)).toBe(r.arquivos);
  });

  it('an empty walk reports zeros', () => {
    const r = new Censo().relatorio();
    expect(r).toMatchObject({ arquivos: 0, gateA: [], formas: [], l1Marcar: 0 });
    expect(r.idsDeMensagemNaoReconhecidos).toEqual({
      aMarcar: 0,
      semCarimbo: 0,
      semCarimboPorClasse: {},
    });
  });

  it('counts the message-shaped ids the classifier does not recognise, by verdict', () => {
    const censo = new Censo();
    const somar = (id: string, data: Record<string, unknown>, r: Referencias) =>
      censo.somar(id, data, decidirArquivo(id, data, r));
    const C = (letra: string) => `chat_${H(letra)}`;

    // Counted: a message names it → the stamp list.
    somar('wa_a', { filepath: 'media' }, refs([], ['wa_a']));
    somar(C('a'), { filepath: 'chat/x' }, refs([], [C('a')]));
    // Counted: nobody names it, a product names it, a product AND a message, a product folder.
    somar('wa_b', { filepath: 'media' }, refs());
    somar(C('b'), {}, refs());
    somar('wa_c', { filepath: 'media' }, refs(['wa_c']));
    somar('wa_d', { filepath: 'media' }, refs(['wa_d'], ['wa_d']));
    somar(C('c'), { filepath: 'produtos/chat/originals' }, refs());
    // ⚠️ NEAR-MISSES, each one step away from a counted row.
    somar('wa_e', { filepath: 'whatsapp/c' }, refs([], ['wa_e'])); // the folder confirms it
    somar(C('d'), { filepath: 'chat' }, refs()); // the folder confirms it
    somar('wa_f', { filepath: 'media', acesso: 'mensagem' }, refs()); // stamped
    somar(H('e'), { filepath: 'media' }, refs([], [H('e')])); // to be stamped, not the id shape
    somar(`chat_${H('f').slice(1)}`, { filepath: 'media' }, refs()); // one hex short
    somar('xwa_g', { filepath: 'media' }, refs()); // not the id shape

    const r = censo.relatorio();
    expect(r.idsDeMensagemNaoReconhecidos).toEqual({
      aMarcar: 2,
      semCarimbo: 5,
      semCarimboPorClasse: {
        'sem-referencia': 2,
        compartilhado: 1,
        produto: 1,
        'produto-por-forma': 1,
      },
    });
    // The split is over verdicts that already exist: nothing is counted twice.
    expect(r.l1Marcar).toBe(3);
    expect(r.arquivos).toBe(13);
  });

  it('a stamped record leaves the count: the second pass reports what stays', () => {
    const referencias = refs([], ['wa_a']);
    const antes = new Censo();
    const cru = { filepath: 'media' };
    antes.somar('wa_a', cru, decidirArquivo('wa_a', cru, referencias));
    expect(antes.relatorio().idsDeMensagemNaoReconhecidos.aMarcar).toBe(1);

    const depois = new Censo();
    const carimbado = { ...cru, ...patchDeCarimbo() };
    depois.somar('wa_a', carimbado, decidirArquivo('wa_a', carimbado, referencias));
    expect(depois.relatorio().idsDeMensagemNaoReconhecidos).toEqual({
      aMarcar: 0,
      semCarimbo: 0,
      semCarimboPorClasse: {},
    });
  });
});

describe('lerCarimbosDoLog (--revert)', () => {
  const linha = (o: Record<string, unknown>) => JSON.stringify(o);
  const carimbo = (id: string) =>
    linha({ kind: 'change', path: `arquivos/${id}`, field: 'acesso', from: null, to: 'mensagem' });

  it('lists the documents a run stamped, in order, once each', () => {
    const texto = [carimbo('a1'), carimbo('b2'), carimbo('a1'), ''].join('\n');
    expect(lerCarimbosDoLog(texto)).toEqual({
      ids: ['a1', 'b2'],
      projetos: [],
      linhasIlegiveis: 0,
      abortado: false,
    });
  });

  const projeto = (valor: unknown, outro: Record<string, unknown> = {}) =>
    linha({ kind: 'skip', ...LINHA_DE_PROJETO, value: valor, ...outro });

  it('reads the project the log was written for, once', () => {
    const texto = [projeto('projeto-a'), carimbo('a1'), projeto('projeto-a')].join('\n');
    expect(lerCarimbosDoLog(texto)).toMatchObject({ ids: ['a1'], projetos: ['projeto-a'] });
    // Two logs glued together keep both names, verbatim.
    expect(
      lerCarimbosDoLog([projeto('projeto-a'), projeto('projeto-a-staging')].join('\n')).projetos,
    ).toEqual(['projeto-a', 'projeto-a-staging']);
  });

  it.each([
    ['another reason on the same path', projeto('projeto-a', { reason: 'resumo' })],
    ['another field', projeto('projeto-a', { field: 'resumo' })],
    ['another path', projeto('projeto-a', { path: '(relatorio)' })],
    ['a change row', projeto('projeto-a', { kind: 'change' })],
    ['an empty value', projeto('')],
    ['a value that is not a text', projeto({ id: 'projeto-a' })],
    ['no value', projeto(undefined)],
  ])('⚠️ NEAR-MISS: %s is not a project row', (_caso, texto) => {
    expect(lerCarimbosDoLog(texto).projetos).toEqual([]);
  });

  it.each([
    ['a skip', { kind: 'skip', path: 'arquivos/a1', field: 'acesso', value: null, reason: 'x' }],
    ['another field', { kind: 'change', path: 'arquivos/a1', field: 'url', to: 'mensagem' }],
    ['another value', { kind: 'change', path: 'arquivos/a1', field: 'acesso', to: 'Mensagem' }],
    ["a revert run's own line", { kind: 'change', path: 'arquivos/a1', field: 'acesso', to: null }],
    ['another collection', { kind: 'change', path: 'outra/a1', field: 'acesso', to: 'mensagem' }],
    [
      'a nested document',
      { kind: 'change', path: 'arquivos/a1/sub/x', field: 'acesso', to: 'mensagem' },
    ],
    ['a path that is not a string', { kind: 'change', path: 7, field: 'acesso', to: 'mensagem' }],
    ['the report row', { kind: 'skip', path: '(relatorio)', field: 'resumo', reason: 'resumo' }],
  ])('⚠️ NEAR-MISS: %s names nothing to undo', (_caso, registro) => {
    expect(lerCarimbosDoLog(linha(registro)).ids).toEqual([]);
  });

  it('counts a line cut short and flags an aborted run, keeping the stamps that landed', () => {
    const texto = [
      carimbo('a1'),
      linha({ kind: 'aborted', committedWrites: 1 }),
      '{"kind":"change","path":"arquivos/b',
      '7',
      'null',
    ].join('\n');
    expect(lerCarimbosDoLog(texto)).toEqual({
      ids: ['a1'],
      projetos: [],
      linhasIlegiveis: 1,
      abortado: true,
    });
  });
});

describe('projetoDoLogDiverge', () => {
  it('a log written for the same project, or naming none, may be reverted there', () => {
    expect(projetoDoLogDiverge(['projeto-a'], 'projeto-a')).toBeNull();
    expect(projetoDoLogDiverge([], 'projeto-a')).toBeNull();
  });

  it.each([
    ['a copy of it', ['projeto-a-staging']],
    ['another case', ['Projeto-a']],
    ['padding', ['projeto-a ']],
    ['a prefix', ['projeto']],
    ['two projects, one of them the target', ['projeto-a', 'projeto-b']],
  ])('⚠️ NEAR-MISS: %s is another project — the id is never folded', (_caso, projetos) => {
    expect(projetoDoLogDiverge(projetos, 'projeto-a')).toEqual(projetos);
  });
});

describe('decidirReversao', () => {
  it('removes the stamp only where it still is', () => {
    expect(decidirReversao({ acesso: 'mensagem' })).toBe(REVERSAO.remover);
    expect(decidirReversao({ acesso: 'mensagem', filepath: 'chat' })).toBe(REVERSAO.remover);
  });

  it.each([
    {},
    { acesso: null },
    { acesso: 'Mensagem' },
    { acesso: true },
    { filepath: 'mensagem' },
  ])('⚠️ NEAR-MISS: %j carries no stamp', (data) =>
    expect(decidirReversao(data)).toBe(REVERSAO.semCarimbo),
  );

  it('a missing document is never recreated', () => {
    expect(decidirReversao(null)).toBe(REVERSAO.ausente);
  });
});
