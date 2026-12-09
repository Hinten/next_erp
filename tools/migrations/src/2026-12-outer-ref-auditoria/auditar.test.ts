import { readdirSync, readFileSync } from 'node:fs';
import { DocumentReference, Firestore, GeoPoint, Timestamp } from 'firebase-admin/firestore';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MigrationArgError } from '../runner';
import { ALVOS, auditar, exigirMesmoProjeto, lerArgs, relatorio, type Alvo } from './auditar';
import { classificarTexto, ehNomeDeCampo, Inventario } from './inventario';

// Offline: constructing a client opens no connection; `.doc()` only builds a path.
const db0 = new Firestore({ projectId: 'demo-outer-ref-auditoria', databaseId: 'default' });

const forma = (t: string): string | null => classificarTexto(t)?.forma ?? null;

function contar(...docs: Array<Record<string, unknown>>) {
  const inv = new Inventario();
  for (const d of docs) inv.somarDocumento(d);
  const { linhas, misturas } = inv.resultado();
  return {
    linhas: Object.fromEntries(linhas.map((l) => [`${l.campo} | ${l.rotulo}`, l.n])),
    misturas,
  };
}

describe('classificarTexto', () => {
  it.each([
    ['documents/clientes/C1', 'canonica'],
    ['documents/clientes/C1/enderecos/E1', 'canonica'],
    ['clientes/C1', 'nua'],
    ['clientes/C 1', 'nua'],
    ['/clientes/C1', 'barra-inicial'],
    ['/documents/clientes/C1', 'barra-inicial'],
    ['projects/p/databases/(default)/documents/clientes/C1', 'nome-de-recurso'],
    ['documents/clientes', 'malformada'],
    ['documents/documents/clientes/C1', 'malformada'],
    ['documents/clientes/null', 'malformada'],
    ['clientes//C1', 'malformada'],
    [' documents/clientes/C1', 'com-espacos'],
    ['clientes/C1\n', 'com-espacos'],
    ['{"ref":"documents/clientes/C1"}', 'embutida'],
    [`${'x'.repeat(2000)} documents/clientes/C1`, 'embutida'],
    ['colecaoNova/X1', 'outro-caminho'],
    ['P/M', 'outro-caminho'],
  ])('%s → %s', (texto, esperado) => {
    expect(forma(texto)).toBe(esperado);
  });

  it.each(['', 'C1', 'image/png', 'https://x.test/documents/a/b', '10/12/2026', 'azul / branco'])(
    'near-miss: %s is no reference',
    (texto) => expect(forma(texto)).toBeNull(),
  );
});

describe('Inventario', () => {
  it('finds a bare ref, a native ref and a ref in a field nobody listed, at any depth', () => {
    expect(
      contar({
        clientePedidoOuterRef: 'clientes/C1',
        campoDesconhecido: {
          listaDeItens: [{ refFundo: 'documents/produtos/P1' }, { refFundo: 'produtos/P2' }],
        },
        refNativa: db0.doc('clientes/C2'),
        listaDeListas: [['clientes/C3']],
      }).linhas,
    ).toEqual({
      'clientePedidoOuterRef | nua → clientes': 1,
      'campoDesconhecido.listaDeItens[].refFundo | canonica → produtos': 1,
      'campoDesconhecido.listaDeItens[].refFundo | nua → produtos': 1,
      'refNativa | nativa → clientes': 1,
      'listaDeListas[][] | nua → clientes': 1,
    });
  });

  it('counts path-shaped map keys', () => {
    expect(contar({ itens: { 'produtos/P1': { qtd: 1 }, P2: { qtd: 2 } } }).linhas).toEqual({
      'itens | chave:nua → produtos': 1,
    });
  });

  it('a canonical map key is reported as canonical, not off-format', () => {
    const inventario = new Inventario();
    inventario.somarDocumento({ itens: { 'documents/produtos/P1': {} } });
    const texto = relatorio([
      { alvo: { colecao: 'pedidos', leitura: 'raiz' }, inventario, amostra: false, ms: 0 },
    ]).join('\n');
    expect(texto).toContain(
      '=== 3. CANÔNICAS, por campo\n  pedidos  itens  chave:canonica → produtos  1',
    );
    expect(texto).toContain('1 documento(s) lidos, 0 valor(es)');
  });

  it('a ref-named field with no path in it is counted; null and absent are not', () => {
    expect(
      contar(
        { aOuterRef: 'C1', bOuterReference: '' },
        { aOuterRef: { path: 'x' }, bOuterReference: null },
        { aOuterRef: 7, nome: 'C1' },
      ).linhas,
    ).toEqual({
      'aOuterRef | campo-ref-texto': 1,
      'aOuterRef | campo-ref-mapa': 1,
      'aOuterRef | campo-ref-outro-tipo': 1,
      'bOuterReference | campo-ref-texto-vazio': 1,
    });
  });

  it('reports a field that is a map in one document and a scalar in another', () => {
    expect(contar({ audio: { audio: null } }, { audio: 'x' }, { audio: null }).misturas).toEqual([
      { campo: 'audio', mapas: 1, listas: 0, escalares: 1 },
    ]);
  });

  it('timestamps, geopoints and bytes are scalars, not maps', () => {
    const doc = { t: Timestamp.now(), g: new GeoPoint(1, 2), b: Buffer.from('a/b') };
    expect(contar(doc)).toEqual({ linhas: {}, misturas: [] });
  });

  it('never keeps an id: data keys collapse, unknown collections are masked', () => {
    const porId = (id: string) => ({ mapa: { [id]: { ref: 'documents/segredo/abc/clientes/x' } } });
    const { linhas } = contar(
      porId('kXbQzRtYwPmLnVcDfGhJ'),
      porId('5511999990000'),
      porId('MLB123'),
      porId('Maria da Silva'),
      porId('p1'),
      porId('Maria'),
      porId('camisetaAzulKkLmNoPqRs'.slice(0, 20)),
    );
    expect(linhas).toEqual({ 'mapa.{*}.ref | canonica → <outra>/clientes': 7 });
  });

  it('a map with hundreds of distinct keys collapses even when each looks like a field', () => {
    const letra = (n: number): string => String.fromCharCode(97 + n);
    const mapa = Object.fromEntries(
      Array.from({ length: 400 }, (_, i) => [
        `k${letra(i % 26)}${letra(Math.floor(i / 26))}`,
        'clientes/C1',
      ]),
    );
    expect(contar({ mapa }).linhas).toEqual({ 'mapa.{*} | nua → clientes': 400 });
  });

  it('keeps the real field names readable', () => {
    for (const nome of [
      'produtoAmazonPaiOuterRef',
      'usuarioHistoricoEstadosPedidoOuterRef',
      'arquivo200pxOuterRef',
      'contaMagaluContaFreteaMagaluOuterRef',
      'freteNoMomentoDoCheckout',
      'arakene_variation_id',
      // single words this repo's schemas declare
      'audio',
      'fotos',
      'itens',
    ]) {
      expect(ehNomeDeCampo(nome), nome).toBe(true);
    }
    for (const id of ['p1', 'Maria', 'kXbQzRtYwPmLnVcDfGhJ', 'MLB123']) {
      expect(ehNomeDeCampo(id), id).toBe(false);
    }
  });
});

describe('the CLI', () => {
  it('refuses another project, and a key that names none', () => {
    expect(() => exigirMesmoProjeto('outro', 'p')).toThrow(MigrationArgError);
    expect(() => exigirMesmoProjeto(undefined, 'p')).toThrow(MigrationArgError);
    expect(() => exigirMesmoProjeto('p', 'p')).not.toThrow();
  });

  it('requires --project and rejects what it does not know', () => {
    expect(() => lerArgs([])).toThrow(/--project/);
    expect(() => lerArgs(['--project', 'p', '--apply'])).toThrow(/--apply/);
    expect(() => lerArgs(['--project', 'p', '--target', 'xpto'])).toThrow(/xpto/);
    expect(() => lerArgs(['--project', 'p', '--max', '0'])).toThrow(/--max/);
    expect(lerArgs(['--project', 'p', '--target', 'chat,nfev4', '--max', '9']).alvos).toEqual([
      expect.objectContaining({ colecao: 'chat', max: 9 }),
      expect.objectContaining({ colecao: 'nfev4', max: 9 }),
    ]);
  });

  it('names each collection once', () => {
    expect(new Set(ALVOS.map((a) => a.colecao)).size).toBe(ALVOS.length);
  });

  it('pages by key only where that scope has a declared key index', () => {
    const { indexes } = JSON.parse(
      readFileSync(new URL('../../../../firestore.indexes.json', import.meta.url), 'utf8'),
    ) as {
      indexes: Array<{
        collectionGroup: string;
        queryScope: string;
        fields: Array<{ fieldPath: string }>;
      }>;
    };
    const temIndice = (a: Alvo): boolean =>
      indexes.some(
        (i) =>
          i.collectionGroup === a.colecao &&
          i.queryScope === (a.leitura === 'grupo' ? 'COLLECTION_GROUP' : 'COLLECTION') &&
          i.fields.length === 1 &&
          i.fields[0]?.fieldPath === '__name__',
      );
    expect(ALVOS.filter((a) => a.leitura !== 'sem-indice' && !temIndice(a))).toEqual([]);
  });

  it('shares no code with the migration it checks', () => {
    const dir = new URL('.', import.meta.url);
    const imports = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .flatMap((f) => [...readFileSync(new URL(f, dir), 'utf8').matchAll(/from '([^']+)'/g)])
      .map((m) => m[1]);
    expect([...new Set(imports)].sort()).toEqual([
      '../admin',
      '../runner',
      './inventario',
      'firebase-admin/firestore',
      'node:fs',
    ]);
  });
});

/**
 * The same proof against the real SDK and wire format, native reference and
 * unsorted pipeline included. Runs only under the offline Enterprise emulator:
 *
 *   firebase emulators:exec --config firebase.mercado-livre.json --only firestore \
 *     --project demo-erp "pnpm --filter @delfrance/migrations exec vitest run \
 *     src/2026-12-outer-ref-auditoria"
 */
describe.runIf(process.env.FIRESTORE_EMULATOR_HOST)('against the Enterprise emulator', () => {
  afterEach(() => vi.restoreAllMocks());

  it('catches the three seeded refs, across pages, and prints no id', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const db = new Firestore({ projectId: 'demo-erp', databaseId: 'default' });
    const lote = db.batch();
    for (let i = 0; i < 499; i += 1) {
      lote.set(db.doc(`clientes/a${i}`), { userCliente: 'documents/user/U1' });
    }
    await lote.commit();
    // Last in key order: only a second page of 500 reaches the last one.
    await db.doc('clientes/zz1').set({ userCliente: 'user/SEGREDO1' });
    await db.doc('clientes/zz2').set({ refNativa: db.doc('user/SEGREDO2') });
    await db
      .doc('pedidos/P1/checkin/X1')
      .set({ campoNaoListado: [{ refProduto: 'produtos/SEGREDO3' }] });
    expect((await db.doc('clientes/zz2').get()).get('refNativa')).toBeInstanceOf(DocumentReference);

    const texto = relatorio(
      await auditar(db, [
        { colecao: 'clientes', leitura: 'raiz' },
        { colecao: 'checkin', leitura: 'sem-indice', max: 10 },
      ]),
    ).join('\n');
    expect(texto).toContain('clientes  userCliente  canonica → user  499');
    expect(texto).toContain('clientes  userCliente  nua → user  1');
    expect(texto).toContain('clientes  refNativa  nativa → user  1');
    expect(texto).toContain('checkin  campoNaoListado[].refProduto  nua → produtos  1');
    expect(texto).toContain('502 documento(s) lidos, 3 valor(es)');
    expect(texto).not.toContain('SEGREDO');
    await db.terminate();
  });
});
