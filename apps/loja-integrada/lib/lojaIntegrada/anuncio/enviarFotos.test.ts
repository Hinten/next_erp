/**
 * Whole Enviar runs with photos (master plan step 11), over the production step table: a new
 * family's first publish, an edit that replaces a photo set, the same edit with nothing changed, the
 * gate over a first publish with and without a photo of ours, a Pausar taking each photo step over,
 * a task delivered twice, and what each photo task costs. Every run ends with the rig's rules.
 * Invented values only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { produtoCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  ESPERA_FOTOS_MANTIDAS_LI_MS,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  type EtapaAnuncioLi,
  FASE_FOTOS_LI,
  mensagemNotaAnuncioLi,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { CANARIO_ENV_LI, MODO_LI, VALVULA_ENV_LI } from '../core/valvulas';
import { asDb } from '../testing/fakeDb';
import { AGORA_MS } from '../testing/fixtures';
import { ID_PAI_ANUNCIO_LI } from '../testing/lojaAnuncioLi';
import { naProxima, respostaJson } from '../testing/plataformaEscritaLi';
import {
  CONTA_ENVIAR_LI,
  FILHO_ENVIAR_LI,
  ID_NOVO_ENVIAR_LI,
  type OpcoesFamiliaEnviarLi,
  type OpcoesRigEnviarLi,
  PRECO_DA_RAIZ_ENVIAR_LI,
  RAIZ_ENVIAR_LI,
  type RigEnviarLi,
  ateOPassoLi,
  fotosApagadasLi,
  fotosNaLojaLi,
  fotosPostadasLi,
  montarEnviarLi,
  porFotosNoPainelLi,
} from '../testing/rigEnviarLi';
import { desfechoStatusLi } from '../testing/rigStatusLi';
import { mensagemDoErroLi } from './estadoAnuncio';
import { PIOR_PASSO_ANUNCIO_LI_MS } from './passosStatus';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('enviarFotos.test: o fetch global não pode ser chamado');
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
const F = FASE_FOTOS_LI;
const ETAPA = ETAPA_ANUNCIO_LI;
const RAIZ = RAIZ_ENVIAR_LI;
/** The `n`th id the store gives what a run creates (from 1). */
const novo = (n: number) => ID_NOVO_ENVIAR_LI + n - 1;
/** Two photos a person put in the store's panel. */
const PAINEL_1 = 901;
const PAINEL_2 = 902;

const get = (id: number) => `GET /v1/produto/${String(id)}/`;
const put = (id: number) => `PUT /v1/produto/${String(id)}`;
const apagar = (id: number) => `DELETE /v1/produto_imagem/${String(id)}`;
const GET_PAI = get(ID_PAI_ANUNCIO_LI);
const POST_FOTO = 'POST /v1/produto_imagem';

const vista = (arquivoId: string, idLi: number, posicao: number) => ({
  arquivoId,
  idLi,
  tabela: false,
  posicao,
  principal: posicao === 0,
});

function conferir(rig: RigEnviarLi): void {
  expect(rig.invariantesPublicacao()).toEqual([]);
  expect(rig.invariantesFilas()).toEqual([]);
}

/** A click on Enviar and every task it queues. */
async function enviar(rig: RigEnviarLi, mostrar = false): Promise<void> {
  await rig.iniciarEnviar({ mostrar });
  await rig.rodarTudo();
  conferir(rig);
}

/** The store calls `f` makes. */
async function chamadasDe(rig: RigEnviarLi, f: () => Promise<unknown>): Promise<string[]> {
  const antes = rig.p.chamadas().length;
  await f();
  return rig.p.chamadas().slice(antes);
}

/** A family the store does not have, each variation with its own photo and two of the main product. */
const familiaNova = (o: OpcoesRigEnviarLi = {}): RigEnviarLi =>
  montarEnviarLi({
    ...o,
    filas: 'abertas',
    familia: {
      semVinculos: true,
      raiz: PRECO_DA_RAIZ_ENVIAR_LI,
      fotos: { raiz: ['arq-1', 'arq-2'], filho: ['arq-3'], segundoFilho: ['arq-4'] },
      segundoFilho: {},
    },
  });

/** A published family with three ERP photos over two a person put in the store. */
function familiaComPainel(o: OpcoesRigEnviarLi = {}): RigEnviarLi {
  const rig = montarEnviarLi({
    ...o,
    familia: { fotos: { raiz: ['arq-1', 'arq-2', 'arq-3'] } },
  });
  porFotosNoPainelLi(rig, ID_PAI_ANUNCIO_LI, [PAINEL_1, PAINEL_2]);
  return rig;
}
const TRES = [novo(1), novo(2), novo(3)];

describe('whole runs', () => {
  it('a new family of two with "Mostrar na loja" ⇒ created, priced, stocked, shown, its photos posted and checked, then the main product shown', async () => {
    const rig = familiaNova();
    const [raiz, v1, v2] = [novo(1), novo(2), novo(3)];
    const [f1, f2, f3, f4] = [novo(4), novo(5), novo(6), novo(7)];
    const calls = await chamadasDe(rig, () => enviar(rig, true));
    const fotos = calls.slice(calls.indexOf(POST_FOTO) - 1);
    expect(fotos).toEqual([
      ...[get(raiz), POST_FOTO],
      ...[get(raiz), POST_FOTO],
      ...[get(raiz), POST_FOTO],
      ...[get(raiz), POST_FOTO],
      // None left to post; then the check, which closes the phase: no old photo, no delete step.
      get(raiz),
      get(raiz),
      // The gate, then the main product's show.
      get(raiz),
      `GET /v1/produto_preco/set/${String(v1)};${String(v2)}`,
      ...[get(raiz), put(raiz), get(raiz)],
    ]);
    expect(fotosPostadasLi(rig)).toEqual([
      { arquivo: 'arq-3_jpeg', mime: 'image/jpeg', principal: true, posicao: 0 },
      { arquivo: 'arq-4_jpeg', mime: 'image/jpeg', principal: false, posicao: 1 },
      { arquivo: 'arq-1_jpeg', mime: 'image/jpeg', principal: false, posicao: 2 },
      { arquivo: 'arq-2_jpeg', mime: 'image/jpeg', principal: false, posicao: 3 },
    ]);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.lido().ocultos).toEqual({});
    expect(rig.db.ler(`produtos/${RAIZ}`)?.publicado).toBe(true);
    expect(rig.p.estado.produtos.get(raiz)?.ativo).toBe(true);
    const lista = ['arq-3', 'arq-4', 'arq-1', 'arq-2'].map((id) => ({
      arquivoId: `${id}_jpeg`,
      tabela: false,
    }));
    const { fotos: registro } = rig.lido();
    expect(registro).toEqual({
      idLi: raiz,
      fase: F.completa,
      totalFotos: 4,
      lista,
      novas: lista.map((f, i) => ({ ...f, idLi: [f1, f2, f3, f4][i] })),
      recusadas: [],
      antigas: [],
      emEnvio: null,
      naLoja: [
        vista('arq-3_jpeg', f1, 0),
        vista('arq-4_jpeg', f2, 1),
        vista('arq-1_jpeg', f3, 2),
        vista('arq-2_jpeg', f4, 3),
      ],
      em: registro?.em,
    });
  });

  it('two panel photos replaced by three ⇒ three POSTs, one check, two DELETEs, one closing read; the same edit again ⇒ one read per member', async () => {
    const rig = familiaComPainel();
    expect(await chamadasDe(rig, () => enviar(rig))).toEqual([
      ...[GET_PAI, get(501)],
      ...[GET_PAI, POST_FOTO],
      ...[GET_PAI, POST_FOTO],
      ...[GET_PAI, POST_FOTO],
      GET_PAI,
      GET_PAI,
      ...[GET_PAI, apagar(PAINEL_1)],
      ...[GET_PAI, apagar(PAINEL_2)],
      GET_PAI,
    ]);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.lido().fotos).toMatchObject({ fase: F.completa, antigas: [], emEnvio: null });
    expect(fotosNaLojaLi(rig, ID_PAI_ANUNCIO_LI)).toEqual(TRES);

    const { fotos } = rig.lido();
    expect(await chamadasDe(rig, () => enviar(rig))).toEqual([GET_PAI, get(501)]);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.lido().fotos).toEqual(fotos);
  });
});

/* -------------------------------------------------------------------------- */
/*                        A first publish with no photo of ours                */
/* -------------------------------------------------------------------------- */

describe('the gate looks at the photos of a main product the store does not show', () => {
  /** The main product and its one variation, as this run creates them. */
  const ID = novo(1);
  const FILHO_NA_LOJA = novo(2);
  const PRECOS = `GET /v1/produto_preco/set/${String(FILHO_NA_LOJA)}`;
  const publicado = (rig: RigEnviarLi) => rig.db.ler(`produtos/${RAIZ}`)?.publicado;

  /** A family of one the store does not have, by default with one photo in the ERP. */
  const familiaDeUm = (
    familia: OpcoesFamiliaEnviarLi = {},
    o: OpcoesRigEnviarLi = {},
  ): RigEnviarLi =>
    montarEnviarLi({
      ...o,
      filas: 'abertas',
      familia: {
        semVinculos: true,
        raiz: PRECO_DA_RAIZ_ENVIAR_LI,
        fotos: { raiz: ['arq-1'] },
        ...familia,
      },
    });

  function paiNaLoja(rig: RigEnviarLi) {
    const produto = rig.p.estado.produtos.get(ID);
    if (produto === undefined) throw new Error('a loja não tem o produto principal');
    return produto;
  }

  /** The next `n` photos sent are refused. */
  const recusar = (rig: RigEnviarLi, n: number) => {
    for (let i = 0; i < n; i++) {
      rig.p.fila.push(naProxima('/v1/produto_imagem', 'POST', () => respostaJson(400, {})));
    }
  };

  /** An Enviar with "Mostrar na loja", run until the gate waits. */
  async function ateOPortao(rig: RigEnviarLi): Promise<void> {
    await rig.iniciarEnviar({ mostrar: true });
    await ateOPassoLi(rig, RAIZ, ETAPA.gate);
  }

  /** The gate's task, then the rest of the run: the calls of each. */
  async function doPortaoAoFim(rig: RigEnviarLi): Promise<readonly [string[], string[]]> {
    const portao = await chamadasDe(rig, () => rig.rodarProxima());
    const resto = await chamadasDe(rig, () => rig.rodarTudo());
    conferir(rig);
    return [portao, resto];
  }

  function semFotos(rig: RigEnviarLi): void {
    const codigo = C.semFotos;
    const mensagem = mensagemDoErroLi(ACAO_ANUNCIO_LI.enviar, { codigo, params: {} });
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo, mensagem, problemas: [] });
    expect(rig.lido().ocultos).toEqual({ [RAIZ]: ID });
    expect(paiNaLoja(rig).ativo).toBe(false);
    expect(publicado(rig)).toBeUndefined();
  }

  function mostrada(rig: RigEnviarLi): void {
    expect(rig.lido()).toMatchObject({ estado: E.concluido, codigo: null, problemas: [] });
    expect(rig.lido().ocultos).toEqual({});
    expect(paiNaLoja(rig).ativo).toBe(true);
    expect(publicado(rig)).toBe(true);
  }

  it('every photo refused ⇒ `sem-fotos` on the gate’s one read: still hidden, not published; the next Enviar posts them again and shows it', async () => {
    const rig = familiaDeUm({ fotos: { raiz: ['arq-1', 'arq-2'] } });
    recusar(rig, 2);
    await ateOPortao(rig);
    expect(await doPortaoAoFim(rig)).toEqual([[get(ID)], []]);
    semFotos(rig);
    expect(rig.lido().avisos).toContainEqual(expect.objectContaining({ codigo: N.fotosRecusadas }));

    await enviar(rig, true);
    expect(fotosPostadasLi(rig)).toHaveLength(4);
    mostrada(rig);
  });

  it('NEAR-MISS: one photo of two accepted ⇒ shown', async () => {
    const rig = familiaDeUm({ fotos: { raiz: ['arq-1', 'arq-2'] } });
    recusar(rig, 1);
    await ateOPortao(rig);
    expect((await doPortaoAoFim(rig))[0]).toEqual([get(ID), PRECOS]);
    mostrada(rig);
  });

  it('a photo the store took and never showed ⇒ `sem-fotos`; NEAR-MISS: shown by the time of the gate ⇒ shown', async () => {
    const rig = familiaDeUm({}, { loja: { fotoAceita: 'nunca-mostra' } });
    await ateOPortao(rig);
    const foto = rig.lido().fotos?.novas[0]?.idLi;
    expect(foto).toBe(novo(3));
    await doPortaoAoFim(rig);
    semFotos(rig);

    const outro = familiaDeUm({}, { loja: { fotoAceita: 'nunca-mostra' } });
    await ateOPortao(outro);
    paiNaLoja(outro).imagens = [{ id: foto, posicao: '0', principal: true }];
    await doPortaoAoFim(outro);
    mostrada(outro);
  });

  it.each([
    ['the size chart’s alone', 'arq-t_jpeg', semFotos],
    ['NEAR-MISS: the product’s alone', 'arq-1_jpeg', mostrada],
  ] as const)('what stands of our photos: %s', async (_caso, arquivoId, fim) => {
    const rig = familiaDeUm({ fotos: { raiz: ['arq-1'], tabela: ['arq-t'] } });
    await ateOPortao(rig);
    const fica = rig.lido().fotos?.novas.find((f) => f.arquivoId === arquivoId)?.idLi;
    expect(fotosNaLojaLi(rig, ID)).toHaveLength(2);
    const imagens = paiNaLoja(rig).imagens as { readonly id: number }[];
    paiNaLoja(rig).imagens = imagens.filter((i) => i.id === fica);
    expect(fotosNaLojaLi(rig, ID)).toEqual([fica]);
    await doPortaoAoFim(rig);
    fim(rig);
  });

  it('a photo a person put in the panel is not ours ⇒ `sem-fotos`, and it stays', async () => {
    const rig = familiaDeUm();
    recusar(rig, 1);
    await ateOPortao(rig);
    porFotosNoPainelLi(rig, ID, [PAINEL_1]);
    await doPortaoAoFim(rig);
    semFotos(rig);
    expect(fotosNaLojaLi(rig, ID)).toEqual([PAINEL_1]);
  });

  it('every photo refused, then one a person put in the panel ⇒ an Enviar within 24 h posts nothing and says why; the first one after them posts again and shows it', async () => {
    const rig = familiaDeUm();
    recusar(rig, 1);
    await enviar(rig, true);
    porFotosNoPainelLi(rig, ID, [PAINEL_1]);
    expect(await chamadasDe(rig, () => enviar(rig, true))).not.toContain(POST_FOTO);
    semFotos(rig);
    const params = { nomes: ['nº 1'], resultado: 'antigas-mantidas' } as const;
    expect(rig.lido().avisos).toContainEqual(
      expect.objectContaining({ mensagem: mensagemNotaAnuncioLi(N.fotosRecusadas, params) }),
    );

    rig.relogio.agoraMs += ESPERA_FOTOS_MANTIDAS_LI_MS;
    await enviar(rig, true);
    expect(fotosPostadasLi(rig)).toHaveLength(2);
    mostrada(rig);
  });

  it('the record of another store product names no photo of this one ⇒ `sem-fotos`', async () => {
    const rig = familiaDeUm();
    await ateOPortao(rig);
    const { fotos } = rig.lido();
    rig.db.seed(rig.caminhos.doc, { ...rig.bruto(), fotos: { ...fotos, idLi: ID + 900 } });
    await rig.rodarTudo();
    semFotos(rig);
  });

  it('ERP photos with no usable file ⇒ `sem-fotos`, the note naming them; nothing was posted', async () => {
    const rig = familiaDeUm({ arquivos: { 'arq-1': null, 'arq-1_jpeg': null } });
    await enviar(rig, true);
    semFotos(rig);
    expect(fotosPostadasLi(rig)).toEqual([]);
    expect(rig.lido().avisos).toContainEqual(
      expect.objectContaining({ codigo: N.fotoSemArquivo, itens: ['nº 1'] }),
    );
  });

  it('the size chart not found when the photos’ turn comes ⇒ none is posted: `sem-fotos`, and its note', async () => {
    const rig = familiaDeUm();
    await rig.iniciarEnviar({ mostrar: true });
    await ateOPassoLi(rig, RAIZ, ETAPA.foto);
    const raiz = rig.db.ler(`produtos/${RAIZ}`);
    rig.db.seed(`produtos/${RAIZ}`, { ...raiz, tabelaDeMedidasModaUid: 'tabMedi/tab-9' });
    await rig.rodarTudo();
    conferir(rig);
    semFotos(rig);
    expect(fotosPostadasLi(rig)).toEqual([]);
    expect(rig.lido().avisos).toContainEqual(
      expect.objectContaining({ codigo: N.tabelaNaoEncontrada }),
    );
  });

  it.each([
    ['no photo', {}],
    ['only the size chart’s', { tabela: ['arq-t'] }],
  ])('NEAR-MISS: the ERP has %s ⇒ shown without one, and its note', async (_caso, fotos) => {
    const rig = familiaDeUm({ fotos });
    await enviar(rig, true);
    mostrada(rig);
    expect(fotosNaLojaLi(rig, ID)).toEqual([]);
    expect(rig.lido().avisos).toContainEqual(
      expect.objectContaining({
        codigo: N.semFotosNoErp,
        mensagem: mensagemNotaAnuncioLi(N.semFotosNoErp, { novo: true }),
      }),
    );
  });

  it('NEAR-MISS: a person showed it before the gate ⇒ never judged: published as it is', async () => {
    const rig = familiaDeUm();
    recusar(rig, 1);
    await ateOPortao(rig);
    paiNaLoja(rig).ativo = true;
    expect(await doPortaoAoFim(rig)).toEqual([[get(ID)], [get(ID)]]);
    mostrada(rig);
  });

  it('NEAR-MISS: a Reativar never asks: a product with ERP photos and none in the store, paused, is shown again', async () => {
    const rig = montarEnviarLi({ familia: { fotos: { raiz: ['arq-1'] } } });
    for (const [acao, ativo] of [
      [ACAO_ANUNCIO_LI.pausar, false],
      [ACAO_ANUNCIO_LI.reativar, true],
    ] as const) {
      expect((await rig.iniciar(acao)).kind).toBe('iniciado');
      await rig.rodarTudo();
      expect(rig.lido()).toMatchObject({ acao, estado: E.concluido });
      expect(rig.paiNaLoja().ativo).toBe(ativo);
    }
    expect(fotosNaLojaLi(rig, ID_PAI_ANUNCIO_LI)).toEqual([]);
  });

  it('NEAR-MISS: a dry run over the same product ⇒ `simulado`, as with a photo', async () => {
    const rig = familiaDeUm();
    recusar(rig, 1);
    await enviar(rig, true);
    semFotos(rig);
    rig.ambiente[VALVULA_ENV_LI.anuncio] = MODO_LI.dryRun;
    await enviar(rig, true);
    expect(rig.lido()).toMatchObject({ estado: E.simulado, codigo: null });
    expect(paiNaLoja(rig).ativo).toBe(false);
  });

  it('NEAR-MISS: the valve on, the family outside the canary ⇒ `simulado`: the gate does not ask either', async () => {
    const rig = familiaDeUm();
    recusar(rig, 1);
    await enviar(rig, true);
    rig.ambiente[CANARIO_ENV_LI.anuncio] = `${CONTA_ENVIAR_LI}:erp:prod-outro`;
    await enviar(rig, true);
    expect(rig.lido()).toMatchObject({ estado: E.simulado, codigo: null });
    expect(paiNaLoja(rig).ativo).toBe(false);
  });

  it('NEAR-MISS: a dry run and a photo list that does not read ⇒ `simulado`, with no second look', async () => {
    const rig = familiaDeUm();
    recusar(rig, 1);
    await enviar(rig, true);
    rig.ambiente[VALVULA_ENV_LI.anuncio] = MODO_LI.dryRun;
    paiNaLoja(rig).imagens = 'x';
    await ateOPortao(rig);
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('passo');
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.lido()).toMatchObject({ estado: E.simulado, codigo: null });
  });

  it('NEAR-MISS: a Reativar does not look again at a photo list that does not read', async () => {
    const rig = montarEnviarLi({ familia: { fotos: { raiz: ['arq-1'] } } });
    await rig.iniciar(ACAO_ANUNCIO_LI.pausar);
    await rig.rodarTudo();
    rig.paiNaLoja().imagens = 'x';
    await rig.iniciar(ACAO_ANUNCIO_LI.reativar);
    // The run's first task is the gate's.
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('passo');
    expect(rig.lido()).toMatchObject({ gate: { ids: [501] }, estado: E.executando });
  });

  it('a variation list that does not read ⇒ looked at again before the photos are judged', async () => {
    const rig = familiaDeUm();
    recusar(rig, 1);
    await ateOPortao(rig);
    const { filhos } = paiNaLoja(rig);
    paiNaLoja(rig).filhos = 'x';
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    expect(rig.lido()).toMatchObject({ estado: E.executando, codigo: null });
    paiNaLoja(rig).filhos = filhos;
    await doPortaoAoFim(rig);
    semFotos(rig);
  });

  it.each([
    ['no photo of ours ⇒ `sem-fotos` comes first', 1, C.semFotos],
    ['NEAR-MISS: its photo there ⇒ `conferencia`', 0, C.conferencia],
  ] as const)('every variation still held hidden, and %s', async (_caso, recusadas, codigo) => {
    const rig = familiaDeUm();
    recusar(rig, recusadas);
    await ateOPortao(rig);
    const ocultos = { [RAIZ]: ID, [FILHO_ENVIAR_LI]: FILHO_NA_LOJA };
    rig.db.seed(rig.caminhos.doc, { ...rig.bruto(), ocultos });
    expect(await chamadasDe(rig, () => rig.rodarTudo())).toEqual([get(ID)]);
    conferir(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo });
  });

  it('a photo of ours stands ⇒ the ERP’s photos are not read again', async () => {
    const rig = familiaDeUm();
    await ateOPortao(rig);
    rig.db.leituras.length = 0;
    await rig.rodarProxima();
    expect(rig.db.leituras).not.toContain(`produtos/${RAIZ}`);

    // NEAR-MISS: none stands ⇒ read once.
    const outro = familiaDeUm();
    recusar(outro, 1);
    await ateOPortao(outro);
    outro.db.leituras.length = 0;
    await outro.rodarProxima();
    expect(outro.db.leituras.filter((c) => c === `produtos/${RAIZ}`)).toHaveLength(1);
  });

  it('a photo list that does not read, and no photo in the ERP ⇒ looked at again too, then shown', async () => {
    const rig = familiaDeUm({ fotos: {} });
    await ateOPortao(rig);
    const { imagens } = paiNaLoja(rig);
    paiNaLoja(rig).imagens = 'x';
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    paiNaLoja(rig).imagens = imagens;
    await doPortaoAoFim(rig);
    mostrada(rig);
  });

  it('the look at a photo list that does not read settles a fingerprint a dead write left', async () => {
    const rig = familiaDeUm();
    await ateOPortao(rig);
    const resumo = { ecoados: {}, enviados: {}, tinhaPreco: false, estoqueGerenciado: false };
    const entrada = { idLi: ID, resumo, vezes: 0, despacho: 'despacho-velho', em: 1 };
    rig.db.seed(rig.caminhos.doc, { ...rig.bruto(), emEscrita: { [RAIZ]: entrada } });
    paiNaLoja(rig).imagens = 'x';
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    expect(rig.lido().emEscrita).toEqual({});
  });

  it('a photo list that does not read ⇒ looked at again, never taken for no photo', async () => {
    const rig = familiaDeUm();
    await ateOPortao(rig);
    const { imagens } = paiNaLoja(rig);
    paiNaLoja(rig).imagens = 'x';
    const antes = rig.p.chamadas().length;
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    expect(rig.p.chamadas().slice(antes)).toEqual([get(ID)]);
    expect(rig.lido()).toMatchObject({ estado: E.executando, passo: { etapa: ETAPA.gate } });
    paiNaLoja(rig).imagens = imagens;
    await rig.rodarTudo();
    conferir(rig);
    mostrada(rig);
  });

  it.each([
    ['every photo gone from the store', C.semFotos, false],
    ['the main product gone from the ERP too', C.conferencia, true],
  ] as const)(
    '%s ⇒ `%s`; a fingerprint a dead write left is settled by the same read',
    async (_caso, codigo, semProduto) => {
      const rig = familiaDeUm();
      await ateOPortao(rig);
      const resumo = { ecoados: {}, enviados: {}, tinhaPreco: false, estoqueGerenciado: false };
      const entrada = { idLi: ID, resumo, vezes: 0, despacho: 'despacho-velho', em: 1 };
      rig.db.seed(rig.caminhos.doc, { ...rig.bruto(), emEscrita: { [RAIZ]: entrada } });
      paiNaLoja(rig).imagens = [];
      if (semProduto) await produtoCollection.docRef(asDb(rig.db), {}, RAIZ).delete();
      expect(await chamadasDe(rig, () => rig.rodarTudo())).toEqual([get(ID)]);
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo });
      expect(rig.lido().emEscrita).toEqual({});
      expect(paiNaLoja(rig).ativo).toBe(false);
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                                  Takeovers                                  */
/* -------------------------------------------------------------------------- */

describe('a Pausar takes over a running Enviar at each photo step', () => {
  const pausar = ACAO_ANUNCIO_LI.pausar;

  /** The Enviar run until the main product's `etapa` waits, after `antes` more of its tasks. */
  async function ate(rig: RigEnviarLi, etapa: EtapaAnuncioLi, antes = 0): Promise<void> {
    await rig.iniciarEnviar();
    await ateOPassoLi(rig, RAIZ, etapa);
    for (let i = 0; i < antes; i++) await rig.rodarProxima();
    expect(rig.lido().passo).toMatchObject({ produtoId: RAIZ, etapa });
  }

  /** After the takeover: the Pausar ends, then an Enviar finishes the photos. */
  async function pausarETerminar(rig: RigEnviarLi): Promise<void> {
    const escritas = rig.registroDasFotos.length;
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.registroDasFotos).toHaveLength(escritas);
    expect(rig.lido()).toMatchObject({ acao: pausar, estado: E.concluido });
    expect(rig.paiNaLoja().ativo).toBe(false);
    await enviar(rig);
    expect(rig.lido()).toMatchObject({ acao: ACAO_ANUNCIO_LI.enviar, estado: E.concluido });
    expect(rig.lido().fotos).toMatchObject({ fase: F.completa, antigas: [], emEnvio: null });
    // Each photo posted once and each old one deleted once, over both runs.
    expect(fotosPostadasLi(rig).map((f) => f.arquivo)).toEqual([
      'arq-1_jpeg',
      'arq-2_jpeg',
      'arq-3_jpeg',
    ]);
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1, PAINEL_2]);
    expect(fotosNaLojaLi(rig, ID_PAI_ANUNCIO_LI)).toEqual(TRES);
  }

  const FRONTEIRAS = [
    ['between two photo POSTs', ETAPA.foto, 1, 1],
    ['between the check and the first DELETE', ETAPA.apagarFoto, 0, 3],
    ['between two DELETEs', ETAPA.apagarFoto, 1, 4],
  ] as const;

  it.each(FRONTEIRAS)(
    '%s ⇒ the waiting task calls nothing; the Pausar ends; the next Enviar finishes the set',
    async (_caso, etapa, antes, escritas) => {
      const rig = familiaComPainel();
      await ate(rig, etapa, antes);
      expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
      expect(rig.registroDasFotos).toHaveLength(escritas);
      expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([]);
      await pausarETerminar(rig);
    },
  );

  it.each(FRONTEIRAS)(
    '%s, the task already past its read ⇒ the photo write is stopped in its reservation',
    async (_caso, etapa, antes, escritas) => {
      const rig = familiaComPainel();
      await ate(rig, etapa, antes);
      rig.db.antesDaProximaEscrita(rig.caminhos.doc, async () => {
        expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
      });
      // Its read of the main product, then nothing.
      expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([GET_PAI]);
      expect(rig.registroDasFotos).toHaveLength(escritas);
      expect(rig.lido().fotos?.emEnvio).toBeNull();
      await pausarETerminar(rig);
    },
  );

  it('⚠️ while a photo POST is out ⇒ the Pausar owns the job, and the photo is still recorded as ours', async () => {
    const rig = familiaComPainel();
    await ate(rig, ETAPA.foto, 1);
    // The reservation lands; the Pausar starts right before the write that follows the POST.
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => undefined);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, async () => {
      expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    });
    expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([GET_PAI, POST_FOTO]);
    expect(rig.lido().acao).toBe(pausar);
    expect(rig.lido().fotos).toMatchObject({
      novas: [{ idLi: novo(1) }, { idLi: novo(2) }],
      emEnvio: null,
    });
    await pausarETerminar(rig);
  });

  it('between the last photo step and the gate ⇒ no show; the next Enviar with "Mostrar na loja" shows it with no photo call', async () => {
    const rig = familiaNova();
    await rig.iniciarEnviar({ mostrar: true });
    await ateOPassoLi(rig, RAIZ, ETAPA.gate);
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    const raiz = novo(1);
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.lido()).toMatchObject({ acao: pausar, estado: E.concluido });
    expect(rig.p.estado.produtos.get(raiz)?.ativo).toBe(false);
    const escritas = rig.registroDasFotos.length;
    await enviar(rig, true);
    expect(rig.registroDasFotos).toHaveLength(escritas);
    expect(fotosPostadasLi(rig)).toHaveLength(4);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, fotos: { fase: F.completa } });
    expect(rig.p.estado.produtos.get(raiz)?.ativo).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/*                          The same task delivered twice                      */
/* -------------------------------------------------------------------------- */

describe('a photo task delivered twice', () => {
  /** Where the set ends, whatever was delivered twice: each photo posted once. */
  function inteira(rig: RigEnviarLi): void {
    conferir(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, problemas: [] });
    expect(rig.lido().fotos).toMatchObject({ fase: F.completa, antigas: [], emEnvio: null });
    expect(fotosPostadasLi(rig)).toHaveLength(3);
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1, PAINEL_2]);
    expect(fotosNaLojaLi(rig, ID_PAI_ANUNCIO_LI)).toEqual(TRES);
  }

  it.each([ETAPA.foto, ETAPA.conferirFotos, ETAPA.apagarFoto] as const)(
    '`%s`, the copy after it ⇒ one effect; the job ends',
    async (etapa) => {
      const rig = familiaComPainel();
      await rig.iniciarEnviar();
      await ateOPassoLi(rig, RAIZ, etapa);
      rig.duplicarProxima();
      await rig.rodarTudo();
      inteira(rig);
    },
  );

  it.each([ETAPA.foto, ETAPA.apagarFoto] as const)(
    '⚠️ `%s`, the copy run while the first one is between its store write and its own ⇒ the copy goes on, the first one never puts its older record back',
    async (etapa) => {
      const rig = familiaComPainel();
      await rig.iniciarEnviar();
      await ateOPassoLi(rig, RAIZ, etapa);
      rig.duplicarProxima();
      // The first write is the reservation; the second, what the store answered.
      rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => undefined);
      rig.db.antesDaProximaEscrita(rig.caminhos.doc, async () => {
        expect(desfechoStatusLi(await rig.rodarProxima())).toBe('passo');
      });
      await rig.rodarProxima();
      expect(rig.registroDasFotos.length).toBeGreaterThan(1);
      await rig.rodarTudo();
      inteira(rig);
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                                    Cost                                     */
/* -------------------------------------------------------------------------- */

describe('what each photo task costs', () => {
  const FOTOS = [ETAPA.foto, ETAPA.conferirFotos, ETAPA.apagarFoto] as const;

  /** Every task of a run with the step it ran, and how long it took. */
  async function medir(rig: RigEnviarLi): Promise<{ etapa: string; ms: number }[]> {
    const medidas: { etapa: string; ms: number }[] = [];
    while (rig.pendentes() > 0) {
      expect(medidas.length).toBeLessThan(60);
      const etapa = rig.lido().passo?.etapa ?? '';
      medidas.push({ etapa, ms: (await rig.rodarProxima()).decorridoMs });
    }
    return medidas.filter((m) => FOTOS.some((etapa) => etapa === m.etapa));
  }

  // Each row runs the real engine's waits on the rig's clock; CI runs it several times slower.
  it.each([
    ['a new family', familiaNova, true, FOTOS.slice(0, 2)],
    ['a set replaced', familiaComPainel, false, FOTOS],
  ] as const)(
    '%s ⇒ every photo task inside PIOR_PASSO_ANUNCIO_LI_MS',
    { timeout: 30_000 },
    async (_caso, montar, mostrar, etapas) => {
      const rig = montar({ cronometrado: true });
      await rig.iniciarEnviar({ mostrar });
      const medidas = await medir(rig);
      expect(new Set(medidas.map((m) => m.etapa))).toEqual(new Set(etapas));
      for (const { ms } of medidas) {
        expect(ms).toBeGreaterThan(0);
        expect(ms).toBeLessThanOrEqual(PIOR_PASSO_ANUNCIO_LI_MS);
      }
      expect(rig.lido().estado).toBe(E.concluido);
      conferir(rig);
    },
  );

  it(
    'the slowest one, a photo answered 401 while the credential still reads ⇒ exactly PIOR_PASSO_ANUNCIO_LI_MS',
    { timeout: 30_000 },
    async () => {
      const rig = familiaComPainel({ cronometrado: true });
      await rig.iniciarEnviar();
      await ateOPassoLi(rig, RAIZ, ETAPA.foto);
      rig.p.fila.push(naProxima('/v1/produto_imagem', 'POST', () => respostaJson(401, {})));
      const antes = rig.p.chamadas().length;
      const r = await rig.rodarProxima();
      expect(rig.p.chamadas().slice(antes)).toEqual([GET_PAI, POST_FOTO, GET_PAI]);
      expect(r.decorridoMs).toBe(PIOR_PASSO_ANUNCIO_LI_MS);
      const outras = await medir(rig);
      expect(Math.max(...outras.map((m) => m.ms))).toBeLessThan(r.decorridoMs);
      conferir(rig);
    },
  );
});
