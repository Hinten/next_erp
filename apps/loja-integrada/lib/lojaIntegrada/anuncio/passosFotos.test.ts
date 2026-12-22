/**
 * The Enviar's photo steps (master plan step 11), each through the start write and the REAL dispatch
 * over the fake Firestore and the fake listing store, with the production step table. Every row ends
 * in {@link conferir}, but one that says why not: the photo writes' rules, and a photo's token in no
 * document but the ERP's own files, and in no line, note or request but the photo's own POST.
 * Invented values only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { produtoCollection } from '@delfrance/data/admin/collections';
import {
  type AnuncioLojaIntegrada,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  type CodigoNotaAnuncioLi,
  ESPERA_FOTOS_MANTIDAS_LI_MS,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  FASE_FOTOS_LI,
  type ParamsNotaAnuncioLi,
  type RegistroFotosLi,
  mensagemAnuncioLi,
  mensagemNotaAnuncioLi,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { MODO_LI, VALVULA_ENV_LI } from '../core/valvulas';
import { type DocData, asDb, grpc } from '../testing/fakeDb';
import { AGORA_MS, seedCredencial } from '../testing/fixtures';
import {
  ID_PAI_ANUNCIO_LI,
  type RespostaRoteirizadaLi,
  gravarProdutoApagandoLi,
} from '../testing/lojaAnuncioLi';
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
  TOKEN_DA_FOTO_LI,
  ateOPassoLi,
  enderecoDaFotoLi,
  fotoErpLi,
  fotosApagadasLi,
  fotosNaLojaLi,
  fotosPostadasLi,
  montarEnviarLi,
  porFotosNoPainelLi,
} from '../testing/rigEnviarLi';
import { type RodadaStatusLi, desfechoStatusLi } from '../testing/rigStatusLi';
import { PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS } from './estadoAnuncio';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('passosFotos.test: o fetch global não pode ser chamado');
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
const ID = ID_PAI_ANUNCIO_LI;
/** The ids the store gives what a run creates, in order. */
const [N1, N2, N3, N4] = [0, 1, 2, 3].map((i) => ID_NOVO_ENVIAR_LI + i) as [
  number,
  number,
  number,
  number,
];
/** Two photos a person put in the store's panel. */
const PAINEL_1 = 901;
const PAINEL_2 = 902;
const GET_PAI = `GET /v1/produto/${String(ID)}/`;
const GET_FILHO = 'GET /v1/produto/501/';
const POST_FOTO = 'POST /v1/produto_imagem';
const DELETE_FOTO = (id: number) => `DELETE /v1/produto_imagem/${String(id)}`;

/** The JPEG copy's id of an ERP photo: the file the store is offered. */
const jpeg = (id: string) => `${id}_jpeg`;
const naLista = (ids: readonly string[]) =>
  ids.map((id) => ({ arquivoId: jpeg(id), tabela: false }));
const postada = (id: string, idLi: number, tabela = false) => ({
  arquivoId: jpeg(id),
  idLi,
  tabela,
});
const vista = (id: string, idLi: number, posicao: number, tabela = false) => ({
  ...postada(id, idLi, tabela),
  posicao,
  principal: posicao === 0,
});

type Avisos = AnuncioLojaIntegrada['avisos'];

/** One photo note as the card holds it. */
const nota = <K extends CodigoNotaAnuncioLi>(
  codigo: K,
  params: ParamsNotaAnuncioLi[K],
  itens: readonly string[] = [],
  caso: string | null = null,
): Avisos[number] => ({
  codigo,
  caso,
  mensagem: mensagemNotaAnuncioLi(codigo, params),
  itens: [...itens],
});

const DAS_FOTOS: ReadonlySet<string> = new Set([
  N.semFotosNoErp,
  N.poucosArquivos,
  N.tabelaNaoEncontrada,
  N.muitasFotos,
  N.fotosRecusadas,
  N.fotoSemArquivo,
]);

/** The card's notes about photos. */
const notasDeFoto = (rig: RigEnviarLi): Avisos =>
  rig.lido().avisos.filter((n) => DAS_FOTOS.has(n.codigo));

interface Montagem extends Omit<OpcoesRigEnviarLi, 'familia'> {
  readonly familia?: Omit<OpcoesFamiliaEnviarLi, 'fotos'>;
  /** The main product's ERP photos (default: two) and its size chart's. */
  readonly fotos?: readonly string[];
  readonly tabela?: readonly string[];
  /** Photos a person put on the main product in the store. */
  readonly painel?: readonly number[];
}

/** The published family, with photos in the ERP. */
function montar({ fotos, tabela, painel, familia, ...o }: Montagem = {}): RigEnviarLi {
  const rig = montarEnviarLi({
    ...o,
    familia: {
      ...familia,
      fotos: { raiz: fotos ?? ['arq-1', 'arq-2'], ...(tabela === undefined ? {} : { tabela }) },
    },
  });
  if (painel !== undefined) porFotosNoPainelLi(rig, ID, painel);
  return rig;
}

/** A family the store does not have, its queues open: the main product takes the id `N1`. */
const montarNova = (fotos: readonly string[], over: OpcoesRigEnviarLi = {}): RigEnviarLi =>
  montarEnviarLi({
    filas: 'abertas',
    ...over,
    familia: { semVinculos: true, raiz: PRECO_DA_RAIZ_ENVIAR_LI, fotos: { raiz: fotos } },
  });

/**
 * The ERP's photo list of the main product, changed by a person: `semArquivos` are the ones with no
 * file, `tabela` the size chart's photo (`null`: no chart any more; absent: as it was).
 */
function trocarFotosDoErp(
  rig: RigEnviarLi,
  ids: readonly string[],
  {
    semArquivos = [],
    tabela,
  }: { readonly semArquivos?: readonly string[]; readonly tabela?: string | null } = {},
): void {
  const todas = [...ids, ...(tabela == null ? [] : [tabela])];
  for (const id of todas.filter((x) => !semArquivos.includes(x))) {
    const arquivoId = jpeg(id);
    const dados = { url: enderecoDaFotoLi(arquivoId), contentType: 'image/jpeg' };
    rig.db.seed(`arquivos/${arquivoId}`, dados);
  }
  const caminho = `produtos/${RAIZ_ENVIAR_LI}`;
  const produto: DocData = { ...rig.db.ler(caminho), fotos: ids.map((id) => fotoErpLi(id)) };
  if (tabela !== undefined) {
    produto.tabelaDeMedidasModaUid = tabela === null ? null : 'tabMedi/tab-1';
  }
  if (tabela != null) {
    rig.db.seed('tabMedi/tab-1', { nome: 'Camisas', descricao: null, fotos: [fotoErpLi(tabela)] });
  }
  rig.db.seed(caminho, produto);
}

/** Photos added to the store's list of `idLi`, after the ones it shows. */
function acrescentarNaLoja(rig: RigEnviarLi, idLi: number, ids: readonly number[]): void {
  const produto = rig.p.estado.produtos.get(idLi);
  if (produto === undefined) throw new Error(`o produto ${String(idLi)} não está na loja`);
  const antes = Array.isArray(produto.imagens) ? (produto.imagens as DocData[]) : [];
  const novas = ids.map((id, i) => ({ id, posicao: String(i), principal: i === 0 }));
  produto.imagens = [...antes, ...novas];
}

/** What every run keeps (module header). */
function conferir(rig: RigEnviarLi): void {
  expect(rig.invariantesPublicacao()).toEqual([]);
  const documentos = rig.db.caminhos().filter((c) => !c.startsWith('arquivos/'));
  expect(documentos).toContain(rig.caminhos.doc);
  const fora = [
    documentos.map((c) => rig.db.ler(c)),
    rig.db.escritas,
    rig.gravador.linhas,
    rig.logger.warn.mock.calls,
    rig.logger.error.mock.calls,
    rig.p.requisicoes.filter((r) => r.caminho !== '/v1/produto_imagem'),
  ];
  expect(JSON.stringify(fora)).not.toContain(TOKEN_DA_FOTO_LI);
  // Nor the rest of its address, in a line.
  expect(JSON.stringify(rig.gravador.linhas)).not.toContain('fotos.invalid');
  for (const f of rig.registroDasFotos.filter((x) => x.metodo === 'POST')) {
    expect(JSON.stringify(f.corpo)).toContain(TOKEN_DA_FOTO_LI);
  }
}

/** A click on Enviar and every task it queues. */
async function enviar(rig: RigEnviarLi, mostrar = false): Promise<RodadaStatusLi[]> {
  await rig.iniciarEnviar({ mostrar });
  const rodadas = await rig.rodarTudo();
  conferir(rig);
  return rodadas;
}

/** A click on Enviar, run until the main product waits at `etapa` (its task not yet run). */
async function enviarAte(rig: RigEnviarLi, etapa: (typeof ETAPA)[keyof typeof ETAPA]) {
  await rig.iniciarEnviar();
  await ateOPassoLi(rig, RAIZ_ENVIAR_LI, etapa);
}

/** The store calls `f` makes. */
async function chamadasDe(rig: RigEnviarLi, f: () => Promise<unknown>): Promise<string[]> {
  const antes = rig.p.chamadas().length;
  await f();
  return rig.p.chamadas().slice(antes);
}

const registro = (rig: RigEnviarLi): RegistroFotosLi => {
  const { fotos } = rig.lido();
  if (fotos === null) throw new Error('o documento não tem o registro das fotos');
  return fotos;
};

/** The stored record changed, as an earlier run left it. */
function semear(rig: RigEnviarLi, over: Partial<RegistroFotosLi>): void {
  const fotos = { ...registro(rig), ...over };
  rig.db.seed(rig.caminhos.doc, { ...rig.bruto(), fotos });
}

/** A person saved the token again, after a 401 parked the conta. */
function reabrirCredencial(rig: RigEnviarLi): void {
  seedCredencial(rig.db, CONTA_ENVIAR_LI);
  __resetAllReadCaches();
}

/** The next POST of a photo answers `status`; the read after it, `leitura` when said. */
function recusarPost(rig: RigEnviarLi, status: number, leitura?: number): void {
  rig.p.fila.push(naProxima('/v1/produto_imagem', 'POST', () => respostaJson(status, {})));
  if (leitura !== undefined) {
    rig.p.fila.push(
      naProxima(`/v1/produto/${String(ID)}/`, 'GET', () => respostaJson(leitura, {})),
    );
  }
}

/** One finished Enviar with `arq-1` and `arq-2` (`N1`, `N2`) in the store. */
async function comUmEnvio(o: Montagem = {}): Promise<RigEnviarLi> {
  const rig = montar(o);
  await enviar(rig);
  expect(registro(rig).fase).toBe(F.completa);
  return rig;
}

/* -------------------------------------------------------------------------- */
/*                                    foto                                     */
/* -------------------------------------------------------------------------- */

describe('foto — what is posted', () => {
  it('a store with no photo ⇒ each ERP photo posted in order, one per task; the first is the main one; the record whole', async () => {
    const rig = montar();
    await enviar(rig);
    expect(rig.p.chamadas()).toEqual([
      GET_PAI,
      GET_FILHO,
      ...[GET_PAI, POST_FOTO],
      ...[GET_PAI, POST_FOTO],
      // None left to post; then the look, which closes the phase.
      GET_PAI,
      GET_PAI,
    ]);
    expect(fotosPostadasLi(rig)).toEqual([
      { arquivo: jpeg('arq-1'), mime: 'image/jpeg', principal: true, posicao: 0 },
      { arquivo: jpeg('arq-2'), mime: 'image/jpeg', principal: false, posicao: 1 },
    ]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, problemas: [] });
    expect(notasDeFoto(rig)).toEqual([]);
    expect(rig.lido().fotos).toEqual({
      idLi: ID,
      fase: F.completa,
      totalFotos: 2,
      lista: naLista(['arq-1', 'arq-2']),
      novas: [postada('arq-1', N1), postada('arq-2', N2)],
      recusadas: [],
      antigas: [],
      emEnvio: null,
      naLoja: [vista('arq-1', N1, 0), vista('arq-2', N2, 1)],
      em: rig.relogio.agoraMs,
    });
  });

  it('the reservation says which photo leaves, what the store showed right before it and when', async () => {
    const rig = montar({ painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.foto);
    await rig.rodarProxima();
    await rig.rodarProxima();
    const guardado = (n: number) => rig.registroDasFotos[n]?.doc.fotos;
    expect(guardado(0)).toMatchObject({
      fase: F.enviando,
      antigas: [PAINEL_1],
      novas: [],
      emEnvio: { arquivoId: jpeg('arq-1'), vistas: [PAINEL_1], em: AGORA_MS + 4_000 },
    });
    expect(guardado(1)).toMatchObject({
      antigas: [PAINEL_1],
      novas: [postada('arq-1', N1)],
      emEnvio: { arquivoId: jpeg('arq-2'), vistas: [PAINEL_1, N1], em: AGORA_MS + 5_000 },
    });
    expect(registro(rig).emEnvio).toBeNull();
    conferir(rig);
  });

  it('no JPEG copy ⇒ the original with its own type; NEAR-MISS: with a copy, the copy', async () => {
    const rig = montar({
      familia: {
        arquivos: { [jpeg('arq-1')]: null, 'arq-1': { contentType: 'image/webp' } },
      },
    });
    await enviar(rig);
    expect(fotosPostadasLi(rig).map((f) => [f.arquivo, f.mime])).toEqual([
      ['arq-1', 'image/webp'],
      [jpeg('arq-2'), 'image/jpeg'],
    ]);
  });

  it('the size chart’s photo goes last and is never the main one', async () => {
    const rig = montar({ fotos: ['arq-1'], tabela: ['arq-t'] });
    await enviar(rig);
    expect(fotosPostadasLi(rig).map((f) => [f.arquivo, f.principal, f.posicao])).toEqual([
      [jpeg('arq-1'), true, 0],
      [jpeg('arq-t'), false, 1],
    ]);
    expect(registro(rig)).toMatchObject({
      fase: F.completa,
      totalFotos: 1,
      novas: [postada('arq-1', N1), postada('arq-t', N2, true)],
    });
  });

  it('every product photo refused ⇒ the chart’s is never posted, the old set stays', async () => {
    const rig = montar({ fotos: ['arq-1'], tabela: ['arq-t'], painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.foto);
    recusarPost(rig, 400);
    await rig.rodarTudo();
    expect(fotosPostadasLi(rig).map((f) => f.arquivo)).toEqual([jpeg('arq-1')]);
    expect(fotosNaLojaLi(rig, ID)).toEqual([PAINEL_1]);
    expect(registro(rig).fase).toBe(F.mantida);
    conferir(rig);
  });

  it('a photo answered 4xx ⇒ recorded as refused, the next one posted in the next task and made the main one', async () => {
    const rig = montar({ fotos: ['arq-1', 'arq-2', 'arq-3'] });
    await enviarAte(rig, ETAPA.foto);
    recusarPost(rig, 422);
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('passo');
    expect(registro(rig)).toMatchObject({
      novas: [],
      recusadas: [jpeg('arq-1')],
      emEnvio: null,
    });
    await rig.rodarTudo();
    expect(fotosPostadasLi(rig).map((f) => [f.arquivo, f.principal, f.posicao])).toEqual([
      [jpeg('arq-1'), true, 0],
      [jpeg('arq-2'), true, 0],
      [jpeg('arq-3'), false, 2],
    ]);
    expect(registro(rig)).toMatchObject({ fase: F.completa, recusadas: [jpeg('arq-1')] });
    expect(rig.lido().estado).toBe(E.concluido);
    const notas = [
      nota(N.fotosRecusadas, { nomes: ['nº 1'], resultado: 'outras-na-loja' }, ['nº 1']),
    ];
    expect(notasDeFoto(rig)).toEqual(notas);
    conferir(rig);
    // Unchanged: no photo call, and the card still names the photo the store refused.
    expect(await chamadasDe(rig, () => enviar(rig))).toEqual([GET_PAI, GET_FILHO]);
    expect(notasDeFoto(rig)).toEqual(notas);
  });

  it('a new product with no photo ⇒ ONE read, its note, no photo step after it, no record', async () => {
    const rig = montarNova([]);
    await enviarAte(rig, ETAPA.foto);
    expect(await chamadasDe(rig, () => rig.rodarTudo())).toEqual([
      `GET /v1/produto/${String(N1)}/`,
    ]);
    expect(notasDeFoto(rig)).toEqual([nota(N.semFotosNoErp, { novo: true })]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, fotos: null });
    conferir(rig);
  });

  it('the ERP’s photos emptied before the step ⇒ ONE read, the note, no look and no delete step', async () => {
    const rig = montar({ painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.foto);
    trocarFotosDoErp(rig, []);
    expect(await chamadasDe(rig, () => rig.rodarTudo())).toEqual([GET_PAI]);
    expect(notasDeFoto(rig)).toEqual([nota(N.semFotosNoErp, { novo: false })]);
    expect(rig.lido().estado).toBe(E.concluido);
    conferir(rig);
  });

  it('the main product gone from the ERP before the step ⇒ `conferencia`, no call', async () => {
    const rig = montar();
    await enviarAte(rig, ETAPA.foto);
    await produtoCollection.docRef(asDb(rig.db), {}, RAIZ_ENVIAR_LI).delete();
    expect(await chamadasDe(rig, () => rig.rodarTudo())).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.conferencia });
    conferir(rig);
  });
});

describe('foto — a POST with no answer to trust', () => {
  const POSTS = (rig: RigEnviarLi) => fotosPostadasLi(rig).map((f) => f.arquivo);

  /** One photo to post over one panel photo, its POST answered as `resposta` says. */
  async function comResposta(
    resposta: RespostaRoteirizadaLi,
    o: Montagem = {},
  ): Promise<RigEnviarLi> {
    const rig = montar({
      fotos: ['arq-1'],
      painel: [PAINEL_1],
      ...o,
      loja: { ...o.loja, postImagem: { uma: [resposta] } },
    });
    await enviarAte(rig, ETAPA.foto);
    return rig;
  }

  it('the connection cut and the photo kept ⇒ the retry finds it: ONE POST, the photo ours', async () => {
    const rig = await comResposta({ perdida: true, chegou: true });
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
    expect(registro(rig).emEnvio).toMatchObject({ arquivoId: jpeg('arq-1'), vistas: [PAINEL_1] });
    await rig.rodarTudo();
    expect(POSTS(rig)).toEqual([jpeg('arq-1')]);
    expect(registro(rig)).toMatchObject({
      fase: F.completa,
      novas: [postada('arq-1', N1)],
      emEnvio: null,
    });
    expect(fotosNaLojaLi(rig, ID)).toEqual([N1]);
    conferir(rig);
  });

  it('an answered 2xx with no id ⇒ a look, then the photo found and recorded: ONE POST', async () => {
    const rig = await comResposta('sem-id');
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    expect(registro(rig)).toMatchObject({ novas: [], emEnvio: { arquivoId: jpeg('arq-1') } });
    await rig.rodarTudo();
    expect(POSTS(rig)).toEqual([jpeg('arq-1')]);
    expect(registro(rig)).toMatchObject({ fase: F.completa, novas: [postada('arq-1', N1)] });
    conferir(rig);
  });

  it('⚠️ cut and never kept ⇒ no second POST inside the window, one after it; the panel photo that stood there is never taken for ours', async () => {
    const rig = await comResposta({ perdida: true, chegou: false }, { backoffMs: 60_000 });
    await rig.rodarProxima();
    const { em } = registro(rig).emEnvio ?? { em: NaN };
    let olhadas = 0;
    for (; rig.relogio.agoraMs + 61_000 - em < PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS; olhadas++) {
      expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
      expect(POSTS(rig)).toHaveLength(1);
      expect(registro(rig)).toMatchObject({ novas: [], antigas: [PAINEL_1] });
    }
    expect(olhadas).toBe(4);
    // The first task past the window posts it again.
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('passo');
    expect(POSTS(rig)).toHaveLength(2);
    await rig.rodarTudo();
    expect(POSTS(rig)).toEqual([jpeg('arq-1'), jpeg('arq-1')]);
    expect(registro(rig)).toMatchObject({ fase: F.completa, novas: [postada('arq-1', N1)] });
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1]);
    conferir(rig);
  });

  it('⚠️ cut and kept, on a hidden product with a photo a person put in the panel ⇒ only the new photo is ours', async () => {
    const rig = montarNova(['arq-1'], {
      loja: { postImagem: { uma: [{ perdida: true, chegou: true }] } },
    });
    await enviarAte(rig, ETAPA.foto);
    porFotosNoPainelLi(rig, N1, [PAINEL_1]);
    await rig.rodarTudo();
    expect(POSTS(rig)).toEqual([jpeg('arq-1')]);
    expect(registro(rig)).toMatchObject({ fase: F.completa, novas: [postada('arq-1', N3)] });
    expect(fotosNaLojaLi(rig, N1)).toEqual([PAINEL_1, N3]);
    conferir(rig);
  });

  it.each([
    ['the POST’s photo landed ⇒ only it is ours', true, [80_001, 80_002]],
    ['it never landed ⇒ one of theirs at most is taken for it', false, [80_002]],
  ] as const)(
    '⚠️ cut on a hidden product, two panel photos added meanwhile: %s; the next list deletes no other',
    async (_caso, chegou, ficam) => {
      const rig = montarNova(['arq-1'], {
        loja: { postImagem: { uma: [{ perdida: true, chegou }] } },
      });
      await enviarAte(rig, ETAPA.foto);
      expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
      acrescentarNaLoja(rig, N1, [80_002, 80_001]);
      await rig.rodarTudo();
      expect(registro(rig)).toMatchObject({ fase: F.completa });
      expect(registro(rig).novas).toHaveLength(1);
      trocarFotosDoErp(rig, ['arq-2']);
      // Without `conferir`: to the rig, an id as high as the panel's here is a photo a POST made.
      await rig.iniciarEnviar();
      await rig.rodarTudo();
      const nova = registro(rig).novas[0]?.idLi;
      expect(new Set(fotosNaLojaLi(rig, N1))).toEqual(new Set([...ficam, nova]));
    },
  );

  it('a 503 after the photo was sent ⇒ the task fails with the open POST kept, no refusal recorded', async () => {
    const rig = await comResposta({ status: 503, chegou: true });
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
    expect(registro(rig)).toMatchObject({
      recusadas: [],
      emEnvio: { arquivoId: jpeg('arq-1') },
    });
    await rig.rodarTudo();
    expect(POSTS(rig)).toEqual([jpeg('arq-1')]);
    expect(registro(rig)).toMatchObject({ fase: F.completa, recusadas: [] });
    conferir(rig);
  });

  it('refused 401 and the credential refused too ⇒ the job ends `credencial`, no POST left open', async () => {
    const rig = montar({ fotos: ['arq-1'], painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.foto);
    recusarPost(rig, 401, 401);
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.credencial });
    expect(registro(rig)).toMatchObject({
      fase: F.enviando,
      antigas: [PAINEL_1],
      novas: [],
      recusadas: [],
      emEnvio: null,
    });
    conferir(rig);
  });

  it('NEAR-MISS: refused 401 while the credential still reads ⇒ a refused photo, the job goes on', async () => {
    const rig = montar({ painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.foto);
    recusarPost(rig, 401);
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('passo');
    expect(registro(rig)).toMatchObject({ recusadas: [jpeg('arq-1')], emEnvio: null });
    conferir(rig);
  });

  it('the reservation landed past the last write’s deadline ⇒ nothing sent, no record left behind, then posted', async () => {
    const rig = montar({ fotos: ['arq-1'] });
    await enviarAte(rig, ETAPA.foto);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
      rig.relogio.agoraMs += 300_000;
    });
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    expect(rig.registroDasFotos).toEqual([]);
    expect(rig.lido().fotos).toBeNull();
    await rig.rodarTudo();
    expect(POSTS(rig)).toEqual([jpeg('arq-1')]);
    expect(registro(rig).fase).toBe(F.completa);
    conferir(rig);
  });

  it('the checkpoint after an answered POST lost ⇒ the retry finds the photo: ONE POST', async () => {
    const rig = montar({ fotos: ['arq-1'] });
    await enviarAte(rig, ETAPA.foto);
    // The reservation lands; the write after the POST fails.
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => undefined);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
      throw grpc(14, 'UNAVAILABLE');
    });
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
    await rig.rodarTudo();
    expect(POSTS(rig)).toEqual([jpeg('arq-1')]);
    expect(registro(rig)).toMatchObject({ fase: F.completa, novas: [postada('arq-1', N1)] });
    conferir(rig);
  });
});

/* -------------------------------------------------------------------------- */
/*                        What a dead run left, and extras                     */
/* -------------------------------------------------------------------------- */

describe('foto — what an earlier run left', () => {
  it('a run ended after its first photo ⇒ the next Enviar posts only the other one; the old set it fixed goes', async () => {
    const rig = montar({ painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.foto);
    await rig.rodarProxima();
    recusarPost(rig, 401, 401);
    await rig.rodarTudo();
    expect(rig.lido().codigo).toBe(C.credencial);
    reabrirCredencial(rig);
    await enviar(rig);
    expect(fotosPostadasLi(rig).map((f) => f.arquivo)).toEqual([
      jpeg('arq-1'),
      jpeg('arq-2'),
      jpeg('arq-2'),
    ]);
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1]);
    expect(fotosNaLojaLi(rig, ID)).toEqual([N1, N2]);
    expect(registro(rig).fase).toBe(F.completa);
  });

  it('an open delete phase ⇒ its deletes, one per task; closed and the new list started on one read', async () => {
    const rig = await comUmEnvio();
    semear(rig, { fase: F.apagandoAntigas, antigas: [PAINEL_1] });
    porFotosNoPainelLi(rig, ID, [PAINEL_1, N1, N2]);
    trocarFotosDoErp(rig, ['arq-3']);
    await enviarAte(rig, ETAPA.foto);
    expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([
      GET_PAI,
      DELETE_FOTO(PAINEL_1),
    ]);
    expect(rig.lido().passo?.etapa).toBe(ETAPA.foto);
    expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([GET_PAI, POST_FOTO]);
    expect(registro(rig)).toMatchObject({
      fase: F.enviando,
      lista: naLista(['arq-3']),
      antigas: [N1, N2],
      novas: [postada('arq-3', N3)],
    });
    await rig.rodarTudo();
    expect(fotosNaLojaLi(rig, ID)).toEqual([N3]);
    conferir(rig);
  });

  it('an unfinished send of another list ⇒ our photos go first, the old set stays; then the new list', async () => {
    const rig = montar({ painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.foto);
    await rig.rodarProxima();
    recusarPost(rig, 401, 401);
    await rig.rodarTudo();
    reabrirCredencial(rig);
    trocarFotosDoErp(rig, ['arq-3']);
    await enviarAte(rig, ETAPA.foto);
    expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([GET_PAI, DELETE_FOTO(N1)]);
    // The phase was stored before its first delete.
    expect(rig.registroDasFotos.at(-1)?.doc.fotos).toMatchObject({
      fase: F.desfazendo,
      antigas: [PAINEL_1],
      novas: [postada('arq-1', N1)],
    });
    // The deleted photo left the record in the same task that opened the phase.
    expect(registro(rig)).toMatchObject({ fase: F.desfazendo, antigas: [PAINEL_1], novas: [] });
    expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([GET_PAI, POST_FOTO]);
    expect(registro(rig)).toMatchObject({ lista: naLista(['arq-3']), antigas: [PAINEL_1] });
    await rig.rodarTudo();
    expect(fotosNaLojaLi(rig, ID)).toEqual([N2]);
    expect(registro(rig).fase).toBe(F.completa);
    conferir(rig);
  });

  it('⚠️ a run ended after its last photo, the ERP’s photos with no file removed since ⇒ counted over today’s total', async () => {
    const rig = montar({
      fotos: ['arq-1', 'arq-2', 'arq-3', 'arq-4'],
      familia: { arquivos: { ...semArquivo('arq-3'), ...semArquivo('arq-4') } },
    });
    await enviarAte(rig, ETAPA.foto);
    await rig.rodarProxima();
    await rig.rodarProxima();
    rig.p.fila.push(naProxima(`/v1/produto/${String(ID)}/`, 'GET', () => respostaJson(401, {})));
    await rig.rodarTudo();
    expect(rig.lido().codigo).toBe(C.credencial);
    // Two of four, exactly half; with the two that have no file gone, two of two.
    expect(registro(rig)).toMatchObject({ fase: F.enviando, totalFotos: 4 });
    reabrirCredencial(rig);
    trocarFotosDoErp(rig, ['arq-1', 'arq-2']);
    await enviar(rig);
    expect(fotosPostadasLi(rig)).toHaveLength(2);
    expect(registro(rig)).toMatchObject({ fase: F.completa, totalFotos: 2 });
  });

  it('⚠️ a hidden product whose list changed twice, a run ended between ⇒ our first photo is still known as ours and goes; the panel’s stays', async () => {
    const rig = montarNova(['arq-1']);
    await enviarAte(rig, ETAPA.foto);
    porFotosNoPainelLi(rig, N1, [PAINEL_1]);
    await rig.rodarTudo();
    expect(fotosNaLojaLi(rig, N1)).toEqual([PAINEL_1, N3]);
    trocarFotosDoErp(rig, ['arq-2', 'arq-3']);
    await enviarAte(rig, ETAPA.foto);
    await rig.rodarProxima();
    recusarPost(rig, 401);
    rig.p.fila.push(naProxima(`/v1/produto/${String(N1)}/`, 'GET', () => respostaJson(401, {})));
    await rig.rodarTudo();
    expect(rig.lido().codigo).toBe(C.credencial);
    expect(fotosNaLojaLi(rig, N1)).toEqual([PAINEL_1, N3, N4]);
    reabrirCredencial(rig);
    trocarFotosDoErp(rig, ['arq-4']);
    await enviar(rig);
    expect(fotosApagadasLi(rig)).toEqual([N4, N3]);
    expect(fotosNaLojaLi(rig, N1)).toEqual([PAINEL_1, N4 + 1]);
  });

  it('a person added a photo in the panel ⇒ only that one is deleted: no POST, no look', async () => {
    const rig = await comUmEnvio();
    rig.paiNaLoja().imagens = [...(rig.paiNaLoja().imagens as DocData[]), { id: PAINEL_1 }];
    expect(await chamadasDe(rig, () => enviar(rig))).toEqual([
      GET_PAI,
      GET_FILHO,
      GET_PAI,
      ...[GET_PAI, DELETE_FOTO(PAINEL_1)],
      GET_PAI,
    ]);
    expect(fotosNaLojaLi(rig, ID)).toEqual([N1, N2]);
    expect(registro(rig).fase).toBe(F.completa);
    expect(await chamadasDe(rig, () => enviar(rig))).toEqual([GET_PAI, GET_FILHO]);
  });

  it('the same after a photo was refused ⇒ only the panel’s photo is deleted, and the note still names the refused one', async () => {
    const rig = montar({ fotos: ['arq-1', 'arq-2', 'arq-3'] });
    await enviarAte(rig, ETAPA.foto);
    recusarPost(rig, 400);
    await rig.rodarTudo();
    const notas = [
      nota(N.fotosRecusadas, { nomes: ['nº 1'], resultado: 'outras-na-loja' }, ['nº 1']),
    ];
    expect(registro(rig).fase).toBe(F.completa);
    expect(notasDeFoto(rig)).toEqual(notas);
    rig.paiNaLoja().imagens = [...(rig.paiNaLoja().imagens as DocData[]), { id: PAINEL_1 }];
    await enviar(rig);
    expect(fotosPostadasLi(rig)).toHaveLength(3);
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1]);
    expect(notasDeFoto(rig)).toEqual(notas);
  });

  it('⚠️ NEAR-MISS: the same on a product this document still holds hidden ⇒ the panel’s photo is never deleted, on this run and the next with another list', async () => {
    const rig = montarNova(['arq-1']);
    await enviarAte(rig, ETAPA.foto);
    porFotosNoPainelLi(rig, N1, [PAINEL_1]);
    await rig.rodarTudo();
    expect(rig.lido().ocultos).toEqual({ [RAIZ_ENVIAR_LI]: N1 });
    expect(fotosNaLojaLi(rig, N1)).toEqual([PAINEL_1, N3]);
    await enviar(rig);
    expect(fotosApagadasLi(rig)).toEqual([]);
    trocarFotosDoErp(rig, ['arq-2']);
    await enviar(rig);
    expect(fotosApagadasLi(rig)).toEqual([N3]);
    expect(fotosNaLojaLi(rig, N1)).toEqual([PAINEL_1, N4]);
    expect(registro(rig)).toMatchObject({ idLi: N1, fase: F.completa });
  });

  it.each([
    [
      'kept over a photo with no file, gone from the ERP since',
      { fotos: ['arq-1', 'arq-2'], familia: { arquivos: semArquivo('arq-2') } },
      null,
      F.mantida,
      [['arq-1'], {}],
    ],
    [
      'kept with its 2nd photo refused, the chart’s a product photo since',
      { fotos: ['arq-1', 'arq-2'], tabela: ['arq-t'] },
      1,
      F.mantida,
      [['arq-1', 'arq-2', 'arq-t'], { tabela: null }],
    ],
    [
      'NEAR-MISS finished with its 1st photo refused, two photos with no file added since',
      { fotos: ['arq-1', 'arq-2', 'arq-3', 'arq-4'] },
      0,
      F.completa,
      [['arq-1', 'arq-2', 'arq-3', 'arq-4', 'arq-5', 'arq-6'], { semArquivos: ['arq-5', 'arq-6'] }],
    ],
    [
      'NEAR-MISS finished with its 1st photo refused, its last one the chart’s since',
      { fotos: ['arq-1', 'arq-2', 'arq-3'] },
      0,
      F.completa,
      [['arq-1', 'arq-2'], { tabela: 'arq-3' }],
    ],
  ] as const satisfies readonly (readonly [
    string,
    Montagem,
    number | null,
    RegistroFotosLi['fase'],
    readonly [readonly string[], Parameters<typeof trocarFotosDoErp>[2]],
  ])[])(
    '⚠️ a set %s, and a photo added in the panel ⇒ ONE DELETE of it; the next Enviar makes no photo call',
    async (_caso, o, recusado, fase, [hoje, troca]) => {
      const rig = montar(o);
      await enviarAte(rig, ETAPA.foto);
      if (recusado !== null) {
        for (let i = 0; i < recusado; i++) await rig.rodarProxima();
        recusarPost(rig, 400);
      }
      await rig.rodarTudo();
      expect(registro(rig).fase).toBe(fase);
      const nossas = fotosNaLojaLi(rig, ID);
      trocarFotosDoErp(rig, hoje, troca);
      acrescentarNaLoja(rig, ID, [PAINEL_1]);
      expect(await chamadasDe(rig, () => enviar(rig))).toEqual([
        GET_PAI,
        GET_FILHO,
        GET_PAI,
        ...[GET_PAI, DELETE_FOTO(PAINEL_1)],
        GET_PAI,
      ]);
      expect(fotosNaLojaLi(rig, ID)).toEqual(nossas);
      expect(registro(rig).fase).toBe(F.completa);
      expect(await chamadasDe(rig, () => enviar(rig))).toEqual([GET_PAI, GET_FILHO]);
    },
  );

  it('a record of another store product ⇒ ignored, its open POST too: every photo posted again, no look', async () => {
    const rig = await comUmEnvio({ fotos: ['arq-1'] });
    const emEnvio = { arquivoId: jpeg('arq-1'), vistas: [], em: rig.relogio.agoraMs };
    semear(rig, { idLi: 999, fase: F.enviando, emEnvio });
    const rodadas = await enviar(rig);
    expect(rodadas.map(desfechoStatusLi)).not.toContain('pausa');
    expect(fotosPostadasLi(rig)).toHaveLength(2);
    expect(registro(rig)).toMatchObject({ idLi: ID, novas: [postada('arq-1', N2)] });
    expect(fotosNaLojaLi(rig, ID)).toEqual([N2]);
  });
});

/* -------------------------------------------------------------------------- */
/*                               conferir-fotos                                */
/* -------------------------------------------------------------------------- */

describe('conferir-fotos', () => {
  const recusadas = (resultado: ParamsNotaAnuncioLi['fotos-recusadas']['resultado']) =>
    nota(N.fotosRecusadas, { nomes: ['nº 1'], resultado }, ['nº 1']);

  it.each([
    ['no old set ⇒ the product with no photo', [], F.mantida, 'sem-foto', []],
    [
      'an old set ⇒ it stays, nothing deleted',
      [PAINEL_1],
      F.mantida,
      'antigas-mantidas',
      [PAINEL_1],
    ],
  ] as const)(
    'a posted photo the store never shows, %s ⇒ looked at twice more, then refused',
    async (_caso, painel, fase, resultado, ficam) => {
      const rig = montar({ fotos: ['arq-1'], painel, loja: { fotoAceita: 'nunca-mostra' } });
      await enviarAte(rig, ETAPA.conferirFotos);
      const rodadas: string[] = [];
      const calls = await chamadasDe(rig, async () => {
        while (rig.lido().passo?.etapa === ETAPA.conferirFotos && rig.pendentes() > 0) {
          expect(rodadas.length).toBeLessThan(10);
          rodadas.push(desfechoStatusLi(await rig.rodarProxima()));
        }
      });
      expect(calls).toEqual([GET_PAI, GET_PAI, GET_PAI]);
      expect(rodadas.slice(0, 2)).toEqual(['pausa', 'pausa']);
      await rig.rodarTudo();
      expect(registro(rig)).toMatchObject({ fase, recusadas: [jpeg('arq-1')], antigas: [] });
      expect(notasDeFoto(rig)).toEqual([recusadas(resultado)]);
      expect(rig.lido().estado).toBe(E.concluido);
      expect(fotosNaLojaLi(rig, ID)).toEqual(ficam);
      expect(fotosApagadasLi(rig)).toEqual([]);
      conferir(rig);
    },
  );

  it('NEAR-MISS: shown on the second look ⇒ accepted, no note, the old set goes', async () => {
    // The step that finds nothing left to post reads once; the check reads twice before it shows.
    const rig = montar({ fotos: ['arq-1'], painel: [PAINEL_1], loja: { fotoAceita: 2 } });
    const rodadas = await enviar(rig);
    expect(rodadas.filter((r) => desfechoStatusLi(r) === 'pausa')).toHaveLength(1);
    expect(registro(rig)).toMatchObject({ fase: F.completa, recusadas: [] });
    expect(notasDeFoto(rig)).toEqual([]);
    expect(fotosNaLojaLi(rig, ID)).toEqual([N1]);
  });

  it('half accepted, an old set ⇒ only our new photo goes; the note says the old ones stay', async () => {
    const rig = montar({ painel: [PAINEL_1, PAINEL_2] });
    await enviarAte(rig, ETAPA.foto);
    await rig.rodarProxima();
    recusarPost(rig, 400);
    await rig.rodarTudo();
    expect(fotosApagadasLi(rig)).toEqual([N1]);
    expect(fotosNaLojaLi(rig, ID)).toEqual([PAINEL_1, PAINEL_2]);
    expect(registro(rig)).toMatchObject({ fase: F.mantida, novas: [], naLoja: [] });
    const nomes = ['nº 2'];
    expect(notasDeFoto(rig)).toEqual([
      nota(N.fotosRecusadas, { nomes, resultado: 'antigas-mantidas' }, nomes),
    ]);
    conferir(rig);
  });

  const SEIS = ['arq-1', 'arq-2', 'arq-3', 'arq-4', 'arq-5', 'arq-6'];
  it.each([
    [
      '3 of 6 refused, an old set ⇒ no other is posted, the old set whole',
      3,
      [PAINEL_1],
      3,
      [],
      [PAINEL_1],
    ],
    [
      'NEAR-MISS 2 of 6 refused ⇒ all posted, the old set goes',
      ...([2, [PAINEL_1], 6, [PAINEL_1], [N1, N2, N3, N4]] as const),
    ],
    [
      'NEAR-MISS 3 of 6 refused, no old set ⇒ all posted, what got in stays',
      ...([3, [], 6, [], [N1, N2, N3]] as const),
    ],
  ] as const)('%s', async (_caso, recusados, painel, postadas, apagadas, ficam) => {
    const rig = montar({ fotos: SEIS, painel });
    await enviarAte(rig, ETAPA.foto);
    for (let i = 0; i < recusados; i++) recusarPost(rig, 400);
    await rig.rodarTudo();
    expect(fotosPostadasLi(rig).map((f) => f.arquivo)).toEqual(SEIS.slice(0, postadas).map(jpeg));
    expect(fotosApagadasLi(rig)).toEqual(apagadas);
    expect(fotosNaLojaLi(rig, ID)).toEqual(ficam);
    expect(registro(rig).recusadas).toEqual(SEIS.slice(0, recusados).map(jpeg));
    expect(rig.lido().estado).toBe(E.concluido);
    conferir(rig);
  });

  it('half accepted over our own old set ⇒ the note says the old ones stay, and says it again on the next Enviar', async () => {
    const rig = montar();
    await enviar(rig);
    trocarFotosDoErp(rig, ['arq-3', 'arq-4']);
    await enviarAte(rig, ETAPA.foto);
    await rig.rodarProxima();
    recusarPost(rig, 400);
    await rig.rodarTudo();
    expect(fotosApagadasLi(rig)).toEqual([N3]);
    expect(fotosNaLojaLi(rig, ID)).toEqual([N1, N2]);
    const notas = [
      nota(N.fotosRecusadas, { nomes: ['nº 2'], resultado: 'antigas-mantidas' }, ['nº 2']),
    ];
    expect(notasDeFoto(rig)).toEqual(notas);
    conferir(rig);
    expect(await chamadasDe(rig, () => enviar(rig))).toEqual([GET_PAI, GET_FILHO]);
    expect(notasDeFoto(rig)).toEqual(notas);
  });

  it('a photo that took the `foto` step’s own looks to be found ⇒ the check still looks twice at the next one', async () => {
    const rig = montar({ loja: { fotoAceita: 2, postImagem: { uma: ['sem-id'] } } });
    await enviarAte(rig, ETAPA.conferirFotos);
    expect(rig.lido().pausas).toBeGreaterThanOrEqual(2);
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    await rig.rodarTudo();
    expect(registro(rig)).toMatchObject({ fase: F.completa, recusadas: [] });
    expect(notasDeFoto(rig)).toEqual([]);
    conferir(rig);
  });

  it('a refused photo the ERP dropped before the check ⇒ named by its place in the list that was sent', async () => {
    const rig = montar({ fotos: ['arq-1', 'arq-2', 'arq-3'] });
    await enviarAte(rig, ETAPA.foto);
    recusarPost(rig, 400);
    await ateOPassoLi(rig, RAIZ_ENVIAR_LI, ETAPA.conferirFotos);
    trocarFotosDoErp(rig, ['arq-2', 'arq-3']);
    await rig.rodarTudo();
    const nomes = ['nº 1 da lista enviada'];
    expect(notasDeFoto(rig)).toEqual([
      nota(N.fotosRecusadas, { nomes, resultado: 'outras-na-loja' }, nomes),
    ]);
    conferir(rig);
  });

  it('the main product gone from the ERP before the check ⇒ `conferencia`, no call', async () => {
    const rig = montar();
    await enviarAte(rig, ETAPA.conferirFotos);
    await produtoCollection.docRef(asDb(rig.db), {}, RAIZ_ENVIAR_LI).delete();
    expect(await chamadasDe(rig, () => rig.rodarTudo())).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.conferencia });
    conferir(rig);
  });

  it('half accepted, no old set ⇒ what got in stays', async () => {
    const rig = montar();
    await enviarAte(rig, ETAPA.foto);
    recusarPost(rig, 400);
    await ateOPassoLi(rig, RAIZ_ENVIAR_LI, ETAPA.conferirFotos);
    // The check closes the phase: no delete step follows.
    expect(await chamadasDe(rig, () => rig.rodarTudo())).toEqual([GET_PAI]);
    expect(fotosApagadasLi(rig)).toEqual([]);
    expect(fotosNaLojaLi(rig, ID)).toEqual([N1]);
    expect(registro(rig)).toMatchObject({ fase: F.mantida, novas: [postada('arq-2', N1)] });
    expect(notasDeFoto(rig)).toEqual([recusadas('so-as-outras')]);
    conferir(rig);
  });

  it('a record whose phase is closed already ⇒ one read, the record as it was; the deletes follow', async () => {
    const rig = montar({ painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.conferirFotos);
    semear(rig, { fase: F.apagandoAntigas });
    const { fotos } = rig.lido();
    expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([GET_PAI]);
    expect(rig.lido().fotos).toEqual(fotos);
    expect(rig.lido().passo?.etapa).toBe(ETAPA.apagarFoto);
    await rig.rodarTudo();
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1]);
    conferir(rig);
  });

  it('its checkpoint landed and the answer lost ⇒ the retry calls nothing and changes nothing; the deletes follow', async () => {
    const rig = montar({ painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.conferirFotos);
    // Facts and decision ride one write: it lands, and its answer is lost.
    rig.db.respostaPerdidaNaProximaEscrita(rig.caminhos.doc, grpc(4, 'DEADLINE_EXCEEDED'));
    await rig.rodarProxima();
    const { fotos } = rig.lido();
    expect(fotos).toMatchObject({ fase: F.apagandoAntigas });
    expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([]);
    expect(rig.lido().fotos).toEqual(fotos);
    await rig.rodarTudo();
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1]);
    expect(rig.lido().estado).toBe(E.concluido);
    conferir(rig);
  });
});

/* -------------------------------------------------------------------------- */
/*                  A photo the store shows after the run refused it           */
/* -------------------------------------------------------------------------- */

describe('photos the store shows only after the run that refused them', () => {
  /** What the store does with a photo it accepts, changed between two POSTs. */
  interface Mostra {
    fotoAceita?: 'nunca-mostra';
  }
  /** The store lists the record's photos now. */
  const mostrar = (rig: RigEnviarLi, idLi: number) =>
    acrescentarNaLoja(
      rig,
      idLi,
      registro(rig).novas.map((f) => f.idLi),
    );

  it.each([
    ['a panel photo', false, [PAINEL_1]],
    ['our own photo', false, []],
    ['our own photo, on a hidden product', true, []],
  ] as const)(
    'the old set %s ⇒ kept, then the next Enviar posts nothing and deletes only it',
    async (_caso, oculto, painel) => {
      const loja: Mostra = {};
      const rig = oculto
        ? montarNova(['arq-1'], { loja })
        : montar({ fotos: ['arq-1'], loja, painel });
      const idLi = oculto ? N1 : ID;
      if (painel.length === 0) await enviar(rig);
      const velhas = fotosNaLojaLi(rig, idLi);
      expect(velhas).toHaveLength(1);
      trocarFotosDoErp(rig, ['arq-2']);
      loja.fotoAceita = 'nunca-mostra';
      await enviar(rig);
      expect(fotosNaLojaLi(rig, idLi)).toEqual(velhas);
      expect(registro(rig)).toMatchObject({ fase: F.mantida, recusadas: [jpeg('arq-2')] });
      expect(notasDeFoto(rig)).toEqual([
        nota(N.fotosRecusadas, { nomes: ['nº 1'], resultado: 'antigas-mantidas' }, ['nº 1']),
      ]);

      mostrar(rig, idLi);
      const postadas = fotosPostadasLi(rig).length;
      await enviar(rig);
      expect(fotosPostadasLi(rig)).toHaveLength(postadas);
      expect(fotosApagadasLi(rig)).toEqual(velhas);
      expect(fotosNaLojaLi(rig, idLi)).toEqual(registro(rig).novas.map((f) => f.idLi));
      expect(registro(rig).fase).toBe(F.completa);
      expect(notasDeFoto(rig)).toEqual([]);
      const escritas = rig.registroDasFotos.length;
      await enviar(rig);
      expect(rig.registroDasFotos).toHaveLength(escritas);
    },
  );

  it('one of the three answered 4xx ⇒ the other two are the set; the note names it, and not the old one', async () => {
    const rig = montar({
      fotos: ['arq-1', 'arq-2', 'arq-3'],
      painel: [PAINEL_1],
      loja: { fotoAceita: 'nunca-mostra' },
    });
    await enviarAte(rig, ETAPA.foto);
    recusarPost(rig, 400);
    await rig.rodarTudo();
    expect(fotosNaLojaLi(rig, ID)).toEqual([PAINEL_1]);
    mostrar(rig, ID);
    await enviar(rig);
    expect(fotosPostadasLi(rig)).toHaveLength(3);
    expect(fotosNaLojaLi(rig, ID)).toEqual([N1, N2]);
    expect(notasDeFoto(rig)).toEqual([
      nota(N.fotosRecusadas, { nomes: ['nº 1'], resultado: 'outras-na-loja' }, ['nº 1']),
    ]);
  });

  it.each([
    ['a visible product with no old set', false],
    ['a hidden product beside a panel photo', true],
  ] as const)(
    'one of the three answered 4xx, on %s ⇒ the other two are the set: nothing is sent, and the note tells no one to wait',
    async (_caso, oculto) => {
      const fotos = ['arq-1', 'arq-2', 'arq-3'];
      const loja: Mostra = { fotoAceita: 'nunca-mostra' };
      const rig = oculto ? montarNova(fotos, { loja }) : montar({ fotos, loja });
      const idLi = oculto ? N1 : ID;
      await enviarAte(rig, ETAPA.foto);
      if (oculto) porFotosNoPainelLi(rig, idLi, [PAINEL_1]);
      recusarPost(rig, 400);
      await rig.rodarTudo();
      expect(notasDeFoto(rig).map((n) => n.itens)).toEqual([['nº 1', 'nº 2', 'nº 3']]);
      mostrar(rig, idLi);
      const naLoja = fotosNaLojaLi(rig, idLi);
      const escritas = rig.registroDasFotos.length;
      await enviar(rig);
      expect(rig.registroDasFotos).toHaveLength(escritas);
      expect(fotosNaLojaLi(rig, idLi)).toEqual(naLoja);
      expect(notasDeFoto(rig)).toEqual([
        nota(N.fotosRecusadas, { nomes: ['nº 1'], resultado: 'outras-na-loja' }, ['nº 1']),
      ]);
    },
  );

  it.each([
    ['a panel photo', [PAINEL_1]],
    ['our own photo', []],
  ] as const)(
    '⚠️ NEAR-MISS: the first of the three stood and was undone, the old set %s ⇒ the whole list again, one set in the end',
    async (_caso, painel) => {
      const loja: Mostra = {};
      const rig = montar({ fotos: ['arq-1'], loja, painel });
      if (painel.length === 0) await enviar(rig);
      const velhas = fotosNaLojaLi(rig, ID);
      trocarFotosDoErp(rig, ['arq-2', 'arq-3', 'arq-4']);
      await enviarAte(rig, ETAPA.foto);
      await rig.rodarProxima();
      loja.fotoAceita = 'nunca-mostra';
      await rig.rodarTudo();
      expect(fotosNaLojaLi(rig, ID)).toEqual(velhas);
      const tardias = registro(rig).novas.map((f) => f.arquivoId);
      expect(tardias).toEqual([jpeg('arq-3'), jpeg('arq-4')]);

      mostrar(rig, ID);
      delete loja.fotoAceita;
      await enviar(rig);
      expect(registro(rig)).toMatchObject({ fase: F.completa, recusadas: [] });
      expect(registro(rig).novas.map((f) => f.arquivoId)).toEqual(
        ['arq-2', 'arq-3', 'arq-4'].map(jpeg),
      );
      expect(fotosNaLojaLi(rig, ID)).toEqual(registro(rig).novas.map((f) => f.idLi));
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                                 apagar-foto                                 */
/* -------------------------------------------------------------------------- */

describe('apagar-foto', () => {
  it('one DELETE per task, then the read that closes the phase and records where our photos stand', async () => {
    const rig = montar({ painel: [PAINEL_1, PAINEL_2] });
    await enviarAte(rig, ETAPA.apagarFoto);
    expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([
      GET_PAI,
      DELETE_FOTO(PAINEL_1),
    ]);
    expect(registro(rig)).toMatchObject({ fase: F.apagandoAntigas, antigas: [PAINEL_2] });
    expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([
      GET_PAI,
      DELETE_FOTO(PAINEL_2),
    ]);
    expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([GET_PAI]);
    expect(registro(rig)).toMatchObject({
      fase: F.completa,
      antigas: [],
      naLoja: [vista('arq-1', N1, 0), vista('arq-2', N2, 1)],
    });
    expect(rig.lido().estado).toBe(E.concluido);
    conferir(rig);
  });

  it('a photo already gone (404) ⇒ deleted; the next one follows', async () => {
    const rig = montar({ painel: [PAINEL_1, PAINEL_2] });
    await enviarAte(rig, ETAPA.apagarFoto);
    rig.p.fila.push(
      naProxima(`/v1/produto_imagem/${String(PAINEL_1)}`, 'DELETE', () => respostaJson(404, {})),
    );
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('passo');
    expect(registro(rig).antigas).toEqual([PAINEL_2]);
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
    expect(registro(rig).fase).toBe(F.completa);
    // The store still lists it, and this run does not delete it again.
    expect(fotosNaLojaLi(rig, ID)).toEqual([PAINEL_1, N1, N2]);
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1, PAINEL_2]);
    conferir(rig);
  });

  it('⚠️ a photo the store goes on listing after its DELETE ⇒ deleted once per Enviar, never in a loop', async () => {
    const rig = montar({
      painel: [PAINEL_1],
      loja: { deleteImagem: { sempre: { status: 204, chegou: false } } },
    });
    await enviar(rig);
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1]);
    expect(rig.lido().estado).toBe(E.concluido);
    await enviar(rig);
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1, PAINEL_1]);
    expect(rig.lido().estado).toBe(E.concluido);
  });

  it.each([
    ['a 503, the photo still there', { status: 503, chegou: false }, [PAINEL_1, PAINEL_1]],
    ['the connection cut, the photo gone', { perdida: true, chegou: true }, [PAINEL_1]],
  ] as const)(
    'a DELETE with no answer to trust: %s ⇒ the task fails, the photo stays a target; the retry settles it',
    async (_c, resposta, apagadas) => {
      const rig = montar({ painel: [PAINEL_1], loja: { deleteImagem: { uma: [resposta] } } });
      await enviarAte(rig, ETAPA.apagarFoto);
      expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
      expect(registro(rig)).toMatchObject({ fase: F.apagandoAntigas, antigas: [PAINEL_1] });
      await rig.rodarTudo();
      expect(fotosApagadasLi(rig)).toEqual(apagadas);
      expect(fotosNaLojaLi(rig, ID)).toEqual([N1, N2]);
      expect(rig.lido().estado).toBe(E.concluido);
      conferir(rig);
    },
  );

  /** The delete of `id` refused 400, and the job's end that says so. */
  async function recusarDelete(rig: RigEnviarLi, id: number, foto: 'antiga' | 'nova') {
    rig.p.fila.push(
      naProxima(`/v1/produto_imagem/${String(id)}`, 'DELETE', () => respostaJson(400, {})),
    );
    await rig.rodarTudo();
    const params = { rotulo: 'SKU-A', status: 400, foto } as const;
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: C.recusadoPelaLoja,
      mensagem: mensagemAnuncioLi(C.recusadoPelaLoja, params),
    });
    conferir(rig);
  }

  it('the DELETE of an old photo refused 400 ⇒ `recusado-pela-loja` says which, the phase left open; the next Enviar finishes it', async () => {
    const rig = montar({ painel: [PAINEL_1, PAINEL_2] });
    await enviarAte(rig, ETAPA.apagarFoto);
    await rig.rodarProxima();
    await recusarDelete(rig, PAINEL_2, 'antiga');
    expect(registro(rig)).toMatchObject({ fase: F.apagandoAntigas, antigas: [PAINEL_2] });
    await enviar(rig);
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1, PAINEL_2, PAINEL_2]);
    expect(fotosPostadasLi(rig)).toHaveLength(2);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(registro(rig).fase).toBe(F.completa);
  });

  it('the same photo deleted in the panel, as the message asks ⇒ the next Enviar ends well with no DELETE', async () => {
    const rig = montar({ painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.apagarFoto);
    await recusarDelete(rig, PAINEL_1, 'antiga');
    const { imagens } = rig.paiNaLoja();
    rig.paiNaLoja().imagens = (imagens as DocData[]).filter((i) => i.id !== PAINEL_1);
    await enviar(rig);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(registro(rig).fase).toBe(F.completa);
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1]);
  });

  it('NEAR-MISS: the DELETE of a new photo being undone refused 400 ⇒ the message says a new one', async () => {
    const rig = montar({ painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.foto);
    await rig.rodarProxima();
    recusarPost(rig, 400);
    await ateOPassoLi(rig, RAIZ_ENVIAR_LI, ETAPA.apagarFoto);
    await recusarDelete(rig, N1, 'nova');
    expect(registro(rig)).toMatchObject({ fase: F.desfazendo, novas: [postada('arq-1', N1)] });
  });

  it('a DELETE refused 401 with the credential refused too ⇒ `credencial`, the phase left open', async () => {
    const rig = montar({ painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.apagarFoto);
    rig.p.fila.push(
      naProxima(`/v1/produto_imagem/${String(PAINEL_1)}`, 'DELETE', () => respostaJson(401, {})),
      naProxima(`/v1/produto/${String(ID)}/`, 'GET', () => respostaJson(401, {})),
    );
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.credencial });
    expect(registro(rig)).toMatchObject({ fase: F.apagandoAntigas, antigas: [PAINEL_1] });
    conferir(rig);
  });

  it('a person deleted our new photos meanwhile ⇒ the phase is not followed: the old set is not deleted', async () => {
    const rig = montar({ painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.apagarFoto);
    porFotosNoPainelLi(rig, ID, [PAINEL_1]);
    // Looked at twice more: one read may come up short.
    expect(await chamadasDe(rig, () => rig.rodarTudo())).toEqual([GET_PAI, GET_PAI, GET_PAI]);
    expect(fotosNaLojaLi(rig, ID)).toEqual([PAINEL_1]);
    expect(rig.lido().estado).toBe(E.concluido);
    // The next Enviar decides again, on what stands.
    await enviar(rig);
    expect(fotosNaLojaLi(rig, ID)).toEqual([N3, N4]);
  });
});

describe('apagar-foto, a read that lacks photos', () => {
  it.each([
    ['the new set, the old one to delete', false, [PAINEL_1], [N1, N2], F.completa],
    ['the old set, the new ones to undo', true, [N1], [PAINEL_1], F.mantida],
  ] as const)(
    '⚠️ one read lacks %s ⇒ looked at again; back on the next one, the phase goes on',
    async (_caso, desfazer, apagadas, ficam, fase) => {
      const rig = montar({ painel: [PAINEL_1] });
      await enviarAte(rig, ETAPA.foto);
      if (desfazer) {
        await rig.rodarProxima();
        recusarPost(rig, 400);
      }
      await ateOPassoLi(rig, RAIZ_ENVIAR_LI, ETAPA.apagarFoto);
      const { imagens } = rig.paiNaLoja();
      rig.paiNaLoja().imagens = [];
      expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
      rig.paiNaLoja().imagens = imagens;
      await rig.rodarTudo();
      expect(fotosApagadasLi(rig)).toEqual(apagadas);
      expect(fotosNaLojaLi(rig, ID)).toEqual(ficam);
      expect(registro(rig).fase).toBe(fase);
      conferir(rig);
    },
  );

  it('NEAR-MISS: a phase closed already ⇒ ONE read, no look', async () => {
    const rig = montar({ painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.apagarFoto);
    semear(rig, { fase: F.completa, antigas: [] });
    expect(await chamadasDe(rig, () => rig.rodarTudo())).toEqual([GET_PAI]);
    expect(fotosApagadasLi(rig)).toEqual([]);
    expect(rig.lido().estado).toBe(E.concluido);
    conferir(rig);
  });
});

/* -------------------------------------------------------------------------- */
/*                    The main product's own state, at any step                */
/* -------------------------------------------------------------------------- */

describe('the main product at a photo step', () => {
  const PASSOS = [ETAPA.foto, ETAPA.conferirFotos, ETAPA.apagarFoto] as const;
  const RECUSAS = [
    ['in the trash', { removido: true }, C.produtoRemovido],
    ['blocked', { bloqueado: true }, C.produtoBloqueado],
    ['blocked and in the trash', { bloqueado: true, removido: true }, C.produtoRemovido],
    ['gone', null, C.produtoNaoEncontrado],
  ] as const;

  it.each(PASSOS.flatMap((etapa) => RECUSAS.map((r) => [etapa, ...r] as const)))(
    '`%s`, %s ⇒ the job ends with its code, no photo write',
    async (etapa, _caso, over, codigo) => {
      const rig = montar({ painel: [PAINEL_1] });
      await enviarAte(rig, etapa);
      const escritas = rig.registroDasFotos.length;
      if (over === null) rig.p.estado.produtos.delete(ID);
      else Object.assign(rig.paiNaLoja(), over);
      await rig.rodarTudo();
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo });
      expect(rig.registroDasFotos).toHaveLength(escritas);
      conferir(rig);
    },
  );

  it.each([ETAPA.foto, ETAPA.apagarFoto] as const)(
    'photos the restore line cannot carry, at `%s` ⇒ `sem-copia-segura`, no photo write',
    async (etapa) => {
      const rig = montar({ painel: [PAINEL_1] });
      await enviarAte(rig, etapa);
      const { imagens } = rig.paiNaLoja();
      const caminho = 'x'.repeat(210_000);
      rig.paiNaLoja().imagens = (imagens as DocData[]).map((f) => ({ ...f, caminho }));
      const escritas = rig.registroDasFotos.length;
      await rig.rodarTudo();
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.semCopiaSegura });
      expect(rig.registroDasFotos).toHaveLength(escritas);
      conferir(rig);
    },
  );

  it('its photo list does not read ⇒ looked at again, never taken for no photo', async () => {
    const rig = montar({ painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.foto);
    const { imagens } = rig.paiNaLoja();
    rig.paiNaLoja().imagens = 'x';
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    expect(rig.registroDasFotos).toEqual([]);
    rig.paiNaLoja().imagens = imagens;
    await rig.rodarTudo();
    expect(registro(rig).fase).toBe(F.completa);
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1]);
    conferir(rig);
  });
});

/* -------------------------------------------------------------------------- */
/*                        Judged on the main product's body read               */
/* -------------------------------------------------------------------------- */

describe('the photos judged at `corpo`', () => {
  it('unchanged since the last Enviar ⇒ ONE read per member, no photo call, no note, the record as it was', async () => {
    const rig = montar();
    await enviar(rig);
    const { fotos } = rig.lido();
    expect(await chamadasDe(rig, () => enviar(rig))).toEqual([GET_PAI, GET_FILHO]);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.lido().fotos).toEqual(fotos);
    expect(notasDeFoto(rig)).toEqual([]);
  });

  it('unchanged photos beside a description to write, or none in the ERP ⇒ still no photo call', async () => {
    const rig = montar();
    await enviar(rig);
    const texto = `produtos/${RAIZ_ENVIAR_LI}/extraData/singleton`;
    rig.db.seed(texto, { descricao: '<p>outro texto</p>' });
    expect(await chamadasDe(rig, () => enviar(rig))).toEqual([
      ...[GET_PAI, `PUT /v1/produto/${String(ID)}`, GET_PAI],
      GET_FILHO,
    ]);
    rig.db.seed(texto, { descricao: null });
    expect(await chamadasDe(rig, () => enviar(rig))).toEqual([GET_PAI, GET_FILHO]);
    expect(fotosPostadasLi(rig)).toHaveLength(2);
  });

  it('⚠️ NEAR-MISS: one file changed ⇒ the whole new list posted, the old one deleted', async () => {
    const rig = montar();
    await enviar(rig);
    trocarFotosDoErp(rig, ['arq-1', 'arq-3']);
    await enviar(rig);
    expect(fotosPostadasLi(rig).map((f) => f.arquivo)).toEqual(
      ['arq-1', 'arq-2', 'arq-1', 'arq-3'].map(jpeg),
    );
    expect(fotosApagadasLi(rig)).toEqual([N1, N2]);
    expect(fotosNaLojaLi(rig, ID)).toEqual([N3, N4]);
  });

  it('⚠️ NEAR-MISS: the same files in another order ⇒ sent again', async () => {
    const rig = montar();
    await enviar(rig);
    trocarFotosDoErp(rig, ['arq-2', 'arq-1']);
    await enviar(rig);
    expect(fotosPostadasLi(rig)).toHaveLength(4);
    expect(fotosNaLojaLi(rig, ID)).toEqual([N3, N4]);
  });

  it('the edit wiped the store’s photos ⇒ judged on the read after it: they are sent again', async () => {
    const rig = montar({ loja: { gravacaoProduto: gravarProdutoApagandoLi(['imagens']) } });
    await enviar(rig);
    const caminho = `produtos/${RAIZ_ENVIAR_LI}`;
    rig.db.seed(caminho, { ...rig.db.ler(caminho), nome: 'Outro nome' });
    await enviar(rig);
    expect(rig.puts()).toHaveLength(1);
    expect(fotosPostadasLi(rig)).toHaveLength(4);
    expect(fotosNaLojaLi(rig, ID)).toEqual([N3, N4]);
    expect(registro(rig).fase).toBe(F.completa);
  });

  it('a photo list that does not read ⇒ the photo step reads it again', async () => {
    const rig = montar();
    await enviar(rig);
    const { imagens } = rig.paiNaLoja();
    await rig.iniciarEnviar();
    rig.paiNaLoja().imagens = 'x';
    await ateOPassoLi(rig, FILHO_ENVIAR_LI, ETAPA.corpo);
    rig.paiNaLoja().imagens = imagens;
    expect(await chamadasDe(rig, () => rig.rodarTudo())).toEqual([GET_FILHO, GET_PAI]);
    expect(rig.lido().estado).toBe(E.concluido);
    conferir(rig);
  });

  it('a POST left open by a dead run ⇒ the photo step settles it: the photo found is ours', async () => {
    const rig = montar({ fotos: ['arq-1'] });
    await enviar(rig);
    semear(rig, {
      fase: F.enviando,
      novas: [],
      naLoja: [],
      emEnvio: { arquivoId: jpeg('arq-1'), vistas: [], em: AGORA_MS },
    });
    await enviar(rig);
    expect(fotosPostadasLi(rig)).toHaveLength(1);
    expect(registro(rig)).toMatchObject({ fase: F.completa, novas: [postada('arq-1', N1)] });
  });

  it('⚠️ the same with no photo left in the ERP ⇒ still settled, before anything is left as it is', async () => {
    const rig = montar({ fotos: ['arq-1'] });
    await enviar(rig);
    semear(rig, {
      fase: F.enviando,
      novas: [],
      naLoja: [],
      emEnvio: { arquivoId: jpeg('arq-1'), vistas: [], em: AGORA_MS },
    });
    trocarFotosDoErp(rig, []);
    expect(await chamadasDe(rig, () => enviar(rig))).toEqual([GET_PAI, GET_FILHO, GET_PAI]);
    expect(registro(rig)).toMatchObject({ novas: [postada('arq-1', N1)], emEnvio: null });
    expect(notasDeFoto(rig)).toEqual([nota(N.semFotosNoErp, { novo: false })]);
  });

  /** Photos the store already has, by count. */
  const painelDe = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

  it.each([
    [
      'no photo in the ERP, one in the store',
      { fotos: [], painel: [PAINEL_1] },
      [nota(N.semFotosNoErp, { novo: false })],
    ],
    ['NEAR-MISS no photo on either side', { fotos: [], painel: [] }, []],
    [
      '48 in the store and 3 to send',
      { fotos: ['arq-1', 'arq-2', 'arq-3'], painel: painelDe(48) },
      [nota(N.muitasFotos, { n: 48 })],
    ],
    [
      'half of the files gone from the ERP, photos in the store',
      { familia: { arquivos: semArquivo('arq-1') }, painel: [PAINEL_1] },
      [
        nota(N.fotoSemArquivo, { nomes: ['nº 1'], motivo: 'sem-arquivo' }, ['nº 1'], 'sem-arquivo'),
        nota(N.poucosArquivos, {}),
      ],
    ],
  ] as const satisfies readonly (readonly [string, Montagem, Avisos])[])(
    '%s ⇒ ONE read per member, no photo call, its notes',
    async (_caso, o, notas) => {
      const rig = montar(o);
      await enviar(rig);
      expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
      expect(notasDeFoto(rig)).toEqual(notas);
      expect(rig.lido()).toMatchObject({ estado: E.concluido, fotos: null });
    },
  );

  it('a hidden product with our photos, none left in the ERP ⇒ they stay, and the note says so', async () => {
    const rig = montarNova(['arq-1']);
    await enviar(rig);
    expect(rig.lido().ocultos).toHaveProperty(RAIZ_ENVIAR_LI);
    trocarFotosDoErp(rig, []);
    await enviar(rig);
    expect(notasDeFoto(rig)).toEqual([nota(N.semFotosNoErp, { novo: false })]);
    expect(fotosNaLojaLi(rig, N1)).toEqual(registro(rig).novas.map((f) => f.idLi));
    expect(fotosApagadasLi(rig)).toEqual([]);
  });

  it('NEAR-MISS: 47 in the store and 3 to send ⇒ sent', async () => {
    const rig = montar({ fotos: ['arq-1', 'arq-2', 'arq-3'], painel: painelDe(47) });
    await enviarAte(rig, ETAPA.conferirFotos);
    expect(fotosPostadasLi(rig)).toHaveLength(3);
    conferir(rig);
  });

  it('a size chart the ERP no longer has ⇒ the photos left as they are, its note', async () => {
    const rig = montar({
      painel: [PAINEL_1],
      familia: { raiz: { tabelaDeMedidasModaUid: 'tabMedi/tab-9' } },
    });
    await enviar(rig);
    expect(rig.registroDasFotos).toEqual([]);
    expect(notasDeFoto(rig)).toEqual([nota(N.tabelaNaoEncontrada, {})]);
    expect(fotosNaLojaLi(rig, ID)).toEqual([PAINEL_1]);
  });

  it.each([
    [
      'the one with no file gone from the ERP since ⇒ the set is right, and its note tells no one to wait',
      ['arq-1', 'arq-2', 'arq-3'],
      'outras-na-loja',
    ],
    [
      'NEAR-MISS the ERP as it was ⇒ the same list waits, and its note says so',
      ['arq-1', 'arq-2', 'arq-3', 'arq-4'],
      'so-as-outras',
    ],
  ] as const)(
    'two of four in the store, one refused and one with no file, %s; no photo call',
    async (_caso, hoje, resultado) => {
      const rig = montar({
        fotos: ['arq-1', 'arq-2', 'arq-3', 'arq-4'],
        familia: { arquivos: semArquivo('arq-4') },
      });
      await enviarAte(rig, ETAPA.foto);
      recusarPost(rig, 400);
      await rig.rodarTudo();
      expect(registro(rig).fase).toBe(F.mantida);
      trocarFotosDoErp(rig, hoje, { semArquivos: ['arq-4'] });
      expect(await chamadasDe(rig, () => enviar(rig))).toEqual([GET_PAI, GET_FILHO]);
      expect(notasDeFoto(rig).filter((n) => n.codigo === N.fotosRecusadas)).toEqual([
        nota(N.fotosRecusadas, { nomes: ['nº 1'], resultado }, ['nº 1']),
      ]);
    },
  );

  it('a refused list ⇒ not tried again for 24 h, its note each time; after that, tried again', async () => {
    const rig = montar({ fotos: ['arq-1'], painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.foto);
    recusarPost(rig, 400);
    await rig.rodarTudo();
    const notas = [
      nota(N.fotosRecusadas, { nomes: ['nº 1'], resultado: 'antigas-mantidas' }, ['nº 1']),
    ];
    expect(notasDeFoto(rig)).toEqual(notas);
    const { em } = registro(rig);
    expect(await chamadasDe(rig, () => enviar(rig))).toEqual([GET_PAI, GET_FILHO]);
    expect(notasDeFoto(rig)).toEqual(notas);
    rig.relogio.agoraMs = em + ESPERA_FOTOS_MANTIDAS_LI_MS;
    await enviar(rig);
    expect(fotosPostadasLi(rig)).toHaveLength(2);
    expect(fotosNaLojaLi(rig, ID)).toEqual([N1]);
    expect(notasDeFoto(rig)).toEqual([]);
  });
});

/** The two files of an ERP photo, gone. */
function semArquivo(id: string): Record<string, null> {
  return { [id]: null, [jpeg(id)]: null };
}

/* -------------------------------------------------------------------------- */
/*                              Files we cannot offer                          */
/* -------------------------------------------------------------------------- */

describe('a photo with no usable file', () => {
  /** Three photos, the first with no copy and its original as `over` says. */
  const comOriginal = (over: DocData | null) =>
    montar({
      fotos: ['arq-1', 'arq-2', 'arq-3'],
      familia: { arquivos: { [jpeg('arq-1')]: null, 'arq-1': over } },
    });

  it.each([
    ['no document', null, 'sem-arquivo'],
    ['no address', { url: null }, 'sem-arquivo'],
    [
      'an address with no https',
      { url: enderecoDaFotoLi('arq-1').replace('https', 'http') },
      'sem-arquivo',
    ],
    ['an address with a space', { url: `${enderecoDaFotoLi('arq-1')} x` }, 'sem-arquivo'],
    ['a type that is no text', { contentType: 7 }, 'sem-arquivo'],
    ['a type that is no image', { contentType: 'application/pdf' }, 'nao-e-imagem'],
  ] as const)('%s ⇒ the others posted, a note naming it', async (_caso, over, motivo) => {
    const rig = comOriginal(over);
    await enviar(rig);
    expect(fotosPostadasLi(rig).map((f) => f.arquivo)).toEqual([jpeg('arq-2'), jpeg('arq-3')]);
    expect(notasDeFoto(rig)).toEqual([
      nota(N.fotoSemArquivo, { nomes: ['nº 1'], motivo }, ['nº 1'], motivo),
    ]);
    expect(registro(rig)).toMatchObject({ fase: F.completa, totalFotos: 3 });
    expect(rig.lido().estado).toBe(E.concluido);
    // Said again by an Enviar that sends nothing, and by one that only deletes the panel's photo.
    const notas = notasDeFoto(rig);
    expect(await chamadasDe(rig, () => enviar(rig))).toEqual([GET_PAI, GET_FILHO]);
    expect(notasDeFoto(rig)).toEqual(notas);
    rig.paiNaLoja().imagens = [...(rig.paiNaLoja().imagens as DocData[]), { id: PAINEL_1 }];
    await enviar(rig);
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1]);
    expect(notasDeFoto(rig)).toEqual(notas);
  });

  it('NEAR-MISS: no stored type ⇒ posted as JPEG, no note', async () => {
    const rig = comOriginal({ contentType: null });
    await enviar(rig);
    expect(fotosPostadasLi(rig)[0]).toMatchObject({ arquivo: 'arq-1', mime: 'image/jpeg' });
    expect(notasDeFoto(rig)).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                                 The dry run                                 */
/* -------------------------------------------------------------------------- */

/** The dry-run note of the main product. */
const SIMULACAO = nota(N.simulacao, { n: 1 }, ['SKU-A']);

/** The photo lines of the log, from the `desde`-th line on. */
const linhasDeFoto = (rig: RigEnviarLi, desde = 0): DocData[] =>
  rig.gravador.linhas
    .slice(desde)
    .map((l) => l.campos as DocData)
    .filter((c) => c.evento === 'diff' && c.campo === 'imagem');

const APAGAR = (id: number) => `apagar ${String(id)}`;
const POSTAR = (id: string, posicao: number, mime = 'image/jpeg') =>
  `postar ${id} ${mime} em ${String(posicao)}${posicao === 0 ? ', principal' : ''}`;
/** A photo written: what the POST carried, or the id of the DELETE. */
const escritaDe = (f: DocData): string =>
  'imagemId' in f
    ? APAGAR(Number(f.imagemId))
    : `postar ${String(f.arquivoId)} ${String(f.mime)} em ${String(f.posicao)}` +
      (f.principal === true ? ', principal' : '');

/** The plan the lines of the log tell, from the `desde`-th line on. */
const planoDe = (rig: RigEnviarLi, desde = 0): string[] =>
  linhasDeFoto(rig, desde).map((l) =>
    escritaDe(JSON.parse(String(l.tipo === 'imagem-criar' ? l.depois : l.antes)) as DocData),
  );

/** The photos a run wrote, from the `desde`-th write on. */
const escritasDe = (rig: RigEnviarLi, desde = 0): string[] => {
  const postadas = fotosPostadasLi(rig).values();
  const apagadas = fotosApagadasLi(rig).values();
  return rig.registroDasFotos
    .map(({ metodo }) => {
      if (metodo !== 'POST') return APAGAR(Number(apagadas.next().value));
      const f = postadas.next().value;
      return escritaDe({ ...f, arquivoId: f?.arquivo });
    })
    .slice(desde);
};

describe('a listing dry run', () => {
  const SECO = { valvula: MODO_LI.dryRun };

  it('photos to send and an edit ⇒ ONE read per member, no photo write, record or note; `simulado`', async () => {
    const rig = montar({ ...SECO, painel: [PAINEL_1], familia: { filho: { nome: 'Outro nome' } } });
    // The pre-flight and one task per member: no photo task.
    expect(await enviar(rig)).toHaveLength(3);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({ estado: E.simulado, fotos: null });
    expect(notasDeFoto(rig)).toEqual([]);
  });

  it('photos to send and an edit of the main product itself ⇒ no photo task either', async () => {
    const rig = montar({ ...SECO, painel: [PAINEL_1], familia: { raiz: { nome: 'Outro nome' } } });
    expect(await enviar(rig)).toHaveLength(3);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({ estado: E.simulado, fotos: null });
    // The edit and the photos beside it, each on its lines; the product named once.
    expect(rig.gravador.linhas.map((l) => (l.campos as DocData).tipo)).toContain('produto-corpo');
    expect(linhasDeFoto(rig)).toHaveLength(3);
    expect(rig.lido().avisos).toEqual([SIMULACAO]);
  });

  it('the valve on, the family outside the canary ⇒ a dry run of its photos too, and the lines say why', async () => {
    const rig = montar({ canario: `${CONTA_ENVIAR_LI}:erp:prod-outro`, painel: [PAINEL_1] });
    expect(await enviar(rig)).toHaveLength(3);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({ estado: E.simulado, fotos: null });
    const motivos = linhasDeFoto(rig).map((l) => l.motivo);
    expect(motivos).toEqual(['fora-do-canario', 'fora-do-canario', 'fora-do-canario']);
  });

  it('only photos to send ⇒ still no photo task: `simulado`, with the dry-run note alone', async () => {
    const rig = montar({ ...SECO, painel: [PAINEL_1] });
    expect(await enviar(rig)).toHaveLength(3);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({ estado: E.simulado, fotos: null });
    expect(rig.lido().avisos).toEqual([SIMULACAO]);
  });

  it.each([ETAPA.foto, ETAPA.conferirFotos, ETAPA.apagarFoto] as const)(
    'the valve set to dry run right before `%s` ⇒ no call, no photo step after it, the record as it was; `simulado`',
    async (etapa) => {
      const rig = montar({ painel: [PAINEL_1] });
      await enviarAte(rig, etapa);
      const { fotos } = rig.lido();
      rig.ambiente[VALVULA_ENV_LI.anuncio] = MODO_LI.dryRun;
      const escritas = rig.registroDasFotos.length;
      expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([]);
      expect(rig.pendentes()).toBe(0);
      expect(rig.registroDasFotos).toHaveLength(escritas);
      expect(rig.lido().estado).toBe(E.simulado);
      expect(linhasDeFoto(rig)).toEqual([]);
      expect(rig.lido().avisos).toContainEqual(nota(N.simulacao, { n: 1 }, ['SKU-A']));
      expect(rig.lido().fotos).toEqual(fotos);
      conferir(rig);
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                          The dry run's list of photos                       */
/* -------------------------------------------------------------------------- */

describe('the photos a dry run lists are the ones the next Enviar writes', () => {
  /** The conta's token refused at the main product's next read: the run ends where it stands. */
  async function cortar(rig: RigEnviarLi): Promise<void> {
    rig.p.fila.push(naProxima(`/v1/produto/${String(ID)}/`, 'GET', () => respostaJson(401, {})));
    await rig.rodarTudo();
    expect(rig.lido().codigo).toBe(C.credencial);
    reabrirCredencial(rig);
  }

  /** The first `n` photos of the list posted over a panel photo, and the run ended there. */
  async function cortadoApos(n: 1 | 2, fotos = ['arq-1', 'arq-2']): Promise<RigEnviarLi> {
    const rig = montar({ fotos, painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.foto);
    for (let i = 0; i < n; i++) await rig.rodarProxima();
    await cortar(rig);
    expect(fotosNaLojaLi(rig, ID)).toEqual([PAINEL_1, N1, N2].slice(0, n + 1));
    return rig;
  }

  /** A POST of `arq-2` left open: the store showed `N1` before it, and shows `ids` now. */
  async function comEnvioAberto(ids: readonly number[]): Promise<RigEnviarLi> {
    const rig = await comUmEnvio();
    semear(rig, {
      fase: F.enviando,
      novas: [postada('arq-1', N1)],
      naLoja: [],
      emEnvio: { arquivoId: jpeg('arq-2'), vistas: [N1], em: rig.relogio.agoraMs },
    });
    porFotosNoPainelLi(rig, ID, ids);
    return rig;
  }

  /** A dry run, then the same Enviar under `on`: the list of the one, the writes of the other. */
  async function simularEEnviar(rig: RigEnviarLi) {
    const naLoja = structuredClone([...rig.p.estado.produtos]);
    const fotos = rig.db.ler(rig.caminhos.doc)?.fotos ?? null;
    const desde = { linhas: rig.gravador.linhas.length, escritas: rig.registroDasFotos.length };

    rig.ambiente[VALVULA_ENV_LI.anuncio] = MODO_LI.dryRun;
    const chamadas = await chamadasDe(rig, () => enviar(rig));
    // One read per member, as with no photo to change.
    expect(chamadas).toHaveLength(2);
    expect(chamadas.filter((c) => !c.startsWith('GET /v1/produto/'))).toEqual([]);
    expect([...rig.p.estado.produtos]).toEqual(naLoja);
    expect(rig.lido().fotos).toEqual(fotos);
    const plano = planoDe(rig, desde.linhas);
    const simulado = rig.lido();
    const notas = notasDeFoto(rig);

    rig.ambiente[VALVULA_ENV_LI.anuncio] = MODO_LI.on;
    const linhas = rig.gravador.linhas.length;
    await enviar(rig);
    expect(linhasDeFoto(rig, linhas)).toEqual([]);
    const escritas = escritasDe(rig, desde.escritas);
    return { plano, simulado, notas, escritas, notasDoEnvio: notasDeFoto(rig) };
  }

  it.each([
    [
      'a photo of the panel to replace, one file with its own type and a size chart',
      async () =>
        montar({
          painel: [PAINEL_1],
          tabela: ['arq-t'],
          familia: { arquivos: { [jpeg('arq-2')]: null, 'arq-2': { contentType: 'image/webp' } } },
        }),
      [
        POSTAR(jpeg('arq-1'), 0),
        POSTAR('arq-2', 1, 'image/webp'),
        POSTAR(jpeg('arq-t'), 2),
        APAGAR(PAINEL_1),
      ],
    ],
    [
      'our own photos to replace by another list',
      async () => {
        const rig = await comUmEnvio();
        trocarFotosDoErp(rig, ['arq-3', 'arq-1']);
        return rig;
      },
      [POSTAR(jpeg('arq-3'), 0), POSTAR(jpeg('arq-1'), 1), APAGAR(N1), APAGAR(N2)],
    ],
    [
      'a photo of the panel beside our right set',
      async () => {
        const rig = await comUmEnvio();
        acrescentarNaLoja(rig, ID, [PAINEL_1]);
        return rig;
      },
      [APAGAR(PAINEL_1)],
    ],
    [
      'a send cut after its first photo',
      () => cortadoApos(1),
      [POSTAR(jpeg('arq-2'), 1), APAGAR(PAINEL_1)],
    ],
    [
      'a send of three cut after its first photo, that one gone from the store since',
      async () => {
        const rig = await cortadoApos(1, ['arq-1', 'arq-2', 'arq-3']);
        porFotosNoPainelLi(rig, ID, [PAINEL_1]);
        return rig;
      },
      [POSTAR(jpeg('arq-2'), 1), POSTAR(jpeg('arq-3'), 2), APAGAR(PAINEL_1)],
    ],
    [
      'a send cut after its two photos, the second one gone from the store since: the photo of the panel stays',
      async () => {
        const rig = await cortadoApos(2);
        porFotosNoPainelLi(rig, ID, [PAINEL_1, N1]);
        return rig;
      },
      [APAGAR(N1)],
    ],
    [
      'a send of another list, cut after its first photo',
      async () => {
        const rig = await cortadoApos(1);
        trocarFotosDoErp(rig, ['arq-3']);
        return rig;
      },
      [APAGAR(N1), POSTAR(jpeg('arq-3'), 0), APAGAR(PAINEL_1)],
    ],
    [
      'an open delete phase, and another list since',
      async () => {
        const rig = await comUmEnvio();
        semear(rig, { fase: F.apagandoAntigas, antigas: [PAINEL_1] });
        porFotosNoPainelLi(rig, ID, [PAINEL_1, N1, N2]);
        trocarFotosDoErp(rig, ['arq-3']);
        return rig;
      },
      [APAGAR(PAINEL_1), POSTAR(jpeg('arq-3'), 0), APAGAR(N1), APAGAR(N2)],
    ],
    [
      'a send cut with half of its photos refused: the last one is not worth a try, the one that got in goes',
      async () => {
        const rig = montar({ fotos: ['arq-1', 'arq-2', 'arq-3', 'arq-4'], painel: [PAINEL_1] });
        await enviarAte(rig, ETAPA.foto);
        await rig.rodarProxima();
        for (let i = 0; i < 2; i++) {
          recusarPost(rig, 400);
          await rig.rodarProxima();
        }
        await cortar(rig);
        return rig;
      },
      [APAGAR(N1)],
    ],
    ['a POST left open and never landed', () => comEnvioAberto([N1]), [POSTAR(jpeg('arq-2'), 1)]],
    [
      'a list refused more than 24 h ago',
      async () => {
        const rig = montar({ fotos: ['arq-1'], painel: [PAINEL_1] });
        await enviarAte(rig, ETAPA.foto);
        recusarPost(rig, 400);
        await rig.rodarTudo();
        rig.relogio.agoraMs += 25 * 3_600_000;
        return rig;
      },
      [POSTAR(jpeg('arq-1'), 0), APAGAR(PAINEL_1)],
    ],
    [
      'NEAR-MISS a product still held hidden: the photo of the panel stays',
      async () => {
        const rig = montarNova(['arq-1']);
        await enviar(rig);
        expect(rig.lido().ocultos).toHaveProperty(RAIZ_ENVIAR_LI);
        acrescentarNaLoja(rig, N1, [PAINEL_1]);
        trocarFotosDoErp(rig, ['arq-2']);
        return rig;
      },
      [POSTAR(jpeg('arq-2'), 0), APAGAR(N3)],
    ],
  ] as const satisfies readonly (readonly [
    string,
    () => Promise<RigEnviarLi>,
    readonly string[],
  ])[])(
    '%s ⇒ the same writes, in the same order; `simulado`',
    async (_caso, preparar, esperado) => {
      const { plano, simulado, escritas } = await simularEEnviar(await preparar());
      expect(plano).toEqual(esperado);
      expect(escritas).toEqual(esperado);
      expect(simulado).toMatchObject({ estado: E.simulado, problemas: [] });
      expect(simulado.avisos).toContainEqual(SIMULACAO);
    },
  );

  it.each([
    ['the same photos', () => comUmEnvio(), []],
    ['a POST left open whose photo landed', () => comEnvioAberto([N1, N2]), []],
    [
      'no photo in the ERP, one in the store',
      async () => montar({ fotos: [], painel: [PAINEL_1] }),
      [nota(N.semFotosNoErp, { novo: false })],
    ],
    [
      'a list refused less than 24 h ago',
      async () => {
        const rig = montar({ fotos: ['arq-1'], painel: [PAINEL_1] });
        await enviarAte(rig, ETAPA.foto);
        recusarPost(rig, 400);
        await rig.rodarTudo();
        return rig;
      },
      [nota(N.fotosRecusadas, { nomes: ['nº 1'], resultado: 'antigas-mantidas' }, ['nº 1'])],
    ],
  ] as const satisfies readonly (readonly [string, () => Promise<RigEnviarLi>, Avisos])[])(
    'NEAR-MISS: %s ⇒ no line and no dry-run note: `concluido`, with the notes the Enviar gives',
    async (_caso, preparar, notas) => {
      const r = await simularEEnviar(await preparar());
      expect(r.plano).toEqual([]);
      expect(r.escritas).toEqual([]);
      expect(r.simulado).toMatchObject({ estado: E.concluido, avisos: notas });
      expect([r.notas, r.notasDoEnvio]).toEqual([notas, notas]);
    },
  );

  it.each([
    [
      'a photo with no file beside the ones to send',
      async () =>
        montar({
          fotos: ['arq-1', 'arq-2', 'arq-3'],
          familia: { arquivos: { 'arq-2': null, [jpeg('arq-2')]: null } },
        }),
      [POSTAR(jpeg('arq-1'), 0), POSTAR(jpeg('arq-3'), 1)],
      [nota(N.fotoSemArquivo, { nomes: ['nº 2'], motivo: 'sem-arquivo' }, ['nº 2'], 'sem-arquivo')],
    ],
    [
      'an open delete phase, and no photo left in the ERP: what the second decision says',
      async () => {
        const rig = await comUmEnvio();
        semear(rig, { fase: F.apagandoAntigas, antigas: [PAINEL_1] });
        porFotosNoPainelLi(rig, ID, [PAINEL_1, N1, N2]);
        trocarFotosDoErp(rig, []);
        return rig;
      },
      [APAGAR(PAINEL_1)],
      [nota(N.semFotosNoErp, { novo: false })],
    ],
  ] as const satisfies readonly (readonly [
    string,
    () => Promise<RigEnviarLi>,
    readonly string[],
    Avisos,
  ])[])('%s ⇒ the lines AND the notes the Enviar gives', async (_caso, preparar, plano, notas) => {
    const r = await simularEEnviar(await preparar());
    expect([r.plano, r.escritas]).toEqual([plano, plano]);
    expect([r.notas, r.notasDoEnvio]).toEqual([notas, notas]);
    expect(r.simulado.avisos).toEqual([...notas, SIMULACAO]);
  });

  it('⚠️ a send of two cut after its first photo, that one gone from the store since ⇒ the photo of the panel is not listed, and it stays', async () => {
    const rig = await cortadoApos(1);
    porFotosNoPainelLi(rig, ID, [PAINEL_1]);
    const { plano, escritas } = await simularEEnviar(rig);
    expect(plano).toEqual([POSTAR(jpeg('arq-2'), 1)]);
    // Half of the list is not enough: the Enviar takes its own post back, which has no id to list.
    expect(escritas).toEqual([...plano, APAGAR(N2)]);
    expect(fotosNaLojaLi(rig, ID)).toEqual([PAINEL_1]);
  });
});

describe('the photos a dry run lists: which product, and when it lists none', () => {
  const seco = { valvula: MODO_LI.dryRun };
  const semPlano = (rig: RigEnviarLi) =>
    rig.logger.warn.mock.calls.filter(([linha]) => linha.includes('fotos-sem-plano'));

  it('a product the store does not have ⇒ the whole ERP list, from no store call, on lines with no store id', async () => {
    const fotos = ['arq-1', 'arq-2'];
    const rig = montarNova(fotos, seco);
    await enviarAte(rig, ETAPA.foto);
    expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([]);
    expect(rig.pendentes()).toBe(0);
    expect(planoDe(rig)).toEqual([POSTAR(jpeg('arq-1'), 0), POSTAR(jpeg('arq-2'), 1)]);
    expect(linhasDeFoto(rig).map((l) => l.recurso)).toEqual([null, null]);
    expect(rig.lido()).toMatchObject({ estado: E.simulado, fotos: null });
    expect(notasDeFoto(rig)).toEqual([]);
    conferir(rig);

    const criado = montarNova(fotos);
    await enviar(criado);
    expect(escritasDe(criado)).toEqual(planoDe(rig));
  });

  it('NEAR-MISS: the same with no photo in the ERP ⇒ no line, and the note a new product gets', async () => {
    const rig = montarNova([], seco);
    await enviar(rig);
    expect(linhasDeFoto(rig)).toEqual([]);
    expect(notasDeFoto(rig)).toEqual([nota(N.semFotosNoErp, { novo: true })]);
    expect(rig.lido().estado).toBe(E.simulado);
  });

  it('the main product gone from the ERP before a new one’s `foto` ⇒ `conferencia`, no line', async () => {
    const rig = montarNova(['arq-1'], seco);
    await enviarAte(rig, ETAPA.foto);
    await produtoCollection.docRef(asDb(rig.db), {}, RAIZ_ENVIAR_LI).delete();
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.conferencia });
    expect(linhasDeFoto(rig)).toEqual([]);
    conferir(rig);
  });

  it('a linked product’s lines name it', async () => {
    const rig = montar(seco);
    await enviar(rig);
    expect(linhasDeFoto(rig)).toMatchObject([
      { recurso: ID, motivo: 'valvula', mudou: true },
      { recurso: ID, motivo: 'valvula', mudou: true },
    ]);
  });

  it('its photo list does not read ⇒ ONE WARN line and no plan, never taken for no photo', async () => {
    const rig = montar(seco);
    rig.paiNaLoja().imagens = 'x';
    await enviar(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
    expect(linhasDeFoto(rig)).toEqual([]);
    const ids = { contaId: CONTA_ENVIAR_LI, produtoId: RAIZ_ENVIAR_LI };
    expect(semPlano(rig)).toEqual([[expect.any(String), ids]]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: [] });
  });

  it('the main product gone from the ERP between its edit and its photos ⇒ the same WARN line, no plan', async () => {
    const rig = montar(seco);
    await enviarAte(rig, ETAPA.corpo);
    // The first read is the edit's own.
    rig.db.antesDaProximaLeitura(`produtos/${RAIZ_ENVIAR_LI}`, () => undefined);
    rig.db.antesDaProximaLeitura(`produtos/${RAIZ_ENVIAR_LI}`, async () => {
      await produtoCollection.docRef(asDb(rig.db), {}, RAIZ_ENVIAR_LI).delete();
    });
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('passo');
    expect(semPlano(rig)).toHaveLength(1);
    expect(linhasDeFoto(rig)).toEqual([]);
  });

  it('⚠️ the valve turned to dry run before the first photo of a product THIS run created ⇒ no list either', async () => {
    const rig = montarNova(['arq-1']);
    await enviarAte(rig, ETAPA.foto);
    expect(rig.lido()).toMatchObject({ ocultos: { [RAIZ_ENVIAR_LI]: N1 }, fotos: null });
    rig.ambiente[VALVULA_ENV_LI.anuncio] = MODO_LI.dryRun;
    expect(await chamadasDe(rig, () => rig.rodarTudo())).toEqual([]);
    expect(linhasDeFoto(rig)).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.simulado, fotos: null });
    expect(rig.lido().avisos).toContainEqual(SIMULACAO);
    conferir(rig);
  });

  it('⚠️ the valve turned to dry run after the first photo ⇒ no list: the photos left are not named', async () => {
    const rig = montar({ painel: [PAINEL_1] });
    await enviarAte(rig, ETAPA.foto);
    await rig.rodarProxima();
    rig.ambiente[VALVULA_ENV_LI.anuncio] = MODO_LI.dryRun;
    expect(await chamadasDe(rig, () => rig.rodarTudo())).toEqual([]);
    expect(rig.lido().estado).toBe(E.simulado);
    expect(rig.lido().avisos).toContainEqual(SIMULACAO);
    expect(linhasDeFoto(rig)).toEqual([]);
    conferir(rig);
  });
});
