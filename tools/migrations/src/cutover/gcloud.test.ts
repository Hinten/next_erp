import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validarConfig } from './config';
import { comandoLegivel, valorDoArgumento } from './executar';
import {
  argumentosHash,
  lerOperacaoFirestore,
  lerOperacaoSts,
  subsAuth,
  subsImportacao,
  uriExportacao,
  uriImportacao,
  VAR,
} from './gcloud';
import type { Comando, ContextoInterno, Saida } from './tipos';

const config = validarConfig({
  novo: {
    projeto: 'novo',
    conta: 'n@x',
    serviceAccount: '/sa.json',
    bucketStorage: 'novo.firebasestorage.app',
  },
  legado: { projeto: 'legado', conta: 'l@x', databaseId: '(default)' },
  exportacao: { bucketExport: 'exp', bucketImport: 'imp' },
  auth: { parametrosHash: '/h.json' },
  sts: null,
  entradas: { cmunDump: null, filialMapa: null, whatsappDecisoes: null },
  telefoneTargets: 'clientes',
  whatsappExcluirSemCliente: 0,
});

const saida = (texto: string, codigo = 0): Saida => ({
  codigo,
  texto,
  logJsonl: null,
  duracaoMs: 1,
  estourouTempo: false,
});

describe('operation readers', () => {
  it('Firestore: running, successful and failed', () => {
    expect(
      lerOperacaoFirestore(
        saida(
          '{"done":false,"metadata":{"operationState":"PROCESSING","progressDocuments":{"completedWork":"10","estimatedWork":"100"}}}',
        ),
      ),
    ).toEqual({ fim: false, progresso: 'PROCESSING 10/100 documentos' });
    const ok = lerOperacaoFirestore(
      saida(
        '{"done":true,"metadata":{"operationState":"SUCCESSFUL","progressDocuments":{"completedWork":"3740000"}}}',
      ),
    );
    expect(ok).toMatchObject({ fim: true, veredito: { estado: 'ok' } });
    const ruim = lerOperacaoFirestore(
      saida('{"done":true,"error":{"message":"quota"},"metadata":{"operationState":"FAILED"}}'),
    );
    expect(ruim).toMatchObject({ fim: true, veredito: { estado: 'falhou' } });
    expect(lerOperacaoFirestore(saida('lixo'))).toEqual({ fim: false });
  });
  it('Storage Transfer: success and failure', () => {
    expect(
      lerOperacaoSts(
        saida('{"metadata":{"status":"SUCCESS","counters":{"objectsCopiedToSink":"5"}}}'),
      ),
    ).toMatchObject({
      fim: true,
      veredito: { estado: 'ok' },
    });
    expect(lerOperacaoSts(saida('{"metadata":{"status":"FAILED"}}'))).toMatchObject({
      fim: true,
      veredito: { estado: 'falhou' },
    });
    expect(lerOperacaoSts(saida('{"metadata":{"status":"IN_PROGRESS"}}'))).toMatchObject({
      fim: false,
    });
  });
});

describe('export / import URIs', () => {
  it('both sides of the copy share the timestamped prefix', () => {
    expect(uriExportacao(config, '202612110100')).toBe('gs://exp/cutover-202612110100');
    expect(uriImportacao(config, '202612110100')).toBe('gs://imp/cutover-202612110100');
  });
});

describe('Auth hash parameters', () => {
  it('reach the process but never the log', () => {
    const args = argumentosHash({
      hashAlgo: 'SCRYPT',
      hashKey: 'SEGREDO==',
      saltSeparator: 'Bw==',
      rounds: 8,
      memCost: 14,
    });
    const comando: Comando = {
      programa: 'firebase',
      cwd: 'repo',
      args: ['auth:import', 'u.json', ...args],
    };
    expect(comando.args.map(valorDoArgumento)).toContain('--hash-key=SEGREDO==');
    expect(comandoLegivel(comando)).not.toContain('SEGREDO');
    expect(comandoLegivel(comando)).not.toContain('Bw==');
    expect(comandoLegivel(comando)).toContain('--rounds=8');
  });
});

describe('starting the import', () => {
  const contexto = (
    tentativa: number,
    respostas: Saida[],
  ): { ctx: ContextoInterno; rodados: string[] } => {
    const rodados: string[] = [];
    let i = 0;
    return {
      rodados,
      ctx: {
        variaveis: { [VAR.carimbo]: '202612110100' },
        tentativa,
        anotar: () => undefined,
        esperar: () => Promise.resolve(),
        rodar: (comando) => {
          rodados.push(comando.args.map(valorDoArgumento).slice(0, 3).join(' '));
          return Promise.resolve(respostas[Math.min(i++, respostas.length - 1)]!);
        },
      },
    };
  };

  it('first attempt starts it and stores the operation name', async () => {
    const { ctx, rodados } = contexto(1, [
      saida('{"name":"projects/novo/databases/default/operations/OP1"}'),
    ]);
    const v = await subsImportacao(config).iniciar.executar(ctx);
    expect(rodados).toEqual(['firestore import gs://imp/cutover-202612110100']);
    expect(v.variaveis).toEqual({
      [VAR.importOperacao]: 'projects/novo/databases/default/operations/OP1',
    });
  });

  it('a retry REUSES an import an earlier attempt already started (never a second import)', async () => {
    const lista = JSON.stringify([
      { name: 'projects/novo/databases/default/operations/IDX', metadata: {} },
      {
        name: 'projects/novo/databases/default/operations/OP1',
        metadata: { inputUriPrefix: 'gs://imp/cutover-202612110100' },
      },
    ]);
    const { ctx, rodados } = contexto(2, [saida(lista)]);
    const v = await subsImportacao(config).iniciar.executar(ctx);
    expect(rodados).toEqual(['firestore operations list']);
    expect(v).toMatchObject({
      estado: 'ok',
      variaveis: { [VAR.importOperacao]: 'projects/novo/databases/default/operations/OP1' },
    });
  });

  it('a retry with no matching operation starts a new one', async () => {
    const { ctx, rodados } = contexto(2, [saida('[]'), saida('{"name":"ops/OP2"}')]);
    const v = await subsImportacao(config).iniciar.executar(ctx);
    expect(rodados).toEqual([
      'firestore operations list',
      'firestore import gs://imp/cutover-202612110100',
    ]);
    expect(v.variaveis).toEqual({ [VAR.importOperacao]: 'ops/OP2' });
  });

  it('a retry that cannot READ the list fails — it never starts a second import blind', async () => {
    const { ctx, rodados } = contexto(2, [saida('ERROR: (gcloud) network unreachable', 1)]);
    const v = await subsImportacao(config).iniciar.executar(ctx);
    expect(v.estado).toBe('falhou');
    expect(rodados).toEqual([
      'firestore operations list',
      'firestore operations list',
      'firestore operations list',
    ]);
  });

  it('an unreadable list counts as unread, and a later good read is used', async () => {
    const boa = JSON.stringify([
      { name: 'ops/OP1', metadata: { inputUriPrefix: 'gs://imp/cutover-202612110100/' } },
    ]);
    const { ctx, rodados } = contexto(2, [saida('[{"name": "trunc'), saida(boa)]);
    const v = await subsImportacao(config).iniciar.executar(ctx);
    expect(v).toMatchObject({ estado: 'ok', variaveis: { [VAR.importOperacao]: 'ops/OP1' } });
    expect(rodados).toEqual(['firestore operations list', 'firestore operations list']);
  });

  it('parses stdout alone: a stderr notice after the JSON does not break it', async () => {
    const comAviso: Saida = {
      ...saida('[]\nUpdates are available for some Google Cloud CLI components.'),
      stdout: '[]\n',
    };
    const { ctx, rodados } = contexto(2, [comAviso, saida('{"name":"ops/OP3"}')]);
    const v = await subsImportacao(config).iniciar.executar(ctx);
    expect(v.variaveis).toEqual({ [VAR.importOperacao]: 'ops/OP3' });
    expect(rodados).toHaveLength(2);
  });
});

describe('subsAuth', () => {
  it('the export creates the folder `auth:export` writes into (it never does itself)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cutover-auth-'));
    const arquivo = join(dir, 'estado', 'auth', 'users.json');
    const [exportar] = subsAuth(config, arquivo, () => {
      throw new Error('the export never reads the hash parameters');
    });
    expect(existsSync(dirname(arquivo))).toBe(false);

    const cmd = exportar.comando({ variaveis: {} });

    expect(existsSync(dirname(arquivo))).toBe(true);
    expect(cmd.args.slice(0, 2)).toEqual(['auth:export', arquivo]);
    rmSync(dir, { recursive: true, force: true });
  });
});
