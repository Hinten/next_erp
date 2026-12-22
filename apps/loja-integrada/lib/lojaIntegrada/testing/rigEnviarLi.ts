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
import {
  ACAO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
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
import { type OpcoesRigStatusLi, montarStatusLi } from './rigStatusLi';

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
   * The family is not in the store yet: no link documents, no anchor field, and the store holds
   * none of its products.
   */
  readonly semVinculos?: true;
}

/** The ERP family, its links, its grupo and the root's description. */
export function seedFamiliaEnviarLi(db: FakeDb, o: OpcoesFamiliaEnviarLi = {}): void {
  const vinculos = o.semVinculos !== true;
  const ancora = vinculos ? { integracoesComProduto: [CONTA_ENVIAR_LI] } : {};
  seedConta(db, CONTA_ENVIAR_LI);
  db.seed(`produtos/${RAIZ_ENVIAR_LI}`, {
    sku: 'SKU-A',
    nome: 'Produto 500',
    paiId: null,
    pesoBrutoKg: 0.2,
    alturaCm: 10,
    larguraCm: 12,
    profundidadeCm: 14,
    ...o.raiz,
  });
  db.seed(`produtos/${FILHO_ENVIAR_LI}`, {
    sku: 'SKU-A-1',
    nome: 'Produto 501',
    paiId: RAIZ_ENVIAR_LI,
    ordem: 1,
    variacoesUid: [varianteFakePath(GRUPO_ENVIAR_LI, 'var-1')],
    ...ancora,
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

/** A photo step that has nothing to do: the production table has no executor for it. */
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

/** The production table, with the photo steps answering `feito`, so an Enviar reaches its end. */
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
    c: { readonly ficha?: FichaAnuncioLi; readonly baixarPreco?: boolean } = {},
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
        opcoes: { mostrar: false, baixarPreco: c.baixarPreco ?? false },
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
   * What every edit keeps (an Enviar's PUTs): one PUT per dispatch at most, each after a reservation
   * of that dispatch for that very product, while the job runs; no photos in a body; no main
   * product's `ativo` changed; no categories in a variation's body.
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
    const outras = rig.p.requisicoes.filter((r) => r.metodo !== 'GET' && r.metodo !== 'PUT');
    for (const r of outras) quebras.push(`${r.metodo} ${r.caminho}`);
    return quebras;
  }

  /**
   * What every recorded price and stock task keeps: it names a variation of the family, never the
   * root; the price's origin is `manual`, the stock's `publicacao`, both generation 0; no two
   * recorded tasks share a name.
   */
  function invariantesFilas(): readonly string[] {
    const quebras: string[] = [];
    const variacoes = new Set([FILHO_ENVIAR_LI, FILHO_2_ENVIAR_LI]);
    const nomes = new Set<string>();
    const conferir = (fluxo: string, id: string, t: Record<string, unknown>, origem: string) => {
      if (typeof t.produtoId !== 'string' || !variacoes.has(t.produtoId)) {
        quebras.push(`${fluxo}: ${String(t.produtoId)}`);
      }
      if (t.origem !== origem) quebras.push(`${fluxo}: origem ${String(t.origem)}`);
      if (t.geracao !== 0) quebras.push(`${fluxo}: geração ${String(t.geracao)}`);
      if (nomes.has(id)) quebras.push(`${fluxo}: ${id} repetido`);
      nomes.add(id);
    };
    for (const c of rig.filaPreco.chamadas) conferir('preço', c.id, c.payload, 'manual');
    for (const c of rig.filaEstoque.chamadas) conferir('estoque', c.id, c.payload, 'publicacao');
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
   * variation's only by `mostrar`. One PUT per dispatch. Nothing but GET, PUT and POST.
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
      if (m === null) {
        quebras.push(`${onde}: ${put.caminho}`);
        continue;
      }
      const id = Number(m[1]);
      const produtoId = erp.get(id);
      const reserva = produtoId === undefined ? undefined : put.emEscrita[produtoId];
      if (reserva?.idLi !== id || reserva.despacho !== put.despacho) {
        quebras.push(`${onde}: sem a reserva deste despacho`);
      }
      if (put.estado !== 'executando') quebras.push(`${onde}: o trabalho já tinha acabado`);
      if (Object.hasOwn(put.corpo, 'imagens')) quebras.push(`${onde}: mandou fotos`);
      if (produtoId !== RAIZ_ENVIAR_LI && (put.corpo.categorias ?? null) !== null) {
        quebras.push(`${onde}: uma variação com categorias`);
      }
      if (put.corpo.ativo !== put.ativoNaLoja) {
        const pode =
          produtoId === RAIZ_ENVIAR_LI ? ETAPA_ANUNCIO_LI.mostrarPai : ETAPA_ANUNCIO_LI.mostrar;
        if (put.etapa !== pode) quebras.push(`${onde}: mudou o ativo em ${String(put.etapa)}`);
      }
    }
    for (const [despacho, n] of porDespacho) {
      if (n > 1) quebras.push(`${String(despacho)}: ${String(n)} PUTs`);
    }
    const outras = rig.p.requisicoes.filter((r) => !['GET', 'PUT', 'POST'].includes(r.metodo));
    for (const r of outras) quebras.push(`${r.metodo} ${r.caminho}`);
    return quebras;
  }

  return {
    ...rig,
    iniciarEnviar,
    clicarEnviar,
    putsPorId,
    invariantesEnviar,
    invariantesFilas,
    invariantesPublicacao,
  };
}

export type RigEnviarLi = ReturnType<typeof montarEnviarLi>;
