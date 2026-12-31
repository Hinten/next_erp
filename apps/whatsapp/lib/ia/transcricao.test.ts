import { expect, it } from 'vitest';
import { duracaoSegundos } from './transcricao';

const pagina = (amostras: number) => {
  const b = Buffer.alloc(27);
  b.write('OggS');
  b.writeBigInt64LE(BigInt(amostras), 6);
  return b;
};
const OGG = 'audio/ogg';

it('reads the length of a voice note from its last page', () => {
  const nota = Buffer.concat([pagina(48_000), Buffer.alloc(30_000), pagina(480_001)]);
  expect(duracaoSegundos(nota, OGG)).toBe(11);
});

it('guesses the rest from the size, on the long side', () => {
  expect(duracaoSegundos(Buffer.alloc(15_000), OGG)).toBe(10);
  expect(duracaoSegundos(pagina(-1), OGG)).toBe(1);
  expect(duracaoSegundos(Buffer.from('OggS'), OGG)).toBe(1);
});

it('does not believe a big file that says it lasts a second', () => {
  const mentira = Buffer.concat([Buffer.alloc(4_000_000), pagina(48_000)]);
  expect(duracaoSegundos(mentira, OGG)).toBe(501);
  expect(duracaoSegundos(mentira, 'audio/mpeg')).toBe(2_667);
});
