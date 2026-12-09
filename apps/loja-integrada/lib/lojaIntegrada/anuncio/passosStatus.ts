/**
 * The steps of a Pausar (master plan step 11). They touch ONLY the main product, and no price, stock
 * or measure rule ever keeps a person from taking it off the store.
 *
 * At `seq` 0 the action checks the ERP once (Firestore only): the status pre-flight, and the root as
 * the run's one member, with the store id its link names. Every later step reads that id from the
 * member, so a link changed mid-run is not followed.
 *
 * The `pausar` step, on every dispatch: the main product's deciding GET; identity first (another id,
 * or not a main product, ends the job); then the brake on any fingerprint a dead write left; then what
 * the store already shows; then, only while it is still visible, ONE PUT that repeats every value the
 * store holds with `ativo: false`, its fingerprint reserved right before it, and the read-back judged
 * by the same brake. A store that keeps showing it after three looks ends the job.
 */
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  type CodigoNotaAnuncioLi,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  type ParamsNotaAnuncioLi,
  TIPO_PRODUTO_LI,
  mensagemNotaAnuncioLi,
  preflightStatusLi,
  rotuloDoProdutoErpLi,
  vinculoPublicadoLi,
} from '@delfrance/schemas';

import { escreverCorpoProdutoLi, lerBaseAnuncioLi, lerCorpoDeVoltaLi } from '../core/escrita';
import type { AlvoLi } from '../core/valvulas';
import { crencasDoAnuncioLi } from './decidirPasso';
import type {
  AcaoConstruidaLi,
  DesfechoDoPassoLi,
  EntradaComMotorLi,
  EntradaDoPassoLi,
  ExecutorDePassoLi,
} from './despachoAnuncio';
import { ecoDoPaiLi } from './ecoAnuncio';
import { lerContaDoPreflightLi, lerProdutoBrutoLi, membroDoStatusLi } from './entradaStatus';
import type { ErroDoFimLi, FatoAnuncioLi, FimAnuncioLi, NotaAnuncioLi } from './estadoAnuncio';
import { falhaDaEscritaAnuncioLi, nomeDaLojaAnuncioLi } from './falhaDaEscritaAnuncio';
import { type EmEscritaAnuncioLi, conferirFreioLi, impressaoDoStatusLi } from './freio';

/**
 * The slowest one step of either action, every store call at its whole deadline: the deciding GET
 * (two pacer intervals and a read), the PUT, and the read-back or, after a PUT refused with 401/403,
 * the confirming read in its place.
 */
export const PIOR_PASSO_ANUNCIO_LI_MS = 68_000;

/** Looks at a store that keeps showing the product before the job gives up. */
const MAX_OLHADAS_STATUS_LI = 3;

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
  acao: AcaoDeStatusLi,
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

function erro(e: ErroDoFimLi, fatos: readonly FatoAnuncioLi[]): FimAnuncioLi {
  return { estado: ESTADO_ANUNCIO_LI.erro, fatos, notas: [], problemas: [], ...e };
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

/** The `pausar` step (module header). */
async function executarPausar(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  const acao = ACAO_ANUNCIO_LI.pausar;
  const raiz = e.doc.produtoId;
  const { contaId } = e.doc;
  const idLi = idLiDaRaiz(e);
  const foraDaLoja = [nota(CODIGO_NOTA_ANUNCIO_LI.jaForaDaLoja, {})];
  // Created hidden, never linked yet: nothing of it can be on sale.
  if (idLi === null) return fim(concluido(acao, [], foraDaLoja));

  const alvo: AlvoLi = { contaId, recurso: idLi };
  const entrada = entradaDaRaiz(e);
  const tirarEntrada: FatoAnuncioLi[] =
    entrada === undefined ? [] : [{ mapa: 'emEscrita', produtoId: raiz, tirar: entrada }];
  const aberto = await e.abrirMotor();
  const base = await lerBaseAnuncioLi(aberto.motor, alvo, 'produto-completo');
  if (base.kind === 'ausente') return fim(concluido(acao, tirarEntrada, foraDaLoja));
  const d = base.detalhe;
  if (d.id !== idLi || d.tipo !== TIPO_PRODUTO_LI.atributo) {
    const params = { rotulo: await rotuloDaRaiz(e), pai: true };
    return fim(erro({ codigo: CODIGO_ANUNCIO_LI.familiaDiferente, params }, []));
  }

  const freio = conferirFreioLi(entrada, d, idLi);
  if (freio.kind === 'olhar-de-novo') return olhar();
  if (freio.kind === 'mudou' && entrada !== undefined) {
    if (freio.vezes === 0) {
      return olhar([{ mapa: 'emEscrita', produtoId: raiz, por: { ...entrada, vezes: 1 } }]);
    }
    const params = { rotulo: await rotuloDaRaiz(e), campo: freio.campo };
    return fim(erro({ codigo: CODIGO_ANUNCIO_LI.dadoPerdido, params }, tirarEntrada));
  }
  const f0 = tirarEntrada;
  if (d.removido === true) return fim(concluido(acao, f0, foraDaLoja));
  if (d.bloqueado === true) {
    const params = { rotulo: await rotuloDaRaiz(e), id: idLi };
    return fim(erro({ codigo: CODIGO_ANUNCIO_LI.produtoBloqueado, params }, f0));
  }
  if (d.ativo === false) return fim(concluido(acao, f0, foraDaLoja));
  if (e.passo.pausas >= MAX_OLHADAS_STATUS_LI) {
    return fim(erro({ codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu, params: { acao } }, f0));
  }

  const eco = ecoDoPaiLi(d, idLi, false);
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
      // Not applied yet when it still shows the product: the next look decides.
      return volta.detalhe.ativo === false
        ? fim(concluido(acao, [tirarImpressao], []))
        : olhar([tirarImpressao]);
  }
}

const PAUSAR: ExecutorDePassoLi = { executar: executarPausar };

/** Pausar: one step, on the main product only. */
export const ACAO_PAUSAR_LI: AcaoConstruidaLi = {
  conferirNoInicio: conferirNoInicioStatus(ACAO_ANUNCIO_LI.pausar),
  passos: { [ETAPA_ANUNCIO_LI.pausar]: PAUSAR },
};
