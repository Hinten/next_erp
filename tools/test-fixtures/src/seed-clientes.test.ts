import { describe, expect, it, vi } from 'vitest';
import { SAMPLE_CLIENTES, seedClienteId, seedEnderecoId } from './seed-clientes';

vi.mock('./admin', () => ({ db: () => ({}) }));

describe('seed-clientes deterministic ids', () => {
  it('derives the cliente id purely from cpf_cnpj (same input, same id)', () => {
    expect(seedClienteId('11222333000181')).toBe('seed-clientes-11222333000181');
    expect(seedClienteId('11222333000181')).toBe(seedClienteId('11222333000181'));
  });

  it('near-miss: two documents one digit apart get distinct ids', () => {
    expect(seedClienteId('39053344705')).not.toBe(seedClienteId('39053344706'));
    // A leading zero is significant — the id is the string, never a number.
    expect(seedClienteId('08402398000170')).not.toBe(seedClienteId('8402398000170'));
  });

  it('every sample has a distinct cpf_cnpj, so no two seeded clientes collide', () => {
    const docs = SAMPLE_CLIENTES.map((s) => s.cpf_cnpj);
    expect(new Set(docs).size).toBe(SAMPLE_CLIENTES.length);
    const ids = SAMPLE_CLIENTES.map((s) => seedClienteId(s.cpf_cnpj));
    expect(new Set(ids).size).toBe(SAMPLE_CLIENTES.length);
  });

  it('endereço ids are unique within each cliente', () => {
    for (const sample of SAMPLE_CLIENTES) {
      const ids = sample.enderecos.map((_, i) => seedEnderecoId(i));
      expect(new Set(ids).size, sample.nome).toBe(sample.enderecos.length);
    }
    expect(seedEnderecoId(0)).not.toBe(seedEnderecoId(1));
  });
});
