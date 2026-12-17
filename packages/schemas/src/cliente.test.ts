import { describe, expect, it } from 'vitest';
import {
  IE_SENTINELA,
  TIPO_CLIENTE,
  TIPO_CLIENTE_LABELS,
  clienteFormSchema,
  clienteMeta,
  clienteSchema,
  normalizarIe,
  tipoClienteEfetivo,
} from './cliente';

describe('clienteSchema', () => {
  it('accepts a minimal cliente — missing fields default to null', () => {
    const out = clienteSchema.parse({});
    expect(out.tipo).toBeNull();
    expect(out.nome).toBeNull();
    expect(out.cpf_cnpj).toBeNull();
    expect(out.email).toBeNull();
  });

  it('accepts a fully-populated PF cliente', () => {
    const input = {
      tipo: '0' as const,
      nome: 'Maria Silva',
      cpf_cnpj: '52998224725',
      email: 'maria@example.com',
      telefone: '5511999998888',
      observacoesInternas: 'preferred client',
      timestamp: '2026-01-01T00:00:00.000Z',
    };
    const out = clienteSchema.parse(input);
    expect(out.tipo).toBe(input.tipo);
    expect(out.nome).toBe(input.nome);
    expect(out.cpf_cnpj).toBe(input.cpf_cnpj);
    expect(out.email).toBe(input.email);
    expect(out.telefone).toBe(input.telefone);
    expect(out.observacoesInternas).toBe(input.observacoesInternas);
    // timestamp is millisSinceEpoch() now: a legacy ISO string coerces to ms.
    expect(out.timestamp).toBe(Date.parse(input.timestamp));
    // Unset fields default to null
    expect(out.idEstrangeiro).toBeNull();
    expect(out.ie).toBeNull();
  });

  it('rejects cpf_cnpj with punctuation', () => {
    const result = clienteSchema.safeParse({ cpf_cnpj: '123.456.789-01' });
    expect(result.success).toBe(false);
  });

  it('rejects cpf_cnpj with a bad checksum', () => {
    expect(clienteSchema.safeParse({ cpf_cnpj: '12345678901' }).success).toBe(false);
    expect(clienteSchema.safeParse({ cpf_cnpj: '11222333000182' }).success).toBe(false);
  });

  it('accepts checksum-valid CPF, numeric CNPJ and alphanumeric CNPJ', () => {
    expect(clienteSchema.safeParse({ cpf_cnpj: '52998224725' }).success).toBe(true);
    expect(clienteSchema.safeParse({ cpf_cnpj: '11222333000181' }).success).toBe(true);
    expect(clienteSchema.safeParse({ cpf_cnpj: '12ABC34501DE35' }).success).toBe(true);
  });

  it('rejects lowercase letters in cpf_cnpj (wire format is uppercase)', () => {
    expect(clienteSchema.safeParse({ cpf_cnpj: '12abc34501de35' }).success).toBe(false);
  });

  it('accepts empty and null cpf_cnpj', () => {
    expect(clienteSchema.safeParse({ cpf_cnpj: '' }).success).toBe(true);
    expect(clienteSchema.safeParse({ cpf_cnpj: null }).success).toBe(true);
  });

  it('accepts null, empty, raw-BR and normalized telefone', () => {
    expect(clienteSchema.safeParse({ telefone: null }).success).toBe(true);
    expect(clienteSchema.safeParse({ telefone: '' }).success).toBe(true);
    expect(clienteSchema.safeParse({ telefone: '11999998888' }).success).toBe(true);
    expect(clienteSchema.safeParse({ telefone: '5511999998888' }).success).toBe(true);
  });

  it('rejects too-short and non-digit telefone', () => {
    expect(clienteSchema.safeParse({ telefone: '999988887' }).success).toBe(false);
    expect(clienteSchema.safeParse({ telefone: '(11) 99999-8888' }).success).toBe(false);
  });

  it('rejects email with invalid format', () => {
    const result = clienteSchema.safeParse({ email: 'not-an-email' });
    expect(result.success).toBe(false);
  });

  it('rejects nome longer than 255 chars', () => {
    const result = clienteSchema.safeParse({ nome: 'x'.repeat(256) });
    expect(result.success).toBe(false);
  });

  it('rejects unknown tipo values', () => {
    const result = clienteSchema.safeParse({ tipo: '9' });
    expect(result.success).toBe(false);
  });
});

describe('clienteFormSchema — tipo ↔ documento (CPF/CNPJ)', () => {
  const CPF = '52998224725';
  const CNPJ = '11222333000181';

  it('plain clienteSchema stays pickable (no refinement — Zod 4 `.pick()`)', () => {
    // The form-only refine must NOT live on clienteSchema, or the quick-create
    // modal's `clienteSchema.pick()` throws at runtime.
    expect(() => clienteSchema.pick({ cpf_cnpj: true })).not.toThrow();
  });

  it('Pessoa Física (tipo 0) rejects a CNPJ', () => {
    const r = clienteFormSchema.safeParse({ tipo: '0', cpf_cnpj: CNPJ });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues.some((i) => i.path.includes('cpf_cnpj'))).toBe(true);
    }
  });

  it('Pessoa Física (tipo 0) accepts a CPF', () => {
    expect(clienteFormSchema.safeParse({ tipo: '0', cpf_cnpj: CPF }).success).toBe(true);
  });

  it('Pessoa Jurídica (tipo 1) rejects a CPF', () => {
    expect(clienteFormSchema.safeParse({ tipo: '1', cpf_cnpj: CPF }).success).toBe(false);
  });

  it('Pessoa Jurídica (tipo 1) accepts a numeric and an alphanumeric CNPJ', () => {
    expect(clienteFormSchema.safeParse({ tipo: '1', cpf_cnpj: CNPJ }).success).toBe(true);
    expect(clienteFormSchema.safeParse({ tipo: '1', cpf_cnpj: '12ABC34501DE35' }).success).toBe(
      true,
    );
  });

  it('no tipo (null) leaves the document unconstrained (legacy-tolerant)', () => {
    expect(clienteFormSchema.safeParse({ cpf_cnpj: CNPJ }).success).toBe(true);
    expect(clienteFormSchema.safeParse({ cpf_cnpj: CPF }).success).toBe(true);
  });

  it('Estrangeiro (tipo 2) with empty cpf_cnpj is valid', () => {
    expect(
      clienteFormSchema.safeParse({ tipo: '2', cpf_cnpj: null, idEstrangeiro: 'ABC123' }).success,
    ).toBe(true);
  });
});

describe('clienteMeta', () => {
  it('points at the legacy Flutter collection path', () => {
    expect(clienteMeta.collectionPath).toBe('clientes');
  });

  it('declares the enderecos cascade', () => {
    expect(clienteMeta.cascade).toContainEqual({
      path: 'clientes/{clienteId}/enderecos',
      onDelete: 'cascade',
    });
  });
});

describe('TIPO_CLIENTE_LABELS', () => {
  it('has labels for every code', () => {
    expect(TIPO_CLIENTE_LABELS).toEqual({
      '0': 'Pessoa Física',
      '1': 'Pessoa Jurídica',
      '2': 'Estrangeiro',
    });
  });
});

describe('IE_SENTINELA', () => {
  it('is uppercase and unaccented', () => {
    for (const value of Object.values(IE_SENTINELA)) {
      expect(value).toBe(normalizarIe(value));
    }
  });

  // The sentinels are stored in `ie`, whose schema caps at 16 —
  // `NAO CONTRIBUINTE` is exactly at the limit, so a re-word breaks writes.
  it('fits the ie field max(16)', () => {
    for (const value of Object.values(IE_SENTINELA)) {
      expect(clienteSchema.safeParse({ ie: value }).success).toBe(true);
    }
  });
});

describe('normalizarIe', () => {
  it.each([
    ['Não contribuinte', IE_SENTINELA.naoContribuinte],
    ['NÃO CONTRIBUINTE', IE_SENTINELA.naoContribuinte],
    ['Nao contribuinte', IE_SENTINELA.naoContribuinte],
    ['não  contribuinte', IE_SENTINELA.naoContribuinte],
    ['  Não Contribuinte  ', IE_SENTINELA.naoContribuinte],
    ['nao\tcontribuinte', IE_SENTINELA.naoContribuinte],
    ['Isento', IE_SENTINELA.isento],
    ['isento', IE_SENTINELA.isento],
    [' ISENTO ', IE_SENTINELA.isento],
  ])('%j normalizes to %j', (input, expected) => {
    expect(normalizarIe(input)).toBe(expected);
  });

  it('leaves a real inscrição estadual untouched', () => {
    expect(normalizarIe('30703088534')).toBe('30703088534');
  });

  it.each([null, undefined, '', '   '])('%j collapses to null', (input) => {
    expect(normalizarIe(input)).toBeNull();
  });

  it('is idempotent', () => {
    const once = normalizarIe('  não   CONTRIBUINTE ');
    expect(normalizarIe(once)).toBe(once);
  });
});

/**
 * The kind the NF-e destinatário is read as. Legacy parity
 * (`.old/packages/clientes/lib/src/models.dart:169-171`): a cadastro without
 * `tipo` falls back on the document's length. Synthetic documents.
 */
describe('tipoClienteEfetivo', () => {
  it.each([
    [TIPO_CLIENTE.pessoaFisica, '11222333000181'],
    [TIPO_CLIENTE.pessoaJuridica, '11144477735'],
    [TIPO_CLIENTE.estrangeiro, '11144477735'],
    [TIPO_CLIENTE.pessoaFisica, null],
  ])('⚠️ NEAR-MISS: an explicit tipo %s always wins (cpf_cnpj=%j)', (tipo, cpf_cnpj) => {
    expect(tipoClienteEfetivo({ tipo, cpf_cnpj })).toBe(tipo);
  });

  it('tipo null + 11 characters is a pessoa física; 14 a pessoa jurídica', () => {
    expect(tipoClienteEfetivo({ tipo: null, cpf_cnpj: '11144477735' })).toBe(
      TIPO_CLIENTE.pessoaFisica,
    );
    expect(tipoClienteEfetivo({ tipo: null, cpf_cnpj: '111.444.777-35' })).toBe(
      TIPO_CLIENTE.pessoaFisica,
    );
    expect(tipoClienteEfetivo({ tipo: null, cpf_cnpj: '11222333000181' })).toBe(
      TIPO_CLIENTE.pessoaJuridica,
    );
    expect(tipoClienteEfetivo({ tipo: null, cpf_cnpj: '12ABC34501DE35' })).toBe(
      TIPO_CLIENTE.pessoaJuridica,
    );
  });

  it.each([null, undefined, '', '1114447773', '112223330001', '1122233300018', '112223330001810'])(
    '⚠️ NEAR-MISS: tipo null + cpf_cnpj=%j names no kind',
    (cpf_cnpj) => {
      expect(tipoClienteEfetivo({ tipo: null, cpf_cnpj })).toBeNull();
    },
  );
});
