export type { PrecoAlteracao } from '@delfrance/schemas';

/** Streaming progress while the catalog loads, page by page. */
export interface LoadProgress {
  /** Rows streamed in so far. */
  carregados: number;
  /** Server-side total (from `countParentProdutos`), or `null` before it resolves. */
  total: number | null;
}

/** Streaming progress while the batched apply runs. */
export interface ApplyProgress {
  done: number;
  total: number;
  sucesso: number;
  erro: number;
}

/**
 * Per-produto apply outcome — mirrors the Dart accounting in
 * `aplicarAlteracoesStream` (`recalcularPrecos.dart:581-681`): a row can be
 * written (`aplicado`), left alone because the chosen mode (aumentar/diminuir)
 * doesn't apply to it (`semAlteracao`/`pulado` distinguish "no diff to begin
 * with" from "diff existed but the mode skipped it"), or fail (`erro`).
 */
export type ApplyStatus = 'aplicado' | 'semAlteracao' | 'pulado' | 'erro';

/** One row's outcome from the apply step. */
export interface ApplyOutcome {
  produtoId: string;
  status: ApplyStatus;
  erro: string | null;
}
