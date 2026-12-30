import { beforeEach, describe, expect, it } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  CANAL_PROBLEMA_ANUNCIO,
  EFEITO_PROBLEMA_ANUNCIO,
  SITUACAO_PROBLEMA_ANUNCIO,
  idProblemaAnuncio,
  type DocumentoLinkMl,
} from '@delfrance/schemas';

import { tratarProblemaDoLink } from './problemaDoAnuncio';

/* ------------------------------ fake Firestore ---------------------------- */

type Dados = Record<string, unknown>;

/**
 * Doc get/create/update-with-precondition plus the one group `==` query. The
 * shared row writer runs FOR REAL over it: what is under test is the row an
 * operator ends up seeing, not which function was called.
 */
class FakeDb {
  readonly docs = new Map<string, { dados: Dados; versao: number }>();
  leituras = 0;
  /** Runs once, right after the next write to `problemasAnuncio` — the race window. */
  aposEscrever: (() => void) | null = null;

  seed(path: string, dados: Dados): void {
    this.docs.set(path, { dados, versao: (this.docs.get(path)?.versao ?? 0) + 1 });
  }

  private escreveu(path: string): void {
    const gancho = this.aposEscrever;
    if (!path.startsWith('problemasAnuncio/') || gancho == null) return;
    this.aposEscrever = null;
    gancho();
  }

  collection(col: string) {
    return {
      doc: (id: string) => {
        const path = `${col}/${id}`;
        return {
          id,
          get: async () => {
            this.leituras += 1;
            const doc = this.docs.get(path);
            return { exists: doc != null, id, data: () => doc?.dados, updateTime: doc?.versao };
          },
          create: async (dados: Dados) => {
            if (this.docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 });
            this.seed(path, dados);
            this.escreveu(path);
          },
          update: async (patch: Dados, pre?: { lastUpdateTime?: number }) => {
            const doc = this.docs.get(path);
            if (doc == null) throw Object.assign(new Error('NOT_FOUND'), { code: 5 });
            if (pre?.lastUpdateTime !== undefined && pre.lastUpdateTime !== doc.versao) {
              throw Object.assign(new Error('FAILED_PRECONDITION'), { code: 9 });
            }
            this.seed(path, { ...doc.dados, ...patch });
            this.escreveu(path);
          },
        };
      },
    };
  }

  collectionGroup(nome: string) {
    return {
      where: (campo: string, _op: string, valor: unknown) => ({
        get: async () => {
          this.leituras += 1;
          return {
            docs: [...this.docs]
              .filter(([p, d]) => p.split('/').at(-2) === nome && d.dados[campo] === valor)
              .map(([p, d]) => ({
                id: p.split('/').at(-1),
                data: () => d.dados,
                ref: { parent: { parent: { id: p.split('/').at(-3) } } },
              })),
          };
        },
      }),
    };
  }
}

/* --------------------------------- fixtures ------------------------------- */

const CONTA = 'conta-A';
const PAI: DocumentoLinkMl = { origem: 'pai', produtoId: 'prod-1', linkDocId: 'link-1' };
const MEMBRO: DocumentoLinkMl = { origem: 'membro', produtoId: 'filho-1', linkDocId: 'var-1' };
const PAI_PATH = 'produtos/prod-1/produtoMercadoLivre/link-1';
const MEMBRO_PATH = 'produtos/filho-1/variacaoMercadoLivre/var-1';
const PML_REF = `documents/${PAI_PATH}`;

/** The shape ML answered for the listings that prompted this (2026-12-19). */
const GENERO = {
  nome: 'FASHION_WRONG_GENDER_WFP',
  dataCriacao: '2026-12-19T09:50:21.000-0400',
  motivo: 'Há fotos que não batem com o gênero indicado.',
  remedio: 'Corrija suas fotos',
  secoes: ['pictures'],
  evidencias: [],
};

const ativo = (over: Dados = {}): Dados => ({
  contaOuterRef: `documents/integracao/${CONTA}`,
  id: 'MLB100',
  status: 'active',
  sub_status: null,
  moderacoes: [],
  ...over,
});
const pausado = (over: Dados = {}): Dados =>
  ativo({
    status: 'under_review',
    sub_status: ['waiting_for_patch'],
    moderacoes: [GENERO],
    ...over,
  });
/** The same two states as a User-Products member link (`itemId`, no string `id`). */
const comoMembro = (link: Dados, over: Dados = {}): Dados => ({
  ...link,
  id: null,
  itemId: 'MLB201',
  produtoMercadoLivreOuterRef: PML_REF,
  ...over,
});

let db: FakeDb;
let agora: number;
const asDb = () => db as unknown as Firestore;
const deps = () => ({ nowMs: agora, logger: { info: () => undefined } });
const linha = (anuncioId = 'MLB100') =>
  db.docs.get(
    `problemasAnuncio/${idProblemaAnuncio({ canal: CANAL_PROBLEMA_ANUNCIO.mercadoLivre, contaId: CONTA, anuncioId })}`,
  )?.dados;
const totalDeLinhas = () =>
  [...db.docs.keys()].filter((k) => k.startsWith('problemasAnuncio/')).length;

beforeEach(() => {
  db = new FakeDb();
  agora = 1_766_000_000_000;
});

/** One committed write as the trigger sees it: store `after`, then handle the event. */
async function escrever(
  documento: DocumentoLinkMl,
  before: Dados | null,
  after: Dados | null,
): Promise<void> {
  const path = documento.origem === 'pai' ? PAI_PATH : MEMBRO_PATH;
  if (after == null) db.docs.delete(path);
  else db.seed(path, after);
  agora += 1000;
  await tratarProblemaDoLink(asDb, documento, before, after, deps());
}

/* ---------------------------------- tests --------------------------------- */

const { aberto, resolvido } = SITUACAO_PROBLEMA_ANUNCIO;

describe('the row over a listing’s life', () => {
  it('ML pauses it → one open row, on the produto and link the screen needs', async () => {
    await escrever(PAI, ativo(), pausado({ sku: 'SKU-1' }));
    expect(linha()).toMatchObject({
      situacao: aberto,
      efeito: EFEITO_PROBLEMA_ANUNCIO.parado,
      codigos: ['FASHION_WRONG_GENDER_WFP'],
      produtoId: 'prod-1',
      linkDocId: 'link-1',
      sku: 'SKU-1',
      detectadoEm: agora,
    });
  });

  it('it recovers → resolved; it is paused again → the SAME row reopens', async () => {
    await escrever(PAI, ativo(), pausado());
    await escrever(PAI, pausado(), ativo());
    expect(linha()?.situacao).toBe(resolvido);
    await escrever(PAI, ativo(), pausado());
    expect(linha()).toMatchObject({ situacao: aberto, detectadoEm: agora });
    expect(totalDeLinhas()).toBe(1);
  });

  it('back under ML’s own review → still open, marked as under review', async () => {
    await escrever(PAI, ativo(), pausado());
    await escrever(PAI, pausado(), pausado({ sub_status: ['held'] }));
    expect(linha()).toMatchObject({ situacao: aberto, emAnalise: true });
  });

  it('the link deleted → resolved', async () => {
    await escrever(PAI, ativo(), pausado());
    await escrever(PAI, pausado(), null);
    expect(linha()?.situacao).toBe(resolvido);
  });

  it('a link re-pointed to another listing closes one row and opens the other', async () => {
    await escrever(PAI, ativo(), pausado());
    await escrever(PAI, pausado(), pausado({ id: 'MLB999' }));
    expect(linha()?.situacao).toBe(resolvido);
    expect(linha('MLB999')?.situacao).toBe(aberto);
  });

  it('links that name no ML listing write nothing: draft, family id, legacy variation', async () => {
    await escrever(PAI, null, pausado({ id: null }));
    await escrever(PAI, null, pausado({ id: '6264141844942250' }));
    await escrever(MEMBRO, null, comoMembro(pausado(), { itemId: null }));
    expect(totalDeLinhas()).toBe(0);
  });
});

describe('User Products — each variation is its own listing', () => {
  it('one paused member opens a row on the PARENT screen, though the family reads active', async () => {
    db.seed(PAI_PATH, ativo({ id: '6264141844942250' }));
    await escrever(MEMBRO, comoMembro(ativo()), comoMembro(pausado()));
    expect(linha('MLB201')).toMatchObject({
      situacao: aberto,
      produtoId: 'prod-1',
      linkDocId: 'link-1',
    });
  });

  it('a family_id-less parent leaves member 0’s row to the member link', async () => {
    // Member 0 is still paused; the parent's folded status recovered on a sibling.
    await escrever(MEMBRO, null, comoMembro(pausado(), { itemId: 'MLB100' }));
    await escrever(PAI, pausado(), ativo());
    expect(linha()?.situacao).toBe(aberto);
    expect(totalDeLinhas()).toBe(1);
  });

  /** A re-import splits the listing the parent held into members: MLB100 is now member 0's. */
  const membro0 = () => comoMembro(ativo(), { itemId: 'MLB100' });
  it.each([
    ['now holds a family id', ativo({ id: '6264141844942250' })],
    ['has no family id and recovered', ativo()],
    ['has no family id and is still paused on a sibling', pausado({ ultimaModificacao: 9 })],
  ])('a healthy member takes over the open row of a parent that %s', async (_caso, pai) => {
    await escrever(PAI, null, pausado());
    expect(linha()?.situacao).toBe(aberto);
    // Both writes land before either event is handled, the parent's first.
    db.seed(PAI_PATH, pai);
    db.seed(MEMBRO_PATH, membro0());
    await tratarProblemaDoLink(asDb, PAI, pausado(), pai, deps());
    await tratarProblemaDoLink(asDb, MEMBRO, null, membro0(), deps());
    expect(linha()?.situacao).toBe(resolvido);
  });

  it('a member that predates its own contaOuterRef resolves the account via the parent', async () => {
    db.seed(PAI_PATH, ativo({ id: '6264141844942250' }));
    await escrever(MEMBRO, null, comoMembro(pausado(), { contaOuterRef: null }));
    expect(linha('MLB201')).toBeDefined();
  });

  it('no account anywhere → nothing written, and no throw', async () => {
    await escrever(MEMBRO, null, comoMembro(pausado(), { contaOuterRef: null }));
    expect(totalDeLinhas()).toBe(0);
  });
});

describe('races (rule 7) — the row matches the link, whoever writes last', () => {
  it('a stale "paused" event replayed after the recovery opens nothing', async () => {
    db.seed(PAI_PATH, ativo());
    await tratarProblemaDoLink(asDb, PAI, ativo(), pausado(), deps());
    expect(totalDeLinhas()).toBe(0);
  });

  it('recovered WHILE opening → the row just written is resolved', async () => {
    db.aposEscrever = () => db.seed(PAI_PATH, ativo());
    await escrever(PAI, ativo(), pausado());
    expect(linha()?.situacao).toBe(resolvido);
  });

  it('a healthy member that appears WHILE the parent opens the row → resolved', async () => {
    // The member's own event found no row yet, so only the parent can close it.
    db.aposEscrever = () => db.seed(MEMBRO_PATH, comoMembro(ativo(), { itemId: 'MLB100' }));
    await escrever(PAI, ativo(), pausado());
    expect(linha()?.situacao).toBe(resolvido);
  });

  it('a routine writeback never even asks for the database', async () => {
    let pediu = 0;
    const obter = () => {
      pediu += 1;
      return asDb();
    };
    const rotina = pausado({ ultimaModificacao: 9, errors: ['x'] });
    await tratarProblemaDoLink(obter, PAI, pausado(), rotina, deps());
    expect(pediu).toBe(0);
  });
});
