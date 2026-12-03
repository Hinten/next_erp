/**
 * Recovery (#2094, decision 2): put back the documents a `reparar --apply`
 * deleted, from its pre-image file.
 *
 * CREATE-ONLY, document by document. A path that exists again is reported
 * `ja-existe` and left alone — restore never overwrites, so it is safe to run
 * over an intent whose transaction never committed (the document is still
 * there) and safe to run twice.
 *
 * ⚠️ Restoring a source link does NOT undo the rest of its unit: the members
 * and family links the repair created, and its completed receipt in
 * `migracoesUptinMercadoLivre` (which makes publish refuse the old item), stay.
 * Those are in the repair's evidence file, op by op, for a human to revert if
 * that is really what is wanted.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { isAlreadyExists } from '@delfrance/data/admin';

import { refDoCaminho } from './caminhos';
import { decodificar } from './preImagem';
import type { Evidencia } from './jsonl';
import type { Raw } from './tipos';

export interface ResumoRestauracao {
  restaurados: number;
  jaExistiam: number;
}

/**
 * Every pre-imaged path of the file (optionally one unit's), with its LAST
 * recorded data — an OCC retry re-records the same document.
 */
export function preImagensDoArquivo(
  linhas: readonly Raw[],
  unidade?: string,
): Map<string, { unidade: string; data: unknown }> {
  const out = new Map<string, { unidade: string; data: unknown }>();
  for (const l of linhas) {
    if (l.kind !== 'intencao' || typeof l.path !== 'string' || typeof l.unidade !== 'string') {
      continue;
    }
    if (unidade != null && l.unidade !== unidade) continue;
    out.set(l.path, { unidade: l.unidade, data: l.data });
  }
  return out;
}

export async function executarRestauracao(
  deps: { db: Firestore; apply: boolean; evidencia: Evidencia },
  preImagens: ReadonlyMap<string, { unidade: string; data: unknown }>,
): Promise<ResumoRestauracao> {
  const resumo: ResumoRestauracao = { restaurados: 0, jaExistiam: 0 };
  for (const [path, { unidade, data }] of preImagens) {
    const ref = refDoCaminho(deps.db, path);
    if (!deps.apply) {
      const existe = (await ref.get()).exists;
      if (existe) resumo.jaExistiam += 1;
      else resumo.restaurados += 1;
      deps.evidencia.escrever({
        kind: 'restauracao',
        unidade,
        path,
        resultado: existe ? 'ja-existe' : 'restauraria',
      });
      continue;
    }
    try {
      await ref.create(decodificar(data, deps.db) as Raw);
      resumo.restaurados += 1;
      deps.evidencia.escrever({ kind: 'restauracao', unidade, path, resultado: 'restaurado' });
    } catch (err) {
      if (!isAlreadyExists(err)) throw err;
      resumo.jaExistiam += 1;
      deps.evidencia.escrever({ kind: 'restauracao', unidade, path, resultado: 'ja-existe' });
    }
  }
  return resumo;
}
