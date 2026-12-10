import { describe, expect, it } from 'vitest';
import { buildClienteBuscaPatch } from '@delfrance/schemas';
import { correspondeBuscaCliente, filtrosBuscaCliente } from './busca';

describe('client search', () => {
  it('uses an indexed fragment and verifies the whole normalized substring', () => {
    const exact = buildClienteBuscaPatch({ nome: 'Ana Açucena' });
    const near = buildClienteBuscaPatch({ nome: 'Ana Açucar' });
    expect(exact.nomeBuscaFragmentos).toContain('acu');
    expect(near.nomeBuscaFragmentos).toContain('acu');
    expect(filtrosBuscaCliente('nome', 'ACUCENA')).toEqual([
      { field: 'nomeBuscaFragmentos', op: 'array-contains', value: 'acu' },
      { field: 'nomeBusca', op: 'literalContains', value: 'acucena' },
    ]);
    expect(correspondeBuscaCliente('nome', 'Ana Açucena', 'ACUCENA')).toBe(true);
    expect(correspondeBuscaCliente('nome', 'Ana Açucar', 'ACUCENA')).toBe(false);
    expect(filtrosBuscaCliente('nome', 'çú')[0]?.value).toBe('cu');
    expect(filtrosBuscaCliente('nome', 'ç')).toEqual([]);
  });

  it('indexes only the primary phone and distinguishes middle fragments from suffixes', () => {
    const source = { telefone: '+55 (11) 98768-9123', telefonesAdicionais: ['551136357777'] };
    const terms = buildClienteBuscaPatch(source).telefoneBuscaTermos;
    expect(terms).toContain(filtrosBuscaCliente('telefone', '876-89')[0]?.value);
    expect(terms).not.toContain(filtrosBuscaCliente('telefoneFim', '876-89')[0]?.value);
    expect(terms).toContain(filtrosBuscaCliente('telefoneFim', '689-123')[0]?.value);
    expect(terms).not.toContain('7777');
    expect(correspondeBuscaCliente('telefoneFim', source.telefone, '876-89')).toBe(false);
    expect(filtrosBuscaCliente('telefone', 'ramal 123')).toEqual([]);
    expect(filtrosBuscaCliente('telefone', '12')).toEqual([]);
  });
});
