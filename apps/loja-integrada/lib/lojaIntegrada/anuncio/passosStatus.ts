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
 *
 * An Enviar with "Mostrar na loja" ends with the same three steps, with these differences: the main
 * product's store id is the one this run knows (a product it created included); the gate also reads
 * the run's own variations its index query does not return yet; a main product already shown at the
 * gate goes on to `mostrar-pai`; one still hidden is not shown (`sem-fotos`) while the ERP has a
 * product photo and the store shows none of ours, but a listing dry run does not ask; and a shown
 * main product's end mirrors its link documents, marks the produto published, takes it out of
 * `ocultos`, ends its pause, and is the Enviar's own end (`com-problemas` when a variation's problem
 * was recorded). Under a listing dry run that end is `simulado`, or `com-problemas` when a problem was
 * recorded, and a main product found shown is neither mirrored, marked published nor taken out of
 * `ocultos`, and keeps its pause.
 */
import { produtoCollection } from '@delfrance/data/admin/collections';
import { marcarProdutoPublicado } from '@delfrance/data/admin/produtos';
import {
  type ProdutoCompletoDetalheLi,
  type ResultadoIdPrecoLi,
  lerImagensDaListaLi,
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
  mensagemNotaAnuncioLi,
  mensagemRecusaAnuncioLi,
  preflightStatusLi,
  temFotoNossaNaLojaLi,
  vinculoPublicadoLi,
} from '@delfrance/schemas';

import {
  type LeituraDoDetalheLi,
  escreverCorpoProdutoLi,
  lerBaseAnuncioLi,
  lerCorpoDeVoltaLi,
} from '../core/escrita';
import { type AlvoLi, MODO_LI } from '../core/valvulas';
import { lerVinculosDoProdutoLi } from '../estoque/leituraEstoqueErp';
import { CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI } from '../produtos/envioManualLi';
import { idLiCriadoLi, simulacaoLi } from './criacaoAnuncio';
import { crencasDoAnuncioLi } from './decidirPasso';
import type {
  AcaoConstruidaLi,
  DesfechoDoPassoLi,
  EntradaComMotorLi,
  EntradaDoPassoLi,
} from './despachoAnuncio';
import { ausenteNoErp, fimDoEnviar } from './desfechoEnviar';
import { ecoDoPaiLi } from './ecoAnuncio';
import { contarFotosDoErpLi, modoDoEnviarLi } from './entradaEnviar';
import {
  lerContaDoPreflightLi,
  lerProdutoBrutoLi,
  membroDoStatusLi,
  rotuloDaRaizLi,
} from './entradaStatus';
import type {
  ErroDoFimLi,
  FatoAnuncioLi,
  FimAnuncioLi,
  NotaAnuncioLi,
  ProblemaAnuncioLi,
} from './estadoAnuncio';
import {
  falhaDaEscritaAnuncioLi,
  linhaDeAvisoAnuncioLi,
  linhaDeErroAnuncioLi,
  nomeDaLojaAnuncioLi,
} from './falhaDaEscritaAnuncio';
import {
  conferirFreioLi,
  faltaParaMostrarLi,
  impressaoDoStatusLi,
  precoAcimaDeZeroLi,
} from './freio';
import {
  type LeituraDoMembroLi,
  type MembroLidoLi,
  espelharMembroLi,
  idsDosFilhosLi,
  lerMembroLi,
  olharLi,
} from './membroLido';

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

type AcaoDeStatusLi = typeof ACAO_ANUNCIO_LI.pausar | typeof ACAO_ANUNCIO_LI.reativar;

const fim = (f: FimAnuncioLi): DesfechoDoPassoLi => ({ kind: 'fim', fim: f });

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

/** The root's ERP label for a sentence (`rotuloDaRaizLi`). */
const rotuloDaRaiz = (e: EntradaDoPassoLi): Promise<string> =>
  rotuloDaRaizLi(e.db, e.doc.produtoId);

/** The root member's store id, as the run's first task found it (`null`: not in the store). */
function idLiDaRaiz(e: EntradaDoPassoLi): number | null {
  const membro = e.doc.membros.find((m) => m.produtoId === e.doc.produtoId);
  if (membro === undefined) throw new TypeError('anuncio: o produto principal não é membro');
  return membro.idLi;
}

/**
 * The root's store id for a gate or photo step, which never runs for a root with no store id: a
 * Reativar's from its member ({@link idLiDaRaiz}); an Enviar's as this run knows it, a root it
 * created included, else as its link names it.
 */
async function idLiDaRaizNaLoja(e: EntradaDoPassoLi): Promise<number> {
  const idLi =
    e.doc.acao === ACAO_ANUNCIO_LI.enviar
      ? ((await idLiCriadoLi(e, e.doc.produtoId)) ?? idLiDoVinculoDaRaiz(e))
      : idLiDaRaiz(e);
  if (idLi === null) throw new TypeError('anuncio: o produto principal não está na loja');
  return idLi;
}

/**
 * The store id the root's link names, for an Enviar's root that left `ocultos`: an earlier dispatch
 * of the same step showed it (a task delivered twice). The link lands before `ocultos` does.
 */
function idLiDoVinculoDaRaiz(e: EntradaDoPassoLi): number | null {
  const v = vinculoPublicadoLi(e.doc.contaId, e.vinculosDaRaiz);
  return v.tipo === 'vinculado' ? v.idLi : null;
}

/**
 * The end of a step that found the main product shown. A Pausar's and a Reativar's `concluido`; an
 * Enviar's (module header) mirrors the root's link documents, marks the produto published (a lost
 * race to another writer logs and is not retried; a failure throws and the task retries), takes the
 * root out of `ocultos` and ends its pause — under a listing dry run none of these, and its dry-run
 * end.
 */
async function mostradoLi(
  e: EntradaComMotorLi,
  idLi: number,
  d: ProdutoCompletoDetalheLi,
  fatos: readonly FatoAnuncioLi[],
  notas: readonly NotaAnuncioLi[],
): Promise<DesfechoDoPassoLi> {
  const { acao, contaId, produtoId: raiz } = e.doc;
  if (acao !== ACAO_ANUNCIO_LI.enviar) return fim(concluido(acao, fatos, notas));
  if (modoDoEnviarLi(e.deps.ambiente, contaId, raiz) !== MODO_LI.on) {
    return fimDoEnviarSimuladoLi(e, fatos, notas);
  }
  await espelharMembroLi(e, { produtoId: raiz, idLi, pai: true }, d);
  await marcarProdutoPublicado(e.db, raiz);
  const f = fimDoEnviar(e, {}, notas);
  const mostrado: FatoAnuncioLi = { mapa: 'ocultos', produtoId: raiz, tirar: idLi };
  return fim({
    ...f,
    pausado: false,
    fatos: [...fatos, mostrado, ...f.fatos],
    notas: [...notas, ...f.notas],
  });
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

const mesmosIdsLi = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/** A store variation's label: its SKU, else its store id. */
function rotuloDoFilhoNaLojaLi(d: ProdutoCompletoDetalheLi, id: number): string {
  return typeof d.sku === 'string' && d.sku.trim() !== '' ? d.sku : String(id);
}

type LeituraDoPaiLi<L extends LeituraDoDetalheLi> = Exclude<
  LeituraDoMembroLi<L>,
  { readonly kind: 'identidade' | 'perdido' }
>;

/** The main product's deciding GET, then identity, then the brake on the stored fingerprint. */
async function lerPaiLi<L extends LeituraDoDetalheLi>(
  e: EntradaComMotorLi,
  idLi: number,
  leitura: L,
): Promise<LeituraDoPaiLi<L>> {
  const r = await lerMembroLi(e, { produtoId: e.doc.produtoId, idLi, paiIdLi: null }, leitura);
  switch (r.kind) {
    case 'identidade': {
      const params = { rotulo: await rotuloDaRaiz(e), pai: true };
      const desfecho = fim(erro({ codigo: CODIGO_ANUNCIO_LI.familiaDiferente, params }, []));
      return { kind: 'desfecho', desfecho };
    }
    case 'perdido': {
      const params = { rotulo: await rotuloDaRaiz(e), campo: r.campo };
      const desfecho = fim(erro({ codigo: CODIGO_ANUNCIO_LI.dadoPerdido, params }, r.fatos));
      return { kind: 'desfecho', desfecho };
    }
    case 'ausente':
    case 'desfecho':
    case 'lido':
      return r;
  }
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
 * The main product as a gate, show or photo step reads it: {@link lerPaiLi} on the root's store id,
 * and the step's end when the store has it no more, in the trash or blocked.
 */
export async function lerPaiNaLojaLi<L extends LeituraDoDetalheLi>(
  e: EntradaComMotorLi,
  leitura: L,
): Promise<MembroLidoLi<L> | DesfechoDoPassoLi> {
  const idLi = await idLiDaRaizNaLoja(e);
  const pai = await lerPaiLi(e, idLi, leitura);
  if (pai.kind === 'ausente') {
    return erroDoPai(e, CODIGO_ANUNCIO_LI.produtoNaoEncontrado, idLi, pai.fatos);
  }
  if (pai.kind === 'desfecho') return pai.desfecho;
  const { removido, bloqueado } = pai.base.detalhe;
  if (removido === true) return erroDoPai(e, CODIGO_ANUNCIO_LI.produtoRemovido, idLi, pai.f0);
  if (bloqueado === true) return erroDoPai(e, CODIGO_ANUNCIO_LI.produtoBloqueado, idLi, pai.f0);
  return pai;
}

/**
 * ONE PUT of the main product with every value the store holds and `ativo` set, then its read-back
 * judged by the brake on the fingerprint reserved right before the PUT.
 */
async function enviarAtivoLi(
  e: EntradaComMotorLi,
  pai: MembroLidoLi<'produto-completo'>,
  ativo: boolean,
): Promise<DesfechoDoPassoLi> {
  const { acao, contaId, produtoId: raiz } = e.doc;
  const { aberto, base, alvo, idLi, f0 } = pai;
  const d = base.detalhe;
  const eco = ecoDoPaiLi(d, idLi, ativo);
  if (eco.kind === 'sem-copia') {
    const meta = { contaId, produtoId: raiz, idLi, campo: eco.campo };
    linhaDeAvisoAnuncioLi(e.deps, 'sem-copia-segura', meta);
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
        linhaDeErroAnuncioLi(e.deps, 'alvo-invalido', { contaId, produtoId: raiz });
        return fim(erro({ codigo: CODIGO_ANUNCIO_LI.falhaInterna, params: { acao } }, f0));
      }
      if (acao === ACAO_ANUNCIO_LI.enviar) return fimDoEnviarSimuladoLi(e, f0, []);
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
  if (!volta.verificado) return olharLi();
  const tirarImpressao: FatoAnuncioLi = { mapa: 'emEscrita', produtoId: raiz, tirar: impressao };
  const deVolta = conferirFreioLi(impressao, volta.detalhe, idLi);
  switch (deVolta.kind) {
    case 'olhar-de-novo':
      return olharLi();
    case 'mudou':
      return olharLi([{ mapa: 'emEscrita', produtoId: raiz, por: { ...impressao, vezes: 1 } }]);
    case 'livre':
    case 'conferido':
    case 'nao-guardou':
      if (volta.detalhe.ativo === ativo) {
        return mostradoLi(e, idLi, volta.detalhe, [tirarImpressao], []);
      }
      // Not applied yet: the next look decides. A show may still appear, so its fingerprint stays
      // and a Pausar taking the job over waits it out before it reads; a hide is only sent again.
      return ativo ? olharLi() : olharLi([tirarImpressao]);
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

/**
 * The root's ERP variations naming the conta, on the manual push's index, and under an Enviar the
 * run's own variations too (one it created may not carry the index's field yet), each by its own
 * links.
 */
async function filhosVinculadosLi(e: EntradaDoPassoLi): Promise<FilhoVinculadoLi[]> {
  const { acao, contaId, membros, produtoId: raiz } = e.doc;
  const [campoPai, campoContas] = CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI;
  const snap = await produtoCollection
    .ref(e.db, {})
    .where(campoPai, '==', raiz)
    .where(campoContas, 'array-contains', contaId)
    .select(campoPai)
    .get();
  const erpIds = snap.docs.map((doc) => doc.id);
  if (acao === ACAO_ANUNCIO_LI.enviar) {
    for (const m of membros) {
      if (m.produtoId !== raiz && !erpIds.includes(m.produtoId)) erpIds.push(m.produtoId);
    }
  }
  const lidos = await Promise.all(
    erpIds.map(async (erpId) => ({
      erpId,
      v: vinculoPublicadoLi(contaId, await lerVinculosDoProdutoLi(e.db, erpId)),
    })),
  );
  return lidos.flatMap(({ erpId, v }) =>
    v.tipo === 'vinculado' && !v.removido ? [{ erpId, idLi: v.idLi }] : [],
  );
}

const precoDaLinhaAcimaDeZeroLi = (r: ResultadoIdPrecoLi | undefined) =>
  r?.tipo === 'linha' && precoAcimaDeZeroLi(r.linha.cheio);

/**
 * What an Enviar checks of a main product the store does not show yet: with a product photo in the
 * ERP, whether its file is usable or not, one of ours must stand in the store. `null`: it does, the
 * ERP has none, or nothing is going to be shown (a dry run). A photo list that does not read is
 * looked at again.
 */
async function semFotoNossaLi(
  e: EntradaDoPassoLi,
  { base, idLi, f0 }: MembroLidoLi<'produto-imagens'>,
): Promise<DesfechoDoPassoLi | null> {
  const { contaId, produtoId: raiz, fotos } = e.doc;
  if (modoDoEnviarLi(e.deps.ambiente, contaId, raiz) !== MODO_LI.on) return null;
  const imagens = lerImagensDaListaLi(base.detalhe.imagens);
  if (imagens.leitura !== 'ok') return olharLi(f0);
  if (temFotoNossaNaLojaLi(fotos, idLi, imagens.itens)) return null;
  const noErp = await contarFotosDoErpLi(e.db, raiz);
  if (noErp === null) return ausenteNoErp(e, raiz, f0);
  return noErp > 0 ? fim(erro({ codigo: CODIGO_ANUNCIO_LI.semFotos, params: {} }, f0)) : null;
}

/** The `gate` step (module header). Writes nothing to the store. */
async function executarGate(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  const { acao, produtoId: raiz } = e.doc;
  const pai = await lerPaiNaLojaLi(e, 'produto-imagens');
  if (pai.kind !== 'lido') return pai;
  const d = pai.base.detalhe;
  const { f0 } = pai;
  if (d.ativo === true) {
    // An Enviar's end reads the complete detail: `mostrar-pai` takes it from here.
    if (acao !== ACAO_ANUNCIO_LI.enviar) return fim(concluido(acao, f0, []));
    return { kind: 'feito', fatos: f0, decisoes: {}, notas: [], estagioTerminado: true };
  }
  const ids = idsDosFilhosLi(d);
  if (ids === null) return olharLi(f0);
  const semFoto = acao === ACAO_ANUNCIO_LI.enviar ? await semFotoNossaLi(e, pai) : null;
  if (semFoto !== null) return semFoto;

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
    switch (faltaParaMostrarLi(d)) {
      case 'preco':
        return fim(erro({ codigo: CODIGO_ANUNCIO_LI.filhoSemPreco, params }, []));
      case 'estoque':
        return fim(erro({ codigo: CODIGO_ANUNCIO_LI.filhoSemEstoqueGerenciado, params }, []));
      case null:
        break;
    }
  }
  const decisoes = { gate: { ...gate, aConferir: resto } };
  return { kind: 'feito', fatos: [], decisoes, notas: [], estagioTerminado: true };
}

/**
 * An Enviar's end under a listing dry run: `com-problemas` when a problem was recorded, else
 * `simulado` with the main product in the dry-run note. The run's problems, and its earlier steps'
 * simulated items, are the stored ones.
 */
async function fimDoEnviarSimuladoLi(
  e: EntradaComMotorLi,
  fatos: readonly FatoAnuncioLi[],
  notas: readonly NotaAnuncioLi[],
): Promise<DesfechoDoPassoLi> {
  const f = fimDoEnviar(e, {}, notas);
  if (f.estado === ESTADO_ANUNCIO_LI.erro) {
    return fim({ ...f, fatos: [...fatos, ...f.fatos], notas: [...notas, ...f.notas] });
  }
  const n = simulacaoLi(e, await rotuloDaRaiz(e));
  return fim({ estado: ESTADO_ANUNCIO_LI.simulado, fatos, notas: [...notas, n] });
}

/** The `mostrar-pai` step (module header). */
async function executarMostrarPai(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  const { acao } = e.doc;
  const pai = await lerPaiNaLojaLi(e, 'produto-completo');
  if (pai.kind !== 'lido') return pai;
  const d = pai.base.detalhe;
  const { f0, idLi } = pai;
  // Someone showed it meanwhile.
  if (d.ativo === true) return mostradoLi(e, idLi, d, f0, []);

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
