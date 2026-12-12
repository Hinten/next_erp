import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  avaliarAplicacao,
  avaliarCenso,
  avaliarCensoPagamentoMicros,
  avaliarCmun,
  avaliarConvergencia,
  avaliarFuncoesImplantadas,
  avaliarGhostKeysGuarda,
  avaliarHistoricoEstoqueV2,
  avaliarIntFreteMl,
  avaliarIntegracaoNome,
  avaliarLeitura,
  avaliarPedidoPagoBase,
  avaliarPedidoPagoComparado,
  avaliarSonda,
  avaliarWhatsappInventario,
  avaliarWhatsappVerificacao,
  campoGhostKeyEsperado,
  contarJsonl,
  erroTransitorio,
  lerCaminhoJsonl,
  lerGate,
  lerIntFreteMl,
  lerRelatorioHistoricoV2,
  lerLinhaDone,
  lerNeverCovered,
  lerVaziasDaSonda,
  VAR_NEVER_COVERED,
  VAR_WHATSAPP_MANIFESTO,
} from './guardas';
import type { Saida } from './tipos';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const REPO = join(SRC, '..', '..', '..');
const fonte = (rel: string): string => readFileSync(join(SRC, rel), 'utf8');
const fonteRepo = (rel: string): string => readFileSync(join(REPO, rel), 'utf8');

const tmp = mkdtempSync(join(tmpdir(), 'cutover-guardas-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function saida(texto: string, codigo: number | null = 0, logJsonl: string | null = null): Saida {
  return { codigo, texto, logJsonl, duracaoMs: 1, estourouTempo: false };
}

function jsonl(nome: string, linhas: object[]): string {
  const caminho = join(tmp, nome);
  writeFileSync(caminho, linhas.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  return caminho;
}

/**
 * Each guard reads a line a script prints. These pins fail when the PRODUCER
 * rewords its line, instead of the guard silently never matching again.
 */
describe('the producers still print what the guards read', () => {
  it('runner: first line and done line', () => {
    const runner = fonte('runner.ts');
    expect(runner).toContain('mode=${mode} → ${logPath}');
    expect(runner).toContain(
      '] done: scanned ${summary.docsScanned} docs, ${summary.docsChanged} with changes ',
    );
  });
  it('anchor censuses: GATE lines', () => {
    expect(fonte('2026-11-li-integracoes-com-produto/transform.ts')).toContain(
      '`GATE li: ausente=${gate.ausente} campo-invalido=${gate.campoInvalido} `',
    );
    expect(fonte('2026-12-shopee-integracoes-com-produto/transform.ts')).toContain(
      '`GATE shopee: NAO-AVALIADO ${motivo}',
    );
    expect(fonte('2026-12-amazon-integracoes-com-produto/transform.ts')).toContain(
      '`GATE amazon: ausente=${ausente} campo-invalido=${campoInvalido} `',
    );
  });
  it('pedido-pagamento-micros: STOP and OK lines', () => {
    const shape = fonte('2026-06-pedido-pagamento-micros/shapeReport.ts');
    expect(shape).toContain(
      'STOP: ${bloqueia} value(s) in \\`timestamp-ou-outro\\` / \\`zona-morta\\`',
    );
    expect(shape).toContain('OK — every stored value is classifiable');
  });
  it('integracao-nome: both gate lines', () => {
    const p = fonte('2026-12-integracao-nome-audit/predicate.ts');
    expect(p).toContain('(Loja Integrada) sem campo nome: ${');
    expect(p).toContain('(Amazon) sem campo nome: ${');
  });
  it('ml-pedido-pago audit: the per-kind line', () => {
    const a = fonte('2026-08-ml-pedido-pago-audit/audit.ts');
    expect(a).toContain('avisar(`por kind: ');
    expect(a).toContain('console.log(`[ml-pedido-pago-audit] ${mensagem}`)');
  });
  it('whatsapp: manifest line and verify JSON key order', () => {
    const w = fonte('2026-09-whatsapp-contato-cliente/migrate.ts');
    expect(w).toContain('console.log(`Manifesto: ${manifestPath}`)');
    expect(w).toMatch(/verified: true,\s*finalized: args\.finalize,/);
    expect(w).toMatch(
      /scanned: plan\.sources\.length,\s*writes: plan\.writes\.length,\s*deletes: plan\.deletes\.length,\s*pending: plan\.pending\.length,\s*conflicts: plan\.conflicts\.length,/,
    );
  });
  it('int_frete: the refusal message', () => {
    expect(fonte('intFreteAdocao/plano.ts')).toContain(
      '`⛔ STOP — --apply recusado antes de qualquer escrita',
    );
  });
  it('historico-estoque-v2: the report lines', () => {
    const h = fonte('2026-08-historico-estoque-v2/migrate.ts');
    expect(h).toContain(
      '`[historico-estoque-v2] REPORT — ${docsScanned} linha(s) de historicoEstoque`',
    );
    expect(h).toContain('`  ${k.padEnd(24)} ${String(n).padStart(8)}`');
    expect(h).toContain('`  motivos de "${titulo}":`');
    expect(h).toContain('`    ${String(n).padStart(8)}  ${motivo}`');
  });
  it('ghost keys: the change field', () => {
    expect(fonte('2026-08-ml-precos-ghost-keys/migrate.ts')).toContain('`precos.${key}`');
  });
  it('mercado-livre backfill:int-frete: the done line', () => {
    expect(fonteRepo('apps/mercado-livre/scripts/backfill-int-frete.ts')).toContain(
      "`[backfill:int-frete] done: ${contas} contas Mercado Livre — ${resumo || 'nenhuma'}. `",
    );
  });
  it('cmun import: the target line', () => {
    expect(fonteRepo('tools/cmun-table/src/import.ts')).toContain(
      '`[cmun-import] alvo: ${noAlvo} doc(s) em CMUN, ${estrangeiros.length} fora de cmunDocId`',
    );
  });
  it('key-walk probe: the EMPTY and PLAN LOST lines and its exit codes', () => {
    const sonda = fonteRepo('tools/migrations/scripts/check-key-walks.mjs');
    expect(sonda).toContain('`EMPTY ${rotulo}: ');
    expect(sonda).toContain('`FAIL  ${rotulo} ${nome}: PLAN LOST — ${');
    expect(sonda).toContain('process.exit(2)');
  });
});

describe('line readers', () => {
  it('reads the done line', () => {
    expect(
      lerLinhaDone(
        '[x] done: scanned 10 docs, 3 with changes (4 field changes, 2 skipped, 3 writes). APPLIED.',
      ),
    ).toEqual({ scanned: 10, comMudancas: 3, camposMudados: 4, pulados: 2, escritas: 3 });
    expect(lerLinhaDone('[x] aborted')).toBeNull();
  });
  it('reads the JSONL path, Windows paths included', () => {
    expect(
      lerCaminhoJsonl('[x] project=p mode=DRY-RUN → C:\\a b\\out\\x-dryrun.jsonl\r\nmais'),
    ).toBe('C:\\a b\\out\\x-dryrun.jsonl');
    expect(lerCaminhoJsonl('nada aqui')).toBeNull();
  });
  it('reads the LAST gate line of a channel, ignoring the "deve ler" hint', () => {
    const texto = [
      'GATE li: ausente=5 campo-invalido=0 x => BLOQUEIA',
      'o GATE li deve ler 0 0.',
      'GATE li: ausente=0 campo-invalido=0 produtos=9 => PASSA',
    ].join('\n');
    expect(lerGate(texto, 'li')).toEqual({
      tipo: 'avaliado',
      ausente: 0,
      campoInvalido: 0,
      passa: true,
    });
    expect(lerGate('GATE shopee: NAO-AVALIADO sem-contas contas-shopee=0', 'shopee')).toEqual({
      tipo: 'nao-avaliado',
      motivo: 'sem-contas contas-shopee=0',
    });
    expect(lerGate(texto, 'shopee')).toBeNull();
  });
  it('never-covered: absent from a present line means 0; no line means unknown', () => {
    expect(lerNeverCovered('[a] por kind: never-covered=3, refunded-after-pago=1')).toBe(3);
    expect(lerNeverCovered('[a] por kind: refunded-after-pago=1')).toBe(0);
    expect(lerNeverCovered('[a] por kind: nenhum')).toBe(0);
    expect(lerNeverCovered('sem linha')).toBeNull();
  });
  it('ML int_frete: action counts; "nenhuma" is an empty record', () => {
    expect(
      lerIntFreteMl(
        '[backfill:int-frete] done: 2 contas Mercado Livre — criado=1 inalterado=1. APPLIED.',
      ),
    ).toEqual({
      criado: 1,
      inalterado: 1,
    });
    expect(
      lerIntFreteMl('[backfill:int-frete] done: 0 contas Mercado Livre — nenhuma. DRY-RUN — x'),
    ).toEqual({});
  });
  it('probe: empty collections and groups', () => {
    expect(
      lerVaziasDaSonda(
        'EMPTY collection(a): no rows\nEMPTY collectionGroup(b): no rows\nPASS  collection(c)',
      ),
    ).toEqual(['a', 'b']);
  });
  it('transient errors, and a near-miss that is not one', () => {
    expect(erroTransitorio('Error: 14 UNAVAILABLE: No connection established')).toBe(true);
    expect(erroTransitorio('read ECONNRESET')).toBe(true);
    expect(erroTransitorio('FAILED_PRECONDITION: the stored version changed')).toBe(false);
  });
});

describe('JSONL counting', () => {
  it('counts changes, skip reasons, the abort marker and refused fields', async () => {
    const caminho = jsonl('a.jsonl', [
      { kind: 'change', path: 'p/1', field: 'precos.listaDePrecos/L1' },
      { kind: 'change', path: 'p/2', field: 'precos.outra/coisa' },
      { kind: 'skip', path: 'p/3', reason: 'invalid' },
      { kind: 'skip', path: 'p/4', reason: 'invalid' },
      { kind: 'aborted', message: 'x' },
    ]);
    const c = await contarJsonl(caminho, campoGhostKeyEsperado);
    expect(c.mudancas).toBe(2);
    expect(c.pulosPorMotivo.get('invalid')).toBe(2);
    expect(c.abortado).toBe(true);
    expect(c.camposRecusados).toEqual(['precos.outra/coisa']);
  });
  it('a ghost key is a lista path, with or without a longer prefix', () => {
    expect(campoGhostKeyEsperado('precos.listaDePrecos/L1')).toBe(true);
    expect(campoGhostKeyEsperado('precos.documents/listaDePrecos/L1')).toBe(true);
    expect(campoGhostKeyEsperado('precos.L1')).toBe(false);
    expect(campoGhostKeyEsperado('precos.listaDePrecos/L1/sub')).toBe(false);
    expect(campoGhostKeyEsperado('custos.listaDePrecos/L1')).toBe(false);
  });
});

describe('standard verdicts', () => {
  const done = (com: number): string =>
    `[x] done: scanned 9 docs, ${com} with changes (${com} field changes, 1 skipped, ${com} writes). APPLIED.`;

  it('apply: review reasons make it aviso; a refusal is retido; other exits fail', async () => {
    const log = jsonl('ap.jsonl', [{ kind: 'skip', path: 'c/1', reason: 'ambiguo' }]);
    expect((await avaliarAplicacao({ revisar: ['ambiguo'] })(saida(done(1), 0, log))).estado).toBe(
      'aviso',
    );
    expect((await avaliarAplicacao({ revisar: ['outro'] })(saida(done(1), 0, log))).estado).toBe(
      'ok',
    );
    const recusa = await avaliarAplicacao({ recusas: [/STOP — --apply recusado/] })(
      saida('⛔ STOP — --apply recusado antes de qualquer escrita: x', 1),
    );
    expect(recusa.estado).toBe('retido');
    expect((await avaliarAplicacao()(saida('boom', 1))).estado).toBe('falhou');
    expect((await avaliarAplicacao()({ ...saida('', null), estourouTempo: true })).estado).toBe(
      'falhou',
    );
  });
  it('convergence: zero changes passes, anything else fails (never a blind re-apply)', async () => {
    expect((await avaliarConvergencia()(saida(done(0)))).estado).toBe('ok');
    expect((await avaliarConvergencia()(saida(done(1)))).estado).toBe('falhou');
    expect((await avaliarConvergencia()(saida('sem done'))).estado).toBe('falhou');
  });
  it('a read never holds: a bad exit is aviso', () => {
    expect(avaliarLeitura()(saida('x', 0)).estado).toBe('ok');
    expect(avaliarLeitura()(saida('x', 1)).estado).toBe('aviso');
  });
});

describe('step verdicts', () => {
  /** The report exactly as `runReport` prints it (same padding). */
  const relatorioHistorico = (
    vereditos: Record<string, number>,
    motivos: Record<string, Record<string, number>> = {},
  ): string => {
    const total = Object.values(vereditos).reduce((a, b) => a + b, 0);
    const linhas = [
      `[historico-estoque-v2] REPORT — ${total} linha(s) de historicoEstoque`,
      ...Object.entries(vereditos).map(([k, n]) => `  ${k.padEnd(24)} ${String(n).padStart(8)}`),
    ];
    for (const [titulo, m] of Object.entries(motivos)) {
      linhas.push(`  motivos de "${titulo}":`);
      for (const [motivo, n] of Object.entries(m)) {
        linhas.push(`    ${String(n).padStart(8)}  ${motivo}`);
      }
    }
    linhas.push(
      '[historico-estoque-v2] done: scanned 9 docs, 0 with changes (0 field changes, 0 skipped, 0 writes)',
    );
    return linhas.join('\n');
  };

  it('historico-estoque-v2 report: verdict counts and reasons', () => {
    const r = lerRelatorioHistoricoV2(
      relatorioHistorico(
        { 'ja-migrado': 120, 'movimento-desconhecido': 7 },
        { 'movimento-desconhecido': { 'balanço sem quantidadeAntes — x (fail-open)': 7 } },
      ),
    )!;
    expect(r.linhas).toBe(127);
    expect(Object.fromEntries(r.porVeredito)).toEqual({
      'ja-migrado': 120,
      'movimento-desconhecido': 7,
    });
    expect(Object.fromEntries(r.motivos.get('movimento-desconhecido')!)).toEqual({
      'balanço sem quantidadeAntes — x (fail-open)': 7,
    });
    expect(lerRelatorioHistoricoV2('[historico-estoque-v2] done: scanned 0 docs')).toBeNull();
  });

  it('historico-estoque-v2 converges with unknown movements left — only convertible rows fail', () => {
    const avaliar = avaliarHistoricoEstoqueV2();
    // The case a dry-run can never pass: every unknown balanço re-plans forever.
    const deixadas = avaliar(
      saida(
        relatorioHistorico(
          { 'ja-migrado': 120, 'movimento-desconhecido': 7, 'sem-chaves': 2 },
          { 'movimento-desconhecido': { 'balanço sem quantidade contada': 7 } },
        ),
      ),
    );
    expect(deixadas.estado).toBe('aviso');
    expect(deixadas.motivo).toContain('movimento-desconhecido=7');
    expect(deixadas.motivo).toContain('sem-chaves=2');
    expect(deixadas.detalhes).toContain(
      'movimento-desconhecido: 7 × balanço sem quantidade contada',
    );
    expect(avaliar(saida(relatorioHistorico({ 'ja-migrado': 120 }))).estado).toBe('ok');
    const restante = avaliar(saida(relatorioHistorico({ 'ja-migrado': 100, migrado: 3 })));
    expect(restante.estado).toBe('falhou');
    expect(restante.motivo).toContain('3 linha(s) ainda conversíveis');
    expect(avaliar(saida('[historico-estoque-v2] done: x')).estado).toBe('falhou');
    expect(avaliar(saida(relatorioHistorico({ 'ja-migrado': 1 }), 1)).estado).toBe('falhou');
  });

  it('probe: 0 ok, 2 with allowed empties aviso, 2 otherwise retido, 1 falhou', () => {
    const avaliar = avaliarSonda(['vazia']);
    expect(avaliar(saida('ok', 0)).estado).toBe('ok');
    expect(avaliar(saida('EMPTY collection(vazia): x', 2)).estado).toBe('aviso');
    expect(
      avaliar(saida('EMPTY collection(vazia): x\nEMPTY collectionGroup(outra): x', 2)).estado,
    ).toBe('retido');
    expect(avaliar(saida('FAIL  collection(x)', 1)).estado).toBe('falhou');
  });
  it('probe: a lost plan fails with its own motive, never as an index verdict or an EMPTY', () => {
    const avaliar = avaliarSonda(['prodshopee']);
    const perdido =
      'FAIL  collectionGroup(prodshopee) page 1: PLAN LOST — 300 row(s) came back but no plan did';
    const r = avaliar(saida(`PASS  collection(a) page 1: x\n${perdido}`, 1));
    expect(r.estado).toBe('falhou');
    expect(r.motivo).toContain('PLAN LOST');
    expect(r.motivo).not.toContain('não usa o índice');
    expect(r.detalhes).toEqual([perdido]);
    expect(lerVaziasDaSonda(perdido)).toEqual([]);
    const misturado = avaliar(saida(`${perdido}\nFAIL  collection(b) page 1: rides x`, 1));
    expect(misturado.motivo).toContain('não usa o índice');
    expect(
      avaliar(saida('FAIL  collection(b) page 1: rows 3; PLAN LOST-ish, not the marker', 1)).motivo,
    ).toContain('não usa o índice');
  });
  it('pagamento-micros census: STOP holds, OK passes, silence fails', () => {
    expect(
      avaliarCensoPagamentoMicros(
        saida('⚠️  STOP: 3 value(s) in `timestamp-ou-outro` / `zona-morta`. x'),
      ).estado,
    ).toBe('retido');
    expect(
      avaliarCensoPagamentoMicros(saida('OK — every stored value is classifiable, --apply is safe'))
        .estado,
    ).toBe('ok');
    expect(avaliarCensoPagamentoMicros(saida('nada')).estado).toBe('falhou');
  });
  it('integracao-nome holds only the channel that has a gap; unreadable holds both', () => {
    const avaliar = avaliarIntegracaoNome({ li: 'int-frete-li', amazon: 'int-frete-amazon' });
    const texto = (li: number, am: number): string =>
      `GATE #1957 — tipo 7 (Loja Integrada) sem campo nome: ${li} (deve ser 0)\ntipo 9 (Amazon) sem campo nome: ${am} (deve ser 0)`;
    expect(avaliar(saida(texto(0, 0))).reter).toBeUndefined();
    expect(avaliar(saida(texto(2, 0))).reter).toEqual(['int-frete-li']);
    expect(avaliar(saida(texto(0, 1))).reter).toEqual(['int-frete-amazon']);
    expect(avaliar(saida('ilegível')).reter).toEqual(['int-frete-li', 'int-frete-amazon']);
  });
  it('pedido-pago: the night stores a baseline, the morning compares', () => {
    const base = avaliarPedidoPagoBase(saida('[a] por kind: never-covered=2'));
    expect(base.variaveis).toEqual({ [VAR_NEVER_COVERED]: '2' });
    const variaveis = { [VAR_NEVER_COVERED]: '2' };
    expect(
      avaliarPedidoPagoComparado(saida('[a] por kind: never-covered=2'), { variaveis }).estado,
    ).toBe('ok');
    expect(
      avaliarPedidoPagoComparado(saida('[a] por kind: never-covered=3'), { variaveis }).estado,
    ).toBe('aviso');
    expect(
      avaliarPedidoPagoComparado(saida('[a] por kind: never-covered=1'), { variaveis: {} }).estado,
    ).toBe('aviso');
  });
  it('anchor census: guard, apply and check', async () => {
    const gate = (a: number, c: number): string =>
      `GATE li: ausente=${a} campo-invalido=${c} produtos=1 => ${a + c === 0 ? 'PASSA' : 'BLOQUEIA'}`;
    expect((await avaliarCenso('li', 'guarda')(saida(gate(0, 0)))).nadaAFazer).toBe(true);
    expect((await avaliarCenso('li', 'guarda')(saida(gate(3, 0)))).estado).toBe('ok');
    expect((await avaliarCenso('li', 'guarda')(saida(gate(3, 1)))).estado).toBe('retido');
    expect((await avaliarCenso('li', 'guarda')(saida('GATE li: NAO-AVALIADO x', 1))).estado).toBe(
      'retido',
    );
    expect((await avaliarCenso('li', 'conferir')(saida(gate(0, 0)))).estado).toBe('ok');
    expect((await avaliarCenso('li', 'conferir')(saida(gate(1, 0)))).estado).toBe('falhou');
  });
  it('ML int_frete: nothing to do, review counts, and convergence', () => {
    const linha = (resumo: string): string =>
      `[backfill:int-frete] done: 2 contas Mercado Livre — ${resumo}. DRY-RUN`;
    expect(avaliarIntFreteMl('guarda')(saida(linha('inalterado=2'))).nadaAFazer).toBe(true);
    expect(avaliarIntFreteMl('aplicar')(saida(linha('criado=1 incompleto=1'))).estado).toBe(
      'aviso',
    );
    expect(avaliarIntFreteMl('conferir')(saida(linha('inalterado=2'))).estado).toBe('ok');
    expect(avaliarIntFreteMl('conferir')(saida(linha('atualizado=1 inalterado=1'))).estado).toBe(
      'falhou',
    );
  });
  it('CMUN: foreign ids hold, an empty target after the import fails', () => {
    const alvo = (n: number, e: number): string =>
      `[cmun-import] alvo: ${n} doc(s) em CMUN, ${e} fora de cmunDocId`;
    expect(avaliarCmun('guarda')(saida(alvo(0, 2), 1)).estado).toBe('retido');
    expect(avaliarCmun('guarda')(saida(alvo(0, 0))).estado).toBe('ok');
    expect(avaliarCmun('conferir')(saida(alvo(0, 0))).estado).toBe('falhou');
    expect(avaliarCmun('conferir')(saida(alvo(5000, 0))).estado).toBe('ok');
  });
  it('ghost keys: a key that is not a lista path holds the delete', async () => {
    const bom = jsonl('gk-bom.jsonl', [
      { kind: 'change', path: 'p/1', field: 'precos.listaDePrecos/L1' },
    ]);
    const ruim = jsonl('gk-ruim.jsonl', [{ kind: 'change', path: 'p/1', field: 'precos.foo/bar' }]);
    const vazio = jsonl('gk-vazio.jsonl', []);
    expect((await avaliarGhostKeysGuarda(saida('x', 0, bom))).estado).toBe('ok');
    expect((await avaliarGhostKeysGuarda(saida('x', 0, ruim))).estado).toBe('retido');
    expect((await avaliarGhostKeysGuarda(saida('x', 0, vazio))).nadaAFazer).toBe(true);
  });
  it('WhatsApp inventory: pending or conflicts hold; the manifest is remembered', () => {
    const resumo = (pending: number, conflicts: number): string =>
      `Manifesto: C:\\out\\m.manifest.jsonl\n{"scanned":10,"writes":4,"deletes":2,"pending":${pending},"conflicts":${conflicts}}`;
    expect(avaliarWhatsappInventario(saida(resumo(1, 0))).estado).toBe('retido');
    expect(avaliarWhatsappInventario(saida(resumo(0, 1))).estado).toBe('retido');
    const ok = avaliarWhatsappInventario(saida(resumo(0, 0)));
    expect(ok.estado).toBe('ok');
    expect(ok.variaveis).toEqual({ [VAR_WHATSAPP_MANIFESTO]: 'C:\\out\\m.manifest.jsonl' });
    expect(
      avaliarWhatsappVerificacao(saida('{"verified":true,"finalized":true,"seconds":3}')).estado,
    ).toBe('ok');
    expect(avaliarWhatsappVerificacao(saida('{"verified":true,"finalized":false}')).estado).toBe(
      'falhou',
    );
  });
  it('functions: none deployed holds the morning', () => {
    expect(avaliarFuncoesImplantadas(saida('[]')).estado).toBe('retido');
    expect(avaliarFuncoesImplantadas(saida('[{"name":"a"}]')).estado).toBe('ok');
  });
});
