/**
 * What the listing card shows (master plan step 11), over the Enviar rig: each field stored, absent
 * and unreadable, the reads it costs, and what never leaves the backend. Every value is invented;
 * nothing here may reach a store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACAO_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  type FichaAnuncioLi,
  MENSAGEM_INICIO_ANUNCIO_LI,
  type RespostaAnuncioLi,
  respostaAnuncioLiSchema,
} from '@delfrance/schemas';

import { type DocData, asDb } from '../testing/fakeDb';
import { AGORA_MS, caminhoConta } from '../testing/fixtures';
import {
  CONTA_ENVIAR_LI,
  FICHA_ENVIAR_LI,
  FILHO_2_ENVIAR_LI,
  FILHO_ENVIAR_LI,
  type OpcoesFamiliaEnviarLi,
  type OpcoesRigEnviarLi,
  PASSOS_COM_FOTOS_LI,
  RAIZ_ENVIAR_LI,
  type RigEnviarLi,
  montarEnviarLi,
} from '../testing/rigEnviarLi';
import { ID_FILHO_ANUNCIO_LI, ID_PAI_ANUNCIO_LI } from '../testing/lojaAnuncioLi';
import { seedLinkFilho, seedProduto } from '../testing/reconcileEstoqueLi';
import {
  CONCORRENCIA_VINCULOS_CARTAO_LI,
  type LeituraDoCartaoLi,
  lerCartaoAnuncioLi,
} from './cartaoAnuncio';
import { PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS } from './estadoAnuncio';
import { iniciarStatusAnuncioLi } from './inicioStatus';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('cartaoAnuncio.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const E = ESTADO_ANUNCIO_LI;
const MINUTO_MS = 60_000;
const ANTES_MS = AGORA_MS - MINUTO_MS;
const SEGREDO = 'SEGREDO-1';
const LINKS_DA_RAIZ = `produtos/${RAIZ_ENVIAR_LI}/produtolojaintegrada`;
const FICHA_VAZIA: FichaAnuncioLi = {
  categorias: null,
  marca: null,
  destaque: null,
  usado: null,
  descricao: null,
};
const FICHA_GUARDADA: FichaAnuncioLi = { ...FICHA_ENVIAR_LI, destaque: true, descricao: 'minha' };

/** One product of a run, done with or not. */
const membro = (produtoId: string, feito: boolean) => ({ produtoId, idLi: 500, feito, pular: [] });

const montar = (familia: OpcoesFamiliaEnviarLi = {}, o: OpcoesRigEnviarLi = {}) =>
  montarEnviarLi({ passos: PASSOS_COM_FOTOS_LI, ...o, familia });

/** A listing document of a finished Enviar, `over` over it. */
function guardar(rig: RigEnviarLi, over: DocData = {}): void {
  rig.db.seed(rig.caminhos.doc, {
    contaId: CONTA_ENVIAR_LI,
    produtoId: RAIZ_ENVIAR_LI,
    acao: ACAO_ANUNCIO_LI.enviar,
    estado: E.concluido,
    execucao: 'exec-1',
    seq: 4,
    atualizadoEm: ANTES_MS,
    ...over,
  });
}

const ler = (rig: RigEnviarLi, produtoId: string = RAIZ_ENVIAR_LI): Promise<LeituraDoCartaoLi> =>
  lerCartaoAnuncioLi(
    asDb(rig.db),
    { contaId: CONTA_ENVIAR_LI, produtoId },
    { agoraMs: () => rig.relogio.agoraMs, ambiente: rig.ambiente },
  );

async function cartao(rig: RigEnviarLi): Promise<RespostaAnuncioLi> {
  const r = await ler(rig);
  if (r.kind !== 'cartao') throw new Error(`cartaoAnuncio.test: ${r.kind}`);
  return r.resposta;
}

/** The card of a stored document, over the linked family. */
async function cartaoDe(over: DocData, familia?: OpcoesFamiliaEnviarLi) {
  const rig = montar(familia);
  guardar(rig, over);
  return cartao(rig);
}

/** The main product's one link document, `over` over it. */
function linkDaRaiz(rig: RigEnviarLi, over: DocData): void {
  rig.db.seed(`${LINKS_DA_RAIZ}/link-500`, { ...rig.db.ler(`${LINKS_DA_RAIZ}/link-500`), ...over });
}

const vinculado = (produtoId: string, idLi: number) => ({
  produtoId,
  tipo: 'vinculado',
  idLi,
  removido: false,
});

describe('the whole card', () => {
  it('no listing document ⇒ the whole answer from the ERP and the links', async () => {
    const rig = montar();
    expect(await cartao(rig)).toEqual({
      modo: 'on',
      chaveCanario: null,
      emAndamento: false,
      estado: null,
      acao: null,
      codigo: null,
      codigoDe: null,
      mensagem: null,
      problemas: [],
      avisos: [],
      progresso: null,
      pausado: false,
      primeiraTerminada: true,
      skuIncerto: null,
      ficha: FICHA_VAZIA,
      fichaEm: null,
      fichaEnviadaEm: null,
      url: null,
      atualizadoEm: null,
      vinculos: [
        vinculado(RAIZ_ENVIAR_LI, ID_PAI_ANUNCIO_LI),
        vinculado(FILHO_ENVIAR_LI, ID_FILHO_ANUNCIO_LI),
      ],
      fotosErp: 0,
      descricaoErp: '<p>texto</p>',
      tabela: { tipo: 'sem-tabela', texto: null },
    });
  });

  it('every stored field is shown as stored', async () => {
    const problema = { produtoId: FILHO_ENVIAR_LI, codigo: 'sem-preco', mensagem: 'Sem preço.' };
    const shown = {
      estado: E.erro,
      acao: ACAO_ANUNCIO_LI.pausar,
      codigo: 'com-problemas',
      codigoDe: ACAO_ANUNCIO_LI.enviar,
      mensagem: 'Um problema.',
      problemas: [problema],
      pausado: true,
      url: 'https://loja.invalid/produto-500',
      atualizadoEm: ANTES_MS,
      ficha: FICHA_GUARDADA,
      fichaEm: ANTES_MS - 1,
      fichaEnviadaEm: ANTES_MS - 2,
    };
    const nota = { codigo: 'fluxo-nao-enviado', mensagem: 'Não enviado.' };
    const r = await cartaoDe({
      ...shown,
      urlDe: ID_PAI_ANUNCIO_LI,
      avisos: [{ ...nota, caso: 'preco:desligado', itens: ['SKU-A-1'] }],
    });
    expect(r).toMatchObject({ ...shown, avisos: [nota] });
  });

  it('⚠️ no reservation, hash, photo, run or note item ever leaves', async () => {
    const rig = montar({ fotos: { raiz: ['arq-1'] } });
    const resumo = { ecoados: { nome: SEGREDO }, enviados: {}, tinhaPreco: true };
    guardar(rig, {
      execucao: SEGREDO,
      despacho: SEGREDO,
      ausenciaConfirmada: SEGREDO,
      emEscrita: {
        [RAIZ_ENVIAR_LI]: {
          idLi: ID_PAI_ANUNCIO_LI,
          resumo: { ...resumo, estoqueGerenciado: true },
          vezes: 1,
          despacho: SEGREDO,
          em: ANTES_MS,
        },
      },
      descricaoNaLoja: { idLi: ID_PAI_ANUNCIO_LI, enviada: SEGREDO, devolvida: SEGREDO },
      intencao: {
        produtoId: 'prod-novo',
        sku: 'SKU-N',
        execucao: SEGREDO,
        despacho: SEGREDO,
        em: ANTES_MS,
      },
      avisos: [{ codigo: 'c', caso: SEGREDO, mensagem: 'm', itens: [SEGREDO] }],
    });
    // The document reads whole: what stays out is left out by the card, not by a refusal.
    expect(rig.lido().descricaoNaLoja?.enviada).toBe(SEGREDO);
    const r = await cartao(rig);
    expect(r).toMatchObject({ skuIncerto: 'SKU-N', fotosErp: 1 });
    expect(JSON.stringify(r)).not.toContain(SEGREDO);
    expect(Object.keys(r).sort()).toEqual(Object.keys(respostaAnuncioLiSchema.shape).sort());
  });

  it('what it reads for two variations: one family read, every link once; and it writes nothing', async () => {
    const rig = montar({ segundoFilho: {}, fotos: { raiz: ['arq-1'], tabela: ['arq-t'] } });
    guardar(rig);
    const { leituras, consultas, escritas } = rig.db;
    [leituras, consultas, escritas].forEach((l) => (l.length = 0));
    await cartao(rig);
    expect([...leituras].sort()).toEqual(
      [
        rig.caminhos.doc,
        caminhoConta(CONTA_ENVIAR_LI),
        `produtos/${RAIZ_ENVIAR_LI}`,
        `produtos/${RAIZ_ENVIAR_LI}/extraData/singleton`,
        'tabMedi/tab-1',
      ].sort(),
    );
    expect(consultas.map((c) => c.colecao).sort()).toEqual(
      [
        'produtos',
        LINKS_DA_RAIZ,
        `produtos/${FILHO_ENVIAR_LI}/produtolojaintegrada`,
        `produtos/${FILHO_2_ENVIAR_LI}/produtolojaintegrada`,
      ].sort(),
    );
    expect(escritas).toEqual([]);
    expect(rig.p.requisicoes).toEqual([]);
  });

  it('the conta, the document and the main product are read together; then the links, the description and the chart', async () => {
    const rig = montar({ fotos: { tabela: [] } });
    const emVoo = [0, 0];
    const pico = [0, 0];
    const contar = (onda: 0 | 1) => async () => {
      emVoo[onda]! += 1;
      pico[onda] = Math.max(pico[onda]!, emVoo[onda]!);
      await new Promise((r) => setTimeout(r, 1));
      emVoo[onda]! -= 1;
    };
    const raiz = `produtos/${RAIZ_ENVIAR_LI}`;
    for (const caminho of [caminhoConta(CONTA_ENVIAR_LI), rig.caminhos.doc, raiz]) {
      rig.db.antesDaProximaLeitura(caminho, contar(0));
    }
    for (const colecao of [LINKS_DA_RAIZ, `produtos/${FILHO_ENVIAR_LI}/produtolojaintegrada`]) {
      rig.db.antesDaProximaConsulta(colecao, contar(1));
    }
    for (const caminho of [`${raiz}/extraData/singleton`, 'tabMedi/tab-1']) {
      rig.db.antesDaProximaLeitura(caminho, contar(1));
    }
    await cartao(rig);
    expect(pico).toEqual([3, 4]);
  });

  it('a large family’s links are read a few at a time, never all at once', async () => {
    const rig = montar();
    let emVoo = 0;
    let pico = 0;
    const total = CONCORRENCIA_VINCULOS_CARTAO_LI + 5;
    for (let i = 1; i <= total; i += 1) {
      seedProduto(rig.db, `prod-extra-${i}`, { paiId: RAIZ_ENVIAR_LI, ordem: 10 + i });
      rig.db.antesDaProximaConsulta(`produtos/prod-extra-${i}/produtolojaintegrada`, async () => {
        emVoo += 1;
        pico = Math.max(pico, emVoo);
        await new Promise((r) => setTimeout(r, 1));
        emVoo -= 1;
      });
    }
    expect((await cartao(rig)).vinculos).toHaveLength(total + 2);
    expect(pico).toBe(CONCORRENCIA_VINCULOS_CARTAO_LI);
  });
});

describe('what is not a card', () => {
  it('the conta absent ⇒ conta-ausente; NEAR-MISS an inactive one ⇒ the card', async () => {
    const rig = montar();
    const conta = caminhoConta(CONTA_ENVIAR_LI);
    rig.db.seed(conta, { ...rig.db.ler(conta), ativo: false });
    expect((await ler(rig)).kind).toBe('cartao');
    rig.db.seed(conta, { ...rig.db.ler(conta), tipo: 1 });
    expect(await ler(rig)).toEqual({ kind: 'conta-ausente' });
    // The conta is judged first, whatever the produto is.
    expect(await ler(rig, 'prod-ausente')).toEqual({ kind: 'conta-ausente' });
    expect(await ler(rig, FILHO_ENVIAR_LI)).toEqual({ kind: 'conta-ausente' });
  });

  it('the produto absent ⇒ produto-ausente; a variation ⇒ nao-e-raiz, no link read', async () => {
    const rig = montar();
    expect(await ler(rig, 'prod-ausente')).toEqual({ kind: 'produto-ausente' });
    expect(await ler(rig, FILHO_ENVIAR_LI)).toEqual({ kind: 'nao-e-raiz' });
    expect(rig.db.consultas.filter((c) => c.colecao !== 'produtos')).toEqual([]);
  });

  it('⚠️ NEAR-MISS: an empty `paiId` names no parent ⇒ the card', async () => {
    expect((await ler(montar({ raiz: { paiId: '' } }))).kind).toBe('cartao');
  });

  it.each([
    ['description', { [`produtos/${RAIZ_ENVIAR_LI}/extraData/singleton`]: { descricao: 7 } }],
    ['size chart', { 'tabMedi/tab-1': { descricao: 7 } }],
  ])('⚠️ a %s that is not text ⇒ thrown, never shown as none', async (_caso, docs) => {
    const rig = montar({ fotos: { tabela: [] } });
    for (const [caminho, dados] of Object.entries<DocData>(docs)) rig.db.seed(caminho, dados);
    await expect(ler(rig)).rejects.toThrow(TypeError);
  });
});

describe('a document that does not read whole', () => {
  const BOM = {
    estado: E.executando,
    atualizadoEm: AGORA_MS,
    codigo: 'com-problemas',
    codigoDe: ACAO_ANUNCIO_LI.enviar,
    mensagem: 'Um problema.',
    membros: [membro(RAIZ_ENVIAR_LI, true), membro(FILHO_ENVIAR_LI, false)],
    pausado: true,
    url: 'https://loja.invalid/produto-500',
    urlDe: ID_PAI_ANUNCIO_LI,
    ficha: FICHA_GUARDADA,
    fichaEm: ANTES_MS,
    fichaEnviadaEm: ANTES_MS,
    avisos: [{ codigo: 'c', mensagem: 'm' }],
  };
  const { membros: _membros, urlDe: _urlDe, ...DO_DOCUMENTO } = BOM;
  const MOSTRADO = {
    ...DO_DOCUMENTO,
    progresso: { feitos: 1, total: 2 },
    emAndamento: true,
    primeiraTerminada: true,
    acao: ACAO_ANUNCIO_LI.enviar,
  };
  const ILEGIVEL = {
    codigo: 'documento-ilegivel',
    codigoDe: null,
    mensagem: MENSAGEM_INICIO_ANUNCIO_LI.documentoIlegivel,
  };

  it.each([
    ['fotos', {}],
    ['membros', { progresso: null }],
    ['passo', {}],
    ['avisos', { avisos: [] }],
    ['ficha', { ficha: FICHA_VAZIA }],
    ['fichaEm', { fichaEm: null }],
    ['fichaEnviadaEm', { fichaEnviadaEm: null }],
    ['url', { url: null }],
    ['urlDe', { url: null }],
    ['codigo', { codigo: null }],
    ['codigoDe', { codigoDe: null }],
    ['mensagem', { mensagem: null }],
    ['problemas', { problemas: [] }],
    ['intencao', { skuIncerto: null }],
    // A start reads these too: the document's own sentence takes the place of the stored one.
    ['ocultos', { ...ILEGIVEL, primeiraTerminada: false }],
    ['pausado', { ...ILEGIVEL, pausado: false }],
    ['acao', { ...ILEGIVEL, acao: null, progresso: null }],
    ['seq', ILEGIVEL],
    ['estado', { ...ILEGIVEL, estado: null, emAndamento: false, progresso: null }],
    ['atualizadoEm', { ...ILEGIVEL, atualizadoEm: null, emAndamento: false, progresso: null }],
  ])('only `%s` unreadable ⇒ the rest is shown', async (campo, muda) => {
    const { [campo]: _, ...esperado } = { ...MOSTRADO, ...muda } as DocData;
    const r = await cartaoDe({ ...BOM, [campo]: { ruim: true } });
    expect(r).toMatchObject(esperado);
    expect(r).toMatchObject(muda);
  });

  it.each([
    { produtoId: 'prod-outro' },
    { contaId: 'conta-2' },
    // A key that does not read is no key of this product.
    { produtoId: null },
    { contaId: null },
  ])(
    '⚠️ stored under another key (%j) ⇒ nothing of its own, and the sentence every button would get',
    async (chave) => {
      const ocultos = { [RAIZ_ENVIAR_LI]: ID_PAI_ANUNCIO_LI };
      const outro = await cartaoDe({ ...BOM, ocultos, ...chave });
      expect(outro).toEqual({ ...(await cartao(montar())), ...ILEGIVEL });
    },
  );

  it('a stamp beside an unreadable card ⇒ that stamp, and the next click with it starts', async () => {
    const rig = montar();
    guardar(rig, { ficha: 'x', fichaEm: ANTES_MS });
    const { fichaEm } = await cartao(rig);
    expect(fichaEm).toBe(ANTES_MS);
    // NEAR-MISS: a page that saw no stamp is an old one.
    expect((await rig.clicarEnviar({ fichaVistaEm: null })).kind).toBe('ficha-desatualizada');
    expect((await rig.clicarEnviar({ fichaVistaEm: fichaEm })).kind).toBe('iniciado');
  });
});

describe('a running job', () => {
  it.each([
    ['now', AGORA_MS, true],
    ['with no stamp yet', null, true],
    ['one minute inside the limit', AGORA_MS - PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS + 1, true],
    ['31 minutes ago', AGORA_MS - 31 * MINUTO_MS, false],
  ])('executando, its last write %s', async (_caso, atualizadoEm, emAndamento) => {
    expect(await cartaoDe({ estado: E.executando, atualizadoEm })).toMatchObject({ emAndamento });
  });

  describe('how far a running Enviar is', () => {
    const CORRENDO = {
      estado: E.executando,
      acao: ACAO_ANUNCIO_LI.enviar,
      atualizadoEm: AGORA_MS,
      membros: [
        membro(RAIZ_ENVIAR_LI, true),
        membro(FILHO_ENVIAR_LI, true),
        membro(FILHO_2_ENVIAR_LI, false),
      ],
    };

    it.each<[string, DocData, OpcoesFamiliaEnviarLi, { feitos: number; total: number }]>([
      ['done with two of its three products', {}, {}, { feitos: 2, total: 3 }],
      [
        'the same, of a product the store does not have yet',
        {},
        { semVinculos: true },
        { feitos: 2, total: 3 },
      ],
      [
        'one product listed',
        { membros: [membro(RAIZ_ENVIAR_LI, false)] },
        {},
        { feitos: 0, total: 1 },
      ],
    ])('%s ⇒ the count', async (_caso, muda, familia, esperado) => {
      expect((await cartaoDe({ ...CORRENDO, ...muda }, familia)).progresso).toEqual(esperado);
    });

    it.each<[string, DocData]>([
      ['the same job ended', { estado: E.concluido }],
      [
        'the same job ended, over a document that stores a count',
        { estado: E.concluido, progresso: { feitos: 1, total: 2 } },
      ],
      ['the same job ended in an error', { estado: E.erro }],
      ['the same job silent for 31 minutes', { atualizadoEm: AGORA_MS - 31 * MINUTO_MS }],
      ['a Pausar', { acao: ACAO_ANUNCIO_LI.pausar }],
      ['a Reativar', { acao: ACAO_ANUNCIO_LI.reativar }],
      ['an Enviar that has listed no product yet', { membros: [] }],
    ])('NEAR-MISS: %s ⇒ no count', async (_caso, muda) => {
      expect((await cartaoDe({ ...CORRENDO, ...muda })).progresso).toBeNull();
    });

    it.each([
      ['its variation sent', 'SKU-A-1', E.concluido],
      ['its variation refused, which counts as done', 'SKU-X', E.erro],
    ])('a real one with a photo, card by card: %s', async (_caso, skuNaLoja, fim) => {
      const rig = montar({ fotos: { raiz: ['arq-1'] } });
      Object.assign(rig.p.estado.produtos.get(ID_FILHO_ANUNCIO_LI) ?? {}, { sku: skuNaLoja });
      expect((await rig.clicarEnviar()).kind).toBe('iniciado');
      const vistos = [(await cartao(rig)).progresso];
      while (rig.pendentes() > 0) {
        await rig.rodarProxima();
        vistos.push((await cartao(rig)).progresso);
      }
      expect(rig.lido().estado).toBe(fim);
      const de2 = (feitos: number) => ({ feitos, total: 2 });
      // The start; the check of the family; each product; the photos; the end.
      expect(vistos).toEqual([null, de2(0), de2(1), de2(2), de2(2), de2(2), null]);
    });
  });

  it('a click refused over a finished job ⇒ a card no Enviar took; NEAR-MISS an accepted one ⇒ taken', async () => {
    const rig = montar({ filho: { nome: '' } });
    guardar(rig, { fichaEnviadaEm: ANTES_MS });
    expect((await rig.clicarEnviar({ ficha: FICHA_GUARDADA })).kind).toBe('recusado');
    expect(await cartao(rig)).toMatchObject({
      fichaEm: AGORA_MS,
      fichaEnviadaEm: ANTES_MS,
      atualizadoEm: ANTES_MS,
    });

    const bom = montar();
    guardar(bom, { fichaEnviadaEm: ANTES_MS });
    expect((await bom.clicarEnviar({ ficha: FICHA_GUARDADA })).kind).toBe('iniciado');
    expect(await cartao(bom)).toMatchObject({
      fichaEm: AGORA_MS,
      fichaEnviadaEm: AGORA_MS,
      atualizadoEm: AGORA_MS,
    });
  });

  it.each([ACAO_ANUNCIO_LI.pausar, ACAO_ANUNCIO_LI.reativar] as const)(
    '⚠️ a card a refused click saved, then a %s ⇒ still a card no Enviar took, though the job is newer',
    async (acao) => {
      const rig = montar({ filho: { nome: '' } });
      guardar(rig, { fichaEnviadaEm: ANTES_MS });
      expect((await rig.clicarEnviar({ ficha: FICHA_GUARDADA })).kind).toBe('recusado');
      rig.relogio.agoraMs += MINUTO_MS;
      const deps = {
        agoraMs: () => rig.relogio.agoraMs,
        novoId: () => 'exec-status',
        agendador: rig.agendador,
      };
      const alvo = { contaId: CONTA_ENVIAR_LI, produtoId: RAIZ_ENVIAR_LI, acao };
      expect((await iniciarStatusAnuncioLi(asDb(rig.db), alvo, deps)).kind).toBe('iniciado');
      expect(await cartao(rig)).toMatchObject({
        acao,
        ficha: FICHA_GUARDADA,
        fichaEm: AGORA_MS,
        fichaEnviadaEm: ANTES_MS,
        atualizadoEm: AGORA_MS + MINUTO_MS,
      });
    },
  );
});

describe('the first send, the lost create, the address and the pause', () => {
  it.each([
    ['linked and shown', { ocultos: {} }, true],
    ['linked and still hidden', { ocultos: { [RAIZ_ENVIAR_LI]: ID_PAI_ANUNCIO_LI } }, false],
    ['hidden under another store id', { ocultos: { [RAIZ_ENVIAR_LI]: 777 } }, true],
    ['only a variation hidden', { ocultos: { [FILHO_ENVIAR_LI]: ID_FILHO_ANUNCIO_LI } }, true],
  ])('primeiraTerminada: %s ⇒ %s', async (_caso, over, primeiraTerminada) => {
    expect(await cartaoDe(over)).toMatchObject({ primeiraTerminada });
  });

  const intencao = (produtoId: string) => ({
    intencao: { produtoId, sku: 'SKU-A-1', execucao: 'exec-1', despacho: 'd-1', em: ANTES_MS },
  });

  it('nothing linked, a create still open and the product paused ⇒ paused, the SKU asked, no address, not finished', async () => {
    const r = await cartaoDe(
      {
        ...intencao(RAIZ_ENVIAR_LI),
        pausado: true,
        url: 'https://loja.invalid/produto-500',
        urlDe: ID_PAI_ANUNCIO_LI,
      },
      { semVinculos: true },
    );
    expect(r).toMatchObject({
      pausado: true,
      skuIncerto: 'SKU-A-1',
      url: null,
      primeiraTerminada: false,
    });
  });

  it('skuIncerto: asked once a job stopped answering, and of a product with two store ids; not of a linked main product', async () => {
    const parada = { estado: E.executando, atualizadoEm: AGORA_MS - 31 * MINUTO_MS };
    const semLink = { semVinculos: true } as const;
    expect(await cartaoDe({ ...intencao(FILHO_ENVIAR_LI), ...parada }, semLink)).toMatchObject({
      emAndamento: false,
      skuIncerto: 'SKU-A-1',
    });
    const rig = montar();
    guardar(rig, intencao(FILHO_ENVIAR_LI));
    seedLinkFilho(rig.db, FILHO_ENVIAR_LI, 'link-502', CONTA_ENVIAR_LI, 599);
    expect(await cartao(rig)).toMatchObject({ skuIncerto: 'SKU-A-1' });
    expect(await cartaoDe(intencao(RAIZ_ENVIAR_LI))).toMatchObject({ skuIncerto: null });
  });

  it('the main product in the store’s trash is still linked ⇒ its address, finished; NEAR-MISS two store ids ⇒ neither', async () => {
    const url = 'https://loja.invalid/produto-500';
    const rig = montar();
    guardar(rig, { url, urlDe: ID_PAI_ANUNCIO_LI });
    linkDaRaiz(rig, { removido: true });
    expect(await cartao(rig)).toMatchObject({ url, primeiraTerminada: true });
    const dois = montar();
    guardar(dois, { url, urlDe: ID_PAI_ANUNCIO_LI });
    seedLinkFilho(dois.db, RAIZ_ENVIAR_LI, 'link-599', CONTA_ENVIAR_LI, 599);
    expect(await cartao(dois)).toMatchObject({ url: null, primeiraTerminada: false });
  });

  it.each([
    ['of the linked store product', ID_PAI_ANUNCIO_LI, true],
    ['of another store product', 777, false],
    ['of nobody knows which', null, false],
  ])('an address %s (%s) ⇒ shown: %s', async (_caso, urlDe, mostrado) => {
    const url = 'https://loja.invalid/produto-500';
    expect(await cartaoDe({ url, urlDe })).toMatchObject({ url: mostrado ? url : null });
  });

  it('with nothing linked, an address of nobody knows which stays out too', async () => {
    const url = 'https://loja.invalid/produto-500';
    expect(await cartaoDe({ url, urlDe: null }, { semVinculos: true })).toMatchObject({
      url: null,
    });
  });

  it('skuIncerto: not while a job runs, nor once its product is linked; NEAR-MISS linked to another conta', async () => {
    const semLink = { semVinculos: true } as const;
    const correndo = { ...intencao(FILHO_ENVIAR_LI), estado: E.executando, atualizadoEm: AGORA_MS };
    expect(await cartaoDe(correndo, semLink)).toMatchObject({ skuIncerto: null });
    expect(await cartaoDe(intencao(FILHO_ENVIAR_LI))).toMatchObject({ skuIncerto: null });
    const rig = montar(semLink);
    guardar(rig, intencao(FILHO_ENVIAR_LI));
    seedLinkFilho(rig.db, FILHO_ENVIAR_LI, 'link-9', 'conta-2', ID_FILHO_ANUNCIO_LI);
    expect(await cartao(rig)).toMatchObject({ skuIncerto: 'SKU-A-1' });
  });
});

describe('the mode and the test list', () => {
  const CHAVE = `${CONTA_ENVIAR_LI}:erp:${RAIZ_ENVIAR_LI}`;
  it.each([
    ['off', '*', 'off', null],
    ['', CHAVE, 'off', null],
    ['dry-run', '*', 'dry-run', CHAVE],
    ['on', '', 'dry-run', CHAVE],
    ['on', CHAVE, 'on', CHAVE],
    ['on', '*', 'on', null],
  ])('valve `%s`, list `%s` ⇒ %s, key %s', async (valvula, canario, modo, chaveCanario) => {
    const rig = montar({}, { valvula, canario });
    expect(await cartao(rig)).toMatchObject({ modo, chaveCanario });
  });
});

describe('the card before its first save', () => {
  const LINK = {
    categorias: ['/api/v1/categoria/11'],
    marca: '/api/v1/marca/7',
    destaque: true,
    descricao_html: 'do link',
  };
  const DO_LINK = { categorias: [11], marca: 7, destaque: true, descricao: 'do link' };

  it('linked ⇒ from the link, `usado` left open whatever the produto says', async () => {
    const rig = montar({ raiz: { ehUsado: true } });
    linkDaRaiz(rig, LINK);
    expect(await cartao(rig)).toMatchObject({ ficha: { ...DO_LINK, usado: null }, fichaEm: null });
  });

  it.each([
    [true, true],
    [false, false],
    ['sim', null],
  ])(
    'a draft, no store id ⇒ from the draft, `usado` %s from the produto ⇒ %s',
    async (ehUsado, usado) => {
      const rig = montar({ semVinculos: true, raiz: { ehUsado } });
      rig.db.seed(`${LINKS_DA_RAIZ}/rascunho`, {
        contaLojaIntegrada: `documents/integracao/${CONTA_ENVIAR_LI}`,
        id: null,
        ...LINK,
      });
      expect(await cartao(rig)).toMatchObject({ ficha: { ...DO_LINK, usado } });
    },
  );
});

describe('the family', () => {
  it('the links in the four types, in `ordem`; a trashed one says so', async () => {
    const rig = montar({ segundoFilho: { ordem: 0 } });
    linkDaRaiz(rig, { removido: true });
    seedLinkFilho(rig.db, FILHO_ENVIAR_LI, 'link-502', CONTA_ENVIAR_LI, 599);
    seedLinkFilho(rig.db, FILHO_2_ENVIAR_LI, 'link-502', CONTA_ENVIAR_LI, 'abc');
    const sem = (produtoId: string, tipo: string) => ({
      produtoId,
      tipo,
      idLi: null,
      removido: false,
    });
    expect((await cartao(rig)).vinculos).toEqual([
      { ...vinculado(RAIZ_ENVIAR_LI, ID_PAI_ANUNCIO_LI), removido: true },
      sem(FILHO_2_ENVIAR_LI, 'id-ilegivel'),
      sem(FILHO_ENVIAR_LI, 'dois-ids'),
    ]);
    expect((await cartao(montar({ semVinculos: true }))).vinculos).toEqual([
      sem(RAIZ_ENVIAR_LI, 'novo'),
      sem(FILHO_ENVIAR_LI, 'novo'),
    ]);
  });

  it('the photos: the main product’s and each variation’s first, never the size chart’s', async () => {
    const fotos = { raiz: ['arq-1', 'arq-2'], filho: ['arq-3', 'arq-4'], tabela: ['arq-5'] };
    expect(await cartao(montar({ fotos }))).toMatchObject({ fotosErp: 3 });
  });

  it('the description and the size chart: text, none, and a chart that is gone', async () => {
    const rig = montar({ descricao: null, fotos: { tabela: [] } });
    rig.db.seed('tabMedi/tab-1', { descricao: 'P M G' });
    expect(await cartao(rig)).toMatchObject({
      descricaoErp: null,
      tabela: { tipo: 'tabela', texto: 'P M G' },
    });
    // A chart with no text of its own is one with no text, never an empty text.
    expect(await cartao(montar({ fotos: { tabela: [] } }))).toMatchObject({
      tabela: { tipo: 'tabela', texto: null },
    });
    const sumiu = montar({ raiz: { tabelaDeMedidasModaUid: 'tabMedi/tab-9' } });
    expect(await cartao(sumiu)).toMatchObject({ tabela: { tipo: 'nao-encontrada', texto: null } });
  });
});
