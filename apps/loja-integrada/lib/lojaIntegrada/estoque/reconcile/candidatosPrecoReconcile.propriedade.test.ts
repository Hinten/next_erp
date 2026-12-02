/**
 * A property sweep of the nightly by-id price read's decisions (master plan step 13, PR 13-f2):
 *
 *  - the classification of an answered row ≡ an INDEPENDENT integer-centavos oracle written here
 *    (no shared helper): reflected, a refused lowering or a candidate, and the candidate's `d`, for
 *    random targets, random store spellings (four-decimal text, JSON numbers, `null`, the zero
 *    text) and every clear forma;
 *  - the read driven by the pure transitions alone (the batch, the halving, the cursor, the capped
 *    lists) against an invented store with up to three ids that always fail: it terminates; every
 *    id before the stop point is answered exactly once; the first failing id met is skipped and
 *    the read stops at the second; the calls stay within ⌈N / 100⌉ + 21 per failing id met (two at
 *    most); no id is in both lists or twice in one; and the root with both lists stays within the
 *    cap after every call.
 *
 * Deterministic: a 32-bit seeded generator (mulberry32), no new dependency. Invented values only.
 */
import { classificarSetPrecoLi } from '@delfrance/integrations-loja-integrada';
import {
  type EntradaSnapshotPrecoLi,
  type EnviadoPrecoLi,
  FLAG_ENTRADA_PRECO_LI,
  FORMA_PROMO_LIMPA_LI,
  type FormaPromoLimpaLi,
  baldeSnapshotEstoqueLi,
} from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import { linhaPrecoLi } from '../../testing/precoLi';
import { RUN_A } from '../../testing/reconcileEstoqueLi';
import {
  CONTADOR_LEITURA_PRECO_LI,
  ListaCandidatosPrecoLi,
  classificarLotePrecoLi,
  cursorAposRespostaLi,
  cursorDoRunPrecoLi,
  decidirFalhaDeLotePrecoLi,
  proximoLotePrecoLi,
} from './candidatosPrecoReconcile';
import type { BaldeLeituraPrecoLi } from './estadoPrecoReconcile';
import { IDS_BALDES_SNAPSHOT_LI } from './snapshotReconcile';

/** mulberry32: a deterministic generator in [0, 1). */
function gerador(semente: number): () => number {
  let s = semente >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const inteiro = (r: () => number, min: number, max: number) =>
  min + Math.floor(r() * (max - min + 1));

function escolher<T>(r: () => number, opcoes: readonly T[]): T {
  return opcoes[Math.floor(r() * opcoes.length)] as T;
}

/* -------------------------------------------------------------------------- */
/*                           The classification oracle                        */
/* -------------------------------------------------------------------------- */

/** A store leaf as drawn: its centavos (`null` = empty) and how the store spells it. */
interface ValorSorteado {
  readonly centavos: number | null;
  readonly cru: string | number | null;
}

/** Four-decimal text of `c` centavos, built from the integer alone (no float formatting). */
function texto4(c: number): string {
  return `${String(Math.floor(c / 100))}.${String(c % 100).padStart(2, '0')}00`;
}

function valorSorteado(r: () => number, perto: number): ValorSorteado {
  const c = escolher(r, [
    perto,
    perto + 1,
    Math.max(0, perto - 1),
    inteiro(r, 1, 99_999),
    0,
    perto,
  ]);
  const como = r();
  if (como < 0.12) return { centavos: null, cru: null };
  if (c === 0 && como < 0.3) return { centavos: 0, cru: '0.0000' };
  // A JSON number with at most two decimals: c / 100 reads back as exactly c.
  if (como < 0.45) return { centavos: c, cru: c / 100 };
  return { centavos: c, cru: texto4(c) };
}

/** The oracle (module header): integers only. */
function oraculo(
  alvo: { readonly c: number; readonly q: number | null },
  cheio: number | null,
  promo: number | null,
  forma: FormaPromoLimpaLi,
  permitirBaixar: boolean,
): { readonly veredicto: 'refletido' | 'nao-baixado' | 'candidato'; readonly d: number | null } {
  const positivo = (v: number | null): number | null => (v !== null && v > 0 ? v : null);
  const cheioP = positivo(cheio);
  const promoP = positivo(promo);
  const limpo = promoP === null;
  const refletido =
    cheio === alvo.c &&
    (alvo.q === null
      ? limpo || (forma === FORMA_PROMO_LIMPA_LI.igualCheio && promoP === cheioP)
      : promo === alvo.q);
  if (refletido) return { veredicto: 'refletido', d: null };
  const efetivoLoja =
    cheioP === null && promoP === null
      ? null
      : Math.min(cheioP ?? Number.POSITIVE_INFINITY, promoP ?? Number.POSITIVE_INFINITY);
  const efetivoNovo = alvo.q === null ? alvo.c : Math.min(alvo.c, alvo.q);
  const baixa =
    (cheioP !== null && alvo.c < cheioP) ||
    (alvo.q !== null && promoP !== null && alvo.q < promoP) ||
    (efetivoLoja !== null && efetivoNovo < efetivoLoja);
  if (baixa && !permitirBaixar) return { veredicto: 'nao-baixado', d: null };
  return { veredicto: 'candidato', d: efetivoNovo - (efetivoLoja ?? 0) };
}

describe('the classification against an integer-centavos oracle', () => {
  it(
    '2 000 draws: reflected / refused / candidate and d agree with the oracle',
    { timeout: 60_000 },
    () => {
      // CI runners are several times slower under load: the sweep keeps a wide margin.
      const r = gerador(0x13f2a);
      const formas = [
        FORMA_PROMO_LIMPA_LI.nulo,
        FORMA_PROMO_LIMPA_LI.zero,
        FORMA_PROMO_LIMPA_LI.igualCheio,
      ];
      const vistos = new Set<string>();
      for (let n = 0; n < 2_000; n += 1) {
        const c = inteiro(r, 1, 99_999);
        const q = r() < 0.4 ? null : escolher(r, [c, c - 1, c + 1, inteiro(r, 1, 99_999)]);
        const alvo = { c, q: q !== null && q > 0 ? q : null };
        const cheio = valorSorteado(r, c);
        const promo = valorSorteado(r, alvo.q ?? (r() < 0.5 ? c : 0));
        const forma = escolher(r, formas);
        const permitirBaixar = r() < 0.3;
        const resposta = classificarSetPrecoLi(['1001'], {
          objects: [linhaPrecoLi(1001, { cheio: cheio.cru, promocional: promo.cru } as never)],
          not_found: [],
        });
        const s = classificarLotePrecoLi({
          perguntas: [{ idLi: '1001', produtoId: 'p', alvo, anterior: null }],
          resposta,
          forma,
          permitirBaixar,
          memoria: new Map(),
        });
        const esperado = oraculo(alvo, cheio.centavos, promo.centavos, forma, permitirBaixar);
        const contador = (nome: string) => s.contadores.get(nome) ?? 0;
        const veredicto =
          contador(CONTADOR_LEITURA_PRECO_LI.refletidos) === 1
            ? 'refletido'
            : contador(CONTADOR_LEITURA_PRECO_LI.naoBaixados) === 1
              ? 'nao-baixado'
              : 'candidato';
        const contexto = { alvo, cheio: cheio.cru, promo: promo.cru, forma, permitirBaixar };
        expect(veredicto, JSON.stringify(contexto)).toBe(esperado.veredicto);
        expect(s.candidatos[0]?.d ?? null, JSON.stringify(contexto)).toBe(esperado.d);
        vistos.add(esperado.veredicto);
      }
      // Anti-vacuity: the draws reach every verdict.
      expect([...vistos].sort()).toEqual(['candidato', 'nao-baixado', 'refletido']);
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                       The read driven by the transitions                   */
/* -------------------------------------------------------------------------- */

/** The 32 buckets of THIS run, every id askable. */
function baldesDe(ids: readonly string[]): Map<string, BaldeLeituraPrecoLi> {
  const mapa = new Map<string, BaldeLeituraPrecoLi>();
  for (const id of IDS_BALDES_SNAPSHOT_LI) {
    mapa.set(id, { id, desteRun: true, e: new Map<string, EntradaSnapshotPrecoLi>() });
  }
  for (const idLi of ids) {
    const b = mapa.get(baldeSnapshotEstoqueLi(idLi) ?? '');
    (b?.e as Map<string, EntradaSnapshotPrecoLi> | undefined)?.set(idLi, {
      p: `p${idLi}`,
      f: FLAG_ENTRADA_PRECO_LI.valido,
      a: { c: 1111, q: null },
    });
  }
  return mapa;
}

/** Bucket order, then numeric: the order the read asks in. */
const ordemDaLeitura = (a: string, b: string) => {
  const ba = Number(baldeSnapshotEstoqueLi(a));
  const bb = Number(baldeSnapshotEstoqueLi(b));
  return ba !== bb ? ba - bb : Number(a) - Number(b);
};

describe('the read driven by the pure transitions', () => {
  it(
    'terminates, asks each id once, skips the first failing id, stops at the second, within the call bound and the byte cap',
    { timeout: 60_000 },
    () => {
      // CI runners are several times slower under load: the sweep keeps a wide margin.
      const r = gerador(0x2f13);
      let comParada = 0;
      let comPulo = 0;
      for (let sorteio = 0; sorteio < 400; sorteio += 1) {
        const n = inteiro(r, 1, 1_000);
        const conjunto = new Set<string>();
        while (conjunto.size < n) conjunto.add(String(inteiro(r, 1_000, 2_000_000)));
        const ids = [...conjunto];
        const ordenados = [...ids].sort(ordemDaLeitura);
        const falham = new Set<string>();
        const quantasFalham = inteiro(r, 0, 3);
        while (falham.size < Math.min(quantasFalham, n)) falham.add(escolher(r, ids));
        const memoria = new Map<string, EnviadoPrecoLi>(
          ids.filter(() => r() < 0.3).map((i) => [i, { i, h: '1111:0:2222:0', n: 1 }]),
        );
        const base = inteiro(r, 0, 5_000);
        const limite = r() < 0.5 ? 1_000_000 : base + inteiro(r, 500, 40_000);
        const lista = new ListaCandidatosPrecoLi({ candidatos: [], mantidos: [], limite });
        const mapa = baldesDe(ids);
        let cursor = cursorDoRunPrecoLi(null, RUN_A, 0);
        let pulados = 0;
        let chamadas = 0;
        let fim: 'concluida' | 'interrompida' | 'raiz-cheia' | null = null;
        const respondidos = new Map<string, number>();
        const puladosIds: string[] = [];
        let parouEm: string | null = null;
        for (let passo = 0; passo < 5_000 && fim === null; passo += 1) {
          const lote = proximoLotePrecoLi((id) => mapa.get(id), cursor);
          if (lote.tipo !== 'lote') throw new Error('todos os baldes estão em memória');
          if (lote.perguntas.length === 0) {
            fim = 'concluida';
            break;
          }
          chamadas += 1;
          const falhou = lote.perguntas.some((p) => falham.has(p.idLi));
          if (falhou) {
            const d = decidirFalhaDeLotePrecoLi({
              cursor,
              perguntas: lote.perguntas,
              puladosAntes: pulados,
            });
            if (d.tipo === 'metade') cursor = d.cursor;
            else if (d.tipo === 'interromper') {
              parouEm = d.pergunta.idLi;
              fim = 'interrompida';
            } else {
              const linha = memoria.get(d.pergunta.idLi);
              const a = lista.aplicar(base, { mantidos: linha ? [linha] : [], candidatos: [] });
              if (a.tipo === 'raiz-cheia') fim = 'raiz-cheia';
              else {
                pulados += 1;
                puladosIds.push(d.pergunta.idLi);
                cursor = d.cursor;
              }
            }
          } else {
            const pedidos = lote.perguntas.map((p) => p.idLi);
            // Every third id differs from its target (a candidate), every fifth is not found.
            const objects = pedidos
              .filter((id) => Number(id) % 5 !== 0)
              .map((id) =>
                linhaPrecoLi(Number(id), { cheio: Number(id) % 3 === 0 ? '10.0000' : '11.1100' }),
              );
            const notFound = pedidos.filter((id) => Number(id) % 5 === 0);
            const resposta = classificarSetPrecoLi(pedidos, { objects, not_found: notFound });
            const s = classificarLotePrecoLi({
              perguntas: lote.perguntas,
              resposta,
              forma: FORMA_PROMO_LIMPA_LI.nulo,
              permitirBaixar: false,
              memoria,
            });
            const a = lista.aplicar(base, { mantidos: s.mantidos, candidatos: s.candidatos });
            if (a.tipo === 'raiz-cheia') fim = 'raiz-cheia';
            else {
              for (const id of pedidos) respondidos.set(id, (respondidos.get(id) ?? 0) + 1);
              const ultimo = lote.perguntas.at(-1);
              if (ultimo !== undefined) cursor = cursorAposRespostaLi(cursor, ultimo);
            }
          }
          expect(base + lista.bytes()).toBeLessThanOrEqual(limite);
          const { candidatos, mantidos } = lista.lista();
          const ic = new Set(candidatos.map((c) => c.i));
          const im = new Set(mantidos.map((m) => m.i));
          expect(ic.size).toBe(candidatos.length);
          expect(im.size).toBe(mantidos.length);
          for (const i of im) expect(ic.has(i)).toBe(false);
        }
        expect(fim).not.toBeNull();
        if (fim === 'raiz-cheia') continue;
        // The failing ids in the order the read meets them.
        const falhasEmOrdem = ordenados.filter((id) => falham.has(id));
        const [primeira, segunda] = falhasEmOrdem;
        expect(puladosIds).toEqual(primeira === undefined ? [] : [primeira]);
        expect(parouEm).toBe(segunda ?? null);
        const parada = segunda === undefined ? ordenados.length : ordenados.indexOf(segunda);
        for (const id of ordenados.slice(0, parada)) {
          expect(respondidos.get(id) ?? 0, id).toBe(falham.has(id) ? 0 : 1);
        }
        for (const id of ordenados.slice(parada)) expect(respondidos.has(id)).toBe(false);
        const met = Math.min(falhasEmOrdem.length, 2);
        expect(chamadas).toBeLessThanOrEqual(Math.ceil(n / 100) + 21 * met);
        if (segunda !== undefined) comParada += 1;
        if (primeira !== undefined) comPulo += 1;
      }
      // Anti-vacuity: the draws reach a skip and a stop.
      expect(comPulo).toBeGreaterThan(0);
      expect(comParada).toBeGreaterThan(0);
    },
  );
});
