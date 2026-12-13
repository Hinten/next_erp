import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MigrationArgError } from '../runner';
import {
  ambienteFilhos,
  caminhosDoEstado,
  criarPastasDoEstado,
  lerArgs,
  selecionarPassos,
} from './cli';
import { carregarConfig, ConfigInvalidaError, validarConfig, type CutoverConfig } from './config';
import type { Passo } from './tipos';

const tmp = mkdtempSync(join(tmpdir(), 'cutover-cli-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const BRUTO = {
  novo: {
    projeto: 'novo',
    conta: 'n@x',
    serviceAccount: 'chaves/sa.json',
    bucketStorage: 'novo.firebasestorage.app',
  },
  legado: { projeto: 'legado', conta: 'l@x', databaseId: '(default)' },
  exportacao: { bucketExport: 'exp', bucketImport: null },
  auth: { parametrosHash: 'chaves/hash.json' },
  sts: null,
  entradas: { cmunDump: null, filialMapa: 'entradas/mapa.json', whatsappDecisoes: null },
  telefoneTargets: 'clientes',
  whatsappExcluirSemCliente: 2,
};

describe('lerArgs', () => {
  it('needs exactly one mode and a config', () => {
    expect(() => lerArgs(['--simular'])).toThrow(MigrationArgError);
    expect(() => lerArgs(['--config', 'c.json'])).toThrow(/escolha um modo/);
    expect(() => lerArgs(['--config', 'c.json', '--simular', '--status'])).toThrow(
      /escolha um modo/,
    );
    expect(lerArgs(['--config', 'c.json', '--simular']).simular).toBe(true);
  });
  it('the night refuses to start without the freeze confirmation', () => {
    expect(() => lerArgs(['--config', 'c', '--fase', 'noite'])).toThrow(/confirmo-congelado/);
    expect(lerArgs(['--config', 'c', '--fase', 'noite', '--confirmo-congelado']).fase).toBe(
      'noite',
    );
    expect(lerArgs(['--config', 'c', '--fase', 'manha']).fase).toBe('manha');
  });
  it('--refazer works alone or with a phase; --so/--ate need a phase', () => {
    expect(lerArgs(['--config', 'c', '--refazer', 'x']).refazer).toBe('x');
    expect(lerArgs(['--config', 'c', '--refazer', 'x', '--fase', 'manha'])).toMatchObject({
      refazer: 'x',
      fase: 'manha',
    });
    expect(() => lerArgs(['--config', 'c', '--refazer', 'x', '--so', 'y'])).toThrow(
      /só valem com --fase/,
    );
  });
  it('rejects unknown flags, bad phases and a flag swallowing the next', () => {
    expect(() => lerArgs(['--config', 'c', '--simular', '--apply'])).toThrow(/desconhecida/);
    expect(() => lerArgs(['--config', 'c', '--fase', 'tarde'])).toThrow(/--fase/);
    expect(() => lerArgs(['--config', '--simular'])).toThrow(/precisa de um valor/);
  });
});

describe('selecionarPassos', () => {
  const p = (id: string, fase: Passo['fase'] = 'noite'): Passo => ({
    id,
    fase,
    titulo: id,
    referencia: '',
    estimativaMin: 1,
    subs: [],
  });
  const plano = [p('a'), p('b'), p('c'), p('m', 'manha')];
  it('filters by phase, --so and --ate', () => {
    expect(selecionarPassos(plano, 'noite', null, null).map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(selecionarPassos(plano, 'noite', 'b', null).map((x) => x.id)).toEqual(['b']);
    expect(selecionarPassos(plano, 'noite', null, 'b').map((x) => x.id)).toEqual(['a', 'b']);
    expect(() => selecionarPassos(plano, 'noite', 'm', null)).toThrow(/não há esse passo/);
  });
});

describe('child environment', () => {
  const config = validarConfig({
    ...BRUTO,
    novo: { ...BRUTO.novo, serviceAccount: '/abs/sa.json' },
  }) as CutoverConfig;
  it('pins the new project both ways and drops ambient Google credentials', () => {
    const env = ambienteFilhos(
      config,
      {
        PATH: 'x',
        GOOGLE_APPLICATION_CREDENTIALS: '/staging.json',
        FIREBASE_PROJECT_ID: 'staging',
      },
      '{\n  "project_id": "novo",\n  "private_key": "-----BEGIN\\nKEY"\n}',
    );
    expect(env.FIREBASE_SERVICE_ACCOUNT_PATH).toBe('/abs/sa.json');
    expect(env.FIREBASE_SERVICE_ACCOUNT).toBe(
      '{"project_id":"novo","private_key":"-----BEGIN\\nKEY"}',
    );
    expect(env.FIREBASE_PROJECT_ID).toBe('novo');
    expect(env.FIREBASE_DATABASE_ID).toBe('default');
    expect(env.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
    expect(env.PATH).toBe('x');
  });
});

describe('config', () => {
  it('reports every problem at once', () => {
    const erro = (() => {
      try {
        validarConfig({
          ...BRUTO,
          legado: { ...BRUTO.legado, projeto: 'novo' },
          exportacao: { bucketExport: 'gs://x', bucketImport: null },
          whatsappExcluirSemCliente: -1,
        });
      } catch (err) {
        if (err instanceof ConfigInvalidaError) return err;
        throw err;
      }
      throw new Error('não falhou');
    })();
    expect(erro.problemas).toEqual(
      expect.arrayContaining([
        'novo.projeto e legado.projeto são o mesmo projeto',
        'exportacao.bucketExport: só o nome do bucket, sem gs://',
        'whatsappExcluirSemCliente: inteiro ≥ 0',
      ]),
    );
  });
  it('resolves file paths against the config file folder', () => {
    const caminho = join(tmp, 'cutover.config.json');
    writeFileSync(caminho, JSON.stringify(BRUTO), 'utf8');
    const config = carregarConfig(caminho);
    expect(config.novo.serviceAccount).toBe(join(tmp, 'chaves', 'sa.json'));
    expect(config.auth.parametrosHash).toBe(join(tmp, 'chaves', 'hash.json'));
    expect(config.entradas.filialMapa).toBe(join(tmp, 'entradas', 'mapa.json'));
    expect(config.entradas.cmunDump).toBeNull();
    expect(config.pularConferencia).toEqual([]);
  });
});

describe('criarPastasDoEstado', () => {
  it('creates the folder `firebase auth:export` writes into (it never does itself)', () => {
    const caminhos = caminhosDoEstado(join(tmp, 'estado-novo'));
    expect(existsSync(dirname(caminhos.arquivoUsuarios))).toBe(false);

    criarPastasDoEstado(caminhos);

    expect(existsSync(dirname(caminhos.arquivoUsuarios))).toBe(true);
    expect(existsSync(caminhos.dirLogs)).toBe(true);
    expect(caminhos.arquivoUsuarios).toBe(join(tmp, 'estado-novo', 'auth', 'users.json'));
  });
});
