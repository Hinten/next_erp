import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeEstoqueUid } from '@delfrance/schemas';
import {
  ferramentasDeCatalogo,
  novaMemoriaDoTurno,
  RecusaAtendenteError,
  type ContextoAtendente,
} from '.';

type Doc = Record<string, unknown>;

/** Enough of Firestore for these reads: equality, `in`, the name range and `getAll`. */
function banco(docs: Record<string, Doc>) {
  const opcoes: unknown[] = [];
  const snap = (path: string) => ({
    id: path.slice(path.lastIndexOf('/') + 1),
    exists: path in docs,
    data: () => docs[path],
    ref: ref(path),
  });
  function ref(path: string) {
    const partes = path.split('/');
    return {
      path,
      id: partes.at(-1),
      parent: {
        parent: partes.length > 2 ? { id: partes.at(-3), parent: { path: partes[0] } } : null,
      },
    };
  }
  type Filtro = (d: Doc) => boolean;
  function consulta(aceita: (path: string) => boolean, filtros: Filtro[] = [], max = Infinity) {
    return {
      where(campo: string, op: string, valor: unknown) {
        const f: Filtro = (d) => {
          const v = d[campo];
          if (op === '==') return v === valor;
          if (op === 'in') return (valor as unknown[]).includes(v);
          if (typeof v !== 'string') return false;
          return op === '>=' ? v >= String(valor) : v <= String(valor);
        };
        return consulta(aceita, [...filtros, f], max);
      },
      orderBy: () => consulta(aceita, filtros, max),
      limit: (n: number) => consulta(aceita, filtros, n),
      ler() {
        const achados = Object.keys(docs)
          .filter((p) => aceita(p) && filtros.every((f) => f(docs[p]!)))
          .slice(0, max)
          .map(snap);
        return { docs: achados, size: achados.length };
      },
    };
  }
  const tx = {
    get: async (alvo: { path?: string; ler?: () => unknown }) =>
      alvo.ler ? alvo.ler() : snap(alvo.path!),
    getAll: async (...refs: { path: string }[]) => refs.map((r) => snap(r.path)),
  };
  const db = {
    collection: (caminho: string) => ({
      ...consulta((p) => p.slice(0, p.lastIndexOf('/')) === caminho),
      doc: (id: string) => ref(`${caminho}/${id}`),
    }),
    collectionGroup: (nome: string) => consulta((p) => p.split('/').at(-2) === nome),
    runTransaction: (fn: (t: typeof tx) => unknown, o: unknown) => {
      opcoes.push(o);
      return fn(tx);
    },
  };
  return { db: db as unknown as Firestore, opcoes };
}

const COR = 'documents/grupoDeVariacoes/cor/variacoes/';
const TAM = 'documents/grupoDeVariacoes/tam/variacoes/';
const estoque = (id: string, quantidade: number, quantidadeReservada = 0, deposito = 'D1') => ({
  [`produtos/${id}/estoques/${makeEstoqueUid(id, deposito)}`]: {
    depositoOuterRef: `documents/depositos/${deposito}`,
    parentId: id,
    quantidade,
    quantidadeReservada,
  },
});
const foto = (id: string, variantePath: string | null = null) => ({
  arquivoOuterRef: `documents/arquivos/${id}`,
  arquivoJpegOuterRef: `documents/arquivos/${id}_jpeg`,
  arquivo400pxOuterRef: `documents/arquivos/${id}_400`,
  variantePath,
});

/** Everything a customer must never read is in here, so no answer may carry it. */
const SEGREDOS = {
  custo: 11.11,
  codigoFornecedor: 'FORNECEDOR-SECRETO',
  observacoesInternas: 'NOTA-INTERNA',
};

/** As this app saves it: with no `name`. */
const medida = (id: string, value_name: string) => ({
  id,
  value_name,
  unit_id: 'cm',
});
const grade = (peito: string) => ({
  tabelas: [
    {
      id: '123',
      tipo: 'BODY_MEASURE',
      main_attribute_id: 'SIZE',
      attributes: [{ id: 'GENDER', value_name: 'Feminino' }],
      rows: [
        {
          varianteUid: `${TAM}p`,
          attributes: [
            { id: 'SIZE', value_name: 'P' },
            medida('CHEST_CIRCUMFERENCE_FROM', peito),
            medida('CHEST_CIRCUMFERENCE_TO', '94'),
          ],
        },
      ],
    },
  ],
});

function catalogo(): Record<string, Doc> {
  return {
    'grupoDeVariacoes/cor': {
      nome: 'Cor',
      ordem: 1,
      variacoes: [{ id: 'preta', nome: 'Preta', codigo: 'PT' }],
    },
    'grupoDeVariacoes/tam': {
      nome: 'Tamanho',
      ordem: 2,
      variacoes: [
        { id: 'p', nome: 'P', codigo: 'P' },
        { id: 'm', nome: 'M', codigo: 'M' },
      ],
    },
    'produtos/cam': {
      ...SEGREDOS,
      nome: 'Camiseta básica',
      sku: 'CAM',
      precos: { L1: { valor: 59.9 }, L2: { valor: 1.23 } },
      fotos: [foto('geral'), foto('preta', `${COR}preta`)],
      tabelaDeMedidasModaUid: 'documents/tabMedi/T1',
    },
    'produtos/cam/extraData/singleton': { descricao: 'Algodão macio.', marca: 'Marca' },
    'produtos/cam-p': {
      ...SEGREDOS,
      nome: 'Camiseta básica preta P',
      sku: 'CAM-P',
      paiId: 'cam',
      ordem: 1,
      variacoesUid: [`${TAM}p`, `${COR}preta`],
      // Stale: the parent's price is the one that counts.
      precos: { L1: { valor: 10 } },
    },
    'produtos/cam-m': {
      ...SEGREDOS,
      nome: 'Camiseta básica preta M',
      sku: 'CAM-M',
      paiId: 'cam',
      ordem: 2,
      variacoesUid: [`${COR}preta`, `${TAM}m`],
    },
    ...estoque('cam-p', 3, 1),
    ...estoque('cam-m', 2, 2),
    'arquivos/geral_jpeg': {
      filetype: 'image',
      filename: 'g.jpeg',
      url: 'https://exemplo.test/geral.jpeg',
    },
    'arquivos/preta_jpeg': {
      filetype: 'image',
      filename: 'a.jpeg',
      url: 'https://exemplo.test/preta.jpeg',
    },
    'tabMedi/T1': {
      nome: 'Tabela interna',
      codigo: null,
      descricao: null,
      tabelasDeMedidasMercadoLivre: { contaSecreta: grade('90') },
    },
  };
}

function montar(docs = catalogo(), extra: Partial<ContextoAtendente> = {}) {
  const { db, opcoes } = banco(docs);
  const ctx: ContextoAtendente = {
    db,
    listaDePrecosId: 'L1',
    depositoId: 'D1',
    politicas: [],
    memoria: novaMemoriaDoTurno(),
    buscarTexto: async () => ({ ids: [], truncado: false }),
    ...extra,
  };
  const ferramentas = ferramentasDeCatalogo(ctx);
  const usar = (nome: string, args: Doc) => {
    const f = ferramentas[nome]!;
    return f.executar(f.schema.parse(args));
  };
  return { ctx, ferramentas, usar, opcoes };
}

beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

describe('buscar_produtos', () => {
  it('answers only the fields a customer may read', async () => {
    const { usar, ctx, opcoes } = montar();
    expect(await usar('buscar_produtos', { termo: 'CAM' })).toEqual({
      produtos: [{ produtoId: 'cam', nome: 'Camiseta básica', preco: 59.9, aPartirDe: false }],
      truncado: false,
    });
    expect(ctx.memoria.produtos).toEqual(
      new Map([['cam', { nome: 'Camiseta básica', preco: 59.9 }]]),
    );
    expect(opcoes).toEqual([{ readOnly: true }]);
  });

  it('answers the parent for a variation code, and says which variation it was', async () => {
    const { usar } = montar();
    const { produtos } = await usar('buscar_produtos', { termo: 'CAM-M' });
    expect(produtos).toEqual([
      expect.objectContaining({ produtoId: 'cam', variacaoId: 'cam-m', preco: 59.9 }),
    ]);
  });

  it('adds what the text search found, once per family', async () => {
    const { usar } = montar(
      { ...catalogo(), 'produtos/bone': { nome: 'Boné', precos: { L1: { valor: 30 } } } },
      { buscarTexto: async () => ({ ids: ['cam', 'bone', 'sumiu'], truncado: true }) },
    );
    const resposta = await usar('buscar_produtos', { termo: 'CAM' });
    expect((resposta.produtos as Doc[]).map((p) => p.produtoId)).toEqual(['cam', 'bone']);
    expect(resposta.truncado).toBe(true);
  });

  it('leaves out a hidden family, found by the parent, a variation or the text', async () => {
    const docs = catalogo();
    docs['produtos/cam']!.ocultarDaIa = true;
    const { usar, ctx } = montar(docs, {
      buscarTexto: async () => ({ ids: ['cam'], truncado: false }),
    });
    for (const termo of ['CAM', 'CAM-M', 'Camiseta'])
      expect(await usar('buscar_produtos', { termo })).toEqual({ produtos: [], truncado: false });
    expect(ctx.memoria.produtos.size).toBe(0);
  });

  it('keeps a family whose variation alone is marked: only the parent counts', async () => {
    const docs = catalogo();
    docs['produtos/cam-m']!.ocultarDaIa = true;
    const { produtos } = await montar(docs).usar('buscar_produtos', { termo: 'CAM-M' });
    expect(produtos).toHaveLength(1);
  });

  it('leaves out what has no price in the account’s list', async () => {
    const { usar } = montar(catalogo(), { listaDePrecosId: 'L3' });
    expect((await usar('buscar_produtos', { termo: 'CAM' })).produtos).toEqual([]);
  });

  it('answers "from" when the variations have prices of their own, and does not let it be quoted', async () => {
    const docs = catalogo();
    docs['produtos/cam']!.propagatePriceToChildren = false;
    docs['produtos/cam-m']!.precos = { L1: { valor: 20 } };
    const { usar, ctx } = montar(docs);
    expect((await usar('buscar_produtos', { termo: 'CAM' })).produtos).toEqual([
      { produtoId: 'cam', nome: 'Camiseta básica', preco: 10, aPartirDe: true },
    ]);
    expect(ctx.memoria.produtos.size).toBe(0);
  });

  it('does not let a price be quoted when a variation has none', async () => {
    const docs = catalogo();
    docs['produtos/cam']!.propagatePriceToChildren = false;
    const { usar, ctx } = montar(docs);
    expect((await usar('buscar_produtos', { termo: 'CAM' })).produtos).toEqual([
      { produtoId: 'cam', nome: 'Camiseta básica', preco: 10, aPartirDe: true },
    ]);
    expect(ctx.memoria.produtos.size).toBe(0);
  });

  it('points at a variation only when the term names that one', async () => {
    const docs = {
      ...catalogo(),
      'produtos/cam-p/variacaoMercadoLivre/a': { itemId: 'MLB1234567890' },
      'produtos/cam-m/variacaoMercadoLivre/b': { itemId: 'MLB1234567890' },
      'produtos/bone': { nome: 'Boné', filhoUnicoId: 'bone-u', precos: { L1: { valor: 30 } } },
      'produtos/bone-u': { nome: 'Boné', sku: 'BONE-U', paiId: 'bone' },
    };
    const { usar } = montar(docs);
    for (const termo of ['Camiseta', 'MLB1234567890', 'BONE-U']) {
      const { produtos } = await usar('buscar_produtos', { termo });
      expect(produtos).toHaveLength(1);
      expect((produtos as Doc[])[0]).not.toHaveProperty('variacaoId');
    }
    const { produtos } = await usar('buscar_produtos', { termo: 'Camiseta básica preta M' });
    expect(produtos).toEqual([expect.objectContaining({ variacaoId: 'cam-m' })]);
  });

  it('agrees with detalhar_produto about a family whose records contradict each other', async () => {
    const { usar, ctx } = montar({
      // One child, and the parent does not point at it.
      'produtos/k': { nome: 'Boné', precos: { L1: { valor: 5 } } },
      'produtos/k-u': { nome: 'Boné', paiId: 'k' },
      // A legacy root: no parent, written as an empty string.
      'produtos/raiz': { nome: 'Boné antigo', paiId: '', precos: { L1: { valor: 7 } } },
    });
    const { produtos } = await usar('buscar_produtos', { termo: 'Boné' });
    expect((produtos as Doc[]).map((p) => p.produtoId)).toEqual(['raiz']);
    expect([...ctx.memoria.produtos.keys()]).toEqual(['raiz']);
    await expect(usar('detalhar_produto', { produtoId: 'k' })).rejects.toThrow(
      RecusaAtendenteError,
    );
    expect(await usar('detalhar_produto', { produtoId: 'raiz' })).toMatchObject({ preco: 7 });
  });

  it('survives a legacy product with a broken field', async () => {
    const docs = catalogo();
    // A stored zero fails the schema, and means "no price" in this list.
    docs['produtos/cam']!.precos = { L1: { valor: 59.9 }, L2: { valor: 0 } };
    docs['produtos/ruim'] = { nome: 12, sku: 'CAM', precos: { L1: { valor: 5 } } };
    const { produtos } = await montar(docs).usar('buscar_produtos', { termo: 'CAM' });
    expect((produtos as Doc[]).map((p) => p.produtoId)).toEqual(['cam']);
  });

  it('says there is more when it shows only the first eight', async () => {
    const docs: Record<string, Doc> = {};
    for (let i = 0; i < 9; i++)
      docs[`produtos/p${i}`] = { nome: `Meia ${i}`, precos: { L1: { valor: 5 } } };
    const resposta = await montar(docs).usar('buscar_produtos', { termo: 'Meia' });
    expect(resposta.produtos).toHaveLength(8);
    expect(resposta.truncado).toBe(true);
  });

  it('refuses without a price list', async () => {
    const { usar } = montar(catalogo(), { listaDePrecosId: null });
    await expect(usar('buscar_produtos', { termo: 'CAM' })).rejects.toThrow(RecusaAtendenteError);
  });
});

describe('detalhar_produto', () => {
  it('answers only the fields a customer may read', async () => {
    const { usar, ctx } = montar();
    expect(await usar('detalhar_produto', { produtoId: 'cam' })).toEqual({
      produtoId: 'cam',
      nome: 'Camiseta básica',
      descricao: 'Algodão macio.',
      variacoes: [
        { produtoId: 'cam-p', nome: 'Preta / P', preco: 59.9, disponibilidade: 'disponivel' },
        // Two in stock, both reserved.
        { produtoId: 'cam-m', nome: 'Preta / M', preco: 59.9, disponibilidade: 'indisponivel' },
      ],
    });
    expect(ctx.memoria.produtos.get('cam-m')).toEqual({
      nome: 'Camiseta básica (Preta / M)',
      preco: 59.9,
    });
  });

  it('answers the whole family for a variation, with that variation’s photo', async () => {
    const { usar, ctx } = montar();
    const resposta = await usar('detalhar_produto', { produtoId: 'cam-m', enviarFoto: true });
    expect(resposta).toMatchObject({ produtoId: 'cam', foto: 'vai_com_a_resposta' });
    expect(JSON.stringify(resposta)).not.toContain('exemplo.test');
    expect(ctx.memoria.imagem).toEqual({
      arquivoId: 'preta_jpeg',
      url: 'https://exemplo.test/preta.jpeg',
    });
  });

  it('says there is no photo when no copy can be sent', async () => {
    const docs = catalogo();
    for (const id of ['geral_jpeg', 'preta_jpeg']) docs[`arquivos/${id}`]!.markedForDeletionAt = 1;
    const { usar, ctx } = montar(docs);
    expect(await usar('detalhar_produto', { produtoId: 'cam', enviarFoto: true })).toMatchObject({
      foto: 'nao_ha',
    });
    expect(ctx.memoria.imagem).toBeNull();
  });

  it('answers about the other variations when the options of one are broken', async () => {
    const docs = catalogo();
    docs['produtos/cam-p']!.variacoesUid = { 0: `${TAM}p` };
    docs['produtos/cam-m']!.variacoesUid = [`${COR}preta`, null, 7, `${TAM}m`];
    const { usar } = montar(docs);
    for (const produtoId of ['cam', 'cam-p', 'cam-m']) {
      const r = await usar('detalhar_produto', { produtoId, enviarFoto: true });
      expect(r.variacoes).toMatchObject([
        { produtoId: 'cam-p', nome: 'Camiseta básica preta P' },
        { produtoId: 'cam-m', nome: expect.stringContaining('Preta') },
      ]);
    }
  });

  it('gives the measures of the other sizes when the options of one are broken', async () => {
    const docs = catalogo();
    const certas = await montar(docs).usar('consultar_medidas', { produtoId: 'cam' });
    docs['produtos/cam-m']!.variacoesUid = 'M';
    const [tabela] = certas.tabelas as { linhas: unknown[] }[];
    expect(await montar(docs).usar('consultar_medidas', { produtoId: 'cam' })).toEqual({
      ...certas,
      tabelas: [{ ...tabela, linhas: tabela!.linhas.slice(0, 1) }],
    });
  });

  it('never sends the photo of another colour', async () => {
    const pedir = async (extra: Doc[]) => {
      const docs = catalogo();
      docs['grupoDeVariacoes/cor']!.variacoes = [
        { id: 'preta', nome: 'Preta', codigo: 'PT' },
        { id: 'azul', nome: 'Azul', codigo: 'AZ' },
      ];
      docs['produtos/cam-m']!.variacoesUid = [`${COR}azul`, `${TAM}m`];
      docs['produtos/cam']!.fotos = [foto('preta', `${COR}preta`), ...extra];
      const { usar, ctx } = montar(docs);
      const { foto: resultado } = await usar('detalhar_produto', {
        produtoId: 'cam-m',
        enviarFoto: true,
      });
      return [resultado, ctx.memoria.imagem?.arquivoId];
    };
    expect(await pedir([])).toEqual(['nao_ha', undefined]);
    // One with no tag is of the product, so it may go.
    expect(await pedir([foto('geral')])).toEqual(['vai_com_a_resposta', 'geral_jpeg']);
  });

  it('sends one picture per answer, and says so when a second is asked for', async () => {
    const { usar, ctx } = montar();
    const pedir = async (produtoId: string) =>
      (await usar('detalhar_produto', { produtoId, enviarFoto: true })).foto;
    expect(await pedir('cam-m')).toBe('vai_com_a_resposta');
    expect(await pedir('cam')).toBe('nao_vai_so_uma_por_resposta');
    expect(ctx.memoria.imagem?.arquivoId).toBe('preta_jpeg');
    expect(await pedir('cam-p')).toBe('vai_com_a_resposta');
  });

  it('finds the description on the only unit of a converted family', async () => {
    const docs: Record<string, Doc> = {
      'produtos/k': { nome: 'Boné', filhoUnicoId: 'k-u', precos: { L1: { valor: 5 } } },
      'produtos/k-u': { nome: 'Boné', paiId: 'k' },
      'produtos/k-u/extraData/singleton': { descricao: 'Da unidade.' },
    };
    const ver = async () =>
      (await montar(docs).usar('detalhar_produto', { produtoId: 'k' })).descricao;
    expect(await ver()).toBe('Da unidade.');
    docs['produtos/k/extraData/singleton'] = { descricao: 'Do pai.' };
    expect(await ver()).toBe('Do pai.');
  });

  it('does not guess the stock without a depósito', async () => {
    const { usar } = montar(catalogo(), { depositoId: null });
    const { variacoes } = await usar('detalhar_produto', { produtoId: 'cam' });
    expect((variacoes as Doc[]).map((v) => v.disponibilidade)).toEqual([
      'nao_informada',
      'nao_informada',
    ]);
  });

  it('gives a kit what its components can build, never its own stock', async () => {
    const kit = (quantidade: number) => ({
      'produtos/kit': {
        nome: 'Kit',
        ehKit: true,
        componentesKit: { meia: { quantidade: 2, limitarEstoque: true, timestamp: null } },
        precos: { L1: { valor: 30 } },
      },
      ...estoque('kit', 50),
      ...estoque('meia', quantidade),
    });
    const ver = async (docs: Record<string, Doc>) =>
      (await montar(docs).usar('detalhar_produto', { produtoId: 'kit' })).disponibilidade;
    expect(await ver(kit(2))).toBe('disponivel');
    expect(await ver(kit(1))).toBe('indisponivel');
  });

  it('finds a component’s units on either half of a family of one', async () => {
    const kit = (componente: string, guardadoEm: string, quantidade: number) => ({
      'produtos/kit': {
        nome: 'Kit',
        ehKit: true,
        componentesKit: { [componente]: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        precos: { L1: { valor: 30 } },
      },
      'produtos/meia': { nome: 'Meia', filhoUnicoId: 'meia-u' },
      'produtos/meia-u': { nome: 'Meia', paiId: 'meia' },
      ...estoque(guardadoEm, quantidade),
    });
    for (const nomeado of ['meia', 'meia-u'])
      for (const guardadoEm of ['meia', 'meia-u'])
        for (const quantidade of [0, 4])
          expect(
            (
              await montar(kit(nomeado, guardadoEm, quantidade)).usar('detalhar_produto', {
                produtoId: 'kit',
              })
            ).disponibilidade,
          ).toBe(quantidade > 0 ? 'disponivel' : 'indisponivel');
  });

  it('uses the recipe on the parent when the only unit is a kit without one', async () => {
    const ver = async (meias: number) =>
      (
        await montar({
          'produtos/kit': {
            nome: 'Kit',
            filhoUnicoId: 'kit-u',
            ehKit: true,
            componentesKit: { meia: { quantidade: 1, limitarEstoque: true, timestamp: null } },
            precos: { L1: { valor: 30 } },
          },
          'produtos/kit-u': { nome: 'Kit', paiId: 'kit', ehKit: true, componentesKit: null },
          ...estoque('kit', 50),
          ...estoque('meia', meias),
        }).usar('detalhar_produto', { produtoId: 'kit' })
      ).disponibilidade;
    expect(await ver(0)).toBe('indisponivel');
    expect(await ver(1)).toBe('disponivel');
  });

  it('never answers with a kit’s own stock, even when its only variation is not marked as a kit', async () => {
    const { usar } = montar({
      'produtos/kit': {
        nome: 'Kit',
        filhoUnicoId: 'kit-u',
        ehKit: true,
        componentesKit: { meia: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        precos: { L1: { valor: 30 } },
      },
      'produtos/kit-u': { nome: 'Kit', paiId: 'kit', ehKit: false },
      ...estoque('kit', 50),
    });
    expect(await usar('detalhar_produto', { produtoId: 'kit' })).toMatchObject({
      disponibilidade: 'indisponivel',
    });
  });

  it('does not say "unavailable" when two records disagree', async () => {
    const registro = (quantidade: number) => ({ depositoOuterRef: 'depositos/D1', quantidade });
    const { usar } = montar({
      'produtos/x': { nome: 'X', precos: { L1: { valor: 5 } } },
      'produtos/x/estoques/a': registro(4),
      'produtos/x/estoques/b': registro(9),
      'produtos/kit': {
        nome: 'Kit',
        ehKit: true,
        componentesKit: { x: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        precos: { L1: { valor: 30 } },
      },
    });
    for (const produtoId of ['x', 'kit'])
      expect(await usar('detalhar_produto', { produtoId })).toMatchObject({
        disponibilidade: 'nao_informada',
      });
  });

  it('reads a legacy stock record, and the parent’s only for a single variation', async () => {
    const ver = async (docs: Record<string, Doc>, produtoId: string) => {
      const r = await montar(docs).usar('detalhar_produto', { produtoId });
      return r.disponibilidade ?? (r.variacoes as Doc[]).map((v) => v.disponibilidade);
    };
    const legado = {
      'produtos/x': { nome: 'X', precos: { L1: { valor: 5 } } },
      'produtos/x/estoques/autoId': { depositoOuterRef: 'depositos/D1', quantidade: 4 },
      ...estoque('x', 0, 0, 'D2'),
    };
    expect(await ver(legado, 'x')).toBe('disponivel');

    const unico = {
      'produtos/bone': { nome: 'B', sku: 'B', filhoUnicoId: 'u', precos: { L1: { valor: 5 } } },
      'produtos/u': { nome: 'B', sku: 'B-U', paiId: 'bone' },
      ...estoque('bone', 1),
    };
    expect(await ver(unico, 'bone')).toBe('disponivel');
    // A record that says zero is an answer; the parent is not asked.
    expect(await ver({ ...unico, ...estoque('u', 0) }, 'bone')).toBe('indisponivel');

    const varias: Record<string, Doc> = { ...catalogo(), ...estoque('cam', 9) };
    delete varias[Object.keys(estoque('cam-p', 0))[0]!];
    expect(await ver(varias, 'cam')).toEqual(['indisponivel', 'indisponivel']);
  });

  it('shows a product with no options as one thing, with the stock of its only unit', async () => {
    const { usar, ctx } = montar({
      'produtos/bone': {
        nome: 'Boné',
        sku: 'BONE',
        filhoUnicoId: 'bone-u',
        precos: { L1: { valor: 30 } },
      },
      'produtos/bone-u': { nome: 'Boné', sku: 'BONE-U', paiId: 'bone' },
      ...estoque('bone-u', 1),
    });
    expect(await usar('detalhar_produto', { produtoId: 'bone' })).toEqual({
      produtoId: 'bone',
      nome: 'Boné',
      descricao: null,
      preco: 30,
      disponibilidade: 'disponivel',
    });
    expect([...ctx.memoria.produtos.keys()]).toEqual(['bone']);
  });

  it('refuses a hidden product, a missing one and an odd id with the same words', async () => {
    const docs = catalogo();
    docs['produtos/cam']!.ocultarDaIa = true;
    docs['produtos/orfa'] = { nome: 'Órfã', paiId: 'sumiu', precos: { L1: { valor: 5 } } };
    const { usar } = montar(docs);
    const recusas = await Promise.all(
      ['cam', 'cam-m', 'sumiu', 'orfa', 'a/b', '..', 'constructor'].map((produtoId) =>
        usar('detalhar_produto', { produtoId }).then(
          () => 'respondeu',
          (err: unknown) => {
            expect(err).toBeInstanceOf(RecusaAtendenteError);
            return (err as RecusaAtendenteError).message;
          },
        ),
      ),
    );
    expect(new Set(recusas).size).toBe(1);
    expect(recusas[0]).not.toMatch(/ocult|propor_/);
  });
});

describe('consultar_medidas', () => {
  it('answers only the sizes and the measures', async () => {
    const { usar, ctx } = montar();
    const tabelas = [
      {
        medidasDe: 'corpo',
        publico: 'Feminino',
        linhas: [{ tamanho: 'P', medidas: [{ medida: 'Contorno do peito', valor: '90 a 94 cm' }] }],
      },
    ];
    expect(await usar('consultar_medidas', { produtoId: 'cam-p' })).toEqual({
      produtoId: 'cam',
      nome: 'Camiseta básica',
      tabelas,
    });
    expect(ctx.memoria.medidas.get('cam')).toEqual(tabelas);
  });

  it('sends the picture when the table has nothing else, even if not asked', async () => {
    const docs = catalogo();
    docs['tabMedi/T1'] = { nome: 'T', codigo: null, descricao: null, fotos: [foto('geral')] };
    const { usar, ctx } = montar(docs);
    expect(await usar('consultar_medidas', { produtoId: 'cam' })).toMatchObject({
      tabelas: [],
      imagem: 'vai_com_a_resposta',
    });
    expect(ctx.memoria.imagem?.arquivoId).toBe('geral_jpeg');
  });

  it('refuses when there is no table, or it cannot be read as one answer', async () => {
    const sem = catalogo();
    sem['produtos/cam']!.tabelaDeMedidasModaUid = null;
    const apagada = catalogo();
    delete apagada['tabMedi/T1'];
    const divergente = catalogo();
    divergente['tabMedi/T1']!.tabelasDeMedidasMercadoLivre = { a: grade('90'), b: grade('88') };
    const oculta = catalogo();
    oculta['produtos/cam']!.ocultarDaIa = true;
    for (const docs of [sem, apagada, divergente, oculta])
      await expect(
        montar(docs).usar('consultar_medidas', { produtoId: 'cam', enviarImagem: true }),
      ).rejects.toThrow(RecusaAtendenteError);
  });
});

describe('consultar_politica', () => {
  const politica = (id: string, ativa: boolean, texto = 'Em até 7 dias.') => ({
    id,
    titulo: `Título de ${id}`,
    texto,
    ativa,
  });

  it('offers and answers only the active texts', async () => {
    const { usar, ferramentas } = montar(catalogo(), {
      politicas: [politica('troca', true), politica('frete', false), politica('vazia', true, ' ')],
    });
    expect(ferramentas.consultar_politica!.descricao).toContain('troca = Título de troca');
    expect(ferramentas.consultar_politica!.descricao).not.toMatch(/frete|vazia/);
    expect(await usar('consultar_politica', { politicaId: 'troca' })).toEqual({
      titulo: 'Título de troca',
      texto: 'Em até 7 dias.',
    });
    expect(() => usar('consultar_politica', { politicaId: 'frete' })).toThrow();
  });

  it('is not offered when nothing is active', () => {
    const { ferramentas } = montar(catalogo(), { politicas: [politica('troca', false)] });
    expect(Object.keys(ferramentas)).toEqual([
      'buscar_produtos',
      'detalhar_produto',
      'consultar_medidas',
    ]);
  });
});
