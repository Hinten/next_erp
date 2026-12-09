import { describe, expect, it } from 'vitest';
import { ESTADO_ENVIO, INTEGRACAO_TIPO } from '@delfrance/schemas';
import { countRules, REGRA, type RuleOptions } from './regras';
import {
  planWhatsappMigration,
  providerMessageId,
  type MigrationDecisions,
  type Raw,
  type SourceDocument,
} from './transform';

/** Every rule is tested on both sides: a case it decides, and a near miss it must not. */
const A = '5511999998888';
const T = 1_780_000_000_000;
const CPF = '52998224725';
const doc = (path: string, data: Raw): SourceDocument => ({ path, data });
const conversa = (extra: Raw = {}): Raw => ({
  origem: 'whatsapp',
  integracaoOuterRef: 'documents/integracao/conta',
  clienteOuterRef: 'documents/clientes/c',
  sender_id: `5511888888888_${A}`,
  estadoConversa: 0,
  data_cadastro: T,
  ultima_modificacao: T,
  ...extra,
});
const mensagem = (extra: Raw = {}): Raw => ({
  tipo: 'c',
  estadoEnvio: 7,
  conteudo: 'oi',
  timestamp: T,
  data_cadastro: T,
  ...extra,
});
const base = [
  doc('clientes/c', { nome: 'Cliente', telefone: A }),
  doc('integracao/conta', { tipo: INTEGRACAO_TIPO.whatsapp }),
];
const plan = (docs: SourceDocument[], decisions?: MigrationDecisions, options?: RuleOptions) =>
  planWhatsappMigration('p', [...base, ...docs], decisions, options);
const after = (result: ReturnType<typeof plan>, path: string) =>
  result.writes.find((w) => w.path === path)?.after;
const SAME = `chat/a/mensagem/${providerMessageId('conta', 'wa.same')}`;
/** The same wamid stored once in each of two conversas of one cliente. */
/** Two copies given whole, so a test can leave a field out (absent, not undefined). */
const pairOf = (first: Raw, second: Raw) =>
  plan([
    doc('chat/a', conversa()),
    doc('chat/z', conversa()),
    doc('chat/a/mensagem/1', { mid: 'wa.same', ...first }),
    doc('chat/z/mensagem/2', { mid: 'wa.same', ...second }),
  ]);
const omit = (data: Raw, key: string): Raw =>
  Object.fromEntries(Object.entries(data).filter(([k]) => k !== key));
const twice = (first: Raw, second: Raw, decisions?: MigrationDecisions) =>
  plan(
    [
      doc('chat/a', conversa()),
      doc('chat/z', conversa()),
      doc('chat/a/mensagem/1', mensagem({ mid: 'wa.same', ...first })),
      doc('chat/z/mensagem/2', mensagem({ mid: 'wa.same', ...second })),
    ],
    decisions,
  );

describe('rule 1: an old message never sent becomes a failed one', () => {
  const one = (extra: Raw) =>
    plan([doc('chat/a', conversa()), doc('chat/a/mensagem/p', mensagem(extra))]);

  it.each([ESTADO_ENVIO.salva, ESTADO_ENVIO.enviando])('estadoEnvio %i without mid', (estado) => {
    const result = one({ estadoEnvio: estado });
    expect(result.conflicts).toEqual([]);
    expect(after(result, 'chat/a/mensagem/p')).toMatchObject({
      estadoEnvio: ESTADO_ENVIO.erro,
      error: expect.stringContaining('nunca foi enviada'),
      conteudo: 'oi',
    });
    expect(countRules(result.rules)[REGRA.envioPendente]).toBe(1);
  });
  it('keeps an error text the message already had', () => {
    expect(after(one({ estadoEnvio: 1, error: 'sem sinal' }), 'chat/a/mensagem/p')?.error).toBe(
      'sem sinal',
    );
  });
  it.each([
    ['delivered without mid', { estadoEnvio: 3 }],
    ['received', { estadoEnvio: 7 }],
  ])('leaves %s alone', (_name, extra) => {
    const result = one(extra);
    expect(after(result, 'chat/a/mensagem/p')?.estadoEnvio).toBe(extra.estadoEnvio);
    expect(result.rules).toEqual([]);
  });
  it('leaves a message that has a mid alone: Meta did accept it', () => {
    const result = one({ estadoEnvio: 2, mid: 'wa.same' });
    expect(after(result, SAME)?.estadoEnvio).toBe(2);
    expect(result.rules).toEqual([]);
  });
});

describe('rule 2: same mid, only dates or midGroup differ', () => {
  it('keeps one copy with the earliest dates and the earliest copy’s midGroup', () => {
    const result = twice(
      { timestamp: T + 9000, data_cadastro: T + 9000, midGroup: 'late' },
      { timestamp: T + 1000, data_cadastro: T + 1000, midGroup: 'early' },
    );
    expect(result.conflicts).toEqual([]);
    expect(after(result, SAME)).toMatchObject({
      timestamp: T + 1000,
      data_cadastro: T + 1000,
      midGroup: 'early',
      conteudo: 'oi',
    });
    expect(result.rules).toEqual([
      { rule: REGRA.mesmoMidDatas, path: SAME, detail: 'chat/z/mensagem/2' },
    ]);
    expect(result.deletes).toEqual(['chat/a/mensagem/1', 'chat/z', 'chat/z/mensagem/2']);
  });
  it('compares instants, not digits: a microsecond date can be the earliest', () => {
    const result = twice({ timestamp: T + 5 }, { timestamp: T * 1000 });
    expect(after(result, SAME)?.timestamp).toBe(T * 1000);
  });
  it('takes a later copy’s midGroup when the earliest has none', () => {
    const result = twice({ timestamp: T + 5, midGroup: 'g' }, { midGroup: null });
    expect(after(result, SAME)).toMatchObject({ timestamp: T, midGroup: 'g' });
  });
  it('resolves seven copies as one message and one rule record', () => {
    const result = plan([
      doc('chat/a', conversa()),
      ...Array.from({ length: 7 }, (_, i) =>
        doc(`chat/a/mensagem/${i}`, mensagem({ mid: 'wa.same', timestamp: T + 100 - i })),
      ),
    ]);
    expect(result.conflicts).toEqual([]);
    expect(after(result, SAME)?.timestamp).toBe(T + 94);
    expect(result.rules).toHaveLength(1);
  });
  it.each<[string, Raw, Raw]>([
    ['text', { conteudo: '01' }, { conteudo: '1', timestamp: T + 1 }],
    ['an attachment only one copy has', {}, { image: { image: 'a/1' }, timestamp: T + 1 }],
  ])('never decides a message whose content differs: %s', (_name, first, second) => {
    const { rules } = twice(first, second);
    expect(rules.map((r) => r.rule)).toEqual([REGRA.mesmoMidConteudo]);
  });
  it.each<[string, Raw, Raw]>([
    ['author', { user_id: 'x' }, { user_id: 'y' }],
    ['an unknown field', { custom: '01' }, { custom: '1' }],
    ['the quoted message', { context: { forwarded: true } }, { context: { forwarded: false } }],
  ])('still blocks on %s, dates and all', (_name, first, second) => {
    const result = twice(first, { ...second, timestamp: T + 1 });
    expect(result.conflicts.map((c) => c.reason)).toEqual(
      expect.arrayContaining([
        `Mesmo mid, conteúdo divergente: ${Object.keys(first)[0]}`,
        'Mesmo mid, conteúdo divergente: timestamp',
      ]),
    );
    expect(result.rules).toEqual([]);
  });
  it('still blocks on an unreadable date and on delivery states no clock orders', () => {
    expect(twice({ timestamp: 'ontem' }, {}).conflicts).toHaveLength(1);
    expect(twice({ estadoEnvio: 3 }, { estadoEnvio: 4, timestamp: T + 1 }).conflicts).toEqual([
      { path: SAME, reason: expect.stringContaining('estado de entrega') },
    ]);
  });
});

describe('rule 3: same mid, different content', () => {
  it('keeps the newest copy whole, mixing nothing from the other', () => {
    const result = twice(
      { conteudo: 'velha', image: { image: 'arquivos/1' } },
      { conteudo: 'nova', timestamp: T + 1 },
    );
    expect(result.conflicts).toEqual([]);
    expect(after(result, SAME)).toMatchObject({ conteudo: 'nova', timestamp: T + 1 });
    expect(after(result, SAME)).not.toHaveProperty('image');
    expect(result.rules).toEqual([
      { rule: REGRA.mesmoMidConteudo, path: SAME, detail: 'chat/z/mensagem/2' },
    ]);
  });
  it('falls back to the last provider update when the dates are the same', () => {
    const result = twice(
      { conteudo: 'a', lastExternalUpdateDateTime: T + 1 },
      { conteudo: 'b', lastExternalUpdateDateTime: T + 2 },
    );
    expect(after(result, SAME)?.conteudo).toBe('b');
  });
  it('with no clock, never prefers an empty copy over an attachment or text', () => {
    const empty = { conteudo: '', anexoStorage: null, tipo: 'c', midGroup: 'x' };
    const full = { conteudo: null, anexoStorage: 'documents/arquivos/1', tipo: 'f', midGroup: 'y' };
    for (const result of [twice(empty, full), twice(full, empty)]) {
      expect(result.conflicts).toEqual([]);
      expect(after(result, SAME)).toMatchObject(full);
    }
  });
  it('with no clock and nothing to lose, keeps the first copy by path', () => {
    expect(after(twice({ conteudo: 'a' }, { conteudo: 'b' }), SAME)?.conteudo).toBe('a');
  });
  it('an absent body field is a difference even when nothing else differs', () => {
    // Same clocks, one text-only copy and one attachment-only copy: never mixed.
    const mixed = pairOf(
      mensagem({ conteudo: 'só texto' }),
      omit(mensagem({ image: { image: 'a/1' } }), 'conteudo'),
    );
    expect(mixed.conflicts).toEqual([
      { path: SAME, reason: expect.stringContaining('só tem texto') },
    ]);
    expect(after(mixed, SAME)).not.toMatchObject({ conteudo: 'só texto', image: { image: 'a/1' } });
    // Only the provider clock differs: the newer copy wins whole, attachment or not.
    const newer = twice(
      { image: { image: 'a/1' }, lastExternalUpdateDateTime: T + 1 },
      { lastExternalUpdateDateTime: T + 2 },
    );
    expect(newer.conflicts).toEqual([]);
    expect(after(newer, SAME)).not.toHaveProperty('image');
    expect(newer.rules.map((r) => r.detail)).toEqual(['chat/z/mensagem/2']);
  });
  it('fields outside the body still combine when only one copy has them', () => {
    const result = twice({ referral: { source: 'ad' } }, {});
    expect(result.conflicts).toEqual([]);
    expect(result.rules).toEqual([]);
    expect(after(result, SAME)).toMatchObject({ referral: { source: 'ad' }, conteudo: 'oi' });
  });
  it('on a full tie, prefers the copy with more body fields over the first path', () => {
    const result = pairOf(omit(mensagem(), 'tipo'), mensagem());
    expect(result.conflicts).toEqual([]);
    expect(after(result, SAME)).toMatchObject({ tipo: 'c', conteudo: 'oi' });
    expect(result.rules.map((r) => r.detail)).toEqual(['chat/z/mensagem/2']);
  });
  it('still blocks when either choice would lose something', () => {
    const result = twice(
      { conteudo: 'só texto', anexoStorage: null },
      { conteudo: null, anexoStorage: 'documents/arquivos/1' },
    );
    expect(result.conflicts).not.toEqual([]);
    expect(result.conflicts.every((c) => c.path === SAME)).toBe(true);
    expect(result.rules).toEqual([]);
  });
  it('an explicit document decision wins and leaves no rule record', () => {
    const planned = after(twice({ conteudo: 'a' }, { conteudo: 'b' }), SAME)!;
    const result = twice(
      { conteudo: 'a' },
      { conteudo: 'b' },
      { documentos: { [SAME]: { ...planned, conteudo: 'revisado' } } },
    );
    expect(after(result, SAME)?.conteudo).toBe('revisado');
    expect(result.rules).toEqual([]);
  });
});

describe('rules 4 and 5: two conversas of one cliente', () => {
  const pair = (a: Raw, z: Raw, decisions?: MigrationDecisions) =>
    plan([doc('chat/a', conversa(a)), doc('chat/z', conversa(z))], decisions);

  it('takes the whole operator state from the newest conversa', () => {
    const result = pair(
      { estadoConversa: 0, usuarios: ['x'], cor_etiqueta: 1 },
      { estadoConversa: 2, usuarios: ['y'], ultima_modificacao: T + 1 },
    );
    expect(result.conflicts).toEqual([]);
    expect(after(result, 'chat/a')).toMatchObject({ estadoConversa: 2, usuarios: ['y'] });
    expect(after(result, 'chat/a')?.cor_etiqueta ?? null).toBeNull();
    expect(result.rules).toEqual([{ rule: REGRA.estado, path: 'chat/a', detail: 'chat/z' }]);
  });
  it('reads microseconds as the instant they are', () => {
    const result = pair(
      { estadoConversa: 0, ultima_modificacao: T * 1000 },
      { estadoConversa: 2, ultima_modificacao: T + 1 },
    );
    expect(after(result, 'chat/a')?.estadoConversa).toBe(2);
  });
  it('an explicit estado decision wins over the newest', () => {
    const result = pair(
      { estadoConversa: 0 },
      { estadoConversa: 2, ultima_modificacao: T + 1 },
      { estado: { a: 'a' } },
    );
    expect(after(result, 'chat/a')?.estadoConversa).toBe(0);
    expect(result.rules).toEqual([]);
  });
  it('still blocks when no conversa carries a date', () => {
    const dateless = { ultima_modificacao: null, data_cadastro: null };
    const result = pair({ ...dateless }, { ...dateless, estadoConversa: 2 });
    expect(result.conflicts.map((c) => c.reason)).toEqual([
      'Estados operacionais divergentes; selecionar estado[canonicalId]',
    ]);
  });
  it.each([
    ['recebido_fora_atendimento', REGRA.foraAtendimento, null],
    ['recebido_fora_atendimento', REGRA.foraAtendimento, T + 49],
    ['recebido_durante_atendimento', REGRA.duranteAtendimento, null],
    ['recebido_durante_atendimento', REGRA.duranteAtendimento, T + 49],
  ] as const)('keeps the latest %s auto-reply, not %s', (field, rule, older) => {
    // The newest conversa is the one holding the older value.
    const result = pair({ [field]: T + 50 }, { [field]: older, ultima_modificacao: T + 1 });
    expect(result.conflicts).toEqual([]);
    expect(after(result, 'chat/a')?.[field]).toBe(T + 50);
    expect(result.rules).toEqual([{ rule, path: 'chat/a', detail: 'chat/a' }]);
  });
  it('resolves both auto-reply fields independently, one rule record each', () => {
    const result = pair(
      { recebido_fora_atendimento: T + 50, recebido_durante_atendimento: T + 1 },
      { recebido_fora_atendimento: T + 2, recebido_durante_atendimento: T + 60 },
    );
    expect(result.conflicts).toEqual([]);
    expect(after(result, 'chat/a')).toMatchObject({
      recebido_fora_atendimento: T + 50,
      recebido_durante_atendimento: T + 60,
    });
    expect(countRules(result.rules)).toMatchObject({
      [REGRA.foraAtendimento]: 1,
      [REGRA.duranteAtendimento]: 1,
    });
  });
  it.each([
    ['an unreadable out-of-hours date', 'recebido_fora_atendimento', T, 'ontem'],
    ['an unreadable in-hours date', 'recebido_durante_atendimento', T, 'ontem'],
    ['a similar field outside the rule', 'recebido_atendimento', T, T + 1],
    ['an unknown field', 'custom', '01', '1'],
  ])('still blocks on %s', (_name, field, a, z) => {
    expect(pair({ [field]: a }, { [field]: z }).conflicts).toEqual([
      { path: 'chat/a', reason: `Campo não combinável: ${field}` },
    ]);
  });
});

describe('rule 6: a contact claimed by several clientes', () => {
  const claimed = (x: Raw, y: Raw, decisions?: MigrationDecisions, extra: SourceDocument[] = []) =>
    plan(
      [
        doc('clientes/x', { userCliente: 'usuarios/u', ...x }),
        doc('clientes/y', { userCliente: 'documents/usuarios/u', ...y }),
        doc('chat/a', conversa({ clienteOuterRef: null, usarioOuterRef: 'usuarios/u' })),
        ...extra,
      ],
      decisions,
    );
  it.each<[string, Raw, Raw, string]>([
    [
      'the one with a CPF, even if older',
      { cpf_cnpj: CPF, timestamp: T },
      { timestamp: T + 1 },
      'x',
    ],
    ['the newest when none has a CPF', { timestamp: T }, { timestamp: T + 1 }, 'y'],
    [
      'the newest when both have a CPF',
      { cpf_cnpj: CPF, timestamp: T },
      { cpf_cnpj: CPF, timestamp: T + 1 },
      'y',
    ],
    ['a real CPF over a filler one', { cpf_cnpj: '00000000000' }, { cpf_cnpj: CPF }, 'y'],
    ['a dated cliente over an undated one', {}, { timestamp: T }, 'y'],
    [
      'the creation date, not the backfilled ultimaModificacao',
      { timestamp: T, ultimaModificacao: T + 99 },
      { timestamp: T + 1, ultimaModificacao: T },
      'y',
    ],
    ['the smallest id on a full tie', {}, {}, 'x'],
  ])('chooses %s', (_name, x, y, winner) => {
    const result = claimed(x, y);
    expect(result.pending).toEqual([]);
    expect(after(result, 'chat/a')?.clienteOuterRef).toBe(`documents/clientes/${winner}`);
    expect(result.rules).toEqual([
      { rule: REGRA.clienteAmbiguo, path: 'chat/a', detail: `clientes/${winner}` },
    ]);
    const identity = result.writes.find((w) => w.path.startsWith('whatsappIdentidades/'))!;
    expect(identity.after.confirmadaManualmente).toBe(false);
  });
  it('an explicit cliente decision wins', () => {
    const result = claimed({ cpf_cnpj: CPF }, {}, { clientes: { a: { clienteId: 'y' } } });
    expect(after(result, 'chat/a')?.clienteOuterRef).toBe('documents/clientes/y');
    expect(result.rules).toEqual([]);
  });
  it('still blocks when the same phone then belongs to two clientes', () => {
    const result = claimed({ cpf_cnpj: CPF }, {}, undefined, [doc('chat/b', conversa())]);
    expect(result.conflicts.map((c) => c.reason)).toContain(
      'Telefone reivindicado por clientes diferentes',
    );
  });
});

describe('rule 7: a conversa with no cliente', () => {
  const orphan = (id: string) => doc(`chat/${id}`, conversa({ clienteOuterRef: null }));
  const docs = [
    orphan('n1'),
    orphan('n2'),
    doc('chat/n1/mensagem/m', mensagem()),
    doc('chat/n1/resumo/r', { inquiry: 'x' }),
    doc('chat/n10', conversa()),
    doc('chat/n10/mensagem/m', mensagem()),
  ];

  it('stays pending without the flag, and deletes nothing', () => {
    const result = plan(docs);
    expect(result.pending.map((p) => p.path)).toEqual(['chat/n1', 'chat/n2']);
    expect(result.deletes).toEqual([]);
  });
  it('deletes it with its messages and resumo when within the maximum', () => {
    const result = plan(docs, undefined, { maxSemCliente: 2 });
    expect(result.pending).toEqual([]);
    expect(result.conflicts).toEqual([]);
    // chat/n10 is a near miss of chat/n1 and keeps everything.
    expect([...result.deletes].sort()).toEqual([
      'chat/n1',
      'chat/n1/mensagem/m',
      'chat/n1/resumo/r',
      'chat/n2',
    ]);
    expect(countRules(result.rules)).toMatchObject({
      [REGRA.semCliente]: 2,
      [REGRA.semClienteMensagem]: 1,
      [REGRA.semClienteResumo]: 1,
    });
  });
  it.each([1, 0])('refuses the whole plan above the maximum (%i)', (maxSemCliente) => {
    const result = plan(docs, undefined, { maxSemCliente });
    expect(result.deletes).toEqual([]);
    expect(result.pending).toHaveLength(2);
    expect(result.conflicts).toEqual([
      { path: 'chat', reason: expect.stringContaining('2 conversas sem cliente') },
    ]);
  });
  it('a decided conversa neither counts nor goes', () => {
    const result = plan(
      docs,
      { clientes: { n1: { clienteId: 'c' }, n2: { clienteId: 'c' } } },
      { maxSemCliente: 0 },
    );
    expect(result.conflicts).toEqual([]);
    expect(result.rules).toEqual([]);
  });
  it('never takes a conversa whose cliente ref points to a missing cliente', () => {
    const lost = doc('chat/lost', conversa({ clienteOuterRef: 'clientes/gone' }));
    const result = plan([lost], undefined, { maxSemCliente: 5 });
    expect(result.deletes).toEqual([]);
    expect(result.conflicts).toEqual([{ path: 'chat/lost', reason: 'Cliente inexistente: gone' }]);
  });
  it.each([
    ['an unknown subcollection', doc('chat/n1/notas/x', {}), 'chat/n1/notas/x'],
    [
      'a document below a message',
      doc('chat/n1/mensagem/m/reacoes/r', {}),
      'chat/n1/mensagem/m/reacoes/r',
    ],
    [
      'another conversa quoting its message',
      doc(
        'chat/n10/mensagem/q',
        mensagem({ context: { mensagemOuterRef: 'documents/chat/n1/mensagem/m' } }),
      ),
      'chat/n10/mensagem/q',
    ],
  ])('blocks on %s', (_name, extra, path) => {
    const result = plan([...docs, extra], undefined, { maxSemCliente: 2 });
    expect(result.conflicts.map((c) => c.path)).toContain(path);
  });
});
