import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PERM } from '@delfrance/auth';
import {
  ARQUIVO_PASTA_EXATA_QUE_CONFIRMA_ID,
  ARQUIVO_RAIZES_DE_MENSAGEM,
} from '@delfrance/schemas';

// Offline backstop for the hand-written root `storage.rules` — the behaviour suite
// (`storageRules.storage.test.ts`) needs the emulator, this does not.
//
// The rules authorise with the generated Firestore ruleset's claims, by NAME. A
// PERM domain renamed or a helper edited on one side only fails nothing: rules
// read an unknown claim as 0, so the Storage paths would silently become
// deny-all (or, with a loosened helper, allow-all). This pins both halves.

const root = (file: string) => fileURLToPath(new URL(`../../../../${file}`, import.meta.url));
const storageRules = readFileSync(root('storage.rules'), 'utf8');
const firestoreRules = readFileSync(root('firestore.rules'), 'utf8');

/** The body of `function <name>(…) { … }` with whitespace collapsed. */
function functionBody(rules: string, name: string): string {
  const match = new RegExp(`function ${name}\\(([^)]*)\\)\\s*\\{([^}]*)\\}`).exec(rules);
  if (!match) throw new Error(`function ${name} not found`);
  return `${match[1]}|${match[2]}`.replace(/\s+/g, ' ').trim();
}

describe('storage.rules claims', () => {
  it('names only d_* claims that are real PERM domains', () => {
    const named = [...storageRules.matchAll(/'d_([A-Za-z]+)'/g)].map((m) => m[1] ?? '');
    expect(named.length).toBeGreaterThan(0);
    const domains = new Set(Object.keys(PERM));
    expect(named.filter((d) => !domains.has(d))).toEqual([]);
  });

  it('uses the same claim helpers as the generated firestore.rules', () => {
    for (const name of ['p', 'isSuperUser']) {
      expect(functionBody(storageRules, name)).toBe(functionBody(firestoreRules, name));
    }
  });

  it('the helper extraction sees a difference (not a vacuous comparison)', () => {
    expect(functionBody(storageRules, 'p')).not.toBe(functionBody(storageRules, 'isSuperUser'));
  });
});

// The files of conversations are read with the Mensagens read permission on top
// of the Arquivos one, on both surfaces: the `arquivos` records in the generated
// firestore.rules and the objects they anchor here. Nothing ties a hand-written
// file to a generated one, so this does: the Storage helper must state the
// condition of the Firestore `allow list`, and every conversation root the
// file-record classifier knows must be read through that helper.
describe('storage.rules: the files of conversations', () => {
  /** `match /<path> {` → the condition of the `allow get` inside it. */
  function getConditions(rules: string): Map<string, string> {
    const conditions = new Map<string, string>();
    let current: string | null = null;
    for (const line of rules.split(/\r?\n/)) {
      const match = /^\s*match (\/\S+) \{$/.exec(line);
      if (match) current = match[1] ?? null;
      const allow = /^\s*allow get: if (.+);$/.exec(line);
      if (allow && current) conditions.set(current, allow[1] ?? '');
    }
    return conditions;
  }
  const firstSegment = (path: string): string => path.split('/')[1] ?? '';

  const conditions = getConditions(storageRules);
  const CONVERSATION_ROOTS: string[] = [
    ARQUIVO_PASTA_EXATA_QUE_CONFIRMA_ID,
    ...ARQUIVO_RAIZES_DE_MENSAGEM,
  ];

  it('states the condition of the arquivos list rule in firestore.rules', () => {
    const arquivos = /match \/arquivos\/\{docId\} \{[^}]*\}/.exec(firestoreRules)?.[0] ?? '';
    const list = /^\s*allow list: if (.+);$/m.exec(arquivos)?.[1];
    expect(list).toBe("isSuperUser() || (p('d_arquivo', 1) && p('d_mensagem', 1))");
    expect(functionBody(storageRules, 'canGetMensagemMedia')).toBe(`| return ${String(list)};`);
    // Near-miss: it is not the plain Arquivos read the other roots use.
    expect(functionBody(storageRules, 'canGetMensagemMedia')).not.toBe(
      functionBody(storageRules, 'canGet'),
    );
    expect(functionBody(storageRules, 'canGet')).toBe(
      "| return isSuperUser() || p('d_arquivo', 1);",
    );
  });

  it('reads every conversation root of the classifier through it', () => {
    expect(CONVERSATION_ROOTS).toEqual(['chat', 'whatsapp', 'mercado-livre']);
    for (const raiz of CONVERSATION_ROOTS) {
      const blocks = [...conditions].filter(([path]) => firstSegment(path) === raiz);
      expect(blocks.length, raiz).toBeGreaterThan(0);
      for (const [path, condition] of blocks) {
        expect(condition, path).toBe('canGetMensagemMedia()');
      }
    }
  });

  it('leaves every other root on the Arquivos read alone', () => {
    const others = [...conditions].filter(
      ([path]) => !CONVERSATION_ROOTS.includes(firstSegment(path)),
    );
    // produtos originals / videos / anexos, tabMedi originals, derivatives, media.
    expect(others.map(([path]) => firstSegment(path)).sort()).toEqual([
      'media',
      'produtos',
      'produtos',
      'produtos',
      'tabMedi',
      '{owner}',
    ]);
    for (const [path, condition] of others) {
      expect(condition, path).toContain('canGet()');
      expect(condition, path).not.toContain('canGetMensagemMedia');
    }
    // The owner-wildcard block cannot widen a conversation root: it only ever
    // admits the two catalogue owners.
    expect(conditions.get('/{owner}/{ownerId}/derivatives/{fileName}')).toBe(
      "owner in ['produtos', 'tabMedi'] && canGet()",
    );
  });

  it('gives every matched path exactly one get rule', () => {
    const matches = storageRules.split(/\r?\n/).filter((l) => /^\s*match \/(?!b\/)/.test(l));
    expect(conditions.size).toBe(matches.length);
    expect(storageRules.split('allow get:').length - 1).toBe(matches.length);
    expect(storageRules).not.toMatch(/allow [a-z, ]*\bread\b/);
  });
});
