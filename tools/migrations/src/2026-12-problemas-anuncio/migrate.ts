import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { resolverAviso } from '@delfrance/data/admin/avisos';
import { problemaAnuncioCollection } from '@delfrance/data/admin/collections';
import {
  convergirProblemaAnuncio,
  transicaoDoProblema,
} from '@delfrance/data/admin/problemas-anuncio';
import { TIPO_AVISO, idProblemaAnuncio } from '@delfrance/schemas';

import {
  emPiscinaOrdenada,
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import {
  lerVinculo,
  planejar,
  type Candidato,
  type OrigemDoVinculo,
  type VinculoLido,
} from './transform';

/**
 * The first fill of `problemasAnuncio` from the saved Mercado Livre and Shopee
 * links, and the end of the `anuncioComViolacao` avisos it replaces. Idempotent,
 * dry run by default. Runbook: `tools/migrations/problemas-anuncio.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:problemas-anuncio --project <id>
 *   pnpm --filter @delfrance/migrations migrate:problemas-anuncio --project <id> --apply
 *
 * It exists because a trigger only sees a link CHANGE: a listing already stopped
 * when the triggers shipped would stay unknown until the marketplace said
 * something new. It calls no marketplace.
 *
 * Races (root `CLAUDE.md` rule 7): the link is read again right before each write
 * and once after it, through the triggers' own `convergirProblemaAnuncio`, so a
 * link that changed since the walk is written as it is now. A row a person
 * already ignored stays ignored.
 *
 * ⚠️ Agents never run this against production.
 */
export const NOME = 'problemas-anuncio';

const PAGE_SIZE = 500;
/** Listings written at once; each is a few round trips on documents of its own. */
const CONCORRENCIA = 16;
const MOTIVO_DO_FECHAMENTO = 'substituido-por-problemas-anuncio';

/** The masks: exactly what the pure readers take from each link. */
const CAMPOS_ML = ['contaOuterRef', 'sku', 'status', 'sub_status', 'moderacoes'] as const;
const CAMPOS_SHOPEE = [
  'contaProdutoShopeeOuterRef',
  'item_id',
  'sku',
  'item_status',
  'estadoAnuncio',
  'deboost',
  'violations',
  'agendamentoFalhouEm',
  'ultimaPublicacao',
] as const;

function log(message: string): void {
  // eslint-disable-next-line no-console -- operator-facing run output
  console.log(`[${NOME}] ${message}`);
}

/** Walk one link group by document key, page by page. */
async function lerGrupo(base: Query, origem: OrigemDoVinculo): Promise<VinculoLido[]> {
  const lidos: VinculoLido[] = [];
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q = base.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const { docs } = await q.get();
    for (const d of docs) lidos.push({ origem, caminho: d.ref.path, dados: d.data() });
    if (docs.length < PAGE_SIZE) return lidos;
    cursor = docs[docs.length - 1];
  }
}

/** The link as it is now, while it still names the listing the plan is about. */
async function relerCandidato(ctx: MigrationContext, c: Candidato) {
  const dados = (await ctx.db.doc(c.vinculo.caminho).get()).data();
  if (dados === undefined) return null;
  // The account comes from the walk when the row relies on its parent for it.
  const agora = lerVinculo({ ...c.vinculo, dados }, () => `integracao/${c.alvo.contaId}`);
  if (agora === null || idProblemaAnuncio(agora.alvo) !== idProblemaAnuncio(c.alvo)) return null;
  return { observacao: agora.leitura, identidade: agora.identidade };
}

/** `aberto` / `reaberto` / `atualizado` / `inalterado`, written only under `--apply`. */
async function preencher(ctx: MigrationContext, c: Candidato, agoraMs: number) {
  if (ctx.apply) {
    return convergirProblemaAnuncio(ctx.db, c.alvo, () => relerCandidato(ctx, c), agoraMs);
  }
  const id = idProblemaAnuncio(c.alvo);
  const snap = await problemaAnuncioCollection.docRef(ctx.db, {}, id).get();
  const atual = snap.exists
    ? problemaAnuncioCollection.parseRead(snap.data(), `problemasAnuncio/${id}`)
    : null;
  const plano = transicaoDoProblema(atual, c.leitura, c.identidade, agoraMs);
  return plano.acao === 'nada' ? 'inalterado' : plano.resultado;
}

/** Close the open avisos the new collection replaces. Returns how many were open. */
async function fecharAvisos(ctx: MigrationContext, agoraMs: number): Promise<number> {
  // Served by the declared `avisos(resolvidoEm)` index; the tipo is filtered here.
  const abertos = await ctx.db.collection('avisos').where('resolvidoEm', '==', null).get();
  const antigos = abertos.docs.filter((d) => d.get('tipo') === TIPO_AVISO.anuncioComViolacao);
  const { resultados, primeiraFalha } = await emPiscinaOrdenada(antigos, CONCORRENCIA, (d) =>
    ctx.apply
      ? resolverAviso(ctx.db, d.id, MOTIVO_DO_FECHAMENTO, { agoraUs: agoraMs * 1000 })
      : Promise.resolve(true),
  );
  resultados.forEach((r, i) => {
    if (r?.status !== 'fulfilled' || !r.value) return;
    ctx.sink.change(antigos[i]!.ref.path, 'resolucaoMotivo', null, MOTIVO_DO_FECHAMENTO);
    if (ctx.apply) ctx.writer.registrarCommitExterno();
  });
  if (primeiraFalha) throw primeiraFalha.reason;
  return antigos.length;
}

export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  const { db } = ctx;
  const agoraMs = Date.now();
  const vinculos = (
    await Promise.all([
      lerGrupo(db.collectionGroup('produtoMercadoLivre').select('id', ...CAMPOS_ML), 'pai'),
      lerGrupo(
        db
          .collectionGroup('variacaoMercadoLivre')
          .select('itemId', 'produtoMercadoLivreOuterRef', ...CAMPOS_ML),
        'membro',
      ),
      lerGrupo(db.collectionGroup('prodshopee').select(...CAMPOS_SHOPEE), 'shopee'),
    ])
  ).flat();

  const { candidatos, duplicados } = planejar(vinculos);
  for (const d of duplicados) {
    ctx.sink.skip(d.vinculo.caminho, 'problemasAnuncio', d.alvo, 'anuncio-em-dois-vinculos');
  }

  const { resultados, primeiraFalha } = await emPiscinaOrdenada(candidatos, CONCORRENCIA, (c) =>
    preencher(ctx, c, agoraMs),
  );
  const contagens = new Map<string, number>();
  let mudancas = 0;
  resultados.forEach((r, i) => {
    if (r?.status !== 'fulfilled') return;
    const c = candidatos[i]!;
    const efeito = c.leitura.tipo === 'problema' ? c.leitura.conteudo.efeito : c.leitura.tipo;
    const chave = `${c.alvo.canal} ${efeito} ${r.value}`;
    contagens.set(chave, (contagens.get(chave) ?? 0) + 1);
    if (r.value === 'inalterado') return;
    mudancas += 1;
    const { contaId, anuncioId } = c.alvo;
    ctx.sink.change(`problemasAnuncio/${idProblemaAnuncio(c.alvo)}`, 'situacao', null, {
      resultado: r.value,
      efeito,
      contaId,
      anuncioId,
      produtoId: c.identidade.produtoId,
    });
    if (ctx.apply) ctx.writer.registrarCommitExterno();
  });
  for (const [chave, n] of [...contagens].sort()) log(`${chave}: ${String(n)}`);
  if (primeiraFalha) throw primeiraFalha.reason;

  // Last, so an aborted run never leaves a listing with neither the aviso nor the row.
  const avisos = await fecharAvisos(ctx, agoraMs);
  log(`avisos antigos abertos: ${String(avisos)}`);
  return { docsScanned: vinculos.length, docsChanged: mudancas + avisos };
}

if (isMainModule(import.meta.url)) {
  await runMigration(NOME, run);
}
