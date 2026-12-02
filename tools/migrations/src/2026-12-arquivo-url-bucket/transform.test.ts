import { firebaseDownloadUrl } from '@delfrance/schemas';
import { describe, expect, it, vi } from 'vitest';
import {
  isNotFound,
  isPreconditionFailed,
  type ObjetoStorage,
  parseUrlStorage,
  PLAN_FIELDS,
  planArquivoUrl,
  semToken,
  SKIP_REASON,
  tokensDe,
} from './transform';

/** Fixture names only — never the real legacy or production buckets. */
const LEGADO = 'legado-teste.appspot.com';
const ALVO = 'destino-teste.firebasestorage.app';

const NOME_200 = 'media/resize200px/aa11bb22.jpg';
const NOME_ORIGINAL = 'media/produtos/cc33dd44';
const TOKEN = '11111111-2222-4333-8444-555555555555';
const NOVO = '99999999-8888-4777-8666-555555555555';

const enc = (nome: string) => encodeURIComponent(nome);

/** The three legacy shapes measured on the rehearsal copy — none has a token. */
const LEGADO_V0 = (nome: string) =>
  `https://firebasestorage.googleapis.com/v0/b/${LEGADO}/o/${enc(nome)}?alt=media`;
const LEGADO_MEDIALINK = (nome: string) =>
  `https://storage.googleapis.com/download/storage/v1/b/${LEGADO}/o/${enc(nome)}?alt=media`;
const LEGADO_MEDIALINK_ANTIGO = (nome: string) =>
  `https://www.googleapis.com/storage/v1/b/${LEGADO}/o/${enc(nome)}?alt=media`;

const objeto = (tokens: string[] = [TOKEN]): ObjetoStorage => ({ tokens, metageneration: '1' });

function plan(url: unknown, objetos: Map<string, ObjetoStorage>, novoToken = () => NOVO) {
  return planArquivoUrl({ data: { url }, targetBucket: ALVO, objetos, novoToken });
}

describe('planArquivoUrl — the three legacy shapes', () => {
  it.each([
    ['firebasestorage /v0 (Flutter getDownloadURL, token dropped)', LEGADO_V0],
    ['storage.googleapis.com mediaLink', LEGADO_MEDIALINK],
    ['www.googleapis.com mediaLink', LEGADO_MEDIALINK_ANTIGO],
  ])('%s → the exact firebaseDownloadUrl on the target bucket', (_, forma) => {
    const objetos = new Map([[NOME_200, objeto()]]);
    expect(plan(forma(NOME_200), objetos)).toEqual({
      action: 'change',
      from: forma(NOME_200),
      to: firebaseDownloadUrl(ALVO, NOME_200, TOKEN),
      objectName: NOME_200,
      mint: null,
    });
  });

  it('the target is byte-identical to what this app writes for a new upload', () => {
    const objetos = new Map([[NOME_ORIGINAL, objeto()]]);
    const r = plan(LEGADO_V0(NOME_ORIGINAL), objetos);
    expect(r.action === 'change' && r.to).toBe(
      `https://firebasestorage.googleapis.com/v0/b/${ALVO}/o/media%2Fprodutos%2Fcc33dd44` +
        `?alt=media&token=${TOKEN}`,
    );
  });

  it('an object name with spaces, accents and slashes round-trips through decode + encode', () => {
    const nome = 'media/anexos/produtos/p1/Mãe - Coração Old School.pdf';
    const objetos = new Map([[nome, objeto()]]);
    const r = plan(LEGADO_V0(nome), objetos);
    expect(r).toMatchObject({ action: 'change', objectName: nome });
    expect(r.action === 'change' && r.to).toBe(firebaseDownloadUrl(ALVO, nome, TOKEN));
  });
});

describe('planArquivoUrl — minting a token', () => {
  it('an object WITHOUT a token gets one minted, and the URL carries that token', () => {
    const novoToken = vi.fn(() => NOVO);
    const objetos = new Map([[NOME_200, objeto([])]]);
    expect(plan(LEGADO_MEDIALINK(NOME_200), objetos, novoToken)).toEqual({
      action: 'change',
      from: LEGADO_MEDIALINK(NOME_200),
      to: firebaseDownloadUrl(ALVO, NOME_200, NOVO),
      objectName: NOME_200,
      mint: NOVO,
    });
    expect(novoToken).toHaveBeenCalledTimes(1);
  });

  it('near-miss: an object that HAS a token is never re-minted — its first token is reused', () => {
    const novoToken = vi.fn(() => NOVO);
    const objetos = new Map([[NOME_200, objeto([TOKEN, 'segundo'])]]);
    const r = plan(LEGADO_V0(NOME_200), objetos, novoToken);
    expect(r).toMatchObject({ action: 'change', mint: null });
    expect(r.action === 'change' && r.to).toBe(firebaseDownloadUrl(ALVO, NOME_200, TOKEN));
    expect(novoToken).not.toHaveBeenCalled();
  });
});

describe('planArquivoUrl — idempotence', () => {
  it('a second run over the URL it just wrote is ja-migrado', () => {
    const objetos = new Map([[NOME_200, objeto()]]);
    const primeiro = plan(LEGADO_V0(NOME_200), objetos);
    if (primeiro.action !== 'change') throw new Error('expected a change');
    expect(plan(primeiro.to, objetos)).toEqual({
      action: 'skip',
      reason: SKIP_REASON.jaMigrado,
      value: primeiro.to,
    });
  });

  it('after a mint lands, the re-run sees the minted token and skips', () => {
    const objetos = new Map([[NOME_200, objeto([])]]);
    const primeiro = plan(LEGADO_V0(NOME_200), objetos);
    if (primeiro.action !== 'change') throw new Error('expected a change');
    // What the re-run's fresh bucket listing reports once the mint landed.
    objetos.set(NOME_200, objeto([NOVO]));
    expect(plan(primeiro.to, objetos)).toMatchObject({
      action: 'skip',
      reason: SKIP_REASON.jaMigrado,
    });
  });

  it('a URL that also honours a SECOND token of the object is ja-migrado too', () => {
    const objetos = new Map([[NOME_200, objeto([TOKEN, 'segundo'])]]);
    expect(plan(firebaseDownloadUrl(ALVO, NOME_200, 'segundo'), objetos)).toMatchObject({
      action: 'skip',
      reason: SKIP_REASON.jaMigrado,
    });
  });

  it('near-miss: the target bucket with a STALE token is rewritten, not skipped', () => {
    const objetos = new Map([[NOME_200, objeto()]]);
    const velho = firebaseDownloadUrl(ALVO, NOME_200, 'revogado');
    expect(plan(velho, objetos)).toEqual({
      action: 'change',
      from: velho,
      to: firebaseDownloadUrl(ALVO, NOME_200, TOKEN),
      objectName: NOME_200,
      mint: null,
    });
  });

  it('near-miss: a valid token on the LEGACY bucket is still rewritten', () => {
    const objetos = new Map([[NOME_200, objeto()]]);
    const r = plan(`${LEGADO_V0(NOME_200)}&token=${TOKEN}`, objetos);
    expect(r.action === 'change' && r.to).toBe(firebaseDownloadUrl(ALVO, NOME_200, TOKEN));
  });
});

describe('planArquivoUrl — documents left untouched', () => {
  const objetos = new Map([[NOME_200, objeto()]]);

  it.each([null, undefined, '', '   ', 42])('url %j is sem-url', (url) => {
    expect(plan(url, objetos)).toEqual({
      action: 'skip',
      reason: SKIP_REASON.semUrl,
      value: url ?? null,
    });
  });

  it.each([
    ['a marketplace picture', 'https://http2.mlstatic.com/D_NQ_NP_123-O.jpg'],
    ['plain http', `http://firebasestorage.googleapis.com/v0/b/${LEGADO}/o/${enc(NOME_200)}`],
    ['not a URL at all', 'media/resize200px/aa11bb22.jpg'],
    [
      'an UNencoded object name',
      `https://firebasestorage.googleapis.com/v0/b/${LEGADO}/o/${NOME_200}`,
    ],
    [
      'a malformed percent sequence',
      `https://firebasestorage.googleapis.com/v0/b/${LEGADO}/o/%E0%A4%A`,
    ],
    ['a public-URL shape', `https://storage.googleapis.com/${LEGADO}/${NOME_200}`],
  ])('%s is nao-storage, kept verbatim', (_, url) => {
    expect(plan(url, objetos)).toEqual({
      action: 'skip',
      reason: SKIP_REASON.naoStorage,
      value: url,
    });
  });

  it('an object missing from the target bucket is objeto-ausente — never pointed at nothing', () => {
    const url = LEGADO_V0('media/produtos/nunca-copiado');
    expect(plan(url, objetos)).toEqual({
      action: 'skip',
      reason: SKIP_REASON.objetoAusente,
      value: url,
    });
  });
});

describe('PLAN_FIELDS', () => {
  it('lists every field the plan reads, and nothing more', () => {
    const lidos = new Set<string>();
    const espiao = new Proxy({ url: LEGADO_V0(NOME_200), outro: 1 } as Record<string, unknown>, {
      get(alvo, chave) {
        if (typeof chave === 'string') lidos.add(chave);
        return Reflect.get(alvo, chave);
      },
      has(alvo, chave) {
        if (typeof chave === 'string') lidos.add(chave);
        return Reflect.has(alvo, chave);
      },
    });
    planArquivoUrl({
      data: espiao,
      targetBucket: ALVO,
      objetos: new Map([[NOME_200, objeto([])]]),
      novoToken: () => NOVO,
    });
    expect([...lidos].sort()).toEqual([...PLAN_FIELDS].sort());
  });
});

describe('parseUrlStorage', () => {
  it('returns bucket, decoded name and token', () => {
    expect(parseUrlStorage(firebaseDownloadUrl(ALVO, NOME_200, TOKEN))).toEqual({
      host: 'firebasestorage.googleapis.com',
      bucket: ALVO,
      objectName: NOME_200,
      token: TOKEN,
    });
    expect(parseUrlStorage(LEGADO_MEDIALINK(NOME_200))?.token).toBeNull();
  });
});

describe('tokensDe', () => {
  it('splits the comma-separated metadata value, trimming blanks', () => {
    expect(tokensDe(`${TOKEN}, segundo,,`)).toEqual([TOKEN, 'segundo']);
    expect(tokensDe(TOKEN)).toEqual([TOKEN]);
  });

  it.each([undefined, null, '', 7])('%j has no token', (valor) => {
    expect(tokensDe(valor)).toEqual([]);
  });
});

describe('semToken', () => {
  it('redacts the token, keeping the object name an audit needs', () => {
    expect(semToken(firebaseDownloadUrl(ALVO, NOME_200, TOKEN))).toBe(
      `https://firebasestorage.googleapis.com/v0/b/${ALVO}/o/${enc(NOME_200)}?alt=media&token=<token>`,
    );
  });

  it('leaves a token-less URL as it is', () => {
    expect(semToken(LEGADO_V0(NOME_200))).toBe(LEGADO_V0(NOME_200));
  });
});

describe('error predicates (rule 6: numeric codes only)', () => {
  it('isNotFound is gRPC 5 and nothing else', () => {
    expect(isNotFound({ code: 5 })).toBe(true);
    expect(isNotFound({ code: '5' })).toBe(false);
    expect(isNotFound({ code: 412 })).toBe(false);
    expect(isNotFound(null)).toBe(false);
  });

  it('isPreconditionFailed is HTTP 412 and nothing else', () => {
    expect(isPreconditionFailed({ code: 412 })).toBe(true);
    expect(isPreconditionFailed({ code: '412' })).toBe(false);
    expect(isPreconditionFailed({ code: 9 })).toBe(false);
    expect(isPreconditionFailed(undefined)).toBe(false);
  });
});
