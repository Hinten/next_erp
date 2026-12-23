import { describe, expect, it } from 'vitest';
import {
  CATEGORIAS_ISSUE_PRECO_AMAZON,
  issueDeOutraLojaAmazon,
  nivelDaIssueAmazon,
} from './issueAmazon';

describe('the level of an issue', () => {
  it.each(['WARNING', 'INFO'])('%s only warns', (severidade) => {
    expect(nivelDaIssueAmazon(severidade)).toBe('aviso');
  });

  it.each([
    ...['ERROR', 'warning', 'WARNING ', ' INFO', 'Info', '', 'FATAL', 'constructor'],
    ...[null, undefined, 0, true, ['WARNING'], {}],
  ])('%j blocks', (severidade) => {
    expect(nivelDaIssueAmazon(severidade)).toBe('erro');
  });
});

describe('the store of an issue', () => {
  it('is another one only when stores are named, and ours is not there', () => {
    expect(issueDeOutraLojaAmazon(['OUTRA'], 'NOSSA')).toBe(true);
    expect(issueDeOutraLojaAmazon(['nossa'], 'NOSSA')).toBe(true);
    expect(issueDeOutraLojaAmazon(['OUTRA', 7], 'NOSSA')).toBe(true);
    expect(issueDeOutraLojaAmazon(['OUTRA', 'NOSSA'], 'NOSSA')).toBe(false);
  });

  it.each([[[]], [null], [undefined], ['OUTRA'], [{ 0: 'OUTRA' }], [[7, null]]])(
    'nobody knows from %j: it is kept',
    (lojas) => {
      expect(issueDeOutraLojaAmazon(lojas, 'NOSSA')).toBe(false);
    },
  );
});

it('the categories of a price issue', () => {
  expect(CATEGORIAS_ISSUE_PRECO_AMAZON).toEqual(['INVALID_PRICE', 'MISSING_PRICE']);
});
