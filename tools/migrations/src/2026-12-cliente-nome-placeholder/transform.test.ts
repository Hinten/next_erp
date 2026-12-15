import { describe, expect, it } from 'vitest';
import { categoriaNome, planNomeCliente, planNomeConversa } from './transform';

const A = '5511999998888';
const FORMATADO = '+55 (11) 99999-8888';

describe('categoriaNome', () => {
  it('names each placeholder kind', () => {
    expect(categoriaNome(null)).toBe('vazio');
    expect(categoriaNome('   ')).toBe('vazio');
    expect(categoriaNome('Anônimo')).toBe('anonimo');
    expect(categoriaNome('.')).toBe('um-caractere');
    expect(categoriaNome(' 👍🏽 ')).toBe('um-caractere');
    expect(categoriaNome('-')).toBe('um-caractere');
    expect(categoriaNome('7')).toBe('um-caractere');
  });
  // Near-misses: a real short name and a phone-shaped name stay untouched.
  it('leaves real and phone-shaped names alone', () => {
    expect(categoriaNome('Jo')).toBeNull();
    expect(categoriaNome('Ana Maria')).toBeNull();
    expect(categoriaNome('A.')).toBeNull();
    expect(categoriaNome('11999998888')).toBeNull();
    expect(categoriaNome(FORMATADO)).toBeNull();
  });
});

describe('planNomeCliente', () => {
  it('replaces a one-character name with the formatted phone and its search fields', () => {
    const plano = planNomeCliente({ nome: '.', telefone: A });
    expect(plano).toMatchObject({
      categoria: 'um-caractere',
      antes: '.',
      patch: { nome: FORMATADO, nomeBusca: expect.any(String) },
    });
    expect(planNomeCliente({ nome: plano!.patch.nome, telefone: A })).toBeNull();
  });

  it('writes the 9th-digit form, the one the live resolver writes', () => {
    expect(planNomeCliente({ nome: 'x', telefone: '551187654321' })?.patch.nome).toBe(
      '+55 (11) 98765-4321',
    );
  });

  it('does nothing without a usable phone or with a real name', () => {
    expect(planNomeCliente({ nome: '.', telefone: null })).toBeNull();
    expect(planNomeCliente({ nome: '.', telefone: '123' })).toBeNull();
    expect(planNomeCliente({ nome: 'Jo', telefone: A })).toBeNull();
  });
});

describe('planNomeConversa', () => {
  const conversa = (nome: unknown, valor: string | null = A, origem = 'whatsapp') => ({
    nome,
    origem,
    whatsappDestino: valor ? { tipo: 'telefone', valor } : { tipo: 'bsuid', valor: 'bsuid-1' },
  });

  it("prefers the cliente's real name, else the conversa's phone", () => {
    expect(planNomeConversa(conversa('.'), 'Maria')?.patch).toEqual({ nome: 'Maria' });
    expect(planNomeConversa(conversa('.'), '.')?.patch).toEqual({ nome: FORMATADO });
    expect(planNomeConversa(conversa(''), null)?.patch).toEqual({ nome: FORMATADO });
  });

  it('is idempotent and leaves real names, BSUID-only placeholders and other channels alone', () => {
    expect(planNomeConversa(conversa(FORMATADO), '.')).toBeNull();
    expect(planNomeConversa(conversa('João'), 'Maria')).toBeNull();
    expect(planNomeConversa(conversa('.', null), '.')).toBeNull();
    expect(planNomeConversa(conversa('.', A, 'mercadoLivre'), 'Maria')).toBeNull();
  });
});
