import { expect, it } from 'vitest';
import {
  colunaDocumento,
  filtroDocumentoIndexado,
  filtroDocumento,
  identificarBusca,
  lerBusca,
} from './buscaCliente';

it.each([
  ['012.345.678-90', '01234567890', 'CPF'],
  ['41234567890', '41234567890', 'CPF'],
  ['12.345.678/0001-90', '12345678000190', 'CNPJ'],
  ['12345678000190', '12345678000190', 'CNPJ'],
  ['ab.cde.123/0001-45', 'ABCDE123000145', 'CNPJ'],
])('matches complete %s by equality even without valid check digits', (input, value, tipo) => {
  expect(filtroDocumento(input)).toEqual({ op: 'eq', value });
  expect(filtroDocumento(value)).toEqual({ op: 'eq', value });
  expect(identificarBusca(input, 'Inteligente', false)).toEqual({ tipo, value });
});
it('keeps partial document searches as substrings', () => {
  expect(filtroDocumento('012.345')).toEqual({ op: 'contains', value: '012.345' });
  expect(filtroDocumento('1234567890').op).toBe('contains');
});
it.each([
  [' ab123456789br ', 'Rastreio', 'AB123456789BR'],
  ['br000000000000t', 'Rastreio', 'BR000000000000T'],
  ['ven-42', 'Pedido', 'VEN-000042'],
  ['2000123456789012', 'Pedido', '2000123456789012'],
  ['a@b.com', 'E-mail', 'a@b.com'],
  ['Rua das Flores', 'Endereço', 'Rua das Flores'],
  ['01310-100', 'Endereço', '01310-100'],
  ['ab12345678br', 'Endereço', 'ab12345678br'],
])('classifies %s', (term, tipo, value) => {
  expect(identificarBusca(term, 'Inteligente', true)).toEqual({ tipo, value });
});
it('restores manual modes and retains unknown tracking codes verbatim', () => {
  const tracking = lerBusca('Rastreio:Rev-42');
  expect(identificarBusca(tracking.input, tracking.modo, true)).toEqual({
    tipo: 'Rastreio',
    value: 'Rev-42',
  });
  const address = lerBusca('Endereço:12345678901');
  expect(identificarBusca(address.input, address.modo, true).tipo).toBe('Endereço');
  expect(lerBusca('Rua A')).toEqual({ modo: 'Inteligente', input: 'Rua A' });
});

it('keeps ambiguous Shopee numbers scoped to customer documents without order access', () => {
  const value = '260910KJBHUJ12';
  expect(identificarBusca(value, 'Inteligente', false)).toEqual({ tipo: 'CNPJ', value });
  expect(identificarBusca('26.091.0KJ/BHUJ-12', 'Inteligente', true)).toEqual({
    tipo: 'CNPJ',
    value,
  });
  expect(identificarBusca('260910KJBHUJAB', 'Inteligente', true).tipo).toBe('Pedido');
  expect(filtroDocumento(value)).toEqual({ op: 'eq', value });
});

it.each([
  ['52998224725', '529.982.247-25'],
  ['12ABC34501DE35', '12.ABC.345/01DE-35'],
])('matches both stored forms of %s in the column and within top-bar results', (value, masked) => {
  for (const input of [value, masked]) {
    const filter = filtroDocumentoIndexado(input);
    expect(filter).toEqual({
      op: 'eq',
      value,
      predicate: { field: 'cpf_cnpj', op: 'in', value: [value, masked] },
    });
    const local = { ...filtroDocumento(input), smart: true };
    expect(colunaDocumento.matches(value, local)).toBe(true);
    expect(colunaDocumento.matches(masked, local)).toBe(true);
    expect(colunaDocumento.matches(masked + '0', local)).toBe(false);
  }
});

it.each([
  ['12.345.678/000', '12345678000190', '12.345.678/0001-90'],
  ['529.982', '52998224725', '529.982.247-25'],
  ['982247', '52998224725', '529.982.247-25'],
  ['247-2', '52998224725', '529.982.247-25'],
  ['345/01de-3', '12ABC34501DE35', '12.ABC.345/01DE-35'],
])(
  'matches smart fragment %s across legacy separators in both list modes',
  (input, raw, formatted) => {
    const filter = { ...filtroDocumentoIndexado(input), smart: true };
    expect(filtroDocumento(filter.value)).toEqual({ op: 'contains', value: input });
    expect(colunaDocumento.toFilters(filter)).toEqual([
      {
        field: 'cpf_cnpj',
        op: 'contains',
        value: input.replace(/[./-]/g, '').toUpperCase(),
        ignoreDocumentPunctuation: true,
      },
    ]);
    expect(colunaDocumento.matches(raw, filter)).toBe(true);
    expect(colunaDocumento.matches(formatted, filter)).toBe(true);
    expect(colunaDocumento.matches('529.983.246-25', filter)).toBe(false);
  },
);
it('keeps explicit Contém literal and does not skip arbitrary characters', () => {
  const filter = { ...filtroDocumento('529982'), smart: true };
  expect(colunaDocumento.matches('529X982', filter)).toBe(false);
  expect(colunaDocumento.matches('529.982.247-25', { ...filter, smart: false })).toBe(false);
});
