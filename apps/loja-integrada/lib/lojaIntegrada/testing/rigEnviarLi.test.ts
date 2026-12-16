/**
 * The Enviar rig's own checks: a family not published yet, and what `invariantesPublicacao` flags.
 * The records are written by hand here, so each rule is seen to refuse and to pass. Invented values
 * only; no store call.
 */
import { describe, expect, it } from 'vitest';
import { ETAPA_ANUNCIO_LI } from '@delfrance/schemas';

import type { DocData } from './fakeDb';
import { ID_FILHO_ANUNCIO_LI, ID_PAI_ANUNCIO_LI } from './lojaAnuncioLi';
import { FILHO_ENVIAR_LI, RAIZ_ENVIAR_LI, montarEnviarLi } from './rigEnviarLi';
import type { PostRegistrado, PutRegistrado } from './rigStatusLi';

const INTENCAO = { produtoId: RAIZ_ENVIAR_LI, sku: 'SKU-A', execucao: 'exec-1', despacho: 'd-1' };

function post(over: Partial<PostRegistrado> = {}, corpo: DocData = {}): PostRegistrado {
  return {
    caminho: '/v1/produto',
    corpo: { sku: 'SKU-A', tipo: 'atributo', ativo: false, ...corpo },
    execucao: 'exec-1',
    despacho: 'd-1',
    estado: 'executando',
    intencao: INTENCAO,
    ...over,
  };
}

function put(id: number, produtoId: string, over: Partial<PutRegistrado> = {}): PutRegistrado {
  return {
    caminho: `/v1/produto/${String(id)}`,
    corpo: { ativo: false },
    acao: 'enviar',
    reserva: null,
    despacho: 'd-2',
    visiveisSemPreco: [],
    emEscrita: { [produtoId]: { idLi: id, despacho: 'd-2' } },
    estado: 'executando',
    ativoNaLoja: false,
    etapa: ETAPA_ANUNCIO_LI.corpo,
    ...over,
  };
}

describe('the Enviar rig, a family not in the store yet', () => {
  it('seeds no link, no anchor field and no store product', () => {
    const rig = montarEnviarLi({ familia: { semVinculos: true, segundoFilho: {} } });
    for (const produtoId of rig.db.idsEm('produtos')) {
      expect(rig.db.idsEm(`produtos/${produtoId}/produtolojaintegrada`)).toEqual([]);
      expect(rig.db.ler(`produtos/${produtoId}`)).not.toHaveProperty('integracoesComProduto');
    }
    expect([...rig.p.estado.produtos.keys()]).toEqual([]);
  });

  it('the neighbour: a published family keeps its links and its store products', () => {
    const rig = montarEnviarLi();
    expect(rig.db.idsEm(`produtos/${FILHO_ENVIAR_LI}/produtolojaintegrada`)).not.toEqual([]);
    expect(rig.p.estado.produtos.has(ID_PAI_ANUNCIO_LI)).toBe(true);
  });
});

describe('invariantesPublicacao', () => {
  it('passes one POST under its own intent', () => {
    const rig = montarEnviarLi({ familia: { semVinculos: true } });
    rig.registroDosPosts.push(post());
    expect(rig.invariantesPublicacao()).toEqual([]);
  });

  it('flags a second POST of one SKU in one run, and not one in another run', () => {
    const rig = montarEnviarLi({ familia: { semVinculos: true } });
    rig.registroDosPosts.push(post(), post());
    expect(rig.invariantesPublicacao()).toEqual(['exec-1 SKU-A: 2 POSTs']);
    const outro = montarEnviarLi({ familia: { semVinculos: true } });
    const intencao = { ...INTENCAO, execucao: 'exec-2' };
    outro.registroDosPosts.push(post(), post({ execucao: 'exec-2', intencao }));
    expect(outro.invariantesPublicacao()).toEqual([]);
  });

  it('a POST leaving after a Pausar took the job counts under its intent’s run', () => {
    const rig = montarEnviarLi({ familia: { semVinculos: true } });
    rig.registroDosPosts.push(post({ execucao: 'exec-pausar' }));
    expect(rig.invariantesPublicacao()).toEqual([]);
    rig.registroDosPosts.push(post());
    expect(rig.invariantesPublicacao()).toEqual(['exec-1 SKU-A: 2 POSTs']);
  });

  it.each([
    ['no intent', post({ intencao: null }), 'POST 1: sem a intenção deste despacho'],
    [
      "another dispatch's intent",
      post({ intencao: { ...INTENCAO, despacho: 'd-0' } }),
      'POST 1: sem a intenção deste despacho',
    ],
    [
      'an intent for another SKU',
      post({ intencao: { ...INTENCAO, sku: 'SKU-B' } }),
      'POST 1: sem a intenção deste despacho',
    ],
    ['an ended job', post({ estado: 'erro' }), 'POST 1: o trabalho já tinha acabado'],
    ['a visible product', post({}, { ativo: true }), 'POST 1: ativo true'],
    ['photos', post({}, { imagens: [] }), 'POST 1: mandou fotos'],
    [
      'a variation with categories',
      post({}, { tipo: 'atributo_opcao', categorias: [] }),
      'POST 1: uma variação com categorias',
    ],
  ])('flags a POST with %s', (_caso, p, quebra) => {
    const rig = montarEnviarLi({ familia: { semVinculos: true } });
    rig.registroDosPosts.push(p);
    expect(rig.invariantesPublicacao()).toEqual([quebra]);
  });

  it('a variation without categories passes', () => {
    const rig = montarEnviarLi({ familia: { semVinculos: true } });
    rig.registroDosPosts.push(post({}, { tipo: 'atributo_opcao', categorias: null }));
    expect(rig.invariantesPublicacao()).toEqual([]);
  });

  it('a product PUT passes under its fingerprint; without it, it is flagged', () => {
    const rig = montarEnviarLi();
    rig.registroDosPuts.push(put(ID_FILHO_ANUNCIO_LI, FILHO_ENVIAR_LI));
    expect(rig.invariantesPublicacao()).toEqual([]);
    rig.registroDosPuts.push(
      put(ID_FILHO_ANUNCIO_LI, FILHO_ENVIAR_LI, { despacho: 'd-3', emEscrita: {} }),
    );
    expect(rig.invariantesPublicacao()).toEqual(['PUT 2: sem a reserva deste despacho']);
  });

  it.each([
    ['an ended job', { estado: 'erro' }, 'PUT 1: o trabalho já tinha acabado'],
    ['photos', { corpo: { ativo: false, imagens: [] } }, 'PUT 1: mandou fotos'],
    [
      'a variation with categories',
      { corpo: { ativo: false, categorias: ['/api/v1/categoria/1'] } },
      'PUT 1: uma variação com categorias',
    ],
  ])('flags a product PUT with %s', (_caso, over, quebra) => {
    const rig = montarEnviarLi();
    rig.registroDosPuts.push(put(ID_FILHO_ANUNCIO_LI, FILHO_ENVIAR_LI, over));
    expect(rig.invariantesPublicacao()).toEqual([quebra]);
  });

  it('the main product’s PUT may carry its categories; a variation’s may say none', () => {
    const rig = montarEnviarLi();
    const emEscrita = { [RAIZ_ENVIAR_LI]: { idLi: ID_PAI_ANUNCIO_LI, despacho: 'd-3' } };
    rig.registroDosPuts.push(
      put(ID_PAI_ANUNCIO_LI, RAIZ_ENVIAR_LI, {
        corpo: { ativo: false, categorias: ['/api/v1/categoria/1'] },
        despacho: 'd-3',
        emEscrita,
      }),
      put(ID_FILHO_ANUNCIO_LI, FILHO_ENVIAR_LI, { corpo: { ativo: false, categorias: null } }),
    );
    expect(rig.invariantesPublicacao()).toEqual([]);
  });

  it('flags an Enviar’s PUT to anything but a product', () => {
    const rig = montarEnviarLi();
    rig.registroDosPuts.push(
      put(ID_FILHO_ANUNCIO_LI, FILHO_ENVIAR_LI, { caminho: '/v1/produto_preco/501' }),
    );
    expect(rig.invariantesPublicacao()).toEqual(['PUT 1: /v1/produto_preco/501']);
  });

  it('flags two PUTs of one dispatch', () => {
    const rig = montarEnviarLi();
    rig.registroDosPuts.push(put(ID_FILHO_ANUNCIO_LI, FILHO_ENVIAR_LI));
    rig.registroDosPuts.push(put(ID_FILHO_ANUNCIO_LI, FILHO_ENVIAR_LI));
    expect(rig.invariantesPublicacao()).toEqual(['d-2: 2 PUTs']);
  });

  it('a show changes `ativo` only in its own step', () => {
    const rig = montarEnviarLi();
    const corpo = { ativo: true };
    rig.registroDosPuts.push(
      put(ID_FILHO_ANUNCIO_LI, FILHO_ENVIAR_LI, { corpo, etapa: ETAPA_ANUNCIO_LI.mostrar }),
      put(ID_PAI_ANUNCIO_LI, RAIZ_ENVIAR_LI, {
        corpo,
        despacho: 'd-3',
        emEscrita: { [RAIZ_ENVIAR_LI]: { idLi: ID_PAI_ANUNCIO_LI, despacho: 'd-3' } },
        etapa: ETAPA_ANUNCIO_LI.mostrarPai,
      }),
    );
    expect(rig.invariantesPublicacao()).toEqual([]);
    rig.registroDosPuts.push(
      put(ID_FILHO_ANUNCIO_LI, FILHO_ENVIAR_LI, {
        corpo,
        despacho: 'd-4',
        emEscrita: { [FILHO_ENVIAR_LI]: { idLi: ID_FILHO_ANUNCIO_LI, despacho: 'd-4' } },
        etapa: ETAPA_ANUNCIO_LI.mostrarPai,
      }),
      put(ID_PAI_ANUNCIO_LI, RAIZ_ENVIAR_LI, {
        corpo,
        despacho: 'd-5',
        emEscrita: { [RAIZ_ENVIAR_LI]: { idLi: ID_PAI_ANUNCIO_LI, despacho: 'd-5' } },
        etapa: ETAPA_ANUNCIO_LI.mostrar,
      }),
    );
    expect(rig.invariantesPublicacao()).toEqual([
      'PUT 3: mudou o ativo em mostrar-pai',
      'PUT 4: mudou o ativo em mostrar',
    ]);
  });

  it('flags any verb but GET, PUT and POST', () => {
    const rig = montarEnviarLi();
    rig.p.requisicoes.push({ metodo: 'DELETE', caminho: '/v1/produto_imagem/9', corpo: null });
    expect(rig.invariantesPublicacao()).toEqual(['DELETE /v1/produto_imagem/9']);
  });
});
