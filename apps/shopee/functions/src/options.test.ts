import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `options.ts` has no exports — it is imported for its SIDE EFFECT, and the side
 * effect is what these tests drive. `index.test.ts` covers the trigger options;
 * nothing covered the blank-guard on `SHOPEE_TASKS_REGION`, which is the line
 * standing between a blank env value and the queue path `locations//functions/…`
 * that drops every task while the enqueue reports success (#887, #1108).
 */

vi.mock('firebase-functions/v2', () => ({ setGlobalOptions: vi.fn() }));

const REGIAO_ORIGINAL = process.env.FUNCTIONS_REGION;
const TASKS_ORIGINAL = process.env.SHOPEE_TASKS_REGION;
const REDE_ORIGINAL = process.env.SHOPEE_VPC_NETWORK;
const SUBREDE_ORIGINAL = process.env.SHOPEE_VPC_SUBNET;

function restaurar(nome: string, original: string | undefined): void {
  if (original === undefined) delete process.env[nome];
  else process.env[nome] = original;
}

beforeEach(() => {
  vi.resetModules();
  // The build inlines these; in vitest they are plain env. Start every case
  // from "static egress not configured", whatever the developer's shell holds.
  delete process.env.SHOPEE_VPC_NETWORK;
  delete process.env.SHOPEE_VPC_SUBNET;
});

afterEach(() => {
  // ⚠️ `options.ts` WRITES process env, and vitest shares the process across the
  // files of a project — restore both, exactly as index.test.ts does.
  if (REGIAO_ORIGINAL === undefined) delete process.env.FUNCTIONS_REGION;
  else process.env.FUNCTIONS_REGION = REGIAO_ORIGINAL;
  if (TASKS_ORIGINAL === undefined) delete process.env.SHOPEE_TASKS_REGION;
  else process.env.SHOPEE_TASKS_REGION = TASKS_ORIGINAL;
  restaurar('SHOPEE_VPC_NETWORK', REDE_ORIGINAL);
  restaurar('SHOPEE_VPC_SUBNET', SUBREDE_ORIGINAL);
});

describe('options.ts — o guarda de região em branco', () => {
  it('trata SHOPEE_TASKS_REGION só com espaços como NÃO definida', async () => {
    process.env.FUNCTIONS_REGION = 'us-central1';
    process.env.SHOPEE_TASKS_REGION = '   ';

    await import('./options');

    expect(process.env.SHOPEE_TASKS_REGION).toBe('us-central1');
  });

  it('trata a string vazia da mesma forma', async () => {
    process.env.FUNCTIONS_REGION = 'us-central1';
    process.env.SHOPEE_TASKS_REGION = '';

    await import('./options');

    expect(process.env.SHOPEE_TASKS_REGION).toBe('us-central1');
  });

  // NEAR-MISS: o guarda existe para o BRANCO, não para sobrescrever uma escolha
  // do operador. Um valor real tem de sobreviver — uma fila numa região
  // diferente da função é uma decisão legítima (e o `??` sozinho já a respeita).
  it('PRESERVA um valor real, sem sobrescrever com a região embutida', async () => {
    process.env.FUNCTIONS_REGION = 'us-central1';
    process.env.SHOPEE_TASKS_REGION = 'us-east4';

    await import('./options');

    expect(process.env.SHOPEE_TASKS_REGION).toBe('us-east4');
  });

  it('registra as opções globais: a região embutida, o teto de instâncias e o stop-gap de 512 MiB (#2194)', async () => {
    process.env.FUNCTIONS_REGION = 'us-central1';
    const { setGlobalOptions } = await import('firebase-functions/v2');
    // The mock outlives `vi.resetModules()`: the earlier cases' imports called it too.
    vi.mocked(setGlobalOptions).mockClear();

    await import('./options');

    expect(setGlobalOptions).toHaveBeenCalledExactlyOnceWith({
      region: 'us-central1',
      maxInstances: 10,
      memory: '512MiB',
    });
  });

  it('recusa a build sem FUNCTIONS_REGION embutida — sem default', async () => {
    delete process.env.FUNCTIONS_REGION;

    await expect(import('./options')).rejects.toThrow(/FUNCTIONS_REGION/);
  });
});

describe('options.ts — egresso de IP fixo (#1531)', () => {
  it('com rede e sub-rede embutidas, liga o Direct VPC egress só para faixas privadas', async () => {
    process.env.FUNCTIONS_REGION = 'us-central1';
    process.env.SHOPEE_VPC_NETWORK = 'shopee-egress';
    process.env.SHOPEE_VPC_SUBNET = 'shopee-egress';
    const { setGlobalOptions } = await import('firebase-functions/v2');
    vi.mocked(setGlobalOptions).mockClear();

    await import('./options');

    expect(setGlobalOptions).toHaveBeenCalledExactlyOnceWith({
      region: 'us-central1',
      maxInstances: 10,
      memory: '512MiB',
      networkInterface: { network: 'shopee-egress', subnetwork: 'shopee-egress' },
      // PRIVATE_RANGES_ONLY, never ALL_TRAFFIC: only the proxy's internal
      // address enters the VPC; Firestore and the Google APIs keep the default
      // path, and there is no Cloud NAT to pay for or to slow a cold start.
      vpcEgress: 'PRIVATE_RANGES_ONLY',
    });
  });

  // NEAR-MISS: em branco é "não configurado" — nada de networkInterface com
  // strings vazias, que o deploy recusaria (ou pior, aceitaria).
  it('em branco, não declara VPC nenhuma (o caminho direto de antes)', async () => {
    process.env.FUNCTIONS_REGION = 'us-central1';
    process.env.SHOPEE_VPC_NETWORK = '  ';
    process.env.SHOPEE_VPC_SUBNET = '';
    const { setGlobalOptions } = await import('firebase-functions/v2');
    vi.mocked(setGlobalOptions).mockClear();

    await import('./options');

    expect(setGlobalOptions).toHaveBeenCalledExactlyOnceWith({
      region: 'us-central1',
      maxInstances: 10,
      memory: '512MiB',
    });
  });

  it.each([
    ['SHOPEE_VPC_NETWORK', 'SHOPEE_VPC_SUBNET'],
    ['SHOPEE_VPC_SUBNET', 'SHOPEE_VPC_NETWORK'],
  ])('recusa %s sem %s', async (definida) => {
    process.env.FUNCTIONS_REGION = 'us-central1';
    process.env[definida] = 'shopee-egress';

    await expect(import('./options')).rejects.toThrow(/SHOPEE_VPC_NETWORK and SHOPEE_VPC_SUBNET/);
  });
});
