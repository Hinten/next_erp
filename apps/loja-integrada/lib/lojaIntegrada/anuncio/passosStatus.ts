/**
 * The steps of a Pausar and a Reativar (master plan step 11). They write ONLY the main product, and
 * no ERP price, stock or measure rule ever keeps a person from taking it off the store or putting it
 * back.
 *
 * At `seq` 0 either action checks the ERP once (Firestore only): the status pre-flight, and the root
 * as the run's one member, with the store id its link names. Every later step reads that id from the
 * member, so a link changed mid-run is not followed.
 *
 * Every step that reads the main product reads it in one order: identity first (another id, or not a
 * main product, ends the job); then the brake on any fingerprint a dead write left; then the trash,
 * the block and what the store already shows (a Pausar reads a hidden product as out of the store
 * before it looks at the block). A write is ONE PUT that repeats every value the store
 * holds with only `ativo` changed, its fingerprint reserved right before it, and the read-back judged
 * by the same brake. A store that keeps showing the old `ativo` after three looks ends the job.
 *
 * - `pausar` (Pausar): the main product hidden.
 * - `gate` (Reativar): the store's own variations, never written. At least one of them must be a
 *   linked ERP variation this job does not believe hidden, or the first send has not finished. One
 *   by-id price read then marks for a closer look every variation without a full price above zero,
 *   every one past the read's limit, and every one believed hidden.
 * - `conferir-filho`: one marked variation's detail. Hidden, in the trash or gone, it passes;
 *   visible, it needs a full price above zero and managed stock.
 * - `mostrar-pai`: the main product shown, only while the store lists the same variations the gate
 *   saw. A changed list sends the job back to the gate, at most three times.
 */
import { produtoCollection } from '@delfrance/data/admin/collections';
import {
  type ProdutoCompletoDetalheLi,
  type ResultadoIdPrecoLi,
  lerIdsDaListaLi,
  lerPrecosPorIdLi,
} from '@delfrance/integrations-loja-integrada';
import {
  ACAO_ANUNCIO_LI,
  type AcaoAnuncioLi,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  type CodigoNotaAnuncioLi,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  MAX_IDS_SET_PRECO_LI,
  type ParamsNotaAnuncioLi,
  RECURSO_URI_LI,
  TIPO_PRODUTO_LI,
  mensagemNotaAnuncioLi,
  mensagemRecusaAnuncioLi,
  preflightStatusLi,
  rotuloDoProdutoErpLi,
  valorPrecoLi,
  vinculoPublicadoLi,
} from '@delfrance/schemas';

import {
  type BaseProdutoAnuncioLi,
  type LeituraDoDetalheLi,
  escreverCorpoProdutoLi,
  lerBaseAnuncioLi,
  lerCorpoDeVoltaLi,
} from '../core/escrita';
import type { AlvoLi } from '../core/valvulas';
import { lerVinculosDoProdutoLi } from '../estoque/leituraEstoqueErp';
import { CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI } from '../produtos/envioManualLi';
import { crencasDoAnuncioLi } from './decidirPasso';
import type {
  AcaoConstruidaLi,
  DesfechoDoPassoLi,
  EntradaComMotorLi,
  EntradaDoPassoLi,
  MotorAbertoLi,
} from './despachoAnuncio';
import { ecoDoPaiLi } from './ecoAnuncio';
import { lerContaDoPreflightLi, lerProdutoBrutoLi, membroDoStatusLi } from './entradaStatus';
import type {
  ErroDoFimLi,
  FatoAnuncioLi,
  FimAnuncioLi,
  NotaAnuncioLi,
  ProblemaAnuncioLi,
} from './estadoAnuncio';
import { falhaDaEscritaAnuncioLi, nomeDaLojaAnuncioLi } from './falhaDaEscritaAnuncio';
import { type EmEscritaAnuncioLi, conferirFreioLi, impressaoDoStatusLi } from './freio';

/**
 * The slowest one step of either action, every store call at its whole deadline: the deciding GET
 * (two pacer intervals and a read), the PUT, and the read-back or, after a PUT refused with 401/403,
 * the confirming read in its place.
 */
export const PIOR_PASSO_ANUNCIO_LI_MS = 68_000;

/** Looks at a store that keeps the old `ativo` before the job gives up. */
const MAX_OLHADAS_STATUS_LI = 3;

/** Times a changed variation list may send `mostrar-pai` back to the gate. */
const MAX_VOLTAS_GATE_LI = 3;

const PREFIXO = '[loja-integrada/anuncio]';

type AcaoDeStatusLi = typeof ACAO_ANUNCIO_LI.pausar | typeof ACAO_ANUNCIO_LI.reativar;
type Pausa = Extract<DesfechoDoPassoLi, { kind: 'pausa' }>;

const fim = (f: FimAnuncioLi): DesfechoDoPassoLi => ({ kind: 'fim', fim: f });
const olhar = (fatos: readonly FatoAnuncioLi[] = []): Pausa => ({
  kind: 'pausa',
  fatos,
  notas: [],
  olhada: true,
});

function nota<C extends CodigoNotaAnuncioLi>(
  codigo: C,
  params: ParamsNotaAnuncioLi[C],
): NotaAnuncioLi {
  return { codigo, caso: null, mensagem: mensagemNotaAnuncioLi(codigo, params), itens: [] };
}

function concluido(
  acao: AcaoAnuncioLi,
  fatos: readonly FatoAnuncioLi[],
  notas: readonly NotaAnuncioLi[],
): FimAnuncioLi {
  return {
    estado: ESTADO_ANUNCIO_LI.concluido,
    fatos,
    notas,
    pausado: acao === ACAO_ANUNCIO_LI.pausar,
  };
}

function erro(
  e: ErroDoFimLi,
  fatos: readonly FatoAnuncioLi[],
  problemas: readonly ProblemaAnuncioLi[] = [],
): FimAnuncioLi {
  return { estado: ESTADO_ANUNCIO_LI.erro, fatos, notas: [], problemas, ...e };
}

function linha(
  e: EntradaDoPassoLi,
  nivel: 'warn' | 'error',
  evento: string,
  meta: Record<string, unknown>,
): void {
  const logger = e.deps.logger;
  if (nivel === 'warn') {
    if (logger === undefined) console.warn(`${PREFIXO} ${evento}`, meta);
    else logger.warn(`${PREFIXO} ${evento}`, meta);
  } else if (logger?.error === undefined) console.error(`${PREFIXO} ${evento}`, meta);
  else logger.error(`${PREFIXO} ${evento}`, meta);
}

/** The root's ERP label for a sentence: one Firestore read, only on an ending that names it. */
async function rotuloDaRaiz(e: EntradaDoPassoLi): Promise<string> {
  const raiz = e.doc.produtoId;
  return rotuloDoProdutoErpLi({ id: raiz, dados: (await lerProdutoBrutoLi(e.db, raiz)) ?? {} });
}

/** The root member's store id, as the run's first task found it (`null`: not in the store). */
function idLiDaRaiz(e: EntradaDoPassoLi): number | null {
  const membro = e.doc.membros.find((m) => m.produtoId === e.doc.produtoId);
  if (membro === undefined) throw new TypeError('anuncio: o produto principal não é membro');
  return membro.idLi;
}

/** {@link idLiDaRaiz} for a Reativar step, which never runs for a root with no store id. */
function idLiDaRaizNaLoja(e: EntradaDoPassoLi): number {
  const idLi = idLiDaRaiz(e);
  if (idLi === null) throw new TypeError('anuncio: o produto principal não está na loja');
  return idLi;
}

/** The fingerprint a dead write left on the root, if any. */
function entradaDaRaiz(e: EntradaDoPassoLi): EmEscritaAnuncioLi | undefined {
  const { emEscrita, produtoId } = e.doc;
  return Object.hasOwn(emEscrita, produtoId) ? emEscrita[produtoId] : undefined;
}

/** The seq-0 check of either action: the status pre-flight over the ERP as it is now. */
function conferirNoInicioStatus(acao: AcaoDeStatusLi): AcaoConstruidaLi['conferirNoInicio'] {
  return async (e) => {
    const { contaId, produtoId } = e.doc;
    const conta = await lerContaDoPreflightLi(e.db, contaId);
    const dados = await lerProdutoBrutoLi(e.db, produtoId);
    const raiz =
      dados === null
        ? null
        : await membroDoStatusLi(e.db, contaId, { id: produtoId, dados }, e.vinculosDaRaiz);
    const recusas = preflightStatusLi({
      acao,
      conta,
      credencial: 'nao-lida',
      raiz,
      // Not yet linked counts only while a create of ours may exist for the root.
      emAndamento: acao === ACAO_ANUNCIO_LI.pausar && e.doc.intencao?.produtoId === produtoId,
      primeiraPorTerminar: crencasDoAnuncioLi(contaId, e.doc, e.vinculosDaRaiz).raizOculta,
    });
    const v = vinculoPublicadoLi(contaId, e.vinculosDaRaiz);
    return {
      problemas: recusas.map((r) => ({
        produtoId: r.produtoId,
        codigo: r.codigo,
        mensagem: r.mensagem,
      })),
      membros: [
        { produtoId, idLi: v.tipo === 'vinculado' ? v.idLi : null, feito: false, pular: [] },
      ],
    };
  };
}

/** Whether a price value is a full price above zero. */
function precoAcimaDeZeroLi(v: unknown): boolean {
  const lido = valorPrecoLi(v);
  return typeof lido !== 'string' && lido.centavos > 0;
}

/** The store's variation ids under the main product, sorted and once each; `null` when unreadable. */
function idsDosFilhosLi(d: ProdutoCompletoDetalheLi): number[] | null {
  const lista = lerIdsDaListaLi(d.filhos, RECURSO_URI_LI.produto);
  if (lista.leitura === 'nulo') return [];
  if (lista.leitura !== 'ok') return null;
  return [...new Set(lista.itens)].sort((a, b) => a - b);
}

const mesmosIdsLi = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/** A store variation's label: its SKU when it has one. */
function rotuloDoFilhoNaLojaLi(d: ProdutoCompletoDetalheLi, id: number): string {
  return typeof d.sku === 'string' && d.sku.trim() !== '' ? d.sku : `produto ${String(id)}`;
}

/** The main product as a step read it, past identity and the brake. */
interface PaiLidoLi<L extends LeituraDoDetalheLi> {
  readonly kind: 'lido';
  readonly aberto: MotorAbertoLi;
  readonly base: BaseProdutoAnuncioLi<L>;
  readonly alvo: AlvoLi;
  readonly idLi: number;
  /** The brake's facts for an outcome that sends nothing (a PUT's reservation replaces them). */
  readonly f0: readonly FatoAnuncioLi[];
}

type LeituraDoPaiLi<L extends LeituraDoDetalheLi> =
  | PaiLidoLi<L>
  | { readonly kind: 'ausente'; readonly fatos: readonly FatoAnuncioLi[] }
  | { readonly kind: 'desfecho'; readonly desfecho: DesfechoDoPassoLi };

/** The main product's deciding GET, then identity, then the brake on the stored fingerprint. */
async function lerPaiLi<L extends LeituraDoDetalheLi>(
  e: EntradaComMotorLi,
  idLi: number,
  leitura: L,
): Promise<LeituraDoPaiLi<L>> {
  const raiz = e.doc.produtoId;
  const alvo: AlvoLi = { contaId: e.doc.contaId, recurso: idLi };
  const entrada = entradaDaRaiz(e);
  const tirarEntrada: FatoAnuncioLi[] =
    entrada === undefined ? [] : [{ mapa: 'emEscrita', produtoId: raiz, tirar: entrada }];
  const aberto = await e.abrirMotor();
  const base = await lerBaseAnuncioLi(aberto.motor, alvo, leitura);
  if (base.kind === 'ausente') return { kind: 'ausente', fatos: tirarEntrada };
  const d = base.detalhe;
  if (d.id !== idLi || d.tipo !== TIPO_PRODUTO_LI.atributo) {
    const params = { rotulo: await rotuloDaRaiz(e), pai: true };
    const desfecho = fim(erro({ codigo: CODIGO_ANUNCIO_LI.familiaDiferente, params }, []));
    return { kind: 'desfecho', desfecho };
  }

  const freio = conferirFreioLi(entrada, d, idLi);
  if (freio.kind === 'olhar-de-novo') return { kind: 'desfecho', desfecho: olhar() };
  if (freio.kind === 'mudou' && entrada !== undefined) {
    if (freio.vezes === 0) {
      const por = { ...entrada, vezes: 1 };
      return { kind: 'desfecho', desfecho: olhar([{ mapa: 'emEscrita', produtoId: raiz, por }]) };
    }
    const params = { rotulo: await rotuloDaRaiz(e), campo: freio.campo };
    const desfecho = fim(erro({ codigo: CODIGO_ANUNCIO_LI.dadoPerdido, params }, tirarEntrada));
    return { kind: 'desfecho', desfecho };
  }
  return { kind: 'lido', aberto, base, alvo, idLi, f0: tirarEntrada };
}

/** The main product's own refusals, each with its label. */
async function erroDoPai(
  e: EntradaDoPassoLi,
  codigo:
    | typeof CODIGO_ANUNCIO_LI.produtoNaoEncontrado
    | typeof CODIGO_ANUNCIO_LI.produtoRemovido
    | typeof CODIGO_ANUNCIO_LI.produtoBloqueado,
  id: number,
  fatos: readonly FatoAnuncioLi[],
): Promise<DesfechoDoPassoLi> {
  const rotulo = await rotuloDaRaiz(e);
  if (codigo === CODIGO_ANUNCIO_LI.produtoNaoEncontrado) {
    return fim(erro({ codigo, params: { rotulo, id, pai: true } }, fatos));
  }
  return fim(erro({ codigo, params: { rotulo, id } }, fatos));
}

/**
 * ONE PUT of the main product with every value the store holds and `ativo` set, then its read-back
 * judged by the brake on the fingerprint reserved right before the PUT.
 */
async function enviarAtivoLi(
  e: EntradaComMotorLi,
  pai: PaiLidoLi<'produto-completo'>,
  ativo: boolean,
): Promise<DesfechoDoPassoLi> {
  const { acao, contaId, produtoId: raiz } = e.doc;
  const { aberto, base, alvo, idLi, f0 } = pai;
  const d = base.detalhe;
  const eco = ecoDoPaiLi(d, idLi, ativo);
  if (eco.kind === 'sem-copia') {
    linha(e, 'warn', 'sem-copia-segura', { contaId, produtoId: raiz, idLi, campo: eco.campo });
    const params = { rotulo: await rotuloDaRaiz(e), acao };
    return fim(erro({ codigo: CODIGO_ANUNCIO_LI.semCopiaSegura, params }, f0));
  }
  const impressao = impressaoDoStatusLi(d, eco, {
    idLi,
    despacho: e.posse.despacho,
    agoraMs: e.deps.agoraMs(),
  });
  let r: Awaited<ReturnType<typeof escreverCorpoProdutoLi>>;
  try {
    r = await escreverCorpoProdutoLi(
      aberto.motor,
      { familia: raiz, alvo, produto: eco.produto, mudaAtivo: true },
      base,
      () => e.reservar([{ mapa: 'emEscrita', produtoId: raiz, por: impressao }]),
    );
  } catch (err) {
    const f = await falhaDaEscritaAnuncioLi(e, aberto, { alvo }, err);
    if (f === null) throw err;
    if (f.kind === 'credencial') {
      const params = { conta: nomeDaLojaAnuncioLi(aberto, contaId) };
      return fim(erro({ codigo: CODIGO_ANUNCIO_LI.credencial, params }, []));
    }
    const params = { rotulo: await rotuloDaRaiz(e), status: f.status };
    return fim(erro({ codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja, params }, []));
  }
  switch (r.kind) {
    case 'nao-enviado': {
      if (r.motivo === 'alvo-invalido') {
        linha(e, 'error', 'alvo-invalido', { contaId, produtoId: raiz });
        return fim(erro({ codigo: CODIGO_ANUNCIO_LI.falhaInterna, params: { acao } }, f0));
      }
      const simulacao = [nota(CODIGO_NOTA_ANUNCIO_LI.simulacao, { n: 1 })];
      return fim({ estado: ESTADO_ANUNCIO_LI.simulado, fatos: f0, notas: simulacao });
    }
    case 'sem-restauracao': {
      const params = { rotulo: await rotuloDaRaiz(e), acao };
      return fim(erro({ codigo: CODIGO_ANUNCIO_LI.semCopiaSegura, params }, f0));
    }
    case 'enviado':
      break;
  }

  // The read-back, judged by the brake on the fingerprint just reserved.
  const volta = await lerCorpoDeVoltaLi(aberto.motor, alvo);
  if (!volta.verificado) return olhar();
  const tirarImpressao: FatoAnuncioLi = { mapa: 'emEscrita', produtoId: raiz, tirar: impressao };
  const deVolta = conferirFreioLi(impressao, volta.detalhe, idLi);
  switch (deVolta.kind) {
    case 'olhar-de-novo':
      return olhar();
    case 'mudou':
      return olhar([{ mapa: 'emEscrita', produtoId: raiz, por: { ...impressao, vezes: 1 } }]);
    case 'livre':
    case 'conferido':
      if (volta.detalhe.ativo === ativo) return fim(concluido(acao, [tirarImpressao], []));
      // Not applied yet: the next look decides. A show may still appear, so its fingerprint stays
      // and a Pausar taking the job over waits it out before it reads; a hide is only sent again.
      return ativo ? olhar() : olhar([tirarImpressao]);
  }
}

/** The `pausar` step (module header). */
async function executarPausar(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  const { acao } = e.doc;
  const idLi = idLiDaRaiz(e);
  const foraDaLoja = [nota(CODIGO_NOTA_ANUNCIO_LI.jaForaDaLoja, {})];
  // Created hidden, never linked yet: nothing of it can be on sale.
  if (idLi === null) return fim(concluido(acao, [], foraDaLoja));

  const pai = await lerPaiLi(e, idLi, 'produto-completo');
  if (pai.kind === 'ausente') return fim(concluido(acao, pai.fatos, foraDaLoja));
  if (pai.kind === 'desfecho') return pai.desfecho;
  const d = pai.base.detalhe;
  const { f0 } = pai;
  if (d.removido === true || d.ativo === false) return fim(concluido(acao, f0, foraDaLoja));
  if (d.bloqueado === true) return erroDoPai(e, CODIGO_ANUNCIO_LI.produtoBloqueado, idLi, f0);
  if (e.passo.pausas >= MAX_OLHADAS_STATUS_LI) {
    return fim(erro({ codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu, params: { acao } }, f0));
  }
  return enviarAtivoLi(e, pai, false);
}

/** An ERP variation of the root linked for this conta to a store product outside the trash. */
interface FilhoVinculadoLi {
  readonly erpId: string;
  readonly idLi: number;
}

/** The root's ERP variations naming the conta, on the manual push's index, each by its own links. */
async function filhosVinculadosLi(e: EntradaDoPassoLi): Promise<FilhoVinculadoLi[]> {
  const { contaId, produtoId: raiz } = e.doc;
  const [campoPai, campoContas] = CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI;
  const snap = await produtoCollection
    .ref(e.db, {})
    .where(campoPai, '==', raiz)
    .where(campoContas, 'array-contains', contaId)
    .select(campoPai)
    .get();
  const lidos = await Promise.all(
    snap.docs.map(async (doc) => ({
      erpId: doc.id,
      v: vinculoPublicadoLi(contaId, await lerVinculosDoProdutoLi(e.db, doc.id)),
    })),
  );
  return lidos.flatMap(({ erpId, v }) =>
    v.tipo === 'vinculado' && !v.removido ? [{ erpId, idLi: v.idLi }] : [],
  );
}

const precoDaLinhaAcimaDeZeroLi = (r: ResultadoIdPrecoLi | undefined) =>
  r?.tipo === 'linha' && precoAcimaDeZeroLi(r.linha.cheio);

/** The `gate` step (module header). Writes nothing to the store. */
async function executarGate(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  const { acao, produtoId: raiz } = e.doc;
  const idLi = idLiDaRaizNaLoja(e);
  const pai = await lerPaiLi(e, idLi, 'produto-imagens');
  if (pai.kind === 'ausente') {
    return erroDoPai(e, CODIGO_ANUNCIO_LI.produtoNaoEncontrado, idLi, pai.fatos);
  }
  if (pai.kind === 'desfecho') return pai.desfecho;
  const d = pai.base.detalhe;
  const { f0 } = pai;
  if (d.removido === true) return erroDoPai(e, CODIGO_ANUNCIO_LI.produtoRemovido, idLi, f0);
  if (d.bloqueado === true) return erroDoPai(e, CODIGO_ANUNCIO_LI.produtoBloqueado, idLi, f0);
  if (d.ativo === true) return fim(concluido(acao, f0, []));
  const ids = idsDosFilhosLi(d);
  if (ids === null) return olhar(f0);

  const naLoja = (await filhosVinculadosLi(e)).filter((c) => ids.includes(c.idLi));
  const crido = (c: FilhoVinculadoLi) =>
    Object.hasOwn(e.doc.ocultos, c.erpId) && e.doc.ocultos[c.erpId] === c.idLi;
  if (!naLoja.some((c) => !crido(c))) {
    const codigo = CODIGO_RECUSA_ANUNCIO_LI.envioNaoTerminou;
    const problema = { produtoId: raiz, codigo, mensagem: mensagemRecusaAnuncioLi(codigo, {}) };
    return fim(erro({ codigo: CODIGO_ANUNCIO_LI.conferencia, params: { acao } }, f0, [problema]));
  }

  const lidos = ids.slice(0, MAX_IDS_SET_PRECO_LI);
  const resposta = await lerPrecosPorIdLi(pai.aberto.contexto.leitura, lidos);
  const porId = new Map(resposta.dados.resultados.map((r) => [r.id, r.resultado]));
  const aConferir = new Set([
    ...lidos.filter((id) => !precoDaLinhaAcimaDeZeroLi(porId.get(String(id)))),
    ...ids.slice(MAX_IDS_SET_PRECO_LI),
    ...naLoja.filter(crido).map((c) => c.idLi),
  ]);
  const gate = {
    ids,
    aConferir: [...aConferir].sort((a, b) => a - b),
    voltas: e.doc.gate?.voltas ?? 0,
  };
  return { kind: 'feito', fatos: f0, decisoes: { gate }, notas: [], estagioTerminado: true };
}

/** The `conferir-filho` step (module header): the first variation still to check. */
async function executarConferirFilho(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  const gate = e.doc.gate;
  const [id, ...resto] = gate?.aConferir ?? [];
  if (gate === null || id === undefined) {
    throw new TypeError('anuncio: nenhuma variação a conferir');
  }
  const aberto = await e.abrirMotor();
  const alvo: AlvoLi = { contaId: e.doc.contaId, recurso: id };
  const base = await lerBaseAnuncioLi(aberto.motor, alvo, 'produto-imagens');
  // Gone, in the trash or hidden: nothing of it is on sale.
  if (base.kind === 'lida' && base.detalhe.removido !== true && base.detalhe.ativo !== false) {
    const d = base.detalhe;
    const params = { rotulo: rotuloDoFilhoNaLojaLi(d, id) };
    if (!precoAcimaDeZeroLi(d.preco_cheio)) {
      return fim(erro({ codigo: CODIGO_ANUNCIO_LI.filhoSemPreco, params }, []));
    }
    if (d.estoque_gerenciado !== true) {
      return fim(erro({ codigo: CODIGO_ANUNCIO_LI.filhoSemEstoqueGerenciado, params }, []));
    }
  }
  const decisoes = { gate: { ...gate, aConferir: resto } };
  return { kind: 'feito', fatos: [], decisoes, notas: [], estagioTerminado: true };
}

/** The `mostrar-pai` step (module header). */
async function executarMostrarPai(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  const { acao } = e.doc;
  const idLi = idLiDaRaizNaLoja(e);
  const pai = await lerPaiLi(e, idLi, 'produto-completo');
  if (pai.kind === 'ausente') {
    return erroDoPai(e, CODIGO_ANUNCIO_LI.produtoNaoEncontrado, idLi, pai.fatos);
  }
  if (pai.kind === 'desfecho') return pai.desfecho;
  const d = pai.base.detalhe;
  const { f0 } = pai;
  if (d.removido === true) return erroDoPai(e, CODIGO_ANUNCIO_LI.produtoRemovido, idLi, f0);
  if (d.bloqueado === true) return erroDoPai(e, CODIGO_ANUNCIO_LI.produtoBloqueado, idLi, f0);
  // Someone showed it meanwhile.
  if (d.ativo === true) return fim(concluido(acao, f0, []));

  // Another variation list than the gate saw (an unreadable one included): back to the gate.
  const ids = idsDosFilhosLi(d);
  const gate = e.doc.gate;
  if (ids === null || !mesmosIdsLi(ids, gate?.ids ?? [])) {
    const voltas = (gate?.voltas ?? 0) + 1;
    if (voltas > MAX_VOLTAS_GATE_LI) {
      return fim(erro({ codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu, params: { acao } }, f0));
    }
    const decisoes = { gate: { ids: [], aConferir: [], voltas } };
    return { kind: 'feito', fatos: f0, decisoes, notas: [], estagioTerminado: false };
  }
  if (e.passo.pausas >= MAX_OLHADAS_STATUS_LI) {
    return fim(erro({ codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu, params: { acao } }, f0));
  }
  return enviarAtivoLi(e, pai, true);
}

/** Pausar: one step, on the main product only. */
export const ACAO_PAUSAR_LI: AcaoConstruidaLi = {
  conferirNoInicio: conferirNoInicioStatus(ACAO_ANUNCIO_LI.pausar),
  passos: { [ETAPA_ANUNCIO_LI.pausar]: { executar: executarPausar } },
};

/** Reativar: the gate over the store's variations, then the main product shown. */
export const ACAO_REATIVAR_LI: AcaoConstruidaLi = {
  conferirNoInicio: conferirNoInicioStatus(ACAO_ANUNCIO_LI.reativar),
  passos: {
    [ETAPA_ANUNCIO_LI.gate]: { executar: executarGate },
    [ETAPA_ANUNCIO_LI.conferirFilho]: { executar: executarConferirFilho },
    [ETAPA_ANUNCIO_LI.mostrarPai]: { executar: executarMostrarPai },
  },
};
