/**
 * The price and the stock of a variation a publish holds hidden (master plan step 11): the `preco`
 * and `estoque` steps. Each runs its flow's own send run (`../preco/processarPreco.ts`,
 * `../estoque/processarEstoque.ts`) in this task, with the deps their binders built for this listing
 * task (`DepsAnuncioLi.publicacao`): no queue sits between the create and the show, so a variation
 * is shown only after its price and its stock arrived.
 *
 * Under a listing dry run neither step runs anything: the price and stock valves are their own, and
 * a run there would write under a dry-run listing. Otherwise, per step: the member must be one the
 * job holds hidden (`ocultos`), created by this run or an earlier one, else a `TypeError`; the
 * payload is spelled out and parsed; the conta's cached copy is dropped on this instance, so the
 * run reads the tabela or the depósito as they are now; then the run, with its attempt set to the
 * queue's LAST one (a write refused for good concludes `recusado` at once: no price or stock queue
 * retries this run), the price allowed to go down (`baixar`: a first price lowers nothing the buyer
 * saw) and the stock plan's zero option set (a variation the ERP never stocked goes to the store
 * with zero). The price run's change guard still judges it: a store that has no price yet takes the
 * first one, and one whose price or promotion this send would lower too far keeps it
 * (`variacao-suspeita`).
 *
 * The run's answer ({@link desfechoDoPrecoLi}, {@link desfechoDoEstoqueLi}): shown or written ⇒ the
 * step is done; the row not found ⇒ a look; anything that stopped the send ⇒ the job ends
 * `preco-nao-chegou` / `estoque-nao-chegou` with the reason, the variation still hidden, so the next
 * Enviar resumes it. A price not read back as written ends the job too (`nao-confirmado`, the one
 * PUT kept: the run queued its one follow-up, and the next Enviar's run reads it as written once that
 * settles); a stock read back differently is a look, because the run's queued follow-up carries no
 * zero option and only this step's next run settles it. An answer
 * no such run gives (its payload refused after this parse, a lowering refused under `baixar`, a bulk
 * write, a generation-1 stop) is a `TypeError`.
 *
 * A throw from a run reaches the dispatch unchanged: a PUT that may have landed is retried by the
 * listing task, whose next run decides from a fresh deciding read.
 */
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import {
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  type EtapaAnuncioLi,
  MOTIVO_NAO_CHEGOU_LI,
  type MotivoNaoChegouLi,
  ORIGEM_TAREFA_ESTOQUE_LI,
  ORIGEM_TAREFA_PRECO_LI,
  TIPO_TAREFA_ESTOQUE_LI,
  TIPO_TAREFA_PRECO_LI,
  paramsNaoChegouLi,
  tarefaEstoqueLiSchema,
  tarefaPrecoLiSchema,
} from '@delfrance/schemas';

import { invalidarContaEmCache } from '../core/contaCache';
import { FLUXO_LI, MODO_LI, type MotivoDryRunLi } from '../core/valvulas';
import { janelaEstoqueLi } from '../estoque/agendadorEstoque';
import {
  type DepsEstoqueLi,
  type MotivoDescarteEstoqueLi,
  type MotivoPuloEstoqueLi,
  type ResultadoEstoqueLi,
  processarTarefaEstoqueLi,
} from '../estoque/processarEstoque';
import { janelaPrecoLi } from '../preco/agendadorPreco';
import {
  type DepsPrecoLi,
  type MotivoDescartePrecoLi,
  type MotivoPuloPrecoLi,
  type ResultadoPrecoLi,
  processarTarefaPrecoLi,
} from '../preco/processarPreco';
import { idLiCriadoLi } from './criacaoAnuncio';
import { erro, feito, fim, notaAcumuladaLi } from './desfechoEnviar';
import type {
  DesfechoDoPassoLi,
  EntradaComMotorLi,
  EntradaDoPassoLi,
  ExecutorDePassoLi,
} from './despachoAnuncio';
import { modoDoEnviarLi } from './entradaEnviar';
import { rotuloDaRaizLi } from './entradaStatus';
import { olharLi } from './membroLido';
import { semEstoqueNoErpLi } from './tarefasDoFilho';

/** What a step makes of its run's answer. */
export type DesfechoDaPublicacaoLi =
  | { readonly kind: 'feito' }
  | { readonly kind: 'olhar' }
  | { readonly kind: 'nao-chegou'; readonly motivo: MotivoNaoChegouLi };

const M = MOTIVO_NAO_CHEGOU_LI;
const FEITO: DesfechoDaPublicacaoLi = { kind: 'feito' };
const OLHAR: DesfechoDaPublicacaoLi = { kind: 'olhar' };
const naoChegou = (motivo: MotivoNaoChegouLi): DesfechoDaPublicacaoLi => ({
  kind: 'nao-chegou',
  motivo,
});

/** A skip's or a drop's motive: the reason the operator reads, or a look. */
type MotivoDoMapaLi = MotivoNaoChegouLi | 'olhar';

const MOTIVO_DO_PRECO: Readonly<Record<MotivoPuloPrecoLi | MotivoDescartePrecoLi, MotivoDoMapaLi>> =
  {
    'conta-inexistente': M.conta,
    'conta-inativa': M.conta,
    'sem-tabela': M.semTabela,
    'tabela-mudou': M.contaMudou,
    'produto-inexistente': M.vinculo,
    'sem-vinculo': M.vinculo,
    pai: M.vinculo,
    'nao-suportado': M.vinculo,
    'vinculo-ambiguo': M.vinculo,
    retido: M.semPrecoNoErp,
    'vinculo-duplicado': M.vinculo,
    'alvo-invalido': M.vinculo,
    'chamadas-desligadas': M.chamadasDesligadas,
    'credencial-ausente': M.credencial,
    'credencial-invalida': M.credencial,
    'conta-parada': M.credencial,
    ausente: 'olhar',
    'linha-divergente': M.vinculo,
    'nao-e-variacao': M.vinculo,
    removido: M.removidoOuBloqueado,
    bloqueado: M.removidoOuBloqueado,
    'guarda-ilegivel': M.leitura,
    'sob-consulta-ilegivel': M.leitura,
    'atual-ilegivel': M.leitura,
    'leitura-ilegivel': M.leitura,
    'leitura-recusada': M.leitura,
    'sem-restauracao': M.semCopia,
  };

const MOTIVO_DO_ESTOQUE: Readonly<
  Record<MotivoPuloEstoqueLi | MotivoDescarteEstoqueLi, MotivoDoMapaLi>
> = {
  'conta-inexistente': M.conta,
  'conta-inativa': M.conta,
  'conta-sem-deposito': M.semDeposito,
  'deposito-mudou': M.contaMudou,
  'produto-inexistente': M.vinculo,
  'sem-vinculo': M.vinculo,
  pai: M.vinculo,
  'nao-suportado': M.vinculo,
  'vinculo-ambiguo': M.vinculo,
  paridade: M.estoqueIndeciso,
  retido: M.estoqueIndeciso,
  'estoque-ambiguo': M.estoqueIndeciso,
  'vinculo-duplicado': M.vinculo,
  'alvo-invalido': M.vinculo,
  'chamadas-desligadas': M.chamadasDesligadas,
  'credencial-ausente': M.credencial,
  'credencial-invalida': M.credencial,
  'conta-parada': M.credencial,
  ausente: 'olhar',
  'linha-divergente': M.vinculo,
  'leitura-ilegivel': M.leitura,
  'leitura-recusada': M.leitura,
  'reserva-ilegivel': M.leitura,
  'sem-restauracao': M.semCopia,
};

/** A send that the target decision kept from the store: closed or outside the canary, or no target. */
const MOTIVO_DO_NAO_ENVIADO: Readonly<Record<MotivoDryRunLi, MotivoNaoChegouLi>> = {
  valvula: M.desligado,
  'sem-canario': M.desligado,
  'fora-do-canario': M.desligado,
  'alvo-invalido': M.vinculo,
};

const porMotivo = (m: MotivoDoMapaLi): DesfechoDaPublicacaoLi =>
  m === 'olhar' ? OLHAR : naoChegou(m);

function impossivel(fluxo: string, resposta: string): never {
  throw new TypeError(`anuncio: resposta impossível do envio de ${fluxo} (${resposta})`);
}

/** The price run's answer, as the `preco` step reads it (module header). */
export function desfechoDoPrecoLi(r: ResultadoPrecoLi): DesfechoDaPublicacaoLi {
  switch (r.kind) {
    case 'refletido':
      return FEITO;
    case 'escrito':
      if (r.seguimento === 'sem-seguimento') return impossivel('preço', r.seguimento);
      return r.seguimento === 'nenhum' ? FEITO : naoChegou(M.naoConfirmado);
    case 'desligado':
      return naoChegou(M.desligado);
    case 'forma-invalida':
    case 'variacao-invalida':
      return naoChegou(M.configuracao);
    case 'variacao-suspeita':
      return naoChegou(M.variacaoSuspeita);
    case 'nao-enviado':
      return naoChegou(MOTIVO_DO_NAO_ENVIADO[r.motivo]);
    case 'recusado':
      return naoChegou(M.recusado);
    case 'pulado':
    case 'descartado':
      return porMotivo(MOTIVO_DO_PRECO[r.motivo]);
    case 'payload-invalido':
    case 'nao-baixado':
    case 'escrito-lote':
      return impossivel('preço', r.kind);
  }
}

/** The stock run's answer, as the `estoque` step reads it (module header). */
export function desfechoDoEstoqueLi(r: ResultadoEstoqueLi): DesfechoDaPublicacaoLi {
  switch (r.kind) {
    case 'refletido':
      return FEITO;
    case 'escrito':
      if (r.seguimento === 'sem-seguimento') return impossivel('estoque', r.seguimento);
      return r.seguimento === 'nenhum' ? FEITO : OLHAR;
    case 'desligado':
      return naoChegou(M.desligado);
    case 'teto-invalido':
      return naoChegou(M.configuracao);
    case 'nao-enviado':
      return naoChegou(MOTIVO_DO_NAO_ENVIADO[r.motivo]);
    case 'recusado':
      return naoChegou(M.recusado);
    case 'pulado':
    case 'descartado':
      return porMotivo(MOTIVO_DO_ESTOQUE[r.motivo]);
    case 'payload-invalido':
    case 'escrito-lote':
      return impossivel('estoque', r.kind);
  }
}

/**
 * The store id of a member the job holds hidden (`ocultos`), created by this run or an earlier one;
 * anything else is a bug.
 */
export async function idLiDoOcultoLi(e: EntradaDoPassoLi, produtoId: string): Promise<number> {
  const idLi = await idLiCriadoLi(e, produtoId);
  if (idLi === null || !Object.hasOwn(e.doc.ocultos, produtoId)) {
    throw new TypeError('anuncio: publicação de um membro que a loja não tem oculto');
  }
  return idLi;
}

/**
 * What `corpo` skips for a variation an earlier run left hidden that the store shows with its stock
 * unmanaged: its price only. Its `estoque` step runs first (the zero option included), and its
 * `mostrar` read then finds it visible and edits it as an existing variation, its price queued.
 */
export const PULAR_DO_VISIVEL_SEM_CONTROLE_LI: readonly EtapaAnuncioLi[] = [ETAPA_ANUNCIO_LI.preco];

/**
 * Whether `corpo` found the step's member visible with its stock unmanaged, read from its `pular`
 * (only its `estoque` step can then run, so no other skip needs ruling out).
 */
function visivelSemControleLi(e: EntradaComMotorLi): boolean {
  const pular = e.doc.membros.find((m) => m.produtoId === e.passo.produtoId)?.pular ?? [];
  return PULAR_DO_VISIVEL_SEM_CONTROLE_LI.every((x) => pular.includes(x));
}

/** The dry-run and hidden-member checks (module header): `false` under a listing dry run. */
async function podeEnviarLi(e: EntradaComMotorLi): Promise<boolean> {
  const { ambiente } = e.deps;
  if (modoDoEnviarLi(ambiente, e.doc.contaId, e.doc.produtoId) !== MODO_LI.on) return false;
  await idLiDoOcultoLi(e, e.passo.produtoId);
  return true;
}

/**
 * The step's result from the run's answer. `comZero`: the stock went to the store with zero because
 * the ERP never stocked the variation, said in ONE note when the step is done.
 */
async function passoDaPublicacaoLi(
  e: EntradaComMotorLi,
  fluxo: typeof FLUXO_LI.preco | typeof FLUXO_LI.estoque,
  d: DesfechoDaPublicacaoLi,
  comZero: boolean,
): Promise<DesfechoDoPassoLi> {
  switch (d.kind) {
    case 'feito': {
      if (!comZero) return feito([], []);
      const rotulo = await rotuloDaRaizLi(e.db, e.passo.produtoId);
      const N = CODIGO_NOTA_ANUNCIO_LI;
      return feito([], [notaAcumuladaLi(e, N.novasComZero, [rotulo], (t) => ({ skus: t }))]);
    }
    case 'olhar':
      return olharLi();
    case 'nao-chegou': {
      const rotulo = await rotuloDaRaizLi(e.db, e.passo.produtoId);
      const params = paramsNaoChegouLi(fluxo, d.motivo, rotulo, visivelSemControleLi(e));
      return fluxo === FLUXO_LI.preco
        ? fim(erro({ codigo: CODIGO_ANUNCIO_LI.precoNaoChegou, params }, []))
        : fim(erro({ codigo: CODIGO_ANUNCIO_LI.estoqueNaoChegou, params }, []));
    }
  }
}

/** The `preco` step of a hidden variation (module header). */
export const executarPrecoDoFilhoLi: ExecutorDePassoLi['executar'] = async (e) => {
  if (!(await podeEnviarLi(e))) return feito([], []);
  const { contaId } = e.doc;
  const tarefa = tarefaPrecoLiSchema.parse({
    tipo: TIPO_TAREFA_PRECO_LI,
    contaId,
    produtoId: e.passo.produtoId,
    origem: ORIGEM_TAREFA_PRECO_LI.publicacao,
    janela: janelaPrecoLi(e.deps.agoraMs()),
    geracao: 0,
    baixar: true,
  });
  const deps: DepsPrecoLi = { ...e.deps.publicacao.preco, tentativa: TASK_MAX_ATTEMPTS - 1 };
  invalidarContaEmCache(contaId);
  const d = desfechoDoPrecoLi(await processarTarefaPrecoLi(e.db, tarefa, deps));
  return passoDaPublicacaoLi(e, FLUXO_LI.preco, d, false);
};

/** The `estoque` step of a hidden variation (module header). */
export const executarEstoqueDoFilhoLi: ExecutorDePassoLi['executar'] = async (e) => {
  if (!(await podeEnviarLi(e))) return feito([], []);
  const { contaId } = e.doc;
  const { produtoId } = e.passo;
  const semEstoque = await semEstoqueNoErpLi(e.db, produtoId);
  const tarefa = tarefaEstoqueLiSchema.parse({
    tipo: TIPO_TAREFA_ESTOQUE_LI.estoque,
    contaId,
    produtoId,
    origem: ORIGEM_TAREFA_ESTOQUE_LI.publicacao,
    janela: janelaEstoqueLi(e.deps.agoraMs()),
    estoqueId: null,
    apagado: false,
    estoqueIds: null,
    geracao: 0,
  });
  const deps: DepsEstoqueLi = {
    ...e.deps.publicacao.estoque,
    tentativa: TASK_MAX_ATTEMPTS - 1,
    zeroSeNuncaTeveEstoque: true,
  };
  invalidarContaEmCache(contaId);
  const d = desfechoDoEstoqueLi(await processarTarefaEstoqueLi(e.db, tarefa, deps));
  return passoDaPublicacaoLi(e, FLUXO_LI.estoque, d, semEstoque === true);
};
