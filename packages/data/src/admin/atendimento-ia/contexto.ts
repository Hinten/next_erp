/**
 * What every tool of the WhatsApp attendant shares.
 *
 * A tool here is a plain `{ descricao, schema, executar }`. `packages/ai` depends on
 * this package, so the caller wraps each one with `ferramentaIa` and turns
 * {@link RecusaAtendenteError} into `FerramentaRecusouError`.
 *
 * ⚠️ Whatever `executar` returns, a customer can read. Each tool builds its answer field
 * by field: never spread a stored document into it.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { z } from 'zod';
import type { PoliticaAtendimentoIa, TabelaParaCliente } from '@delfrance/schemas';
import type { buscarFamiliasPorTexto, LeituraCatalogo } from '../catalogo';

/** A no the model may read and act on. Anything else thrown ends the turn. */
export class RecusaAtendenteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecusaAtendenteError';
  }
}

/**
 * What the tools found this turn, kept on the server. The model writes
 * `{{produto:<id>}}` and code puts name and price there from here, so it can only
 * quote something a tool really returned.
 */
export interface MemoriaDoTurno {
  produtos: Map<string, { nome: string; preco: number }>;
  medidas: Map<string, TabelaParaCliente[]>;
  /** The one picture that goes with the answer: the first one found. */
  imagem: { arquivoId: string; url: string } | null;
}

export const novaMemoriaDoTurno = (): MemoriaDoTurno => ({
  produtos: new Map(),
  medidas: new Map(),
  imagem: null,
});

/** From the account and the settings, never from the model. */
export interface ContextoAtendente {
  db: Firestore;
  /** The account's price list. Without one nothing can be priced, so nothing is shown. */
  listaDePrecosId: string | null;
  /** The account's depósito. Without one the AI cannot say what is in stock. */
  depositoId: string | null;
  politicas: readonly PoliticaAtendimentoIa[];
  memoria: MemoriaDoTurno;
  /** Replaced in tests: the emulator has no text search. */
  buscarTexto?: typeof buscarFamiliasPorTexto;
}

export interface FerramentaAtendente<S extends z.ZodObject = z.ZodObject> {
  descricao: string;
  schema: S;
  executar(args: z.output<S>): Promise<Record<string, unknown>>;
}

/** Only infers `S`. */
export const ferramenta = <S extends z.ZodObject>(def: FerramentaAtendente<S>) => def;

/** All of a tool's reads see the same moment. It never writes. */
export function lerCatalogo<T>(
  db: Firestore,
  ler: (leitura: LeituraCatalogo) => Promise<T>,
): Promise<T> {
  return db.runTransaction((tx) => ler({ db, tx, tolerante: true }), { readOnly: true });
}
