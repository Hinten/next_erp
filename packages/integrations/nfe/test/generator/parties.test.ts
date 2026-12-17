/**
 * `buildDest`'s `indIEDest` ladder and the `IE` element it gates.
 *
 * `cliente.ie` is free text carrying two sentinels (`IE_SENTINELA`) alongside
 * real inscrições estaduais. Deriving `indIEDest` from its mere TRUTHINESS
 * read a sentinel as a real IE — `'Não contribuinte'` produced
 * `indIEDest='1'` (Contribuinte ICMS) plus `<IE>Não contribuinte</IE>`, and
 * `indIEDest='1'` obliges a valid IE, so SEFAZ rejected the note and the pedido
 * could not be dispatched. Every case below is a row of the ladder ported from
 * `.old/packages/pedido_nfe/lib/src/pedido_nfe_base.dart:675-683,720`.
 */
import { describe, it, expect } from 'vitest';
import type { Cliente, Endereco, Filial } from '@delfrance/schemas';
import { IE_SENTINELA, TIPO_CLIENTE, UF_SIGLA } from '@delfrance/schemas';

import { buildDest, buildEmit, buildEntrega, NFePartiesError } from '../../src/generator/parties';

const ENDERECO: Endereco = {
  idExterno: null,
  logradouro: 'Av. Brasil',
  numero: '500',
  bairro: 'Jardins',
  complemento: null,
  cep: '04504010',
  codigoMunicipio: '3550308',
  cidade: 'São Paulo',
  estado: UF_SIGLA.SP,
  cPais: null,
  pais: null,
  nome: null,
  cpf_cnpj: null,
  rg: null,
  ie: null,
  imun: null,
  email: null,
  telefone: null,
  timestamp: null,
  ultimaModificacao: null,
};

function cliente(overrides: Partial<Cliente> = {}): Cliente {
  return {
    tipo: TIPO_CLIENTE.pessoaJuridica,
    nome: 'Distribuidora Andre & Cia. Ltda.',
    cpf_cnpj: '99999999000191',
    idEstrangeiro: null,
    ie: null,
    imun: null,
    isUF: null,
    email: null,
    telefone: null,
    telefonesAdicionais: [],
    telefoneGerenciado: false,
    observacoesInternas: null,
    timestamp: null,
    userCliente: null,
    idMercadoLivre: null,
    ultimaModificacao: null,
    ...overrides,
  };
}

/** Production ambiente + domestic operação — the ladder's default context. */
function dest(overrides: Partial<Cliente> = {}, ehExterior = false) {
  return buildDest(cliente(overrides), ENDERECO, 'producao', ehExterior);
}

describe('buildDest — indIEDest', () => {
  // The whole point of the fix: the sentinel never becomes an IE, whatever
  // casing/accents/spacing the cadastro screen let through over the years.
  it.each([
    'Não contribuinte',
    'NAO CONTRIBUINTE',
    'não contribuinte',
    'NÃO CONTRIBUINTE',
    '  Nao  Contribuinte ',
  ])('pessoa jurídica with ie=%j is Não Contribuinte (9) with no IE', (ie) => {
    const out = dest({ ie });
    expect(out.indIEDest).toBe('9');
    expect(out.IE).toBeUndefined();
  });

  // '2' is reachable ONLY by an explicit ISENTO — a claim the operator makes,
  // never one inferred from a blank field. See the ladder's deviation note.
  it.each(['ISENTO', 'isento', ' Isento '])(
    'pessoa jurídica with an explicit ie=%j is Isento (2) with no IE',
    (ie) => {
      const out = dest({ ie });
      expect(out.indIEDest).toBe('2');
      expect(out.IE).toBeUndefined();
    },
  );

  // Deviation from legacy, which maps a blank ie on a PJ to '2'. NT 2025.001
  // (v1.03) rule E16a-30 rejects '2' (cStat=805) on internal AND interstate
  // operations whenever the destinatário's UF is one of 17, SP included (and
  // E16a-35 lets any other UF reject internal ones), so an unclassified cliente
  // in those UFs would be unemittable either way — caught live by the
  // homologação lane.
  it.each([null, '', '   '])(
    'pessoa jurídica with a blank ie=%j is Não Contribuinte (9), not Isento',
    (ie) => {
      const out = dest({ ie });
      expect(out.indIEDest).toBe('9');
      expect(out.IE).toBeUndefined();
    },
  );

  it('pessoa jurídica with a real inscrição estadual is Contribuinte ICMS (1)', () => {
    const out = dest({ ie: '30703088534' });
    expect(out.indIEDest).toBe('1');
    expect(out.IE).toBe('30703088534');
  });

  // A stray `ie` on a PF used to yield indIEDest='1', which obliges an IE the
  // pessoa física does not have — an instant SEFAZ rejection.
  it.each([null, '30703088534', 'Não contribuinte', 'ISENTO'])(
    'pessoa física is always Não Contribuinte (9) with no IE, even with ie=%j',
    (ie) => {
      const out = dest({ tipo: TIPO_CLIENTE.pessoaFisica, cpf_cnpj: '12345678909', ie });
      expect(out.indIEDest).toBe('9');
      expect(out.IE).toBeUndefined();
    },
  );

  it('estrangeiro is Não Contribuinte (9) with no IE', () => {
    const out = dest({
      tipo: TIPO_CLIENTE.estrangeiro,
      cpf_cnpj: null,
      idEstrangeiro: 'PASSAPORTE123',
      ie: '30703088534',
    });
    expect(out.indIEDest).toBe('9');
    expect(out.IE).toBeUndefined();
  });

  // `ehExterior` overrides every other branch, including a PJ with a valid IE.
  it.each([null, '30703088534', 'ISENTO'])(
    'operação com o exterior forces Não Contribuinte (9) with no IE, ie=%j',
    (ie) => {
      const out = dest({ ie }, true);
      expect(out.indIEDest).toBe('9');
      expect(out.IE).toBeUndefined();
    },
  );
});

describe('buildDest — the IE element', () => {
  // dest.IE is XSD TIeDestNaoIsento: [0-9]{2,14}. Legacy's strip kept spaces,
  // which this XSD does not accept.
  it.each([
    ['110.042.490.114', '110042490114'],
    ['110 042 490 114', '110042490114'],
    ['IE: 123.456.789-00', '12345678900'],
    ['  30703088534  ', '30703088534'],
  ])('strips %j to the digits %j', (ie, expected) => {
    expect(dest({ ie }).IE).toBe(expected);
  });

  // These never classify as a sentinel, so they reach the indIEDest='1' branch
  // where SEFAZ obliges a valid IE. Degrading to '2' would mis-declare the
  // destinatário in a note SEFAZ ACCEPTS; emitting raw just moves the failure
  // to the pre-send XSD gate with a worse message.
  it.each(['-', 'x', '1', 'S/N', '...'])('throws on the unusable ie=%j', (ie) => {
    expect(() => dest({ ie })).toThrow(NFePartiesError);
    expect(() => dest({ ie })).toThrow(/inscrição estadual/);
  });

  it('throws on an ie with more than 14 digits rather than truncating', () => {
    expect(() => dest({ ie: '123456789012345' })).toThrow(NFePartiesError);
  });

  it('names the offending value so the operator can fix the cadastro', () => {
    expect(() => dest({ ie: 'S/N' })).toThrow(/S\/N/);
  });
});

describe('buildDest — the ISUF element', () => {
  // Inscrição SUFRAMA. Omitting it on an operation into a SUFRAMA-controlled
  // area forfeits the fiscal incentive on a note SEFAZ ACCEPTS — a silent
  // loss, which is why it is worth pinning rather than leaving to review.
  it('emits cliente.isUF verbatim', () => {
    expect(dest({ isUF: '12345678' }).ISUF).toBe('12345678');
    expect(dest({ isUF: '123456789' }).ISUF).toBe('123456789');
  });

  it('is omitted when the cliente has no SUFRAMA inscription', () => {
    expect(dest({ isUF: null }).ISUF).toBeUndefined();
  });

  // ISUF rides on its own field, so it must survive every rung of the ladder —
  // unlike IE, which only appears for indIEDest='1'.
  it.each([
    ['a não-contribuinte', { ie: IE_SENTINELA.naoContribuinte }],
    ['an isento', { ie: IE_SENTINELA.isento }],
    ['a contribuinte with a real IE', { ie: '30703088534' }],
    ['a pessoa física', { tipo: TIPO_CLIENTE.pessoaFisica, cpf_cnpj: '12345678909' }],
  ])('survives on %s', (_label, overrides) => {
    expect(dest({ ...overrides, isUF: '12345678' }).ISUF).toBe('12345678');
  });

  it('survives an operação ao exterior', () => {
    expect(dest({ isUF: '12345678' }, true).ISUF).toBe('12345678');
  });
});

/**
 * `cMun` validation (#785).
 *
 * `enderecoSchema.codigoMunicipio` is `z.string().max(8).regex(/^\d*$/)`, so an
 * EMPTY STRING is perfectly storable — and the old `requireField` only rejected
 * `== null`, so `''` sailed through and emitted `<cMun></cMun>`: malformed XML
 * that SEFAZ rejects without naming the field. `ide.ts`'s `cMunFG` check
 * already used a falsy test, so the two disagreed. `requireCMun` closes that.
 *
 * The value itself is resolved from the `CMUN` table at emission time
 * (`resolveCodigoMunicipio` in `@delfrance/data/admin`); this package stays
 * synchronous and network-free, and only validates what it is handed.
 */

/** Storable values that are NOT a 7-digit IBGE code. */
const CMUN_INVALIDO: ReadonlyArray<readonly [string, string | null]> = [
  ['an empty string', ''],
  ['6 digits', '355030'],
  ['8 digits', '35503080'],
  ['null', null],
];

const FILIAL_CMUN = {
  razaoSocial: 'Loja Acmé S.A.',
  fantasia: null,
  cnae: null,
  cnpj: '14200166000187',
  ie: '111111111111',
  iest: null,
  imun: null,
  sede: ENDERECO,
} as unknown as Filial;

describe('buildEmit — filial.sede.codigoMunicipio', () => {
  it('accepts a 7-digit código', () => {
    expect(buildEmit(FILIAL_CMUN).enderEmit.cMun).toBe('3550308');
  });

  it.each(CMUN_INVALIDO)('rejects %s, naming the field', (_label, codigoMunicipio) => {
    const filial = { ...FILIAL_CMUN, sede: { ...ENDERECO, codigoMunicipio } } as Filial;

    expect(() => buildEmit(filial)).toThrow(NFePartiesError);
    expect(() => buildEmit(filial)).toThrow(/filial\.sede\.codigoMunicipio/);
  });
});

describe('buildDest — endereco.codigoMunicipio', () => {
  it('accepts a 7-digit código', () => {
    expect(dest().enderDest!.cMun).toBe('3550308');
  });

  it.each(CMUN_INVALIDO)('rejects %s, naming the field', (_label, codigoMunicipio) => {
    const endereco = { ...ENDERECO, codigoMunicipio } as Endereco;
    const build = () => buildDest(cliente(), endereco, 'producao', false);

    expect(build).toThrow(NFePartiesError);
    expect(build).toThrow(/endereco\.codigoMunicipio/);
  });

  it('reports the received value, so an operator can see what is stored', () => {
    // The whole point: `''` used to be invisible in the failure.
    const endereco = { ...ENDERECO, codigoMunicipio: '' } as Endereco;

    expect(() => buildDest(cliente(), endereco, 'producao', false)).toThrow(/got ""/);
  });
});

/**
 * Which document element `buildDest` emits for each `tipo`.
 *
 * ⚠️ This block is the OFFLINE home of coverage the live homologação lane used
 * to carry. `buildHomologacaoFixture`'s destinatário moved to a pessoa física
 * because NT 2026.007's RV 12E02-10 rejects every CNPJ we are allowed to emit to
 * (cStat 181 — measured against SEFAZ's own published CCC test CNPJ, not just
 * against a placeholder). So `<CNPJ>` is no longer proven by a real SEFAZ round
 * trip, and it has to be proven here instead: coverage moved rather than
 * disappeared, which is the whole condition on that fixture change.
 *
 * ⚠️ Only HALF of that condition needed new code, and the honest accounting is
 * worth keeping. The document-element selection below was pinned nowhere before
 * this PR. The other coverage the fixture change gives up — that `IE_SENTINELA`
 * never reaches the signed XML — was ALREADY banked by the `indIEDest` block
 * above, which drives a pessoa jurídica through five casings of the sentinel and
 * asserts the same `'9'` + absent `<IE>`. A near-miss restating it here was
 * dropped rather than kept: one claim, one test.
 */
describe('buildDest — the document element per tipo', () => {
  it('pessoaJuridica emits <CNPJ>, never <CPF>', () => {
    const out = dest({ tipo: TIPO_CLIENTE.pessoaJuridica, cpf_cnpj: '11222333000181' });
    expect(out.CNPJ).toBe('11222333000181');
    expect(out.CPF).toBeUndefined();
  });

  it('an ALPHANUMERIC CNPJ rides the same element, un-mangled', () => {
    // RFB IN 2.229/2024. Nothing here may strip a letter: `TCnpj` is
    // `[0-9A-Z]{12}[0-9]{2}`, and stripping leaves `14 − (letters)` digits —
    // NINE for this value, which matches no document facet at all. ⚠️ The
    // dangerous arity is exactly THREE letters: `12ABC678000190` strips to
    // eleven digits, which a length-driven formatter renders as somebody's CPF.
    // Either way the output is a document that was never stored.
    const out = dest({ tipo: TIPO_CLIENTE.pessoaJuridica, cpf_cnpj: '12ABC34501DE35' });
    expect(out.CNPJ).toBe('12ABC34501DE35');
  });

  it('pessoaFisica emits <CPF>, never <CNPJ>', () => {
    const out = dest({ tipo: TIPO_CLIENTE.pessoaFisica, cpf_cnpj: '12345678909', ie: null });
    expect(out.CPF).toBe('12345678909');
    expect(out.CNPJ).toBeUndefined();
  });
});

/**
 * A cliente with NO `tipo` — the migrated legacy shape that made a return
 * unemittable on 2026-12-17 (`cliente.tipo='null' missing cpf_cnpj`, while the
 * cadastro held a valid CPF and legacy had authorized the original sale to it).
 * Legacy's `Cliente.ehPF`/`ehPJ` read the kind from the document's length;
 * `tipoClienteEfetivo` restores that, and the check digit decides whether the
 * deduced document is emitted. Fixture documents are synthetic.
 */
describe('buildDest — a cliente with no tipo (legacy shape)', () => {
  const CPF = '11144477735';
  const CNPJ = '11222333000181';

  it('tipo null + an 11-digit CPF emits <CPF>, Não Contribuinte (9), no IE', () => {
    const out = dest({ tipo: null, cpf_cnpj: CPF, nome: 'Cliente Legado', ie: '123456789' });
    expect(out.CPF).toBe(CPF);
    expect(out.CNPJ).toBeUndefined();
    expect(out.indIEDest).toBe('9');
    expect(out.IE).toBeUndefined();
  });

  it('tipo null + a 14-character CNPJ is a pessoa jurídica: <CNPJ> and the IE ladder', () => {
    const contribuinte = dest({ tipo: null, cpf_cnpj: CNPJ, ie: '110.042.490.114' });
    expect(contribuinte.CNPJ).toBe(CNPJ);
    expect(contribuinte.CPF).toBeUndefined();
    expect(contribuinte.indIEDest).toBe('1');
    expect(contribuinte.IE).toBe('110042490114');
    expect(dest({ tipo: null, cpf_cnpj: CNPJ, ie: IE_SENTINELA.isento }).indIEDest).toBe('2');
  });

  it('⚠️ NEAR-MISS: a deduced document with a wrong check digit is refused, never emitted', () => {
    expect(() => dest({ tipo: null, cpf_cnpj: '11144477734' })).toThrow(/not a valid CPF or CNPJ/);
    expect(() => dest({ tipo: null, cpf_cnpj: '11222333000182' })).toThrow(
      /not a valid CPF or CNPJ/,
    );
  });

  it.each([
    ['no document', null],
    ['a blank document', ''],
    ['12 characters (legacy read any length > 11 as PJ)', '112223330001'],
    ['13 characters', '1122233300018'],
  ])('⚠️ NEAR-MISS: tipo null + %s names no kind — still refused', (_, cpf_cnpj) => {
    expect(() => dest({ tipo: null, cpf_cnpj })).toThrow(/missing cpf_cnpj \/ idEstrangeiro/);
  });

  it('⚠️ NEAR-MISS: an explicit tipo is never overridden by the document length', () => {
    const out = dest({ tipo: TIPO_CLIENTE.estrangeiro, cpf_cnpj: CPF, idEstrangeiro: 'X1' });
    expect(out.idEstrangeiro).toBe('X1');
    expect(out.CPF).toBeUndefined();
  });

  it('the delivery recebedor falls back on a cliente with no tipo through its document', () => {
    const out = buildEntrega(cliente({ tipo: null, cpf_cnpj: CPF, nome: 'Cliente Legado' }), {
      ...ENDERECO,
      logradouro: 'Rua do Ouvidor',
      numero: '50',
      bairro: 'Centro',
      cep: '20040030',
      codigoMunicipio: '3304557',
      cidade: 'Rio de Janeiro',
      estado: UF_SIGLA.RJ,
    });
    expect(out.CPF).toBe(CPF);
    expect(out.xNome).toBe('Cliente Legado');
  });
});

/**
 * `buildEntrega` — Grupo G (`TLocal`) for a delivery address that is not the
 * fiscal one (#422). The XSD makes the CNPJ|CPF choice MANDATORY, so the group
 * needs an identity; it takes the endereço's recebedor, else the cliente, and
 * never mixes the two.
 */
describe('buildEntrega', () => {
  const ENTREGA_RJ: Endereco = {
    ...ENDERECO,
    logradouro: 'Rua do Ouvidor',
    numero: '50',
    bairro: 'Centro',
    cep: '20040030',
    codigoMunicipio: '3304557',
    cidade: 'Rio de Janeiro',
    estado: UF_SIGLA.RJ,
  };
  const CPF_RECEBEDOR = '52998224725';

  it('takes the recebedor on the delivery address: its CPF and its name', () => {
    const out = buildEntrega(cliente(), {
      ...ENTREGA_RJ,
      nome: 'Maria Recebedora',
      cpf_cnpj: CPF_RECEBEDOR,
    });
    expect(out.CPF).toBe(CPF_RECEBEDOR);
    expect(out.CNPJ).toBeUndefined();
    expect(out.xNome).toBe('Maria Recebedora');
    expect(out).toMatchObject({
      xLgr: 'Rua do Ouvidor',
      nro: '50',
      xBairro: 'Centro',
      cMun: '3304557',
      xMun: 'Rio de Janeiro',
      UF: 'RJ',
      CEP: '20040030',
    });
  });

  it('a punctuated recebedor document folds to the stored form; a near-miss does not', () => {
    // Equal: dots/dash/slash are presentation only.
    const out = buildEntrega(cliente(), { ...ENTREGA_RJ, cpf_cnpj: '529.982.247-25' });
    expect(out.CPF).toBe(CPF_RECEBEDOR);
    // Distinct: one check digit off is ANOTHER document — refused, never
    // "corrected" and never replaced by the cliente's.
    expect(() => buildEntrega(cliente(), { ...ENTREGA_RJ, cpf_cnpj: '52998224724' })).toThrow(
      /not a valid CPF or CNPJ/,
    );
    expect(() => buildEntrega(cliente(), { ...ENTREGA_RJ, cpf_cnpj: '5299822472' })).toThrow(
      NFePartiesError,
    );
  });

  it('an ALPHANUMERIC recebedor CNPJ rides <CNPJ> un-mangled', () => {
    const out = buildEntrega(cliente(), { ...ENTREGA_RJ, cpf_cnpj: '12ABC34501DE35' });
    expect(out.CNPJ).toBe('12ABC34501DE35');
    expect(out.CPF).toBeUndefined();
  });

  it('a recebedor document with a blank name emits NO xNome — never the cliente name', () => {
    const out = buildEntrega(cliente(), { ...ENTREGA_RJ, nome: '  ', cpf_cnpj: CPF_RECEBEDOR });
    expect(out.CPF).toBe(CPF_RECEBEDOR);
    expect(out.xNome).toBeUndefined();
  });

  it('without a recebedor, falls back to the cliente: pessoa jurídica → CNPJ + its name', () => {
    const out = buildEntrega(
      cliente({ tipo: TIPO_CLIENTE.pessoaJuridica, cpf_cnpj: '11222333000181' }),
      ENTREGA_RJ,
    );
    expect(out.CNPJ).toBe('11222333000181');
    expect(out.CPF).toBeUndefined();
    expect(out.xNome).toBe('Distribuidora Andre & Cia. Ltda.');
  });

  it('without a recebedor, falls back to the cliente: pessoa física → CPF', () => {
    const out = buildEntrega(
      cliente({ tipo: TIPO_CLIENTE.pessoaFisica, cpf_cnpj: '11144477735', nome: 'Joao Silva' }),
      ENTREGA_RJ,
    );
    expect(out.CPF).toBe('11144477735');
    expect(out.xNome).toBe('Joao Silva');
  });

  it('refuses when neither the recebedor nor the cliente identifies anyone', () => {
    expect(() =>
      buildEntrega(
        cliente({ tipo: TIPO_CLIENTE.estrangeiro, cpf_cnpj: null, idEstrangeiro: 'X1' }),
        ENTREGA_RJ,
      ),
    ).toThrow(/Recebedor \(NF-e\)/);
    expect(() => buildEntrega(cliente({ cpf_cnpj: null }), ENTREGA_RJ)).toThrow(NFePartiesError);
  });

  it('refuses a cMun from another UF (rule 279), naming both', () => {
    expect(() =>
      buildEntrega(cliente(), { ...ENTREGA_RJ, codigoMunicipio: '3550308' /* São Paulo */ }),
    ).toThrow(/'3550308' is not a município of UF 'RJ'/);
  });

  it('refuses a one-letter street, district or city (TLocal minLength 2)', () => {
    expect(() => buildEntrega(cliente(), { ...ENTREGA_RJ, logradouro: 'R' })).toThrow(
      /entrega\.logradouro/,
    );
    expect(() => buildEntrega(cliente(), { ...ENTREGA_RJ, bairro: 'C' })).toThrow(
      /entrega\.bairro/,
    );
    expect(() => buildEntrega(cliente(), { ...ENTREGA_RJ, cidade: 'R' })).toThrow(
      /entrega\.cidade/,
    );
  });

  it('strips a hyphenated CEP to digits and refuses one that is not 8 digits', () => {
    expect(buildEntrega(cliente(), { ...ENTREGA_RJ, cep: '20040-030' }).CEP).toBe('20040030');
    expect(() => buildEntrega(cliente(), { ...ENTREGA_RJ, cep: '2004003' })).toThrow(
      /entrega\.cep/,
    );
  });

  it('refuses corrupted text instead of laundering it (#788)', () => {
    expect(() => buildEntrega(cliente(), { ...ENTREGA_RJ, logradouro: 'Rua SÃ£o JoÃ£o' })).toThrow(
      /corrupted text/,
    );
  });

  it('omits every optional contact field — minimal group', () => {
    const out = buildEntrega(cliente(), {
      ...ENTREGA_RJ,
      email: 'x@y.com',
      telefone: '21999999999',
      ie: '123',
    });
    expect(out.fone).toBeUndefined();
    expect(out.email).toBeUndefined();
    expect(out.IE).toBeUndefined();
    expect(out.cPais).toBeUndefined();
  });
});
