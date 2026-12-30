/**
 * A route's JSON body, read STRICTLY: bounded, parsed, then held to its schema (a strict one, so
 * an unknown key is refused). A refusal names field PATHS, never a value. A key the client chose
 * (an unknown one, or one of a record) is named only when it reads as a key name, any other is
 * {@link CHAVE_SEM_NOME}, so most values put where a key belongs never come back. One made only of
 * letters and `_` does: a caller must not log the paths.
 *
 * For new routes. The older ones keep their own copy of this read, with their own bounds and tests.
 */
import type { ZodError, ZodType } from 'zod';

import { lerCorpoLimitado } from '../notificacoes/corpo';

/** The path of a problem of the whole body: too large, not JSON, not an object. */
export const CAMINHO_DO_CORPO = 'corpo';

/** A key a refusal may name: ASCII letters and `_`, 1 to 32 of them. */
const NOME_DE_CHAVE = /^[A-Za-z_]{1,32}$/;

/** What a refusal names in place of any other key. */
export const CHAVE_SEM_NOME = '<chave>';

export type LeituraCorpoEstrito<T> =
  | { readonly ok: true; readonly corpo: T }
  | { readonly ok: false; readonly issues: string[] };

/** One part of a path: a position, or a key that may be named. */
function parteDoCaminho(parte: PropertyKey): string {
  if (typeof parte === 'number') return String(parte);
  return typeof parte === 'string' && NOME_DE_CHAVE.test(parte) ? parte : CHAVE_SEM_NOME;
}

/** The field paths of a refusal, each once, sorted. */
function caminhosDosProblemas(err: ZodError): string[] {
  const caminhos = new Set<string>();
  for (const issue of err.issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const chave of issue.keys) {
        caminhos.add([...issue.path, chave].map(parteDoCaminho).join('.'));
      }
    } else {
      caminhos.add(
        issue.path.length === 0 ? CAMINHO_DO_CORPO : issue.path.map(parteDoCaminho).join('.'),
      );
    }
  }
  return [...caminhos].sort();
}

/** The body of `req`, or why it was refused. A stream error (the client went away) propagates. */
export async function lerCorpoEstrito<T>(
  req: Request,
  schema: ZodType<T>,
  maxBytes: number,
): Promise<LeituraCorpoEstrito<T>> {
  const lido = await lerCorpoLimitado(req.body, req.headers.get('content-length'), maxBytes);
  if (lido.tipo === 'grande') return { ok: false, issues: [CAMINHO_DO_CORPO] };
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(lido.dados));
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    return { ok: false, issues: [CAMINHO_DO_CORPO] };
  }
  const corpo = schema.safeParse(json);
  return corpo.success
    ? { ok: true, corpo: corpo.data }
    : { ok: false, issues: caminhosDosProblemas(corpo.error) };
}
