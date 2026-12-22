import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHAVE_AUDITORIA_DEVOLUCAO, auditoriaDevolucaoSchema } from './auditoriaDevolucao';

/**
 * The "Auditar devolução no marketplace" re-check sweeps (one per channel functions
 * codebase) find the audits due for a check with ONE collection-group query:
 *
 *   collectionGroup('incidentes')
 *     .where('auditoriaDevolucao.canal', '==', <canal>)
 *     .where('auditoriaDevolucao.status', '==', 'pendente')
 *     .where('auditoriaDevolucao.proximaConferenciaEm', '<=', <agora µs + 16 h>)
 *     .orderBy('auditoriaDevolucao.proximaConferenciaEm')
 *
 * It is no `meta.defaultQuery`, so `delfrance/default-query-needs-index` cannot see it;
 * on this Enterprise database an unindexed query does not fail, it full-scans every
 * incidente of every pedido and bills the data scanned (root CLAUDE.md rule 1). So the
 * index is pinned here, against the block's own field names, with the range field LAST.
 */

function findRepoRoot(startDir: string): string {
  let dir = startDir;
  while (dir !== dirname(dir)) {
    if (existsSync(resolve(dir, 'pnpm-workspace.yaml'))) return dir;
    dir = dirname(dir);
  }
  throw new Error('could not find pnpm-workspace.yaml above ' + startDir);
}

const repoRoot = findRepoRoot(dirname(fileURLToPath(import.meta.url)));
const parsed = JSON.parse(readFileSync(resolve(repoRoot, 'firestore.indexes.json'), 'utf8')) as {
  indexes?: Array<{
    collectionGroup?: string;
    queryScope?: string;
    fields?: Array<{ fieldPath?: string; order?: string }>;
  }>;
};

const prefixo = `${CHAVE_AUDITORIA_DEVOLUCAO}.`;

describe('the devolução audit sweep index', () => {
  it('declares exactly one (canal, status, proximaConferenciaEm) collection-group index on incidentes', () => {
    const matches = (parsed.indexes ?? []).filter(
      (index) =>
        index.collectionGroup === 'incidentes' &&
        (index.fields ?? []).some((f) => f.fieldPath?.startsWith(prefixo)),
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]?.queryScope).toBe('COLLECTION_GROUP');
    expect(matches[0]?.fields).toEqual([
      { fieldPath: `${prefixo}canal`, order: 'ASCENDING' },
      { fieldPath: `${prefixo}status`, order: 'ASCENDING' },
      { fieldPath: `${prefixo}proximaConferenciaEm`, order: 'ASCENDING' },
    ]);
  });

  it('names fields the block schema really has', () => {
    const campos = Object.keys(auditoriaDevolucaoSchema.shape);
    expect(campos).toContain('canal');
    expect(campos).toContain('status');
    expect(campos).toContain('proximaConferenciaEm');
  });
});
