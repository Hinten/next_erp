import { describe, expect, it } from 'vitest';
import { PERM, hasPerm, podeComprarEtiqueta, podeDespacharNoMarketplace } from './permissions';

describe('hasPerm', () => {
  it('returns false when claim is undefined', () => {
    expect(hasPerm(undefined, PERM.cliente.read)).toBe(false);
  });

  it('returns false when claim is empty', () => {
    expect(hasPerm('', PERM.cliente.read)).toBe(false);
  });

  it('returns false when claim is not parseable as BigInt', () => {
    expect(hasPerm('not-a-number', PERM.cliente.read)).toBe(false);
  });

  it('returns true when the required bit is set', () => {
    const granted = (PERM.cliente.read | PERM.cliente.write).toString();
    expect(hasPerm(granted, PERM.cliente.read)).toBe(true);
    expect(hasPerm(granted, PERM.cliente.write)).toBe(true);
  });

  it('returns false when the required bit is not set', () => {
    const granted = PERM.cliente.read.toString();
    expect(hasPerm(granted, PERM.cliente.delete)).toBe(false);
  });

  it('handles large permission sets above the JS 53-bit limit', () => {
    // PERM.nfe.delete = 1 << 34, well within 53 bits, but a real-world
    // claim could be a union of dozens of bits. Use a value > 2^53.
    const huge = (1n << 60n) | PERM.cliente.read;
    expect(hasPerm(huge.toString(), PERM.cliente.read)).toBe(true);
    expect(hasPerm(huge.toString(), 1n << 60n)).toBe(true);
  });

  it('treats AND-mask matching as set inclusion', () => {
    const granted = PERM.pedido.read | PERM.pedido.write;
    const required = PERM.pedido.read | PERM.pedido.write;
    expect(hasPerm(granted.toString(), required)).toBe(true);
  });
});

describe('podeDespacharNoMarketplace', () => {
  const claim = (...bits: bigint[]) => bits.reduce((a, b) => a | b, 0n).toString();

  it('accepts pedido.write — the packer cargo (Frete Ler + Pedidos Editar)', () => {
    expect(podeDespacharNoMarketplace(claim(PERM.frete.read, PERM.pedido.write))).toBe(true);
    expect(podeDespacharNoMarketplace(claim(PERM.pedido.write))).toBe(true);
  });

  it('still accepts frete.write, the bit that gated the dispatch before', () => {
    expect(podeDespacharNoMarketplace(claim(PERM.frete.read, PERM.frete.write))).toBe(true);
    expect(podeDespacharNoMarketplace(claim(PERM.frete.write))).toBe(true);
  });

  it.each<[string, string | undefined]>([
    ['frete.read alone (it only reprints)', claim(PERM.frete.read)],
    ['pedido.read — reading orders is not dispatching them', claim(PERM.pedido.read)],
    ['pedido.delete without pedido.write', claim(PERM.pedido.delete)],
    ['frete.delete without frete.write', claim(PERM.frete.delete)],
    ['integracao.write — the other Shopee routes’ bit', claim(PERM.integracao.write)],
    [
      'every OTHER bit of both domains',
      claim(PERM.frete.read, PERM.frete.delete, PERM.pedido.read, PERM.pedido.delete),
    ],
    ['no claim', undefined],
    ['an unparseable claim', 'not-a-number'],
  ])('NEAR-MISS: %s ⇒ false', (_rotulo, granted) => {
    expect(podeDespacharNoMarketplace(granted)).toBe(false);
  });
});

describe('podeComprarEtiqueta', () => {
  const claim = (...bits: bigint[]) => bits.reduce((a, b) => a | b, 0n).toString();

  it('accepts pedido.write — the packer cargo buys labels without editing the freight configs', () => {
    expect(podeComprarEtiqueta(claim(PERM.frete.read, PERM.pedido.write))).toBe(true);
    expect(podeComprarEtiqueta(claim(PERM.pedido.write))).toBe(true);
  });

  it('still accepts frete.write, the bit that gated the buy before', () => {
    expect(podeComprarEtiqueta(claim(PERM.frete.read, PERM.frete.write))).toBe(true);
    expect(podeComprarEtiqueta(claim(PERM.frete.write))).toBe(true);
  });

  it.each<[string, string | undefined]>([
    ['frete.read alone (it quotes and prints, it does not buy)', claim(PERM.frete.read)],
    ['pedido.read — reading orders is not dispatching them', claim(PERM.pedido.read)],
    ['pedido.delete without pedido.write', claim(PERM.pedido.delete)],
    ['frete.delete without frete.write', claim(PERM.frete.delete)],
    ['integracao.write — a channel bit, not a dispatch bit', claim(PERM.integracao.write)],
    [
      'every OTHER bit of both domains',
      claim(PERM.frete.read, PERM.frete.delete, PERM.pedido.read, PERM.pedido.delete),
    ],
    ['no claim', undefined],
    ['an unparseable claim', 'not-a-number'],
  ])('NEAR-MISS: %s ⇒ false', (_rotulo, granted) => {
    expect(podeComprarEtiqueta(granted)).toBe(false);
  });
});

describe('PERM layout', () => {
  it('every bit is a single power of two', () => {
    for (const [domain, actions] of Object.entries(PERM)) {
      for (const [action, bit] of Object.entries(actions)) {
        expect(bit > 0n, `${domain}.${action}`).toBe(true);
        expect((bit & (bit - 1n)) === 0n, `${domain}.${action} must be a single bit`).toBe(true);
      }
    }
  });

  it('no two domains share a bit (the old impostoCategoria/regraImposto vs arquivo collision)', () => {
    const seen = new Map<bigint, string>();
    for (const [domain, actions] of Object.entries(PERM)) {
      for (const [action, bit] of Object.entries(actions)) {
        const prior = seen.get(bit);
        expect(prior, `${domain}.${action} reuses the bit of ${prior}`).toBeUndefined();
        seen.set(bit, `${domain}.${action}`);
      }
    }
  });

  it('pins the promoted sub-domain bits', () => {
    expect(PERM.categoria).toEqual({ read: 1n << 11n, write: 1n << 12n, delete: 1n << 13n });
    expect(PERM.metodoPagamento).toEqual({ read: 1n << 27n, write: 1n << 28n, delete: 1n << 29n });
    expect(PERM.mensagem).toEqual({ read: 1n << 51n, write: 1n << 52n, delete: 1n << 53n });
    expect(PERM.impostoProduto).toEqual({ read: 1n << 75n, write: 1n << 76n, delete: 1n << 77n });
    expect(PERM.impostoCategoria).toEqual({ read: 1n << 96n, write: 1n << 97n, delete: 1n << 98n });
    expect(PERM.regraImposto).toEqual({ read: 1n << 99n, write: 1n << 100n, delete: 1n << 101n });
  });
});
