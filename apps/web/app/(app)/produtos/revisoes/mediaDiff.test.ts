import { describe, expect, it } from 'vitest';
import { fileDetail, mediaChanges, mediaSummary, type MediaPreview } from './mediaDiff';

const list = (...ids: string[]) =>
  ids.map((arquivoId, indice) => ({ indice, arquivoId, nome: null }));
const sent = (...names: string[]) =>
  names.map((nome) => ({ uploadId: 'u-' + nome, nome, tamanho: 49119, tipo: 'application/pdf' }));
const read = (media: MediaPreview, order?: unknown) => {
  const changes = mediaChanges(media, order);
  return {
    rows: changes.map((r) =>
      [
        r.change,
        r.position,
        r.nome ?? r.arquivoId,
        ...(r.movedFrom ? ['de ' + r.movedFrom] : []),
      ].join(' '),
    ),
    says: mediaSummary('anexos', changes, 'open'),
    changes,
  };
};

describe('mediaChanges', () => {
  it('reads a replacement: position 0 in `removidos` is the current file leaving for good', () => {
    const { rows, says, changes } = read({
      antes: list('velho'),
      depois: list('novo'),
      removidos: [0],
      novos: sent('Arte DTF A4.pdf'),
    });
    expect(rows).toEqual(['sai 1 velho', 'entra 1 Arte DTF A4.pdf']);
    expect(says).toBe('O anexo atual será substituído por um novo.');
    expect(changes[0]).toMatchObject({ deleted: true, nome: null });
    expect(changes[1]).toMatchObject({ uploadId: 'u-Arte DTF A4.pdf', tamanho: 49119 });
    expect(mediaSummary('videos', changes, 'applied')).toBe(
      'O vídeo atual foi substituído por um novo.',
    );
  });
  it('speaks of an emptied list in the conditional once the proposal is closed', () => {
    const changes = mediaChanges({ antes: list('a'), depois: [], removidos: [0], novos: [] });
    expect(mediaSummary('anexos', changes, 'closed')).toBe(
      'Sai 1 anexo. O produto ficaria sem anexos.',
    );
  });
  it('reads an addition, a removal and an emptied list', () => {
    expect(
      read({ antes: list('a'), depois: list('a', 'b'), removidos: [], novos: sent('b.pdf') }),
    ).toMatchObject({ rows: ['fica 1 a', 'entra 2 b.pdf'], says: 'Entra 1 anexo novo.' });
    // Moving up because an earlier item left is not a change of order.
    expect(
      read({ antes: list('a', 'b'), depois: list('b'), removidos: [0], novos: [] }),
    ).toMatchObject({ rows: ['sai 1 a', 'fica 1 b'], says: 'Sai 1 anexo.' });
    expect(read({ antes: list('a', 'b'), depois: [], removidos: [0, 1], novos: [] }).says).toBe(
      'Saem 2 anexos. O produto fica sem anexos.',
    );
  });
  it('reads a new order of the same files', () => {
    expect(
      read({ antes: list('a', 'b', 'c'), depois: list('a', 'c', 'b'), removidos: [], novos: [] }),
    ).toMatchObject({
      rows: ['fica 1 a', 'fica 2 c de 3', 'fica 3 b de 2'],
      says: 'A ordem muda.',
    });
  });
  it('says nothing about an item whose position is the same after others left and moved', () => {
    expect(
      read(
        { antes: list('a', 'b', 'c'), depois: list('c', 'b'), removidos: [0], novos: [] },
        [1, 0],
      ),
    ).toMatchObject({
      rows: ['sai 1 a', 'fica 1 c de 3', 'fica 2 b'],
      says: 'Sai 1 anexo e a ordem muda.',
    });
  });
  it('gives each new file its own name when `order` mixes them with the current ones', () => {
    // Kept: a. Then n1, n2 as sent. order [2, 0, 1] proposes n2, a, n1.
    const media = {
      antes: list('a', 'x'),
      depois: list('n2', 'a', 'n1'),
      removidos: [1],
      novos: sent('um.pdf', 'dois.pdf'),
    };
    expect(read(media, [2, 0, 1])).toMatchObject({
      rows: ['sai 2 x', 'entra 1 dois.pdf', 'fica 2 a', 'entra 3 um.pdf'],
      says: 'Sai 1 anexo e entram 2 anexos novos.',
    });
    // An order that does not describe this list names nothing instead of guessing.
    expect(mediaChanges(media, [1, 0]).filter((r) => r.nome || r.uploadId)).toEqual([]);
  });
  it('does not name a new file when another one sent is already in the product', () => {
    const changes = mediaChanges({
      antes: list('a'),
      depois: list('a', 'b'),
      removidos: [],
      novos: sent('repetido.pdf', 'b.pdf'),
    });
    expect(changes[1]).toMatchObject({ change: 'entra', nome: null, uploadId: null });
  });
  it('keeps a file that is removed and sent again, and one listed twice', () => {
    expect(
      read({ antes: list('a'), depois: list('a'), removidos: [0], novos: sent('a.pdf') }),
    ).toMatchObject({ rows: ['fica 1 a'], says: 'Nenhum anexo muda.' });
    const twice = mediaChanges({
      antes: list('a', 'a'),
      depois: list('a'),
      removidos: [0],
      novos: [],
    });
    expect(twice).toMatchObject([
      { change: 'sai', position: 1, deleted: false },
      { change: 'fica', position: 1 },
    ]);
  });
  it('reads a new product and a preview without `removidos` or `novos`', () => {
    expect(read({ novos: sent('ficha.pdf') }).rows).toEqual(['entra 1 ficha.pdf']);
    expect(read({ antes: list('a'), depois: list('b') }).rows).toEqual(['sai 1 a', 'entra 1 b']);
    expect(mediaChanges({})).toEqual([]);
  });
});

it('describes a file by its type and size, or by the stored extension', () => {
  expect(fileDetail('application/pdf', 49119)).toBe('PDF · 48 KB');
  expect(fileDetail('video/mp4', 3.25 * 1024 * 1024)).toBe('MP4 · 3,3 MB');
  expect(fileDetail(null, null, 'abc123.zip')).toBe('ZIP');
  expect(fileDetail('application/x-desconhecido', 10)).toBe('1 KB');
  expect(fileDetail(null, null)).toBe('');
});
