import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ConfigInvalidaError, validarConfig, type CutoverConfig } from './config';
import { valorDoArgumento } from './executar';
import { montarPlano, PACOTE_CMUN, PACOTE_MIGRACOES, PACOTE_ML } from './plano';
import type { Comando, Passo } from './tipos';

const REPO = fileURLToPath(new URL('../../../..', import.meta.url));

function configBase(extra: Record<string, unknown> = {}): CutoverConfig {
  return validarConfig({
    novo: {
      projeto: 'novo-proj',
      conta: 'novo@x',
      serviceAccount: '/k.json',
      bucketStorage: 'novo-proj.firebasestorage.app',
    },
    legado: { projeto: 'legado-proj', conta: 'legado@x', databaseId: '(default)' },
    exportacao: { bucketExport: 'exp', bucketImport: 'imp' },
    auth: { parametrosHash: '/h.json' },
    sts: { job: 'transferJobs/1', apagarNoDestinoSeUnico: true },
    entradas: { cmunDump: '/cmun.json', filialMapa: '/mapa.json', whatsappDecisoes: '/d.json' },
    telefoneTargets: 'clientes,cheque',
    whatsappExcluirSemCliente: 2,
    censoAmazon: true,
    ...extra,
  });
}

function plano(config = configBase()): Passo[] {
  return montarPlano({
    config,
    arquivoUsuarios: '/out/users.json',
    parametrosHash: () => ({
      hashAlgo: 'SCRYPT',
      hashKey: 'k',
      saltSeparator: 's',
      rounds: 8,
      memCost: 14,
    }),
  });
}

/** Every command a step can run, built with a context that has every variable. */
function comandos(p: Passo): Comando[] {
  const ctx = { variaveis: { carimbo: '202612110100', 'whatsapp.manifesto': '/m.jsonl' } };
  return p.subs.flatMap((s) =>
    s.tipo === 'comando'
      ? [s.comando(ctx)]
      : s.tipo === 'espera'
        ? [s.consultar('ops/1', ctx)]
        : [],
  );
}

const ids = (passos: Passo[]): string[] => passos.map((p) => p.id);
const indice = (passos: Passo[], id: string): number => {
  const i = passos.findIndex((p) => p.id === id);
  expect(i, `passo ${id} existe`).toBeGreaterThanOrEqual(0);
  return i;
};

describe('the plan', () => {
  const passos = plano();
  const noite = passos.filter((p) => p.fase === 'noite');

  it('has unique ids, and every dependency names a real step', () => {
    expect(new Set(ids(passos)).size).toBe(passos.length);
    for (const p of passos)
      for (const d of p.dependeDe ?? []) expect(ids(passos), `${p.id} → ${d}`).toContain(d);
    // The holds the integracao-nome census may place.
    expect(ids(passos)).toEqual(expect.arrayContaining(['int-frete-li', 'int-frete-amazon']));
  });

  it('every pnpm script exists in the package it names', () => {
    const scripts = (rel: string): Record<string, string> =>
      (
        JSON.parse(readFileSync(join(REPO, rel, 'package.json'), 'utf8')) as {
          scripts: Record<string, string>;
        }
      ).scripts;
    const porPacote: Record<string, Record<string, string>> = {
      [PACOTE_MIGRACOES]: scripts('tools/migrations'),
      [PACOTE_ML]: scripts('apps/mercado-livre'),
      [PACOTE_CMUN]: scripts('tools/cmun-table'),
    };
    const vistos = new Set<string>();
    for (const p of passos) {
      for (const c of comandos(p).filter((c) => c.programa === 'pnpm')) {
        const args = c.args.map(valorDoArgumento);
        expect(args[0]).toBe('--filter');
        const pacote = args[1]!;
        const script = args[2] === 'run' ? args[3]! : args[2]!;
        expect(porPacote[pacote], `pacote ${pacote}`).toBeDefined();
        expect(Object.keys(porPacote[pacote]!), `${pacote} ${script}`).toContain(script);
        vistos.add(script);
      }
    }
    expect(vistos.size).toBeGreaterThan(40);
  });

  it('never passes a bare `--` (pnpm would forward it to the script)', () => {
    for (const p of passos)
      for (const c of comandos(p)) expect(c.args.map(valorDoArgumento)).not.toContain('--');
  });

  it('every migration targets the NEW project and never the legacy one', () => {
    for (const p of passos) {
      for (const c of comandos(p).filter((c) => c.programa === 'pnpm' || c.programa === 'node')) {
        const args = c.args.map(valorDoArgumento);
        expect(args[args.indexOf('--project') + 1], p.id).toBe('novo-proj');
        expect(args.join(' ')).not.toContain('legado-proj');
      }
    }
  });

  it('starts with the critical data move, in order', () => {
    expect(ids(noite).slice(0, 7)).toEqual([
      'exportar',
      'copiar-export',
      'iniciar-importacao',
      'auth',
      'sts-iniciar',
      'aguardar-importacao',
      'sondar-indices',
    ]);
    for (const id of [
      'exportar',
      'copiar-export',
      'iniciar-importacao',
      'aguardar-importacao',
      'sondar-indices',
    ]) {
      expect(noite[indice(noite, id)]!.critico, id).toBe(true);
    }
  });

  it('keeps the runbook orderings', () => {
    const antes = (a: string, b: string): void =>
      expect(indice(noite, a), `${a} antes de ${b}`).toBeLessThan(indice(noite, b));
    antes('auditoria-estoque-reservada', 'historico-estoque-v2');
    antes('telefone-e164', 'whatsapp');
    antes('whatsapp', 'cliente-busca');
    antes('acesso-legado', 'claims-remint');
    antes('auth', 'acesso-legado');
    antes('auth', 'claims-remint');
    antes('censo-pagamento-micros', 'pedido-pagamento-micros');
    antes('censo-integracao-nome', 'int-frete-li');
    antes('cliente-ultima-modificacao', 'drop-embeddings');
    antes('sts-aguardar', 'arquivo-url-bucket');
    antes('grupo-variacoes-uid', 'variacoes-uid-repetidas');
    antes('auditoria-ml-pedido-pago', 'pedido-pagamento-micros');
  });

  it('every step that reads the imported Auth users waits for the Auth import', () => {
    // auth is not critical, so the loop carries on past a failed import; a
    // step reading emails from Auth must be held then, not run on empty Auth.
    for (const id of ['acesso-legado', 'claims-remint']) {
      expect(noite[indice(noite, id)]!.dependeDe, id).toContain('auth');
    }
  });

  it('a step that rewrites what the WhatsApp manifest fingerprints waits for WhatsApp to FINISH', () => {
    // Coming later in the list is not enough: the night goes on past a WhatsApp
    // apply that failed halfway, and its retry refuses documents that changed.
    for (const id of ['cliente-busca', 'outer-ref-formato']) {
      expect(noite[indice(noite, id)]!.dependeDe, id).toContain('whatsapp');
    }
    expect(noite[indice(noite, 'cliente-busca')]!.dependeDe).toContain('telefone-e164');
    // A WhatsApp pass skipped on purpose leaves no manifest, and holds nothing.
    const sem = plano(configBase({ pular: ['whatsapp'] }));
    expect(sem[indice(sem, 'cliente-busca')]!.dependeDe).toEqual(['telefone-e164']);
    expect(sem[indice(sem, 'outer-ref-formato')]!.dependeDe).toEqual([]);
  });

  it('historico-estoque-v2 converges on its --report-only, not on a dry-run', () => {
    const historico = noite[indice(noite, 'historico-estoque-v2')]!;
    const conferir = historico.subs.find((s) => s.id === 'conferir')!;
    expect(conferir.tipo).toBe('comando');
    const [comando] = comandos({ ...historico, subs: [conferir] });
    const args = comando!.args.map(valorDoArgumento);
    expect(args).toContain('--report-only');
    expect(args).not.toContain('--apply');
  });

  it('outer-ref-formato is the LAST Phase 2b write', () => {
    const fase2b = [
      'historico-estoque-v2',
      'deposito-outer-ref',
      'telefone-e164',
      'conversa-cliente-outer-ref',
      'produto-ultima-modificacao',
      'cliente-ultima-modificacao',
      'drop-embeddings',
      'produto-sem-variacoes',
      'nfe-totais',
      'cce-cartacorrecao',
      'ml-precos-ghost-keys',
      'pedido-pagamento-micros',
      'whatsapp',
      'cliente-busca',
      'arquivo-url-bucket',
      'grupo-variacoes-uid',
      'variacoes-uid-repetidas',
    ];
    const ultimo = indice(noite, 'outer-ref-formato');
    for (const id of fase2b) expect(indice(noite, id), id).toBeLessThan(ultimo);
  });

  it('every apply is followed by its convergence check unless the config drops it', () => {
    for (const p of passos) {
      const subs = p.subs.map((s) => s.id);
      // WhatsApp's check is its own `--verify --finalize`.
      if (subs.includes('aplicar'))
        expect(subs.includes('conferir') || subs.includes('verificar'), p.id).toBe(true);
    }
    const enxuto = plano(configBase({ pularConferencia: ['historico-estoque-v2'] }));
    const historico = enxuto.find((p) => p.id === 'historico-estoque-v2')!;
    expect(historico.subs.map((s) => s.id)).toEqual(['aplicar']);
    expect(historico.estimativaConferenciaMin).toBeUndefined();
  });

  it('config.pular and missing inputs skip steps; they never vanish', () => {
    const p = plano(
      configBase({
        pular: ['ml-lastmarketplaceupdate'],
        entradas: { cmunDump: null, filialMapa: null, whatsappDecisoes: null },
        sts: null,
      }),
    );
    expect(p.find((x) => x.id === 'ml-lastmarketplaceupdate')!.pularPorque).toBe(
      'listado em config.pular',
    );
    expect(p.find((x) => x.id === 'cmun')!.pularPorque).toBeDefined();
    expect(p.find((x) => x.id === 'filial-inicio-atividade')!.pularPorque).toBeDefined();
    expect(p.find((x) => x.id === 'sts-iniciar')!.pularPorque).toBeDefined();
    expect(p.find((x) => x.id === 'arquivo-url-bucket')!.dependeDe).toBeUndefined();
    expect(ids(p)).toEqual(ids(passos));
  });

  it('refuses a misspelt id in pular or pularConferencia instead of ignoring it', () => {
    expect(() => plano(configBase({ pular: ['drop-embedding'] }))).toThrow(
      /pular: não há passo "drop-embedding"/,
    );
    expect(() => plano(configBase({ pularConferencia: ['nfe-total'] }))).toThrow(
      ConfigInvalidaError,
    );
    // WhatsApp's verify is its own and never optional.
    expect(() => plano(configBase({ pularConferencia: ['whatsapp'] }))).toThrow(
      /"whatsapp" não é um passo/,
    );
  });

  it('the WhatsApp step never regenerates its manifest once the apply ran', () => {
    const w = passos.find((p) => p.id === 'whatsapp')!;
    expect(w.naoRefazerAntesDe).toBe('aplicar');
    const [, aplicar, verificar] = comandos(w).map((c) => c.args.map(valorDoArgumento).join(' '));
    expect(aplicar).toContain('--manifest /m.jsonl --apply --writers-stopped --finalize');
    expect(verificar).toContain('--manifest /m.jsonl --verify --finalize');
  });

  it('the post-go-live purges stay off unless the config turns them on', () => {
    expect(passos.find((p) => p.id === 'purgar-historico-preco-custo')!.pularPorque).toBeDefined();
    expect(passos.find((p) => p.id === 'token-historico-legado')!.pularPorque).toBeDefined();
    const ligado = plano(configBase({ purgarHistoricoLegado: true, podarTokenHistorico: true }));
    expect(
      ligado.find((p) => p.id === 'purgar-historico-preco-custo')!.pularPorque,
    ).toBeUndefined();
    expect(ligado.find((p) => p.id === 'token-historico-legado')!.pularPorque).toBeUndefined();
  });
});
