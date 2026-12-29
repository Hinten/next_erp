import { describe, expect, it } from 'vitest';
import {
  ARQUIVO_ACESSO,
  ARQUIVO_ACESSO_CAMPOS_LIDOS,
  ARQUIVO_ACESSO_FIELD,
  ARQUIVO_ACESSO_VALUES,
  ARQUIVO_ID_DE_MENSAGEM_PADROES,
  ARQUIVO_PASTA_DE_MENSAGEM_PADRAO,
  ARQUIVO_PASTA_EXATA_QUE_CONFIRMA_ID,
  ARQUIVO_PASTA_QUE_CONFIRMA_ID_PADRAO,
  ARQUIVO_RAIZES_DE_MENSAGEM,
  arquivoDeMensagem,
  arquivoIdDeMensagem,
  arquivoPastaConfirmaIdDeMensagem,
  arquivoPastaDeMensagem,
  type ArquivoDadosDeAcesso,
} from './arquivoAcesso';
import {
  chatArquivoId,
  chatMediaPath,
  derivativeArquivoId,
  MERCADO_LIVRE_STORAGE_ROOT,
  productArquivoId,
  STORAGE_ROOT,
  whatsappArquivoId,
  whatsappMediaPath,
} from './storagePaths';

/** Invented values only: a 128-hex stand-in for a content hash, and a 64-hex one. */
const HASH = 'ab'.repeat(64);
const HASH_64 = 'cd'.repeat(32);
const PRODUTO = 'produtoX1';

/** The folder a writer stores: the object path up to its last `/`. */
const pastaDe = (caminho: string): string => caminho.slice(0, caminho.lastIndexOf('/'));

type Caso = readonly [rotulo: string, id: string, data: ArquivoDadosDeAcesso | null];

/** Every row here MUST classify as the media of a message. */
const DE_MENSAGEM: readonly Caso[] = [
  ['a wa_ id whose document is missing', 'wa_x', null],
  ['a wa_ id under whatsapp/<conta>', 'wa_x', { filepath: 'whatsapp/c' }],
  ['a wa_ id confirmed by the folder chat', 'wa_x', { filepath: 'chat' }],
  ['a chat_<128 hex> id whose document is missing', `chat_${HASH}`, null],
  ['a chat_<128 hex> id in the folder chat', `chat_${HASH}`, { filepath: 'chat' }],
  ['any id under whatsapp/<conta>', HASH, { filepath: 'whatsapp/c' }],
  ['any id under whatsapp/<conta>/<conversa>', HASH, { filepath: 'whatsapp/c/conv' }],
  ['any id at the bare root whatsapp', HASH, { filepath: 'whatsapp' }],
  ['any id under mercado-livre/…', HASH_64, { filepath: 'mercado-livre/c/packs/1' }],
  ['any id at the bare root mercado-livre', HASH_64, { filepath: 'mercado-livre' }],
  ['a product-shaped id under whatsapp/…', `${PRODUTO}_${HASH}`, { filepath: 'whatsapp/c' }],
  ['any id stamped acesso: mensagem', HASH, { filepath: 'media', acesso: 'mensagem' }],
  ['a stamped record with no folder', HASH, { acesso: 'mensagem' }],
  ['a stamped record in a product folder', HASH, { filepath: 'produtos', acesso: 'mensagem' }],
];

/** Every row here MUST stay catalogue content — the near-misses of the table above. */
const NAO_DE_MENSAGEM: readonly Caso[] = [
  ['a product original', `${PRODUTO}_${HASH}`, { filepath: `produtos/${PRODUTO}/originals` }],
  [
    'a product derivative',
    `${PRODUTO}_${HASH}_200`,
    { filepath: `produtos/${PRODUTO}/derivatives` },
  ],
  ['a product original whose document is missing', `${PRODUTO}_${HASH}`, null],
  ['a product derivative whose document is missing', `${PRODUTO}_${HASH}_200`, null],
  ['a bare hash whose document is missing', HASH, null],
  ['a bare hash in the folder media', HASH, { filepath: 'media' }],
  ['a bare hash in the folder chat (the folder alone decides nothing)', HASH, { filepath: 'chat' }],
  ['a bare hash in the folder produtos', HASH, { filepath: 'produtos' }],
  ['a bare hash with no folder', HASH, {}],
  ['a bare hash with a null folder', HASH, { filepath: null }],
  ['a lookalike root whatsappx', HASH, { filepath: 'whatsappx/1' }],
  ['a lookalike root mercado-livres', HASH_64, { filepath: 'mercado-livres/x' }],
  ['a root that only contains whatsapp', HASH, { filepath: 'produtos/whatsapp/originals' }],
  ['a root with a leading slash', HASH, { filepath: '/whatsapp/c' }],
  ['an upper-case root', HASH, { filepath: 'WhatsApp/c' }],
  ['the folder chat with a child', HASH, { filepath: 'chat/x' }],
  ['a chat_ id one hex short, missing', `chat_${HASH.slice(1)}`, null],
  ['a chat_ id one hex short, in chat', `chat_${HASH.slice(1)}`, { filepath: 'chat' }],
  ['a chat_ id one hex long, missing', `chat_${HASH}a`, null],
  ['a chat_ id with upper-case hex, missing', `chat_${HASH.toUpperCase()}`, null],
  ['a chat_ id with a non-hex character, missing', `chat_${HASH.slice(1)}g`, null],
  ['an id that only ends in chat_<hash>, missing', `xchat_${HASH}`, null],
  ['an id that only ends in chat_<hash>, in chat', `xchat_${HASH}`, { filepath: 'chat' }],
  ['an id that only contains wa_, missing', 'xwa_1', null],
  ['an upper-case WA_ id, missing', 'WA_1', null],
  ['the id wa with no underscore, missing', 'wa', null],
  ['a photo of an owner whose id is chat', `chat_${HASH}`, { filepath: 'produtos/chat/originals' }],
  ['a photo of an owner whose id is wa', `wa_${HASH}`, { filepath: 'produtos/wa/originals' }],
  ['a chat-shaped id stored with no folder', `chat_${HASH}`, {}],
  ['a chat-shaped id stored in the folder media', `chat_${HASH}`, { filepath: 'media' }],
  ['a wa_ id stored in a lookalike folder', 'wa_x', { filepath: 'chats' }],
  ['a stamp with another case', HASH, { filepath: 'media', acesso: 'Mensagem' }],
  ['a stamp that is not a string', HASH, { filepath: 'media', acesso: true }],
  ['a stamp with padding', HASH, { filepath: 'media', acesso: 'mensagem ' }],
  ['a null stamp', HASH, { filepath: 'media', acesso: null }],
  ['a folder that is not a string', HASH, { filepath: ['whatsapp/c'] }],
  ['a numeric folder', 'wa_x', { filepath: 7 }],
];

describe('arquivoDeMensagem', () => {
  it.each(DE_MENSAGEM)('classifies %s as message media', (_rotulo, id, data) => {
    expect(arquivoDeMensagem(id, data)).toBe(true);
  });

  it.each(NAO_DE_MENSAGEM)('⚠️ NEAR-MISS: leaves %s as catalogue content', (_rotulo, id, data) => {
    expect(arquivoDeMensagem(id, data)).toBe(false);
  });

  it('reads nothing but the folder and the stamp', () => {
    // A product record carrying every OTHER field a chat record has stays catalogue content.
    const data = {
      filepath: `produtos/${PRODUTO}/originals`,
      filename: 'whatsapp',
      url: 'https://exemplo.invalid/whatsapp/c/x',
      filetype: 'mensagem',
      origem: 'chat',
    };
    expect(arquivoDeMensagem(`${PRODUTO}_${HASH}`, data)).toBe(false);
    expect([...ARQUIVO_ACESSO_CAMPOS_LIDOS]).toEqual(['filepath', ARQUIVO_ACESSO_FIELD]);
  });

  it('is total: an undefined document reads as a missing one', () => {
    const ausente = undefined as unknown as null;
    expect(arquivoDeMensagem('wa_x', ausente)).toBe(true);
    expect(arquivoDeMensagem(HASH, ausente)).toBe(false);
  });
});

describe('what the app writes', () => {
  it('an inbound WhatsApp file is message media, by id and by folder', () => {
    const id = whatsappArquivoId('1234567890');
    const filepath = pastaDe(whatsappMediaPath('contaA', '1234567890'));
    expect(filepath).toBe('whatsapp/contaA');
    expect(arquivoDeMensagem(id, null)).toBe(true);
    expect(arquivoDeMensagem(id, { filepath })).toBe(true);
    expect(arquivoDeMensagem(HASH, { filepath })).toBe(true);
  });

  it('a composer upload is message media by id, confirmed by its folder', () => {
    const id = chatArquivoId(HASH);
    const filepath = pastaDe(chatMediaPath(HASH, 'png'));
    expect(filepath).toBe(ARQUIVO_PASTA_EXATA_QUE_CONFIRMA_ID);
    expect(arquivoDeMensagem(id, null)).toBe(true);
    expect(arquivoDeMensagem(id, { filepath })).toBe(true);
  });

  it('a Mercado Livre attachment is message media by folder', () => {
    for (const filepath of [
      `${MERCADO_LIVRE_STORAGE_ROOT}/contaA/packs/2000001`,
      `${MERCADO_LIVRE_STORAGE_ROOT}/contaA/claims/5000001`,
    ]) {
      expect(arquivoDeMensagem(HASH_64, { filepath })).toBe(true);
    }
    // ⚠️ NEAR-MISS: the id carries nothing, so the same id elsewhere stays open.
    expect(arquivoDeMensagem(HASH_64, null)).toBe(false);
    expect(arquivoDeMensagem(HASH_64, { filepath: 'media' })).toBe(false);
  });

  it('⚠️ NEAR-MISS: product and size-chart media stay catalogue content', () => {
    const original = productArquivoId(PRODUTO, HASH);
    for (const [id, filepath] of [
      [original, `${STORAGE_ROOT.produtos}/${PRODUTO}/originals`],
      [original, `${STORAGE_ROOT.produtos}/${PRODUTO}/videos`],
      [original, `${STORAGE_ROOT.produtos}/${PRODUTO}/anexos`],
      [
        derivativeArquivoId(PRODUTO, HASH, '400'),
        `${STORAGE_ROOT.produtos}/${PRODUTO}/derivatives`,
      ],
      [original, `${STORAGE_ROOT.tabMedi}/${PRODUTO}/originals`],
      [
        derivativeArquivoId(PRODUTO, HASH, 'jpeg'),
        `${STORAGE_ROOT.tabMedi}/${PRODUTO}/derivatives`,
      ],
    ] as const) {
      expect(arquivoDeMensagem(id, { filepath })).toBe(false);
      expect(arquivoDeMensagem(id, null)).toBe(false);
    }
  });
});

describe('arquivoIdDeMensagem', () => {
  it.each(['wa_x', 'wa_', 'wa_1234567890', `wa_${HASH}`, `chat_${HASH}`])(
    '%s has the shape of a message-media id',
    (id) => expect(arquivoIdDeMensagem(id)).toBe(true),
  );

  it.each([
    'wa',
    'WA_x',
    'xwa_x',
    ' wa_x',
    'chat_',
    `chat_${HASH.slice(1)}`,
    `chat_${HASH}0`,
    `chat_${HASH.toUpperCase()}`,
    `Chat_${HASH}`,
    `xchat_${HASH}`,
    `${PRODUTO}_${HASH}`,
    HASH,
    HASH_64,
    '',
  ])('⚠️ NEAR-MISS: %s does not', (id) => expect(arquivoIdDeMensagem(id)).toBe(false));
});

describe('arquivoPastaDeMensagem / arquivoPastaConfirmaIdDeMensagem', () => {
  it.each([
    ['whatsapp', true, true],
    ['whatsapp/c', true, true],
    ['whatsapp/c/conv', true, true],
    ['mercado-livre', true, false],
    ['mercado-livre/c/claims/1', true, false],
    ['chat', false, true],
    // ⚠️ NEAR-MISSES
    ['chat/x', false, false],
    ['chats', false, false],
    ['whatsappx', false, false],
    ['whatsappx/1', false, false],
    ['mercado-livres/x', false, false],
    ['mercado_livre/x', false, false],
    ['produtos/whatsapp/originals', false, false],
    ['media/whatsapp', false, false],
    ['/whatsapp', false, false],
    ['whatsapp ', false, false],
    ['', false, false],
  ])('%j → root %s, confirms an id %s', (filepath, raiz, confirma) => {
    expect(arquivoPastaDeMensagem(filepath)).toBe(raiz);
    expect(arquivoPastaConfirmaIdDeMensagem(filepath)).toBe(confirma);
  });

  it.each([null, undefined, 0, true, {}, ['whatsapp']])(
    '⚠️ NEAR-MISS: a non-string folder (%j) is neither',
    (filepath) => {
      expect(arquivoPastaDeMensagem(filepath)).toBe(false);
      expect(arquivoPastaConfirmaIdDeMensagem(filepath)).toBe(false);
    },
  );
});

describe('the constants a non-TypeScript surface prints', () => {
  it('are the exact sources the functions compile', () => {
    expect([...ARQUIVO_ID_DE_MENSAGEM_PADROES]).toEqual(['^wa_.*$', '^chat_[0-9a-f]{128}$']);
    expect([...ARQUIVO_RAIZES_DE_MENSAGEM]).toEqual(['whatsapp', 'mercado-livre']);
    expect(ARQUIVO_PASTA_DE_MENSAGEM_PADRAO).toBe('^(whatsapp|mercado-livre)(/.*)?$');
    expect(ARQUIVO_PASTA_EXATA_QUE_CONFIRMA_ID).toBe('chat');
    expect(ARQUIVO_PASTA_QUE_CONFIRMA_ID_PADRAO).toBe('^whatsapp(/.*)?$');
  });

  it('re-deriving the verdict from the constants agrees with the function on every row', () => {
    // The same composition a ruleset prints, built from the exported sources alone.
    const ids = ARQUIVO_ID_DE_MENSAGEM_PADROES.map((fonte) => new RegExp(fonte));
    const pasta = new RegExp(ARQUIVO_PASTA_DE_MENSAGEM_PADRAO);
    const confirma = new RegExp(ARQUIVO_PASTA_QUE_CONFIRMA_ID_PADRAO);
    const derivado = (id: string, data: ArquivoDadosDeAcesso | null): boolean => {
      const idDeMensagem = ids.some((r) => r.test(id));
      const fp = data === null ? null : data.filepath;
      const texto = typeof fp === 'string' ? fp : null;
      const pastaConfirma =
        texto !== null && (texto === ARQUIVO_PASTA_EXATA_QUE_CONFIRMA_ID || confirma.test(texto));
      return (
        (idDeMensagem && (data === null || pastaConfirma)) ||
        (data !== null &&
          (data.acesso === ARQUIVO_ACESSO.mensagem || (texto !== null && pasta.test(texto))))
      );
    };
    for (const [rotulo, id, data] of [...DE_MENSAGEM, ...NAO_DE_MENSAGEM]) {
      expect(derivado(id, data), rotulo).toBe(arquivoDeMensagem(id, data));
    }
  });

  it('the stamp has one value, named', () => {
    expect([...ARQUIVO_ACESSO_VALUES]).toEqual(['mensagem']);
    expect(ARQUIVO_ACESSO).toEqual({ mensagem: 'mensagem' });
    expect(ARQUIVO_ACESSO_FIELD).toBe('acesso');
  });
});
