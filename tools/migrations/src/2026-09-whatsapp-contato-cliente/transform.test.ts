import { describe, expect, it } from 'vitest';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';
import {
  fingerprint,
  fingerprintStreamed,
  hash,
  maxOf,
  minOf,
  stableJson,
  stableJsonParts,
  phoneIdentityId,
  planWhatsappMigration,
  providerMessageId,
  registryId,
  rewriteReferences,
  type MigrationDecisions,
  type Raw,
  type SourceDocument,
} from './transform';

const A = '5511999998888';
const B = '14155552671';
const T = 1_780_000_000_000;
const doc = (path: string, data: Raw): SourceDocument => ({ path, data });
const conversa = (phone = A, extra: Raw = {}): Raw => ({
  origem: 'whatsapp',
  integracaoOuterRef: 'documents/integracao/conta',
  clienteOuterRef: 'documents/clientes/c',
  sender_id: `5511888888888_${phone}`,
  estadoConversa: 0,
  usuarios: ['operador'],
  atendido: false,
  data_cadastro: T,
  ultima_modificacao: T,
  ...extra,
});
const mensagem = (extra: Raw = {}): Raw => ({
  tipo: 'c',
  estadoEnvio: 7,
  conteudo: 'oi',
  timestamp: T,
  ...extra,
});
const base = [
  doc('clientes/c', { nome: 'Cliente', telefone: A }),
  doc('integracao/conta', { tipo: INTEGRACAO_TIPO.whatsapp }),
];
const plan = (docs: SourceDocument[], decisions?: MigrationDecisions) =>
  planWhatsappMigration('p', [...base, ...docs], decisions);
const written = (result: ReturnType<typeof plan>, path: string) =>
  result.writes.find((w) => w.path === path)?.after;
/**
 * The plan's DECISIONS, independent of how sources/before are represented:
 * what is written, deleted, refused and remapped. The pins below were recorded
 * from the quadratic implementation (before finding #38) and its v1 plan shape
 * (before #36); both changes must leave this byte-identical.
 */
const decisionsOf = (result: ReturnType<typeof plan>) =>
  fingerprint({
    writes: result.writes.map((w) => ({ path: w.path, after: w.after })),
    deletes: result.deletes,
    conflicts: result.conflicts,
    pending: result.pending,
    paths: result.paths,
  });

describe('WhatsApp migration plan', () => {
  it('rejects missing, unproven or different-channel integration types without migrating their chats', () => {
    for (const fields of [
      {},
      { tipo: '6' },
      { tipo: 'whatsapp' },
      { tipo: INTEGRACAO_TIPO.mercadoLivre },
    ]) {
      const result = planWhatsappMigration('p', [
        doc('clientes/c', {}),
        doc('integracao/conta', fields),
        doc('chat/a', conversa()),
      ]);
      expect(result.conflicts[0]?.reason).toContain('tipo WhatsApp');
      expect(result.writes).toEqual([]);
      expect(result.deletes).toEqual([]);
    }
  });
  it('system events advance only the identity clock and cannot extend the customer reply window', () => {
    const result = plan([
      doc('chat/a', conversa()),
      doc('chat/a/mensagem/text', mensagem({ timestamp: T })),
      doc('chat/a/mensagem/system', mensagem({ tipo: 'e', timestamp: T + 1000 })),
    ]);
    expect(result.conflicts).toEqual([]);
    expect(written(result, 'chat/a')).toMatchObject({
      whatsappDestino: { ultimaMensagemEm: T, ultimaIdentificacaoEm: T + 1000 },
      prazo_resposta: T + 86400000,
    });
    const onlyEvent = plan([
      doc('chat/a', conversa()),
      doc('chat/a/mensagem/system', mensagem({ tipo: 'e' })),
    ]);
    expect(written(onlyEvent, 'chat/a')).toMatchObject({
      whatsappDestino: { ultimaMensagemEm: null, ultimaIdentificacaoEm: T },
      prazo_resposta: null,
    });
  });
  it('preserves exact identity equality boundaries', () => {
    expect(fingerprint({ a: 1, b: 'x' })).toBe(fingerprint({ b: 'x', a: 1 }));
    expect(fingerprint({ text: '01' })).not.toBe(fingerprint({ text: '1' }));
    expect(fingerprint({ text: '90,5' })).not.toBe(fingerprint({ text: '90,50' }));
    expect(fingerprint({ value: null })).not.toBe(fingerprint({}));
  });
  it('chooses smallest existing chat, preserves unknown trees and deep links', () => {
    const result = plan([
      doc('chat/z', conversa()),
      doc('chat/a', conversa()),
      doc(
        'chat/z/mensagem/old',
        mensagem({ mid: 'wamid.1', anexoStorage: 'arquivos/file', custom: { keep: 1 } }),
      ),
      doc('chat/z/unknown/doc/nested/child', { opaque: ['x', 2] }),
      doc(
        'chat/a/mensagem/reply',
        mensagem({ context: { mensagemOuterRef: 'documents/chat/z/mensagem/old' } }),
      ),
    ]);
    const id = providerMessageId('conta', 'wamid.1');
    expect(result.conflicts).toEqual([]);
    expect(written(result, `whatsappConversas/${registryId('conta', 'c')}`)?.conversaId).toBe('a');
    expect(written(result, `chat/a/mensagem/${id}`)).toMatchObject({
      anexoStorage: 'arquivos/file',
      custom: { keep: 1 },
    });
    expect(written(result, 'chat/a/unknown/doc/nested/child')).toEqual({ opaque: ['x', 2] });
    expect(written(result, 'chat/a/mensagem/reply')?.context).toEqual({
      mensagemOuterRef: `documents/chat/a/mensagem/${id}`,
    });
    expect(written(result, 'whatsappConversaAliases/z/mensagens/old')).toEqual({
      conversaId: 'a',
      mensagemId: id,
    });
    expect(result.deletes).toContain('chat/z');
    expect(result.deletes).not.toContain('chat/a');
  });
  it('deduplicates same wamid, but keeps equal-looking no-mid messages', () => {
    const result = plan([
      doc('chat/a', conversa()),
      doc('chat/z', conversa()),
      doc('chat/a/mensagem/m', mensagem({ mid: 'wamid.same' })),
      doc('chat/z/mensagem/m', mensagem({ mid: 'wamid.same' })),
      doc('chat/a/mensagem/evento_nova', mensagem({ tipo: 'e', mid: null })),
      doc('chat/z/mensagem/evento_nova', mensagem({ tipo: 'e', mid: null })),
    ]);
    expect(result.conflicts).toEqual([]);
    expect(result.writes.filter((w) => /^chat\/a\/mensagem\//.test(w.path))).toHaveLength(3);
    expect(result.paths['chat/z/mensagem/evento_nova']).toBe(
      `chat/a/mensagem/migrado_${hash('chat/z/mensagem/evento_nova')}`,
    );
  });
  it('does not guess cliente from phone, but accepts bare legacy user links', () => {
    const missing = plan([doc('chat/a', conversa(A, { clienteOuterRef: null }))]);
    expect(missing.pending).toHaveLength(1);
    const linked = planWhatsappMigration('p', [
      doc('integracao/conta', { tipo: INTEGRACAO_TIPO.whatsapp }),
      doc('clientes/c', { userCliente: 'user/u' }),
      doc('chat/a', conversa(A, { clienteOuterRef: null, usarioOuterRef: 'documents/user/u' })),
    ]);
    expect(linked.pending).toEqual([]);
    expect(written(linked, 'chat/a')?.clienteOuterRef).toBe('documents/clientes/c');
    expect(written(linked, 'clientes/c')).toMatchObject({ telefoneGerenciado: true });
    expect(written(linked, 'clientes/c')?.telefone).toBeUndefined();
  });
  it('requires explicit operator state and endpoint decisions, preserving international DDI', () => {
    const docs = [
      doc('chat/a', conversa()),
      doc('chat/z', conversa(B, { estadoConversa: 2 })),
      doc('chat/z/mensagem/m', mensagem({ timestamp: T + 1000 })),
    ];
    expect(plan(docs).conflicts).toHaveLength(2);
    const result = plan(docs, { estado: { a: 'a' }, destino: { a: 'z' } });
    expect(result.conflicts).toEqual([]);
    expect(written(result, 'chat/a')?.whatsappDestino).toMatchObject({
      valor: B,
      ultimaMensagemEm: T + 1000,
    });
    expect(written(result, `whatsappIdentidades/${phoneIdentityId('conta', A)}`)).toMatchObject({
      ativa: true,
    });
    expect(written(result, `whatsappIdentidades/${phoneIdentityId('conta', B)}`)).toMatchObject({
      ativa: true,
      telefoneClienteNoVinculo: A,
    });
  });
  it('never guesses which of two legacy claimants is the cliente', () => {
    const result = plan([
      doc('clientes/x', { userCliente: 'usuarios/u' }),
      doc('clientes/y', { userCliente: 'documents/usuarios/u' }),
      doc('chat/a', conversa(A, { clienteOuterRef: null, usarioOuterRef: 'usuarios/u' })),
    ]);
    expect(result.pending[0]?.reason).toContain('ambíguo');
    expect(result.writes).toHaveLength(0);
  });
  it('keeps the inbound sender identity distinct from the chosen merged destination', () => {
    const result = plan(
      [
        doc('chat/a', conversa(A)),
        doc('chat/z', conversa(B)),
        doc('chat/a/mensagem/from-a', mensagem()),
        doc('chat/z/mensagem/from-b', mensagem()),
        doc('chat/a/mensagem/out', mensagem({ estadoEnvio: 3, mid: 'out' })),
      ],
      { destino: { a: 'z' } },
    );
    expect(result.conflicts).toEqual([]);
    expect(written(result, 'chat/a/mensagem/from-a')?.whatsappIdentidadeId).toBe(
      phoneIdentityId('conta', A),
    );
    expect(written(result, 'chat/a/mensagem/from-b')?.whatsappIdentidadeId).toBe(
      phoneIdentityId('conta', B),
    );
    expect(
      written(result, `chat/a/mensagem/${providerMessageId('conta', 'out')}`)?.whatsappIdentidadeId,
    ).toBeNull();
  });
  it('only creates clients on explicit stable decisions', () => {
    const result = plan([doc('chat/a', conversa(A, { clienteOuterRef: null }))], {
      clientes: { a: { novo: { decisionId: 'approved-1', fields: { nome: 'Ana', telefone: A } } } },
    });
    const id = hash(JSON.stringify(['whatsapp-migration-cliente', 'approved-1']));
    expect(written(result, `clientes/${id}`)?.nome).toBe('Ana');
    expect(written(result, 'chat/a')?.clienteOuterRef).toBe(`documents/clientes/${id}`);
    expect(
      written(result, `whatsappIdentidades/${phoneIdentityId('conta', A)}`)?.confirmadaManualmente,
    ).toBe(true);
  });
  it('same wamid differing content blocks; no numeric/name fold erases edits', () => {
    const result = plan([
      doc('chat/a', conversa()),
      doc('chat/z', conversa()),
      doc('chat/a/mensagem/a', mensagem({ mid: 'same', conteudo: '01' })),
      doc('chat/z/mensagem/b', mensagem({ mid: 'same', conteudo: '1' })),
    ]);
    expect(result.conflicts.some((c) => c.reason.includes('conteudo'))).toBe(true);
  });
  it('unknown subtree conflict blocks and an operator author is preserved', () => {
    const result = plan([
      doc('chat/a', conversa()),
      doc('chat/z', conversa()),
      doc('chat/a/legacy/x', { value: 1 }),
      doc('chat/z/legacy/x', { value: 2 }),
      doc('chat/z/mensagem/out', mensagem({ mid: 'sent', estadoEnvio: 3, user_id: 'operator' })),
    ]);
    expect(result.conflicts.some((c) => c.reason.includes('Subcoleção'))).toBe(true);
    expect(written(result, `chat/a/mensagem/${providerMessageId('conta', 'sent')}`)).toMatchObject({
      user_id: 'operator',
    });
    expect(
      written(result, `chat/a/mensagem/${providerMessageId('conta', 'sent')}`)
        ?.clienteMensagemOuterRef,
    ).toBeUndefined();
  });
  it('ref rewriting touches only exact references, including native reference encoding', () => {
    const paths = { 'chat/a/mensagem/x': 'chat/b/mensagem/y' };
    expect(
      rewriteReferences(
        {
          ref: 'documents/chat/a/mensagem/x',
          text: 'see chat/a/mensagem/x please',
          native: { $whatsappMigrationValue: 'reference', path: 'chat/a/mensagem/x' },
        },
        paths,
      ),
    ).toEqual({
      ref: 'documents/chat/b/mensagem/y',
      text: 'see chat/a/mensagem/x please',
      native: { $whatsappMigrationValue: 'reference', path: 'chat/b/mensagem/y' },
    });
  });
  it('does not auto-send an imported pending outbound', () => {
    const result = plan([
      doc('chat/a', conversa()),
      doc('chat/a/mensagem/p', mensagem({ estadoEnvio: 2 })),
    ]);
    expect(result.conflicts[0]?.reason).toContain('Envio pendente');
  });

  it('linear-time grouping keeps the global inventory order, near-miss chat ids apart', () => {
    const interleaved = planWhatsappMigration('p', [
      ...base,
      doc('chat/b', conversa()),
      doc('chat/a', conversa()),
      doc('chat/ab', conversa(A, { clienteOuterRef: 'documents/clientes/other' })),
      doc('clientes/other', { nome: 'Outro' }),
      doc('chat/b/legacy/x', { value: 2 }),
      doc('chat/a/mensagem/m1', mensagem({ mid: 'wa.1' })),
      doc('chat/b/legacy/y', { value: 20 }),
      doc('chat/a/legacy/x', { value: 1 }),
      doc('chat/ab/legacy/x', { value: 99 }),
      doc('chat/b/mensagem/m2', mensagem({ mid: 'wa.2', timestamp: T + 5 })),
      doc('chat/a/legacy/y', { value: 10 }),
      doc('chat/b/mensagem/m2/reacoes/r1/deep/d1', { emoji: 'x' }),
      doc('chat/b/mensagem/m2/reacoes/r1', { emoji: 'y' }),
    ]);
    expect(decisionsOf(interleaved)).toBe(
      '9371aa0461bf54d454754a53bec494f3b8f829185fbc65ceea9c194b438a88e2',
    );
    // Near miss: chat/ab is a different conversa (another cliente) and its
    // `legacy/x` never joins chat/a's group, even though 'chat/ab' starts with 'chat/a'.
    expect(interleaved.paths['chat/ab/legacy/x']).toBe('chat/ab/legacy/x');
    expect(interleaved.paths['chat/b/legacy/x']).toBe('chat/a/legacy/x');
    // Two-level unknown subcollection under a moved message follows the message.
    const m2 = providerMessageId('conta', 'wa.2');
    expect(interleaved.paths['chat/b/mensagem/m2/reacoes/r1/deep/d1']).toBe(
      `chat/a/mensagem/${m2}/reacoes/r1/deep/d1`,
    );
    expect(written(interleaved, `chat/a/mensagem/${m2}/reacoes/r1/deep/d1`)).toEqual({
      emoji: 'x',
    });

    // Interleaved so that per-conversa concatenation (a's docs, then b's) would
    // report y before x; the global input order reports x first.
    const crossed = plan([
      doc('chat/a', conversa()),
      doc('chat/b', conversa()),
      doc('chat/a/legacy/x', { value: 1 }),
      doc('chat/b/legacy/y', { value: 20 }),
      doc('chat/b/legacy/x', { value: 2 }),
      doc('chat/a/legacy/y', { value: 10 }),
    ]);
    expect(crossed.conflicts.map((c) => c.path)).toEqual(['chat/a/legacy/x', 'chat/a/legacy/y']);
    expect(decisionsOf(crossed)).toBe(
      'fa6becc564577732a4f4bc67a10b33553d63451266b2d743484cdb29d6abe711',
    );
  });
  it('indexes legacy userCliente claimants once, keeping clientes order and near misses apart', () => {
    const result = planWhatsappMigration('p', [
      doc('integracao/conta', { tipo: INTEGRACAO_TIPO.whatsapp }),
      doc('clientes/y', { userCliente: 'documents/usuarios/u' }),
      doc('clientes/x', { userCliente: 'usuarios/u' }),
      doc('clientes/w', { userCliente: 'user/u' }),
      doc('clientes/v', { userCliente: 'usuarios/u2' }),
      doc('chat/a', conversa(A, { clienteOuterRef: null, usarioOuterRef: 'usuarios/u' })),
      doc('chat/b', conversa(A, { clienteOuterRef: null, usarioOuterRef: 'usuarios/u2' })),
    ]);
    // 'u2' is a near miss of 'u': it resolves alone to clientes/v, never joins the claim on u.
    expect(result.pending).toEqual([
      { path: 'chat/a', reason: 'Vínculo legado ambíguo: clientes/y, clientes/x, clientes/w' },
    ]);
    expect(written(result, 'chat/b')?.clienteOuterRef).toBe('documents/clientes/v');
    expect(decisionsOf(result)).toBe(
      '02d645ccbd5a14f1977d1b800ecd68305ecb37f1d5d72d5eb13829e317aa1218',
    );
  });
  // The ceiling lives in the fold, so it is pinned on the fold: a 500k-element
  // array (past Math.max(...xs)'s ~120k spread limit) costs milliseconds here,
  // where a 200k-document plan took >60 s on the CI runner.
  it('maxOf / minOf have no spread-argument ceiling', () => {
    const xs = Array.from({ length: 500_000 }, (_, i) => T + ((i * 7919) % 500_000));
    expect(maxOf(xs)).toBe(T + 499_999);
    expect(minOf(xs)).toBe(T);
    // Near-miss: NaN still propagates, exactly as it did through the spread.
    expect(maxOf([1, Number.NaN, 3])).toBeNaN();
  });
  it('ultimaMensagemEm is the max over all of an endpoint’s inbound messages', () => {
    const messages = Array.from({ length: 2_000 }, (_, i) =>
      doc(
        `chat/a/mensagem/m${String(i).padStart(6, '0')}`,
        mensagem({ timestamp: T + ((i * 7) % 2_000) }),
      ),
    );
    const result = plan([doc('chat/a', conversa()), ...messages]);
    expect(written(result, 'chat/a')?.whatsappDestino).toMatchObject({
      ultimaMensagemEm: T + 1_999,
    });
  });

  it('keeps sources and before as fingerprints of exactly the inventoried data', () => {
    const chatA = conversa();
    const docs = [doc('chat/a', chatA), doc('chat/a/mensagem/x', mensagem({ mid: 'wa.x' }))];
    const result = plan(docs);
    expect(result.version).toBe(2);
    expect(result.sources).toEqual(
      [...base, ...docs].map((d) => ({ path: d.path, fingerprint: fingerprint(d.data) })),
    );
    const rewrite = result.writes.find((w) => w.path === 'chat/a')!;
    expect(rewrite.before).toBe(fingerprint(chatA));
    // Near miss: '01' vs '1' must hash apart, or a drifted source would pass.
    expect(fingerprint({ ...chatA, nome: '01' })).not.toBe(fingerprint({ ...chatA, nome: '1' }));
    const create = result.writes.find((w) => w.path.startsWith('whatsappMensagens/'))!;
    expect(create.before).toBeNull();
  });
  it('the streamed fingerprint equals fingerprint() at every split depth', () => {
    const tricky = {
      z: [1, -0.5, 1e21, 'ü€😀', '"quoted"\\', null, true, { b: [], a: {} }],
      a: { $whatsappMigrationValue: 'escaped-map', entries: [['$whatsappMigrationValue', 'x']] },
      n: { $whatsappMigrationValue: 'number', value: 'NaN' },
      empty: [],
      nested: { deep: { deeper: [{ k: 'v' }] } },
    };
    const realPlan = plan([
      doc('chat/a', conversa()),
      doc('chat/z', conversa(B)),
      doc('chat/z/mensagem/m', mensagem({ mid: 'wa.m' })),
    ]);
    for (const value of [tricky, realPlan, [], {}, 'x', 1, null]) {
      for (const depth of [0, 1, 2, 3, 6]) {
        expect([...stableJsonParts(value, depth)].join('')).toBe(stableJson(value));
        expect(fingerprintStreamed(value, depth)).toBe(fingerprint(value));
      }
    }
    // Near miss: one character apart, different digest.
    expect(fingerprintStreamed({ ...tricky, empty: [0] })).not.toBe(fingerprint(tricky));
    // An unencodable value is refused by the streamed form as well.
    expect(() => [...stableJsonParts({ a: [undefined] })]).toThrow('não codificado');
  });

  it('a fresh inventory after migration is a no-op and preserves per-phone history', () => {
    const original = [
      ...base,
      doc('chat/a', conversa()),
      doc('chat/z', conversa(B)),
      doc('chat/a/mensagem/one', mensagem({ mid: 'wa.a', timestamp: T + 5000 })),
      doc('chat/z/mensagem/two', mensagem({ mid: 'wa.b', timestamp: T + 1000 })),
    ];
    const first = planWhatsappMigration('p', original, { destino: { a: 'z' } });
    expect(first.conflicts).toEqual([]);
    const stored = new Map(original.map((d) => [d.path, d.data]));
    for (const write of first.writes) stored.set(write.path, write.after);
    for (const path of first.deletes) stored.delete(path);
    const second = planWhatsappMigration(
      'p',
      [...stored].map(([path, data]) => ({ path, data })),
    );
    expect(second.conflicts).toEqual([]);
    expect(second.writes).toEqual([]);
    expect(second.deletes).toEqual([]);
    expect(stored.get('chat/a')?.whatsappDestino).toMatchObject({
      valor: B,
      ultimaMensagemEm: T + 1000,
    });
    expect(
      stored.get(`chat/a/mensagem/${providerMessageId('conta', 'wa.a')}`)?.whatsappDestino,
    ).toMatchObject({ valor: A });
  });
});
