/**
 * Seed sample clientes — each with one or more endereços — so the
 * "find a client by address" search can be exercised manually.
 *
 * Docs are written to the real `clientes` collection (and the
 * `clientes/{id}/enderecos` subcollection the search scans) under
 * DETERMINISTIC ids — `seedClienteId(cpf_cnpj)` and `seedEnderecoId(index)` —
 * so re-seeding overwrites instead of adding six more clientes per run, and
 * `--clean` finds them BY KEY. Every seeded cliente still carries
 * `observacoesInternas = SEED_MARKER` so a human scanning the table can tell
 * demo data apart from real records.
 *
 * ⚠️ `--clean` used to find them with `where('observacoesInternas','==',…)`.
 * No index serves that equality on `clientes`, so on Firestore Enterprise it
 * silently full-scanned the whole collection to find six docs. Do NOT add a
 * `clientes(observacoesInternas)` index to bring it back: every production
 * cliente write would pay for it to serve a dev script.
 *
 * Usage:
 *   FIREBASE_SERVICE_ACCOUNT='<service-account-json>' \
 *   FIREBASE_PROJECT_ID='<project>' \
 *   pnpm --filter @delfrance/test-fixtures seed-clientes
 *
 *   # remove the seeded data again
 *   pnpm --filter @delfrance/test-fixtures seed-clientes --clean
 */
import { buildClienteBuscaPatch } from '@delfrance/schemas';
import { db } from './admin';

/**
 * Written to `observacoesInternas` on every seeded cliente, for human eyes
 * only. `--clean` does NOT query on it (see the module docblock) — it deletes
 * by the deterministic ids below.
 */
export const SEED_MARKER = 'seed:clientes-com-enderecos';

/** Doc id of a seeded cliente — a pure function of its (unique) CPF/CNPJ. */
export function seedClienteId(cpfCnpj: string): string {
  return `seed-clientes-${cpfCnpj}`;
}

/** Doc id of a seeded cliente's endereço — its position in the sample. */
export function seedEnderecoId(index: number): string {
  return `seed-${index}`;
}

export interface SeedEndereco {
  logradouro: string;
  numero: string;
  bairro: string;
  cep: string;
  cidade: string;
  estado: string;
  complemento?: string;
}

export interface SeedCliente {
  nome: string;
  /** '0' = Pessoa Física, '1' = Pessoa Jurídica. */
  tipo: '0' | '1';
  cpf_cnpj: string;
  email: string | null;
  enderecos: SeedEndereco[];
}

/**
 * Fixed sample — addresses span several cities/streets so the search has
 * obvious things to match (e.g. search "Paulista", "Copacabana", "Curitiba").
 */
export const SAMPLE_CLIENTES: readonly SeedCliente[] = [
  {
    nome: 'Padaria Pão Quente',
    tipo: '1',
    cpf_cnpj: '11222333000181',
    email: 'contato@paoquente.example.com',
    enderecos: [
      {
        logradouro: 'Avenida Paulista',
        numero: '1000',
        bairro: 'Bela Vista',
        cep: '01310100',
        cidade: 'São Paulo',
        estado: 'SP',
      },
    ],
  },
  {
    nome: 'Maria Oliveira',
    tipo: '0',
    cpf_cnpj: '39053344705',
    email: 'maria.oliveira@example.com',
    enderecos: [
      {
        logradouro: 'Rua das Laranjeiras',
        numero: '250',
        bairro: 'Laranjeiras',
        cep: '22240003',
        cidade: 'Rio de Janeiro',
        estado: 'RJ',
      },
      {
        logradouro: 'Avenida Atlântica',
        numero: '1702',
        bairro: 'Copacabana',
        cep: '22021001',
        cidade: 'Rio de Janeiro',
        estado: 'RJ',
        complemento: 'Apto 802',
      },
    ],
  },
  {
    nome: 'Ferragens Minas Ltda',
    tipo: '1',
    cpf_cnpj: '47960950000121',
    email: 'vendas@ferragensminas.example.com',
    enderecos: [
      {
        logradouro: 'Avenida Afonso Pena',
        numero: '4000',
        bairro: 'Funcionários',
        cep: '30130009',
        cidade: 'Belo Horizonte',
        estado: 'MG',
      },
    ],
  },
  {
    nome: 'João Pereira',
    tipo: '0',
    cpf_cnpj: '30621143049',
    email: null,
    enderecos: [
      {
        logradouro: 'Rua XV de Novembro',
        numero: '88',
        bairro: 'Centro',
        cep: '80020310',
        cidade: 'Curitiba',
        estado: 'PR',
      },
    ],
  },
  {
    nome: 'Sul Distribuidora',
    tipo: '1',
    cpf_cnpj: '08402398000170',
    email: 'comercial@suldistribuidora.example.com',
    enderecos: [
      {
        logradouro: 'Avenida Borges de Medeiros',
        numero: '1501',
        bairro: 'Centro Histórico',
        cep: '90119900',
        cidade: 'Porto Alegre',
        estado: 'RS',
      },
      {
        logradouro: 'Rua dos Andradas',
        numero: '300',
        bairro: 'Centro Histórico',
        cep: '90020007',
        cidade: 'Porto Alegre',
        estado: 'RS',
      },
    ],
  },
  {
    nome: 'Ana Costa',
    tipo: '0',
    cpf_cnpj: '52998224725',
    email: 'ana.costa@example.com',
    enderecos: [
      {
        logradouro: 'Avenida Sete de Setembro',
        numero: '1200',
        bairro: 'Campo Grande',
        cep: '40080001',
        cidade: 'Salvador',
        estado: 'BA',
      },
    ],
  },
];

export interface SeedClientesResult {
  clientes: number;
  enderecos: number;
}

/**
 * Write the `SAMPLE_CLIENTES` to the `clientes` collection, each cliente plus
 * its endereços committed together in one batch. Returns how many docs landed.
 * Idempotent: fixed ids, plain `set()` overwrites.
 */
export async function seedClientesComEnderecos(): Promise<SeedClientesResult> {
  const firestore = db();
  const clientesCol = firestore.collection('clientes');
  // cliente.timestamp is milliseconds since epoch (numeric-epoch standard).
  const now = Date.now();
  let enderecos = 0;

  for (const sample of SAMPLE_CLIENTES) {
    const batch = firestore.batch();
    const clienteRef = clientesCol.doc(seedClienteId(sample.cpf_cnpj));
    batch.set(clienteRef, {
      tipo: sample.tipo,
      nome: sample.nome,
      cpf_cnpj: sample.cpf_cnpj,
      idEstrangeiro: null,
      ie: null,
      imun: null,
      isUF: null,
      email: sample.email,
      telefone: null,
      observacoesInternas: SEED_MARKER,
      timestamp: now,
      // Stamped so the seeded clientes appear in `/clientes`, whose default
      // query orders by `ultimaModificacao desc` (docs missing it are skipped).
      ultimaModificacao: now,
      userCliente: null,
      ...buildClienteBuscaPatch({ nome: sample.nome, telefone: null }),
    });
    for (const [index, endereco] of sample.enderecos.entries()) {
      batch.set(clienteRef.collection('enderecos').doc(seedEnderecoId(index)), {
        idExterno: null,
        logradouro: endereco.logradouro,
        numero: endereco.numero,
        bairro: endereco.bairro,
        complemento: endereco.complemento ?? null,
        cep: endereco.cep,
        codigoMunicipio: null,
        cidade: endereco.cidade,
        estado: endereco.estado,
        cPais: null,
        pais: null,
        nome: null,
        cpf_cnpj: null,
        rg: null,
        ie: null,
        imun: null,
        email: null,
        telefone: null,
      });
      enderecos += 1;
    }
    await batch.commit();
  }

  return { clientes: SAMPLE_CLIENTES.length, enderecos };
}

/**
 * Delete every cliente this script seeded together with its `enderecos`
 * subdocs — Firestore does not cascade.
 *
 * Found BY KEY: one `getAll` over the six deterministic refs, then a read of
 * each existing parent's own `enderecos` subcollection (bounded to that
 * parent — every endereço under it goes, including one a human added through
 * the UI). Cost is constant in the size of `clientes`; nothing is scanned.
 *
 * Clientes seeded BEFORE the ids became deterministic (random
 * `clientes.doc()` ids) are not found here. Staging is disposable: re-seed it,
 * or remove those once by hand.
 */
export async function cleanupClientesComEnderecos(): Promise<SeedClientesResult> {
  const firestore = db();
  const refs = SAMPLE_CLIENTES.map((sample) =>
    firestore.collection('clientes').doc(seedClienteId(sample.cpf_cnpj)),
  );
  const snaps = await firestore.getAll(...refs);

  let clientes = 0;
  let enderecos = 0;
  for (const clienteDoc of snaps) {
    if (!clienteDoc.exists) continue;
    const enderecoSnap = await clienteDoc.ref.collection('enderecos').get();
    const batch = firestore.batch();
    for (const enderecoDoc of enderecoSnap.docs) {
      batch.delete(enderecoDoc.ref);
      enderecos += 1;
    }
    batch.delete(clienteDoc.ref);
    await batch.commit();
    clientes += 1;
  }

  return { clientes, enderecos };
}

// Invoked via `tsx src/seed-clientes.ts` (see package.json scripts).
const isDirectInvocation =
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('seed-clientes.ts') ||
  process.argv[1]?.endsWith('seed-clientes.js');

if (isDirectInvocation) {
  const clean = process.argv.slice(2).includes('--clean');
  const run = clean ? cleanupClientesComEnderecos() : seedClientesComEnderecos();
  run
    .then(({ clientes, enderecos }) => {
      const verb = clean ? 'removed' : 'wrote';
      // eslint-disable-next-line no-console
      console.log(`[seed-clientes] ${verb} ${clientes} cliente(s) and ${enderecos} endereço(s)`);
    })
    .catch((err: unknown) => {
      console.error(err);
      process.exit(1);
    });
}
