/**
 * The start of a Pausar or a Reativar (master plan step 11), against the fake Firestore and the real
 * producer over a recording queue: the refusals, the takeover, the 30 minutes, the hop, a lost reply,
 * a lost race and a failed enqueue. Every value is invented; nothing here may reach a store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { anuncioLojaIntegradaCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  idTarefaAnuncioLi,
  mensagemDoFimAnuncioLi,
} from '@delfrance/schemas';

import { type DocData, FakeDb, asDb, grpc } from '../testing/fakeDb';
import { falhaDoFunctions } from '../testing/falhaDeEnfileiramento';
import { AGORA_MS, seedConta } from '../testing/fixtures';
import { seedLinkFilho } from '../testing/reconcileEstoqueLi';
import { type OpcoesEnfileiramentoAnuncioLi, criarAgendadorAnuncioLi } from './agendadorAnuncio';
import { gravarInicioAnuncioLi } from './estadoAnuncio';
import { iniciarStatusAnuncioLi } from './inicioStatus';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('inicioStatus.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const CONTA = 'conta-1';
const RAIZ = 'prod-pai';
const FILHO = 'prod-filho-1';
const DOC = `anunciosLojaIntegrada/${CONTA}:${RAIZ}`;
const MINUTO_MS = 60_000;
const { pausar, reativar } = ACAO_ANUNCIO_LI;
type AcaoDeStatus = typeof pausar | typeof reativar;

/** A job of an Enviar that still runs, with two facts. */
function docAnuncio(over: DocData = {}): DocData {
  return {
    contaId: CONTA,
    produtoId: RAIZ,
    acao: 'enviar',
    estado: 'executando',
    execucao: 'exec-1',
    seq: 2,
    pausas: 0,
    despacho: 'despacho-anterior',
    passo: { produtoId: RAIZ, etapa: 'preco', pausas: 0 },
    ocultos: { [FILHO]: 501 },
    pausado: false,
    atualizadoEm: AGORA_MS - MINUTO_MS,
    ...over,
  };
}

function montar(o: { conta?: boolean; link?: boolean; doc?: DocData | null } = {}) {
  const db = new FakeDb();
  if (o.conta !== false) seedConta(db, CONTA);
  db.seed(`produtos/${RAIZ}`, { sku: 'SKU-A', nome: 'Produto A' });
  db.seed(`produtos/${FILHO}`, { sku: 'SKU-A-1', paiId: RAIZ });
  if (o.link !== false) {
    seedLinkFilho(db, RAIZ, 'link-500', CONTA, 500, { paiProdutoIntegradaId: null });
  }
  if (o.doc !== undefined && o.doc !== null) db.seed(DOC, docAnuncio(o.doc));
  const fila = {
    desligado: false,
    falha: null as Error | null,
    /** Runs inside the next enqueue, before the queue answers (one-shot). */
    antes: null as (() => void) | null,
    chamadas: [] as { payload: unknown; opcoes: OpcoesEnfileiramentoAnuncioLi }[],
  };
  const agendador = criarAgendadorAnuncioLi({
    fila: () => ({
      enqueue: async (payload, opcoes) => {
        fila.chamadas.push({ payload, opcoes });
        const antes = fila.antes;
        fila.antes = null;
        if (antes !== null) antes();
        if (fila.falha !== null) throw fila.falha;
        return Promise.resolve();
      },
    }),
    get desligado() {
      return fila.desligado;
    },
  });
  let ids = 0;
  /** The clock, for a row to move between the start and the `fila` stamp. */
  const relogio = { agoraMs: AGORA_MS };
  const deps = {
    agoraMs: () => relogio.agoraMs,
    novoId: () => `exec-novo-${String(++ids)}`,
    agendador,
  };
  const iniciar = (acao: AcaoDeStatus, produtoId = RAIZ) =>
    iniciarStatusAnuncioLi(asDb(db), { contaId: CONTA, produtoId, acao }, deps);
  return { db, fila, relogio, iniciar };
}

const codigos = (r: Awaited<ReturnType<ReturnType<typeof montar>['iniciar']>>) =>
  r.kind === 'recusado' ? r.recusas.map((x) => x.codigo) : r.kind;

/** Another writer's write on the listing document, as a whole stored replacement. */
function escreverPorFora(db: FakeDb, over: DocData) {
  db.seed(DOC, { ...db.ler(DOC), ...over });
}

describe('the refusals, in the pre-flight’s order', () => {
  it('no conta ⇒ conta-inativa, the listing document never read', async () => {
    const m = montar({ conta: false });
    expect(codigos(await m.iniciar(pausar))).toEqual(['conta-inativa']);
    expect(m.db.leituras).not.toContain(DOC);
    expect(m.db.escritas).toEqual([]);
  });

  it('an absent produto ⇒ produto-ausente, the listing document never read', async () => {
    const m = montar();
    expect(codigos(await m.iniciar(pausar, 'prod-outro'))).toEqual(['produto-ausente']);
    expect(m.db.leituras).not.toContain('anunciosLojaIntegrada/conta-1:prod-outro');
  });

  it('a grandchild ⇒ nao-e-raiz, its parent’s links never read', async () => {
    const m = montar();
    m.db.seed('produtos/prod-neto', { sku: 'SKU-A-1-1', paiId: FILHO });
    seedLinkFilho(m.db, FILHO, 'link-501', CONTA, 501);
    expect(codigos(await m.iniciar(pausar, 'prod-neto'))).toEqual(['nao-e-raiz']);
    expect(m.db.consultas).toEqual([]);
    expect(m.db.escritas).toEqual([]);
  });

  it('a `paiId` that is no document id ⇒ nao-e-raiz, never read', async () => {
    const m = montar();
    m.db.seed('produtos/prod-torto', { sku: 'SKU-B', paiId: 'a/b' });
    expect(codigos(await m.iniciar(pausar, 'prod-torto'))).toEqual(['nao-e-raiz']);
    expect(m.db.leituras).not.toContain('produtos/a/b');
    expect(m.db.consultas).toEqual([]);
  });

  it('a resume of an inactive conta over a running job ⇒ conta-inativa, not em-andamento; nothing written', async () => {
    const m = montar({ doc: {} });
    seedConta(m.db, CONTA, { ativo: false });
    expect(codigos(await m.iniciar(reativar))).toEqual(['conta-inativa']);
    expect(m.db.escritas).toEqual([]);
    expect(m.fila.chamadas).toEqual([]);
  });

  it('another produto linked to the same store id ⇒ id-de-outro-produto, nothing written', async () => {
    const m = montar();
    seedLinkFilho(m.db, 'prod-outro', 'link-500', CONTA, 500, { paiProdutoIntegradaId: null });
    expect(codigos(await m.iniciar(pausar))).toEqual(['id-de-outro-produto']);
    expect(m.db.escritas).toEqual([]);
    expect(m.fila.chamadas).toEqual([]);
  });
});

describe('a pause with no link', () => {
  it('no running job ⇒ nao-vinculado; ⚠️ NEAR-MISS: linked ⇒ iniciado', async () => {
    expect(codigos(await montar({ link: false }).iniciar(pausar))).toEqual(['nao-vinculado']);
    expect(codigos(await montar().iniciar(pausar))).toBe('iniciado');
  });

  it('over a running job ⇒ iniciado (the takeover); ⚠️ NEAR-MISS: over an ended one ⇒ nao-vinculado', async () => {
    expect(codigos(await montar({ link: false, doc: {} }).iniciar(pausar))).toBe('iniciado');
    const fim = montar({ link: false, doc: { estado: 'concluido' } });
    expect(codigos(await fim.iniciar(pausar))).toEqual(['nao-vinculado']);
  });
});

describe('a resume over an unfinished first publish', () => {
  const terminado = { estado: 'concluido' };

  it('the root believed hidden at the store id the link names ⇒ envio-nao-terminou, nothing written', async () => {
    const m = montar({ doc: { ...terminado, ocultos: { [RAIZ]: 500 } } });
    expect(codigos(await m.iniciar(reativar))).toEqual(['envio-nao-terminou']);
    expect(m.db.escritas).toEqual([]);
    expect(m.fila.chamadas).toEqual([]);
  });

  it.each([
    ['another store id', { [RAIZ]: 999 }],
    ['no entry for the root', { [FILHO]: 500 }],
  ])('⚠️ NEAR-MISS: %s ⇒ iniciado', async (_caso, ocultos) => {
    const m = montar({ doc: { ...terminado, ocultos } });
    expect(codigos(await m.iniciar(reativar))).toBe('iniciado');
  });
});

describe('over a running job', () => {
  it('a resume ⇒ em-andamento: the document byte for byte as it was, nothing queued', async () => {
    const m = montar({ doc: {} });
    const antes = m.db.ler(DOC);
    const carimbo = m.db.carimboDe(DOC);
    expect(await m.iniciar(reativar)).toEqual({ kind: 'em-andamento', produtoId: RAIZ });
    expect(m.db.ler(DOC)).toEqual(antes);
    expect(m.db.carimboDe(DOC)).toEqual(carimbo);
    expect(m.fila.chamadas).toEqual([]);
  });

  it('a pause takes it over: a new run at seq 0, the facts kept', async () => {
    const m = montar({ doc: {} });
    const r = await m.iniciar(pausar);
    expect(r).toEqual({ kind: 'iniciado', execucao: 'exec-novo-1', produtoId: RAIZ });
    expect(m.db.ler(DOC)).toMatchObject({
      acao: 'pausar',
      estado: 'executando',
      execucao: 'exec-novo-1',
      seq: 0,
      passo: null,
      despacho: null,
      ocultos: { [FILHO]: 501 },
      atualizadoEm: AGORA_MS,
    });
  });

  it.each([
    ['31 minutes ago', AGORA_MS - 31 * MINUTO_MS, 'iniciado'],
    ['29 minutes ago', AGORA_MS - 29 * MINUTO_MS, 'em-andamento'],
    ['never', null, 'em-andamento'],
  ])('its last stamp %s ⇒ a resume answers %s', async (_caso, atualizadoEm, esperado) => {
    const m = montar({ doc: { atualizadoEm } });
    expect((await m.iniciar(reativar)).kind).toBe(esperado);
  });

  it('a running job never stamped ⇒ a pause takes it over', async () => {
    const m = montar({ doc: { atualizadoEm: null } });
    expect((await m.iniciar(pausar)).kind).toBe('iniciado');
  });
});

describe('the start', () => {
  it('a click on a child ⇒ the job on its parent’s document, ONE task at 0 s', async () => {
    const m = montar();
    const r = await m.iniciar(pausar, FILHO);
    expect(r).toEqual({ kind: 'iniciado', execucao: 'exec-novo-1', produtoId: RAIZ });
    expect(m.db.ler(DOC)).toMatchObject({ produtoId: RAIZ, acao: 'pausar', seq: 0 });
    expect(m.db.ler(`anunciosLojaIntegrada/${CONTA}:${FILHO}`)).toBeUndefined();
    expect(m.fila.chamadas).toEqual([
      {
        payload: {
          tipo: 'anuncio',
          contaId: CONTA,
          produtoId: RAIZ,
          execucao: 'exec-novo-1',
          seq: 0,
        },
        opcoes: { id: idTarefaAnuncioLi('exec-novo-1', 0) },
      },
    ]);
  });

  it('a lost create reply ⇒ iniciado, ONE task', async () => {
    const m = montar();
    m.db.antesDaProximaEscrita(DOC, async () => {
      const nossa = new FakeDb();
      const inicio = { acao: pausar, execucao: 'exec-novo-1', agoraMs: AGORA_MS };
      const alvo = { contaId: CONTA, produtoId: RAIZ };
      await gravarInicioAnuncioLi(asDb(nossa), alvo, { kind: 'ausente' }, inicio);
      m.db.seed(DOC, nossa.ler(DOC) ?? {});
    });
    expect((await m.iniciar(pausar)).kind).toBe('iniciado');
    expect(m.fila.chamadas).toHaveLength(1);
    expect(m.db.escritas).toEqual([]);
  });

  it('a lost update reply ⇒ iniciado, ONE task', async () => {
    const m = montar({ doc: { estado: 'concluido' } });
    m.db.respostaPerdidaNaProximaEscrita(DOC);
    expect((await m.iniciar(reativar)).kind).toBe('iniciado');
    expect(m.fila.chamadas).toHaveLength(1);
    expect(m.db.ler(DOC)).toMatchObject({ acao: 'reativar', execucao: 'exec-novo-1' });
  });

  /** Our start, as the write we expect lands it on an absent document. */
  async function nossoInicio(): Promise<DocData> {
    const nossa = new FakeDb();
    const inicio = { acao: pausar, execucao: 'exec-novo-1', agoraMs: AGORA_MS };
    const alvo = { contaId: CONTA, produtoId: RAIZ };
    await gravarInicioAnuncioLi(asDb(nossa), alvo, { kind: 'ausente' }, inicio);
    return nossa.ler(DOC) ?? {};
  }

  it.each([
    ['the create', null],
    ['the update', { estado: 'concluido' }],
  ] as const)('%s landed behind a DEADLINE_EXCEEDED ⇒ iniciado, ONE task', async (caso, doc) => {
    const m = montar({ doc });
    if (caso === 'the create') {
      m.db.antesDaProximaEscrita(DOC, async () => {
        m.db.seed(DOC, await nossoInicio());
        throw grpc(4, 'DEADLINE_EXCEEDED');
      });
    } else {
      m.db.respostaPerdidaNaProximaEscrita(DOC, grpc(4, 'DEADLINE_EXCEEDED'));
    }
    expect(await m.iniciar(pausar)).toEqual({
      kind: 'iniciado',
      execucao: 'exec-novo-1',
      produtoId: RAIZ,
    });
    expect(m.db.ler(DOC)).toMatchObject({ acao: pausar, execucao: 'exec-novo-1' });
    expect(m.fila.chamadas).toHaveLength(1);
  });

  it.each([
    ['the create', null],
    ['the update', { estado: 'concluido' }],
  ] as const)(
    '⚠️ NEAR-MISS: %s failed transiently and did not land ⇒ rethrown, nothing queued',
    async (_caso, doc) => {
      const m = montar({ doc });
      const antes = m.db.ler(DOC);
      m.db.antesDaProximaEscrita(DOC, () => {
        throw grpc(14, 'UNAVAILABLE');
      });
      await expect(m.iniciar(pausar)).rejects.toMatchObject({ code: 14 });
      expect(m.db.ler(DOC)).toEqual(antes);
      expect(m.fila.chamadas).toEqual([]);
    },
  );

  it('⚠️ NEAR-MISS: a write that landed behind a code that is not transient ⇒ rethrown, nothing queued', async () => {
    const m = montar({ doc: { estado: 'concluido' } });
    m.db.respostaPerdidaNaProximaEscrita(DOC, grpc(7, 'PERMISSION_DENIED'));
    await expect(m.iniciar(pausar)).rejects.toMatchObject({ code: 7 });
    expect(m.fila.chamadas).toEqual([]);
  });

  it('beaten three times ⇒ em-conflito, nothing queued; ⚠️ NEAR-MISS: twice ⇒ iniciado', async () => {
    for (const [vezes, esperado] of [
      [3, 'em-conflito'],
      [2, 'iniciado'],
    ] as const) {
      const m = montar();
      for (let i = 0; i < vezes; i++) {
        m.db.antesDaProximaEscrita(DOC, () => {
          m.db.seed(DOC, docAnuncio({ acao: 'pausar', execucao: `exec-outro-${String(i)}` }));
        });
      }
      expect((await m.iniciar(pausar)).kind).toBe(esperado);
      expect(m.fila.chamadas).toHaveLength(esperado === 'iniciado' ? 1 : 0);
    }
  });

  it('beaten twice ⇒ iniciado under the start’s ONE run id, the one queued', async () => {
    const m = montar();
    for (let i = 0; i < 2; i++) {
      m.db.antesDaProximaEscrita(DOC, () => {
        m.db.seed(DOC, docAnuncio({ acao: 'pausar', execucao: `exec-outro-${String(i)}` }));
      });
    }
    expect(await m.iniciar(pausar)).toEqual({
      kind: 'iniciado',
      execucao: 'exec-novo-1',
      produtoId: RAIZ,
    });
    expect(m.db.ler(DOC)?.execucao).toBe('exec-novo-1');
    expect(m.fila.chamadas).toMatchObject([{ payload: { execucao: 'exec-novo-1', seq: 0 } }]);
  });

  it('a resume beaten by a running resume ⇒ em-andamento on the second look', async () => {
    const m = montar({ doc: { estado: 'concluido' } });
    m.db.antesDaProximaEscrita(DOC, () => {
      escreverPorFora(m.db, { acao: 'reativar', estado: 'executando', execucao: 'exec-outro' });
    });
    expect((await m.iniciar(reativar)).kind).toBe('em-andamento');
    expect(m.db.ler(DOC)?.execucao).toBe('exec-outro');
    expect(m.fila.chamadas).toEqual([]);
  });

  it('a start on one conta never reads nor writes another conta’s document', async () => {
    const m = montar();
    seedConta(m.db, 'conta-2');
    const outro = 'anunciosLojaIntegrada/conta-2:prod-pai';
    m.db.seed(outro, docAnuncio({ contaId: 'conta-2' }));
    await m.iniciar(pausar);
    expect(m.db.leituras).not.toContain(outro);
    expect(m.db.escritasEm(outro)).toEqual([]);
    expect(m.db.leituras.some((c) => c.includes('credenciais'))).toBe(false);
  });
});

describe('an unreadable listing document', () => {
  it.each([
    ['keyed to another produto', { produtoId: 'prod-outro' }],
    ['with a state this code does not know', { estado: 'estado-futuro' }],
  ])('%s (no header) ⇒ documento-ilegivel, nothing written, nothing queued', async (_c, doc) => {
    for (const acao of [pausar, reativar]) {
      const m = montar({ doc });
      // A click on a variation: the answer names the main product, whose document it is.
      expect(await m.iniciar(acao, FILHO)).toEqual({ kind: 'documento-ilegivel', produtoId: RAIZ });
      expect(m.db.escritas).toEqual([]);
      expect(m.fila.chamadas).toEqual([]);
    }
  });

  it('⚠️ NEAR-MISS: a step this code does not know, header readable ⇒ decided from the header', async () => {
    const etapaFutura = { passo: { produtoId: RAIZ, etapa: 'etapa-futura', pausas: 0 } };
    const r = montar({ doc: etapaFutura });
    expect((await r.iniciar(reativar)).kind).toBe('em-andamento');
    const p = montar({ doc: etapaFutura });
    expect((await p.iniciar(pausar)).kind).toBe('iniciado');
    expect(p.db.ler(DOC)).toMatchObject({ execucao: 'exec-novo-1', ocultos: { [FILHO]: 501 } });
  });
});

describe('the enqueue fails', () => {
  it.each([
    ['the tasks valve closed', pausar],
    ['a transient queue failure', reativar],
  ] as const)(
    '%s ⇒ fila, the document `erro fila`; the same click again ⇒ iniciado',
    async (caso, acao) => {
      const m = montar();
      if (caso === 'the tasks valve closed') m.fila.desligado = true;
      else m.fila.falha = falhaDoFunctions('unknown-error', 503);
      expect(await m.iniciar(acao)).toEqual({ kind: 'fila', produtoId: RAIZ });
      expect(m.db.ler(DOC)).toMatchObject({
        estado: 'erro',
        codigo: 'fila',
        codigoDe: acao,
        mensagem: mensagemDoFimAnuncioLi(acao, CODIGO_ANUNCIO_LI.fila, {}),
        execucao: 'exec-novo-1',
      });
      m.fila.desligado = false;
      m.fila.falha = null;
      expect((await m.iniciar(acao)).kind).toBe('iniciado');
    },
  );

  it('a pause’s `fila` sentence says once that the product may still be on sale', async () => {
    const m = montar();
    m.fila.desligado = true;
    await m.iniciar(pausar);
    const mensagem = String(m.db.ler(DOC)?.mensagem);
    const so = mensagemDoFimAnuncioLi(reativar, CODIGO_ANUNCIO_LI.fila, {});
    expect(mensagem.startsWith(so)).toBe(true);
    expect(mensagem.length).toBeGreaterThan(so.length);
    expect(mensagem.indexOf(so, 1)).toBe(-1);
  });

  it('the `fila` stamp carries its own time; the start’s stays in `iniciadoEm`', async () => {
    const m = montar();
    m.fila.falha = falhaDoFunctions('unknown-error', 503);
    m.fila.antes = () => {
      m.relogio.agoraMs = AGORA_MS + 5_000;
    };
    expect((await m.iniciar(pausar)).kind).toBe('fila');
    expect(m.db.ler(DOC)).toMatchObject({
      estado: 'erro',
      codigo: 'fila',
      iniciadoEm: AGORA_MS,
      atualizadoEm: AGORA_MS + 5_000,
    });
  });

  it('the stamp’s reply lost ⇒ still fila', async () => {
    const m = montar();
    m.fila.falha = falhaDoFunctions('unknown-error', 503);
    m.fila.antes = () => {
      m.db.respostaPerdidaNaProximaEscrita(DOC);
    };
    expect((await m.iniciar(pausar)).kind).toBe('fila');
    expect(m.db.ler(DOC)).toMatchObject({ estado: 'erro', codigo: 'fila' });
  });

  it('a fact merged before the stamp ⇒ still fila, the fact kept', async () => {
    const m = montar();
    m.fila.falha = falhaDoFunctions('unknown-error', 503);
    m.fila.antes = () => {
      escreverPorFora(m.db, { ocultos: { [FILHO]: 501 } });
    };
    expect((await m.iniciar(pausar)).kind).toBe('fila');
    expect(m.db.ler(DOC)).toMatchObject({
      estado: 'erro',
      codigo: 'fila',
      ocultos: { [FILHO]: 501 },
    });
  });

  it('⚠️ NEAR-MISS: the task ran before the stamp (a decision landed) ⇒ iniciado, that decision untouched', async () => {
    const m = montar();
    m.fila.falha = falhaDoFunctions('unknown-error', 503);
    const decisao = { despacho: 'despacho-da-tarefa', atualizadoEm: AGORA_MS + 1 };
    m.fila.antes = () => {
      escreverPorFora(m.db, decisao);
    };
    expect((await m.iniciar(pausar)).kind).toBe('iniciado');
    expect(m.db.ler(DOC)).toMatchObject({ ...decisao, estado: 'executando', codigo: null });
  });

  it('⚠️ NEAR-MISS: the task’s decision landed in the start’s very millisecond ⇒ iniciado, that decision untouched', async () => {
    const m = montar();
    m.fila.falha = falhaDoFunctions('unknown-error', 503);
    const decisao = { despacho: 'despacho-da-tarefa', atualizadoEm: AGORA_MS };
    m.fila.antes = () => {
      escreverPorFora(m.db, decisao);
    };
    expect((await m.iniciar(pausar)).kind).toBe('iniciado');
    expect(m.db.ler(DOC)).toMatchObject({ ...decisao, estado: 'executando', codigo: null });
  });

  it('⚠️ NEAR-MISS: another start landed in the same millisecond ⇒ iniciado, that start untouched', async () => {
    const m = montar();
    m.fila.falha = falhaDoFunctions('unknown-error', 503);
    const outra = {
      acao: 'reativar',
      execucao: 'exec-outra',
      despacho: null,
      atualizadoEm: AGORA_MS,
    };
    m.fila.antes = () => {
      escreverPorFora(m.db, outra);
    };
    expect((await m.iniciar(pausar)).kind).toBe('iniciado');
    expect(m.db.ler(DOC)).toMatchObject({ ...outra, estado: 'executando', seq: 0, codigo: null });
  });

  it('the document deleted before the stamp ⇒ iniciado, nothing recreated', async () => {
    const m = montar();
    m.fila.falha = falhaDoFunctions('unknown-error', 503);
    m.fila.antes = () => {
      m.db.antesDaProximaEscrita(DOC, async () => {
        await anuncioLojaIntegradaCollection.docRef(asDb(m.db), {}, `${CONTA}:${RAIZ}`).delete();
      });
    };
    expect((await m.iniciar(pausar)).kind).toBe('iniciado');
    expect(m.db.ler(DOC)).toBeUndefined();
  });

  it('a fact merged before EVERY stamp attempt ⇒ still fila after the last, the document left running', async () => {
    const m = montar();
    m.fila.falha = falhaDoFunctions('unknown-error', 503);
    m.fila.antes = () => {
      for (let i = 0; i < 3; i++) {
        m.db.antesDaProximaEscrita(DOC, () => {
          escreverPorFora(m.db, { ocultos: { [FILHO]: 501 + i } });
        });
      }
    };
    expect(await m.iniciar(pausar)).toEqual({ kind: 'fila', produtoId: RAIZ });
    expect(m.db.ler(DOC)).toMatchObject({
      estado: 'executando',
      execucao: 'exec-novo-1',
      ocultos: { [FILHO]: 503 },
    });
    expect(m.fila.chamadas).toHaveLength(1);
  });

  it.each([
    ['a coding bug in the producer', new RangeError('agendador: bug')],
    ['a queue this service may not use', falhaDoFunctions('permission-denied', 403)],
  ])('%s ⇒ rethrown, the document `erro fila`; the next click ⇒ iniciado', async (_c, falha) => {
    const m = montar();
    m.fila.falha = falha;
    await expect(m.iniciar(pausar)).rejects.toBe(falha);
    expect(m.db.ler(DOC)).toMatchObject({
      estado: 'erro',
      codigo: 'fila',
      codigoDe: pausar,
      execucao: 'exec-novo-1',
    });
    m.fila.falha = null;
    expect((await m.iniciar(pausar)).kind).toBe('iniciado');
    expect(m.db.ler(DOC)).toMatchObject({ estado: 'executando', execucao: 'exec-novo-2' });
  });

  it('⚠️ NEAR-MISS: such a failure of a task that ran ⇒ still rethrown, its decision untouched', async () => {
    const m = montar();
    const falha = falhaDoFunctions('permission-denied', 403);
    m.fila.falha = falha;
    const decisao = { despacho: 'despacho-da-tarefa', atualizadoEm: AGORA_MS + 1 };
    m.fila.antes = () => {
      escreverPorFora(m.db, decisao);
    };
    await expect(m.iniciar(pausar)).rejects.toBe(falha);
    expect(m.db.ler(DOC)).toMatchObject({ ...decisao, estado: 'executando', codigo: null });
  });
});
