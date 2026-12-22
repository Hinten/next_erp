/**
 * The App Hosting composition root of the operator routes' producers (master plan steps 11 to 13):
 * the stock, price, reads and writes queues, the region and the sweep-only valve read on THIS surface.
 * The Admin SDK's `getFunctions` is mocked (a recording queue): nothing reaches Cloud Tasks.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { MissingRegionError } from '@delfrance/core/region';
import {
  ORIGEM_TAREFA_ESTOQUE_LI,
  ORIGEM_TAREFA_PRECO_LI,
  TIPO_TAREFA_ANUNCIO_LI,
  TIPO_TAREFA_ESCRITA_LI,
  TIPO_TAREFA_ESTOQUE_LI,
  TIPO_TAREFA_PRECO_LI,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
  type TarefaAnuncioLi,
} from '@delfrance/schemas';

import {
  LiTarefasDesligadasError,
  enfileirarTarefaEstoqueLi,
} from '../lojaIntegrada/estoque/agendadorEstoque';
import { enfileirarTarefaPrecoLi } from '../lojaIntegrada/preco/agendadorPreco';

const h = vi.hoisted(() => ({
  caminhos: [] as string[],
  chamadas: [] as unknown[][],
  getFunctions: vi.fn(),
}));

vi.mock('firebase-admin/functions', async (importOriginal) => {
  const original = await importOriginal<typeof import('firebase-admin/functions')>();
  return { ...original, getFunctions: h.getFunctions };
});

vi.mock('./admin', () => ({ getAdminApp: () => ({ name: 'app-de-teste' }) }));

const {
  agendadorAnuncioLiDoAppHosting,
  agendadorEstoqueLiDoAppHosting,
  agendadorPrecoLiDoAppHosting,
  agendadorReconcileLiDoAppHosting,
  regiaoDasFilasLiAppHosting,
  tarefasLiDesligadasNoAppHosting,
} = await import('./filasLi');

const REGIAO = 'southamerica-east1';
const AGORA = Date.UTC(2027, 0, 15, 15, 0, 10);
const RECONCILE = {
  tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
  execucaoId: 'estoque-reconcile-manual-1800000000000',
  seq: 0,
} as const;
const ANUNCIO: TarefaAnuncioLi = {
  tipo: TIPO_TAREFA_ANUNCIO_LI,
  contaId: 'conta-1',
  produtoId: 'prod-pai',
  execucao: 'exec-1',
  seq: 0,
};

function ambiente(o: { regiao?: string; functions?: string; desligado?: string }): void {
  vi.stubEnv('LOJA_INTEGRADA_TASKS_REGION', o.regiao ?? '');
  vi.stubEnv('FUNCTIONS_REGION', o.functions ?? '');
  vi.stubEnv('LOJA_INTEGRADA_TASKS_DISABLED', o.desligado ?? '');
}

const enviarEstoque = () =>
  enfileirarTarefaEstoqueLi(agendadorEstoqueLiDoAppHosting(), () => AGORA, {
    contaId: 'C1',
    produtoId: 'f1',
    origem: ORIGEM_TAREFA_ESTOQUE_LI.manual,
    estoqueId: null,
    apagado: false,
    estoqueIds: null,
    geracao: 0,
  });

const enviarPreco = () =>
  enfileirarTarefaPrecoLi(agendadorPrecoLiDoAppHosting(), () => AGORA, {
    contaId: 'C1',
    produtoId: 'f1',
    origem: ORIGEM_TAREFA_PRECO_LI.manual,
    geracao: 0,
    baixar: false,
  });

const enviarAnuncio = (tarefa: TarefaAnuncioLi = ANUNCIO) =>
  agendadorAnuncioLiDoAppHosting().enfileirar(tarefa, { atrasoS: 0 });

beforeEach(() => {
  h.caminhos.length = 0;
  h.chamadas.length = 0;
  h.getFunctions.mockReset();
  h.getFunctions.mockImplementation(() => ({
    taskQueue: (caminho: string) => {
      h.caminhos.push(caminho);
      return {
        enqueue: (...args: unknown[]) => {
          h.chamadas.push(args);
          return Promise.resolve();
        },
      };
    },
  }));
  vi.stubGlobal('fetch', () => {
    throw new Error('filasLi.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the four queues', () => {
  it('the manual push enqueues onto filaEstoqueLojaIntegrada in the region, with its id and schedule', async () => {
    ambiente({ regiao: REGIAO });
    await enviarEstoque();
    expect(h.caminhos).toEqual([`locations/${REGIAO}/functions/filaEstoqueLojaIntegrada`]);
    const [tarefa, opcoes] = h.chamadas[0] ?? [];
    expect(tarefa).toMatchObject({ tipo: TIPO_TAREFA_ESTOQUE_LI.estoque, produtoId: 'f1' });
    expect(Object.keys(opcoes as object).sort()).toEqual(['id', 'scheduleTime']);
  });

  it('the reconcile enqueues its first slice onto filaLeituraLojaIntegrada, the id alone (delay 0) — never the writes queue', async () => {
    ambiente({ regiao: REGIAO });
    await agendadorReconcileLiDoAppHosting().enfileirar(RECONCILE, { atrasoS: 0 });
    expect(h.caminhos).toEqual([`locations/${REGIAO}/functions/filaLeituraLojaIntegrada`]);
    expect(h.chamadas[0]?.[1]).toEqual({ id: `li-${RECONCILE.execucaoId}-0` });
    expect(h.caminhos.some((c) => c.includes('filaEscrita'))).toBe(false);
  });

  it('the manual price push enqueues onto filaPrecoLojaIntegrada in the region, with its id and schedule — never the stock queue', async () => {
    ambiente({ regiao: REGIAO });
    await enviarPreco();
    expect(h.caminhos).toEqual([`locations/${REGIAO}/functions/filaPrecoLojaIntegrada`]);
    const [tarefa, opcoes] = h.chamadas[0] ?? [];
    expect(tarefa).toMatchObject({ tipo: TIPO_TAREFA_PRECO_LI, produtoId: 'f1' });
    expect(Object.keys(opcoes as object).sort()).toEqual(['id', 'scheduleTime']);
  });

  it('a listing job’s first task goes onto filaEscritaLojaIntegrada in the region: its own payload, its id, no schedule', async () => {
    ambiente({ regiao: REGIAO });
    await enviarAnuncio();
    expect(h.caminhos).toEqual([`locations/${REGIAO}/functions/filaEscritaLojaIntegrada`]);
    expect(h.chamadas).toEqual([[ANUNCIO, { id: 'li-anuncio-exec-1-0' }]]);
  });

  it('the listing producer refuses any other payload of the writes queue, even through a cast', async () => {
    ambiente({ regiao: REGIAO });
    const rastreio = { tipo: TIPO_TAREFA_ESCRITA_LI.rastreio } as unknown as TarefaAnuncioLi;
    await expect(enviarAnuncio(rastreio)).rejects.toBeInstanceOf(ZodError);
    expect(h.caminhos).toEqual([]);
    expect(h.chamadas).toEqual([]);
  });

  it('FUNCTIONS_REGION is the fallback, LOJA_INTEGRADA_TASKS_REGION wins over it', async () => {
    ambiente({ functions: 'us-x1' });
    expect(regiaoDasFilasLiAppHosting()).toBe('us-x1');
    ambiente({ regiao: REGIAO, functions: 'us-x1' });
    expect(regiaoDasFilasLiAppHosting()).toBe(REGIAO);
  });
});

describe('the region guard: no default, ever (#1108)', () => {
  it.each([
    ['unset', undefined],
    ['blank', ''],
  ])(
    'a region %s rejects the ENQUEUE with MissingRegionError — never the producer build, never a guessed queue',
    async (_caso, valor) => {
      vi.stubEnv('LOJA_INTEGRADA_TASKS_REGION', valor ?? '');
      vi.stubEnv('FUNCTIONS_REGION', '');
      vi.stubEnv('LOJA_INTEGRADA_TASKS_DISABLED', '');
      // Building the producers reads no region.
      const estoque = agendadorEstoqueLiDoAppHosting();
      const reconcile = agendadorReconcileLiDoAppHosting();
      expect(estoque).toBeDefined();
      expect(agendadorPrecoLiDoAppHosting()).toBeDefined();
      expect(agendadorAnuncioLiDoAppHosting()).toBeDefined();
      await expect(enviarEstoque()).rejects.toBeInstanceOf(MissingRegionError);
      await expect(enviarPreco()).rejects.toBeInstanceOf(MissingRegionError);
      await expect(reconcile.enfileirar(RECONCILE, { atrasoS: 0 })).rejects.toBeInstanceOf(
        MissingRegionError,
      );
      await expect(enviarAnuncio()).rejects.toBeInstanceOf(MissingRegionError);
      expect(h.caminhos).toEqual([]);
      expect(() => regiaoDasFilasLiAppHosting()).toThrow(MissingRegionError);
    },
  );
});

describe('the sweep-only valve', () => {
  it("exactly '1' closes every producer: LiTarefasDesligadasError, the SDK never touched, no region needed", async () => {
    ambiente({ desligado: '1' });
    expect(tarefasLiDesligadasNoAppHosting()).toBe(true);
    await expect(enviarEstoque()).rejects.toBeInstanceOf(LiTarefasDesligadasError);
    await expect(enviarPreco()).rejects.toBeInstanceOf(LiTarefasDesligadasError);
    await expect(
      agendadorReconcileLiDoAppHosting().enfileirar(RECONCILE, { atrasoS: 0 }),
    ).rejects.toBeInstanceOf(LiTarefasDesligadasError);
    await expect(enviarAnuncio()).rejects.toBeInstanceOf(LiTarefasDesligadasError);
    expect(h.getFunctions).not.toHaveBeenCalled();
  });

  it.each([['1 '], [' 1'], ['true'], ['0'], ['']])(
    '⚠️ NEAR-MISS: LOJA_INTEGRADA_TASKS_DISABLED=%j leaves enqueuing ON',
    async (valor) => {
      ambiente({ regiao: REGIAO, desligado: valor });
      expect(tarefasLiDesligadasNoAppHosting()).toBe(false);
      await enviarEstoque();
      expect(h.chamadas).toHaveLength(1);
    },
  );
});

describe('the manifest: both variables are CONSOLE-only', () => {
  // A value in apps/loja-integrada/apphosting.yaml would reach EVERY project's backend, and unset
  // is the safe state (a missing region refuses every enqueue; an absent valve leaves it open).
  // The region's comment-only form is pinned by tools/deploy-env/preflight.test.js too.
  const linhas = readFileSync(
    fileURLToPath(new URL('../../apphosting.yaml', import.meta.url)),
    'utf8',
  ).split(/\r?\n/);
  it.each([['LOJA_INTEGRADA_TASKS_REGION'], ['LOJA_INTEGRADA_TASKS_DISABLED']])(
    '%s appears in no uncommented line, and IS documented as a comment row',
    (nome) => {
      const naoComentadas = linhas.filter((l) => !l.trimStart().startsWith('#'));
      expect(naoComentadas.some((l) => l.includes(nome))).toBe(false);
      // Anti-vacuity: the manifest does document it.
      expect(linhas.some((l) => new RegExp(`^#\\s+${nome}\\b`).test(l))).toBe(true);
    },
  );
});

describe('the source', () => {
  const fonte = readFileSync(fileURLToPath(new URL('./filasLi.ts', import.meta.url)), 'utf8');

  it('ONE getFunctions( call, requireRegion as STATIC env members, no region literal', () => {
    // Code only: the header names the call too.
    const codigo = fonte.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(codigo.match(/\bgetFunctions\s*\(/g) ?? []).toHaveLength(1);
    expect(fonte.replace(/\r\n/g, '\n')).toContain(
      [
        'requireRegion({',
        '    LOJA_INTEGRADA_TASKS_REGION: process.env.LOJA_INTEGRADA_TASKS_REGION,',
        '    FUNCTIONS_REGION: process.env.FUNCTIONS_REGION,',
        '  })',
      ].join('\n'),
    );
    expect(fonte).not.toMatch(/\b(?:us|southamerica|europe|asia)-[a-z]+\d\b/);
    expect(codigo).not.toContain('oidcToken');
  });
});
