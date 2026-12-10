/**
 * The store's own fields as a link document mirrors them (master plan steps 9 and 11).
 *
 * A stored field is read by the LINK SCHEMA's own field (its `.default()` for an absent one), never
 * a copy of its defaults here. A stored value the schema refuses (`null` where it is not nullable,
 * a text `'true'`, a number) differs from any live value, so it is written over: repaired, never
 * left beside an equal default. Exact: a list is equal only element by element, in order.
 */
import { produtoLojaIntegradaLinkSchema } from '@delfrance/schemas';

/** The link fields a mirror writes. */
type CampoEspelhoLi =
  | 'sku'
  | 'nome'
  | 'ativo'
  | 'bloqueado'
  | 'removido'
  | 'categorias'
  | 'marca'
  | 'destaque'
  | 'usado';

/** The stored `chave`, as the link schema reads it, is not `vivo` (module header). */
export function difereDoArmazenadoLi(
  armazenado: Readonly<Record<string, unknown>>,
  chave: CampoEspelhoLi,
  vivo: string | boolean | readonly string[],
): boolean {
  const bruto = Object.hasOwn(armazenado, chave) ? armazenado[chave] : undefined;
  const lido = produtoLojaIntegradaLinkSchema.shape[chave].safeParse(bruto);
  if (!lido.success) return true;
  const guardado: unknown = lido.data;
  if (typeof vivo === 'string' || typeof vivo === 'boolean') return guardado !== vivo;
  if (!Array.isArray(guardado) || guardado.length !== vivo.length) return true;
  return vivo.some((v, i) => guardado[i] !== v);
}
