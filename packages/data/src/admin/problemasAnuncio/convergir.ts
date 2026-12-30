import type { Firestore } from 'firebase-admin/firestore';
import { valuesEqual } from '@delfrance/core/equality';
import type { AlvoProblemaAnuncio, LeituraProblemaAnuncio } from '@delfrance/schemas';
import { gravarProblemaAnuncio } from './gravarProblemaAnuncio';
import type {
  IdentidadeProblemaAnuncio,
  ObservacaoProblemaAnuncio,
  ResultadoProblemaAnuncio,
} from './transicao';

type Link = Readonly<Record<string, unknown>>;

/** How one channel reads its own listing link. Pure: called on event payloads. */
export interface LeitorDeLink {
  /** The listing this link speaks for, or `null` (a draft, a family key…). */
  readonly anuncioId: (link: Link) => string | null;
  /** Whatever names the account. Only compared between two versions of ONE link. */
  readonly conta: (link: Link) => unknown;
  readonly ler: (link: Link) => LeituraProblemaAnuncio;
}

export interface LinkAVerificar {
  readonly anuncioId: string;
  /** The side of the write that named it: resolve the account and the produto from it. */
  readonly link: Link;
}

/**
 * The listings one link write asks about, from the payload alone: ZERO reads.
 *
 * ⚠️ COST: stock and price writebacks rewrite these documents all day, so a
 * write that leaves the reading as it was must return `[]` here.
 */
export function linksAVerificar(
  leitor: LeitorDeLink,
  antes: Link | null,
  depois: Link | null,
): LinkAVerificar[] {
  const lado = (link: Link | null) => {
    const anuncioId = link === null ? null : leitor.anuncioId(link);
    return link === null || anuncioId === null
      ? null
      : { anuncioId, link, conta: leitor.conta(link), leitura: leitor.ler(link) };
  };
  const de = lado(antes);
  const para = lado(depois);
  if (de && para && de.anuncioId === para.anuncioId && de.conta === para.conta) {
    return valuesEqual(de.leitura, para.leitura) ? [] : [para];
  }
  // Linked, unlinked or re-pointed. The new side asks even when healthy: another
  // link may have opened the row of the listing this one now speaks for. The old
  // side does not, because a listing that was healthy has no row to close.
  const alvos: LinkAVerificar[] = [];
  if (de && de.leitura.tipo !== 'saudavel') alvos.push(de);
  if (para && para.leitura.tipo !== 'nao-lido') alvos.push(para);
  return alvos;
}

export interface ObservacaoDoLink {
  readonly observacao: ObservacaoProblemaAnuncio;
  readonly identidade: IdentidadeProblemaAnuncio;
}

const MAX_RODADAS = 3;

/**
 * Bring one listing's row in line with its CURRENT link.
 *
 * Races (root `CLAUDE.md` rule 7): events are replayed and arrive out of order,
 * so an event only says WHICH listing to look at. `observar` reads the link as
 * it is now, and is called again after every write: whoever writes last has also
 * seen the final state. Still moving after {@link MAX_RODADAS} throws, and
 * Eventarc redelivers.
 *
 * `observar` answering `null` means this link has no say about the listing.
 */
export async function convergirProblemaAnuncio(
  db: Firestore,
  alvo: AlvoProblemaAnuncio,
  observar: () => Promise<ObservacaoDoLink | null>,
  agoraMs: number,
): Promise<ResultadoProblemaAnuncio> {
  let resultado: ResultadoProblemaAnuncio = 'inalterado';
  let visto = await observar();
  for (let rodada = 0; rodada < MAX_RODADAS; rodada += 1) {
    if (visto === null) return resultado;
    const gravado = await gravarProblemaAnuncio(
      db,
      alvo,
      visto.identidade,
      visto.observacao,
      agoraMs,
    );
    // Nothing written here, so nothing of ours can be stale.
    if (gravado === 'inalterado') return resultado;
    resultado = gravado;
    const agora = await observar();
    if (valuesEqual(visto, agora)) return resultado;
    visto = agora;
  }
  throw new Error(
    `problemasAnuncio ${alvo.canal}/${alvo.anuncioId}: the link kept changing for ${String(MAX_RODADAS)} rounds`,
  );
}
