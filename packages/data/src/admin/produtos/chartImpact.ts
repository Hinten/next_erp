import type { FieldPath, Firestore, Transaction } from 'firebase-admin/firestore';
import { toOuterRef } from '@delfrance/schemas';
import { produtoCollection, produtoMercadoLivreLinkCollection } from '../collections';
import { contaRefForms } from './integracoesComProduto';

// Only these two ref spellings are written/read by the ERP. Caps stop a popular table from
// turning an on-demand review into an unbounded scan. A truncated preview cannot authorize edits.
export async function readChartImpact(
  ctx: { db: Firestore; tx: Transaction },
  tabMediId: string,
  integracaoId: string,
  documentId: FieldPath,
) {
  const path = 'tabMedi/' + tabMediId;
  const impacto = [];
  let incompleto = false;
  const rows = await ctx.tx.get(
    produtoCollection
      .ref(ctx.db, {})
      .where('tabelaDeMedidasModaUid', 'in', [path, toOuterRef(path)])
      .orderBy(documentId)
      .select('nome')
      .limit(21),
  );
  for (const row of rows.docs.slice(0, 20)) {
    const links = await ctx.tx.get(
      produtoMercadoLivreLinkCollection
        .ref(ctx.db, { produtoId: row.id })
        .where('contaOuterRef', 'in', contaRefForms(integracaoId))
        .select('id')
        .limit(11),
    );
    incompleto ||= links.size > 10;
    impacto.push({
      produtoId: row.id,
      nome: row.get('nome') ?? null,
      anuncios: links.docs
        .slice(0, 10)
        .map((l) => String(l.get('id') || l.id))
        .sort(),
    });
  }
  return { impacto, incompleto: incompleto || rows.size > 20 };
}
