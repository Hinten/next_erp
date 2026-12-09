import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALVOS } from './alvos';

/**
 * The probe's target list must stay TRUE about the code it stands for — the
 * same discipline as `keyWalks.indexes.test.ts`:
 *  1. every target is a subcollection that HAS a COLLECTION_GROUP `__name__ ASC`
 *     index (otherwise the problem it measures does not apply to it), and every
 *     control has NONE;
 *  2. every reader a target cites exists and still names the subcollection at
 *     or near the cited line;
 *  3. an ordered target whose order a COLLECTION_GROUP index can serve has a
 *     COLLECTION-scope index serving it too. Measured on `migracacao-teste`:
 *     `mensagem` and `checkout` `orderBy(timestamp desc).limit(1)` rode a
 *     group index and read 42,980 and 98,042 rows for one (2026-12-04); with a
 *     COLLECTION-scope `timestamp DESC` beside it the planner took that one and
 *     read 2 and 1 (2026-12-05). With no index on the field at all the read is a
 *     TableScan of the one parent (`nfev4`, `incidentes`), which is fine.
 */

interface IndexEntry {
  collectionGroup: string;
  queryScope: string;
  fields: Array<{ fieldPath: string; order?: string }>;
}

const RAIZ = new URL('../../../../', import.meta.url);

/**
 * The collection HANDLE a reader reaches a subcollection through, as a regex
 * fragment — most readers never spell the id (`estoqueCollection.ref(db, …)`).
 */
const APELIDOS: Readonly<Record<string, readonly string[]>> = {
  pagamentos: ['pagamento\\w*Collection'],
  nfev4: ['nfe(?:v4)?Collection'],
  linkPgtoMercadoPago: ['linkPgtoMercadoPagoCollection'],
  estoques: ['estoque\\w*Collection'],
  produtoMercadoLivre: ['produtoMercadoLivre\\w*Collection'],
  variacaoMercadoLivre: ['variacaoMercadoLivre\\w*Collection'],
  variashopee: ['variacaoShopeeLinkCollection'],
  orderML: ['orderMLCollection'],
  mensagem: ['mensagemCollection'],
  historicoEstadoPedido: ['historicoEstado\\w*Collection'],
};

function lerIndices(): IndexEntry[] {
  return (
    JSON.parse(readFileSync(new URL('firestore.indexes.json', RAIZ), 'utf8')) as {
      indexes: IndexEntry[];
    }
  ).indexes;
}

const temChaveDeGrupo = (sub: string) =>
  lerIndices().some(
    (i) =>
      i.collectionGroup === sub &&
      i.queryScope === 'COLLECTION_GROUP' &&
      i.fields.length === 1 &&
      i.fields[0]?.fieldPath === '__name__',
  );

describe('medir:leituras-por-pai targets', () => {
  it('lists at least one target and one control', () => {
    expect(ALVOS.some((a) => a.papel === 'alvo')).toBe(true);
    expect(ALVOS.some((a) => a.papel === 'controle')).toBe(true);
  });

  it('every target has a COLLECTION_GROUP key index; no control does', () => {
    for (const a of ALVOS) {
      expect(temChaveDeGrupo(a.sub), `${a.pai}/{id}/${a.sub} (${a.papel})`).toBe(
        a.papel === 'alvo',
      );
    }
  });

  it('an order a group index can serve is served at COLLECTION scope too', () => {
    const indices = lerIndices();
    // Any direction: the planner scans a group index backwards to serve the
    // opposite order (`checkout (timestamp ASC, …)` served `timestamp desc`).
    const lidera = (i: IndexEntry, campo: string) => i.fields[0]?.fieldPath === campo;
    const faltam: string[] = [];
    for (const a of ALVOS) {
      const ordem = a.forma.ordem;
      if (a.papel !== 'alvo' || ordem === null) continue;
      const doGrupo = indices.some(
        (i) =>
          i.collectionGroup === a.sub &&
          i.queryScope === 'COLLECTION_GROUP' &&
          lidera(i, ordem.campo),
      );
      // The measured shape: the read's own field and direction, leading.
      const daColecao = indices.some(
        (i) =>
          i.collectionGroup === a.sub &&
          i.queryScope === 'COLLECTION' &&
          lidera(i, ordem.campo) &&
          i.fields[0]?.order === ordem.direcao,
      );
      if (doGrupo && !daColecao) faltam.push(`${a.sub} (${ordem.campo} ${ordem.direcao})`);
    }
    expect(
      faltam,
      'declare a COLLECTION-scope index leading with this field and direction — otherwise the ' +
        'per-parent read rides the group index and scans the whole group',
    ).toEqual([]);
  });

  it('every cited reader exists and names the subcollection within 40 lines of the cite', () => {
    const problemas: string[] = [];
    for (const a of ALVOS) {
      if (a.papel === 'alvo' && a.leitores.length === 0) problemas.push(`${a.sub}: no reader`);
      for (const leitor of a.leitores) {
        const m = leitor.match(/^(\S+?):(\d+)\b/);
        if (m === null) {
          problemas.push(`"${leitor}" must start with file:line`);
          continue;
        }
        const [, arquivo = '', linhaTexto = '0'] = m;
        const url = new URL(arquivo, RAIZ);
        if (!existsSync(url)) {
          problemas.push(`${arquivo} no longer exists`);
          continue;
        }
        const linhas = readFileSync(url, 'utf8').split('\n');
        const alvo = Number(linhaTexto);
        const janela = linhas.slice(Math.max(0, alvo - 41), alvo + 40).join('\n');
        // The id itself, or the handle the reader uses for it (APELIDOS).
        const nomes = [a.sub, ...(APELIDOS[a.sub] ?? [])];
        if (!nomes.some((n) => new RegExp(`\\b${n}\\b`).test(janela))) {
          problemas.push(`${leitor}: no mention of ${nomes.join(' / ')} near line ${alvo}`);
        }
      }
    }
    expect(problemas).toEqual([]);
  });
});
