/**
 * The Enviar's create of a product the store does not have yet (master plan step 11): the `criar`
 * step, at most ONE `POST` per product per run, and never a second one for a create whose answer
 * was lost.
 *
 * The intent (`intencao`, a fact) is reserved right before the `POST`. It is cleared by the
 * checkpoint that records the new id (`ocultos`) beside the member's link document; taken back when
 * the `POST` was refused or never sent (an older run's intent it replaced is put back); and dropped
 * when the product it names proves not ours, when its member is already created, or when a person
 * confirmed its SKU absent and no `POST` under that SKU follows (another produto's intent, or this
 * member's under a SKU the ERP has changed since). Anything else keeps it, a refused link of the new
 * id included. While it stands, a task never sends: it looks the product up and either adopts
 * the one it finds (when it proves to be ours), refuses, or throws (`LiCriacaoIncertaError`,
 * retried). Only a person's confirmation that the product is not in the store
 * (`ausenciaConfirmada`, written by a later Enviar's start) lets a task send again, and only for an
 * intent an earlier run left before this run started.
 *
 * An open intent of ANOTHER produto: not a member of the run ⇒ dropped with a note; a member the
 * store already lists ⇒ its product is judged by "is it ours?"; a member still to create ⇒ the job
 * ends `criacao-incerta`, unless a person confirmed that SKU absent.
 *
 * The member's own link documents are read before anything is sent: a draft of this conta, two ids,
 * an unreadable one, or an id while no intent is open would refuse the new id's link, so the job
 * ends with the pre-flight's `vinculo-ilegivel` and nothing is created.
 *
 * The look-up: the store's search by SKU (how it matches is not confirmed yet, so an exact SKU is
 * kept only by `mesmoSkuLi`, and the search must come back whole), and for a variation the main
 * product's own list of variations. An id there that no member, no created product and no orphan
 * explains is first read as an orphan: nothing is sent beside a product nobody read.
 *
 * The orphans (`orfaos`, a decision), stages of a variation's `criar`, one store call per task: the
 * census of the main product's variations no member names, then each one's detail, then the
 * judgement of this variation against them — the same options (one not in the trash) or the same
 * SKU end the job.
 *
 * "Is it ours?" (`ehNossoCriadoLi`): the SKU, the kind, hidden, not in the trash, no photo, the
 * grades and no variation (main product) or the parent and the options (variation), and no other ERP
 * produto linked to it. The new id's link document is planned and written by the import's own
 * pieces (`planejarVinculoLi`, `vincularProdutoLi`), before the checkpoint that clears the intent.
 */
import { Timestamp } from 'firebase-admin/firestore';
import { produtoLojaIntegradaLinkCollection } from '@delfrance/data/admin/collections';
import { isFailedPrecondition, isNotFound } from '@delfrance/data/admin/grpcErrors';
import {
  LiHttpError,
  type ProdutoCompletoDetalheLi,
  lerIdsDaListaLi,
  lerImagensDaListaLi,
  lerOpcoesDaListaLi,
  montarProdutoFilhoNovoLi,
  montarProdutoPaiNovoLi,
} from '@delfrance/integrations-loja-integrada';
import {
  type AnuncioLojaIntegrada,
  CAMPO_PRODUTO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  type LinhaDetalheProdutoLi,
  MODO_IMPORTACAO_LI,
  type MedidasLi,
  type OpcaoDoRecursoLi,
  RECURSO_URI_LI,
  TIPO_PRODUTO_LI,
  apelidoLi,
  chaveDeOpcoesLi,
  idDoRecursoLi,
  lerDetalheProdutoLi,
  mensagemNotaAnuncioLi,
  medidasFaltandoLi,
  mensagemRecusaAnuncioLi,
  mesmoSkuLi,
  rascunhoLiDaConta,
  vinculoNomeiaLi,
  vinculoPublicadoLi,
} from '@delfrance/schemas';

import {
  type ProdutoNovoLi,
  classificarFalhaDeCriacaoLi,
  escreverProdutoNovoLi,
  lerBaseAnuncioLi,
  lerBaseCriacaoLi,
} from '../core/escrita';
import { MODO_LI } from '../core/valvulas';
import { lerVinculosDoProdutoLi } from '../estoque/leituraEstoqueErp';
import { PAPEL_DO_VINCULO_LI, planejarVinculoLi } from '../importacao/plano';
import { vincularProdutoLi, vinculoConfirmadoLi } from '../importacao/vinculos';
import { vinculoDoProdutoLi } from '../pedidos/vinculoProdutoLi';
import { ausenteNoErp, erro, feito, fim, notaAcumuladaLi } from './desfechoEnviar';
import type {
  DesfechoDoPassoLi,
  EntradaComMotorLi,
  EntradaDoPassoLi,
  InicioDaAcaoLi,
  MotorAbertoLi,
} from './despachoAnuncio';
import {
  conferirInicioDoEnviarLi,
  lerErpDoFilhoLi,
  lerErpDoPaiLi,
  modoDoEnviarLi,
} from './entradaEnviar';
import { rotuloDaRaizLi } from './entradaStatus';
import {
  type ErroDoFimLi,
  type FatoAnuncioLi,
  LiReservaPerdidaError,
  type NotaAnuncioLi,
  PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS,
  mesclarFatosLi,
} from './estadoAnuncio';
import {
  falhaDaEscritaAnuncioLi,
  linhaDeAvisoAnuncioLi,
  linhaDeErroAnuncioLi,
  nomeDaLojaAnuncioLi,
} from './falhaDaEscritaAnuncio';
import { gradesDaLojaLi, idsDosFilhosLi, olharLi } from './membroLido';

/**
 * The slowest create task, every store call at its whole deadline: the SKU search and, for a
 * variation, its main product's detail (two pacer intervals and a read each), the `POST`, and
 * after a `POST` refused with 401/403 the confirming search (the same as a search).
 */
export const PIOR_PASSO_CRIAR_ANUNCIO_LI_MS = 92_000;

/** A create that may have reached the store and was not found: the task is retried. */
class LiCriacaoIncertaError extends Error {
  constructor() {
    super('anuncio: a criação pode ter chegado à loja');
    this.name = 'LiCriacaoIncertaError';
  }
}

type IntencaoLi = NonNullable<AnuncioLojaIntegrada['intencao']>;
type OrfaosLi = NonNullable<AnuncioLojaIntegrada['orfaos']>;

/** What the product found must be, to be the one a lost create left. */
interface EsperadoDoCriadoLi {
  readonly pai: boolean;
  readonly sku: string;
  readonly paiIdLi: number | null;
  readonly gradeIds: readonly number[];
  readonly opcoes: readonly OpcaoDoRecursoLi[];
}

/** The member a `criar` step creates, and the body it sends. */
interface NovoLi {
  readonly produtoId: string;
  readonly rotulo: string;
  /** Its SKU in the ERP now. */
  readonly sku: string;
  readonly pai: boolean;
  /** The main product's store id, for a variation; `null` for the main product and in a dry run. */
  readonly paiIdLi: number | null;
  readonly novo: ProdutoNovoLi;
  readonly gradeIds: readonly number[];
  readonly opcoes: readonly OpcaoDoRecursoLi[];
}

/**
 * The store id of a member, as this run knows it: the one its first task found, else the one this
 * run created (`ocultos`) while the member's link document still names it; `null`: none.
 */
export async function idLiCriadoLi(e: EntradaDoPassoLi, produtoId: string): Promise<number | null> {
  const { membros, ocultos, contaId, produtoId: raiz } = e.doc;
  const idLi = membros.find((m) => m.produtoId === produtoId)?.idLi ?? null;
  if (idLi !== null) return idLi;
  const oculto = Object.hasOwn(ocultos, produtoId) ? ocultos[produtoId] : undefined;
  if (oculto === undefined) return null;
  const links =
    produtoId === raiz ? e.vinculosDaRaiz : await lerVinculosDoProdutoLi(e.db, produtoId);
  return vinculoNomeiaLi(vinculoPublicadoLi(contaId, links), oculto) ? oculto : null;
}

/** An error end of the job, with no fact and no problem of its own. */
const recusa = (x: ErroDoFimLi, fatos: readonly FatoAnuncioLi[] = []): DesfechoDoPassoLi =>
  fim(erro(x, fatos));

/** The ERP side changed since the run started: the end the pre-flight would have given. */
function recusaNoErp(
  e: EntradaDoPassoLi,
  produtoId: string,
  problema: { readonly codigo: string; readonly mensagem: string },
): DesfechoDoPassoLi {
  const x = { codigo: CODIGO_ANUNCIO_LI.conferencia, params: { acao: e.doc.acao } };
  return fim(erro(x, [], [{ produtoId, ...problema }]));
}

/** The measures a create needs, or the refusal that names the missing ones. */
function medidasDoNovo(
  e: EntradaDoPassoLi,
  produtoId: string,
  rotulo: string,
  m: MedidasLi,
): Record<'peso' | 'altura' | 'largura' | 'profundidade', number> | DesfechoDoPassoLi {
  const { peso, altura, largura, profundidade } = m;
  if (peso !== null && altura !== null && largura !== null && profundidade !== null) {
    return { peso, altura, largura, profundidade };
  }
  const codigo = CODIGO_RECUSA_ANUNCIO_LI.medidaFaltando;
  return recusaNoErp(e, produtoId, {
    codigo,
    mensagem: mensagemRecusaAnuncioLi(codigo, { rotulo, campos: medidasFaltandoLi(m) }),
  });
}

/** A member without its options (or a family whose grades do not resolve). */
function semOpcoes(e: EntradaDoPassoLi, produtoId: string, rotulo: string): DesfechoDoPassoLi {
  const codigo = CODIGO_RECUSA_ANUNCIO_LI.semOpcoes;
  return recusaNoErp(e, produtoId, {
    codigo,
    mensagem: mensagemRecusaAnuncioLi(codigo, { rotulo }),
  });
}

/** The member's ERP side at this task, as the body it would send. */
async function lerNovoLi(
  e: EntradaComMotorLi,
  produtoId: string,
  paiIdLi: number | null,
): Promise<NovoLi | DesfechoDoPassoLi> {
  const { contaId, ficha, produtoId: raiz, membros } = e.doc;
  if (ficha === null) throw new TypeError('anuncio: envio sem ficha');
  if (produtoId === raiz) {
    if (ficha.categorias === null) throw new TypeError('anuncio: produto novo sem categorias');
    const filhos = membros.map((m) => m.produtoId).filter((id) => id !== raiz);
    const lido = await lerErpDoPaiLi(e.db, {
      contaId,
      produtoId: raiz,
      ficha,
      filhos,
      primeira: true,
    });
    if (lido === null) return ausenteNoErp(e, raiz);
    const { rotulo, sku, erp, grades } = lido;
    if (grades === null || grades.length === 0) return semOpcoes(e, raiz, rotulo);
    const medidas = medidasDoNovo(e, raiz, rotulo, erp.medidas);
    if ('kind' in medidas) return medidas;
    const composta = erp.descricao;
    if (composta.tipo === 'tabela-nao-encontrada') {
      const codigo = CODIGO_RECUSA_ANUNCIO_LI.tabelaMedidasAusente;
      return recusaNoErp(e, raiz, { codigo, mensagem: mensagemRecusaAnuncioLi(codigo, {}) });
    }
    const novo: ProdutoNovoLi = {
      papel: 'pai',
      produto: {
        sku,
        nome: erp.nome,
        apelido: apelidoLi(erp.nome, sku),
        ...medidas,
        marcaId: ficha.marca,
        descricaoCompleta: composta.tipo === 'texto' ? composta.html : '',
        destaque: ficha.destaque ?? false,
        usado: ficha.usado ?? false,
        gradeIds: grades,
        categoriaIds: ficha.categorias,
      },
    };
    return { produtoId, rotulo, sku, pai: true, paiIdLi: null, novo, gradeIds: grades, opcoes: [] };
  }
  const lido = await lerErpDoFilhoLi(e.db, { contaId, raizId: raiz, produtoId, ficha });
  if (lido === null) return ausenteNoErp(e, produtoId);
  const { rotulo, sku, erp } = lido;
  if (erp.opcoes === null || erp.opcoes.length === 0) return semOpcoes(e, produtoId, rotulo);
  const medidas = medidasDoNovo(e, produtoId, rotulo, erp.medidas);
  if ('kind' in medidas) return medidas;
  const novo: ProdutoNovoLi = {
    papel: 'filho',
    produto: {
      sku,
      nome: erp.nome,
      apelido: apelidoLi(erp.nome, sku),
      ...medidas,
      marcaId: ficha.marca,
      paiId: paiIdLi,
      opcoes: erp.opcoes,
    },
  };
  return { produtoId, rotulo, sku, pai: false, paiIdLi, novo, gradeIds: [], opcoes: erp.opcoes };
}

/**
 * The store ids this run already explains: its members', the ones it created, its orphans. Members
 * are created in order, so it created only for those before this one that the store did not have.
 * Any other `ocultos` entry may name a product nobody is linked to any more: a stranger, to be read
 * and judged like the rest.
 */
function idsConhecidosLi(e: EntradaComMotorLi): Set<number> {
  const { membros, ocultos, orfaos } = e.doc;
  const antes = membros.slice(
    0,
    membros.findIndex((m) => m.produtoId === e.passo.produtoId),
  );
  const criou = (p: string) => antes.some((m) => m.produtoId === p && m.idLi === null);
  return new Set([
    ...membros.flatMap((m) => (m.idLi === null ? [] : [m.idLi])),
    ...Object.entries(ocultos).flatMap(([p, id]) => (criou(p) ? [id] : [])),
    ...Object.keys(orfaos ?? {}).map(Number),
  ]);
}

/** The main product's variations, by store id, or the end its read calls for. */
async function filhosDoPaiLi(
  e: EntradaComMotorLi,
  aberto: MotorAbertoLi,
  paiIdLi: number,
  sku: string,
): Promise<{ readonly kind: 'filhos'; readonly ids: readonly number[] } | DesfechoDoPassoLi> {
  const { contaId, produtoId: raiz, membros } = e.doc;
  const base = await lerBaseAnuncioLi(
    aberto.motor,
    { contaId, recurso: paiIdLi },
    'produto-imagens',
  );
  if (base.kind === 'ausente') {
    // Created by this run: a new product may answer 404 for a while.
    if (membros.find((m) => m.produtoId === raiz)?.idLi === null) return olharLi();
    const params = { rotulo: await rotuloDaRaizLi(e.db, raiz), id: paiIdLi, pai: true };
    return recusa({ codigo: CODIGO_ANUNCIO_LI.produtoNaoEncontrado, params });
  }
  const ids = idsDosFilhosLi(base.detalhe);
  if (ids === null) return recusa({ codigo: CODIGO_ANUNCIO_LI.buscaInconclusiva, params: { sku } });
  return { kind: 'filhos', ids };
}

/* -------------------------------------------------------------------------- */
/*                                 The orphans                                */
/* -------------------------------------------------------------------------- */

/**
 * A variation's orphan stages, one store call per task (module header): the census, then each
 * orphan's detail, then the judgement. `null`: nothing stops this variation. While this member's
 * intent is open, an orphan with the intent's SKU may be our own lost create: the look-up decides it.
 */
async function estagioDosOrfaosLi(
  e: EntradaComMotorLi,
  aberto: MotorAbertoLi,
  quem: NovoLi & { readonly paiIdLi: number },
  intencao: IntencaoLi | null,
): Promise<DesfechoDoPassoLi | null> {
  const { orfaos, contaId } = e.doc;
  if (orfaos === null) {
    const f = await filhosDoPaiLi(e, aberto, quem.paiIdLi, quem.sku);
    if (f.kind !== 'filhos') return f;
    const conhecidos = idsConhecidosLi(e);
    const novos = f.ids.filter((id) => !conhecidos.has(id));
    return feito(
      [],
      [],
      { orfaos: Object.fromEntries(novos.map((id) => [String(id), null])) },
      false,
    );
  }
  const aLer = Object.keys(orfaos)
    .filter((id) => orfaos[id] === null)
    .map(Number)
    .sort((a, b) => a - b)[0];
  if (aLer !== undefined) {
    const base = await lerBaseAnuncioLi(
      aberto.motor,
      { contaId, recurso: aLer },
      'produto-imagens',
    );
    // Listed by the main product and not found: a new product of a create, still settling.
    if (base.kind === 'ausente') return olharLi();
    const d = base.detalhe;
    const opcoes = lerOpcoesDaListaLi(d.variacoes);
    if (opcoes.leitura !== 'ok') {
      return recusa({ codigo: CODIGO_ANUNCIO_LI.buscaInconclusiva, params: { sku: quem.sku } });
    }
    const registro = {
      sku: typeof d.sku === 'string' ? d.sku : null,
      removido: d.removido === true,
      opcoes: opcoes.itens.map(({ gradeId, opcaoId }) => ({ gradeId, opcaoId })),
    };
    return feito([], [], { orfaos: { ...orfaos, [String(aLer)]: registro } }, false);
  }
  const julgados = Object.entries(orfaos).flatMap(([id, o]) =>
    o === null || (intencao !== null && mesmoSkuLi(o.sku, intencao.sku))
      ? []
      : [{ id: Number(id), ...o }],
  );
  const chave = chaveDeOpcoesLi(quem.opcoes);
  const mesmaOpcao = julgados.find((o) => !o.removido && chaveDeOpcoesLi(o.opcoes) === chave);
  if (mesmaOpcao !== undefined) {
    const params = { rotulo: quem.rotulo, id: mesmaOpcao.id, sku: mesmaOpcao.sku };
    return recusa({ codigo: CODIGO_ANUNCIO_LI.opcaoJaExiste, params });
  }
  const mesmoSku = julgados.find((o) => mesmoSkuLi(o.sku, quem.sku));
  if (mesmoSku !== undefined) return skuNaLoja(quem.sku, mesmoSku.id, mesmoSku.removido);
  return null;
}

/** The SKU is taken in the store, by a live product or one in the trash. */
function skuNaLoja(sku: string, id: number, removido: unknown): DesfechoDoPassoLi {
  const codigo = removido === true ? CODIGO_ANUNCIO_LI.skuNaLixeira : CODIGO_ANUNCIO_LI.skuJaExiste;
  return recusa({ codigo, params: { sku, id } });
}

/* -------------------------------------------------------------------------- */
/*                               "Is it ours?"                                */
/* -------------------------------------------------------------------------- */

/** The detail is what our create sent, still untouched (module header). Pure. */
function ehNossoCriadoLi(d: ProdutoCompletoDetalheLi, x: EsperadoDoCriadoLi): boolean {
  const imagens = lerImagensDaListaLi(d.imagens);
  if (
    !mesmoSkuLi(d.sku, x.sku) ||
    d.ativo !== false ||
    d.removido !== false ||
    imagens.leitura !== 'ok' ||
    imagens.itens.length > 0
  ) {
    return false;
  }
  if (x.pai) {
    const grades = gradesDaLojaLi(d);
    const filhos = lerIdsDaListaLi(d.filhos, RECURSO_URI_LI.produto);
    return (
      d.tipo === TIPO_PRODUTO_LI.atributo &&
      grades !== null &&
      grades.join(',') === x.gradeIds.join(',') &&
      filhos.leitura === 'ok' &&
      filhos.itens.length === 0
    );
  }
  const opcoes = lerOpcoesDaListaLi(d.variacoes);
  return (
    d.tipo === TIPO_PRODUTO_LI.atributoOpcao &&
    idDoRecursoLi(d.pai, RECURSO_URI_LI.produto) === x.paiIdLi &&
    opcoes.leitura === 'ok' &&
    chaveDeOpcoesLi(opcoes.itens) === chaveDeOpcoesLi(x.opcoes)
  );
}

/** "Is it ours?", the detail and then the links: no other ERP produto names this store id. */
async function nossoLi(
  e: EntradaDoPassoLi,
  d: ProdutoCompletoDetalheLi,
  produtoId: string,
  x: EsperadoDoCriadoLi,
): Promise<boolean> {
  if (!ehNossoCriadoLi(d, x)) return false;
  const dono = await vinculoDoProdutoLi(e.db, e.doc.contaId, String(d.id));
  return dono.tipo === 'nenhum' || (dono.tipo === 'um' && dono.donoId === produtoId);
}

/* -------------------------------------------------------------------------- */
/*                         The link and the checkpoint                        */
/* -------------------------------------------------------------------------- */

/** The new id's link document, through the import's own planner and writer. */
async function vincularCriadoLi(
  e: EntradaDoPassoLi,
  quem: NovoLi,
  detalhe: LinhaDetalheProdutoLi,
): Promise<'ok' | 'recusado' | readonly string[]> {
  const { contaId, iniciadoEm } = e.doc;
  const lido = lerDetalheProdutoLi(detalhe);
  if (lido === null) return ['id'];
  const papel = quem.pai ? PAPEL_DO_VINCULO_LI.raiz : PAPEL_DO_VINCULO_LI.filho;
  const plano = planejarVinculoLi(contaId, papel, quem.produtoId, lido, lido, quem.paiIdLi);
  if (plano.tipo === 'invalido') return plano.campos;
  const r = await vincularProdutoLi(
    {
      db: e.db,
      contaId,
      modo: MODO_IMPORTACAO_LI.aplicar,
      criacaoDoJob: Timestamp.fromMillis(iniciadoEm ?? 0),
    },
    plano.vinculo,
  );
  return vinculoConfirmadoLi(r.desfecho) ? 'ok' : 'recusado';
}

/** A note: the product of a lost create may still be in the store, hidden. */
function podeExistirOcultoLi(sku: string): NotaAnuncioLi {
  const codigo = CODIGO_NOTA_ANUNCIO_LI.podeExistirOculto;
  return { codigo, caso: null, mensagem: mensagemNotaAnuncioLi(codigo, { sku }), itens: [] };
}

/**
 * Our product `id` is in the store: its link first, then the checkpoint that records it and clears
 * the intent. A refused link records nothing and keeps the intent, so a later run looks the product
 * up before any POST. `fimSe`: an end the product's own state calls for, carrying the same facts.
 */
async function registrarCriadoLi(
  e: EntradaComMotorLi,
  quem: NovoLi,
  detalhe: LinhaDetalheProdutoLi & { readonly id: number },
  intencao: IntencaoLi,
  fimSe: ErroDoFimLi | null,
): Promise<DesfechoDoPassoLi> {
  const { contaId, produtoId: raiz, execucao, acao } = e.doc;
  const { produtoId, sku } = quem;
  const { id } = detalhe;
  const oculto: FatoAnuncioLi = { mapa: 'ocultos', produtoId, por: id };
  const tirar: FatoAnuncioLi = { campo: 'intencao', tirar: intencao };
  const v = await vincularCriadoLi(e, quem, detalhe);
  if (v === 'recusado') {
    const x = { codigo: CODIGO_ANUNCIO_LI.skuJaExiste, params: { sku, id } };
    return fim({ ...erro(x, []), notas: [podeExistirOcultoLi(sku)] });
  }
  if (v !== 'ok') {
    const ids = { contaId, produtoId: raiz, execucao, membro: produtoId, idLi: id, campos: v };
    linhaDeErroAnuncioLi(e.deps, 'vinculo-invalido', ids);
    return recusa({ codigo: CODIGO_ANUNCIO_LI.falhaInterna, params: { acao } }, [oculto]);
  }
  const fatos = [tirar, oculto];
  if (fimSe !== null) return recusa(fimSe, fatos);
  if (quem.pai) return feito(fatos, [], { orfaos: {} });
  const { orfaos } = e.doc;
  if (orfaos === null || !Object.hasOwn(orfaos, String(id))) return feito(fatos, []);
  const resto: OrfaosLi = Object.fromEntries(
    Object.entries(orfaos).filter(([chave]) => chave !== String(id)),
  );
  return feito(fatos, [], { orfaos: resto });
}

/* -------------------------------------------------------------------------- */
/*                                   criar                                    */
/* -------------------------------------------------------------------------- */

/**
 * The person's confirmation counts for an intent an EARLIER run left, settled before this run
 * started (its write could no longer be in flight), and only for the SKU it names.
 */
function confirmadaLi(e: EntradaDoPassoLi, i: IntencaoLi): boolean {
  const { ausenciaConfirmada, execucao, iniciadoEm } = e.doc;
  return (
    ausenciaConfirmada === i.sku &&
    i.execucao !== execucao &&
    iniciadoEm !== null &&
    i.em + PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS <= iniciadoEm
  );
}

/**
 * An intent that names another produto (module header): not a member ⇒ dropped with a note; a
 * member the store already lists ⇒ that member's product is judged by "is it ours?"; a new member
 * ⇒ dropped only on the person's confirmation, else the job ends.
 */
async function intencaoDeOutroLi(e: EntradaComMotorLi, i: IntencaoLi): Promise<DesfechoDoPassoLi> {
  const tirar: FatoAnuncioLi = { campo: 'intencao', tirar: i };
  const membro = e.doc.membros.find((m) => m.produtoId === i.produtoId);
  if (membro === undefined) return feito([tirar], [podeExistirOcultoLi(i.sku)], {}, false);
  if (membro.idLi !== null) return intencaoVinculadaLi(e, i, membro.idLi);
  if (confirmadaLi(e, i)) return feito([tirar], [], {}, false);
  return recusa({ codigo: CODIGO_ANUNCIO_LI.criacaoIncerta, params: { sku: i.sku } });
}

/**
 * An open intent naming a member the store already lists at `idLi`: a create whose link landed and
 * whose checkpoint did not. Ours ⇒ the member is recorded hidden (`ocultos`); not ours ⇒ the intent
 * is dropped. The stage runs again either way.
 */
async function intencaoVinculadaLi(
  e: EntradaComMotorLi,
  i: IntencaoLi,
  idLi: number,
): Promise<DesfechoDoPassoLi> {
  const { contaId, produtoId: raiz } = e.doc;
  const pai = i.produtoId === raiz;
  const paiIdLi = pai ? null : await idLiCriadoLi(e, raiz);
  const esperado = await esperadoDoErpLi(e, i.produtoId, i.sku, paiIdLi);
  if ('kind' in esperado) return esperado;
  const aberto = await e.abrirMotor();
  const lida = await lerBaseAnuncioLi(aberto.motor, { contaId, recurso: idLi }, 'produto-completo');
  // A product the store just created may answer 404 for a while.
  if (lida.kind === 'ausente') return olharLi();
  const tirar: FatoAnuncioLi = { campo: 'intencao', tirar: i };
  if (!(await nossoLi(e, lida.detalhe, i.produtoId, esperado)))
    return feito([tirar], [], {}, false);
  const oculto: FatoAnuncioLi = { mapa: 'ocultos', produtoId: i.produtoId, por: idLi };
  return feito([tirar, oculto], [], {}, false);
}

/**
 * At a member's `corpo`: an open intent naming that member, which the store already lists, is
 * resolved first, in a task of its own (`intencaoVinculadaLi`), so no edit runs beside a create
 * that may have landed. `null`: no such intent.
 */
export async function intencaoNoCorpoLi(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi | null> {
  const i = e.doc.intencao;
  const { produtoId } = e.passo;
  if (i === null || i.produtoId !== produtoId) return null;
  const idLi = e.doc.membros.find((m) => m.produtoId === produtoId)?.idLi ?? null;
  return idLi === null ? null : intencaoVinculadaLi(e, i, idLi);
}

/** What a created member's product must show, from its ERP side (no measure is needed). */
async function esperadoDoErpLi(
  e: EntradaDoPassoLi,
  produtoId: string,
  sku: string,
  paiIdLi: number | null,
): Promise<EsperadoDoCriadoLi | DesfechoDoPassoLi> {
  const { contaId, ficha, produtoId: raiz, membros } = e.doc;
  if (ficha === null) throw new TypeError('anuncio: envio sem ficha');
  if (produtoId === raiz) {
    const filhos = membros.map((m) => m.produtoId).filter((id) => id !== raiz);
    const lido = await lerErpDoPaiLi(e.db, {
      contaId,
      produtoId: raiz,
      ficha,
      filhos,
      primeira: true,
    });
    if (lido === null) return ausenteNoErp(e, raiz);
    if (lido.grades === null) return semOpcoes(e, raiz, lido.rotulo);
    return { pai: true, sku, paiIdLi: null, gradeIds: lido.grades, opcoes: [] };
  }
  const lido = await lerErpDoFilhoLi(e.db, { contaId, raizId: raiz, produtoId, ficha });
  if (lido === null) return ausenteNoErp(e, produtoId);
  if (lido.erp.opcoes === null) return semOpcoes(e, produtoId, lido.rotulo);
  return { pai: false, sku, paiIdLi, gradeIds: [], opcoes: lido.erp.opcoes };
}

/** Under a dry run nothing waits: the end at once. Otherwise the task is retried. */
function incertaLi(dryRun: boolean, sku: string): DesfechoDoPassoLi {
  if (dryRun) return recusa({ codigo: CODIGO_ANUNCIO_LI.criacaoIncerta, params: { sku } });
  throw new LiCriacaoIncertaError();
}

/**
 * The Enviar's `seq` 0 check (`conferirInicioDoEnviarLi`), then, under `on` and with no problem,
 * every draft of this conta on a NEW member removed: a draft would refuse the new id's link at the
 * member's `criar`. Tier 1: each delete is preconditioned on the read that judged it; one that lost
 * is read again, and a draft still standing is kept, with one WARNING (its `criar` refuses it).
 */
export async function inicioDaPublicacaoLi(e: EntradaDoPassoLi): Promise<InicioDaAcaoLi> {
  const r = await conferirInicioDoEnviarLi(e);
  const { contaId, produtoId: raiz } = e.doc;
  if (r.problemas.length > 0 || r.membros === null) return r;
  if (modoDoEnviarLi(e.deps.ambiente, contaId, raiz) !== MODO_LI.on) return r;
  for (const m of r.membros) {
    if (m.idLi === null) await apagarRascunhosLi(e, m.produtoId);
  }
  return r;
}

/** One new member's drafts of this conta, each deleted on its own read's stamp. */
async function apagarRascunhosLi(e: EntradaDoPassoLi, produtoId: string): Promise<void> {
  const { contaId, produtoId: raiz, execucao, seq, acao } = e.doc;
  const snap = await produtoLojaIntegradaLinkCollection.ref(e.db, { produtoId }).get();
  for (const d of snap.docs) {
    if (!rascunhoLiDaConta(d.data(), contaId)) continue;
    try {
      await d.ref.delete({ lastUpdateTime: d.updateTime });
    } catch (err) {
      if (!isFailedPrecondition(err) && !isNotFound(err)) throw err;
      const depois = await d.ref.get();
      if (!depois.exists || !rascunhoLiDaConta(depois.data(), contaId)) continue;
      const ids = { contaId, produtoId: raiz, execucao, seq, acao, membro: produtoId };
      linhaDeAvisoAnuncioLi(e.deps, 'rascunho-mudou', { ...ids, docId: d.id });
    }
  }
}

/**
 * The member's own link documents, read before anything is sent: a draft of this conta, or a store
 * id the run did not create, would refuse the new id's link — so nothing is created beside them.
 * `{ idLi: null }`: the member may be created; with an open intent, the id its link names is a
 * candidate (`{ idLi }`).
 */
async function vinculoDoNovoLi(
  e: EntradaComMotorLi,
  aberto: MotorAbertoLi,
  quem: NovoLi,
  intencao: IntencaoLi | null,
  dryRun: boolean,
): Promise<{ readonly idLi: number | null } | DesfechoDoPassoLi> {
  const { contaId, produtoId: raiz } = e.doc;
  const { produtoId, rotulo } = quem;
  const links =
    produtoId === raiz ? e.vinculosDaRaiz : await lerVinculosDoProdutoLi(e.db, produtoId);
  const vinculo = vinculoPublicadoLi(contaId, links);
  // A draft is removed at `seq` 0 under `on`; a dry run answers as if it had been.
  const rascunho = !dryRun && links.some((l) => rascunhoLiDaConta(l, contaId));
  if (vinculo.tipo === 'novo' && !rascunho) return { idLi: null };
  if (vinculo.tipo === 'vinculado' && !rascunho && intencao !== null) return { idLi: vinculo.idLi };
  const codigo = CODIGO_RECUSA_ANUNCIO_LI.vinculoIlegivel;
  const params = { rotulo, conta: nomeDaLojaAnuncioLi(aberto, contaId), raiz: quem.pai };
  return recusaNoErp(e, produtoId, { codigo, mensagem: mensagemRecusaAnuncioLi(codigo, params) });
}

/** The `criar` step (module header). */
export async function executarCriarLi(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  const { contaId, produtoId: raiz, orfaos } = e.doc;
  const { produtoId } = e.passo;
  const i = e.doc.intencao;
  if ((await idLiCriadoLi(e, produtoId)) !== null) {
    return feito(i?.produtoId === produtoId ? [{ campo: 'intencao', tirar: i }] : [], []);
  }
  if (i !== null && i.produtoId !== produtoId) return intencaoDeOutroLi(e, i);
  const intencao = i;
  const dryRun = modoDoEnviarLi(e.deps.ambiente, contaId, raiz) !== MODO_LI.on;
  const paiIdLi = produtoId === raiz ? null : await idLiCriadoLi(e, raiz);
  if (produtoId !== raiz && paiIdLi === null && !dryRun) {
    throw new TypeError('anuncio: variação a criar sem produto principal na loja');
  }
  const quem = await lerNovoLi(e, produtoId, paiIdLi);
  if ('kind' in quem) return quem;

  const aberto = await e.abrirMotor();
  const proprio = await vinculoDoNovoLi(e, aberto, quem, intencao, dryRun);
  if ('kind' in proprio) return proprio;
  const comPai = quem.paiIdLi === null ? null : { ...quem, paiIdLi: quem.paiIdLi };
  if (comPai !== null) {
    const o = await estagioDosOrfaosLi(e, aberto, comPai, intencao);
    if (o !== null) return o;
  }

  // The look-up.
  const sku = intencao?.sku ?? quem.sku;
  const base = await lerBaseCriacaoLi(aberto.motor, sku);
  if (base.busca !== 'completa') {
    return recusa({ codigo: CODIGO_ANUNCIO_LI.buscaInconclusiva, params: { sku } });
  }
  const exatas = base.linhas.filter((l) => mesmoSkuLi(l.sku, sku));
  if (comPai !== null) {
    const f = await filhosDoPaiLi(e, aberto, comPai.paiIdLi, sku);
    if (f.kind !== 'filhos') return f;
    const conhecidos = idsConhecidosLi(e);
    const novos = f.ids.filter((id) => !conhecidos.has(id));
    // An id nobody read is read first, as an orphan: nothing is sent beside it.
    if (novos.length > 0) {
      const nulos = Object.fromEntries(novos.map((id) => [String(id), null]));
      return feito([], [], { orfaos: { ...orfaos, ...nulos } }, false);
    }
  }

  if (intencao === null) {
    const [linha] = exatas;
    if (linha !== undefined) return skuNaLoja(sku, linha.id, linha.removido);
    return criarLi(e, aberto, quem, base);
  }

  // This member's intent is open: never a POST before its product is found or confirmed absent.
  const candidatos = new Set(exatas.map((l) => l.id));
  for (const [id, o] of Object.entries(orfaos ?? {})) {
    if (o !== null && mesmoSkuLi(o.sku, intencao.sku)) candidatos.add(Number(id));
  }
  if (proprio.idLi !== null) candidatos.add(proprio.idLi);
  // Two products under the SKU, one of them maybe ours: no retry and no confirmation can tell.
  if (candidatos.size > 1) {
    return recusa({ codigo: CODIGO_ANUNCIO_LI.criacaoIncerta, params: { sku } });
  }
  const [candidato] = candidatos;
  if (candidato === undefined) {
    if (!confirmadaLi(e, intencao)) return incertaLi(dryRun, sku);
    // Confirmed absent under the SKU it was sent with: the ERP's SKU is looked up again.
    if (intencao.sku !== quem.sku) {
      return feito([{ campo: 'intencao', tirar: intencao }], [], {}, false);
    }
    return criarLi(e, aberto, quem, base);
  }
  const lida = await lerBaseAnuncioLi(
    aberto.motor,
    { contaId, recurso: candidato },
    'produto-completo',
  );
  if (lida.kind === 'ausente') return incertaLi(dryRun, sku);
  const d = lida.detalhe;
  if (!(await nossoLi(e, d, produtoId, { ...quem, sku: intencao.sku }))) {
    return skuNaLoja(sku, d.id, d.removido);
  }
  if (dryRun) return feito([], [simulacaoLi(e, quem.rotulo)]);
  const fimSe =
    intencao.sku === quem.sku
      ? null
      : {
          codigo: CODIGO_ANUNCIO_LI.skuDiferente,
          params: { id: d.id, naLoja: intencao.sku, noErp: quem.sku },
        };
  return registrarCriadoLi(e, quem, d, intencao, fimSe);
}

/** The `POST`, under this member's new intent, and every answer it can get (module header). */
async function criarLi(
  e: EntradaComMotorLi,
  aberto: MotorAbertoLi,
  quem: NovoLi,
  base: Awaited<ReturnType<typeof lerBaseCriacaoLi>>,
): Promise<DesfechoDoPassoLi> {
  const { contaId, produtoId: raiz, acao } = e.doc;
  const { produtoId, rotulo } = quem;
  const antes = e.doc.intencao;
  const minha: IntencaoLi = {
    produtoId,
    sku: quem.sku,
    execucao: e.posse.execucao,
    despacho: e.posse.despacho,
    em: e.deps.agoraMs(),
  };
  // A refusal after the reservation landed gives back the intent it replaced.
  const devolver: FatoAnuncioLi[] = [
    antes === null ? { campo: 'intencao', tirar: minha } : { campo: 'intencao', por: antes },
  ];
  let reservou = false;
  let r: Awaited<ReturnType<typeof escreverProdutoNovoLi>>;
  try {
    r = await escreverProdutoNovoLi(
      aberto.motor,
      { familia: raiz, novo: quem.novo },
      base,
      async () => {
        await e.reservar([{ campo: 'intencao', por: minha }]);
        reservou = true;
      },
    );
  } catch (err) {
    if (err instanceof LiReservaPerdidaError) throw err;
    switch (classificarFalhaDeCriacaoLi(aberto.motor, err)) {
      case 'nao-enviada':
        // A reservation that failed on its own may still have landed: only our intent is taken
        // back, never put back over another dispatch's, whose create may be in flight.
        await mesclarFatosLi(
          e.db,
          contaId,
          raiz,
          reservou ? devolver : [{ campo: 'intencao', tirar: minha }],
        );
        throw err;
      case 'incerta':
        throw err;
      case 'recusada': {
        if (!(err instanceof LiHttpError)) throw err;
        const params = { rotulo, status: err.status };
        return recusa({ codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja, params }, devolver);
      }
      case 'credencial': {
        // The intent is given back only once the confirming read answered.
        const f = await falhaDaEscritaAnuncioLi(e, aberto, { sku: quem.sku }, err);
        if (f === null) throw err;
        if (f.kind === 'credencial') {
          const params = { conta: nomeDaLojaAnuncioLi(aberto, contaId) };
          return recusa({ codigo: CODIGO_ANUNCIO_LI.credencial, params }, devolver);
        }
        const params = { rotulo, status: f.status };
        return recusa({ codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja, params }, devolver);
      }
    }
  }
  switch (r.kind) {
    case 'nao-enviado': {
      if (r.motivo === 'alvo-invalido') {
        linhaDeErroAnuncioLi(e.deps, 'alvo-invalido', { contaId, produtoId });
        return recusa({ codigo: CODIGO_ANUNCIO_LI.falhaInterna, params: { acao } });
      }
      return feito([], [simulacaoLi(e, rotulo)]);
    }
    case 'sem-restauracao':
      return recusa({ codigo: CODIGO_ANUNCIO_LI.semCopiaSegura, params: { rotulo, acao } });
    case 'enviado':
      break;
  }
  const { resposta } = r;
  if (resposta.criacao === 'incerta') throw new LiCriacaoIncertaError();
  const { id, ativo } = resposta.dados;
  const fimSe =
    ativo === false
      ? null
      : {
          codigo: CODIGO_ANUNCIO_LI.dadoPerdido,
          params: { rotulo, campo: CAMPO_PRODUTO_LI.ativo },
        };
  return registrarCriadoLi(e, quem, { ...corpoEnviadoLi(quem.novo), id }, minha, fimSe);
}

/** The body the `POST` carried, as a detail: what the new product's link records. */
function corpoEnviadoLi(novo: ProdutoNovoLi): LinhaDetalheProdutoLi {
  if (novo.papel === 'pai') return { ...montarProdutoPaiNovoLi(novo.produto), id: 0, filhos: [] };
  const { paiId } = novo.produto;
  if (paiId === null) throw new TypeError('anuncio: variação criada sem produto principal');
  return { ...montarProdutoFilhoNovoLi({ ...novo.produto, paiId }), id: 0 };
}

/** A dry run's note: what a run under `on` would have changed. */
export const simulacaoLi = (e: EntradaDoPassoLi, rotulo: string): NotaAnuncioLi =>
  notaAcumuladaLi(e, CODIGO_NOTA_ANUNCIO_LI.simulacao, [rotulo], (t) => ({ n: t.length }));
