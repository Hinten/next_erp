import { isDeepStrictEqual } from 'node:util';
import { buildClienteBuscaPatch } from '@delfrance/schemas';

export const CLIENTE_BUSCA_FIELDS = [
  'nome',
  'telefone',
  'nomeBusca',
  'nomeBuscaFragmentos',
  'telefoneBuscaTermos',
] as const;

export function planClienteBusca(data: Readonly<Record<string, unknown>>) {
  const patch = buildClienteBuscaPatch({ nome: data.nome, telefone: data.telefone });
  return Object.entries(patch).every(([field, value]) => isDeepStrictEqual(data[field], value))
    ? null
    : patch;
}
