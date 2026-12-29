import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MENSAGEM_ARQUIVO_REF_FIELDS } from '@delfrance/schemas';
import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';

import { BatchWriter, ChangeSink, MigrationArgError, type MigrationContext } from '../runner';
import {
  FOTOS_REFERENCIA_MAX,
  lerLogDeRevert,
  runArquivoAcesso,
  runRevert,
  separarRevert,
} from './migrate';
import { ARQUIVO_CAMPOS, DONO_CAMPOS, lerCarimbosDoLog, TENTATIVAS } from './transform';

/**
 * The walks, the guarded stamp and `--revert`, driven against an in-memory
 * Firestore. `transform.test.ts` covers the decisions; this covers what the
 * pure module cannot see: each walk's projection and index-riding shape, that a
 * stamp carries ITS OWN snapshot's `lastUpdateTime`, what happens when that
 * precondition is lost, and an `out/` log that claims only what landed.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 *
 * Invented fixture values only.
 */

const H = (letra: string) => letra.repeat(128);

const url = (objeto: string) =>
  'https://firebasestorage.googleapis.com/v0/b/balde-teste.firebasestorage.app/o/' +
  `${encodeURIComponent(objeto)}?alt=media&token=tok-de-teste`;

const code = (n: number) => Object.assign(new Error(`code ${n}`), { code: n });

interface Armazenado {
  data: Record<string, unknown>;
  versao: number;
}

interface Consulta {
  escopo: 'collection' | 'group' | 'pipeline';
  nome: string;
  select: string[] | null;
  orderBy: unknown[];
  where: Array<[string, string, unknown]>;
}

function lerCaminho(data: Record<string, unknown>, caminho: string): unknown {
  let atual: unknown = data;
  for (const s of caminho.split('.')) {
    if (typeof atual !== 'object' || atual === null) return undefined;
    atual = (atual as Record<string, unknown>)[s];
  }
  return atual;
}

function projetar(data: Record<string, unknown>, campos: readonly string[] | null) {
  if (campos === null) return structuredClone(data);
  const saida: Record<string, unknown> = {};
  for (const campo of campos) {
    const valor = lerCaminho(data, campo);
    if (valor === undefined) continue;
    const partes = campo.split('.');
    let alvo = saida;
    for (const p of partes.slice(0, -1)) {
      alvo[p] ??= {};
      alvo = alvo[p] as Record<string, unknown>;
    }
    alvo[partes[partes.length - 1]!] = structuredClone(valor);
  }
  return saida;
}

/** An in-memory Firestore with just the surface `migrate.ts` touches. */
function fakeDb(semente: Record<string, Record<string, unknown>>) {
  const docs = new Map<string, Armazenado>(
    Object.entries(semente).map(([caminho, data]) => [caminho, { data: { ...data }, versao: 1 }]),
  );
  const consultas: Consulta[] = [];
  const updates: Array<{ path: string; data: Record<string, unknown>; precondition: unknown }> = [];
  const releituras: Array<{ paths: string[]; fieldMask: unknown }> = [];
  /** Runs right before an update is judged — a test's "concurrent writer". */
  const antesDeGravar = new Map<string, Array<() => void>>();
  /** Errors an update throws instead of being judged. */
  const erros = new Map<string, unknown[]>();
  /**
   * Runs right before a read is served, keyed `<escopo>:<nome>` (for example
   * `collection:tabMedi`) — a test's "concurrent writer" between two walks.
   */
  const antesDeLer = new Map<string, Array<() => void>>();

  const tempo = (caminho: string, versao: number) => ({ caminho, versao });

  const refDe = (caminho: string): Record<string, unknown> => {
    const partes = caminho.split('/');
    const colecao = (ate: number): Record<string, unknown> => ({
      id: partes[ate - 1],
      get parent() {
        return ate > 1 ? refDe(partes.slice(0, ate - 1).join('/')) : null;
      },
    });
    return {
      id: partes[partes.length - 1],
      path: caminho,
      get parent() {
        return colecao(partes.length - 1);
      },
      update: async (
        data: Record<string, unknown>,
        precondition?: { lastUpdateTime?: unknown },
      ) => {
        updates.push({ path: caminho, data, precondition });
        antesDeGravar.get(caminho)?.shift()?.();
        const erro = erros.get(caminho)?.shift();
        if (erro !== undefined) throw erro;
        const doc = docs.get(caminho);
        if (doc === undefined) throw code(5);
        const esperado = precondition?.lastUpdateTime as { versao: number } | undefined;
        if (esperado !== undefined && esperado.versao !== doc.versao) throw code(9);
        for (const [k, v] of Object.entries(data)) {
          if (v instanceof FieldValue && v.isEqual(FieldValue.delete())) delete doc.data[k];
          else doc.data[k] = v;
        }
        doc.versao += 1;
      },
    };
  };

  const snapshot = (caminho: string, campos: readonly string[] | null) => {
    const doc = docs.get(caminho);
    const data = doc === undefined ? undefined : projetar(doc.data, campos);
    return {
      id: caminho.split('/').pop()!,
      ref: refDe(caminho),
      exists: doc !== undefined,
      updateTime: doc === undefined ? undefined : tempo(caminho, doc.versao),
      data: () => data,
      get: (campo: string) => (data === undefined ? undefined : lerCaminho(data, campo)),
    };
  };

  const pertence = (caminho: string, c: Consulta): boolean => {
    const partes = caminho.split('/');
    if (c.escopo === 'collection') return partes.length === 2 && partes[0] === c.nome;
    return partes.length % 2 === 0 && partes[partes.length - 2] === c.nome;
  };

  interface Estado {
    consulta: Consulta;
    limit: number;
    after: string | null;
  }
  const query = (st: Estado): Record<string, unknown> => ({
    select: (...campos: string[]) => {
      st.consulta.select = campos;
      return query(st);
    },
    orderBy: (campo: unknown) => {
      st.consulta.orderBy.push(campo);
      return query(st);
    },
    where: (campo: string, op: string, valor: unknown) => {
      const consulta: Consulta = {
        ...st.consulta,
        orderBy: [...st.consulta.orderBy],
        where: [...st.consulta.where, [campo, op, valor]],
      };
      consultas.push(consulta);
      return query({ ...st, consulta });
    },
    limit: (n: number) => query({ ...st, limit: n }),
    startAfter: (snap: { ref: { path: string } }) => query({ ...st, after: snap.ref.path }),
    get: async () => {
      const { consulta } = st;
      antesDeLer.get(`${consulta.escopo}:${consulta.nome}`)?.shift()?.();
      const porCampo = consulta.orderBy.find((o): o is string => typeof o === 'string');
      let caminhos = [...docs.keys()].filter((c) => pertence(c, consulta));
      for (const [campo, op, valor] of consulta.where) {
        if (op !== '>') throw new Error(`fake: unsupported operator ${op}`);
        caminhos = caminhos.filter((c) => {
          const v = lerCaminho(docs.get(c)!.data, campo);
          return typeof v === 'string' && typeof valor === 'string' && v > valor;
        });
      }
      const chave = (c: string) =>
        porCampo === undefined ? c : `${String(lerCaminho(docs.get(c)!.data, porCampo))}\u0000${c}`;
      caminhos.sort((a, b) => (chave(a) < chave(b) ? -1 : chave(a) > chave(b) ? 1 : 0));
      const pagina = caminhos
        .filter((c) => st.after === null || c > st.after)
        .slice(0, st.limit)
        .map((c) => snapshot(c, consulta.select));
      return { empty: pagina.length === 0, size: pagina.length, docs: pagina };
    },
  });

  const abrir = (escopo: 'collection' | 'group', nome: string) => {
    const consulta: Consulta = { escopo, nome, select: null, orderBy: [], where: [] };
    consultas.push(consulta);
    return query({ consulta, limit: Number.POSITIVE_INFINITY, after: null });
  };

  const db = {
    collection: (nome: string) => ({
      ...abrir('collection', nome),
      doc: (id: string) => refDe(`${nome}/${id}`),
    }),
    collectionGroup: (nome: string) => abrir('group', nome),
    getAll: async (...args: unknown[]) => {
      const ultimo = args[args.length - 1] as { fieldMask?: string[]; path?: string };
      const temOpcoes = ultimo.path === undefined;
      const refs = (temOpcoes ? args.slice(0, -1) : args) as Array<{ path: string }>;
      const mascara = temOpcoes ? (ultimo.fieldMask ?? null) : null;
      releituras.push({ paths: refs.map((r) => r.path), fieldMask: mascara });
      return refs.map((r) => snapshot(r.path, mascara));
    },
    pipeline: () => ({
      collectionGroup: (nome: string) => ({
        limit: (n: number) => ({
          execute: async () => {
            const consulta: Consulta = {
              escopo: 'pipeline',
              nome,
              select: null,
              orderBy: [],
              where: [],
            };
            consultas.push(consulta);
            antesDeLer.get(`pipeline:${nome}`)?.shift()?.();
            const results = [...docs.keys()]
              .filter((c) => pertence(c, { ...consulta, escopo: 'group' }))
              .slice(0, n)
              .map((c) => snapshot(c, null));
            return { results };
          },
        }),
      }),
    }),
  };

  return {
    db: db as never,
    docs,
    consultas,
    updates,
    releituras,
    antesDeGravar,
    antesDeLer,
    erros,
  };
}

function ctxFor(db: never, apply: boolean) {
  const lines: Array<Record<string, unknown>> = [];
  const stream = {
    write: (s: string) => {
      lines.push(JSON.parse(s) as Record<string, unknown>);
      return true;
    },
  };
  const sink = new ChangeSink(stream as never);
  const writer = new BatchWriter(db, apply);
  const args = { projectId: PROJETO } as never;
  const ctx: MigrationContext = { db, apply, reportOnly: false, sink, writer, args };
  return { ctx, lines, writer };
}

const calado = (): void => undefined;

/** The project every fake run says it reads. Invented. */
const PROJETO = 'projeto-de-teste';

const mudancas = (lines: Array<Record<string, unknown>>) =>
  lines.filter((l) => l.kind === 'change');
const pulos = (lines: Array<Record<string, unknown>>, reason: string) =>
  lines.filter((l) => l.kind === 'skip' && l.reason === reason);

/** A small corpus with one record per verdict. */
function corpus() {
  return {
    // Owners.
    'produtos/p1': {
      nome: 'Produto de teste',
      fotos: [
        {
          arquivoOuterRef: `documents/arquivos/${H('a')}`,
          arquivo200pxOuterRef: `arquivos/${H('a')}_200`,
          arquivo400pxOuterRef: null,
          arquivoJpegOuterRef: null,
        },
      ],
      videos: [{ arquivoOuterRef: `documents/arquivos/${H('b')}` }],
    },
    'tabMedi/t1': { fotos: [{ arquivoOuterRef: `arquivos/t1_${H('c')}` }] },
    // An archived photo: the doc id IS the arquivo id.
    [`produtos/p1/fotosReferencia/${H('d')}`]: {
      arquivoOuterRef: `documents/arquivos/${H('d')}`,
      arquivadaEm: 1,
      origem: 'operador',
    },
    // Messages.
    'chat/c1/mensagem/m1': { conteudo: 'oi', anexoStorage: `arquivos/${H('e')}` },
    'chat/c1/mensagem/m2': { image: { image: `documents/arquivos/${H('a')}` } },
    'chat/c2/mensagem/m3': { audio: { audio: `documents/arquivos/${H('d')}` } },
    'chat/c2/mensagem/m4': { conteudo: 'sem anexo' },
    // A pending-contact copy with an attachment, and one without.
    'whatsappVinculos/v1/mensagens/x1': { arquivoId: H('f'), conteudo: 'a' },
    'whatsappVinculos/v1/mensagens/x2': { arquivoId: null },
    // The file records.
    [`arquivos/${H('a')}`]: { filepath: 'chat', url: url(`media/chat/${H('a')}`) },
    [`arquivos/${H('a')}_200`]: { filepath: 'resize200px', url: url('media/resize200px/a') },
    [`arquivos/${H('b')}`]: { filepath: 'produtos/videos', url: url('media/produtos/videos/b') },
    [`arquivos/t1_${H('c')}`]: {
      filepath: 'tabMedi/t1/originals',
      url: url('tabMedi/t1/originals/c'),
    },
    [`arquivos/${H('d')}`]: { filepath: 'produtos', url: url('media/produtos/d') },
    [`arquivos/${H('e')}`]: {
      filepath: 'chat',
      url: url(`media/chat/${H('e')}`),
      filetype: 'image',
    },
    [`arquivos/${H('f')}`]: { filepath: 'media', url: url(`media/${H('f')}`) },
    'arquivos/wa_1': { filepath: 'whatsapp/contaA', url: url('whatsapp/contaA/1') },
    [`arquivos/${H('0')}`]: { filepath: 'media', url: url('media/0') },
  };
}

describe('arquivo-acesso: the walks', () => {
  it('reads every collection projected, and each walk rides the index it names', async () => {
    const f = fakeDb(corpus());
    await runArquivoAcesso(calado)(ctxFor(f.db, false).ctx);

    const por = (escopo: string, nome: string) =>
      f.consultas.filter((c) => c.escopo === escopo && c.nome === nome);
    const ehChave = (o: unknown) => o instanceof FieldPath && o.isEqual(FieldPath.documentId());

    for (const nome of ['produtos', 'tabMedi']) {
      const [walk] = por('collection', nome);
      expect(walk?.select).toEqual([...DONO_CAMPOS]);
      expect(walk?.orderBy.every(ehChave)).toBe(true);
    }
    const [mensagem] = por('group', 'mensagem');
    expect(mensagem?.select).toEqual([...MENSAGEM_ARQUIVO_REF_FIELDS]);
    expect(mensagem?.orderBy.every(ehChave)).toBe(true);

    const arquivos = por('collection', 'arquivos')[0];
    expect(arquivos?.select).toEqual([...ARQUIVO_CAMPOS]);
    expect(arquivos?.orderBy.every(ehChave)).toBe(true);

    // The archived photos: an unsorted pipeline read before the owner walks and
    // one after them, never a key-ordered page.
    expect(por('pipeline', 'fotosReferencia')).toHaveLength(2);
    expect(por('group', 'fotosReferencia')).toEqual([]);
    const ordem = f.consultas
      .filter((c) => c.nome === 'fotosReferencia' || c.nome === 'produtos' || c.nome === 'tabMedi')
      .map((c) => c.nome);
    expect(ordem[0]).toBe('fotosReferencia');
    expect(ordem[ordem.length - 1]).toBe('fotosReferencia');
    expect(ordem.slice(1, -1)).toEqual(expect.arrayContaining(['produtos', 'tabMedi']));
    expect(ordem.slice(1, -1)).not.toContain('fotosReferencia');

    // The pending copies: a string RANGE over arquivoId, ordered by it, never by key.
    const copias = por('group', 'mensagens').filter((c) => c.where.length > 0);
    expect(copias.length).toBeGreaterThan(0);
    for (const c of copias) {
      expect(c.select).toEqual(['arquivoId']);
      expect(c.where).toEqual([['arquivoId', '>', '']]);
      expect(c.orderBy).toEqual(['arquivoId']);
    }
  });

  it('pages a walk past one page without losing or repeating a document', async () => {
    const semente: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < 650; i += 1) {
      semente[`arquivos/id${String(i).padStart(4, '0')}`] = { filepath: 'media' };
    }
    const f = fakeDb(semente);
    const resumo = await runArquivoAcesso(calado)(ctxFor(f.db, false).ctx);
    expect(resumo.docsScanned).toBe(650);
  });

  it('pages the pending copies by VALUE across a run of ties, still collecting every id', async () => {
    const semente: Record<string, Record<string, unknown>> = {};
    // 400 copies share one id (more than a page), then two more ids follow.
    for (let i = 0; i < 400; i += 1) {
      semente[`whatsappVinculos/v1/mensagens/x${String(i).padStart(4, '0')}`] = {
        arquivoId: 'idA',
      };
    }
    semente['whatsappVinculos/v2/mensagens/y1'] = { arquivoId: 'idB' };
    semente['whatsappConversaAliases/k1/mensagens/z1'] = { arquivoId: 'idC' };
    for (const id of ['idA', 'idB', 'idC', 'idD']) {
      semente[`arquivos/${id}`] = { filepath: 'media' };
    }
    const f = fakeDb(semente);
    const { ctx, lines } = ctxFor(f.db, false);
    await runArquivoAcesso(calado)(ctx);

    expect(mudancas(lines).map((l) => l.path)).toEqual([
      'arquivos/idA',
      'arquivos/idB',
      'arquivos/idC',
    ]);
    // NEAR-MISS: the id no copy names stays unstamped.
    expect(pulos(lines, 'sem-referencia').map((l) => l.path)).toEqual(['arquivos/idD']);
    const resumo = lines.find((l) => l.reason === 'resumo')?.value as {
      achados: { copiasPorPai: Record<string, number> };
    };
    expect(resumo.achados.copiasPorPai.whatsappConversaAliases).toBe(1);
    expect(resumo.achados.copiasPorPai.whatsappVinculos).toBeGreaterThanOrEqual(2);
  });

  it('refuses to decide on a partial fotosReferencia read', async () => {
    const semente: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i <= FOTOS_REFERENCIA_MAX; i += 1) {
      semente[`produtos/p1/fotosReferencia/r${i}`] = {};
    }
    semente['arquivos/x'] = { filepath: 'media' };
    const f = fakeDb(semente);
    await expect(runArquivoAcesso(calado)(ctxFor(f.db, true).ctx)).rejects.toThrow(
      /fotosReferencia holds more than/,
    );
    expect(f.updates).toEqual([]);
  });
});

describe('arquivo-acesso: an archived photo that moves during the owner walks', () => {
  const X = H('a');
  const arquivada = `produtos/p1/fotosReferencia/${X}`;
  const foto = { arquivoOuterRef: `documents/arquivos/${X}` };
  const base = () => ({
    'chat/c1/mensagem/m1': { anexoStorage: `arquivos/${X}` },
    [`arquivos/${X}`]: { filepath: 'chat' },
    // NEAR-MISS: a message names it, and it was never a product photo.
    [`arquivos/${H('b')}`]: { filepath: 'chat' },
    'chat/c1/mensagem/m2': { anexoStorage: `arquivos/${H('b')}` },
  });

  it('RESTORED to the gallery after its product was read: still a product photo', async () => {
    const f = fakeDb({ ...base(), 'produtos/p1': { fotos: [] }, [arquivada]: foto });
    // `tabMedi` is read after `produtos`: by then p1 was read WITHOUT the photo.
    f.antesDeLer.set('collection:tabMedi', [
      () => {
        f.docs.delete(arquivada);
        f.docs.get('produtos/p1')!.data.fotos = [foto];
      },
    ]);
    const { ctx, lines } = ctxFor(f.db, true);
    await runArquivoAcesso(calado)(ctx);

    expect(f.updates.map((u) => u.path)).toEqual([`arquivos/${H('b')}`]);
    expect(pulos(lines, 'compartilhado').map((l) => l.path)).toEqual([`arquivos/${X}`]);
    expect(f.docs.get(`arquivos/${X}`)?.data.acesso).toBeUndefined();
  });

  it('ARCHIVED before its product is read: still a product photo', async () => {
    const f = fakeDb({ ...base(), 'produtos/p1': { fotos: [foto] } });
    // Right before `produtos` is read — after the first reading of the archive.
    f.antesDeLer.set('collection:produtos', [
      () => {
        f.docs.get('produtos/p1')!.data.fotos = [];
        f.docs.set(arquivada, { data: { ...foto }, versao: 1 });
      },
    ]);
    const { ctx, lines } = ctxFor(f.db, true);
    await runArquivoAcesso(calado)(ctx);

    expect(f.updates.map((u) => u.path)).toEqual([`arquivos/${H('b')}`]);
    expect(pulos(lines, 'compartilhado').map((l) => l.path)).toEqual([`arquivos/${X}`]);
  });

  it('a photo archived the whole time is counted once, and its odd refs logged once', async () => {
    const f = fakeDb({
      ...base(),
      'produtos/p1': { fotos: [] },
      [arquivada]: { ...foto, arquivo200pxOuterRef: 7 },
    });
    const { ctx, lines } = ctxFor(f.db, false);
    await runArquivoAcesso(calado)(ctx);
    const resumo = lines.find((l) => l.reason === 'resumo')?.value as {
      achados: { fotosReferencia: number; refsDeProduto: number; refsIlegiveis: number };
    };
    expect(resumo.achados).toMatchObject({
      fotosReferencia: 1,
      refsDeProduto: 1,
      refsIlegiveis: 1,
    });
    expect(pulos(lines, 'ref-ilegivel')).toHaveLength(1);
  });
});

describe('arquivo-acesso: dry-run (the default)', () => {
  it('writes nothing, and logs the stamp list, the shared and the unreferenced records', async () => {
    const f = fakeDb(corpus());
    const { ctx, lines, writer } = ctxFor(f.db, false);
    const linhas: string[] = [];

    await expect(runArquivoAcesso((l) => linhas.push(l))(ctx)).resolves.toEqual({
      docsScanned: 9,
      docsChanged: 2,
    });

    expect(f.updates).toEqual([]);
    expect(writer.committed).toBe(0);
    // e: named by a message only. f: named by a pending-contact copy only.
    expect(mudancas(lines)).toEqual([
      { kind: 'change', path: `arquivos/${H('e')}`, field: 'acesso', from: null, to: 'mensagem' },
      { kind: 'change', path: `arquivos/${H('f')}`, field: 'acesso', from: null, to: 'mensagem' },
    ]);
    // a: gallery photo + a message. d: archived photo (fotosReferencia) + a message.
    expect(pulos(lines, 'compartilhado').map((l) => l.path)).toEqual([
      `arquivos/${H('a')}`,
      `arquivos/${H('d')}`,
    ]);
    expect(pulos(lines, 'sem-referencia').map((l) => l.path)).toEqual([`arquivos/${H('0')}`]);

    const texto = linhas.join('\n');
    expect(texto).toContain('GATES: G-a = 0, G-b = 0');
    expect(texto).toContain('2 to stamp');
    expect(texto).toMatch(/2 L1 {3}marcar/);
    expect(texto).toMatch(/2 L2 {3}compartilhado/);
    // f is to be stamped and its object sits directly at media/<name>.
    expect(texto).toMatch(/1 restricted \(or to be\) whose object sits directly at media\/<name>/);
  });

  it('the first row of the log names the project the run read', async () => {
    const f = fakeDb(corpus());
    const { ctx, lines } = ctxFor(f.db, false);
    await runArquivoAcesso(calado)(ctx);
    expect(lines[0]).toEqual({
      kind: 'skip',
      path: '(execucao)',
      field: 'projeto',
      value: PROJETO,
      reason: 'projeto',
    });
  });

  it('the log never holds a download token', async () => {
    const f = fakeDb(corpus());
    const { ctx, lines } = ctxFor(f.db, false);
    await runArquivoAcesso(calado)(ctx);
    expect(JSON.stringify(lines)).not.toContain('tok-de-teste');
    // The object name is there; only the token is not.
    expect(JSON.stringify(lines)).toContain('"objeto":"media/0"');
  });

  it('the report row carries the whole census', async () => {
    const f = fakeDb(corpus());
    const { ctx, lines } = ctxFor(f.db, false);
    await runArquivoAcesso(calado)(ctx);
    const resumo = lines.find((l) => l.reason === 'resumo')?.value as {
      relatorio: { porClasse: Record<string, number>; arquivos: number };
      achados: Record<string, unknown>;
    };
    expect(resumo.relatorio.porClasse).toEqual({
      'ja-marcado': 0,
      'restrito-por-regra': 1,
      produto: 3,
      compartilhado: 2,
      'produto-por-forma': 0,
      marcar: 2,
      'sem-referencia': 1,
    });
    expect(resumo.achados).toMatchObject({
      produtos: 1,
      tabMedi: 1,
      fotosReferencia: 1,
      mensagens: 4,
      refsDeProduto: 5,
      refsSoTolerante: 0,
      refsForaDoPadrao: 0,
      gateB: [],
      copiasPorPai: { whatsappVinculos: 1 },
    });
  });
});

describe('arquivo-acesso: the gates and the odd refs', () => {
  it('G-a: a record the classifier recognises AND a product names is listed with its id', async () => {
    const f = fakeDb({
      'produtos/p1': { fotos: [{ arquivoOuterRef: `documents/arquivos/${H('a')}` }] },
      [`arquivos/${H('a')}`]: { filepath: 'whatsapp/contaA/conv1', url: url('media/whatsapp/a') },
      // NEAR-MISS: recognised, named by nobody on the product side.
      [`arquivos/${H('b')}`]: { filepath: 'whatsapp/contaA/conv1' },
    });
    const { ctx, lines } = ctxFor(f.db, false);
    const linhas: string[] = [];
    await runArquivoAcesso((l) => linhas.push(l))(ctx);

    expect(pulos(lines, 'G-a:restrito+produto').map((l) => l.path)).toEqual([`arquivos/${H('a')}`]);
    const texto = linhas.join('\n');
    expect(texto).toContain('⛔ GATES NOT MET: G-a = 1, G-b = 0');
    expect(texto).toContain(`      ${H('a')}`);
    expect(texto).not.toContain(`      ${H('b')}`);
  });

  it('G-b: an owner whose own id reads like a message-media id is listed', async () => {
    const f = fakeDb({
      'produtos/chat': { fotos: [] },
      'produtos/wa_7': {},
      'tabMedi/wa': {},
      // NEAR-MISSES
      'produtos/chats': {},
      'tabMedi/wa1': {},
    });
    const { ctx, lines } = ctxFor(f.db, false);
    const linhas: string[] = [];
    await runArquivoAcesso((l) => linhas.push(l))(ctx);

    expect(pulos(lines, 'G-b:dono-com-id-de-mensagem').map((l) => l.path)).toEqual([
      'produtos/chat',
      'produtos/wa_7',
      'tabMedi/wa',
    ]);
    expect(linhas.join('\n')).toContain('⛔ GATES NOT MET: G-a = 0, G-b = 3');
  });

  it('a message-shaped id the classifier does not recognise is counted and listed, by verdict', async () => {
    const C = `chat_${H('a')}`;
    const f = fakeDb({
      'chat/c1/mensagem/m1': { anexoStorage: 'arquivos/wa_def' },
      // Counted: a message names it (to be stamped), and nobody names it (left as it is).
      'arquivos/wa_def': { filepath: 'media', url: url('media/wa_def') },
      [`arquivos/${C}`]: { filepath: 'chat/x' },
      'arquivos/wa_solto': {},
      // ⚠️ NEAR-MISSES: the folder confirms the id; the stamp is there; not the id shape.
      'arquivos/wa_ok': { filepath: 'whatsapp/contaA' },
      'arquivos/wa_marcado': { filepath: 'media', acesso: 'mensagem' },
      [`arquivos/${H('b')}`]: { filepath: 'media' },
    });
    const { ctx, lines } = ctxFor(f.db, false);
    const linhas: string[] = [];
    await runArquivoAcesso((l) => linhas.push(l))(ctx);

    expect(pulos(lines, 'id-de-mensagem-nao-reconhecido:marcar')).toEqual([
      {
        kind: 'skip',
        path: 'arquivos/wa_def',
        field: 'acesso',
        value: { pasta: 'media', objeto: 'media/wa_def', filetype: null, uploadState: null },
        reason: 'id-de-mensagem-nao-reconhecido:marcar',
      },
    ]);
    expect(
      pulos(lines, 'id-de-mensagem-nao-reconhecido:sem-referencia').map((l) => l.path),
    ).toEqual([`arquivos/${C}`, 'arquivos/wa_solto']);
    // Nothing else got such a row, and the stamp list still holds the first one.
    const reasons = lines.map((l) => String(l.reason));
    expect(reasons.filter((r) => r.startsWith('id-de-mensagem-nao-reconhecido'))).toHaveLength(3);
    expect(mudancas(lines).map((l) => l.path)).toEqual(['arquivos/wa_def']);

    const texto = linhas.join('\n');
    expect(texto).toMatch(
      / 3 message-shaped ids \(wa_…, chat_<128hex>\) the classifier does NOT recognise: 1 to be stamped, 2 left without a stamp\n {6} {7}2 sem-referencia\n/,
    );
    const resumo = lines.find((l) => l.reason === 'resumo')?.value as {
      relatorio: { idsDeMensagemNaoReconhecidos: unknown };
    };
    expect(resumo.relatorio.idsDeMensagemNaoReconhecidos).toEqual({
      aMarcar: 1,
      semCarimbo: 2,
      semCarimboPorClasse: { 'sem-referencia': 2 },
    });
  });

  it('a corpus with no such id reports the line as 0', async () => {
    const f = fakeDb(corpus());
    const linhas: string[] = [];
    await runArquivoAcesso((l) => linhas.push(l))(ctxFor(f.db, false).ctx);
    expect(linhas.join('\n')).toMatch(
      / 0 message-shaped ids \(wa_…, chat_<128hex>\) the classifier does NOT recognise: 0 to be stamped, 0 left without a stamp/,
    );
  });

  it('an owner media field in another shape is counted and listed', async () => {
    const f = fakeDb({
      'produtos/p1': { fotos: { 0: { arquivoOuterRef: 'documents/arquivos/idX' } } },
      'tabMedi/t1': { fotos: ['arquivos/idY'] },
      // NEAR-MISS: well-formed, reports nothing.
      'produtos/p2': { fotos: [{ arquivoOuterRef: 'documents/arquivos/idZ' }], videos: [] },
    });
    const { ctx, lines } = ctxFor(f.db, false);
    const linhas: string[] = [];
    await runArquivoAcesso((l) => linhas.push(l))(ctx);

    expect(pulos(lines, 'ref-ilegivel').map((l) => [l.path, l.field])).toEqual([
      ['produtos/p1', 'fotos'],
      ['tabMedi/t1', 'fotos[0]'],
    ]);
    expect(linhas.join('\n')).toMatch(/ 2 product ref fields holding a value no reader takes/);
  });

  it('a ref only the lenient reader understands still protects its file, and is counted', async () => {
    const f = fakeDb({
      'produtos/p1': {
        fotos: [{ arquivoOuterRef: 'idNu', arquivo200pxOuterRef: 'legado/idNu_200' }],
      },
      'chat/c1/mensagem/m1': { anexoStorage: 'arquivos/idNu' },
      'chat/c1/mensagem/m2': { anexoStorage: 'arquivos/idNu_200' },
      'arquivos/idNu': { filepath: 'chat' },
      'arquivos/idNu_200': { filepath: 'resize200px' },
    });
    const { ctx, lines } = ctxFor(f.db, true);
    const linhas: string[] = [];
    await runArquivoAcesso((l) => linhas.push(l))(ctx);

    expect(f.updates).toEqual([]);
    expect(pulos(lines, 'compartilhado')).toHaveLength(2);
    expect(pulos(lines, 'ref-so-tolerante')).toEqual([
      {
        kind: 'skip',
        path: 'produtos/p1',
        field: 'fotos[0].arquivoOuterRef',
        value: 'idNu',
        reason: 'ref-so-tolerante',
      },
      {
        kind: 'skip',
        path: 'produtos/p1',
        field: 'fotos[0].arquivo200pxOuterRef',
        value: 'idNu_200',
        reason: 'ref-so-tolerante',
      },
    ]);
    expect(linhas.join('\n')).toMatch(/2 of them understood by the lenient reader ONLY/);
  });

  it('a message ref in neither encoding is reported and NOT counted as a reference', async () => {
    const f = fakeDb({
      'chat/c1/mensagem/m1': { anexoStorage: 'idNu' },
      'chat/c1/mensagem/m2': { video: { video: 'arquivos/idOk' } },
      'arquivos/idNu': { filepath: 'chat' },
      'arquivos/idOk': { filepath: 'chat' },
    });
    const { ctx, lines } = ctxFor(f.db, true);
    const linhas: string[] = [];
    await runArquivoAcesso((l) => linhas.push(l))(ctx);

    expect(f.updates.map((u) => u.path)).toEqual(['arquivos/idOk']);
    expect(pulos(lines, 'ref-fora-do-padrao')).toEqual([
      {
        kind: 'skip',
        path: 'chat/c1/mensagem/m1',
        field: 'anexoStorage',
        value: 'idNu',
        reason: 'ref-fora-do-padrao',
      },
    ]);
    expect(linhas.join('\n')).toContain('1 message media ref(s) in an unknown encoding');
  });
});

describe('arquivo-acesso: --apply', () => {
  it('stamps exactly the stamp list, each write guarded by ITS OWN snapshot updateTime', async () => {
    const f = fakeDb(corpus());
    const { ctx, lines, writer } = ctxFor(f.db, true);

    await expect(runArquivoAcesso(calado)(ctx)).resolves.toEqual({
      docsScanned: 9,
      docsChanged: 2,
    });

    expect(f.updates).toEqual([
      {
        path: `arquivos/${H('e')}`,
        data: { acesso: 'mensagem' },
        precondition: { lastUpdateTime: { caminho: `arquivos/${H('e')}`, versao: 1 } },
      },
      {
        path: `arquivos/${H('f')}`,
        data: { acesso: 'mensagem' },
        precondition: { lastUpdateTime: { caminho: `arquivos/${H('f')}`, versao: 1 } },
      },
    ]);
    expect(writer.committed).toBe(2);
    expect(mudancas(lines)).toHaveLength(2);
    // Nothing but the stamp changed on the record.
    expect(f.docs.get(`arquivos/${H('e')}`)?.data).toEqual({
      filepath: 'chat',
      url: url(`media/chat/${H('e')}`),
      filetype: 'image',
      acesso: 'mensagem',
    });
    // ⚠️ The shared, the product and the unreferenced records were left alone.
    for (const id of [H('a'), `${H('a')}_200`, H('b'), `t1_${H('c')}`, H('d'), H('0'), 'wa_1']) {
      expect(f.docs.get(`arquivos/${id}`)?.data.acesso, id).toBeUndefined();
    }
  });

  it('IDEMPOTENT: a second --apply writes nothing', async () => {
    const f = fakeDb(corpus());
    await runArquivoAcesso(calado)(ctxFor(f.db, true).ctx);
    const escritas = f.updates.length;

    const segunda = ctxFor(f.db, true);
    await expect(runArquivoAcesso(calado)(segunda.ctx)).resolves.toEqual({
      docsScanned: 9,
      docsChanged: 0,
    });
    expect(f.updates).toHaveLength(escritas);
    expect(mudancas(segunda.lines)).toEqual([]);
    const resumo = segunda.lines.find((l) => l.reason === 'resumo')?.value as {
      relatorio: { porClasse: Record<string, number> };
    };
    expect(resumo.relatorio.porClasse['ja-marcado']).toBe(2);
    expect(resumo.relatorio.porClasse.marcar).toBe(0);
  });

  it('a later run stamps only what appeared since', async () => {
    const f = fakeDb(corpus());
    await runArquivoAcesso(calado)(ctxFor(f.db, true).ctx);
    // A new message attaches an old, unmarked record.
    f.docs.set('chat/c9/mensagem/m9', {
      data: { anexoStorage: `arquivos/${H('0')}` },
      versao: 1,
    });
    const depois = ctxFor(f.db, true);
    await runArquivoAcesso(calado)(depois.ctx);
    expect(mudancas(depois.lines).map((l) => l.path)).toEqual([`arquivos/${H('0')}`]);
  });
});

describe('arquivo-acesso: a lost precondition', () => {
  const alvo = `arquivos/${H('e')}`;

  it('re-reads, re-decides and retries with the NEW updateTime when the stamp is still wanted', async () => {
    const f = fakeDb(corpus());
    // Another writer touches an unrelated field right before the stamp lands.
    f.antesDeGravar.set(alvo, [
      () => {
        const doc = f.docs.get(alvo)!;
        doc.data.filetype = 'video';
        doc.versao += 1;
      },
    ]);
    const { ctx, lines } = ctxFor(f.db, true);
    await runArquivoAcesso(calado)(ctx);

    const tentativas = f.updates.filter((u) => u.path === alvo);
    expect(tentativas.map((u) => u.precondition)).toEqual([
      { lastUpdateTime: { caminho: alvo, versao: 1 } },
      { lastUpdateTime: { caminho: alvo, versao: 2 } },
    ]);
    // The re-read is projected like the walk, and the other writer's value survived.
    expect(f.releituras).toEqual([{ paths: [alvo], fieldMask: [...ARQUIVO_CAMPOS] }]);
    expect(f.docs.get(alvo)?.data).toMatchObject({ filetype: 'video', acesso: 'mensagem' });
    expect(mudancas(lines).map((l) => l.path)).toContain(alvo);
  });

  it('does NOT stamp when the re-read record no longer calls for it', async () => {
    const f = fakeDb(corpus());
    // Meanwhile the record moved under a folder the classifier already recognises.
    f.antesDeGravar.set(alvo, [
      () => {
        const doc = f.docs.get(alvo)!;
        doc.data.filepath = 'whatsapp/contaA';
        doc.versao += 1;
      },
    ]);
    const { ctx, lines } = ctxFor(f.db, true);
    const resumo = await runArquivoAcesso(calado)(ctx);

    expect(f.updates.filter((u) => u.path === alvo)).toHaveLength(1);
    expect(f.docs.get(alvo)?.data.acesso).toBeUndefined();
    expect(pulos(lines, 'reclassificado:restrito-por-regra').map((l) => l.path)).toEqual([alvo]);
    expect(mudancas(lines).map((l) => l.path)).toEqual([`arquivos/${H('f')}`]);
    expect(resumo.docsChanged).toBe(1);
  });

  it('skips a record another run stamped meanwhile, as ja-marcado', async () => {
    const f = fakeDb(corpus());
    f.antesDeGravar.set(alvo, [
      () => {
        const doc = f.docs.get(alvo)!;
        doc.data.acesso = 'mensagem';
        doc.versao += 1;
      },
    ]);
    const { ctx, lines } = ctxFor(f.db, true);
    await runArquivoAcesso(calado)(ctx);
    expect(f.updates.filter((u) => u.path === alvo)).toHaveLength(1);
    expect(pulos(lines, 'reclassificado:ja-marcado').map((l) => l.path)).toEqual([alvo]);
  });

  it('documented limit: a stamp that lands while its update reports code 9 is a skip row, not in the stamp list', async () => {
    const f = fakeDb(corpus());
    // The commit lands and the caller is told the precondition failed: how the
    // SDK's own retry of a commit whose acknowledgement was lost ends.
    f.antesDeGravar.set(alvo, [
      () => {
        const doc = f.docs.get(alvo)!;
        doc.data.acesso = 'mensagem';
        doc.versao += 1;
      },
    ]);
    f.erros.set(alvo, [code(9)]);
    const { ctx, lines } = ctxFor(f.db, true);
    await runArquivoAcesso(calado)(ctx);

    // This run's own stamp is in the database, and its row is a skip.
    expect(f.docs.get(alvo)?.data.acesso).toBe('mensagem');
    expect(pulos(lines, 'reclassificado:ja-marcado').map((l) => l.path)).toEqual([alvo]);
    // So the list `--revert` reads leaves it out. ⚠️ NEAR-MISS: the stamp of
    // the same run that was acknowledged IS listed.
    const { ids } = lerCarimbosDoLog(lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
    expect(ids).not.toContain(H('e'));
    expect(ids).toEqual([H('f')]);
  });

  it('a record that vanished is skipped and NEVER recreated', async () => {
    const f = fakeDb(corpus());
    f.antesDeGravar.set(alvo, [() => f.docs.delete(alvo)]);
    const { ctx, lines } = ctxFor(f.db, true);
    await runArquivoAcesso(calado)(ctx);

    expect(f.docs.has(alvo)).toBe(false);
    expect(pulos(lines, 'deleted').map((l) => l.path)).toEqual([alvo]);
    expect(mudancas(lines).map((l) => l.path)).toEqual([`arquivos/${H('f')}`]);
  });

  it('a record that vanished between the lost write and the re-read is skipped too', async () => {
    const f = fakeDb(corpus());
    f.erros.set(alvo, [code(9)]);
    f.antesDeGravar.set(alvo, [() => f.docs.delete(alvo)]);
    const { ctx, lines } = ctxFor(f.db, true);
    await runArquivoAcesso(calado)(ctx);
    expect(f.docs.has(alvo)).toBe(false);
    expect(pulos(lines, 'deleted').map((l) => l.path)).toEqual([alvo]);
  });

  it(`gives up after ${TENTATIVAS} attempts on a record that keeps changing`, async () => {
    const f = fakeDb(corpus());
    const mexer = () => {
      f.docs.get(alvo)!.versao += 1;
    };
    f.antesDeGravar.set(
      alvo,
      Array.from({ length: TENTATIVAS + 2 }, () => mexer),
    );
    const { ctx, lines } = ctxFor(f.db, true);
    await runArquivoAcesso(calado)(ctx);

    expect(f.updates.filter((u) => u.path === alvo)).toHaveLength(TENTATIVAS);
    expect(f.docs.get(alvo)?.data.acesso).toBeUndefined();
    expect(pulos(lines, 'changed-since-read').map((l) => l.path)).toEqual([alvo]);
  });

  it('⚠️ NEAR-MISS: any other error is rethrown, after the stamps that landed are logged', async () => {
    const f = fakeDb(corpus());
    const fault = code(14);
    f.erros.set(`arquivos/${H('f')}`, [fault]);
    const { ctx, lines } = ctxFor(f.db, true);

    await expect(runArquivoAcesso(calado)(ctx)).rejects.toBe(fault);
    expect(mudancas(lines).map((l) => l.path)).toEqual([alvo]);
    expect(lines.some((l) => l.reason === 'resumo')).toBe(false);
  });

  it('⚠️ NEAR-MISS: a string code "9" is not a lost precondition', async () => {
    const f = fakeDb(corpus());
    const estranho = Object.assign(new Error('code "9"'), { code: '9' });
    f.erros.set(alvo, [estranho]);
    await expect(runArquivoAcesso(calado)(ctxFor(f.db, true).ctx)).rejects.toBe(estranho);
  });
});

describe('arquivo-acesso: --revert', () => {
  const E = `arquivos/${H('e')}`;
  const F = `arquivos/${H('f')}`;

  async function carimbado() {
    const f = fakeDb(corpus());
    await runArquivoAcesso(calado)(ctxFor(f.db, true).ctx);
    f.updates.length = 0;
    f.releituras.length = 0;
    return f;
  }

  it('dry-run: lists what it would remove and writes nothing', async () => {
    const f = await carimbado();
    const { ctx, lines } = ctxFor(f.db, false);
    await expect(runRevert([H('e'), H('f')], calado)(ctx)).resolves.toEqual({
      docsScanned: 2,
      docsChanged: 2,
    });
    expect(f.updates).toEqual([]);
    expect(f.docs.get(E)?.data.acesso).toBe('mensagem');
    expect(mudancas(lines)).toEqual([
      { kind: 'change', path: E, field: 'acesso', from: 'mensagem', to: null },
      { kind: 'change', path: F, field: 'acesso', from: 'mensagem', to: null },
    ]);
  });

  it('--apply: removes the field, guarded, and leaves the rest of the record', async () => {
    const f = await carimbado();
    const { ctx } = ctxFor(f.db, true);
    await runRevert([H('e'), H('f')], calado)(ctx);

    expect(f.updates.map((u) => [u.path, u.precondition])).toEqual([
      [E, { lastUpdateTime: { caminho: E, versao: 2 } }],
      [F, { lastUpdateTime: { caminho: F, versao: 2 } }],
    ]);
    expect(f.docs.get(E)?.data).toEqual({
      filepath: 'chat',
      url: url(`media/chat/${H('e')}`),
      filetype: 'image',
    });
    expect('acesso' in f.docs.get(F)!.data).toBe(false);
    // The listed documents are read projected to the stamp alone.
    expect(f.releituras[0]).toEqual({ paths: [E, F], fieldMask: ['acesso'] });
  });

  it('skips a record with no stamp, a missing one, and never recreates it', async () => {
    const f = await carimbado();
    const semCarimbo = `arquivos/${H('0')}`;
    const { ctx, lines } = ctxFor(f.db, true);
    await expect(runRevert([H('0'), 'nunca-existiu', H('e')], calado)(ctx)).resolves.toEqual({
      docsScanned: 3,
      docsChanged: 1,
    });
    expect(f.updates.map((u) => u.path)).toEqual([E]);
    expect(pulos(lines, 'sem-carimbo').map((l) => l.path)).toEqual([semCarimbo]);
    expect(pulos(lines, 'ausente').map((l) => l.path)).toEqual(['arquivos/nunca-existiu']);
    expect(f.docs.has('arquivos/nunca-existiu')).toBe(false);
  });

  it('a lost precondition re-reads and re-decides', async () => {
    const f = await carimbado();
    // Someone already removed the stamp from E; F only had another field touched.
    f.antesDeGravar.set(E, [
      () => {
        const doc = f.docs.get(E)!;
        delete doc.data.acesso;
        doc.versao += 1;
      },
    ]);
    f.antesDeGravar.set(F, [
      () => {
        f.docs.get(F)!.versao += 1;
      },
    ]);
    const { ctx, lines } = ctxFor(f.db, true);
    await runRevert([H('e'), H('f')], calado)(ctx);

    expect(pulos(lines, 'reclassificado:sem-carimbo').map((l) => l.path)).toEqual([E]);
    expect(mudancas(lines).map((l) => l.path)).toEqual([F]);
    expect(f.updates.filter((u) => u.path === F)).toHaveLength(2);
    expect('acesso' in f.docs.get(F)!.data).toBe(false);
  });

  it('a revert followed by --apply stamps the same records again', async () => {
    const f = await carimbado();
    await runRevert([H('e'), H('f')], calado)(ctxFor(f.db, true).ctx);
    const denovo = ctxFor(f.db, true);
    await runArquivoAcesso(calado)(denovo.ctx);
    expect(mudancas(denovo.lines).map((l) => l.path)).toEqual([E, F]);
  });

  it('reads more ids than one batch', async () => {
    const semente: Record<string, Record<string, unknown>> = {};
    const ids = Array.from({ length: 650 }, (_, i) => `id${String(i).padStart(4, '0')}`);
    for (const id of ids) semente[`arquivos/${id}`] = { acesso: 'mensagem' };
    const f = fakeDb(semente);
    await expect(runRevert(ids, calado)(ctxFor(f.db, true).ctx)).resolves.toEqual({
      docsScanned: 650,
      docsChanged: 650,
    });
    expect(f.releituras.map((r) => r.paths.length)).toEqual([300, 300, 50]);
    expect([...f.docs.values()].some((d) => 'acesso' in d.data)).toBe(false);
  });
});

describe('separarRevert / lerLogDeRevert', () => {
  it('strips --revert in both spellings and leaves the shared flags', () => {
    expect(separarRevert(['--project', 'p', '--revert', 'out/a.jsonl', '--apply'])).toEqual({
      revert: 'out/a.jsonl',
      resto: ['--project', 'p', '--apply'],
    });
    expect(separarRevert(['--revert=out/a.jsonl', '--project', 'p'])).toEqual({
      revert: 'out/a.jsonl',
      resto: ['--project', 'p'],
    });
    expect(separarRevert(['--project', 'p'])).toEqual({ revert: null, resto: ['--project', 'p'] });
  });

  it.each([[['--revert']], [['--revert', '--apply']], [['--revert=']], [['--revert', ' ']]])(
    'refuses %j',
    (argv) => expect(() => separarRevert(argv)).toThrow(MigrationArgError),
  );

  it('⚠️ NEAR-MISS: a lookalike flag is left for the shared parser to refuse', () => {
    expect(separarRevert(['--reverter', 'x']).resto).toEqual(['--reverter', 'x']);
  });

  it('reads the stamps of an --apply log, and refuses a dry-run log or a missing file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arquivo-acesso-'));
    const carimbo = (id: string) =>
      JSON.stringify({ kind: 'change', path: `arquivos/${id}`, field: 'acesso', to: 'mensagem' });
    const aplicado = join(dir, '2026-12-28T00-00-00-000Z-arquivo-acesso.jsonl');
    writeFileSync(aplicado, `${carimbo('a1')}\n${carimbo('b2')}\n`);
    expect(lerLogDeRevert(aplicado, PROJETO)).toEqual(['a1', 'b2']);

    const ensaio = join(dir, '2026-12-28T00-00-00-000Z-arquivo-acesso-dryrun.jsonl');
    writeFileSync(ensaio, `${carimbo('a1')}\n`);
    expect(() => lerLogDeRevert(ensaio, PROJETO)).toThrow(MigrationArgError);
    expect(() => lerLogDeRevert(join(dir, 'nao-existe.jsonl'), PROJETO)).toThrow(MigrationArgError);
  });

  it('reverts the log of a real run on the SAME project, and refuses it on another', async () => {
    // The log a run writes, as the runner writes it: one JSON row per line.
    const f = fakeDb(corpus());
    const { ctx, lines } = ctxFor(f.db, true);
    await runArquivoAcesso(calado)(ctx);
    const dir = mkdtempSync(join(tmpdir(), 'arquivo-acesso-'));
    const log = join(dir, '2026-12-28T00-00-00-000Z-arquivo-acesso.jsonl');
    writeFileSync(log, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));

    expect(lerLogDeRevert(log, PROJETO)).toEqual([H('e'), H('f')]);
    // ⚠️ NEAR-MISSES: a copy of the project, another case, padding.
    for (const outro of [`${PROJETO}-staging`, PROJETO.toUpperCase(), `${PROJETO} `, 'projeto']) {
      expect(() => lerLogDeRevert(log, outro), outro).toThrow(
        /was written for project projeto-de-teste, not /,
      );
      expect(() => lerLogDeRevert(log, outro), outro).toThrow(MigrationArgError);
    }
  });

  it('a log that names no project is read, with a warning to the operator', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arquivo-acesso-'));
    const log = join(dir, '2026-12-28T00-00-00-000Z-arquivo-acesso.jsonl');
    writeFileSync(
      log,
      `${JSON.stringify({ kind: 'change', path: 'arquivos/a1', field: 'acesso', to: 'mensagem' })}\n`,
    );
    const avisos: string[] = [];
    const espiao = vi.spyOn(console, 'log').mockImplementation((l: string) => {
      avisos.push(l);
    });
    try {
      expect(lerLogDeRevert(log, 'qualquer-projeto')).toEqual(['a1']);
    } finally {
      espiao.mockRestore();
    }
    expect(avisos.join('\n')).toContain(
      'names no project: make sure it was written for qualquer-projeto',
    );
  });
});
