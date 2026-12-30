// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { warmEmulatorFunctions } from './warm-emulator-functions';

const firestore = (name: string) => ({
  name,
  region: 'us-central1',
  eventTrigger: { eventType: 'google.cloud.firestore.document.v1.written' },
});

/** Stands in for both the emulator hub and the functions emulator. */
describe('warmEmulatorFunctions', () => {
  let server: Server;
  let host: string;
  let healthPaths: string[];
  let triggers: unknown[];
  let healthStatus: number;
  let hasFunctions: boolean;

  beforeEach(async () => {
    healthPaths = [];
    healthStatus = 200;
    hasFunctions = true;
    triggers = [];
    server = createServer((req, res) => {
      const path = req.url ?? '';
      const { port } = server.address() as AddressInfo;
      if (path === '/emulators') {
        res.end(JSON.stringify(hasFunctions ? { functions: { host: '127.0.0.1', port } } : {}));
      } else if (path === '/backends') {
        res.end(JSON.stringify({ backends: [{ functionTriggers: triggers }] }));
      } else {
        healthPaths.push(path);
        res.statusCode = healthStatus;
        res.end('worker says so');
      }
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(() => new Promise((done) => server.close(done)));

  const env = (): NodeJS.ProcessEnv => ({
    NODE_ENV: 'test',
    FIREBASE_PROJECT_ID: 'demo-erp',
    FIREBASE_EMULATOR_HUB: host,
  });

  it('asks every Firestore trigger and callable for its health, and nothing else', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f'].map((s) => `on${s}Changed`);
    triggers = [
      ...names.map(firestore),
      { name: 'aCallable', region: 'us-central1', labels: { 'deployment-callable': 'true' } },
      { name: 'anHttpFunction', region: 'us-central1', labels: {} },
      {
        name: 'onUpload',
        region: 'us-central1',
        eventTrigger: { eventType: 'google.cloud.storage.object.v1.finalized' },
      },
    ];

    expect(await warmEmulatorFunctions(env())).toEqual([...names, 'aCallable']);
    expect(healthPaths.sort()).toEqual([
      '/demo-erp/us-central1/aCallable/__/health',
      ...names.map((name) => `/demo-erp/us-central1/${name}-0/__/health`),
    ]);
  });

  it('fails the setup, naming the trigger, when one does not start', async () => {
    triggers = [firestore('onPedidoChanged')];
    healthStatus = 500;
    await expect(warmEmulatorFunctions(env())).rejects.toThrow(
      /onPedidoChanged did not start: HTTP 500 worker says so/,
    );
  });

  it('has nothing to warm when the functions emulator is not running', async () => {
    hasFunctions = false;
    expect(await warmEmulatorFunctions(env())).toEqual([]);
  });

  it('refuses to skip silently when the hub address is missing', async () => {
    await expect(warmEmulatorFunctions({ NODE_ENV: 'test' })).rejects.toThrow(
      /FIREBASE_EMULATOR_HUB/,
    );
  });
});
