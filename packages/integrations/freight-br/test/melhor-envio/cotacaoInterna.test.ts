import { expect, it } from 'vitest';
import { urlCotacaoInterna } from '../../src';

const url = 'https://me.example.com/api/internal/atendimento/cotar';

it('gives the same address however the origin was typed', () => {
  for (const origem of [
    'https://me.example.com',
    'https://me.example.com/',
    ' https://ME.example.com ',
  ])
    expect(urlCotacaoInterna(origem)).toBe(url);
  expect(urlCotacaoInterna('https://me.example.com:8443')).not.toBe(url);
});

it('is closed without a public HTTPS origin', () => {
  for (const origem of [undefined, '', 'me.example.com', 'http://me.example.com'])
    expect(urlCotacaoInterna(origem)).toBeNull();
});
