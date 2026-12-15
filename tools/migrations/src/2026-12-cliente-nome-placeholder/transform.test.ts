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

  it('reads a legacy local cadastro phone as Brazilian, as the cadastro itself does', () => {
    const nome = (telefone: string) => planNomeCliente({ nome: '.', telefone })?.patch.nome;
    expect(nome('11987654321')).toBe('+55 (11) 98765-4321');
    // A 10-digit mobile from before the 9th digit gets it, like the resolver's.
    expect(nome('1187654321')).toBe('+55 (11) 98765-4321');
    // Near-misses: a landline never gains a 9, an explicit `+` keeps its own
    // country code, and a masked marketplace phone is not a phone.
    expect(nome('1132654321')).toBe('+55 (11) 3265-4321');
    expect(nome('+14155552671')).toBe('+14155552671');
    expect(planNomeCliente({ nome: '.', telefone: '11*****4321' })).toBeNull();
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
