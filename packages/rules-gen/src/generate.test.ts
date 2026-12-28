import { describe, expect, it } from 'vitest';
import { PERM, rulesCheckForBit } from '@delfrance/auth';
import {
  ARQUIVO_ACESSO,
  ARQUIVO_ACESSO_CAMPOS_LIDOS,
  ARQUIVO_ACESSO_FIELD,
  ARQUIVO_ID_DE_MENSAGEM_PADROES,
  ARQUIVO_PASTA_DE_MENSAGEM_PADRAO,
  ARQUIVO_PASTA_EXATA_QUE_CONFIRMA_ID,
  ARQUIVO_PASTA_QUE_CONFIRMA_ID_PADRAO,
  arquivoMeta,
} from '@delfrance/schemas';
import { emitRules } from './emit';
import { generateRulesSource } from './generate';
import { ARQUIVO_MENSAGEM_READ_GUARD } from './readGuards';
import {
  DOMAINS,
  E2E_NAMESPACE_BLOCK,
  EXTRA_MATCH_BLOCKS,
  READ_GUARDS,
  VALIDATOR_WHITELIST,
  WRITE_GUARDS,
} from './registry';
import { sizeGate } from './size-gate';

describe('generateRulesSource', () => {
  it('is deterministic', () => {
    expect(generateRulesSource()).toBe(generateRulesSource());
  });

  it('passes the size gate without warnings', () => {
    const warnings: string[] = [];
    sizeGate(generateRulesSource(), (msg) => warnings.push(msg));
    expect(warnings).toEqual([]);
  });

  it('matches the committed full-output snapshot (the review artifact)', async () => {
    // A schema/PERM PR shows its exact rules impact as this snapshot's diff.
    // Refresh with: pnpm --filter @delfrance/rules-gen test -u
    await expect(generateRulesSource()).toMatchFileSnapshot('__snapshots__/firestore.rules.snap');
  });

  it('production rules do NOT contain the e2e namespace block', () => {
    // The permissive e2e_* block must never ship to production. `nsColl` is its
    // unique marker (it never appears in the production header or body).
    expect(generateRulesSource()).not.toContain('nsColl');
  });

  it('emits the super-user helper and short-circuits the allow rules', () => {
    const out = generateRulesSource();
    expect(out).toContain('function isSuperUser() {');
    expect(out).toContain("request.auth.token.get('su', false) == true");
    // Permission checks are short-circuited by isSuperUser()...
    expect(out).toContain("allow read: if isSuperUser() || p('d_cliente', 1);");
    // ...but the field validator stays ANDed OUTSIDE the bypass (decision: a
    // super user can write without the bit, but still writes valid data).
    expect(out).toContain(
      "allow create: if (isSuperUser() || p('d_cliente', 2)) && v_clientes(request.resource.data, request.resource.data.keys());",
    );
  });
});

describe('generateRulesSource({ e2e: true })', () => {
  it('is deterministic', () => {
    expect(generateRulesSource({ e2e: true })).toBe(generateRulesSource({ e2e: true }));
  });

  it('passes the size gate without warnings', () => {
    const warnings: string[] = [];
    sizeGate(generateRulesSource({ e2e: true }), (msg) => warnings.push(msg));
    expect(warnings).toEqual([]);
  });

  it('adds the e2e namespace block', () => {
    const e2e = generateRulesSource({ e2e: true });
    expect(e2e).toContain('match /{nsColl}/{document=**} {');
    expect(e2e).toContain(
      "allow read, write: if request.auth != null && nsColl.matches('^e2e_[0-9A-Za-z_]+$');",
    );
  });

  it('drops no production rule (every production rule line survives in the e2e variant)', () => {
    const prodRuleLines = generateRulesSource()
      .split('\n')
      .filter((l) => !l.startsWith('//')); // ignore the differing header comments
    const e2eLines = new Set(generateRulesSource({ e2e: true }).split('\n'));
    for (const line of prodRuleLines) expect(e2eLines.has(line)).toBe(true);
  });

  it('matches the committed e2e full-output snapshot', async () => {
    // Refresh with: pnpm --filter @delfrance/rules-gen test -u
    await expect(generateRulesSource({ e2e: true })).toMatchFileSnapshot(
      '__snapshots__/firestore.e2e.rules.snap',
    );
  });
});

/**
 * #367 — the Mercado Pago payment-link surface, asserted on the GENERATED source
 * rather than left to the two snapshots. A snapshot is refreshed with `-u`, which
 * accepts whatever the generator now says; these pin the security posture itself
 * (who reads a link, that nobody writes one, and that the attribution stamps stay
 * out of a client's reach), and they run on every machine — the emulator matrix in
 * `test/firestore.rules.test.ts` is skipped without one.
 */
describe.each([
  { variante: 'production', e2e: false },
  { variante: 'e2e', e2e: true },
])('generateRulesSource ($variante) — the payment-link surface (#367)', ({ e2e }) => {
  /** The `header` block (through its first `}`) of this variant's generated source. */
  function bloco(header: RegExp): string {
    const found = generateRulesSource({ e2e }).match(header)?.[0];
    expect(found, `no block matching ${header}`).toBeDefined();
    return found ?? '';
  }

  it('emits the link collection as read-only on the pagamento READ bit, no su bypass', () => {
    const link = bloco(/match \/pedidos\/\{pedidoId\}\/linkPgtoMercadoPago\/\{docId\} \{[^}]*\}/);
    expect(link).toContain("allow read: if isSuperUser() || p('d_pagamento', 1);");
    expect(link).toContain('allow create, update, delete: if false;');
    // Near-misses: no write path under the pagamento WRITE/DELETE bits, and the
    // read claim is not the pedido's (nor the conta's, metodo_pgto).
    expect(link).not.toContain("p('d_pagamento', 2)");
    expect(link).not.toContain("p('d_pagamento', 4)");
    expect(link).not.toContain('d_pedido');
    expect(link).not.toContain('d_metodoPagamento');
  });

  it('emits its collection-group read on the same bit and no other', () => {
    expect(generateRulesSource({ e2e })).toContain(
      [
        '    match /{path=**}/linkPgtoMercadoPago/{docId} {',
        "      allow read: if isSuperUser() || p('d_pagamento', 1);",
        '    }',
      ].join('\n'),
    );
  });

  it('locks both attribution stamps on pagamentos, create and update, beside lastProviderUpdate', () => {
    const pagamentos = bloco(/match \/pedidos\/\{pedidoId\}\/pagamentos\/\{docId\} \{[^}]*\}/);
    for (const campo of ['lastProviderUpdate', 'linkPagamentoId', 'primeiroNomePagador']) {
      // create: absent or null only
      expect(pagamentos).toContain(
        `(!request.resource.data.keys().hasAny(['${campo}']) || request.resource.data.get('${campo}', null) == null)`,
      );
    }
    // update: ANY change to the three is denied — one sorted list, so a stamp
    // dropped from `serverOwnedFields` is a visible diff here.
    expect(pagamentos).toContain(
      "!request.resource.data.diff(resource.data).affectedKeys().hasAny(['lastProviderUpdate', 'linkPagamentoId', 'primeiroNomePagador'])",
    );
    // The guards stay ANDed OUTSIDE the su bypass: a super user still cannot forge.
    expect(pagamentos).toContain("(isSuperUser() || p('d_pagamento', 2)) && v_pedidos_pagamentos(");
  });

  it('bounds both stamps in the pagamentos validator', () => {
    const validador = bloco(/function v_pedidos_pagamentos\(d, c\) \{[^}]*\}/);
    expect(validador).toContain("(!c.hasAny(['linkPagamentoId'])");
    expect(validador).toContain("(!c.hasAny(['primeiroNomePagador'])");
    expect(validador).toContain("d.get('linkPagamentoId', null).size() <= 20");
    expect(validador).toContain("d.get('primeiroNomePagador', null).size() <= 20");
  });
});

/**
 * The `arquivos` path binding, asserted on the GENERATED source for the same
 * reason as the payment-link block above: a snapshot refresh accepts anything.
 * The behaviour lives in `test/firestore.rules.test.ts` (emulator only); this
 * pins the posture on every machine — `onArquivoDeleted` deletes whatever object
 * a deleted doc names, so a permission-only rule here is a server-side delete
 * primitive.
 */
describe.each([
  { variante: 'production', e2e: false },
  { variante: 'e2e', e2e: true },
])('generateRulesSource ($variante) — the arquivos path binding', ({ e2e }) => {
  function bloco(): string {
    const found = generateRulesSource({ e2e }).match(/match \/arquivos\/\{docId\} \{[^}]*\}/)?.[0];
    expect(found, 'no arquivos block').toBeDefined();
    return found ?? '';
  }

  it('binds create to the id and freezes filepath/filename on update, outside the su bypass', () => {
    const arquivos = bloco();
    // The server-owned `acesso` guard sits between the permission and the path
    // guard (see the read-guard block below); all three stay outside the su branch.
    expect(arquivos).toContain(
      "allow create: if (isSuperUser() || p('d_arquivo', 2)) && (!request.resource.data.keys().hasAny(['acesso']) || request.resource.data.get('acesso', null) == null) && arquivoPathOk(docId, request.resource.data);",
    );
    expect(arquivos).toContain(
      "allow update: if (isSuperUser() || p('d_arquivo', 2)) && !request.resource.data.diff(resource.data).affectedKeys().hasAny(['acesso']) && !request.resource.data.diff(resource.data).affectedKeys().hasAny(['filename', 'filepath']);",
    );
    // Near-miss: the old permission-only merged rule is gone.
    expect(arquivos).not.toContain('allow create, update:');
  });

  it('emits the guard functions once, with every storagePaths root', () => {
    const out = generateRulesSource({ e2e });
    expect(out.split('function arquivoPathOk(id, d) {').length).toBe(2);
    expect(out.split('function arquivoIdOwnsPath(id, fp, h) {').length).toBe(2);
    expect(out).toContain("fn.matches('^[0-9a-f]{128}([.][a-z0-9]{1,16})?$')");
    expect(out).toContain("(fp == 'media' && id == h)");
    // The chat sibling check reads the sibling's PATH — an existence test alone
    // would refuse chat_<hash> beside a same-bytes generic upload under media/.
    expect(out).toContain(".data.get('filepath', null) != 'chat';");
    // …and reads it AFTER the write: a pre-write `exists`/`get` lets one batch
    // create both chat anchors (Codex review on #2238).
    expect(out).toContain('!existsAfter(/databases/$(database)/documents/arquivos/$(siblingId))');
    expect(out).toContain('getAfter(/databases/$(database)/documents/arquivos/$(siblingId))');
    expect(out).not.toMatch(/[^A-Za-z](exists|get)\(\/databases/);
    expect(out).toContain(
      "parts[0] == 'produtos' && parts[2] in ['originals', 'videos', 'anexos']",
    );
    expect(out).toContain("parts[0] == 'tabMedi' && parts[2] == 'originals'");
    // Near-miss: derivatives (and whatsapp/) are never client-nameable.
    expect(out).not.toMatch(/arquivoIdOwnsPath[\s\S]*'derivatives'[\s\S]*function /);
    expect(out).not.toContain("fp == 'whatsapp'");
  });
});

/**
 * The `arquivos` read guard (`src/readGuards.ts`), asserted on the GENERATED
 * source for the same reason as the two blocks above. The file of a
 * conversation needs the Mensagens read permission on top of the Arquivos one;
 * the behaviour is in `test/arquivos.rules.test.ts` (emulator only), and this
 * pins the text on every machine.
 */
describe.each([
  { variante: 'production', e2e: false },
  { variante: 'e2e', e2e: true },
])('generateRulesSource ($variante) — the arquivos read guard', ({ e2e }) => {
  const out = (): string => generateRulesSource({ e2e });

  function bloco(): string {
    const found = out().match(/match \/arquivos\/\{docId\} \{[^}]*\}/)?.[0];
    expect(found, 'no arquivos block').toBeDefined();
    return found ?? '';
  }
  const linha = (acao: string): string =>
    bloco()
      .split('\n')
      .find((l) => l.trimStart().startsWith(`allow ${acao}:`)) ?? '';

  /**
   * The body of `function <name>(…) { … }` in this variant, up to the closing
   * brace at the function's own indent (a pattern such as `{128}` holds braces).
   */
  function corpo(name: string): string {
    const found = new RegExp(`function ${name}\\([^)]*\\) \\{\\n([\\s\\S]*?)\\n    \\}`).exec(
      out(),
    )?.[1];
    expect(found, `no function ${name}`).toBeDefined();
    return found ?? '';
  }

  it('get: Arquivos read, plus Mensagens read when the record is the file of a conversation', () => {
    expect(linha('get')).toBe(
      "      allow get: if isSuperUser() || (p('d_arquivo', 1) && (p('d_mensagem', 1) || !arquivoDeMensagem(docId, resource)));",
    );
  });

  it('list: Arquivos read and Mensagens read, decided from the request alone', () => {
    expect(linha('list')).toBe(
      "      allow list: if isSuperUser() || (p('d_arquivo', 1) && p('d_mensagem', 1));",
    );
    // Rules are not filters, so a list condition that depends on the stored
    // document restricts nothing. The list line names neither `resource` nor
    // any helper that could be handed it.
    expect(linha('list')).not.toContain('resource');
    expect(linha('list')).not.toContain('arquivoDeMensagem');
    // Near-miss: the get line is the one that reads it.
    expect(linha('get')).toContain('resource');
  });

  it('leaves no plain read rule on the block, and no second block on the collection', () => {
    expect(bloco()).not.toMatch(/allow read\b/);
    expect(bloco()).not.toMatch(/allow [a-z, ]*\bread\b/);
    expect(out().split('match /arquivos/').length).toBe(2);
    // `arquivos` is top-level, so no collection-group block carries its name.
    expect(out()).not.toContain('/{path=**}/arquivos/');
  });

  it('names the Mensagens READ claim, resolved from PERM', () => {
    expect(rulesCheckForBit(PERM.mensagem.read)).toEqual({ claim: 'd_mensagem', k: 1 });
    // Near-misses: not the write or delete action, and not the conversation
    // (`chat`) domain.
    expect(bloco()).not.toContain("p('d_mensagem', 2)");
    expect(bloco()).not.toContain("p('d_mensagem', 4)");
    expect(bloco()).not.toContain('d_chat');
  });

  it('prints the classifier from its exported constants, each helper once', () => {
    const source = out();
    for (const name of [
      'arquivoIdDeMensagem',
      'arquivoPastaDeMensagem',
      'arquivoPastaConfirmaId',
      'arquivoDeMensagem',
    ]) {
      expect(source.split(`function ${name}(`).length, name).toBe(2);
    }
    expect(ARQUIVO_ID_DE_MENSAGEM_PADROES).toHaveLength(2);
    for (const fonte of ARQUIVO_ID_DE_MENSAGEM_PADROES) {
      expect(corpo('arquivoIdDeMensagem')).toContain(`id.matches('${fonte}')`);
    }
    expect(corpo('arquivoPastaDeMensagem')).toContain(
      `fp is string && fp.matches('${ARQUIVO_PASTA_DE_MENSAGEM_PADRAO}')`,
    );
    expect(corpo('arquivoPastaConfirmaId')).toContain(
      `fp == '${ARQUIVO_PASTA_EXATA_QUE_CONFIRMA_ID}' || (fp is string && fp.matches('${ARQUIVO_PASTA_QUE_CONFIRMA_ID_PADRAO}'))`,
    );
    expect(corpo('arquivoDeMensagem')).toContain(
      `res.data.get('${ARQUIVO_ACESSO_FIELD}', null) == '${ARQUIVO_ACESSO.mensagem}'`,
    );
    // The values themselves, so a constant edited by mistake shows up here and
    // not only in a refreshed snapshot.
    expect(corpo('arquivoIdDeMensagem').trim()).toBe(
      "return id.matches('^wa_.*$') || id.matches('^chat_[0-9a-f]{128}$');",
    );
    expect(corpo('arquivoPastaDeMensagem').trim()).toBe(
      "return fp is string && fp.matches('^(whatsapp|mercado-livre)(/.*)?$');",
    );
    expect(corpo('arquivoPastaConfirmaId').trim()).toBe(
      "return fp == 'chat' || (fp is string && fp.matches('^whatsapp(/.*)?$'));",
    );
    expect(corpo('arquivoDeMensagem').trim()).toBe(
      "return (arquivoIdDeMensagem(id) && (res == null || arquivoPastaConfirmaId(res.data.get('filepath', null))))\n" +
        "        || (res != null && (res.data.get('acesso', null) == 'mensagem' || arquivoPastaDeMensagem(res.data.get('filepath', null))));",
    );
  });

  it('reads exactly the stored fields the classifier reads', () => {
    const lidos = new Set(
      [...corpo('arquivoDeMensagem').matchAll(/res\.data\.get\('([^']+)', null\)/g)].map(
        (m) => m[1],
      ),
    );
    expect([...lidos].sort()).toEqual([...ARQUIVO_ACESSO_CAMPOS_LIDOS].sort());
  });

  it('keeps the marker out of client writes, on create and on update', () => {
    expect(arquivoMeta.serverOwnedFields).toEqual([ARQUIVO_ACESSO_FIELD]);
    // create: absent or null only.
    expect(linha('create')).toContain(
      `(!request.resource.data.keys().hasAny(['${ARQUIVO_ACESSO_FIELD}']) || request.resource.data.get('${ARQUIVO_ACESSO_FIELD}', null) == null)`,
    );
    // update: setting, changing and removing it are all an affected key.
    expect(linha('update')).toContain(
      `!request.resource.data.diff(resource.data).affectedKeys().hasAny(['${ARQUIVO_ACESSO_FIELD}'])`,
    );
    // Outside the su branch: a super user cannot write it either.
    expect(linha('create')).toMatch(
      /^\s*allow create: if \(isSuperUser\(\) \|\| p\('d_arquivo', 2\)\) && /,
    );
    expect(linha('update')).toMatch(
      /^\s*allow update: if \(isSuperUser\(\) \|\| p\('d_arquivo', 2\)\) && /,
    );
  });

  it('changes nothing outside the arquivos block and its helper functions', () => {
    const extraBlocks = e2e ? [...EXTRA_MATCH_BLOCKS, E2E_NAMESPACE_BLOCK] : EXTRA_MATCH_BLOCKS;
    const semGuarda = emitRules(DOMAINS, extraBlocks, VALIDATOR_WHITELIST, WRITE_GUARDS);
    const comGuarda = emitRules(
      DOMAINS,
      extraBlocks,
      VALIDATOR_WHITELIST,
      WRITE_GUARDS,
      READ_GUARDS,
    );
    expect(out().endsWith(comGuarda)).toBe(true);

    const funcoes = ARQUIVO_MENSAGEM_READ_GUARD.functions
      .map((l) => (l ? `    ${l}` : ''))
      .join('\n');
    expect(comGuarda.split(`\n${funcoes}\n`).length).toBe(2);
    const desfeito = comGuarda
      .replace(`\n${funcoes}\n`, '')
      .replace(
        `${linha('get')}\n${linha('list')}\n`,
        "      allow read: if isSuperUser() || p('d_arquivo', 1);\n",
      );
    expect(desfeito).toBe(semGuarda);
    // Near-miss: the guard did change something.
    expect(comGuarda).not.toBe(semGuarda);
    expect([...READ_GUARDS.keys()]).toEqual(['arquivos']);
  });
});
