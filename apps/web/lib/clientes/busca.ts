import type { PipelineFieldFilter } from '@delfrance/data';
import {
  fragmentoNomeBusca,
  normalizarNomeBusca,
  normalizarTelefoneBusca,
  termoTelefoneBusca,
} from '@delfrance/schemas';

export type ClienteBuscaModo = 'nome' | 'telefone' | 'telefoneFim';

export function filtrosBuscaCliente(modo: ClienteBuscaModo, value: unknown): PipelineFieldFilter[] {
  if (modo === 'nome') {
    const nome = normalizarNomeBusca(value);
    const fragmento = fragmentoNomeBusca(nome);
    return fragmento === undefined
      ? []
      : [
          { field: 'nomeBuscaFragmentos', op: 'array-contains', value: fragmento },
          { field: 'nomeBusca', op: 'literalContains', value: nome },
        ];
  }
  const digits = normalizarTelefoneBusca(value);
  return digits
    ? [
        {
          field: 'telefoneBuscaTermos',
          op: 'array-contains',
          value: termoTelefoneBusca(digits, modo === 'telefoneFim'),
        },
      ]
    : [];
}

export function correspondeBuscaCliente(
  modo: ClienteBuscaModo,
  stored: unknown,
  term: unknown,
): boolean {
  if (modo === 'nome') {
    const nome = normalizarNomeBusca(term);
    return fragmentoNomeBusca(nome) !== undefined && normalizarNomeBusca(stored).includes(nome);
  }
  const digits = normalizarTelefoneBusca(term);
  if (!digits) return false;
  const telefone = normalizarTelefoneBusca(stored);
  return modo === 'telefoneFim' ? telefone.endsWith(digits) : telefone.includes(digits);
}
