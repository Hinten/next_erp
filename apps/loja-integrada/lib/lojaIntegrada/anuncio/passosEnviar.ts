/**
 * The Enviar's steps (master plan step 11): `conferir-cadastro`, the `corpo` of the main product and
 * of each linked variation, and the `mostrar` of a variation this run holds hidden. Its table also
 * names the create (`criacaoAnuncio.ts`), a hidden variation's `preco` and `estoque`
 * (`publicacaoFilho.ts`) and the main product's photo steps (`passosFotos.ts`). A step the Enviar
 * reaches that has no executor ends the job in the dispatch (`passo-nao-construido`).
 *
 * `corpo`, at most ONE store write per task: the member's ERP side, read at the task; its deciding
 * GET, identity and the brake (`lerMembroLi`); the trash and the block; the SKU, exactly; for the
 * main product its grades and the card's category and brand against the store's lists (one list per
 * task, the stage then runs again); the body (`corpoEdicao.ts`); then, only when a field differs,
 * the reservation, the PUT and its read-back, judged by the brake on the fingerprint just reserved.
 * A field the store holds with a third, non-empty value is noted (`loja-nao-guardou`) and is no
 * reason for another write. After the deciding GET and after a verified read-back, the member's link
 * documents mirror what the store showed (`produtos/espelhoVinculoLi.ts`), except under a dry run. A
 * variation whose edit settled with no problem then gets its price and stock tasks
 * (`tarefasDoFilho.ts`), before the checkpoint; a variation this run created never does (a
 * `TypeError`). The main product's settled detail is judged for its photos too, with no more calls:
 * with none to send or delete, its photo steps are skipped.
 *
 * `corpo` of a variation an earlier run left hidden (`ocultos`, still naming its store id): the same
 * deciding GET and refusals. Shown in the store since with its stock managed, it is edited as any
 * visible variation, and once that edit settles it leaves `ocultos` and its `preco`, `estoque` and
 * `mostrar` are skipped. Shown with its stock unmanaged, nothing is written and only its `preco` is
 * skipped: its `estoque` runs first (the zero option included), so it stops selling without control,
 * and its `mostrar` reads it again. Still hidden, nothing is written: its `preco`, `estoque` and
 * `mostrar` follow, except that a stock the store already manages for a variation the ERP never
 * stocked is kept (its `estoque` skipped, the `sem-estoque-no-erp` note). A refusal of it skips all
 * three.
 *
 * `mostrar`, at most ONE store write per task. A variation no longer in `ocultos` was shown by an
 * earlier dispatch of the same step (a task delivered twice): nothing is read or sent. Otherwise the
 * same deciding GET and refusals as a variation's `corpo`. A variation an earlier run left hidden
 * that the store shows with its stock managed is edited as `corpo` edits a visible one and leaves
 * `ocultos`. Otherwise a price above zero and a managed stock in the store, or the job ends
 * `preco-nao-chegou` / `estoque-nao-chegou` (the sentence says whether the store shows it); a
 * variation this run created that the store already shows leaves `ocultos` with no write; then the
 * edit with `ativo: true`, and the variation leaves `ocultos` once a verified read-back shows it with
 * both. A read-back that does not show it is a look.
 * The main product's notes name the store's variations no member names, and each card field its
 * landed PUT changed in the store.
 *
 * A refusal of the main product ends the job; a variation's is recorded as a problem and the chain
 * goes on, and the job then ends `com-problemas`. A refusal of a variation this run created ends the
 * job at its `mostrar` too, so a new product is never shown short of one of its new variations. The
 * credential, an invalid target and a lost field end the job for either, and every error end carries
 * the problems already recorded.
 *
 * The description is the main product's only: the memory `descricaoNaLoja`, written only after a 2xx
 * of the write that carried the text, tells the store's own form of our text from a person's change
 * (`compararDescricaoLi`). The store's own form is repeated, never sent over.
 */
import {
  type ProdutoAlteradoLi,
  type ProdutoCompletoDetalheLi,
  lerIdsDaListaLi,
} from '@delfrance/integrations-loja-integrada';
import {
  CAMPO_PRODUTO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  type CampoProdutoLi,
  ETAPA_ANUNCIO_LI,
  type EtapaAnuncioLi,
  type FichaAnuncioLi,
  MOTIVO_NAO_CHEGOU_LI,
  type ParamsNotaAnuncioLi,
  RECURSO_URI_LI,
  campoProdutoLiSchema,
  camposDiferentesLi,
  compararDescricaoLi,
  idDoRecursoLi,
  mensagemNotaAnuncioLi,
  paramsNaoChegouLi,
} from '@delfrance/schemas';

import { valoresDoCorpoLi, valoresDoProdutoLi } from '../core/corpoAnuncioLi';
import { conferirCorpoLi, escreverCorpoProdutoLi, lerCorpoDeVoltaLi } from '../core/escrita';
import { FLUXO_LI, MODO_LI } from '../core/valvulas';
import { cadastroPendenteLi, conferirCadastroLi } from './cadastroAnuncio';
import { pularNoMembroLi } from './decidirPasso';
import {
  type FotosNoCorpoLi,
  executarApagarFotoLi,
  executarConferirFotosLi,
  executarFotoLi,
  fotosNoCorpoLi,
} from './passosFotos';
import { ACAO_REATIVAR_LI } from './passosStatus';
import {
  executarCriarLi,
  idLiCriadoLi,
  inicioDaPublicacaoLi,
  intencaoNoCorpoLi,
  simulacaoLi,
} from './criacaoAnuncio';
import { ausenteNoErp, erro, feito, fim, fimDoEnviar, notaAcumuladaLi } from './desfechoEnviar';
import {
  type ErpDoFilhoLi,
  type NotasDaEdicaoLi,
  edicaoErpDoFilhoLi,
  edicaoErpDoPaiLi,
} from './corpoEdicao';
import type {
  AcaoConstruidaLi,
  DesfechoDoPassoLi,
  EntradaComMotorLi,
  EntradaDoPassoLi,
} from './despachoAnuncio';
import { lerErpDoFilhoLi, lerErpDoPaiLi, modoDoEnviarLi } from './entradaEnviar';
import { rotuloDaRaizLi } from './entradaStatus';
import {
  type ErroDoFimLi,
  type FatoAnuncioLi,
  type NotaAnuncioLi,
  juntarProblemasLi,
  mensagemDoErroLi,
} from './estadoAnuncio';
import {
  falhaDaEscritaAnuncioLi,
  linhaDeAvisoAnuncioLi,
  linhaDeErroAnuncioLi,
  nomeDaLojaAnuncioLi,
} from './falhaDaEscritaAnuncio';
import { conferirFreioLi, faltaParaMostrarLi, hashCurtoLi, impressaoDoCorpoLi } from './freio';
import {
  type LeituraDoMembroLi,
  type MembroLidoLi,
  espelharMembroLi,
  gradesDaLojaLi,
  idsDosFilhosLi,
  lerMembroLi,
  olharLi,
} from './membroLido';
import {
  PULAR_DO_VISIVEL_SEM_CONTROLE_LI,
  executarEstoqueDoFilhoLi,
  executarPrecoDoFilhoLi,
  idLiDoOcultoLi,
} from './publicacaoFilho';
import { type DesfechoDoFluxoLi, semEstoqueNoErpLi, tarefasDoFilhoLi } from './tarefasDoFilho';

/**
 * The slowest one task of the listing queue: the main product's `corpo` that looks a pending
 * category or brand up, every store call at its whole deadline — the deciding GET (two write pacer
 * intervals and a read) and one catalogue list at its page ceiling (a read pacer interval and a read
 * per page). That task sends nothing; a task that edits is held to `PIOR_PASSO_ANUNCIO_LI_MS`, and the
 * create (`criar`) to `PIOR_PASSO_CRIAR_ANUNCIO_LI_MS` (`criacaoAnuncio.ts`).
 */
export const PIOR_PASSO_COM_CATALOGO_ANUNCIO_LI_MS = 244_000;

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

/**
 * A variation whose edit settled: its price and stock tasks (`tarefasDoFilho.ts`) and their notes.
 * Never a variation this run created: its price and stock are its own steps.
 */
async function filasDoFilhoLi(e: EntradaComMotorLi, quem: QuemLi): Promise<NotaAnuncioLi[]> {
  if (quem.pai) return [];
  if (criadoNestaExecucaoLi(e, quem.produtoId)) {
    throw new TypeError('anuncio: filas de um membro criado nesta execução');
  }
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
  const sobras = naLoja.filter((id) => !membros.has(id));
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
 * empty, changed nothing. A step looked at again after its PUT landed (a read-back that did not
 * verify, or a retry) finds nothing different and raises no note.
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

/** Whether this run created `produtoId`: its first task found it with no store id. */
const criadoNestaExecucaoLi = (e: EntradaDoPassoLi, produtoId: string): boolean =>
  (e.doc.membros.find((m) => m.produtoId === produtoId)?.idLi ?? null) === null;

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
  const { ficha, produtoId: raiz } = e.doc;
  const { produtoId } = e.passo;
  if (ficha === null) throw new TypeError('anuncio: envio sem ficha');
  const intencao = await intencaoNoCorpoLi(e);
  if (intencao !== null) return intencao;
  if (e.crencas.ocultosCridos.has(produtoId)) return corpoDoOcultoLi(e, produtoId, ficha);
  return produtoId === raiz ? corpoDoPai(e, ficha) : corpoDoFilho(e, produtoId, ficha);
}

/** A variation's refusal, recorded (`pular`: the steps it then skips); the chain goes on. */
function problemaDoFilho(
  e: EntradaDoPassoLi,
  produtoId: string,
  x: ErroDoFimLi,
  fatos: readonly FatoAnuncioLi[],
  pular: readonly EtapaAnuncioLi[] = [],
): DesfechoDoPassoLi {
  const problema = { produtoId, codigo: x.codigo, mensagem: mensagemDoErroLi(e.doc.acao, x) };
  const problemas = juntarProblemasLi(e.doc.problemas, [problema]);
  if (pular.length === 0) return feito(fatos, [], { problemas });
  return feito(fatos, [], { problemas, membros: pularNoMembroLi(e.doc.membros, produtoId, pular) });
}

/** The steps a hidden variation's refusal skips: nothing more is sent for it. */
const DEPOIS_DO_CORPO_LI = [
  ETAPA_ANUNCIO_LI.preco,
  ETAPA_ANUNCIO_LI.estoque,
  ETAPA_ANUNCIO_LI.mostrar,
];

/**
 * A variation the run holds hidden. Its refusal ends the job when this run created it (module
 * header); otherwise it is a problem, and it gets no price, stock or show.
 */
function quemDoOcultoLi(
  e: EntradaDoPassoLi,
  produtoId: string,
  idLi: number,
  lido: { readonly rotulo: string; readonly sku: string },
): QuemLi {
  return {
    produtoId,
    idLi,
    rotulo: lido.rotulo,
    sku: lido.sku,
    pai: false,
    recusar: criadoNestaExecucaoLi(e, produtoId)
      ? (x, fatos) => fim(erro(x, fatos))
      : (x, fatos) => problemaDoFilho(e, produtoId, x, fatos, DEPOIS_DO_CORPO_LI),
  };
}

/**
 * The deciding read of a variation the job holds hidden (`idLi`, its store id) and its checks past
 * the read, with its ERP side; or the step's end.
 */
async function lerOcultoLi(
  e: EntradaComMotorLi,
  produtoId: string,
  idLi: number,
  ficha: FichaAnuncioLi,
): Promise<
  | {
      readonly kind: 'lido';
      readonly m: MembroLidoLi<'produto-completo'>;
      readonly quem: QuemLi;
      readonly erp: ErpDoFilhoLi;
    }
  | DesfechoDoPassoLi
> {
  const { contaId, produtoId: raiz } = e.doc;
  const paiIdLi = await idLiCriadoLi(e, raiz);
  if (paiIdLi === null) throw new TypeError('anuncio: variação oculta sem produto principal');
  const lido = await lerErpDoFilhoLi(e.db, { contaId, raizId: raiz, produtoId, ficha });
  if (lido === null) return ausenteNoErp(e, produtoId);
  const quem = quemDoOcultoLi(e, produtoId, idLi, lido);
  const leitura = await lerMembroLi(e, { produtoId, idLi, paiIdLi }, 'produto-completo');
  if (leitura.kind === 'lido') await espelharMembroLi(e, quem, leitura.base.detalhe);
  const r = conferirMembro(e, leitura, quem);
  if (r.kind !== 'lido') return r;
  return { kind: 'lido', m: r.m, quem, erp: lido.erp };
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
  const lido = await lerErpDoPaiLi(e.db, {
    contaId,
    produtoId: raiz,
    ficha,
    filhos,
    primeira: false,
  });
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

  const grades = gradesDaLojaLi(d);
  if (lido.grades !== null && grades !== null && grades.join(',') !== lido.grades.join(',')) {
    return quem.recusar({ codigo: CODIGO_ANUNCIO_LI.gradesDiferentes, params: {} }, m.f0);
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
  const aoAssentar = (detalhe: ProdutoCompletoDetalheLi) => fotosNoCorpoLi(e, idLi, detalhe);
  if (ed.descricao === null) {
    const w = { produto: ed.produto, notas, memoria: [], descricao: null, aoAssentar };
    return escreverMembro(e, m, quem, w);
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
      aoAssentar,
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
  const w = { produto, notas, memoria, descricao: null, aoAssentar };
  return escreverMembro(e, lidoSemDescricao, quem, w);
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

/** The `corpo` of a variation an earlier run left hidden (module header). */
async function corpoDoOcultoLi(
  e: EntradaComMotorLi,
  produtoId: string,
  ficha: FichaAnuncioLi,
): Promise<DesfechoDoPassoLi> {
  const r = await lerOcultoLi(e, produtoId, idLiDoMembro(e, produtoId), ficha);
  if (r.kind !== 'lido') return r;
  const { quem } = r;
  const d = r.m.base.detalhe;
  if (d.ativo === true && d.estoque_gerenciado !== true) {
    const membros = pularNoMembroLi(e.doc.membros, produtoId, PULAR_DO_VISIVEL_SEM_CONTROLE_LI);
    return feito(r.m.f0, [], { membros });
  }
  if (d.ativo === true) return mostradaNoPainelLi(e, r.m, quem, r.erp, DEPOIS_DO_CORPO_LI);
  if (d.estoque_gerenciado === true && (await semEstoqueNoErpLi(e.db, produtoId)) === true) {
    const N = CODIGO_NOTA_ANUNCIO_LI;
    const nota = notaAcumuladaLi(e, N.semEstoqueNoErp, [quem.sku], (t) => ({ skus: t }));
    const membros = pularNoMembroLi(e.doc.membros, produtoId, [ETAPA_ANUNCIO_LI.estoque]);
    return feito(r.m.f0, [nota], { membros });
  }
  return feito(r.m.f0, []);
}

/**
 * A variation an earlier run left hidden that the store shows with its stock managed: a person
 * finished it. The edit of an existing variation with its queue tasks; once it settles, it leaves
 * `ocultos` and `depois` (its steps still ahead) go into its `pular`.
 */
async function mostradaNoPainelLi(
  e: EntradaComMotorLi,
  m: MembroLidoLi<'produto-completo'>,
  quem: QuemLi,
  erp: ErpDoFilhoLi,
  depois: readonly EtapaAnuncioLi[],
): Promise<DesfechoDoPassoLi> {
  const { produtoId, idLi } = quem;
  const ed = edicaoErpDoFilhoLi(m.base.detalhe, idLi, erp);
  if (ed.kind === 'sem-copia') return semCopia(e, quem, ed.campo, m.f0);
  const notas = notasDaEdicaoLi(e, quem, ed.notas);
  const w = { produto: ed.produto, notas, memoria: [], descricao: null };
  const x = await escreverMembro(e, m, quem, w);
  if (x.kind !== 'feito' || !x.estagioTerminado) return x;
  const mostrado: FatoAnuncioLi = { mapa: 'ocultos', produtoId, tirar: idLi };
  if (depois.length === 0) return feito([...x.fatos, mostrado], x.notas, x.decisoes);
  const membros = pularNoMembroLi(e.doc.membros, produtoId, depois);
  return feito([...x.fatos, mostrado], x.notas, { ...x.decisoes, membros });
}

/** What one member's write carries besides the read. */
interface EscritaDoMembroLi {
  readonly produto: ProdutoAlteradoLi;
  readonly notas: readonly NotaAnuncioLi[];
  /** The description memory the deciding read fixed, if any. */
  readonly memoria: readonly FatoAnuncioLi[];
  /** The description this body brings over the store's, `null` when it repeats the store's. */
  readonly descricao: string | null;
  /** The variation's show (`mostrar`): the body carries `ativo: true`, and no queue task follows. */
  readonly mostrar?: true;
  /**
   * Asked once the edit settled, of the detail it settled on: more notes, and the members to store.
   * Not on a look nor on a refusal.
   */
  readonly aoAssentar?: (detalhe: ProdutoCompletoDetalheLi) => Promise<FotosNoCorpoLi | null>;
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
  const assentado = async (
    detalhe: ProdutoCompletoDetalheLi,
    fatos: readonly FatoAnuncioLi[],
    notas: readonly NotaAnuncioLi[],
  ): Promise<DesfechoDoPassoLi> => {
    const mais = w.aoAssentar === undefined ? null : await w.aoAssentar(detalhe);
    if (mais === null) return feito(fatos, notas);
    return feito(fatos, [...notas, ...mais.notas], { membros: mais.membros });
  };
  const diferentes = camposDiferentesLi(valoresDoCorpoLi(w.produto), valoresDoProdutoLi(d)).filter(
    (c) => !naoGuardou.includes(c),
  );
  if (diferentes.length === 0) {
    const filas = w.mostrar === true ? [] : await filasDoFilhoLi(e, quem);
    const notas = [...w.notas, ...naoGuardouLi(e, naoGuardou), ...filas];
    return assentado(d, [...f0, ...w.memoria], notas);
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
      { familia: raiz, alvo, produto: w.produto, mudaAtivo: w.mostrar === true },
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
      const simulacao = simulacaoLi(e, quem.rotulo);
      const notas = [...w.notas, ...naoGuardouLi(e, naoGuardou), simulacao];
      return assentado(d, [...f0, ...w.memoria], notas);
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
  if (w.mostrar === true) {
    if (volta.detalhe.ativo !== true) return olharLi(memoriaFinal);
    const falta = semPrecoOuEstoqueLi(quem, volta.detalhe, [tirar, ...memoriaFinal]);
    if (falta !== null) return falta;
    const mostrado: FatoAnuncioLi = { mapa: 'ocultos', produtoId, tirar: idLi };
    return feito([tirar, ...memoriaFinal, mostrado], [...w.notas, ...naoGuardouLi(e, campos)]);
  }
  const filas = await filasDoFilhoLi(e, quem);
  const mudados = diferentes.filter((c) => !naoGuardados.includes(c));
  const trocados = quem.pai ? trocadosNaLojaLi(d, w.produto, mudados) : [];
  const notas = [...w.notas, ...naoGuardouLi(e, campos), ...trocados, ...filas];
  return assentado(volta.detalhe, [tirar, ...memoriaFinal], notas);
}

/* -------------------------------------------------------------------------- */
/*                                   mostrar                                   */
/* -------------------------------------------------------------------------- */

/**
 * `null` when the store holds a price above zero and a managed stock for the variation; otherwise
 * the end that names the one missing, and says whether the read showed the variation. A variation
 * is never shown without both.
 */
function semPrecoOuEstoqueLi(
  quem: QuemLi,
  d: ProdutoCompletoDetalheLi,
  fatos: readonly FatoAnuncioLi[],
): DesfechoDoPassoLi | null {
  const M = MOTIVO_NAO_CHEGOU_LI;
  const visivel = d.ativo === true;
  switch (faltaParaMostrarLi(d)) {
    case 'preco': {
      const params = paramsNaoChegouLi(FLUXO_LI.preco, M.precoZerado, quem.rotulo, visivel);
      return fim(erro({ codigo: CODIGO_ANUNCIO_LI.precoNaoChegou, params }, fatos));
    }
    case 'estoque': {
      const params = paramsNaoChegouLi(
        FLUXO_LI.estoque,
        M.estoqueSemControle,
        quem.rotulo,
        visivel,
      );
      return fim(erro({ codigo: CODIGO_ANUNCIO_LI.estoqueNaoChegou, params }, fatos));
    }
    case null:
      return null;
  }
}

/** The `mostrar` step (module header). */
async function executarMostrarLi(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  const { contaId, ficha, produtoId: raiz } = e.doc;
  const { produtoId } = e.passo;
  if (ficha === null) throw new TypeError('anuncio: envio sem ficha');
  if (modoDoEnviarLi(e.deps.ambiente, contaId, raiz) !== MODO_LI.on) {
    return feito([], [simulacaoLi(e, await rotuloDaRaizLi(e.db, produtoId))]);
  }
  // Out of `ocultos`: an earlier dispatch of this step showed it (a task delivered twice).
  if (!Object.hasOwn(e.doc.ocultos, produtoId)) return feito([], []);
  const idLi = await idLiDoOcultoLi(e, produtoId);
  const r = await lerOcultoLi(e, produtoId, idLi, ficha);
  if (r.kind !== 'lido') return r;
  const { quem } = r;
  const d = r.m.base.detalhe;
  if (d.ativo === true && d.estoque_gerenciado === true && !criadoNestaExecucaoLi(e, produtoId)) {
    return mostradaNoPainelLi(e, r.m, quem, r.erp, []);
  }
  const falta = semPrecoOuEstoqueLi(quem, d, r.m.f0);
  if (falta !== null) return falta;
  if (d.ativo === true) return feito([...r.m.f0, { mapa: 'ocultos', produtoId, tirar: idLi }], []);
  const ed = edicaoErpDoFilhoLi(d, idLi, r.erp);
  if (ed.kind === 'sem-copia') return semCopia(e, quem, ed.campo, r.m.f0);
  return escreverMembro(e, r.m, quem, {
    produto: { ...ed.produto, ativo: true },
    notas: notasDaEdicaoLi(e, quem, ed.notas),
    memoria: [],
    descricao: null,
    mostrar: true,
  });
}

/**
 * Enviar: the main product's catalogue check, then each member's edit, or its create, price, stock
 * and show, then the main product's photos, then (with "Mostrar na loja") the gate and the main
 * product's show, then its end.
 */
export const ACAO_ENVIAR_LI: AcaoConstruidaLi = {
  conferirNoInicio: inicioDaPublicacaoLi,
  passos: {
    [ETAPA_ANUNCIO_LI.conferirCadastro]: { executar: executarConferirCadastro },
    [ETAPA_ANUNCIO_LI.corpo]: { executar: executarCorpo },
    [ETAPA_ANUNCIO_LI.criar]: { executar: executarCriarLi },
    [ETAPA_ANUNCIO_LI.preco]: { executar: executarPrecoDoFilhoLi },
    [ETAPA_ANUNCIO_LI.estoque]: { executar: executarEstoqueDoFilhoLi },
    [ETAPA_ANUNCIO_LI.mostrar]: { executar: executarMostrarLi },
    [ETAPA_ANUNCIO_LI.foto]: { executar: executarFotoLi },
    [ETAPA_ANUNCIO_LI.conferirFotos]: { executar: executarConferirFotosLi },
    [ETAPA_ANUNCIO_LI.apagarFoto]: { executar: executarApagarFotoLi },
    // With "Mostrar na loja": the gate and the main product's show, as a Reativar's.
    ...ACAO_REATIVAR_LI.passos,
  },
  fim: fimDoEnviar,
};
