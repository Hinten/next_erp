/**
 * The Enviar rig's own checks: a family not published yet, and what `invariantesPublicacao` flags.
 * The records are written by hand here, so each rule is seen to refuse and to pass. Invented values
 * only; no store call.
 */
import { describe, expect, it } from 'vitest';
import {
  ETAPA_ANUNCIO_LI,
  ORIGEM_TAREFA_PRECO_LI,
  TIPO_TAREFA_PRECO_LI,
  type TarefaPrecoLi,
  tarefaPrecoLiSchema,
} from '@delfrance/schemas';

import type { DocData } from './fakeDb';
import { ID_FILHO_ANUNCIO_LI, ID_PAI_ANUNCIO_LI } from './lojaAnuncioLi';
import {
  FILHO_2_ENVIAR_LI,
  FILHO_ENVIAR_LI,
  ID_NOVO_ENVIAR_LI,
  RAIZ_ENVIAR_LI,
  type RigEnviarLi,
  enderecoDaFotoLi,
  montarEnviarLi,
  porFotosNoPainelLi,
} from './rigEnviarLi';
import type { EscritaDeFotoRegistrada, PostRegistrado, PutRegistrado } from './rigStatusLi';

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
    membro: produtoId,
    ...over,
  };
}

/** The job document at a photo write: a `foto` step of a running Enviar, `arq-1` reserved for 500. */
const docDaFoto = (over: DocData = {}): DocData => ({
  acao: 'enviar',
  estado: 'executando',
  passo: { produtoId: RAIZ_ENVIAR_LI, etapa: ETAPA_ANUNCIO_LI.foto },
  ocultos: {},
  fotos: { idLi: ID_PAI_ANUNCIO_LI, emEnvio: { arquivoId: 'arq-1' } },
  ...over,
});

/** `arq-1` posted on 500, in its own dispatch. */
const postDeFoto = (
  over: Partial<EscritaDeFotoRegistrada> = {},
  doc: DocData = {},
): EscritaDeFotoRegistrada => ({
  metodo: 'POST',
  caminho: '/v1/produto_imagem',
  corpo: {
    imagem_url: enderecoDaFotoLi('arq-1'),
    produto: `/api/v1/produto/${String(ID_PAI_ANUNCIO_LI)}`,
  },
  despacho: 'd-9',
  doc: docDaFoto(doc),
  ...over,
});

const APAGAR = { passo: { produtoId: RAIZ_ENVIAR_LI, etapa: ETAPA_ANUNCIO_LI.apagarFoto } };

/** Photo `id` deleted in an `apagar-foto` dispatch. */
const deleteDeFoto = (id: number, doc: DocData = {}): EscritaDeFotoRegistrada => ({
  metodo: 'DELETE',
  caminho: `/v1/produto_imagem/${String(id)}`,
  corpo: null,
  despacho: 'd-9',
  doc: docDaFoto({ ...APAGAR, ...doc }),
});

/** A direct run's price PUT for `prod-filho-1`, in its own `preco` dispatch: no fingerprint. */
const precoDireto = (over: Partial<PutRegistrado> = {}): PutRegistrado =>
  put(ID_FILHO_ANUNCIO_LI, FILHO_ENVIAR_LI, {
    caminho: `/v1/produto_preco/${String(ID_FILHO_ANUNCIO_LI)}`,
    corpo: { cheio: 10, promocional: null, sob_consulta: false },
    emEscrita: {},
    etapa: ETAPA_ANUNCIO_LI.preco,
    ...over,
  });

/**
 * A price task as the queue recorded it (generation 0 `manual` for `prod-filho-1` unless said).
 * `cru`: a payload the producer's own parse would refuse, written as is.
 */
function tarefaPreco(rig: RigEnviarLi, id: string, over: DocData = {}, cru = false): void {
  const dados = {
    tipo: TIPO_TAREFA_PRECO_LI,
    contaId: 'conta-1',
    produtoId: FILHO_ENVIAR_LI,
    origem: ORIGEM_TAREFA_PRECO_LI.manual,
    janela: 1,
    geracao: 0,
    baixar: false,
    ...over,
  };
  const payload = cru ? (dados as unknown as TarefaPrecoLi) : tarefaPrecoLiSchema.parse(dados);
  rig.filaPreco.chamadas.push({
    payload,
    id,
    scheduleTime: new Date(0),
    depoisDe: 0,
    execucao: 'exec-1',
  });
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

  it('flags a DELETE no photo step was allowed to send', () => {
    const rig = montarEnviarLi();
    rig.p.requisicoes.push({ metodo: 'DELETE', caminho: '/v1/produto_imagem/9', corpo: null });
    expect(rig.invariantesPublicacao()).toEqual(['DELETE /v1/produto_imagem/9']);
  });
});

describe('invariantesFotos', () => {
  const PANEL = 901;
  const NOVA = ID_NOVO_ENVIAR_LI;
  const OCULTA = { ocultos: { [RAIZ_ENVIAR_LI]: ID_PAI_ANUNCIO_LI } };

  it('passes a POST under its file’s reservation, and a DELETE of either photo of a visible product', () => {
    const rig = montarEnviarLi();
    rig.registroDasFotos.push(
      postDeFoto(),
      { ...deleteDeFoto(PANEL), despacho: 'd-10' },
      { ...deleteDeFoto(NOVA, { passo: docDaFoto().passo }), despacho: 'd-11' },
    );
    expect(rig.invariantesFotos()).toEqual([]);
    expect(rig.invariantesPublicacao()).toEqual([]);
    expect(rig.invariantesEnviar()).toEqual([]);
  });

  it.each([
    [
      'a POST with no reservation',
      postDeFoto({}, { fotos: { idLi: ID_PAI_ANUNCIO_LI, emEnvio: null } }),
      'foto 1: POST sem a reserva deste arquivo',
    ],
    [
      'a POST under another file’s reservation',
      postDeFoto({}, { fotos: { idLi: ID_PAI_ANUNCIO_LI, emEnvio: { arquivoId: 'arq-2' } } }),
      'foto 1: POST sem a reserva deste arquivo',
    ],
    [
      'a POST on another product than the record’s',
      postDeFoto({}, { fotos: { idLi: 999, emEnvio: { arquivoId: 'arq-1' } } }),
      'foto 1: POST em /api/v1/produto/500',
    ],
    ['a POST in a delete step', postDeFoto({}, APAGAR), 'foto 1: POST em apagar-foto'],
    [
      'a POST after the job ended',
      postDeFoto({}, { estado: 'concluido' }),
      'foto 1: POST sem um Enviar em execução',
    ],
    [
      'a DELETE while a Pausar runs',
      deleteDeFoto(PANEL, { acao: 'pausar' }),
      'foto 1: DELETE sem um Enviar em execução',
    ],
    [
      'a DELETE in the check',
      deleteDeFoto(PANEL, {
        passo: { produtoId: RAIZ_ENVIAR_LI, etapa: ETAPA_ANUNCIO_LI.conferirFotos },
      }),
      'foto 1: DELETE em conferir-fotos',
    ],
    [
      'a DELETE of a photo that is not ours, the product held hidden',
      deleteDeFoto(PANEL, OCULTA),
      'foto 1: apagou a foto 901, que não é nossa',
    ],
    [
      'a DELETE of something else',
      { ...deleteDeFoto(PANEL), caminho: '/v1/produto/501' },
      'foto 1: DELETE /v1/produto/501',
    ],
  ])('flags %s', (_caso, escrita, quebra) => {
    const rig = montarEnviarLi();
    rig.registroDasFotos.push(escrita);
    expect(rig.invariantesFotos()).toEqual([quebra]);
    expect(rig.invariantesPublicacao()).toEqual([quebra]);
  });

  it('NEAR-MISS: one of ours deleted while the product is held hidden ⇒ passes', () => {
    const rig = montarEnviarLi();
    rig.registroDasFotos.push(deleteDeFoto(NOVA, OCULTA));
    expect(rig.invariantesFotos()).toEqual([]);
  });

  it('flags a second photo write of one dispatch, and one beside a PUT', () => {
    const rig = montarEnviarLi();
    rig.registroDasFotos.push(deleteDeFoto(PANEL), deleteDeFoto(NOVA));
    expect(rig.invariantesFotos()).toEqual(['foto 2: outra escrita no mesmo despacho']);
    const comPut = montarEnviarLi();
    comPut.registroDosPuts.push(put(ID_FILHO_ANUNCIO_LI, FILHO_ENVIAR_LI));
    comPut.registroDasFotos.push({ ...deleteDeFoto(PANEL), despacho: 'd-2' });
    expect(comPut.invariantesFotos()).toEqual(['foto 1: outra escrita no mesmo despacho']);
  });

  it('flags a photo of ours the record does not know; not one it knows, nor the panel’s, nor under an open POST', () => {
    const rig = montarEnviarLi();
    porFotosNoPainelLi(rig, ID_PAI_ANUNCIO_LI, [PANEL, NOVA]);
    const semear = (over: DocData) => {
      const fotos = { idLi: ID_PAI_ANUNCIO_LI, novas: [], naLoja: [], emEnvio: null, ...over };
      rig.db.seed(rig.caminhos.doc, { fotos });
    };
    semear({});
    expect(rig.invariantesFotos()).toEqual([
      `a foto ${String(NOVA)} é nossa e o registro não sabe`,
    ]);
    for (const over of [
      { novas: [{ idLi: NOVA }] },
      { naLoja: [{ idLi: NOVA }] },
      { emEnvio: { arquivoId: 'arq-1' } },
    ]) {
      semear(over);
      expect(rig.invariantesFotos()).toEqual([]);
    }
  });
});

describe('invariantesPublicacao, the direct price and stock runs', () => {
  it('a price PUT in its member’s `preco` dispatch passes with no fingerprint; so does a stock one in `estoque`', () => {
    const rig = montarEnviarLi();
    rig.registroDosPuts.push(
      precoDireto(),
      precoDireto({
        caminho: `/v1/produto_estoque/${String(ID_FILHO_ANUNCIO_LI)}`,
        corpo: { gerenciado: true, quantidade: 3 },
        despacho: 'd-3',
        etapa: ETAPA_ANUNCIO_LI.estoque,
      }),
    );
    expect(rig.invariantesPublicacao()).toEqual([]);
  });

  it.each([
    ['in a `corpo` dispatch', { etapa: ETAPA_ANUNCIO_LI.corpo }, '/v1/produto_preco/501'],
    [
      'in another member’s `preco` dispatch',
      { membro: FILHO_2_ENVIAR_LI },
      '/v1/produto_preco/501',
    ],
    [
      'a stock path in a `preco` dispatch',
      { caminho: '/v1/produto_estoque/501' },
      '/v1/produto_estoque/501',
    ],
    ['the price set by ids', { caminho: '/v1/produto_preco/set/501' }, '/v1/produto_preco/set/501'],
    [
      'to another product resource in an `estoque` dispatch',
      { caminho: '/v1/produto_imagem/501', etapa: ETAPA_ANUNCIO_LI.estoque },
      '/v1/produto_imagem/501',
    ],
  ])('flags a direct PUT %s', (_caso, over, caminho) => {
    const rig = montarEnviarLi();
    rig.registroDosPuts.push(precoDireto(over));
    expect(rig.invariantesPublicacao()).toEqual([`PUT 1: ${caminho}`]);
  });

  it('flags a direct PUT carrying `ativo`, and a second PUT of its dispatch', () => {
    const rig = montarEnviarLi();
    rig.registroDosPuts.push(precoDireto({ corpo: { cheio: 10, ativo: false } }));
    expect(rig.invariantesPublicacao()).toEqual(['PUT 1: mandou o ativo']);
    const dois = montarEnviarLi();
    dois.registroDosPuts.push(precoDireto(), precoDireto());
    expect(dois.invariantesPublicacao()).toEqual(['d-2: 2 PUTs']);
  });
});

describe('invariantesFilas, the direct runs’ follow-ups', () => {
  const DERIVA = { origem: ORIGEM_TAREFA_PRECO_LI.deriva, geracao: 1, baixar: true };

  it('a generation-1 follow-up for a variation a direct price run wrote passes', () => {
    const rig = montarEnviarLi();
    rig.registroDosPuts.push(precoDireto());
    tarefaPreco(rig, 'deriva-1', DERIVA);
    expect(rig.invariantesFilas()).toEqual([]);
  });

  it.each([
    ['generation 0', true, { ...DERIVA, geracao: 0 }, ['preço: deriva de geração 0']],
    ['with no lowering', true, { ...DERIVA, baixar: false }, ['preço: deriva sem baixar']],
    [
      'for a variation no direct run wrote',
      false,
      DERIVA,
      [`preço: deriva sem envio direto de ${FILHO_ENVIAR_LI}`],
    ],
  ])('flags a follow-up %s', (_caso, direto, over, quebras) => {
    const rig = montarEnviarLi();
    if (direto) rig.registroDosPuts.push(precoDireto());
    tarefaPreco(rig, 'deriva-1', over, over.geracao === 0);
    expect(rig.invariantesFilas()).toEqual(quebras);
  });

  it('flags a second price follow-up of one variation', () => {
    const rig = montarEnviarLi();
    rig.registroDosPuts.push(precoDireto());
    tarefaPreco(rig, 'deriva-1', DERIVA);
    tarefaPreco(rig, 'deriva-2', DERIVA);
    expect(rig.invariantesFilas()).toEqual([`preço: 2 derivas de ${FILHO_ENVIAR_LI}`]);
  });

  it('flags a generation-0 task for a variation the run created or holds hidden, and not for another', () => {
    const rig = montarEnviarLi();
    tarefaPreco(rig, 'manual-1');
    expect(rig.invariantesFilas()).toEqual([]);
    const criado = montarEnviarLi();
    const intencao = { ...INTENCAO, produtoId: FILHO_ENVIAR_LI, sku: 'SKU-A-1' };
    criado.registroDosPosts.push(post({ intencao }, { sku: 'SKU-A-1' }));
    tarefaPreco(criado, 'manual-1');
    expect(criado.invariantesFilas()).toEqual([`preço: ${FILHO_ENVIAR_LI} criado ou oculto`]);
    const oculto = montarEnviarLi();
    oculto.db.seed(oculto.caminhos.doc, { ocultos: { [FILHO_ENVIAR_LI]: ID_FILHO_ANUNCIO_LI } });
    tarefaPreco(oculto, 'manual-1');
    expect(oculto.invariantesFilas()).toEqual([`preço: ${FILHO_ENVIAR_LI} criado ou oculto`]);
  });

  it('NEAR-MISS: a variation an earlier run created ⇒ a later run’s task for it is no finding', () => {
    const rig = montarEnviarLi();
    const intencao = { ...INTENCAO, produtoId: FILHO_ENVIAR_LI, sku: 'SKU-A-1' };
    rig.registroDosPosts.push(post({ intencao, execucao: 'exec-0' }, { sku: 'SKU-A-1' }));
    tarefaPreco(rig, 'manual-1');
    expect(rig.invariantesFilas()).toEqual([]);
  });

  it('an `ocultos` entry naming another store id than the link ⇒ not held hidden, no finding', () => {
    const rig = montarEnviarLi();
    rig.db.seed(rig.caminhos.doc, { ocultos: { [FILHO_ENVIAR_LI]: 999 } });
    tarefaPreco(rig, 'manual-1');
    expect(rig.invariantesFilas()).toEqual([]);
  });
});
