/**
 * The daily reconcile's UNCACHED re-reads of the contas for its PRICE arm (master plan step 13, PR
 * 13-f1): is a conta still the one the run priced? The price twin of `contasReconcile.ts`, apart
 * from it so `ContaRevistaLi`'s keys never move (its own suite compares them exactly).
 *
 * ## The tabelas a run prices with ({@link tabelasDobradasLi}, pure)
 *
 * A conta names its tabelas by ref (`tabelasDaContaLi`, either stored form). A run prices with them
 * FOLDED: the normal one, and the promotional one — `null` when the conta names none OR names its
 * normal one again ("no promo list": the same pricing, spelled two ways). No normal tabela ⇒ the
 * conta is not priced at all. Both folds are defined in `preco/tabelasLi.ts` and re-exported here.
 *
 * Equal: `{ N, null }` ≡ `{ N, N }`. Distinct: `{ N, P }`; another normal tabela; no normal one.
 *
 * ## Is the conta still the one the run priced? ({@link indisponibilidadePrecoLi}, pure)
 *
 * Gone (or no longer a Loja Integrada conta) ⇒ `conta-ausente`; inactive ⇒ `conta-inativa`; folded
 * tabelas other than the ones the run fixed ⇒ `tabela-mudou`. Otherwise available. A run never
 * prices one conta from two tabelas: what a re-point changes is the release's to ask for.
 *
 * ## Does a tabela change ask for a new run? ({@link tabelaQuePedeRevisaoLi}, pure, PR 13-f3)
 *
 * The price twin of `depositoQuePedeRevisaoLi` (`contasReconcile.ts`): the µs a conta's tabela
 * re-point asks a new run by — its update time — or 0. Active, existing, naming a normal tabela,
 * its folded tabelas other than the ones the run fixed, and a stamp read: that stamp. A conta the
 * run did not price, created at or after the run's start and never written since, asks nothing
 * (the next night prices it). The queue phase records it in a run counter
 * (`CONTADOR_TABELA_MUDOU_LI`), and so does the release (below); the release then asks ONE
 * `retabela` run from it ({@link idExecucaoRetabelaLi}, `despachoReconcile.ts`) unless a depósito
 * re-run is due, which wins.
 *
 * ## Does a tabela re-point ask for a new run at the release? ({@link revisaoDeTabelaNaLiberacaoLi})
 *
 * A conta re-pointed while a run holds the lease was priced at its old tabelas. (The conta
 * trigger's tabela arm, PR 13-f4, which started a run per re-point, was REMOVED; since then the
 * re-run sends no price for a conta no "Atualizar preços" request names.) So a run that still carries
 * price, with no depósito re-run due (its `depositoMudouEmUs` still 0 — a due `redeposito` wins
 * and the check is skipped, `despachoReconcile.ts`), checks the contas ONCE at its release — the
 * depósito check's own listing when that check runs too, never a second one — and asks for ONE
 * full run after it, named by the newest stamp.
 * Suspects: an active conta with a depósito, naming a normal tabela, whose folded tabelas are not
 * the ones the run fixed ({@link tabelasFixadasDoRunLi}: the take's, kept on the conta's price root
 * until the next run's take) or that the run did not price at all. Only the suspects are read again
 * by id, for their stamps, through {@link tabelaQuePedeRevisaoLi}.
 *
 * Equal (no re-run): `{ N, null }` ≡ `{ N, N }`; `documents/listaDePrecos/X` ≡ `listaDePrecos/X`.
 * Distinct (a re-run): `N1` against `N2`; `{ N, null }` against `{ N, P }`; `{ N, P }` against
 * `{ N, Q }`; a conta the run did not price now naming a tabela.
 *
 * Point reads by id, ONE `getAll` per call, never `contaCache.ts` — and the release check's one
 * conta listing (`core/contas.ts`, shared with the depósito check, no new index): what it decides
 * is an aviso, and later a send. Next-free, `db` a parameter; this module logs nothing.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  integracaoCollection,
  sincPrecoLojaIntegradaCollection,
} from '@delfrance/data/admin/collections';
import {
  INTEGRACAO_TIPO,
  type TabelasPrecoLi,
  execucaoContaPrecoLiSchema,
} from '@delfrance/schemas';

import { agoraUsDe, relogioDoDocumentoUs } from '../../avisos/avisos';
import { type ContasLojaIntegrada, listarContasLojaIntegrada } from '../../core/contas';
import { mesmasTabelasPrecoLi, tabelasDaContaLi, tabelasDobradasLi } from '../../preco/tabelasLi';

export { mesmasTabelasPrecoLi, tabelasDobradasLi };

/** One conta, as read now, for the price arm. */
export interface ContaPrecoRevistaLi {
  readonly contaId: string;
  /** The document exists AND is a Loja Integrada conta. */
  readonly existe: boolean;
  /** `false` only when the document says so explicitly (the listing's rule). */
  readonly ativo: boolean;
  /** Its tabelas, folded ({@link tabelasDobradasLi}); `null` = no normal tabela. */
  readonly tabelas: TabelasPrecoLi | null;
  /** The operator-facing store name (`''` when not a string). */
  readonly nome: string;
  /** µs of the read's `updateTime` (`null` when absent). */
  readonly versaoUs: number | null;
  /** µs of the document's `createTime` (`null` when absent). */
  readonly criadaUs: number | null;
}

/** Why a conta is not the conta the run priced. */
export type IndisponibilidadePrecoLi = 'conta-ausente' | 'conta-inativa' | 'tabela-mudou';

/** Named members of {@link IndisponibilidadePrecoLi}. */
export const INDISPONIBILIDADE_PRECO_LI = {
  ausente: 'conta-ausente',
  inativa: 'conta-inativa',
  tabelaMudou: 'tabela-mudou',
} as const satisfies Record<string, IndisponibilidadePrecoLi>;

/** The id of the run a release asks for after a tabela re-point (module header). */
export function idExecucaoRetabelaLi(versaoUs: number): string {
  return `estoque-reconcile-retabela-${String(versaoUs)}`;
}

/** Every conta of `contaIds`, read now, by id, in ONE `getAll` (module header). */
export async function reverContasPrecoLi(
  db: Firestore,
  contaIds: readonly string[],
): Promise<Map<string, ContaPrecoRevistaLi>> {
  const revistas = new Map<string, ContaPrecoRevistaLi>();
  if (contaIds.length === 0) return revistas;
  const snaps = await db.getAll(...contaIds.map((id) => integracaoCollection.docRef(db, {}, id)));
  contaIds.forEach((contaId, n) => {
    const snap = snaps[n];
    const dados: Readonly<Record<string, unknown>> | undefined = snap?.exists
      ? (snap.data() as Record<string, unknown> | undefined)
      : undefined;
    const existe = dados !== undefined && dados.tipo === INTEGRACAO_TIPO.lojaIntegrada;
    revistas.set(contaId, {
      contaId,
      existe,
      ativo: existe && dados.ativo !== false,
      tabelas: existe ? tabelasDobradasLi(tabelasDaContaLi(dados)) : null,
      nome: existe && typeof dados.nome === 'string' ? dados.nome : '',
      versaoUs:
        snap?.exists === true && snap.updateTime !== undefined
          ? relogioDoDocumentoUs(snap.updateTime)
          : null,
      criadaUs:
        snap?.exists === true && snap.createTime !== undefined
          ? relogioDoDocumentoUs(snap.createTime)
          : null,
    });
  });
  return revistas;
}

/**
 * Why `conta` is not the conta the run priced at `tabelasDoRun`, or `null` when it is (module
 * header). Pure. Absent from the map counts as gone.
 */
export function indisponibilidadePrecoLi(
  conta: ContaPrecoRevistaLi | undefined,
  tabelasDoRun: TabelasPrecoLi,
): IndisponibilidadePrecoLi | null {
  if (conta === undefined || !conta.existe) return INDISPONIBILIDADE_PRECO_LI.ausente;
  if (!conta.ativo) return INDISPONIBILIDADE_PRECO_LI.inativa;
  if (conta.tabelas === null || !mesmasTabelasPrecoLi(conta.tabelas, tabelasDoRun)) {
    return INDISPONIBILIDADE_PRECO_LI.tabelaMudou;
  }
  return null;
}

/**
 * The µs `revista`'s tabela change asks a new run by, or 0 (module header, "Does a tabela change
 * ask for a new run?"). `fixadas` are the tabelas the run fixed for the conta (`undefined`: the run
 * did not price it); `runIniciadoEmUs` the run's start in µs. Pure.
 *
 * Equal (⇒ 0): the same folded pair (`{ N, null }` against `{ N, N }`); inactive; gone; no normal
 * tabela; no stamp; created during the run and never written. Distinct (⇒ its stamp): another
 * normal tabela; another promotional one; a conta the run did not price, written since its creation.
 */
export function tabelaQuePedeRevisaoLi(
  revista: ContaPrecoRevistaLi | undefined,
  fixadas: TabelasPrecoLi | undefined,
  runIniciadoEmUs: number,
): number {
  if (revista === undefined || !revista.existe || !revista.ativo || revista.tabelas === null) {
    return 0;
  }
  if (fixadas !== undefined && mesmasTabelasPrecoLi(revista.tabelas, fixadas)) return 0;
  if (revista.versaoUs === null) return 0;
  const criadaNoRun =
    fixadas === undefined &&
    revista.criadaUs !== null &&
    revista.criadaUs >= runIniciadoEmUs &&
    revista.criadaUs === revista.versaoUs;
  return criadaNoRun ? 0 : revista.versaoUs;
}

/**
 * The tabelas THIS run fixed for each of `contaIds` (module header), read from each conta's price
 * root `sincPrecoLojaIntegrada/{conta}` in ONE `getAll` masked to `execucaoPreco`. A root that is
 * absent, off `execucaoContaPrecoLiSchema`, or of another `execucaoId` is absent from the map: the
 * run did not price that conta. An empty `contaIds` reads nothing.
 */
export async function tabelasFixadasDoRunLi(
  db: Firestore,
  execucaoId: string,
  contaIds: readonly string[],
): Promise<Map<string, TabelasPrecoLi>> {
  const fixadas = new Map<string, TabelasPrecoLi>();
  if (contaIds.length === 0) return fixadas;
  const raizes = await db.getAll(
    ...contaIds.map((id) => sincPrecoLojaIntegradaCollection.docRef(db, {}, id)),
    { fieldMask: ['execucaoPreco'] },
  );
  contaIds.forEach((contaId, n) => {
    const snap = raizes[n];
    if (snap === undefined || !snap.exists) return;
    const bruto: Readonly<Record<string, unknown>> = snap.data() ?? {};
    const execucao = execucaoContaPrecoLiSchema.safeParse(
      Object.hasOwn(bruto, 'execucaoPreco') ? bruto.execucaoPreco : undefined,
    );
    if (!execucao.success || execucao.data.execucaoId !== execucaoId) return;
    fixadas.set(contaId, execucao.data.tabelas);
  });
  return fixadas;
}

/**
 * The release's tabela check (module header, "Does a tabela re-point ask for a new run at the
 * release?"): the newest stamp of a conta whose tabelas ask for a new run, or 0. `fixadas` maps
 * each conta the run priced to the tabelas it fixed. ONE listing (`args.listar`, default: list
 * now), then the suspects only, read again by id in ONE `getAll`.
 */
export async function revisaoDeTabelaNaLiberacaoLi(
  db: Firestore,
  args: {
    readonly fixadas: ReadonlyMap<string, TabelasPrecoLi>;
    readonly runIniciadoEmMs: number;
    /** The release's one listing, shared with the depósito check; default: list now. */
    readonly listar?: () => Promise<ContasLojaIntegrada>;
  },
): Promise<number> {
  const { contas } = await (args.listar ?? (() => listarContasLojaIntegrada(db)))();
  const suspeitas = contas
    .filter((c) => {
      if (!c.ativo || c.depositoId === null) return false;
      const agora = tabelasDobradasLi({
        normal: c.tabelaNormalId,
        promocional: c.tabelaPromocionalId,
      });
      if (agora === null) return false;
      const fixadas = args.fixadas.get(c.integracaoId);
      return fixadas === undefined || !mesmasTabelasPrecoLi(agora, fixadas);
    })
    .map((c) => c.integracaoId);
  if (suspeitas.length === 0) return 0;
  const revistas = await reverContasPrecoLi(db, suspeitas);
  let maior = 0;
  for (const contaId of suspeitas) {
    maior = Math.max(
      maior,
      tabelaQuePedeRevisaoLi(
        revistas.get(contaId),
        args.fixadas.get(contaId),
        agoraUsDe({ nowMs: args.runIniciadoEmMs }),
      ),
    );
  }
  return maior;
}
