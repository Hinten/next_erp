import { beforeEach, describe, expect, it } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { CANAL_AVISO, SEVERIDADE_AVISO, TIPO_AVISO } from '@delfrance/schemas';

import {
  type DocumentoDoLink,
  MOTIVO_RESOLUCAO_MODERACAO,
  aplicarModeracaoDoLink,
  chaveAnuncioModerado,
  planModeracaoDoLink,
  tratarModeracaoDoLink,
} from './avisoModeracao';

/* ------------------------------ fake Firestore ---------------------------- */

type Dados = Record<string, unknown>;

/**
 * Doc get/create/update-with-precondition plus the one group `==` query. The
 * shared aviso writer runs FOR REAL over it: what is under test is the row an
 * operator ends up seeing, not which function was called.
 */
class FakeDb {
  readonly docs = new Map<string, { dados: Dados; versao: number }>();
  leituras = 0;
  /** Runs once, right after the next write to `avisos` — the race window. */
  aposEscreverAviso: (() => void) | null = null;

  seed(path: string, dados: Dados): void {
    this.docs.set(path, { dados, versao: (this.docs.get(path)?.versao ?? 0) + 1 });
  }

  private escreveu(path: string): void {
    const gancho = this.aposEscreverAviso;
    if (!path.startsWith('avisos/') || gancho == null) return;
    this.aposEscreverAviso = null;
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
            const novo = { ...doc.dados };
            for (const [k, v] of Object.entries(patch)) {
              novo[k] =
                v != null && typeof v === 'object' && '__inc' in v
                  ? Number(novo[k]) + Number(v.__inc)
                  : v;
            }
            this.seed(path, novo);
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
const PAI: DocumentoDoLink = { origem: 'pai', produtoId: 'prod-1', linkDocId: 'link-1' };
const MEMBRO: DocumentoDoLink = { origem: 'membro', produtoId: 'filho-1', linkDocId: 'var-1' };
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
const deps = () => ({ increment: (by: number) => ({ __inc: by }), nowMs: agora });
const aviso = (anuncio = 'MLB100') =>
  db.docs.get(`avisos/${chaveAnuncioModerado(CONTA, anuncio)}`)?.dados;
const totalDeAvisos = () => [...db.docs.keys()].filter((k) => k.startsWith('avisos/')).length;

beforeEach(() => {
  db = new FakeDb();
  agora = 1_766_000_000_000;
});

/** One committed write as the trigger sees it: store `after`, then handle the event. */
async function escrever(
  documento: DocumentoDoLink,
  before: Dados | null,
  after: Dados | null,
): Promise<void> {
  const path = documento.origem === 'pai' ? PAI_PATH : MEMBRO_PATH;
  if (after == null) db.docs.delete(path);
  else db.seed(path, after);
  agora += 1000;
  await tratarModeracaoDoLink(asDb, documento, before, after, {
    ...deps(),
    logger: { info: () => undefined, warn: () => undefined },
  });
}

/* ---------------------------------- tests --------------------------------- */

describe('planModeracaoDoLink — the free gate', () => {
  it('entering and leaving the waiting state are looked at', () => {
    expect(planModeracaoDoLink('pai', ativo(), pausado())).toHaveLength(1);
    expect(planModeracaoDoLink('pai', pausado(), ativo())).toHaveLength(1);
  });

  it('a routine writeback on a PAUSED listing is not — the 96×/day case', () => {
    expect(
      planModeracaoDoLink('pai', pausado(), pausado({ ultimaModificacao: 5, errors: ['x'] })),
    ).toEqual([]);
  });

  it('a new explanation while still paused is', () => {
    const outra = { ...GENERO, motivo: 'A foto de capa tem texto.' };
    expect(planModeracaoDoLink('pai', pausado(), pausado({ moderacoes: [outra] }))).toHaveLength(1);
  });

  it('links that name no ML listing are nothing: draft, family id, legacy variation', () => {
    expect(planModeracaoDoLink('pai', null, pausado({ id: null }))).toEqual([]);
    expect(planModeracaoDoLink('pai', null, pausado({ id: '6264141844942250' }))).toEqual([]);
    expect(planModeracaoDoLink('membro', null, comoMembro(pausado(), { itemId: null }))).toEqual(
      [],
    );
  });

  it('a link re-pointed to another listing asks about both ends', () => {
    const alvos = planModeracaoDoLink('pai', pausado(), pausado({ id: 'MLB999' }));
    expect(alvos.map((a) => a.anuncio)).toEqual(['MLB100', 'MLB999']);
  });

  it('a healthy listing created, deleted or re-pointed is nothing', () => {
    expect(planModeracaoDoLink('pai', null, ativo())).toEqual([]);
    expect(planModeracaoDoLink('pai', ativo(), null)).toEqual([]);
    expect(planModeracaoDoLink('pai', ativo(), ativo({ id: 'MLB999' }))).toEqual([]);
  });
});

describe('the aviso over a listing’s life', () => {
  it('ML pauses it → one open aviso with ML’s reason and the produto route', async () => {
    await escrever(PAI, ativo(), pausado());

    expect(aviso()).toMatchObject({
      tipo: TIPO_AVISO.anuncioComViolacao,
      severidade: SEVERIDADE_AVISO.atencao,
      canal: CANAL_AVISO.mercadoLivre,
      // No trailing full stop: the wording closes the sentence itself.
      params: { anuncio: 'MLB100', violacao: 'Há fotos que não batem com o gênero indicado' },
      motivo: 'FASHION_WRONG_GENDER_WFP',
      urlInterna: { rota: '/produtos/prod-1', campo: null },
      criadoEm: agora * 1000,
      ocorrencias: 1,
      resolvidoEm: null,
    });
  });

  it('it recovers → closed; it is paused again → the SAME row reopens as new', async () => {
    await escrever(PAI, ativo(), pausado());
    const primeira = aviso()!.criadoEm;

    await escrever(PAI, pausado(), ativo());
    expect(aviso()).toMatchObject({ resolucaoMotivo: MOTIVO_RESOLUCAO_MODERACAO.normalizado });
    expect(aviso()!.resolvidoEm).not.toBeNull();

    await escrever(PAI, ativo(), pausado());
    expect(aviso()!.resolvidoEm).toBeNull();
    expect(aviso()!.criadoEm).toBeGreaterThan(primeira as number);
    expect(totalDeAvisos()).toBe(1);
  });

  it.each([
    ['closed', { status: 'closed', sub_status: null }, MOTIVO_RESOLUCAO_MODERACAO.encerrado],
    [
      'removed for good',
      { status: 'under_review', sub_status: ['waiting_for_patch', 'forbidden'] },
      MOTIVO_RESOLUCAO_MODERACAO.encerrado,
    ],
    [
      'back under ML’s own review',
      { status: 'under_review', sub_status: ['held'] },
      MOTIVO_RESOLUCAO_MODERACAO.normalizado,
    ],
  ])('%s → closed with the reason why', async (_nome, over, motivo) => {
    await escrever(PAI, ativo(), pausado());
    await escrever(PAI, pausado(), pausado(over));
    expect(aviso()!.resolucaoMotivo).toBe(motivo);
  });

  it('the link deleted → closed as unlinked', async () => {
    await escrever(PAI, ativo(), pausado());
    await escrever(PAI, pausado(), null);
    expect(aviso()!.resolucaoMotivo).toBe(MOTIVO_RESOLUCAO_MODERACAO.desvinculado);
  });

  it('paused before ML’s reason was read → says so, then learns it without re-alerting', async () => {
    await escrever(PAI, ativo(), pausado({ moderacoes: null }));
    expect(aviso()!.params).toEqual({
      anuncio: 'MLB100',
      violacao: 'motivo não informado pelo Mercado Livre',
    });
    const criadoEm = aviso()!.criadoEm;

    await escrever(PAI, pausado({ moderacoes: null }), pausado());
    expect(aviso()).toMatchObject({
      criadoEm,
      params: { violacao: 'Há fotos que não batem com o gênero indicado' },
    });
  });

  it('a filter with no text never shows ML’s raw code as the reason', async () => {
    await escrever(PAI, ativo(), pausado({ moderacoes: [{ ...GENERO, motivo: null }] }));
    expect(aviso()).toMatchObject({
      params: { violacao: 'motivo não informado pelo Mercado Livre' },
      motivo: 'FASHION_WRONG_GENDER_WFP',
    });
  });

  it('a very long reason is cut', async () => {
    await escrever(PAI, ativo(), pausado({ moderacoes: [{ ...GENERO, motivo: 'a'.repeat(900) }] }));
    expect((aviso()!.params as Dados).violacao).toHaveLength(300);
  });
});

describe('User Products — each variation is its own listing', () => {
  it('one paused member alerts though the family parent reads active, on the PARENT screen', async () => {
    db.seed(PAI_PATH, ativo({ id: '6264141844942250' }));
    await escrever(MEMBRO, comoMembro(ativo()), comoMembro(pausado()));
    expect(aviso('MLB201')).toMatchObject({
      params: { anuncio: 'MLB201' },
      urlInterna: { rota: '/produtos/prod-1' },
    });
  });

  it('a family_id-less parent leaves member 0’s row to the member link', async () => {
    // Member 0 is still paused; the parent's folded status recovered on a sibling.
    db.seed(MEMBRO_PATH, comoMembro(pausado(), { itemId: 'MLB100' }));
    await escrever(MEMBRO, null, comoMembro(pausado(), { itemId: 'MLB100' }));
    await escrever(PAI, pausado(), ativo());
    expect(aviso()!.resolvidoEm).toBeNull();
    expect(totalDeAvisos()).toBe(1);
  });

  it('a member that predates its own contaOuterRef resolves the account via the parent', async () => {
    db.seed(PAI_PATH, ativo({ id: '6264141844942250' }));
    await escrever(MEMBRO, null, comoMembro(pausado(), { contaOuterRef: null }));
    expect(aviso('MLB201')).toBeDefined();
  });

  it('no account anywhere → nothing written, and no throw', async () => {
    await escrever(MEMBRO, null, comoMembro(pausado(), { contaOuterRef: null }));
    expect(totalDeAvisos()).toBe(0);
  });
});

describe('races (rule 7) — the row matches the link, whoever writes last', () => {
  const alvo = { anuncio: 'MLB100', link: pausado() };

  it('a stale "paused" event replayed after the recovery raises nothing', async () => {
    db.seed(PAI_PATH, ativo());
    await tratarModeracaoDoLink(asDb, PAI, ativo(), pausado(), {
      ...deps(),
      logger: { info: () => undefined, warn: () => undefined },
    });
    expect(totalDeAvisos()).toBe(0);
  });

  it('recovered WHILE raising → the row just written is closed', async () => {
    db.seed(PAI_PATH, pausado());
    db.aposEscreverAviso = () => db.seed(PAI_PATH, ativo());
    await aplicarModeracaoDoLink(asDb(), PAI, alvo, deps());
    expect(aviso()!.resolvidoEm).not.toBeNull();
  });

  it('paused again WHILE closing → the row stays open', async () => {
    await escrever(PAI, ativo(), pausado());
    db.seed(PAI_PATH, ativo());
    db.aposEscreverAviso = () => db.seed(PAI_PATH, pausado());
    await aplicarModeracaoDoLink(asDb(), PAI, { anuncio: 'MLB100', link: ativo() }, deps());
    expect(aviso()!.resolvidoEm).toBeNull();
  });

  it('a link that never settles throws, so Eventarc redelivers', async () => {
    db.seed(PAI_PATH, pausado());
    let ligado = true;
    const virar = () => {
      ligado = !ligado;
      db.seed(PAI_PATH, ligado ? pausado() : ativo());
      db.aposEscreverAviso = virar;
    };
    db.aposEscreverAviso = virar;
    await expect(aplicarModeracaoDoLink(asDb(), PAI, alvo, deps())).rejects.toThrow(/MLB100/);
  });

  it('a routine writeback never even asks for the database', async () => {
    let pediu = 0;
    await tratarModeracaoDoLink(
      () => {
        pediu += 1;
        return asDb();
      },
      PAI,
      pausado(),
      pausado({ ultimaModificacao: 9 }),
      { ...deps(), logger: { info: () => undefined, warn: () => undefined } },
    );
    expect(pediu).toBe(0);
  });
});
