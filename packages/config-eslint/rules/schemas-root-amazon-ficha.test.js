import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Repo invariant: the ROOT entry of `@delfrance/schemas` never reaches `src/amazonFicha/`.
 *
 * Every app imports the root. The Amazon listing validator is needed only by the listing editor and
 * its server, so it has its own entry, `@delfrance/schemas/amazon-ficha`. One
 * `export * from './amazonFicha'` in the root would put it in every bundle, and nothing would fail:
 * typecheck, lint, tests and builds all stay green.
 *
 * A test and not a lint rule, because the import can be indirect. Modelled on
 * `ai-root-entry-browser-safe.test.js`.
 */

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const pacote = resolve(repoRoot, 'packages/schemas');
const { exports: entradas } = JSON.parse(readFileSync(resolve(pacote, 'package.json'), 'utf8'));

/** `import … from 'x'`, `export … from 'x'`, `import 'x'` and `import(\/* note *\/ 'x')`. */
const SPECIFIER = /(?:from|import)\s*\(?\s*(?:\/\*[^]*?\*\/\s*)*['"]([^'"]+)['"]/g;

/** A local import, or the package importing itself by name, as a file; `null` for anything else. */
function resolverLocal(arquivo, especificador) {
  const proprio = especificador.replace(/^@delfrance\/schemas(?=\/|$)/, '.');
  if (proprio !== especificador) return resolve(pacote, entradas[proprio] ?? proprio);
  if (!especificador.startsWith('.')) return null;
  // A bundler accepts './x.js' for the file x.ts.
  const base = resolve(dirname(arquivo), especificador.replace(/\.js$/, '.ts'));
  const candidatos = [base, `${base}.ts`, resolve(base, 'index.ts')];
  return candidatos.find((c) => c.endsWith('.ts') && existsSync(c)) ?? null;
}

/** Every file of the package reachable from an entry of its `exports` map, relative to `src/`. */
function alcancados(entrada) {
  const vistos = new Set();
  const fila = [resolve(pacote, entradas[entrada])];
  while (fila.length > 0) {
    const arquivo = fila.pop();
    if (vistos.has(arquivo) || !existsSync(arquivo)) continue;
    vistos.add(arquivo);
    for (const [, especificador] of readFileSync(arquivo, 'utf8').matchAll(SPECIFIER)) {
      const proximo = resolverLocal(arquivo, especificador);
      if (proximo) fila.push(proximo);
    }
  }
  const src = resolve(pacote, 'src');
  return [...vistos].map((arquivo) => arquivo.slice(src.length + 1).replaceAll('\\', '/'));
}

const daFicha = (arquivo) => arquivo.startsWith('amazonFicha/');

describe('@delfrance/schemas: the root entry stays apart from amazon-ficha', () => {
  it('the root reaches no file of amazonFicha, at any depth', () => {
    const arquivos = alcancados('.');
    expect(
      arquivos.filter(daFicha),
      'packages/schemas/src/index.ts must not reach src/amazonFicha/: every app imports the root. ' +
        'Import @delfrance/schemas/amazon-ficha where the validator is used.',
    ).toEqual([]);
    // Guards the guard: a walk that resolves nothing would pass too.
    expect(arquivos.length).toBeGreaterThan(100);
    expect(arquivos).toContain('estoqueAmazon.ts');
    expect(arquivos).toContain('shared/bytesFirestore.ts');
  });

  it.each([
    `export * from './amazonFicha';`,
    `export type { A } from './amazonFicha/index';`,
    `import './amazonFicha/index.js';`,
    `const ficha = () => import(/* webpackChunkName: 'f' */ './amazonFicha');`,
    `import { avaliarFichaAmazon } from '@delfrance/schemas/amazon-ficha';`,
  ])('the walk follows: %s', (linha) => {
    const raiz = resolve(pacote, entradas['.']);
    const seguidos = [...linha.matchAll(SPECIFIER)].map(([, nome]) => resolverLocal(raiz, nome));
    expect(seguidos).toEqual([resolve(pacote, 'src/amazonFicha/index.ts')]);
  });

  it('positive control: the same walk from the subpath does reach them', () => {
    const arquivos = alcancados('./amazon-ficha').filter(daFicha);
    expect(arquivos).toContain('amazonFicha/index.ts');
    expect(arquivos).toContain('amazonFicha/projecao.ts');
    expect(arquivos).toContain('amazonFicha/problemas.ts');
    expect(arquivos).toContain('amazonFicha/familia.ts');
    expect(arquivos).toContain('amazonFicha/problemasErp.ts');
    expect(arquivos).toContain('amazonFicha/issues.ts');
    expect(arquivos).toContain('amazonFicha/validar.ts');
    expect(arquivos).toContain('amazonFicha/jsonCanonico.ts');
    expect(arquivos).toContain('amazonFicha/textoJson.ts');
  });

  it('amazonFicha imports only relative files, zod and @delfrance/core', () => {
    const pasta = resolve(pacote, 'src/amazonFicha');
    const fontes = readdirSync(pasta).filter((nome) => /(?<!\.test)\.ts$/.test(nome));
    const importados = fontes.flatMap((nome) =>
      [...readFileSync(resolve(pasta, nome), 'utf8').matchAll(SPECIFIER)].map(([, de]) => de),
    );
    // An allow-list: a new React, Firebase or `node:` import reds here without being named.
    const permitido = /^(?:\.{1,2}\/|zod$|@delfrance\/core(?:\/|$))/;
    expect(importados.filter((de) => !permitido.test(de))).toEqual([]);
    // Guards the guard: the files were read and their imports were found.
    expect(fontes).toContain('skuProposto.ts');
    expect(importados).toContain('zod');
    expect(importados).toContain('./jsonCanonico');
    const proibidos = ['node:fs', 'react', 'firebase/firestore', '@delfrance/data', 'zodiac'];
    expect(proibidos.filter((de) => permitido.test(de))).toEqual([]);
  });
});
