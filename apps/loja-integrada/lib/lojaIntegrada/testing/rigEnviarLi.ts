/**
 * An Enviar end to end, **for tests only** (the `fakeDb.ts` rule: nothing outside a `*.test.ts`
 * imports this) — master plan step 11. The ERP side of the family the store of `lojaAnuncioLi.ts`
 * holds: the root `prod-pai` (SKU `SKU-A`) and its variation `prod-filho-1` (`SKU-A-1`), linked for
 * `conta-1` to 500 and 501, with the values `paiNaLojaLi` and `filhoNaLojaLi` show, so an
 * Enviar over an untouched family changes nothing. Every value is invented.
 *
 * {@link montarEnviarLi} runs it over the Pausar rig (`rigStatusLi.ts`: one store, one Firestore,
 * one queue), started by the real start write.
 */
import { produtoLojaIntegradaLinkCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  type EtapaAnuncioLi,
  type FichaAnuncioLi,
  mensagemNotaAnuncioLi,
  varianteFakePath,
} from '@delfrance/schemas';

import {
  type ExecutorDePassoLi,
  PASSOS_ANUNCIO_LI,
  type TabelaDePassosLi,
} from '../anuncio/despachoAnuncio';
import { type NotaAnuncioLi, gravarInicioAnuncioLi, lerAnuncioLi } from '../anuncio/estadoAnuncio';
import { iniciarEnviarAnuncioLi } from '../anuncio/inicioEnviar';
import { ACAO_ENVIAR_LI } from '../anuncio/passosEnviar';
import { CANARIO_ENV_LI, MODO_LI, VALVULA_ENV_LI } from '../core/valvulas';
import { type DocData, type FakeDb, asDb } from './fakeDb';
import { caminhoConta, seedConta } from './fixtures';
import {
  GRADE_ANUNCIO_LI,
  ID_FILHO_ANUNCIO_LI,
  ID_PAI_ANUNCIO_LI,
  detalheFilhoDaLojaLi,
} from './lojaAnuncioLi';
import { uriProdutoLi } from './produtosLi';
import { refDeposito, seedLinkFilho, seedRegistro } from './reconcileEstoqueLi';
import { type OpcoesRigStatusLi, type RigStatusLi, montarStatusLi } from './rigStatusLi';

export const CONTA_ENVIAR_LI = 'conta-1';
export const RAIZ_ENVIAR_LI = 'prod-pai';
export const FILHO_ENVIAR_LI = 'prod-filho-1';
export const FILHO_2_ENVIAR_LI = 'prod-filho-2';
/** The store id of the second variation, when there is one. */
export const ID_FILHO_2_ENVIAR_LI = 502;
export const GRUPO_ENVIAR_LI = 'grupo-1';

/** The card that repeats the store's main product. */
export const FICHA_ENVIAR_LI: FichaAnuncioLi = {
  categorias: [1],
  marca: 1,
  destaque: false,
  usado: false,
  descricao: null,
};

/** One flow's note of a variation whose edit settled while its valve is unset (the rig's default). */
const notaFluxoFechadoLi = (fluxo: 'preco' | 'estoque'): NotaAnuncioLi => ({
  codigo: CODIGO_NOTA_ANUNCIO_LI.fluxoNaoEnviado,
  caso: `${fluxo}:desligado`,
  mensagem: mensagemNotaAnuncioLi(CODIGO_NOTA_ANUNCIO_LI.fluxoNaoEnviado, {
    fluxo,
    motivo: 'desligado',
  }),
  itens: ['SKU-A-1'],
});

/** The card's notes of the family's one variation under the rig's default: neither flow is sent. */
export const NOTAS_FLUXOS_FECHADOS_LI = [
  notaFluxoFechadoLi('preco'),
  notaFluxoFechadoLi('estoque'),
];

/** The token of every invented address: it must reach no line, note, fact or field. */
export const TOKEN_DA_FOTO_LI = 'SEGREDO-1';

/** The download address of one invented file. */
export const enderecoDaFotoLi = (arquivoId: string): string =>
  `https://fotos.invalid/${arquivoId}?alt=media&token=${TOKEN_DA_FOTO_LI}`;

/** One stored ERP photo: the file `arquivoId` and its JPEG copy, `<arquivoId>_jpeg`. */
export const fotoErpLi = (arquivoId: string, over: DocData = {}): DocData => ({
  arquivoOuterRef: `documents/arquivos/${arquivoId}`,
  arquivoJpegOuterRef: `documents/arquivos/${arquivoId}_jpeg`,
  variantePath: null,
  ...over,
});

export interface OpcoesFamiliaEnviarLi {
  /** Over the root's document. */
  readonly raiz?: DocData;
  /** Over the variation's document. */
  readonly filho?: DocData;
  /** The root's own description; `null`: no extra document. */
  readonly descricao?: string | null;
  /** A second variation (`SKU-A-2`, linked to 502), over its document; absent: none. */
  readonly segundoFilho?: DocData;
  /** A second grupo, `grupo-2`: grade 8947, its option 3 standing for `var-x`. */
  readonly segundoGrupo?: boolean;
  /**
   * The photos of each produto and of the size chart the root names (`tabMedi/tab-1`, there only
   * with this list), by file id: each file a PNG with its JPEG copy ({@link fotoErpLi}).
   */
  readonly fotos?: {
    readonly raiz?: readonly string[];
    readonly filho?: readonly string[];
    readonly segundoFilho?: readonly string[];
    readonly tabela?: readonly string[];
  };
  /** Over those files' documents, by id; `null`: no such document. */
  readonly arquivos?: Readonly<Record<string, DocData | null>>;
  /**
   * The family is not in the store yet: no link documents, no anchor field, and the store holds
   * none of its products.
   */
  readonly semVinculos?: true;
}

/** The files of every photo list, and the size chart when it has one. */
function seedFotosEnviarLi(db: FakeDb, o: OpcoesFamiliaEnviarLi): void {
  const arquivos: Record<string, DocData | null> = {};
  for (const id of Object.values(o.fotos ?? {}).flat()) {
    arquivos[id] = { url: enderecoDaFotoLi(id), contentType: 'image/png' };
    arquivos[`${id}_jpeg`] = { url: enderecoDaFotoLi(`${id}_jpeg`), contentType: 'image/jpeg' };
  }
  for (const [id, over] of Object.entries(o.arquivos ?? {})) {
    arquivos[id] = over === null ? null : { ...arquivos[id], ...over };
  }
  for (const [id, dados] of Object.entries(arquivos)) {
    if (dados !== null) db.seed(`arquivos/${id}`, dados);
  }
  if (o.fotos?.tabela !== undefined) {
    db.seed('tabMedi/tab-1', {
      nome: 'Camisas',
      descricao: null,
      fotos: o.fotos.tabela.map((id) => fotoErpLi(id)),
    });
  }
}

const fotosDoErp = (ids: readonly string[] | undefined): DocData =>
  ids === undefined ? {} : { fotos: ids.map((id) => fotoErpLi(id)) };

/** The ERP family, its links, its grupo, its photos and the root's description. */
export function seedFamiliaEnviarLi(db: FakeDb, o: OpcoesFamiliaEnviarLi = {}): void {
  const vinculos = o.semVinculos !== true;
  const ancora = vinculos ? { integracoesComProduto: [CONTA_ENVIAR_LI] } : {};
  seedConta(db, CONTA_ENVIAR_LI);
  seedFotosEnviarLi(db, o);
  db.seed(`produtos/${RAIZ_ENVIAR_LI}`, {
    sku: 'SKU-A',
    nome: 'Produto 500',
    paiId: null,
    pesoBrutoKg: 0.2,
    alturaCm: 10,
    larguraCm: 12,
    profundidadeCm: 14,
    ...fotosDoErp(o.fotos?.raiz),
    ...(o.fotos?.tabela === undefined ? {} : { tabelaDeMedidasModaUid: 'tabMedi/tab-1' }),
    ...o.raiz,
  });
  db.seed(`produtos/${FILHO_ENVIAR_LI}`, {
    sku: 'SKU-A-1',
    nome: 'Produto 501',
    paiId: RAIZ_ENVIAR_LI,
    ordem: 1,
    variacoesUid: [varianteFakePath(GRUPO_ENVIAR_LI, 'var-1')],
    ...ancora,
    ...fotosDoErp(o.fotos?.filho),
    ...o.filho,
  });
  if (vinculos) {
    seedLinkFilho(db, RAIZ_ENVIAR_LI, 'link-500', CONTA_ENVIAR_LI, ID_PAI_ANUNCIO_LI, {
      paiProdutoIntegradaId: null,
    });
    seedLinkFilho(db, FILHO_ENVIAR_LI, 'link-501', CONTA_ENVIAR_LI, ID_FILHO_ANUNCIO_LI, {
      paiProdutoIntegradaId: ID_PAI_ANUNCIO_LI,
    });
  }
  const dois = o.segundoFilho !== undefined;
  if (dois) {
    db.seed(`produtos/${FILHO_2_ENVIAR_LI}`, {
      sku: 'SKU-A-2',
      nome: 'Produto 502',
      paiId: RAIZ_ENVIAR_LI,
      ordem: 2,
      variacoesUid: [varianteFakePath(GRUPO_ENVIAR_LI, 'var-2')],
      ...ancora,
      ...fotosDoErp(o.fotos?.segundoFilho),
      ...o.segundoFilho,
    });
    if (vinculos) {
      seedLinkFilho(db, FILHO_2_ENVIAR_LI, 'link-502', CONTA_ENVIAR_LI, ID_FILHO_2_ENVIAR_LI, {
        paiProdutoIntegradaId: ID_PAI_ANUNCIO_LI,
      });
    }
  }
  const opcao = (id: number, variacao: string) => ({
    li_option_id: id,
    li_option_name: null,
    arakene_variation_id: [variacao],
  });
  db.seed(`grupoDeVariacoes/${GRUPO_ENVIAR_LI}`, {
    nome: 'Cor',
    variacoes: [{ id: 'var-1', nome: 'Azul' }, ...(dois ? [{ id: 'var-2', nome: 'Verde' }] : [])],
    linksVariacoesli: [
      {
        name: null,
        grade_id: GRADE_ANUNCIO_LI,
        integracaoLiId: CONTA_ENVIAR_LI,
        variationOptions: [
          opcao(ID_FILHO_ANUNCIO_LI, 'var-1'),
          ...(dois ? [opcao(ID_FILHO_2_ENVIAR_LI, 'var-2')] : []),
        ],
      },
    ],
  });
  if (o.segundoGrupo === true) {
    db.seed('grupoDeVariacoes/grupo-2', {
      nome: 'Tamanho',
      variacoes: [{ id: 'var-x', nome: 'P' }],
      linksVariacoesli: [
        {
          name: null,
          grade_id: 8947,
          integracaoLiId: CONTA_ENVIAR_LI,
          variationOptions: [opcao(3, 'var-x')],
        },
      ],
    });
  }
  const descricao = o.descricao === undefined ? '<p>texto</p>' : o.descricao;
  if (descricao !== null) {
    db.seed(`produtos/${RAIZ_ENVIAR_LI}/extraData/singleton`, { descricao });
  }
}

/** A photo step that does nothing, for a suite about the other steps. */
const SEM_FOTOS: ExecutorDePassoLi = {
  executar: () =>
    Promise.resolve({
      kind: 'feito',
      fatos: [],
      decisoes: {},
      notas: [],
      estagioTerminado: true,
    }),
};

/** The production table, with every photo step answering `feito` and reading nothing. */
export const PASSOS_COM_FOTOS_LI: TabelaDePassosLi = {
  ...PASSOS_ANUNCIO_LI,
  [ACAO_ANUNCIO_LI.enviar]: {
    ...ACAO_ENVIAR_LI,
    passos: {
      ...ACAO_ENVIAR_LI.passos,
      [ETAPA_ANUNCIO_LI.foto]: SEM_FOTOS,
      [ETAPA_ANUNCIO_LI.conferirFotos]: SEM_FOTOS,
      [ETAPA_ANUNCIO_LI.apagarFoto]: SEM_FOTOS,
    },
  },
};

/**
 * The production table without the publish steps of a variation (`preco`, `estoque`, `mostrar`): a
 * run stops at the first new variation's price, so a suite can pin the create stage alone.
 */
export const PASSOS_SO_CRIACAO_LI: TabelaDePassosLi = (() => {
  const {
    [ETAPA_ANUNCIO_LI.preco]: _preco,
    [ETAPA_ANUNCIO_LI.estoque]: _estoque,
    [ETAPA_ANUNCIO_LI.mostrar]: _mostrar,
    ...passos
  } = ACAO_ENVIAR_LI.passos;
  return { ...PASSOS_ANUNCIO_LI, [ACAO_ANUNCIO_LI.enviar]: { ...ACAO_ENVIAR_LI, passos } };
})();

export interface OpcoesRigEnviarLi extends OpcoesRigStatusLi {
  readonly familia?: OpcoesFamiliaEnviarLi;
  /**
   * `abertas`: the price and stock valves `on` for every target, the conta with a normal tabela
   * and a depósito, and each variation with one stock record there.
   */
  readonly filas?: 'abertas';
}

/** The conta's normal tabela and depósito under `filas: 'abertas'`. */
const TABELA_ENVIAR_LI = 'tab-1';
export const DEPOSITO_ENVIAR_LI = 'dep-1';

const FILAS_ABERTAS_LI: Readonly<Record<string, string>> = {
  [VALVULA_ENV_LI.preco]: MODO_LI.on,
  [CANARIO_ENV_LI.preco]: '*',
  [VALVULA_ENV_LI.estoque]: MODO_LI.on,
  [CANARIO_ENV_LI.estoque]: '*',
};

/** The conta's tabela and depósito, and a stock record of each variation the family seeded. */
function abrirFilasEnviarLi(db: FakeDb, familia: OpcoesFamiliaEnviarLi | undefined): void {
  db.seed(caminhoConta(CONTA_ENVIAR_LI), {
    ...db.ler(caminhoConta(CONTA_ENVIAR_LI)),
    tabelaNormalOuterRef: `documents/listaDePrecos/${TABELA_ENVIAR_LI}`,
    depositoOuterRef: refDeposito(DEPOSITO_ENVIAR_LI),
  });
  seedRegistro(db, FILHO_ENVIAR_LI, DEPOSITO_ENVIAR_LI, 3);
  if (familia?.segundoFilho !== undefined)
    seedRegistro(db, FILHO_2_ENVIAR_LI, DEPOSITO_ENVIAR_LI, 3);
}

/** The ERP produto behind each store id of the family. */
const ERP_DO_ID: Readonly<Record<number, string>> = {
  [ID_PAI_ANUNCIO_LI]: RAIZ_ENVIAR_LI,
  [ID_FILHO_ANUNCIO_LI]: FILHO_ENVIAR_LI,
  [ID_FILHO_2_ENVIAR_LI]: FILHO_2_ENVIAR_LI,
};

/** The Pausar rig with the ERP family of this module; `passos` default: the production table. */
export function montarEnviarLi(o: OpcoesRigEnviarLi = {}) {
  const abertas = o.filas === 'abertas';
  const semVinculos = o.familia?.semVinculos === true;
  const rig = montarStatusLi({
    ...o,
    ...(abertas ? { ambiente: { ...FILAS_ABERTAS_LI, ...o.ambiente } } : {}),
    ...(semVinculos ? { semFamiliaNaLoja: true } : {}),
  });
  seedFamiliaEnviarLi(rig.db, o.familia);
  if (abertas) abrirFilasEnviarLi(rig.db, o.familia);
  if (o.familia?.segundoFilho !== undefined && !semVinculos) {
    const pai = rig.paiNaLoja();
    const filhos = Array.isArray(pai.filhos) ? pai.filhos : [];
    pai.filhos = [...filhos, uriProdutoLi(ID_FILHO_2_ENVIAR_LI)];
    rig.p.estado.produtos.set(
      ID_FILHO_2_ENVIAR_LI,
      detalheFilhoDaLojaLi(ID_FILHO_2_ENVIAR_LI, ID_PAI_ANUNCIO_LI, {
        sku: 'SKU-A-2',
        marca: '/api/v1/marca/1',
      }),
    );
  }
  let execucoes = 0;

  /** A click on Enviar: the start write, then the first task. */
  async function iniciarEnviar(
    c: {
      readonly ficha?: FichaAnuncioLi;
      readonly baixarPreco?: boolean;
      readonly mostrar?: boolean;
    } = {},
  ): Promise<string> {
    const db = asDb(rig.db);
    const alvo = { contaId: CONTA_ENVIAR_LI, produtoId: RAIZ_ENVIAR_LI };
    const execucao = `exec-enviar-${String(++execucoes)}`;
    const agoraMs = rig.relogio.agoraMs;
    const g = await gravarInicioAnuncioLi(
      db,
      alvo,
      await lerAnuncioLi(db, CONTA_ENVIAR_LI, RAIZ_ENVIAR_LI),
      {
        acao: ACAO_ANUNCIO_LI.enviar,
        execucao,
        agoraMs,
        ficha: c.ficha ?? FICHA_ENVIAR_LI,
        fichaEm: agoraMs,
        opcoes: { mostrar: c.mostrar ?? false, baixarPreco: c.baixarPreco ?? false },
        ausenciaConfirmada: null,
      },
    );
    if (g.kind !== 'gravado') throw new Error('rigEnviarLi: o início perdeu');
    await rig.agendador.enfileirar({ tipo: 'anuncio', ...alvo, execucao, seq: 0 }, { atrasoS: 0 });
    return execucao;
  }

  let cliques = 0;

  /** A click on Enviar through the start core; `fichaVistaEm` default: the card never saved. */
  const clicarEnviar = (
    c: {
      readonly ficha?: FichaAnuncioLi;
      readonly fichaVistaEm?: number | null;
      readonly opcoes?: { readonly mostrar: boolean; readonly baixarPreco: boolean };
      readonly ausenciaConfirmada?: string | null;
      readonly produtoId?: string;
    } = {},
  ) =>
    iniciarEnviarAnuncioLi(
      asDb(rig.db),
      {
        contaId: CONTA_ENVIAR_LI,
        produtoId: c.produtoId ?? RAIZ_ENVIAR_LI,
        ficha: c.ficha ?? FICHA_ENVIAR_LI,
        fichaVistaEm: c.fichaVistaEm ?? null,
        opcoes: c.opcoes ?? { mostrar: false, baixarPreco: false },
        ausenciaConfirmada: c.ausenciaConfirmada ?? null,
      },
      {
        agoraMs: () => rig.relogio.agoraMs,
        novoId: () => `exec-clique-${String(++cliques)}`,
        agendador: rig.agendador,
        ambiente: rig.ambiente,
      },
    );

  /** Each PUT: its store id and body. */
  const putsPorId = () =>
    rig.registroDosPuts.map((put) => ({
      id: Number(/\d+$/.exec(put.caminho)?.[0]),
      corpo: put.corpo,
    }));

  /**
   * What every photo write keeps. A POST: only in `foto`, on the main product the record names, for
   * the file its open POST names. A DELETE: only of a photo, in `foto` or `apagar-foto`, and while
   * the main product is held hidden only a photo a POST of this test made (the store's new ids start
   * at {@link ID_NOVO_ENVIAR_LI}). Each while an Enviar runs, one per dispatch, and never beside a
   * PUT. At the end, with no open POST, the record knows every photo a POST of this test left on that
   * product: no copy of a photo is ever unknown.
   */
  function invariantesFotos(): readonly string[] {
    const quebras: string[] = [];
    const despachos = new Set(rig.registroDosPuts.map((put) => put.despacho));
    for (const [n, foto] of rig.registroDasFotos.entries()) {
      const onde = `foto ${String(n + 1)}`;
      const { metodo, caminho, corpo, doc } = foto;
      const etapa = (doc.passo as DocData | null | undefined)?.etapa;
      const registro = doc.fotos as DocData | null | undefined;
      const ocultos = (doc.ocultos ?? {}) as DocData;
      if (doc.acao !== ACAO_ANUNCIO_LI.enviar || doc.estado !== 'executando') {
        quebras.push(`${onde}: ${metodo} sem um Enviar em execução`);
      }
      if (despachos.has(foto.despacho)) quebras.push(`${onde}: outra escrita no mesmo despacho`);
      despachos.add(foto.despacho);
      if (metodo === 'POST') {
        const aberto = (registro?.emEnvio as DocData | null | undefined)?.arquivoId;
        if (etapa !== ETAPA_ANUNCIO_LI.foto) quebras.push(`${onde}: POST em ${String(etapa)}`);
        if (aberto === undefined || aberto !== arquivoDoEnderecoLi(corpo?.imagem_url)) {
          quebras.push(`${onde}: POST sem a reserva deste arquivo`);
        }
        if (corpo?.produto !== uriProdutoLi(Number(registro?.idLi))) {
          quebras.push(`${onde}: POST em ${String(corpo?.produto)}`);
        }
        continue;
      }
      const id = Number(/^\/v1\/produto_imagem\/(\d+)$/.exec(caminho)?.[1]);
      if (Number.isNaN(id)) quebras.push(`${onde}: DELETE ${caminho}`);
      if (etapa !== ETAPA_ANUNCIO_LI.foto && etapa !== ETAPA_ANUNCIO_LI.apagarFoto) {
        quebras.push(`${onde}: DELETE em ${String(etapa)}`);
      }
      if (Object.hasOwn(ocultos, RAIZ_ENVIAR_LI) && id < ID_NOVO_ENVIAR_LI) {
        quebras.push(`${onde}: apagou a foto ${String(id)}, que não é nossa`);
      }
    }
    const fim = rig.db.ler(rig.caminhos.doc)?.fotos as DocData | null | undefined;
    if (fim == null || fim.emEnvio !== null) return quebras;
    const nossas = [fim.novas, fim.naLoja].flatMap((l) => (l as DocData[]).map((f) => f.idLi));
    for (const id of fotosNaLojaLi(rig, Number(fim.idLi))) {
      if (id >= ID_NOVO_ENVIAR_LI && !nossas.includes(id)) {
        quebras.push(`a foto ${String(id)} é nossa e o registro não sabe`);
      }
    }
    return quebras;
  }

  /** A request that is neither one of `verbos` nor a recorded photo write. */
  function outrasRequisicoes(verbos: readonly string[]): string[] {
    const fotos = new Set(rig.registroDasFotos.map((f) => `${f.metodo} ${f.caminho}`));
    return rig.p.requisicoes
      .filter((r) => !verbos.includes(r.metodo))
      .map((r) => `${r.metodo} ${r.caminho}`)
      .filter((r) => !fotos.has(r));
  }

  /**
   * What every edit keeps (an Enviar's PUTs): one PUT per dispatch at most, each after a reservation
   * of that dispatch for that very product, while the job runs; no photos in a body; no main
   * product's `ativo` changed; no categories in a variation's body. And {@link invariantesFotos}.
   */
  function invariantesEnviar(): readonly string[] {
    const quebras: string[] = [];
    const porDespacho = new Map<string | null, number>();
    for (const [n, put] of rig.registroDosPuts.entries()) {
      if (put.acao !== ACAO_ANUNCIO_LI.enviar) continue;
      const onde = `PUT ${String(n + 1)}`;
      const id = Number(/^\/v1\/produto\/(\d+)$/.exec(put.caminho)?.[1]);
      const erp = ERP_DO_ID[id];
      porDespacho.set(put.despacho, (porDespacho.get(put.despacho) ?? 0) + 1);
      if (erp === undefined) {
        quebras.push(`${onde}: ${put.caminho}`);
        continue;
      }
      const reserva = put.emEscrita[erp];
      if (reserva?.idLi !== id || reserva.despacho !== put.despacho) {
        quebras.push(`${onde}: sem a reserva deste despacho`);
      }
      if (put.estado !== 'executando') quebras.push(`${onde}: o trabalho já tinha acabado`);
      if (Object.hasOwn(put.corpo, 'imagens')) quebras.push(`${onde}: mandou fotos`);
      if (id === ID_PAI_ANUNCIO_LI && put.corpo.ativo !== put.ativoNaLoja) {
        quebras.push(`${onde}: mudou o ativo do produto principal`);
      }
      if (id !== ID_PAI_ANUNCIO_LI && (put.corpo.categorias ?? null) !== null) {
        quebras.push(`${onde}: uma variação com categorias`);
      }
    }
    for (const [despacho, n] of porDespacho) {
      if (n > 1) quebras.push(`${String(despacho)}: ${String(n)} PUTs`);
    }
    return [...quebras, ...invariantesFotos(), ...outrasRequisicoes(['GET', 'PUT'])];
  }

  /**
   * What every recorded price and stock task keeps: it names a variation of the family, never the
   * root; the price's origin is `manual`, the stock's `publicacao`, both generation 0, and never for
   * a variation the task's run created (a POST for it in that run) or the job holds hidden (an
   * `ocultos` entry naming the store id its link names); no two recorded tasks share a name. A
   * direct run's follow-up (`deriva`): generation 1, a price one with `baixar`, only for a variation
   * a direct run of that flow wrote, and at most one price follow-up per variation.
   */
  function invariantesFilas(): readonly string[] {
    const quebras: string[] = [];
    const variacoes = new Set([FILHO_ENVIAR_LI, FILHO_2_ENVIAR_LI]);
    const erp = erpDosIdsLi();
    const diretos = new Set(
      rig.registroDosPuts.flatMap((put) => {
        const m = /^\/v1\/produto_(preco|estoque)\/(\d+)$/.exec(put.caminho);
        return m === null
          ? []
          : [`${m[1] === 'preco' ? 'preço' : 'estoque'} ${String(erp.get(Number(m[2])))}`];
      }),
    );
    const criados = new Set(
      rig.registroDosPosts.map(
        (post) => `${String(post.execucao)} ${String(post.intencao?.produtoId)}`,
      ),
    );
    const ocultos = (rig.db.ler(rig.caminhos.doc)?.ocultos ?? {}) as DocData;
    const nomes = new Set<string>();
    const derivas = new Map<unknown, number>();
    const conferir = (
      fluxo: string,
      c: {
        readonly id: string;
        readonly payload: Record<string, unknown>;
        readonly execucao: unknown;
      },
      origem: string,
    ) => {
      const { id, payload: t } = c;
      if (typeof t.produtoId !== 'string' || !variacoes.has(t.produtoId)) {
        quebras.push(`${fluxo}: ${String(t.produtoId)}`);
      }
      if (t.origem === 'deriva') {
        if (t.geracao !== 1) quebras.push(`${fluxo}: deriva de geração ${String(t.geracao)}`);
        if (fluxo === 'preço' && t.baixar !== true) quebras.push(`${fluxo}: deriva sem baixar`);
        if (!diretos.has(`${fluxo} ${String(t.produtoId)}`)) {
          quebras.push(`${fluxo}: deriva sem envio direto de ${String(t.produtoId)}`);
        }
        if (fluxo === 'preço') derivas.set(t.produtoId, (derivas.get(t.produtoId) ?? 0) + 1);
      } else {
        if (t.origem !== origem) quebras.push(`${fluxo}: origem ${String(t.origem)}`);
        if (t.geracao !== 0) quebras.push(`${fluxo}: geração ${String(t.geracao)}`);
        const p = String(t.produtoId);
        const oculto = Object.hasOwn(ocultos, p) && erp.get(Number(ocultos[p])) === p;
        if (criados.has(`${String(c.execucao)} ${p}`) || oculto) {
          quebras.push(`${fluxo}: ${p} criado ou oculto`);
        }
      }
      if (nomes.has(id)) quebras.push(`${fluxo}: ${id} repetido`);
      nomes.add(id);
    };
    for (const c of rig.filaPreco.chamadas) conferir('preço', c, 'manual');
    for (const c of rig.filaEstoque.chamadas) conferir('estoque', c, 'publicacao');
    for (const [produtoId, n] of derivas) {
      if (n > 1) quebras.push(`preço: ${String(n)} derivas de ${String(produtoId)}`);
    }
    return quebras;
  }

  /** The ERP produto behind each store id, as the link documents say now (created ids too). */
  function erpDosIdsLi(): Map<number, string> {
    const erp = new Map<number, string>();
    for (const produtoId of rig.db.idsEm('produtos')) {
      const links = `produtos/${produtoId}/produtolojaintegrada`;
      for (const linkId of rig.db.idsEm(links)) {
        const id = rig.db.ler(`${links}/${linkId}`)?.id;
        if (typeof id === 'number') erp.set(id, produtoId);
      }
    }
    return erp;
  }

  /**
   * What every publish keeps. A POST: at most one per SKU in a run, each under an intent of its own
   * dispatch naming that SKU while the job runs, hidden, with no photos, a variation's with no
   * categories. A PUT of an Enviar: to a product, under a fingerprint of its dispatch for that very
   * product (the ids the links name now, created ones included), while the job runs, with no photos,
   * a variation's with no categories; the main product's `ativo` changed only by `mostrar-pai`, a
   * variation's only by `mostrar`. A direct run's price or stock PUT (`/v1/produto_preco/{id}`,
   * `/v1/produto_estoque/{id}`): only in that step, for that step's member, never with `ativo`, and
   * no fingerprint. One PUT per dispatch. {@link invariantesFotos}. Nothing else but reads.
   */
  function invariantesPublicacao(): readonly string[] {
    const quebras: string[] = [];
    const porSku = new Map<string, number>();
    for (const [n, post] of rig.registroDosPosts.entries()) {
      const onde = `POST ${String(n + 1)}`;
      if (post.caminho !== '/v1/produto') {
        quebras.push(`${onde}: ${post.caminho}`);
        continue;
      }
      const { corpo, intencao } = post;
      // The run that sent it is its intent's: a Pausar may own the job by the time the POST leaves
      // (the same window an edit's PUT has after its reservation).
      const chave = `${String(intencao?.execucao ?? post.execucao)} ${String(corpo.sku)}`;
      porSku.set(chave, (porSku.get(chave) ?? 0) + 1);
      if (intencao === null || intencao.sku !== corpo.sku || intencao.despacho !== post.despacho) {
        quebras.push(`${onde}: sem a intenção deste despacho`);
      }
      if (post.estado !== 'executando') quebras.push(`${onde}: o trabalho já tinha acabado`);
      if (corpo.ativo !== false) quebras.push(`${onde}: ativo ${String(corpo.ativo)}`);
      if (Object.hasOwn(corpo, 'imagens')) quebras.push(`${onde}: mandou fotos`);
      if (corpo.tipo === 'atributo_opcao' && corpo.categorias !== null) {
        quebras.push(`${onde}: uma variação com categorias`);
      }
    }
    for (const [chave, n] of porSku) {
      if (n > 1) quebras.push(`${chave}: ${String(n)} POSTs`);
    }
    const erp = erpDosIdsLi();
    const porDespacho = new Map<string | null, number>();
    for (const [n, put] of rig.registroDosPuts.entries()) {
      if (put.acao !== ACAO_ANUNCIO_LI.enviar) continue;
      porDespacho.set(put.despacho, (porDespacho.get(put.despacho) ?? 0) + 1);
      const onde = `PUT ${String(n + 1)}`;
      const m = /^\/v1\/produto\/(\d+)$/.exec(put.caminho);
      const direto = /^\/v1\/produto_(preco|estoque)\/(\d+)$/.exec(put.caminho);
      const id = Number(m?.[1] ?? direto?.[2]);
      const produtoId = erp.get(id);
      if (direto !== null) {
        const etapa = direto[1] === 'preco' ? ETAPA_ANUNCIO_LI.preco : ETAPA_ANUNCIO_LI.estoque;
        if (put.etapa !== etapa || produtoId === undefined || put.membro !== produtoId) {
          quebras.push(`${onde}: ${put.caminho}`);
          continue;
        }
        if (Object.hasOwn(put.corpo, 'ativo')) quebras.push(`${onde}: mandou o ativo`);
      } else if (m === null) {
        quebras.push(`${onde}: ${put.caminho}`);
        continue;
      } else {
        const reserva = produtoId === undefined ? undefined : put.emEscrita[produtoId];
        if (reserva?.idLi !== id || reserva.despacho !== put.despacho) {
          quebras.push(`${onde}: sem a reserva deste despacho`);
        }
      }
      if (put.estado !== 'executando') quebras.push(`${onde}: o trabalho já tinha acabado`);
      if (Object.hasOwn(put.corpo, 'imagens')) quebras.push(`${onde}: mandou fotos`);
      if (produtoId !== RAIZ_ENVIAR_LI && (put.corpo.categorias ?? null) !== null) {
        quebras.push(`${onde}: uma variação com categorias`);
      }
      if (m !== null && put.corpo.ativo !== put.ativoNaLoja) {
        const pode =
          produtoId === RAIZ_ENVIAR_LI ? ETAPA_ANUNCIO_LI.mostrarPai : ETAPA_ANUNCIO_LI.mostrar;
        if (put.etapa !== pode) quebras.push(`${onde}: mudou o ativo em ${String(put.etapa)}`);
      }
    }
    for (const [despacho, n] of porDespacho) {
      if (n > 1) quebras.push(`${String(despacho)}: ${String(n)} PUTs`);
    }
    return [...quebras, ...invariantesFotos(), ...outrasRequisicoes(['GET', 'PUT', 'POST'])];
  }

  return {
    ...rig,
    iniciarEnviar,
    clicarEnviar,
    putsPorId,
    invariantesEnviar,
    invariantesFilas,
    invariantesPublicacao,
    invariantesFotos,
  };
}

export type RigEnviarLi = ReturnType<typeof montarEnviarLi>;

/** The file an invented address names. */
const arquivoDoEnderecoLi = (url: unknown): string | null =>
  typeof url === 'string' ? (/^https:\/\/fotos\.invalid\/([^?]+)\?/.exec(url)?.[1] ?? null) : null;

/** The photo ids the store lists on `idLi`, in its order. */
export function fotosNaLojaLi(rig: Pick<RigStatusLi, 'p'>, idLi: number): number[] {
  const imagens = rig.p.estado.produtos.get(idLi)?.imagens;
  return (Array.isArray(imagens) ? (imagens as DocData[]) : []).map((f) => Number(f.id));
}

/** Photos a person put on `idLi` in the store's panel, the first one the main; ids below ours. */
export function porFotosNoPainelLi(
  rig: Pick<RigStatusLi, 'p'>,
  idLi: number,
  ids: readonly number[],
): void {
  const detalhe = rig.p.estado.produtos.get(idLi);
  if (detalhe === undefined) throw new Error(`rigEnviarLi: o produto ${String(idLi)} não existe`);
  detalhe.imagens = ids.map((id, i) => ({ id, posicao: String(i), principal: i === 0 }));
}

/** Each photo POST, with its file in place of its address. */
export const fotosPostadasLi = (rig: Pick<RigStatusLi, 'registroDasFotos'>) =>
  rig.registroDasFotos
    .filter((f) => f.metodo === 'POST')
    .map(({ corpo }) => ({
      arquivo: arquivoDoEnderecoLi(corpo?.imagem_url),
      mime: corpo?.mime,
      principal: corpo?.principal,
      posicao: corpo?.posicao,
    }));

/** The photo ids of each DELETE. */
export const fotosApagadasLi = (rig: Pick<RigStatusLi, 'registroDasFotos'>): number[] =>
  rig.registroDasFotos
    .filter((f) => f.metodo === 'DELETE')
    .map((f) => Number(/\d+$/.exec(f.caminho)?.[0]));

/** The main product's price in the queues' tabela, taken by every variation. */
export const PRECO_DA_RAIZ_ENVIAR_LI = {
  precos: { [TABELA_ENVIAR_LI]: { valor: 50 } },
  propagatePriceToChildren: true,
};

/** The store id the store gives the first product it creates. */
export const ID_NOVO_ENVIAR_LI = 70_001;

/**
 * The store's family (500 with 501) and `prod-filho-2` new beside it: no link, not in the store, the
 * main product not listing it. The queues open, the main product priced for every variation, every
 * step of the production table with the photo steps `feito` ({@link PASSOS_COM_FOTOS_LI}). `o` over
 * that.
 */
export async function montarComFilhoNovoLi(o: OpcoesRigEnviarLi = {}): Promise<RigEnviarLi> {
  const rig = montarEnviarLi({
    passos: PASSOS_COM_FOTOS_LI,
    ...o,
    filas: 'abertas',
    familia: {
      segundoFilho: {},
      ...o.familia,
      raiz: { ...PRECO_DA_RAIZ_ENVIAR_LI, ...o.familia?.raiz },
    },
  });
  await produtoLojaIntegradaLinkCollection
    .docRef(asDb(rig.db), { produtoId: FILHO_2_ENVIAR_LI }, 'link-502')
    .delete();
  rig.p.estado.produtos.delete(ID_FILHO_2_ENVIAR_LI);
  const pai = rig.paiNaLoja();
  const filhos = Array.isArray(pai.filhos) ? pai.filhos : [];
  pai.filhos = filhos.filter((u) => u !== uriProdutoLi(ID_FILHO_2_ENVIAR_LI));
  return rig;
}

/** Run until the job waits at `produtoId`'s `etapa`, its task not yet run. */
export async function ateOPassoLi(
  rig: RigEnviarLi,
  produtoId: string,
  etapa: EtapaAnuncioLi,
): Promise<void> {
  const esperando = () => {
    const d = rig.lido();
    return d.passo?.produtoId === produtoId && d.passo.etapa === etapa && d.seq > 0;
  };
  for (let n = 0; !esperando(); n++) {
    if (rig.pendentes() === 0) throw new Error(`a fila acabou antes de ${etapa} de ${produtoId}`);
    if (n >= 60) throw new Error(`despachos demais antes de ${etapa} de ${produtoId}`);
    await rig.rodarProxima();
  }
}
