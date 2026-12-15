/**
 * The `mostrar` step of a variation a publish holds hidden, through the Enviar rig: a variation new
 * beside a main product the store already has, created, priced and stocked, then shown. Every run ends
 * by checking what every publish keeps and what every queued task keeps (`conferir`). Invented
 * values only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  MOTIVO_NAO_CHEGOU_LI,
  type MotivoNaoChegouLi,
  motivoNaoChegouLi,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { MODO_LI } from '../core/valvulas';
import type { DocData } from '../testing/fakeDb';
import { AGORA_MS } from '../testing/fixtures';
import { GRADE_ANUNCIO_LI, gravarProdutoApagandoLi } from '../testing/lojaAnuncioLi';
import { respostaJson } from '../testing/plataformaEscritaLi';
import { uriOpcaoLi } from '../testing/produtosLi';
import {
  FILHO_2_ENVIAR_LI,
  ID_NOVO_ENVIAR_LI,
  type OpcoesRigEnviarLi,
  type RigEnviarLi,
  ateOPassoLi,
  montarComFilhoNovoLi,
} from '../testing/rigEnviarLi';
import { desfechoStatusLi } from '../testing/rigStatusLi';
import { mensagemDoErroLi } from './estadoAnuncio';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('enviarPublicacao.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const E = ESTADO_ANUNCIO_LI;
const C = CODIGO_ANUNCIO_LI;
const N = CODIGO_NOTA_ANUNCIO_LI;
const NOVO = ID_NOVO_ENVIAR_LI;
const DETALHE = `/v1/produto/${String(NOVO)}/`;
const PRODUTO = `/v1/produto/${String(NOVO)}`;
const OCULTO = { [FILHO_2_ENVIAR_LI]: NOVO };

/** Both invariants of the rig, after every run. */
function conferir(rig: RigEnviarLi): void {
  expect(rig.invariantesPublicacao()).toEqual([]);
  expect(rig.invariantesFilas()).toEqual([]);
}

/** A new variation and a click on Enviar, run until its `mostrar` waits. */
async function ateMostrar(o: OpcoesRigEnviarLi = {}): Promise<RigEnviarLi> {
  const rig = await montarComFilhoNovoLi(o);
  await rig.iniciarEnviar();
  await ateOPassoLi(rig, FILHO_2_ENVIAR_LI, ETAPA_ANUNCIO_LI.mostrar);
  return rig;
}

/** The created variation's detail, as the store holds it (writes to it change the store). */
function novoNaLoja(rig: RigEnviarLi): DocData {
  const d = rig.p.estado.produtos.get(NOVO);
  if (d === undefined) throw new Error('a loja não tem a variação criada');
  return d;
}

const shows = (rig: RigEnviarLi) => rig.p.enviados('PUT', PRODUTO).length;

/** The created variation's link document. */
const vinculo = (rig: RigEnviarLi) =>
  rig.db.ler(`produtos/${FILHO_2_ENVIAR_LI}/produtolojaintegrada/${String(NOVO)}`);

/** The new variation's error end, as the card says it. */
function naoChegou(fluxo: 'preco' | 'estoque', motivo: MotivoNaoChegouLi) {
  const codigo = fluxo === 'preco' ? C.precoNaoChegou : C.estoqueNaoChegou;
  const params = { rotulo: 'SKU-A-2', motivo: motivoNaoChegouLi(fluxo, motivo) };
  const mensagem = mensagemDoErroLi(ACAO_ANUNCIO_LI.enviar, { codigo, params });
  return { estado: E.erro, codigo, mensagem, ocultos: OCULTO };
}

/** Where a show the store answered with a variation shown with its price and stock ends. */
const MOSTRADA = { estado: E.concluido, ocultos: {} };

describe('mostrar: a created variation, once priced and stocked', () => {
  it('shown: its read, ONE PUT of the edit with `ativo: true`, the read-back; it leaves `ocultos`, its link says shown', async () => {
    const rig = await ateMostrar();
    expect(vinculo(rig)?.ativo).toBe(false);
    const antes = rig.p.chamadas().length;
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('passo');
    expect(rig.p.chamadas().slice(antes)).toEqual([
      `GET ${DETALHE}`,
      `PUT ${PRODUTO}`,
      `GET ${DETALHE}`,
    ]);
    const corpo = rig.registroDosPuts.at(-1)?.corpo ?? {};
    expect(corpo).toMatchObject({ sku: 'SKU-A-2', ativo: true, categorias: null });
    expect(corpo).not.toHaveProperty('imagens');
    expect(rig.lido().ocultos).toEqual({});
    expect(vinculo(rig)?.ativo).toBe(true);
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject(MOSTRADA);
    expect(rig.lido().avisos.map((n) => n.codigo)).not.toContain(N.opcoesDiferentes);
    expect(rig.filaPreco.chamadas.map((c) => c.payload.produtoId)).not.toContain(FILHO_2_ENVIAR_LI);
    conferir(rig);
  });

  it('already shown by the store ⇒ its read only, no PUT; it leaves `ocultos`', async () => {
    const rig = await ateMostrar();
    novoNaLoja(rig).ativo = true;
    const antes = rig.p.chamadas().length;
    await rig.rodarProxima();
    expect(rig.p.chamadas().slice(antes)).toEqual([`GET ${DETALHE}`]);
    expect(rig.lido().ocultos).toEqual({});
    conferir(rig);
  });

  it.each([
    ['0.00', naoChegou('preco', MOTIVO_NAO_CHEGOU_LI.precoZerado), 0],
    [null, naoChegou('preco', MOTIVO_NAO_CHEGOU_LI.precoZerado), 0],
    ['0.01', MOSTRADA, 1],
  ])('the store’s price %s before the step ⇒ %o', async (preco, fim, n) => {
    const rig = await ateMostrar();
    novoNaLoja(rig).preco_cheio = preco;
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject(fim);
    expect(shows(rig)).toBe(n);
    conferir(rig);
  });

  it.each([
    [{ gerenciado: false }, naoChegou('estoque', MOTIVO_NAO_CHEGOU_LI.estoqueSemControle), 0],
    [{ quantidade: 0, quantidade_disponivel: 0 }, MOSTRADA, 1],
  ])('the store’s stock row %o before the step ⇒ %o', async (linha, fim, n) => {
    const rig = await ateMostrar();
    Object.assign(rig.p.estado.estoque.get(NOVO) ?? {}, linha);
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject(fim);
    expect(shows(rig)).toBe(n);
    conferir(rig);
  });

  it('a price zero on a variation the store already shows ⇒ the price end, never taken as shown', async () => {
    const rig = await ateMostrar();
    Object.assign(novoNaLoja(rig), { ativo: true, preco_cheio: '0.00' });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject(naoChegou('preco', MOTIVO_NAO_CHEGOU_LI.precoZerado));
    conferir(rig);
  });

  it('removed in the store ⇒ ONE problem for it, no PUT; the run goes on and ends `com-problemas`', async () => {
    const rig = await ateMostrar();
    novoNaLoja(rig).removido = true;
    await rig.rodarTudo();
    expect(shows(rig)).toBe(0);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.comProblemas, ocultos: OCULTO });
    expect(rig.lido().problemas).toEqual([
      expect.objectContaining({ produtoId: FILHO_2_ENVIAR_LI, codigo: C.produtoRemovido }),
    ]);
    conferir(rig);
  });

  it('a read-back that does not read ⇒ a look with the entry kept; the next read finds it shown, with no second PUT', async () => {
    const rig = await ateMostrar();
    rig.p.fila.push((r) =>
      r.metodo === 'GET' && r.caminho === DETALHE && shows(rig) > 0 ? respostaJson(500, {}) : null,
    );
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    expect(rig.lido().ocultos).toEqual(OCULTO);
    await rig.rodarTudo();
    expect(shows(rig)).toBe(1);
    expect(rig.lido()).toMatchObject({ ...MOSTRADA, emEscrita: {} });
    conferir(rig);
  });

  it('a store that keeps it hidden after the PUT ⇒ looks until the member’s pause cap; never leaves `ocultos`', async () => {
    const rig = await ateMostrar({
      loja: {
        gravacaoProduto: (corpo, detalhe, estoque) =>
          gravarProdutoApagandoLi([])({ ...corpo, ativo: false }, detalhe, estoque),
      },
    });
    await rig.rodarTudo();
    expect(shows(rig)).toBeGreaterThan(0);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: C.lojaNaoRespondeu,
      ocultos: OCULTO,
    });
    conferir(rig);
  });

  it('options the store holds otherwise ⇒ the options note, and shown', async () => {
    const rig = await ateMostrar();
    novoNaLoja(rig).variacoes = [uriOpcaoLi(GRADE_ANUNCIO_LI, 599)];
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject(MOSTRADA);
    expect(rig.lido().avisos).toContainEqual(
      expect.objectContaining({ codigo: N.opcoesDiferentes, itens: ['SKU-A-2'] }),
    );
    conferir(rig);
  });

  it('the show PUT refused (400) ⇒ the store’s refusal as its problem; it stays hidden', async () => {
    const rig = await ateMostrar();
    rig.p.fila.push((r) =>
      r.metodo === 'PUT' && r.caminho === PRODUTO ? respostaJson(400, {}) : null,
    );
    await rig.rodarTudo();
    expect(shows(rig)).toBe(1);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.comProblemas, ocultos: OCULTO });
    expect(rig.lido().problemas).toEqual([
      expect.objectContaining({ produtoId: FILHO_2_ENVIAR_LI, codigo: C.recusadoPelaLoja }),
    ]);
    conferir(rig);
  });

  it.each([
    ['preco_cheio', naoChegou('preco', MOTIVO_NAO_CHEGOU_LI.precoZerado)],
    ['estoque_gerenciado', naoChegou('estoque', MOTIVO_NAO_CHEGOU_LI.estoqueSemControle)],
    ['seo_title', MOSTRADA],
  ])('a store that empties `%s` on a product PUT ⇒ %o', async (campo, fim) => {
    const rig = await ateMostrar({ loja: { gravacaoProduto: gravarProdutoApagandoLi([campo]) } });
    await rig.rodarTudo();
    expect(shows(rig)).toBe(1);
    expect(rig.lido()).toMatchObject(fim);
    conferir(rig);
  });

  it('a listing dry run ⇒ `simulado`, the note counting the SKU once, no price or stock call', async () => {
    const rig = await montarComFilhoNovoLi({ valvula: MODO_LI.dryRun });
    await rig.iniciarEnviar();
    await rig.rodarTudo();
    expect(rig.lido().estado).toBe(E.simulado);
    expect(rig.lido().avisos.filter((n) => n.codigo === N.simulacao)).toEqual([
      expect.objectContaining({ itens: ['SKU-A-2'] }),
    ]);
    expect(rig.p.chamadas().filter((c) => /produto_(preco|estoque)/.test(c))).toEqual([]);
    expect(rig.registroDosPosts).toEqual([]);
    conferir(rig);
  });
});
