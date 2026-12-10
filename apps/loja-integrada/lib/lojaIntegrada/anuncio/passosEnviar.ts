/**
 * The Enviar's steps over products already in the store (master plan step 11): `conferir-cadastro`
 * and the `corpo` of the main product and of each linked variation. A step the Enviar reaches that
 * has no executor here ends the job in the dispatch (`passo-nao-construido`).
 *
 * `corpo`, at most ONE store write per task: the member's ERP side, read at the task; its deciding
 * GET, identity and the brake (`lerMembroLi`); the trash and the block; the SKU, exactly; for the
 * main product its grades and the card's category and brand against the store's lists (one list per
 * task, the stage then runs again); the body (`corpoEdicao.ts`); then, only when a field differs,
 * the reservation, the PUT and its read-back, judged by the brake on the fingerprint just reserved.
 * A field the store holds with a third, non-empty value is noted (`loja-nao-guardou`) and is no
 * reason for another write. A variation the run created hidden is not edited here. After the
 * deciding GET and after a verified read-back, the member's link documents mirror what the store
 * showed (`produtos/espelhoVinculoLi.ts`), except under a dry run. A variation whose edit settled
 * with no problem then gets its price and stock tasks (`tarefasDoFilho.ts`), before the checkpoint.
 * The main product's notes name the store's variations no member names, and each card field its
 * landed PUT changed in the store.
 *
 * A refusal of the main product ends the job; a variation's is recorded as a problem and the chain
 * goes on, and the job then ends `com-problemas`. The credential, an invalid target and a lost field
 * end the job for either, and every error end carries the problems already recorded.
 *
 * The description is the main product's only: the memory `descricaoNaLoja`, written only after a 2xx
 * of the write that carried the text, tells the store's own form of our text from a person's change
 * (`compararDescricaoLi`). The store's own form is repeated, never sent over.
 */
import { isTransientGrpcError } from '@delfrance/data/admin/grpcErrors';
import {
  type ProdutoAlteradoLi,
  type ProdutoCompletoDetalheLi,
  lerIdsDaListaLi,
} from '@delfrance/integrations-loja-integrada';
import {
  CAMPO_PRODUTO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  type CampoProdutoLi,
  type CodigoNotaAnuncioLi,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  type FichaAnuncioLi,
  type ParamsNotaAnuncioLi,
  RECURSO_URI_LI,
  campoProdutoLiSchema,
  camposDiferentesLi,
  compararDescricaoLi,
  idDoRecursoLi,
  mensagemNotaAnuncioLi,
  mensagemRecusaAnuncioLi,
} from '@delfrance/schemas';

import { valoresDoCorpoLi, valoresDoProdutoLi } from '../core/corpoAnuncioLi';
import { conferirCorpoLi, escreverCorpoProdutoLi, lerCorpoDeVoltaLi } from '../core/escrita';
import { FLUXO_LI, MODO_LI } from '../core/valvulas';
import { espelharVinculoLi } from '../produtos/espelhoVinculoLi';
import { cadastroPendenteLi, conferirCadastroLi } from './cadastroAnuncio';
import { type NotasDaEdicaoLi, edicaoErpDoFilhoLi, edicaoErpDoPaiLi } from './corpoEdicao';
import type {
  AcaoConstruidaLi,
  DecisoesDoPassoLi,
  DesfechoDoPassoLi,
  EntradaComMotorLi,
  EntradaDoPassoLi,
} from './despachoAnuncio';
import {
  conferirInicioDoEnviarLi,
  lerErpDoFilhoLi,
  lerErpDoPaiLi,
  modoDoEnviarLi,
} from './entradaEnviar';
import {
  type ErroDoFimLi,
  type FatoAnuncioLi,
  type FimAnuncioLi,
  type NotaAnuncioLi,
  type ProblemaAnuncioLi,
  juntarProblemasLi,
  mensagemDoErroLi,
} from './estadoAnuncio';
import {
  falhaDaEscritaAnuncioLi,
  linhaDeAvisoAnuncioLi,
  linhaDeErroAnuncioLi,
  nomeDaLojaAnuncioLi,
} from './falhaDaEscritaAnuncio';
import { conferirFreioLi, hashCurtoLi, impressaoDoCorpoLi } from './freio';
import {
  type LeituraDoMembroLi,
  type MembroLidoLi,
  idsDosFilhosLi,
  lerMembroLi,
  olharLi,
} from './membroLido';
import { type DesfechoDoFluxoLi, tarefasDoFilhoLi } from './tarefasDoFilho';

/**
 * The slowest one task of the listing queue: the main product's `corpo` that looks a pending
 * category or brand up, every store call at its whole deadline — the deciding GET (two write pacer
 * intervals and a read) and one catalogue list at its page ceiling (a read pacer interval and a read
 * per page). That task sends nothing; a task that writes is held to `PIOR_PASSO_ANUNCIO_LI_MS`.
 */
export const PIOR_PASSO_COM_CATALOGO_ANUNCIO_LI_MS = 244_000;

const fim = (f: FimAnuncioLi): DesfechoDoPassoLi => ({ kind: 'fim', fim: f });
const feito = (
  fatos: readonly FatoAnuncioLi[],
  notas: readonly NotaAnuncioLi[],
  decisoes: DecisoesDoPassoLi = {},
  estagioTerminado = true,
): DesfechoDoPassoLi => ({ kind: 'feito', fatos, decisoes, notas, estagioTerminado });

/** An error end of the Enviar with its own problems; the end stamp keeps those already recorded. */
function erro(
  x: ErroDoFimLi,
  fatos: readonly FatoAnuncioLi[],
  problemas: readonly ProblemaAnuncioLi[] = [],
): FimAnuncioLi {
  return { estado: ESTADO_ANUNCIO_LI.erro, fatos, notas: [], problemas, ...x };
}

/**
 * A note whose sentence names every item the card holds under its code, `caso` and `itens`; the
 * dispatch merges the items.
 */
function notaAcumuladaLi<C extends CodigoNotaAnuncioLi>(
  e: EntradaDoPassoLi,
  codigo: C,
  itens: readonly string[],
  params: (todos: readonly string[]) => ParamsNotaAnuncioLi[C],
  caso: string | null = null,
): NotaAnuncioLi {
  const guardada = e.doc.avisos.find((n) => n.codigo === codigo && n.caso === caso);
  const todos = [...new Set([...(guardada?.itens ?? []), ...itens])];
  return {
    codigo,
    caso,
    mensagem: mensagemNotaAnuncioLi(codigo, params(todos)),
    itens: [...itens],
  };
}

/** Note items that name fields, back in the fields' order. */
const camposDosItens = (itens: readonly string[]): CampoProdutoLi[] =>
  campoProdutoLiSchema.options.filter((c) => itens.includes(c));

const tirarCampo = (campos: readonly CampoProdutoLi[], campo: CampoProdutoLi) =>
  campos.filter((c) => c !== campo);

type FluxoDaTarefaLi = typeof FLUXO_LI.preco | typeof FLUXO_LI.estoque;

/** What the card says of one flow of one variation; one note per flow and outcome. */
function notaDoFluxoLi(
  e: EntradaDoPassoLi,
  fluxo: FluxoDaTarefaLi,
  desfecho: DesfechoDoFluxoLi,
  sku: string,
): NotaAnuncioLi[] {
  const N = CODIGO_NOTA_ANUNCIO_LI;
  switch (desfecho) {
    case 'na-fila': {
      const { baixarPreco: baixar } = e.doc.opcoes;
      const params = (t: readonly string[]): ParamsNotaAnuncioLi['na-fila'] =>
        fluxo === FLUXO_LI.preco ? { fluxo, n: t.length, baixar } : { fluxo, n: t.length };
      return [notaAcumuladaLi(e, N.naFila, [sku], params, fluxo)];
    }
    case 'desligado':
    case 'sem-tabela':
    case 'sem-deposito': {
      const motivo = desfecho;
      return [
        notaAcumuladaLi(
          e,
          N.fluxoNaoEnviado,
          [sku],
          () => ({ fluxo, motivo }),
          `${fluxo}:${motivo}`,
        ),
      ];
    }
    case 'fila-recusou':
      return [notaAcumuladaLi(e, N.filaRecusou, [sku], (t) => ({ fluxo, skus: t }), fluxo)];
    case 'sem-estoque-no-erp':
      return [notaAcumuladaLi(e, N.semEstoqueNoErp, [sku], (t) => ({ skus: t }))];
    case 'sumiu':
      return [];
  }
}

/** A variation whose edit settled: its price and stock tasks (`tarefasDoFilho.ts`) and their notes. */
async function filasDoFilhoLi(e: EntradaComMotorLi, quem: QuemLi): Promise<NotaAnuncioLi[]> {
  if (quem.pai) return [];
  const t = await tarefasDoFilhoLi(e, quem);
  if (t === null) return [];
  return [
    ...notaDoFluxoLi(e, FLUXO_LI.preco, t.preco, quem.sku),
    ...notaDoFluxoLi(e, FLUXO_LI.estoque, t.estoque, quem.sku),
  ];
}

/**
 * The store's variations under the main product that no member names, by store id; none when the
 * detail's list of variations does not read.
 */
function sobrasNaLojaLi(e: EntradaDoPassoLi, d: ProdutoCompletoDetalheLi): NotaAnuncioLi[] {
  const naLoja = idsDosFilhosLi(d);
  if (naLoja === null) return [];
  const membros = new Set(e.doc.membros.map((m) => m.idLi));
  const sobras = [...new Set(naLoja)].filter((id) => !membros.has(id)).sort((a, b) => a - b);
  if (sobras.length === 0) return [];
  const N = CODIGO_NOTA_ANUNCIO_LI;
  return [notaAcumuladaLi(e, N.sobrasNaLoja, sobras.map(String), (t) => ({ ids: t.map(Number) }))];
}

/** The card's fields whose comparison an Enviar's PUT may change on the main product. */
const CAMPOS_DA_FICHA_LI = [
  CAMPO_PRODUTO_LI.categorias,
  CAMPO_PRODUTO_LI.marca,
  CAMPO_PRODUTO_LI.destaque,
  CAMPO_PRODUTO_LI.usado,
] as const;

/**
 * The card's fields a landed, verified PUT of the main product changed in the store: one note each,
 * with the deciding read's value and ours. A field the store did not keep, or one our body leaves
 * empty, changed nothing. A PUT whose read-back did not verify is looked at again, and that look
 * finds nothing different: no note then.
 */
function trocadosNaLojaLi(
  d: ProdutoCompletoDetalheLi,
  produto: ProdutoAlteradoLi,
  mudados: readonly CampoProdutoLi[],
): NotaAnuncioLi[] {
  const naLoja = valoresDoProdutoLi(d);
  const corpo = valoresDoCorpoLi(produto);
  return CAMPOS_DA_FICHA_LI.flatMap((campo) => {
    const antes = naLoja[campo];
    const depois = corpo[campo];
    if (!mudados.includes(campo) || antes === undefined || depois == null) return [];
    const params = { campo, antes, depois };
    const N = CODIGO_NOTA_ANUNCIO_LI;
    return [
      {
        codigo: N.trocadoNaLoja,
        caso: campo,
        mensagem: mensagemNotaAnuncioLi(N.trocadoNaLoja, params),
        itens: [],
      },
    ];
  });
}

/** The member a step names, and the store id the run's first task found it with. */
function idLiDoMembro(e: EntradaDoPassoLi, produtoId: string): number {
  const idLi = e.doc.membros.find((m) => m.produtoId === produtoId)?.idLi ?? null;
  if (idLi === null) throw new TypeError('anuncio: membro sem produto na loja');
  return idLi;
}

/* -------------------------------------------------------------------------- */
/*                              conferir-cadastro                             */
/* -------------------------------------------------------------------------- */

/**
 * The card's category and brand, for a main product the store does not have yet; one list per task.
 * A product already in the store makes no call here: its own GET, in `corpo`, says what is pending.
 */
async function executarConferirCadastro(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  const { ficha, produtoId: raiz } = e.doc;
  if (ficha === null) throw new TypeError('anuncio: envio sem ficha');
  const naLoja = e.doc.membros.find((m) => m.produtoId === raiz)?.idLi ?? null;
  const pendente = cadastroPendenteLi(ficha, null, e.doc.cadastro);
  if (naLoja !== null || (pendente.categorias.length === 0 && pendente.marca === null)) {
    return feito([], []);
  }
  const c = await conferirCadastroLi(e, await e.abrirMotor(), pendente);
  switch (c.kind) {
    case 'pronto':
      return feito([], []);
    case 'lido':
      return feito([], [], { cadastro: c.cadastro }, false);
    case 'inexistente':
      return fim(erro(c.erro, []));
    case 'olhar':
      return olharLi();
  }
}

/* -------------------------------------------------------------------------- */
/*                                    corpo                                    */
/* -------------------------------------------------------------------------- */

/** One member of an edit, as its sentences name it. */
interface QuemLi {
  readonly produtoId: string;
  readonly idLi: number;
  readonly rotulo: string;
  /** Its SKU in the ERP. */
  readonly sku: string;
  readonly pai: boolean;
  /** A refusal of this member: the job's end for the main product, a problem for a variation. */
  readonly recusar: (x: ErroDoFimLi, fatos: readonly FatoAnuncioLi[]) => DesfechoDoPassoLi;
}

/** The `corpo` step (module header). */
async function executarCorpo(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  const { acao, contaId, execucao, seq, ficha, produtoId: raiz } = e.doc;
  const { produtoId, etapa } = e.passo;
  if (ficha === null) throw new TypeError('anuncio: envio sem ficha');
  if (e.crencas.ocultosCridos.has(produtoId)) {
    const ids = { contaId, produtoId: raiz, execucao, seq, acao, etapa, membro: produtoId };
    linhaDeErroAnuncioLi(e.deps, 'passo-nao-construido', ids);
    return fim(erro({ codigo: CODIGO_ANUNCIO_LI.falhaInterna, params: { acao } }, []));
  }
  return produtoId === raiz ? corpoDoPai(e, ficha) : corpoDoFilho(e, produtoId, ficha);
}

/** The member's ERP produto is gone: the family the run started from no longer stands. */
function ausenteNoErp(e: EntradaDoPassoLi, produtoId: string): DesfechoDoPassoLi {
  const codigo = CODIGO_RECUSA_ANUNCIO_LI.produtoAusente;
  const problema = { produtoId, codigo, mensagem: mensagemRecusaAnuncioLi(codigo, {}) };
  const x = { codigo: CODIGO_ANUNCIO_LI.conferencia, params: { acao: e.doc.acao } };
  return fim(erro(x, [], [problema]));
}

/** A variation's refusal, recorded; the chain goes on. */
function problemaDoFilho(
  e: EntradaDoPassoLi,
  produtoId: string,
  x: ErroDoFimLi,
  fatos: readonly FatoAnuncioLi[],
): DesfechoDoPassoLi {
  const problema = { produtoId, codigo: x.codigo, mensagem: mensagemDoErroLi(e.doc.acao, x) };
  return feito(fatos, [], { problemas: juntarProblemasLi(e.doc.problemas, [problema]) });
}

/**
 * The member's link documents mirror what the store just showed (`espelharVinculoLi`), never under
 * a dry run. A lost precondition, or a transient Firestore failure, is one line and no retry.
 */
async function espelharMembroLi(
  e: EntradaComMotorLi,
  quem: QuemLi,
  d: ProdutoCompletoDetalheLi,
): Promise<void> {
  const { contaId, produtoId: raiz } = e.doc;
  if (modoDoEnviarLi(e.deps.ambiente, contaId, raiz) !== MODO_LI.on) return;
  const { produtoId, idLi, pai } = quem;
  const ids = { contaId, produtoId: raiz, membro: produtoId, idLi };
  try {
    const r = await espelharVinculoLi(e.db, { contaId, produtoId, idLi, pai }, d);
    if (r.perdidos.length > 0) {
      linhaDeAvisoAnuncioLi(e.deps, 'espelho-perdido', { ...ids, docIds: r.perdidos });
    }
  } catch (err) {
    if (!isTransientGrpcError(err)) throw err;
    linhaDeAvisoAnuncioLi(e.deps, 'espelho-nao-gravado', ids);
  }
}

/** Past the read: the trash, the block and the SKU. */
function conferirMembro(
  e: EntradaComMotorLi,
  m: LeituraDoMembroLi<'produto-completo'>,
  quem: QuemLi,
): { readonly kind: 'lido'; readonly m: MembroLidoLi<'produto-completo'> } | DesfechoDoPassoLi {
  const { rotulo, idLi, pai } = quem;
  switch (m.kind) {
    case 'ausente': {
      const params = { rotulo, id: idLi, pai };
      return quem.recusar({ codigo: CODIGO_ANUNCIO_LI.produtoNaoEncontrado, params }, m.fatos);
    }
    case 'identidade':
      return quem.recusar(
        { codigo: CODIGO_ANUNCIO_LI.familiaDiferente, params: { rotulo, pai } },
        [],
      );
    case 'perdido': {
      const params = { rotulo, campo: m.campo };
      return fim(erro({ codigo: CODIGO_ANUNCIO_LI.dadoPerdido, params }, m.fatos));
    }
    case 'desfecho':
      return m.desfecho;
    case 'lido':
      break;
  }
  const d = m.base.detalhe;
  const { f0 } = m;
  if (d.removido === true) {
    return quem.recusar(
      { codigo: CODIGO_ANUNCIO_LI.produtoRemovido, params: { rotulo, id: idLi } },
      f0,
    );
  }
  if (d.bloqueado === true) {
    return quem.recusar(
      { codigo: CODIGO_ANUNCIO_LI.produtoBloqueado, params: { rotulo, id: idLi } },
      f0,
    );
  }
  if (d.sku !== quem.sku) {
    const naLoja = typeof d.sku === 'string' ? d.sku : null;
    const params = { id: idLi, naLoja, noErp: quem.sku };
    return quem.recusar({ codigo: CODIGO_ANUNCIO_LI.skuDiferente, params }, f0);
  }
  return { kind: 'lido', m };
}

/** What one edit's body tells the card. */
function notasDaEdicaoLi(e: EntradaDoPassoLi, quem: QuemLi, n: NotasDaEdicaoLi): NotaAnuncioLi[] {
  const notas: NotaAnuncioLi[] = [];
  if (n.vazioNoErp.length > 0) {
    const codigo = CODIGO_NOTA_ANUNCIO_LI.vazioNoErp;
    notas.push(notaAcumuladaLi(e, codigo, n.vazioNoErp, (t) => ({ campos: camposDosItens(t) })));
  }
  if (n.nomeCortado) {
    const codigo = CODIGO_NOTA_ANUNCIO_LI.nomeCortado;
    notas.push(notaAcumuladaLi(e, codigo, [quem.sku], (t) => ({ skus: t })));
  }
  if (n.tabelaNaoEncontrada) {
    notas.push(notaAcumuladaLi(e, CODIGO_NOTA_ANUNCIO_LI.tabelaNaoEncontrada, [], () => ({})));
  }
  if (n.opcoesDiferentes) {
    const codigo = CODIGO_NOTA_ANUNCIO_LI.opcoesDiferentes;
    notas.push(notaAcumuladaLi(e, codigo, [quem.rotulo], (t) => ({ rotulos: t })));
  }
  return notas;
}

function naoGuardouLi(e: EntradaDoPassoLi, campos: readonly CampoProdutoLi[]): NotaAnuncioLi[] {
  if (campos.length === 0) return [];
  const codigo = CODIGO_NOTA_ANUNCIO_LI.lojaNaoGuardou;
  return [notaAcumuladaLi(e, codigo, campos, (t) => ({ campos: camposDosItens(t) }))];
}

function semCopia(
  e: EntradaComMotorLi,
  quem: QuemLi,
  campo: string,
  fatos: readonly FatoAnuncioLi[],
): DesfechoDoPassoLi {
  const { contaId } = e.doc;
  const meta = { contaId, produtoId: quem.produtoId, idLi: quem.idLi, campo };
  linhaDeAvisoAnuncioLi(e.deps, 'sem-copia-segura', meta);
  const params = { rotulo: quem.rotulo, acao: e.doc.acao };
  return quem.recusar({ codigo: CODIGO_ANUNCIO_LI.semCopiaSegura, params }, fatos);
}

/** The memory fact of the description the store holds for `idLi`. */
const memoriaDescricaoLi = (
  idLi: number,
  enviada: string,
  devolvida: string | null,
): FatoAnuncioLi => ({ campo: 'descricaoNaLoja', por: { idLi, enviada, devolvida } });

const textoDaLojaLi = (d: ProdutoCompletoDetalheLi): string | null =>
  typeof d.descricao_completa === 'string' ? d.descricao_completa : null;

async function corpoDoPai(e: EntradaComMotorLi, ficha: FichaAnuncioLi): Promise<DesfechoDoPassoLi> {
  const { contaId, produtoId: raiz } = e.doc;
  const idLi = idLiDoMembro(e, raiz);
  const filhos = e.doc.membros.map((m) => m.produtoId).filter((id) => id !== raiz);
  const lido = await lerErpDoPaiLi(e.db, { contaId, produtoId: raiz, ficha, filhos });
  if (lido === null) return ausenteNoErp(e, raiz);
  const quem: QuemLi = {
    produtoId: raiz,
    idLi,
    rotulo: lido.rotulo,
    sku: lido.sku,
    pai: true,
    recusar: (x, fatos) => fim(erro(x, fatos)),
  };
  const leitura = await lerMembroLi(
    e,
    { produtoId: raiz, idLi, paiIdLi: null },
    'produto-completo',
  );
  if (leitura.kind === 'lido') await espelharMembroLi(e, quem, leitura.base.detalhe);
  const r = conferirMembro(e, leitura, quem);
  if (r.kind !== 'lido') return r;
  const { m } = r;
  const d = m.base.detalhe;

  const grades = lerIdsDaListaLi(d.grades, RECURSO_URI_LI.grades);
  if (lido.grades !== null && grades.leitura === 'ok') {
    const naLoja = [...new Set(grades.itens)].sort((a, b) => a - b);
    if (naLoja.join(',') !== lido.grades.join(',')) {
      return quem.recusar({ codigo: CODIGO_ANUNCIO_LI.gradesDiferentes, params: {} }, m.f0);
    }
  }

  const categorias = lerIdsDaListaLi(d.categorias, RECURSO_URI_LI.categoria);
  const pendente = cadastroPendenteLi(
    ficha,
    {
      categorias: categorias.leitura === 'ok' ? categorias.itens : [],
      marca: idDoRecursoLi(d.marca, RECURSO_URI_LI.marca),
    },
    e.doc.cadastro,
  );
  if (pendente.categorias.length > 0 || pendente.marca !== null) {
    // The fingerprint stays for the task that writes.
    const c = await conferirCadastroLi(e, m.aberto, pendente);
    switch (c.kind) {
      case 'lido':
        return feito([], [], { cadastro: c.cadastro }, false);
      case 'inexistente':
        return fim(erro(c.erro, m.f0));
      case 'olhar':
        return olharLi();
      case 'pronto':
        break;
    }
  }

  const ed = edicaoErpDoPaiLi(d, idLi, lido.erp);
  if (ed.kind === 'sem-copia') return semCopia(e, quem, ed.campo, m.f0);
  const notas = [...notasDaEdicaoLi(e, quem, ed.notas), ...sobrasNaLojaLi(e, d)];
  if (ed.descricao === null) {
    return escreverMembro(e, m, quem, { produto: ed.produto, notas, memoria: [], descricao: null });
  }
  const guardada = e.doc.descricaoNaLoja;
  const naLoja = textoDaLojaLi(d);
  const olhada = compararDescricaoLi({
    desejada: ed.descricao,
    naLoja,
    memoria: guardada?.idLi === idLi ? guardada : null,
    hash: hashCurtoLi,
  });
  if (!olhada.igual || naLoja === null) {
    return escreverMembro(e, m, quem, {
      produto: ed.produto,
      notas,
      memoria: [],
      descricao: ed.descricao,
    });
  }
  // The store's own form of our text: repeated as it holds it.
  const memoria =
    olhada.devolvida === null || guardada === null
      ? []
      : [memoriaDescricaoLi(idLi, guardada.enviada, olhada.devolvida)];
  const produto = { ...ed.produto, descricaoCompleta: naLoja };
  const lidoSemDescricao = {
    ...m,
    naoGuardou: tirarCampo(m.naoGuardou, CAMPO_PRODUTO_LI.descricao),
  };
  return escreverMembro(e, lidoSemDescricao, quem, { produto, notas, memoria, descricao: null });
}

async function corpoDoFilho(
  e: EntradaComMotorLi,
  produtoId: string,
  ficha: FichaAnuncioLi,
): Promise<DesfechoDoPassoLi> {
  const { contaId, produtoId: raiz } = e.doc;
  const idLi = idLiDoMembro(e, produtoId);
  const paiIdLi = idLiDoMembro(e, raiz);
  const lido = await lerErpDoFilhoLi(e.db, { contaId, raizId: raiz, produtoId, ficha });
  if (lido === null) return ausenteNoErp(e, produtoId);
  const quem: QuemLi = {
    produtoId,
    idLi,
    rotulo: lido.rotulo,
    sku: lido.sku,
    pai: false,
    recusar: (x, fatos) => problemaDoFilho(e, produtoId, x, fatos),
  };
  const leitura = await lerMembroLi(e, { produtoId, idLi, paiIdLi }, 'produto-completo');
  if (leitura.kind === 'lido') await espelharMembroLi(e, quem, leitura.base.detalhe);
  const r = conferirMembro(e, leitura, quem);
  if (r.kind !== 'lido') return r;
  const ed = edicaoErpDoFilhoLi(r.m.base.detalhe, idLi, lido.erp);
  if (ed.kind === 'sem-copia') return semCopia(e, quem, ed.campo, r.m.f0);
  const notas = notasDaEdicaoLi(e, quem, ed.notas);
  return escreverMembro(e, r.m, quem, { produto: ed.produto, notas, memoria: [], descricao: null });
}

/** What one member's write carries besides the read. */
interface EscritaDoMembroLi {
  readonly produto: ProdutoAlteradoLi;
  readonly notas: readonly NotaAnuncioLi[];
  /** The description memory the deciding read fixed, if any. */
  readonly memoria: readonly FatoAnuncioLi[];
  /** The description this body brings over the store's, `null` when it repeats the store's. */
  readonly descricao: string | null;
}

/**
 * Compare, then at most ONE PUT and its read-back. Fields the store did not keep as sent are left
 * out of what is still pending, at the deciding read and at the read-back.
 */
async function escreverMembro(
  e: EntradaComMotorLi,
  m: MembroLidoLi<'produto-completo'>,
  quem: QuemLi,
  w: EscritaDoMembroLi,
): Promise<DesfechoDoPassoLi> {
  const { contaId, acao, produtoId: raiz } = e.doc;
  const { aberto, base, alvo, idLi, f0, naoGuardou } = m;
  const { produtoId } = quem;
  const d = base.detalhe;
  const diferentes = camposDiferentesLi(valoresDoCorpoLi(w.produto), valoresDoProdutoLi(d)).filter(
    (c) => !naoGuardou.includes(c),
  );
  if (diferentes.length === 0) {
    const filas = await filasDoFilhoLi(e, quem);
    return feito([...f0, ...w.memoria], [...w.notas, ...naoGuardouLi(e, naoGuardou), ...filas]);
  }

  const impressao = impressaoDoCorpoLi(d, w.produto, {
    idLi,
    despacho: e.posse.despacho,
    agoraMs: e.deps.agoraMs(),
  });
  let r: Awaited<ReturnType<typeof escreverCorpoProdutoLi>>;
  try {
    r = await escreverCorpoProdutoLi(
      aberto.motor,
      { familia: raiz, alvo, produto: w.produto, mudaAtivo: false },
      base,
      () => e.reservar([{ mapa: 'emEscrita', produtoId, por: impressao }]),
    );
  } catch (err) {
    const f = await falhaDaEscritaAnuncioLi(e, aberto, { alvo }, err);
    if (f === null) throw err;
    if (f.kind === 'credencial') {
      const params = { conta: nomeDaLojaAnuncioLi(aberto, contaId) };
      return fim(erro({ codigo: CODIGO_ANUNCIO_LI.credencial, params }, []));
    }
    const params = { rotulo: quem.rotulo, status: f.status };
    return quem.recusar({ codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja, params }, []);
  }
  switch (r.kind) {
    case 'nao-enviado': {
      if (r.motivo === 'alvo-invalido') {
        linhaDeErroAnuncioLi(e.deps, 'alvo-invalido', { contaId, produtoId });
        return fim(erro({ codigo: CODIGO_ANUNCIO_LI.falhaInterna, params: { acao } }, f0));
      }
      const simulacao = notaAcumuladaLi(
        e,
        CODIGO_NOTA_ANUNCIO_LI.simulacao,
        [quem.rotulo],
        (t) => ({
          n: t.length,
        }),
      );
      return feito([...f0, ...w.memoria], [...w.notas, ...naoGuardouLi(e, naoGuardou), simulacao]);
    }
    case 'sem-restauracao': {
      const params = { rotulo: quem.rotulo, acao };
      return quem.recusar({ codigo: CODIGO_ANUNCIO_LI.semCopiaSegura, params }, f0);
    }
    case 'enviado':
      break;
  }

  // Landed: the memory of a new description goes with every outcome from here.
  const enviada = w.descricao === null ? null : hashCurtoLi(w.descricao);
  const memoria = enviada === null ? w.memoria : [memoriaDescricaoLi(idLi, enviada, null)];
  const volta = await lerCorpoDeVoltaLi(aberto.motor, alvo);
  if (!volta.verificado) return olharLi(memoria);
  await espelharMembroLi(e, quem, volta.detalhe);
  const v = conferirFreioLi(impressao, volta.detalhe, idLi);
  if (v.kind === 'olhar-de-novo') return olharLi(memoria);
  if (v.kind === 'mudou') {
    return olharLi([{ mapa: 'emEscrita', produtoId, por: { ...impressao, vezes: 1 } }, ...memoria]);
  }
  const c = conferirCorpoLi(aberto.motor, alvo, w.produto, volta.detalhe);
  if (c.desconhecidos.length > 0) return olharLi(memoria);
  let naoGuardados = [...naoGuardou, ...(v.kind === 'nao-guardou' ? v.campos : [])];
  let pendentes = c.diferentes;
  let memoriaFinal = memoria;
  if (w.descricao !== null && enviada !== null) {
    const olhada = compararDescricaoLi({
      desejada: w.descricao,
      naLoja: textoDaLojaLi(volta.detalhe),
      memoria: { enviada, devolvida: null },
      hash: hashCurtoLi,
    });
    if (olhada.igual) {
      naoGuardados = tirarCampo(naoGuardados, CAMPO_PRODUTO_LI.descricao);
      pendentes = tirarCampo(pendentes, CAMPO_PRODUTO_LI.descricao);
      memoriaFinal = [memoriaDescricaoLi(idLi, enviada, olhada.devolvida)];
    }
  }
  if (pendentes.some((campo) => !naoGuardados.includes(campo))) return olharLi(memoriaFinal);
  const tirar: FatoAnuncioLi = { mapa: 'emEscrita', produtoId, tirar: impressao };
  const campos = camposDosItens(naoGuardados);
  const filas = await filasDoFilhoLi(e, quem);
  const mudados = diferentes.filter((c) => !naoGuardados.includes(c));
  const trocados = quem.pai ? trocadosNaLojaLi(d, w.produto, mudados) : [];
  return feito(
    [tirar, ...memoriaFinal],
    [...w.notas, ...naoGuardouLi(e, campos), ...trocados, ...filas],
  );
}

/* -------------------------------------------------------------------------- */
/*                                   the end                                  */
/* -------------------------------------------------------------------------- */

/**
 * The problems recorded (the last step's included) ⇒ `com-problemas`; a dry run that would have
 * changed something ⇒ `simulado`; else `concluido`. An Enviar never says whether it is paused.
 */
function fimDoEnviar(e: EntradaDoPassoLi, decisoes: DecisoesDoPassoLi): FimAnuncioLi {
  const problemas = juntarProblemasLi(e.doc.problemas, decisoes.problemas ?? []);
  if (problemas.length > 0) {
    const x = { codigo: CODIGO_ANUNCIO_LI.comProblemas, params: { n: problemas.length } };
    return { estado: ESTADO_ANUNCIO_LI.erro, fatos: [], notas: [], problemas, ...x };
  }
  const simulacao = e.doc.avisos.some(
    (n) => n.codigo === CODIGO_NOTA_ANUNCIO_LI.simulacao && n.caso === null,
  );
  if (simulacao) return { estado: ESTADO_ANUNCIO_LI.simulado, fatos: [], notas: [] };
  return { estado: ESTADO_ANUNCIO_LI.concluido, fatos: [], notas: [] };
}

/** Enviar: the main product's catalogue check, then each member's edit, then its end. */
export const ACAO_ENVIAR_LI: AcaoConstruidaLi = {
  conferirNoInicio: conferirInicioDoEnviarLi,
  passos: {
    [ETAPA_ANUNCIO_LI.conferirCadastro]: { executar: executarConferirCadastro },
    [ETAPA_ANUNCIO_LI.corpo]: { executar: executarCorpo },
  },
  fim: fimDoEnviar,
};
