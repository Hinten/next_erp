/**
 * Mock-data seeding for the TableView/ObjectView e2e suites. Writes docs
 * straight to Firestore via the Admin SDK (bypassing rules), then sweeps
 * them out by `nome` prefix afterwards.
 *
 * Every test doc — seeded here OR created through the UI during a test —
 * has its `nome` start with the run- and worker-scoped prefix from
 * `e2ePrefix()`, so a single prefix sweep cleans the whole suite without
 * tracking ids.
 */
import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import {
  CANAL_PROBLEMA_ANUNCIO,
  PROBLEMAS_ANUNCIO_COLLECTION_PATH,
  idProblemaAnuncio,
  type EfeitoProblemaAnuncio,
  CANAL_AVISO,
  buildClienteBuscaPatch,
  clienteSchema,
  ESTADO_ENVIO,
  ESTADO_FRETE,
  ESTADO_PEDIDO,
  FORMA_PAGAMENTO,
  INTEGRACAO_FRETE,
  integracaoSchema,
  INTEGRACAO_TIPO,
  ESTADO_ANUNCIO_SHOPEE,
  linhaDeMarcaParaGravarShopee,
  motivoRecusaMarcaShopee,
  PRODUTO_EXTRA_DATA_DOC_ID,
  produtoExtraDataSchema,
  produtoShopeeLinkSchema,
  SHOPEE_ITEM_STATUS,
  MODALIDADE_FRETE,
  MODO_LINK_PAGAMENTO,
  preimagemPedidoLi,
  seedFreteInicial,
  SEVERIDADE_AVISO,
  STATUS_LINK_PAGAMENTO,
  STATUS_PAGAMENTO,
  TIPO_AVISO,
  type MarcaDto,
  type MlSizeChart,
  type Mensagem,
  TIPO_INTEGRACAO_PGTO,
  VINCULO_INT_FRETE_CONTA,
  whatsappIdentidadeSchema,
} from '@delfrance/schemas';
import { millisToMicros } from '@delfrance/core/datetime';
import { escreverAviso, resolverAviso } from '@delfrance/data/admin/avisos';
import { gravarProblemaAnuncio } from '@delfrance/data/admin/problemas-anuncio';
import { db } from '@delfrance/test-fixtures';
import { getRunId, workerIndex } from './run-id';
import { ETIQUETA_CORES } from '../../lib/chat/etiquetaCores';

/** High Unicode code point — upper bound for a Firestore prefix range query. */
const PREFIX_MAX = String.fromCharCode(0xffff);

/**
 * Run-scoped, worker-scoped, tag-scoped `nome` prefix. The run id keeps
 * parallel CI runs from clobbering each other; the worker index keeps a RETRY
 * from being clobbered by the attempt it replaces; the tag separates suites
 * (cli / cat).
 *
 * ⚠️ Both the worker segment and its POSITION are load-bearing.
 *
 * The worker segment exists because Playwright runs each retry of a
 * `describe.serial` group in a fresh worker while the previous worker is still
 * draining its `afterAll` — and it does NOT serialize the two. With a prefix
 * that was only run-scoped, the dying worker's prefix sweep deleted the
 * fixtures the retry had just re-seeded, so the retry loaded a pedido whose
 * produto no longer existed and every expected row came up "Produto não
 * encontrado". Observed on run 31718522686: two of the three attempts of
 * `despacho-checkout.vendas` died that way, ~7.5s apart, each missing a
 * DIFFERENT seeded doc. `TEST_WORKER_INDEX` changes on every retry, so the
 * namespaces are now disjoint and a late sweep can only reach its own.
 *
 * The segment goes BEFORE the tag because the sweep is a `>= p && < p+￿`
 * range, i.e. a plain startsWith, and the worker index is not fixed-width.
 * Tag-last, worker 3's `e2e-<run>-chk-w3` is a string prefix of worker 31's
 * `e2e-<run>-chk-w31`, so w3's cleanup deletes w31's fixtures — the same bug
 * one level down. Worker-first, the `-` before the tag bounds the range and
 * they stay disjoint. Double digits are reachable: the index counts up across
 * retries, not just to `workers: 4` (run 31718522686 reached w6).
 *
 * It also fixes a second, pre-existing hazard: several tags are string prefixes
 * of another (`ped` ⊂ `pedpag` / `peddev` / `ped-estoque`, `ml` ⊂ `mlpub`,
 * `nfe` ⊂ `nfelock`, …), so `pedidos.vendas`'s cleanup used to delete
 * `pedidos-pagamento.vendas`'s produtos whenever the two ran concurrently.
 * Distinct workers now keep them apart; two specs sharing a worker still share
 * that hazard, but they run strictly sequentially, so their hooks cannot
 * interleave.
 *
 * ⚠️ Their delete TRIGGERS still can: `onProdutoDeleted` and
 * `cascadeCaroGenerico` delete the document itself, sometimes many seconds after
 * the cleanup, so a second spec with the same tag loses the document it has just
 * seeded. Every tag must therefore be unique within its Playwright project
 * (enforced by `spec-conventions.test.ts`).
 *
 * Still `e2e-<runId>-`-prefixed, so the run-level sweeps in `stale-sweep.ts`
 * (`sweepCurrentRunFixtures`, `reclaimPredecessorRun`) keep matching and a
 * worker that dies before `afterAll` is still reclaimed at end of run.
 */
export function e2ePrefix(tag: string): string {
  return `e2e-${getRunId()}-w${workerIndex()}-${tag}`;
}

const pad = (n: number): string => String(n).padStart(3, '0');

/**
 * Checksum-valid CPF derived from a sequence number — `clienteSchema` now
 * validates CPF/CNPJ check digits, so editing a seeded row through
 * ObjectView would fail with an arbitrary 11-digit string. Mirrors the
 * mod-11 algorithm in `@delfrance/core/documents`.
 */
export function validTestCpf(i: number): string {
  const base = String(100000000 + i); // 9 digits
  const dv = (digits: string): number => {
    let sum = 0;
    for (let k = 0; k < digits.length; k += 1) {
      sum += Number(digits[k]) * (digits.length + 1 - k);
    }
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  const dv1 = dv(base);
  const dv2 = dv(`${base}${dv1}`);
  return `${base}${dv1}${dv2}`;
}

/**
 * Last `n` digits derived from the run id. Identity values the quick-create
 * dedup queries see (CPF/CNPJ, telefone) must be unique per run: the staging
 * `clientes` collection is shared across runs — isolation is by `nome`
 * prefix only — and also holds long-lived dev seeds, so a fixed document
 * number would trip the modal's blocking dedup. Pads with '7' when the run
 * id has too few digits (the local base36 fallback).
 */
export function runDigits(n: number): string {
  const digits = getRunId().replace(/\D/g, '') || String(Date.now());
  return digits.padStart(n, '7').slice(-n);
}

/**
 * Checksum-valid CNPJ derived from a digit string — same rationale as
 * `validTestCpf`, with the CNPJ mod-11 weight vectors.
 */
export function validTestCnpj(seedDigits: string): string {
  const base = seedDigits.replace(/\D/g, '').padStart(12, '7').slice(-12);
  const dv = (digits: string, weights: number[]): number => {
    let sum = 0;
    for (let k = 0; k < weights.length; k += 1) {
      sum += Number(digits[k]) * weights[k]!;
    }
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  const dv1Weights = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const dv1 = dv(base, dv1Weights);
  const dv2 = dv(`${base}${dv1}`, [6, ...dv1Weights]);
  return `${base}${dv1}${dv2}`;
}

/**
 * The CNPJ for seeded filial `i` — checksum-VALID, and it has to be.
 *
 * ⚠️ This used to be `String(10000000000000 + i)`, which is not a real CNPJ.
 * That was harmless only while nothing validated our own emitente: #1619 put a
 * checksum on `filialFormSchema`, and an invalid stored CNPJ then blocks
 * saving the filial at all — so `filiais.cadastros.e2e.spec.ts`'s "edits a
 * filial and saves" failed on the CNPJ field while editing the Nome Fantasia.
 * A seed that cannot be saved back through the form is not a valid fixture.
 *
 * ⚠️ The seed passed to `validTestCnpj` must be **12 digits**: it keeps the
 * LAST 12 characters, so a 14-digit seed loses its leading digits and every
 * filial collapses to `0000000000xx`. `100000000000 + i` keeps the values
 * recognisable as the old `10000000000i` family and distinct per `i`.
 */
export function filialSeedCnpj(i: number): string {
  return validTestCnpj(String(100000000000 + i));
}

/**
 * The CNPJ every fixture cliente carries — run- AND worker-scoped.
 *
 * ⚠️ The worker half is what keeps the quick-create dedup spec honest, and it
 * is a SEPARATE axis from {@link e2ePrefix}: a doc *id* is prefix-derived, but
 * an *identity* value is not, so scoping one does not scope the other.
 *
 * `seedPedidoFixtures` alone is called by seven specs, and five of those plus
 * `imp` / `chk` / `anex` all sit in the **vendas** lane, each seeding its own
 * `<prefix>-cli-001`. Run-scoped only, all of them carry the SAME CNPJ, and
 * `checkClienteDuplicates` queries `where('cpf_cnpj','==',x)` with **no
 * `orderBy`** and `CANDIDATE_LIMIT = 5` (`lib/clientes/dedup.ts:158`) — so the
 * blocking list comes back in **key order** and the modal renders one
 * "Usar cliente existente" row per candidate. `pedidos.vendas`'s dedup test
 * takes `.first()` and then asserts its OWN fixture name, so it depends on
 * winning that ordering, and with enough live copies its cliente falls outside
 * the 5-row window entirely.
 *
 * Worker-scoping makes the spec's own comment true for the first time —
 * "exactly ONE blocking candidate". Only one spec runs per worker at a time and
 * its `afterAll` precedes the next spec's `beforeAll` in that same process, so
 * at most one live cliente can carry any given CNPJ.
 *
 * `validTestCnpj` recomputes the check digits, so any 12-digit seed stays
 * valid; a double-digit worker index just shifts the run half left by one.
 */
export function fixtureClienteCnpj(): string {
  return validTestCnpj(`${runDigits(10)}${workerIndex().padStart(2, '0')}`);
}

/**
 * Seed `n` cliente docs. `nome` = `<prefix>-NNN`; `tipo`, `cpf_cnpj` and
 * `email` are varied so filter/sort tests have something to bite on.
 *
 * `ultimaModificacao` is stamped with a distinct, increasing value per row
 * (`Date.now() + i`): the `/clientes` default query orders by it descending, so
 * without it these docs would be skipped entirely (Firestore drops docs missing
 * the orderBy field). The increment also makes the default order deterministic —
 * the highest `i` sorts first.
 */
export async function seedClientes(
  prefix: string,
  n: number,
  registro?: (i: number) => { nome?: string; telefone?: string; telefonesAdicionais?: string[] },
): Promise<void> {
  const tipos = ['0', '1', '2'] as const;
  const col = db().collection('clientes');
  const batch = db().batch();
  for (let i = 1; i <= n; i += 1) {
    const overrides = registro?.(i);
    const nome = overrides?.nome ?? `${prefix}-${pad(i)}`;
    const telefone = overrides?.telefone ?? null;
    batch.set(col.doc(`${prefix}-${pad(i)}`), {
      tipo: tipos[i % tipos.length],
      nome,
      cpf_cnpj: validTestCpf(i),
      idEstrangeiro: null,
      ie: null,
      imun: null,
      isUF: null,
      email: i % 2 === 0 ? `${prefix}-${pad(i)}@example.com` : null,
      telefone,
      observacoesInternas: null,
      timestamp: Date.now(),
      ultimaModificacao: Date.now() + i,
      userCliente: null,
      ...overrides,
      ...buildClienteBuscaPatch({ nome, telefone }),
    });
  }
  await batch.commit();
}

/**
 * Seed `n` categoria docs. `permiteCadastro` alternates so the boolean
 * column filter has both states.
 */
export async function seedCategorias(prefix: string, n: number): Promise<void> {
  const col = db().collection('categorias');
  const batch = db().batch();
  for (let i = 1; i <= n; i += 1) {
    batch.set(col.doc(`${prefix}-${pad(i)}`), {
      nome: `${prefix}-${pad(i)}`,
      nomeCompleto: i % 2 === 0 ? `${prefix}-${pad(i)} completo` : null,
      permiteCadastro: i % 2 === 0,
      categoriaGoogleId: null,
      categoriaPaiOuterRef: null,
      timestamp: Date.now(),
    });
  }
  await batch.commit();
}

/**
 * Seed `n` deposito docs. `ativo` alternates so the boolean column filter
 * has both states to bite on.
 */
export async function seedDepositos(prefix: string, n: number): Promise<void> {
  const col = db().collection('depositos');
  const batch = db().batch();
  for (let i = 1; i <= n; i += 1) {
    batch.set(col.doc(`${prefix}-${pad(i)}`), {
      nome: `${prefix}-${pad(i)}`,
      ativo: i % 2 === 0,
      timestamp: Date.now(),
    });
  }
  await batch.commit();
}

/**
 * Seed `n` `metodo_pgto` (Mercado Pago account) docs. `hasLinkPagamento` and
 * `user_id` alternate so the boolean/connection-hint columns have both
 * states — a null `user_id` is the "Não conectada" state the panel and the
 * list column render for an account that hasn't completed OAuth yet.
 */
export async function seedMetodoPagamento(prefix: string, n: number): Promise<void> {
  const col = db().collection('metodo_pgto');
  const batch = db().batch();
  for (let i = 1; i <= n; i += 1) {
    batch.set(col.doc(`${prefix}-${pad(i)}`), {
      tipo: 1,
      nome: `${prefix}-${pad(i)}`,
      hasLinkPagamento: i % 2 === 0,
      user_id: i % 2 === 0 ? 900_000_000 + i : null,
      dataCadastro: Date.now() * 1000,
    });
  }
  await batch.commit();
}

/** Teardown for `seedMetodoPagamento`. */
export async function cleanupMetodoPagamento(prefix: string): Promise<void> {
  await cleanupByNamePrefix('metodo_pgto', prefix);
}

/**
 * Seed `n` tabela-de-medidas (`tabMedi`) docs. `codigo`/`descricao` alternate
 * null/string so the Nome/Código columns and filters have something to bite
 * on. `dataCadastro` is ms-epoch (the Flutter wire format).
 */
export async function seedMedidas(prefix: string, n: number): Promise<void> {
  const col = db().collection('tabMedi');
  const batch = db().batch();
  for (let i = 1; i <= n; i += 1) {
    batch.set(col.doc(`${prefix}-${pad(i)}`), {
      nome: `${prefix}-${pad(i)}`,
      codigo: i % 2 === 0 ? `COD-${pad(i)}` : null,
      descricao: i % 3 === 0 ? `${prefix}-${pad(i)} descrição` : null,
      fotosArquivosIds: null,
      fotos: null,
      tabelasDeMedidasMercadoLivre: null,
      tabelasMedidasShopee: null,
      dataCadastro: Date.now(),
      ultimaModificacao: null,
    });
  }
  await batch.commit();
}

/**
 * Seed exactly one `tabMedi` doc (`<prefix>-mkt`) carrying NON-empty
 * marketplace maps — a Mercado Livre chart (keyed by ML conta id) and a Shopee
 * size-chart reference (keyed by Shopee conta id). The ML map is written by its
 * own tab and never enters the form; the Shopee map IS a form field now (the
 * edit page's Shopee tab, staged and saved with the tabela), but editing any
 * other field must not dirty it — both must survive such an edit untouched; the
 * returned maps let the spec assert byte-equality.
 */
export async function seedMedidaComMarketplace(prefix: string): Promise<{
  id: string;
  nome: string;
  mercadoLivre: Record<string, unknown>;
  shopee: Record<string, unknown>;
}> {
  const id = `${prefix}-mkt`;
  const nome = `${prefix}-mkt`;
  // Reference-only fixture; no Storage bytes or arquivo anchor are created.
  const photoId = `${id}_source-photo`;
  const mercadoLivre = {
    'conta-ml-1': {
      tabelas: [{ id: '1594439', nome: 'Chart A', domain_id: 'MLB-PANTS', rows: [] }],
    },
  };
  const shopee = {
    'conta-shopee-1': [{ categoryId: 11012, size_chart_id: 700024639, name: 'Camisetas' }],
  };
  await db()
    .collection('tabMedi')
    .doc(id)
    .set({
      nome,
      codigo: 'MKT-001',
      descricao: null,
      fotosArquivosIds: [photoId],
      fotos: [{ arquivoOuterRef: `documents/arquivos/${photoId}` }],
      tabelasDeMedidasMercadoLivre: mercadoLivre,
      tabelasMedidasShopee: shopee,
      dataCadastro: Date.now(),
      ultimaModificacao: null,
    });
  return { id, nome, mercadoLivre, shopee };
}

/** Full data of the first `tabMedi` doc named `nome`, or null. */
export async function getTabMediByName(nome: string): Promise<Record<string, unknown> | null> {
  const snap = await db().collection('tabMedi').where('nome', '==', nome).limit(1).get();
  const data = snap.docs[0]?.data();
  return data ? (data as Record<string, unknown>) : null;
}

/** Full data of the `tabMedi` doc `id`, or null (an Admin read — strongly consistent). */
export async function getTabMediById(id: string): Promise<Record<string, unknown> | null> {
  const data = (await db().collection('tabMedi').doc(id).get()).data();
  return data ? (data as Record<string, unknown>) : null;
}

/**
 * The Shopee conta key `seedMedidaShopee` stores BESIDE the run's own conta. No
 * `integracao` doc carries it — it stands for a conta deleted after its pick,
 * which the medidas editor shows as one muted line and must keep verbatim.
 */
export const CONTA_SHOPEE_IRMA = 'conta-shopee-irma';

/**
 * The two marketplace maps of `seedMedidaShopee`'s first doc — exported so the
 * spec asserts against the SAME values the seed wrote, never a second copy.
 *
 * `tabelasMedidasShopee` is the legacy corpus shape (`{ categoryId,
 * size_chart_id, name }`, `name` = the CATEGORY's label at pick time). The run's
 * conta holds two picks for ONE category, so the second is the one the selection
 * rule ignores (first match wins); the sibling key holds one pick of its own.
 * The chart ids are Shopee's own published doc-sample ids, never a real shop's.
 */
export function mapasMedidaShopee(integracaoId: string): {
  shopee: Record<string, Array<{ categoryId: number; size_chart_id: number; name: string }>>;
  mercadoLivre: Record<string, unknown>;
} {
  return {
    shopee: {
      [integracaoId]: [
        { categoryId: 100087, size_chart_id: 700024639, name: 'Camisetas' },
        { categoryId: 100087, size_chart_id: 700024641, name: '(Cópia) Camisetas' },
      ],
      [CONTA_SHOPEE_IRMA]: [{ categoryId: 400055, size_chart_id: 700024613, name: 'Calças' }],
    },
    mercadoLivre: {
      'conta-ml-1': {
        tabelas: [{ id: '1594439', nome: 'Chart A', domain_id: 'MLB-PANTS', rows: [] }],
      },
    },
  };
}

/**
 * Seed the two `tabMedi` docs the medidas editor's **Shopee** tab spec drives,
 * for the Shopee conta `integracaoId` (seeded by `seedShopeeFixtures`):
 *
 *  - `comMapa` — {@link mapasMedidaShopee}: this conta's two picks, the sibling
 *    key's pick and a Mercado Livre map, so a save can be checked for touching
 *    only this conta's list;
 *  - `semMapa` — `tabelasMedidasShopee: null`, the state of every tabela nobody
 *    has picked a Shopee chart for yet.
 *
 * The id IS the `nome`, so the prefix sweep removes both.
 */
export async function seedMedidaShopee(
  prefix: string,
  integracaoId: string,
): Promise<{ comMapa: string; semMapa: string }> {
  const comMapa = `${prefix}-shopee`;
  const semMapa = `${prefix}-shopee-vazia`;
  const { shopee, mercadoLivre } = mapasMedidaShopee(integracaoId);
  const base = {
    codigo: null,
    descricao: null,
    fotosArquivosIds: null,
    fotos: null,
    dataCadastro: Date.now(),
    ultimaModificacao: null,
  };
  const batch = db().batch();
  batch.set(db().collection('tabMedi').doc(comMapa), {
    ...base,
    nome: comMapa,
    tabelasDeMedidasMercadoLivre: mercadoLivre,
    tabelasMedidasShopee: shopee,
  });
  batch.set(db().collection('tabMedi').doc(semMapa), {
    ...base,
    nome: semMapa,
    tabelasDeMedidasMercadoLivre: null,
    tabelasMedidasShopee: null,
  });
  await batch.commit();
  return { comMapa, semMapa };
}

/**
 * Seed one tabMedi carrying two Mercado Livre charts keyed by the given
 * integração id, so the medidas editor's Mercado Livre tab renders a conta card
 * without a live ML backend:
 *
 *  - a SENT guia ("Enviada") with two size rows carrying real BODY_MEASURE
 *    values, so both the "2 tamanhos" summary and the measurement grid are
 *    assertable;
 *  - a second guia stamped `exclusaoSolicitadaEm`, the state a chart sits in
 *    while ML decides (up to 24h) whether it is still linked to a listing.
 */
export async function seedMedidaMlChart(
  prefix: string,
  integracaoId: string,
): Promise<{ id: string; nome: string; chartNome: string; excluindoNome: string }> {
  const id = `${prefix}-mlchart`;
  const nome = `${prefix}-mlchart`;
  const chartNome = `${prefix}-guia`;
  const excluindoNome = `${prefix}-excluindo`;
  await db()
    .collection('tabMedi')
    .doc(id)
    .set({
      nome,
      codigo: null,
      descricao: null,
      fotosArquivosIds: null,
      fotos: null,
      tabelasDeMedidasMercadoLivre: {
        [integracaoId]: {
          tabelas: [
            {
              id: '1594439',
              nome: chartNome,
              domain_id: 'MLB-T_SHIRTS',
              tipo: 'BODY_MEASURE',
              main_attribute_id: 'SIZE',
              attributes: [{ id: 'GENDER', value_id: '339665', value_name: 'Feminino' }],
              main_attribute: [],
              rows: [
                {
                  varianteUid: 'documents/grupoDeVariacoes/g/variacoes/v-m',
                  id: '1594439:1',
                  attributes: [
                    { id: 'SIZE', value_name: 'M' },
                    { id: 'CHEST_CIRCUMFERENCE_FROM', value_name: '90', unit_id: 'cm' },
                    { id: 'CHEST_CIRCUMFERENCE_TO', value_name: '94', unit_id: 'cm' },
                  ],
                },
                {
                  varianteUid: 'documents/grupoDeVariacoes/g/variacoes/v-g',
                  id: '1594439:2',
                  attributes: [
                    { id: 'SIZE', value_name: 'G' },
                    { id: 'CHEST_CIRCUMFERENCE_FROM', value_name: '95', unit_id: 'cm' },
                    { id: 'CHEST_CIRCUMFERENCE_TO', value_name: '99', unit_id: 'cm' },
                  ],
                },
              ],
            },
            {
              id: '1594440',
              nome: excluindoNome,
              domain_id: 'MLB-T_SHIRTS',
              tipo: 'BODY_MEASURE',
              main_attribute_id: 'SIZE',
              attributes: [{ id: 'GENDER', value_id: '339665', value_name: 'Feminino' }],
              main_attribute: [],
              // Stamped by `requestSizeChartDeletion` once ML accepted the
              // removal REQUEST; the guia stays until a re-read confirms.
              exclusaoSolicitadaEm: Date.now(),
              rows: [
                {
                  varianteUid: 'documents/grupoDeVariacoes/g/variacoes/v-p',
                  id: '1594440:1',
                  attributes: [{ id: 'SIZE', value_name: 'P' }],
                },
              ],
            },
          ],
        },
      },
      tabelasMedidasShopee: null,
      dataCadastro: Date.now(),
      ultimaModificacao: null,
    });
  return { id, nome, chartNome, excluindoNome };
}

/** Isolated draft-deletion fixture; no chart in it is sent to Mercado Livre. */
export async function seedMedidaMlDraft(prefix: string, integracaoId: string) {
  const id = `${prefix}-draft`;
  const chart: MlSizeChart = {
    id: null,
    nome: `${prefix}-rascunho`,
    domain_id: 'MLB-T_SHIRTS',
    rows: [{ attributes: [{ id: 'SIZE', value_name: '01' }] }],
    legacy: { keep: true },
  };
  await db()
    .collection('tabMedi')
    .doc(id)
    .set({
      nome: id,
      codigo: null,
      descricao: 'Original',
      fotosArquivosIds: null,
      fotos: null,
      tabelasDeMedidasMercadoLivre: {
        [integracaoId]: { tabelas: [chart], metadata: 'keep' },
        outra: { tabelas: [], metadata: 'sibling' },
      },
      tabelasMedidasShopee: { loja: [{ size_chart_id: 42, categoryId: 10, name: 'Legada' }] },
      dataCadastro: Date.now(),
      ultimaModificacao: null,
    });
  return { id, chart };
}

/**
 * Seed exactly one ACTIVE deposito (`<prefix>-dep`, `ativo: true`) and return
 * its id + nome. The Estoque tab lists active depósitos ordered by `nome`
 * (bounded), so the seeded one shows as long as the shared collection stays
 * under that cap. `timestamp` is stamped only for parity with the other deposito
 * seeds (it does not affect the name-ordered list).
 */
export async function seedDepositoAtivo(prefix: string): Promise<{ id: string; nome: string }> {
  const id = `${prefix}-dep`;
  const nome = `${prefix}-dep`;
  await db().collection('depositos').doc(id).set({ nome, ativo: true, timestamp: Date.now() });
  return { id, nome };
}

/**
 * Full operação wire body (so `operacaoCollection`'s converter parses it on
 * read) with `seedOperacaoAtiva`'s saída defaults; `over` states a seed's
 * deltas from that baseline.
 */
function operacaoBody(nome: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    nome,
    naturezaDaOperacao: 'Venda',
    tipo: 1,
    ehServico: false,
    ehExterior: false,
    ehConsumidorFinal: true,
    padrao: true,
    ativo: true,
    movimentaEstoque: true,
    movimentaIndisponivelEstoque: true,
    ehFiscal: true,
    finNFe: 1,
    indPres: '2',
    indIntermed: '1',
    cfop: '5102',
    cfopInterestadual: '6102',
    origem: '0',
    NCM: null,
    CEST: null,
    unidade: 'UN',
    estadosDestino: null,
    estados: null,
    configuracaoICMS: null,
    configuracaoIPI: null,
    configuracaoPIS: null,
    configuracaoPISST: null,
    infCpl: null,
    timestamp: Date.now(),
    ...over,
  };
}

/**
 * Seed one ACTIVE + padrão Operação (`<prefix>-op`) — the Impostos tab lists
 * active operações and the produto imposto is scoped per operação. Full wire
 * shape so `operacaoCollection`'s converter parses it on read.
 */
export async function seedOperacaoAtiva(prefix: string): Promise<{ id: string; nome: string }> {
  const id = `${prefix}-op`;
  const nome = `${prefix}-op`;
  await db().collection('operacao').doc(id).set(operacaoBody(nome));
  return { id, nome };
}

/**
 * Seed one ACTIVE **entrada** operação (`tipo: 0`) able to emit a devolução
 * NF-e (`ehFiscal: true`, `finNFe: 4`) — the operação the devolução flows
 * resolve via the integração's `operacaoDevolucaoOuterRef` (or the entrada
 * default), and the only kind the entrada form's OperacaoPicker lists.
 * Mirrors `seedOperacaoAtiva`'s wire shape with entrada CFOPs. `padrao` stays
 * false so the shared staging `findOperacaoEntradaPadrao` fallback is not
 * hijacked from concurrent suites.
 */
export async function seedOperacaoEntrada(
  prefix: string,
  suffix = 'opdev',
): Promise<{ id: string; nome: string }> {
  const id = `${prefix}-${suffix}`;
  const nome = `${prefix}-${suffix}`;
  await db()
    .collection('operacao')
    .doc(id)
    .set(
      operacaoBody(nome, {
        naturezaDaOperacao: 'Devolução de venda',
        tipo: 0,
        padrao: false,
        finNFe: 4,
        cfop: '1202',
        cfopInterestadual: '2202',
      }),
    );
  return { id, nome };
}

/**
 * Seed `n` operação docs for the `/operacoes` CRUD suite. `tipo` alternates
 * entrada/saída and `movimentaEstoque`/`padrao` vary so the columns + sort have
 * something to bite on. Tax configs are omitted (now optional — the converter
 * parses without them).
 */
export async function seedOperacoes(prefix: string, n: number): Promise<void> {
  const col = db().collection('operacao');
  const batch = db().batch();
  for (let i = 1; i <= n; i += 1) {
    batch.set(col.doc(`${prefix}-${pad(i)}`), {
      nome: `${prefix}-${pad(i)}`,
      naturezaDaOperacao: `Venda ${pad(i)}`,
      tipo: i % 2 === 0 ? 1 : 0,
      ehServico: false,
      ehExterior: false,
      ehConsumidorFinal: true,
      padrao: i === 1,
      ativo: true,
      movimentaEstoque: i % 2 === 0,
      movimentaIndisponivelEstoque: true,
      ehFiscal: true,
      finNFe: 1,
      indPres: '2',
      indIntermed: '1',
      cfop: `510${i % 10}`,
      cfopInterestadual: `610${i % 10}`,
      origem: '0',
      NCM: null,
      CEST: null,
      unidade: 'UN',
      estadosDestino: null,
      estados: null,
      infCpl: null,
      timestamp: Date.now(),
    });
  }
  await batch.commit();
}

/** Full data of the first `operacao` doc named `nome`, or null. */
export async function getOperacaoByName(nome: string): Promise<Record<string, unknown> | null> {
  const snap = await db().collection('operacao').where('nome', '==', nome).limit(1).get();
  const data = snap.docs[0]?.data();
  return data ? (data as Record<string, unknown>) : null;
}

/**
 * Delete an operação and its `regras` subcollection (Firestore never
 * cascades). Sweeps every operação on the prefix + their macros.
 */
export async function cleanupOperacoes(prefix: string): Promise<void> {
  const snap = await db()
    .collection('operacao')
    .where('nome', '>=', prefix)
    .where('nome', '<', `${prefix}${PREFIX_MAX}`)
    .get();
  for (const opDoc of snap.docs) {
    const regras = await opDoc.ref.collection('regras').get();
    if (!regras.empty) {
      const b = db().batch();
      regras.docs.forEach((r) => b.delete(r.ref));
      await b.commit();
    }
  }
  await cleanupByNamePrefix('operacao', prefix);
}

/**
 * Seed `n` motivoIncidente docs. `ativo` alternates for the boolean filter.
 */
export async function seedMotivosIncidente(prefix: string, n: number): Promise<void> {
  const col = db().collection('motivosincidentes');
  const batch = db().batch();
  for (let i = 1; i <= n; i += 1) {
    batch.set(col.doc(`${prefix}-${pad(i)}`), {
      nome: `${prefix}-${pad(i)}`,
      ativo: i % 2 === 0,
    });
  }
  await batch.commit();
}

/**
 * Seed `n` bandeiraCartao docs. `bandeira` cycles through Visa/Mastercard/Elo
 * and `ehCredito` alternates, so the enum + boolean column filters have
 * something to bite on.
 */
export async function seedBandeirasCartao(prefix: string, n: number): Promise<void> {
  const bandeiras = ['01', '02', '06'] as const; // Visa, Mastercard, Elo
  const col = db().collection('bandeirasCartao');
  const batch = db().batch();
  for (let i = 1; i <= n; i += 1) {
    batch.set(col.doc(`${prefix}-${pad(i)}`), {
      ehCredito: i % 2 === 0,
      nome: `${prefix}-${pad(i)}`,
      cnpj_instituicao: null,
      bandeira: bandeiras[i % bandeiras.length],
      tarifa: 0,
      tarifaFixa: 0,
      maxParcelas: 1 + (i % 12),
      prazoRecebimento: 0,
      dataCadastro: Date.now(),
      ultimaModificacao: Date.now(),
    });
  }
  await batch.commit();
}

/**
 * Seed `n` filial docs. `razaoSocial` = `<prefix>-NNN`; `fantasia` alternates
 * null/string and the embedded `sede` carries a valid São Paulo address so
 * the nested-object ObjectView fieldset round-trips.
 */
export async function seedFiliais(prefix: string, n: number): Promise<void> {
  const col = db().collection('filiais');
  const batch = db().batch();
  for (let i = 1; i <= n; i += 1) {
    batch.set(col.doc(`${prefix}-${pad(i)}`), {
      razaoSocial: `${prefix}-${pad(i)}`,
      fantasia: i % 2 === 0 ? `${prefix}-${pad(i)} fantasia` : null,
      cnae: null,
      cnpj: filialSeedCnpj(i),
      ie: String(100000000 + i),
      iest: null,
      imun: null,
      sede: {
        idExterno: null,
        logradouro: 'Av. Teste',
        numero: String(i),
        bairro: 'Centro',
        complemento: null,
        cep: '01310100',
        codigoMunicipio: null,
        cidade: 'São Paulo',
        estado: 'SP',
        cPais: null,
        pais: null,
        nome: null,
        cpf_cnpj: null,
        rg: null,
        ie: null,
        imun: null,
        email: null,
        telefone: null,
      },
      timestamp: Date.now(),
    });
  }
  await batch.commit();
}

/**
 * Seed a small fixture set for a canais/<canal> suite: one filial, one
 * listaDePrecos, one deposito (each named `<prefix>-ref`), then `n`
 * Integracao docs with the given `tipo` referencing them. The returned ids
 * let tests pick the same docs in the `<CollectionSelect>` dropdowns during
 * the create flow. Shared by the Balcão (tipo 7) and Mercado Livre (tipo 1)
 * suites.
 */
async function seedIntegracaoFixtures(
  prefix: string,
  n: number,
  tipo: number,
): Promise<{ filialId: string; listaId: string; depositoId: string }> {
  const filialId = `${prefix}-ref-filial`;
  const listaId = `${prefix}-ref-lista`;
  const depositoId = `${prefix}-ref-deposito`;
  // filial / listaDePrecos / deposito / integracao below are all numeric-epoch
  // (ms) now — one Date.now() feeds them all.
  const now = Date.now();

  await db()
    .collection('filiais')
    .doc(filialId)
    .set({
      razaoSocial: `${prefix}-ref-filial`,
      fantasia: null,
      cnae: null,
      cnpj: '99999999999962',
      ie: '999999999',
      iest: null,
      imun: null,
      sede: {
        idExterno: null,
        logradouro: 'Av. Teste',
        numero: '1',
        bairro: 'Centro',
        complemento: null,
        cep: '01310100',
        codigoMunicipio: null,
        cidade: 'São Paulo',
        estado: 'SP',
        cPais: null,
        pais: null,
        nome: null,
        cpf_cnpj: null,
        rg: null,
        ie: null,
        imun: null,
        email: null,
        telefone: null,
      },
      timestamp: now,
    });

  await db()
    .collection('listaDePrecos')
    .doc(listaId)
    .set({
      nome: `${prefix}-ref-lista`,
      padrao: false,
      ativo: true,
      formulasCalculoPreco: null,
      formulasPorCategoria: null,
      timestamp: now,
      ultimaModificacao: now,
    });

  await db()
    .collection('depositos')
    .doc(depositoId)
    .set({
      nome: `${prefix}-ref-deposito`,
      ativo: true,
      timestamp: now,
    });

  const filialRef = db().collection('filiais').doc(filialId);
  const listaRef = db().collection('listaDePrecos').doc(listaId);
  const depositoRef = db().collection('depositos').doc(depositoId);

  const batch = db().batch();
  const col = db().collection('integracao');
  for (let i = 1; i <= n; i += 1) {
    batch.set(col.doc(`${prefix}-${pad(i)}`), {
      tipo,
      padrao: i === 1,
      nome: `${prefix}-${pad(i)}`,
      cpf_cnpj: null,
      idCadIntTran: null,
      ativo: i % 2 === 1,
      cor: null,
      modalidadeFreteImportacao: null,
      filialIntegracaoPedidoOuterRef: `documents/${filialRef.path}`,
      tabelaNormalOuterRef: `documents/${listaRef.path}`,
      tabelaPromocionalOuterRef: null,
      operacaoOuterRef: null,
      operacaoDevolucaoOuterRef: null,
      depositoOuterRef: `documents/${depositoRef.path}`,
      dataCadastro: now,
    });
  }
  await batch.commit();

  return { filialId, listaId, depositoId };
}

/** Balcão (tipo 7) fixture set — see `seedIntegracaoFixtures`. */
export async function seedBalcaoFixtures(
  prefix: string,
  n: number,
): Promise<{ filialId: string; listaId: string; depositoId: string }> {
  return seedIntegracaoFixtures(prefix, n, 7);
}

/** Mercado Livre (tipo 1) fixture set — see `seedIntegracaoFixtures`. */
export async function seedMercadoLivreFixtures(
  prefix: string,
  n: number,
): Promise<{ filialId: string; listaId: string; depositoId: string }> {
  return seedIntegracaoFixtures(prefix, n, 1);
}

/** Shopee (tipo 5) fixture set — see `seedIntegracaoFixtures`. */
export async function seedShopeeFixtures(
  prefix: string,
  n: number,
): Promise<{ filialId: string; listaId: string; depositoId: string }> {
  return seedIntegracaoFixtures(prefix, n, 5);
}

/** Loja Integrada (tipo 3) fixture set — see `seedIntegracaoFixtures`. */
export async function seedLojaIntegradaFixtures(
  prefix: string,
  n: number,
): Promise<{ filialId: string; listaId: string; depositoId: string }> {
  return seedIntegracaoFixtures(prefix, n, 3);
}

/**
 * The SP-API models' sandbox placeholder for a seller id — never a real seller.
 * The value the Amazon OAuth callback would write, shaped like one.
 */
const SELLING_PARTNER_ID_E2E = 'AXXXXXXXXXXXXX';

/**
 * Amazon (tipo 8) fixture set — see `seedIntegracaoFixtures` — whose FIRST conta
 * is bound to a seller. Its writer is the OAuth callback, through the Admin SDK
 * (the form shows it read-only), so the seed writes it the same way, never
 * through the UI.
 */
export async function seedAmazonFixtures(
  prefix: string,
  n: number,
): Promise<{
  filialId: string;
  listaId: string;
  depositoId: string;
  contaComVendedorId: string;
  sellingPartnerId: string;
}> {
  if (n < 1) {
    throw new Error('seedAmazonFixtures: n must be >= 1 — the first conta carries the seller');
  }
  const refs = await seedIntegracaoFixtures(prefix, n, 8);
  const contaComVendedorId = `${prefix}-${pad(1)}`;
  await db()
    .collection('integracao')
    .doc(contaComVendedorId)
    .update({ selling_partner_id: SELLING_PARTNER_ID_E2E });
  return { ...refs, contaComVendedorId, sellingPartnerId: SELLING_PARTNER_ID_E2E };
}

/**
 * WhatsApp (tipo 6) fixture set — see `seedIntegracaoFixtures`, then patches
 * each doc with the flat WhatsApp fields (#528) the `/canais/whatsapp`
 * screen reads: `numero` (the TableView column) and `wa_id`/`phoneNumberId`
 * (the account identity). Messaging/business-hours fields are left null — the
 * "business-hours field smoke" test edits them via the UI instead of asserting
 * on seeded values. (`verificado` is intentionally NOT seeded: the list no
 * longer renders a "Conexão" column — live status lives on the [id] panel.)
 */
export async function seedWhatsappFixtures(
  prefix: string,
  n: number,
): Promise<{ filialId: string; listaId: string; depositoId: string }> {
  const refs = await seedIntegracaoFixtures(prefix, n, 6);
  const batch = db().batch();
  const col = db().collection('integracao');
  for (let i = 1; i <= n; i += 1) {
    batch.update(col.doc(`${prefix}-${pad(i)}`), {
      wa_id: `${prefix}-wa-${pad(i)}`,
      phoneNumberId: `${prefix}-wa-${pad(i)}`,
      numero: `5511999${pad(i)}`,
      mensagem_automatica: null,
      mensagem_inatividade: null,
      horario_funcionamento: null,
    });
  }
  await batch.commit();
  return refs;
}

/**
 * Teardown for `seedIntegracaoFixtures`: sweeps the seeded Integracao +
 * fixture filial/listaDePrecos/deposito docs, including any UI-created
 * Integracao row sharing the run-scoped prefix.
 */
async function cleanupIntegracaoFixtures(prefix: string): Promise<void> {
  await Promise.all([
    cleanupByNamePrefix('integracao', prefix),
    cleanupByFieldPrefix('filiais', 'razaoSocial', prefix),
    cleanupByNamePrefix('listaDePrecos', prefix),
    cleanupByNamePrefix('depositos', prefix),
  ]);
}

/** Teardown for `seedBalcaoFixtures`. */
export async function cleanupBalcaoFixtures(prefix: string): Promise<void> {
  await cleanupIntegracaoFixtures(prefix);
}

/** Teardown for `seedMercadoLivreFixtures`. */
export async function cleanupMercadoLivreFixtures(prefix: string): Promise<void> {
  await cleanupIntegracaoFixtures(prefix);
}

/**
 * Every `brandshopee` row (the conta's brand shortlist, #1911 P9) under each
 * Shopee conta the prefix sweep is about to delete. A SUBCOLLECTION: deleting
 * the conta never cascades to it, and the sweep finds contas by `nome` — so
 * the rows must go BEFORE their conta does, or nothing would find them again.
 */
async function cleanupMarcasShopeeDasContas(prefix: string): Promise<void> {
  const contas = await db()
    .collection('integracao')
    .where('nome', '>=', prefix)
    .where('nome', '<', `${prefix}${PREFIX_MAX}`)
    .select()
    .get();
  await Promise.all(
    contas.docs.map(async (conta) => {
      const marcas = await conta.ref.collection('brandshopee').get();
      if (marcas.empty) return;
      const batch = db().batch();
      marcas.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }),
  );
}

/**
 * Teardown for `seedShopeeFixtures`, the contas' `brandshopee` rows first (see
 * {@link cleanupMarcasShopeeDasContas}). Only here: the sweep shared by every
 * channel stays parents-only.
 */
export async function cleanupShopeeFixtures(prefix: string): Promise<void> {
  await cleanupMarcasShopeeDasContas(prefix);
  await cleanupIntegracaoFixtures(prefix);
}

/**
 * Register ONE brand on a Shopee conta's shortlist,
 * `integracao/{integracaoId}/brandshopee` (#1911 P9), the way the conta's
 * Marcas section writes it: through `linhaDeMarcaParaGravarShopee`
 * (`@delfrance/schemas`, that section's writer rule), so the row sits at
 * `String(brand_id)` with exactly the three fields a new row stores, and a
 * fixture cannot drift from what a draft's brand picker (P10) reads. Throws
 * for a brand that rule refuses: a seed never holds a row the section could
 * not have written. Answers the row's doc id.
 *
 * Call it once `seedShopeeFixtures` has made the conta:
 * `cleanupShopeeFixtures` finds the rows THROUGH their conta (Firestore never
 * cascades), so a row under a conta that was never made is swept by nothing.
 */
export async function seedMarcaShopee(integracaoId: string, marca: MarcaDto): Promise<string> {
  const linha = linhaDeMarcaParaGravarShopee(marca);
  if (linha === null) {
    throw new Error(
      `seedMarcaShopee: brand ${String(marca.brandId)} refused (${String(motivoRecusaMarcaShopee(marca))})`,
    );
  }
  await db()
    .collection('integracao')
    .doc(integracaoId)
    .collection('brandshopee')
    .doc(linha.docId)
    .set(linha.data);
  return linha.docId;
}

/** Teardown for `seedLojaIntegradaFixtures`. */
export async function cleanupLojaIntegradaFixtures(prefix: string): Promise<void> {
  await cleanupIntegracaoFixtures(prefix);
}

/** Teardown for `seedAmazonFixtures`. */
export async function cleanupAmazonFixtures(prefix: string): Promise<void> {
  await cleanupIntegracaoFixtures(prefix);
}

/** Full data of the `integracao` doc `id`, or null (an Admin read — strongly consistent). */
export async function getIntegracaoById(id: string): Promise<Record<string, unknown> | null> {
  const data = (await db().collection('integracao').doc(id).get()).data();
  return data ? (data as Record<string, unknown>) : null;
}

/**
 * The `mapa` every conta of {@link seedLojaIntegradaFreteFixtures} starts with:
 * three schema-COMPLETE rows (all seven keys), so a save that rewrites the
 * array can be compared row by row — a row the operator did not touch must
 * come back byte-identical.
 */
export function mapaFreteLiE2e(): Record<string, unknown>[] {
  const linha = (n: number, code: string): Record<string, unknown> => ({
    nomeOriginal: `Forma ${n}`,
    idOriginal: `${1000 + n}---${code}`,
    observacao: `Origem: Pedido ${n}`,
    nomeTarget: null,
    targetData: null,
    integracaoUid: null,
    targetTipoIntegracao: INTEGRACAO_FRETE.outros,
  });
  return [linha(1, 'A'), linha(2, 'B'), linha(3, 'null')];
}

/** The deterministic id the server core gives a Loja Integrada conta's freight doc. */
export function intFreteIdDaContaLi(contaId: string): string {
  return `${VINCULO_INT_FRETE_CONTA.lojaIntegrada.prefixoDocId}-${contaId}`;
}

/**
 * Loja Integrada contas WITH their freight doc (step 20, #1826), for the conta
 * screen's "Mapeamento do Frete" / "Horário de Corte" tabs, plus the two
 * freight integrations a `mapa` row can be pointed at: a Motoboy and a Melhor
 * Envio account.
 *
 * ⚠️ The freight doc is written FIRST, at the server core's deterministic id,
 * with the canonical back-ref and the conta's mirrored values (`nome`, `ativo`,
 * filial, `dataCadastro`); only THEN is the conta written. So the suite holds
 * whether or not the conta trigger runs on the target project: a trigger finds
 * this doc by its back-ref, plans it in sync, and writes nothing — it never
 * creates a second one.
 */
export async function seedLojaIntegradaFreteFixtures(
  prefix: string,
  n: number,
): Promise<{ contaIds: string[]; motoboyId: string; melhorEnvioId: string }> {
  const filialId = `${prefix}-ref-filial`;
  const filialRef = `documents/filiais/${filialId}`;
  const dataCadastro = Date.now();
  const vinculo = VINCULO_INT_FRETE_CONTA.lojaIntegrada;

  await db()
    .collection('filiais')
    .doc(filialId)
    .set({
      razaoSocial: `${prefix}-ref-filial`,
      fantasia: null,
      cnae: null,
      cnpj: '99999999999962',
      ie: '999999999',
      iest: null,
      imun: null,
      sede: {
        idExterno: null,
        logradouro: 'Av. Teste',
        numero: '1',
        bairro: 'Centro',
        complemento: null,
        cep: '01310100',
        codigoMunicipio: null,
        cidade: 'São Paulo',
        estado: 'SP',
        cPais: null,
        pais: null,
        nome: null,
        cpf_cnpj: null,
        rg: null,
        ie: null,
        imun: null,
        email: null,
        telefone: null,
      },
      timestamp: dataCadastro,
    });

  const intFreteBase = {
    ativo: true,
    filialIntegracaoFreteOuterRef: filialRef,
    contaMercadoLivreMercadoEnviosOuterRef: null,
    contaShopeeFreteOuterRef: null,
    contaLojaIntegradaEnviosOuterRef: null,
    contaAmazonContaFreteAmazonOuterRef: null,
    enderecoDeOrigem: null,
    dataCadastro,
    ultimaModificacao: dataCadastro,
    mapa: null,
    faixaCep: null,
    horarioDeCorte: null,
    prazoExtra: 0,
    client_id: null,
    client_secret: null,
  };
  const motoboyId = `${prefix}-motoboy`;
  const melhorEnvioId = `${prefix}-me`;
  const alvos = db().batch();
  alvos.set(db().collection('int_frete').doc(motoboyId), {
    ...intFreteBase,
    tipo: INTEGRACAO_FRETE.motoboy,
    nome: motoboyId,
  });
  alvos.set(db().collection('int_frete').doc(melhorEnvioId), {
    ...intFreteBase,
    tipo: INTEGRACAO_FRETE.melhorEnvios,
    nome: melhorEnvioId,
  });
  await alvos.commit();

  const contaIds = Array.from({ length: n }, (_, i) => `${prefix}-${pad(i + 1)}`);
  const fretes = db().batch();
  for (const contaId of contaIds) {
    fretes.set(db().collection('int_frete').doc(intFreteIdDaContaLi(contaId)), {
      ...intFreteBase,
      tipo: vinculo.tipoFrete,
      nome: contaId,
      [vinculo.campoBackRef]: `documents/integracao/${contaId}`,
      mapa: mapaFreteLiE2e(),
    });
  }
  await fretes.commit();

  const contas = db().batch();
  for (const contaId of contaIds) {
    contas.set(db().collection('integracao').doc(contaId), {
      tipo: vinculo.tipoConta,
      padrao: false,
      nome: contaId,
      cpf_cnpj: null,
      idCadIntTran: null,
      ativo: true,
      cor: null,
      modalidadeFreteImportacao: null,
      filialIntegracaoPedidoOuterRef: filialRef,
      tabelaNormalOuterRef: null,
      tabelaPromocionalOuterRef: null,
      operacaoOuterRef: null,
      operacaoDevolucaoOuterRef: null,
      depositoOuterRef: null,
      dataCadastro,
    });
  }
  await contas.commit();

  return { contaIds, motoboyId, melhorEnvioId };
}

/** Teardown for `seedLojaIntegradaFreteFixtures` — every doc it wrote is named by the prefix. */
export async function cleanupLojaIntegradaFreteFixtures(prefix: string): Promise<void> {
  await Promise.all([
    cleanupByNamePrefix('integracao', prefix),
    cleanupByNamePrefix('int_frete', prefix),
    cleanupByFieldPrefix('filiais', 'razaoSocial', prefix),
  ]);
}

/** The raw stored `int_frete` doc `id`, or null. */
export async function getIntFreteDoc(id: string): Promise<Record<string, unknown> | null> {
  const snap = await db().collection('int_frete').doc(id).get();
  return (snap.data() as Record<string, unknown> | undefined) ?? null;
}

/**
 * Append one `mapa` row to an `int_frete` doc the way the order importer does
 * (an `arrayUnion`): another writer landing while a screen has the doc open.
 */
export async function appendMapaFreteRow(id: string, row: Record<string, unknown>): Promise<void> {
  await db()
    .collection('int_frete')
    .doc(id)
    .update({ mapa: FieldValue.arrayUnion(row) });
}

/**
 * The Loja Integrada routing action on the `/pedidos` row (master plan step
 * 15): {@link seedPedidoEtiquetaConferenciaLiFixtures}'s conta, Motoboy target
 * and `pago` pedido at its deterministic id — but with the pedido still on the
 * conta's Loja Integrada freight doc, NOT routed at import, and that doc's
 * `mapa` routing the pedido's shipping method (`1001---A`) to the Motoboy
 * target. Torn down by `cleanupPedidoEtiquetaConferenciaLiFixtures`.
 *
 * The route itself lives on the `apps/loja-integrada` backend, which the e2e
 * build does not have: the spec stubs it, so this pedido is never re-pointed
 * in Firestore — the row shows the routed carrier from the answer alone.
 */
export async function seedPedidoRoteamentoLiFixtures(
  prefix: string,
): Promise<
  Awaited<ReturnType<typeof seedPedidoEtiquetaConferenciaLiFixtures>> & { docLiId: string }
> {
  const base = await seedPedidoEtiquetaConferenciaLiFixtures(prefix);
  const docLiId = intFreteIdDaContaLi(base.contaId);
  await db()
    .collection('int_frete')
    .doc(docLiId)
    .update({
      mapa: [
        {
          nomeOriginal: 'Forma 1',
          idOriginal: '1001---A',
          observacao: 'Origem: Pedido 1',
          nomeTarget: base.frete.motoboyNome,
          targetData: null,
          integracaoUid: base.frete.motoboyId,
          targetTipoIntegracao: INTEGRACAO_FRETE.motoboy,
        },
      ],
    });
  await db()
    .collection('pedidos')
    .doc(base.pedidoId)
    .update({ 'freteInicial.integracaoFreteOuterRef': `documents/int_frete/${docLiId}` });
  return { ...base, docLiId };
}

/** Teardown for `seedWhatsappFixtures`. */
export async function cleanupWhatsappFixtures(prefix: string): Promise<void> {
  await cleanupIntegracaoFixtures(prefix);
}

/* -------------------------------------------------------------------------- */
/*                       Chat inbox fixtures (PR-C2)                           */
/* -------------------------------------------------------------------------- */

/** The two etiqueta ARGB ints the chat inbox spec filters on. */
export const CHAT_ETIQUETA_RED = 0xfff44336; // 4294198070
export const CHAT_ETIQUETA_BLUE = 0xff2196f3;

export interface SeededConversa {
  id: string;
  nome: string;
  estadoConversa: number;
  corEtiqueta: number | null;
  previewText: string;
}

export interface SeededChat {
  /** Em-resposta conversa tagged RED, with a recent inbound message. */
  vermelha: SeededConversa;
  /** Não-respondido (pendente) conversa, no etiqueta. */
  pendente: SeededConversa;
  /** Em-resposta conversa tagged BLUE. */
  azul: SeededConversa;
}

/**
 * Seed one `mensagem` doc (ms-epoch `timestamp`) under a chat conversa. Wire
 * shape mirrors `mensagemSchema`; a customer inbound is `estadoEnvio: 7`.
 */
export async function seedMensagem(
  conversaId: string,
  id: string,
  data: {
    conteudo: string;
    timestampMs: number;
    tipo?: string;
    estadoEnvio?: number;
    userId?: string | null;
    context?: Mensagem['context'];
    referral?: Mensagem['referral'];
  },
): Promise<void> {
  await db()
    .collection('chat')
    .doc(conversaId)
    .collection('mensagem')
    .doc(id)
    .set({
      tipo: data.tipo ?? 'c',
      estadoEnvio: data.estadoEnvio ?? 7,
      conteudo: data.conteudo,
      canal: 0,
      user_id: data.userId ?? null,
      clienteMensagemOuterRef:
        (data.estadoEnvio ?? 7) === 7 && !data.userId
          ? `documents/clientes/${conversaId}-cliente`
          : null,
      mid: null,
      midGroup: null,
      resposta: null,
      usarioMensagemOuterRef: null,
      urlAvatar: null,
      error: null,
      visualizado: null,
      transcription: null,
      anexo: null,
      anexo_url: null,
      timestamp: data.timestampMs,
      data_cadastro: data.timestampMs,
      ...(data.context ? { context: data.context } : {}),
      ...(data.referral ? { referral: data.referral } : {}),
    });
}

/**
 * Seed the chat inbox suite fixture: three run-scoped `chat` conversas (one
 * em-resposta RED with a recent inbound message, one pendente, one em-resposta
 * BLUE), each ordered deterministically by `ultima_modificacao`. The RED
 * conversa carries a `mensagem` so its tile preview + the thread render seeded
 * text.
 *
 * ⚠️ `origem` must stay `whatsapp`, and that is now load-bearing rather than
 * arbitrary. It drives no query (the spec browses "Todas"), but since #817 it
 * drives the COMPOSER: `whatsapp` is the only origem with `temEnvio: true`, so
 * any other value makes the composer render a read-only notice and the
 * "entra na conversa e responde" spec fails on a missing input.
 */
/**
 * How far in the past a seeded conversa's `prazo_resposta` sits. Only has to
 * beat every other pendente conversa staging accumulates; a year is far past
 * any real deadline and past the 3h fixture age gate, so no leftover fixture
 * from a concurrent lane can sort ahead of it either.
 */
const PRAZO_BACKDATE_MS = 365 * 24 * 60 * 60 * 1000;

/** Fully linked local fixtures; inactive integration has no provider credential. */
function whatsappFixtureIds(prefix: string, conversaId: string) {
  const integracaoId = `${prefix}-chat-integracao`;
  const clienteId = `${conversaId}-cliente`;
  const portfolioId = `${prefix}-chat-portfolio`;
  const bsuid = `${conversaId}-bsuid`;
  // Test fixture wire IDs match the resolver's length-preserving JSON tuple hash.
  const digest = (parts: string[]) =>
    createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return {
    integracaoId,
    clienteId,
    portfolioId,
    bsuid,
    identidadeId: digest([portfolioId, 'bsuid', bsuid]),
    claimId: digest([integracaoId, clienteId]),
  };
}

function seedWhatsappFixtureBindings(
  batch: FirebaseFirestore.WriteBatch,
  prefix: string,
  conversaId: string,
  now: number,
) {
  const ids = whatsappFixtureIds(prefix, conversaId);
  batch.set(
    db().collection('integracao').doc(ids.integracaoId),
    integracaoSchema.parse({
      nome: ids.integracaoId,
      tipo: INTEGRACAO_TIPO.whatsapp,
      ativo: false,
      portfolioId: ids.portfolioId,
    }),
  );
  batch.set(db().collection('clientes').doc(ids.clienteId), {
    ...clienteSchema.parse({ nome: ids.clienteId, telefoneGerenciado: true }),
    ...buildClienteBuscaPatch({ nome: ids.clienteId, telefone: null }),
  });
  batch.set(
    db().collection('whatsappIdentidades').doc(ids.identidadeId),
    whatsappIdentidadeSchema.parse({
      escopo: ids.portfolioId,
      tipo: 'bsuid',
      valor: ids.bsuid,
      clienteId: ids.clienteId,
      ativa: true,
    }),
  );
  batch.set(db().collection('whatsappConversas').doc(ids.claimId), {
    integracaoId: ids.integracaoId,
    clienteId: ids.clienteId,
    conversaId,
  });
  return {
    integracaoOuterRef: `documents/integracao/${ids.integracaoId}`,
    clienteOuterRef: `documents/clientes/${ids.clienteId}`,
    whatsappDestino: {
      tipo: 'bsuid',
      valor: ids.bsuid,
      identidadeId: ids.identidadeId,
      revision: 1,
      ultimaMensagemEm: now,
    },
  };
}
export async function seedConversas(prefix: string): Promise<SeededChat> {
  const now = Date.now();
  const vermelhaId = `${prefix}-conv-vermelha`;
  const pendenteId = `${prefix}-conv-pendente`;
  const azulId = `${prefix}-conv-azul`;
  const previewText = `${prefix} ultima mensagem`;

  const base = (id: string, estadoConversa: number, corEtiqueta: number | null, order: number) => ({
    id,
    doc: {
      id: null,
      sender_id: null,
      estadoConversa,
      origem: 'whatsapp',
      usarioOuterRef: null,
      integracaoOuterRef: null,
      pedidoOuterRef: null,
      incidenteOuterRef: null,
      produtoOuterRef: null,
      usuarios: null,
      data_cadastro: now,
      ultima_modificacao: now + order,
      ultimaModificacaoIntegracao: now + order,
      // ⚠️ BACKDATED, and deliberately the opposite direction to the two fields
      // above. `ultima_modificacao` is future-dated because the Todas and
      // Atendimento tabs sort it DESC, so a future value lands the fixture on
      // page 1. The Pendentes tab sorts `prazo_resposta` **ASC**
      // (`DEFAULT_ORDEM` / `ORDER_SPEC` in lib/chat/conversaConstraints.ts), so
      // the same future value sorted the fixture LAST — behind every other
      // pendente conversa in staging, with `CONVERSA_PAGE_SIZE = 200` above it.
      // A past prazo is also what the field MEANS here: an overdue deadline
      // belongs at the top of a most-urgent-first list.
      prazo_resposta: now - PRAZO_BACKDATE_MS + order,
      recebido_fora_atendimento: null,
      recebido_durante_atendimento: null,
      nome: id,
      urlAvatar: '',
      cor_etiqueta: corEtiqueta,
      atendido: false,
      externalLink: null,
      internalLink: null,
      versao: null,
      mensagensIdMap: null,
      mensagensId: null,
    },
  });

  const rows = [
    base(vermelhaId, 1, CHAT_ETIQUETA_RED, 3),
    base(pendenteId, 0, null, 2),
    base(azulId, 1, CHAT_ETIQUETA_BLUE, 1),
  ];
  const batch = db().batch();
  for (const r of rows)
    batch.set(db().collection('chat').doc(r.id), {
      ...r.doc,
      ...seedWhatsappFixtureBindings(batch, prefix, r.id, now),
    });
  await batch.commit();

  await seedMensagem(vermelhaId, `${prefix}-msg-001`, {
    conteudo: previewText,
    timestampMs: now,
    estadoEnvio: 7,
  });

  return {
    vermelha: {
      id: vermelhaId,
      nome: vermelhaId,
      estadoConversa: 1,
      corEtiqueta: CHAT_ETIQUETA_RED,
      previewText,
    },
    pendente: {
      id: pendenteId,
      nome: pendenteId,
      estadoConversa: 0,
      corEtiqueta: null,
      previewText,
    },
    azul: {
      id: azulId,
      nome: azulId,
      estadoConversa: 1,
      corEtiqueta: CHAT_ETIQUETA_BLUE,
      previewText,
    },
  };
}

export interface SeededSearchMessages {
  /** Run-scoped token both seeded messages contain (the global-search query). */
  token: string;
  /** Conversa + message id + ordering ts of the OLD (jump-to) match. */
  oldConversaId: string;
  oldMsgId: string;
  oldTs: number;
  /** Conversa + message id of the RECENT match (a different conversa). */
  recentConversaId: string;
  recentMsgId: string;
}

/**
 * Seed two `mensagem` docs carrying a run-scoped TOKEN — an OLD one in the BLUE
 * conversa and a RECENT one in the RED conversa — for the cross-conversation
 * search e2e (PR-C5). Both are timestamped in the near FUTURE (`now + offset`)
 * so they always land in the global search's newest 300-doc page regardless of
 * the shared staging collection's volume (the same trick as the conversa seed's
 * `ultima_modificacao: now + order`); the OLD one sorts BELOW the recent one
 * within the pair, so both conversas surface grouped, recent-first.
 */
export async function seedSearchMessages(
  prefix: string,
  _seeded: SeededChat,
): Promise<SeededSearchMessages> {
  const token = `${prefix}-tokenbusca`;
  const now = Date.now();
  // Future-dated so both land in the newest-300 global collection-group page
  // regardless of the shared staging collection's volume.
  const oldTs = now + 1_000;
  const recentTs = now + 500_000;
  const oldMsgId = `${prefix}-msg-antiga`;
  const recentMsgId = `${prefix}-msg-recente`;
  // DEDICATED conversas: injecting the token messages into the main seeded
  // conversas displaced their newest message and broke the tile-preview
  // assertion (the preview is the newest doc). Prefix-scoped names keep them
  // inside cleanupConversas' sweep range.
  const oldConversaId = `${prefix}-conv-busca-antiga`;
  const recentConversaId = `${prefix}-conv-busca-recente`;

  const convDoc = (id: string) => ({
    id: null,
    sender_id: null,
    estadoConversa: 1,
    origem: 'whatsapp',
    usarioOuterRef: null,
    integracaoOuterRef: null,
    pedidoOuterRef: null,
    incidenteOuterRef: null,
    produtoOuterRef: null,
    usuarios: null,
    data_cadastro: now,
    ultima_modificacao: now,
    ultimaModificacaoIntegracao: now,
    prazo_resposta: now,
    recebido_fora_atendimento: null,
    recebido_durante_atendimento: null,
    nome: id,
    urlAvatar: '',
    cor_etiqueta: null,
    atendido: false,
    externalLink: null,
    internalLink: null,
    versao: null,
    mensagensIdMap: null,
    mensagensId: null,
  });
  const batch = db().batch();
  batch.set(db().collection('chat').doc(oldConversaId), {
    ...convDoc(oldConversaId),
    ...seedWhatsappFixtureBindings(batch, prefix, oldConversaId, oldTs),
  });
  batch.set(db().collection('chat').doc(recentConversaId), {
    ...convDoc(recentConversaId),
    ...seedWhatsappFixtureBindings(batch, prefix, recentConversaId, recentTs),
  });
  await batch.commit();

  await seedMensagem(oldConversaId, oldMsgId, {
    conteudo: `mensagem antiga com ${token}`,
    timestampMs: oldTs,
    estadoEnvio: 7,
  });
  await seedMensagem(recentConversaId, recentMsgId, {
    conteudo: `mensagem recente com ${token}`,
    timestampMs: recentTs,
    estadoEnvio: 7,
  });

  return {
    token,
    oldConversaId,
    oldMsgId,
    oldTs,
    recentConversaId,
    recentMsgId,
  };
}

/**
 * Puts a conversa in the queue of the AI attendant, with one suggestion open: what
 * `processarTurnoIa` leaves in suggestion mode. Returns the turn's id.
 */
export async function seedSugestaoIa(conversaId: string, resposta: string): Promise<string> {
  const agora = Date.now();
  const sessaoId = `${conversaId}-sessao-ia`;
  const turnoId = `${conversaId}-turno-ia`;
  const conversa = db().collection('chat').doc(conversaId);
  await conversa.collection('turnosIa').doc(turnoId).set({
    sessaoId,
    seq: 1,
    estado: 'sugerido',
    modo: 'sugestao',
    modelo: 'teste',
    versaoPrompt: 0,
    criadoEm: agora,
    resposta,
  });
  await conversa.update({
    atendimentoIa: {
      sessaoId,
      status: 'ativa',
      modo: 'sugestao',
      motivo: null,
      resumo: null,
      iniciadoEm: agora,
      aguardandoPessoaDesde: agora,
    },
  });
  return turnoId;
}

/** Enough messages to fill any screen. The last one says `texto`. */
export async function seedConversaLonga(conversaId: string, texto: string): Promise<void> {
  const agora = Date.now();
  await Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      seedMensagem(conversaId, `${conversaId}-longa-${i}`, {
        conteudo: i === 29 ? texto : `Mensagem ${i}`,
        timestampMs: agora + i,
        estadoEnvio: 7,
      }),
    ),
  );
}

/** What the server does with a suggestion a person sent, for a route that is mocked. */
export async function fecharSugestaoIa(conversaId: string, turnoId: string): Promise<void> {
  const conversa = db().collection('chat').doc(conversaId);
  await conversa.collection('turnosIa').doc(turnoId).update({ estado: 'publicado' });
  await conversa.update({ 'atendimentoIa.aguardandoPessoaDesde': null });
}

export async function lerConversa(conversaId: string): Promise<Record<string, unknown>> {
  return (await db().collection('chat').doc(conversaId).get()).data() ?? {};
}

/**
 * Teardown for `seedConversas`: delete each seeded conversa's `mensagem`
 * subcollection (Firestore never cascades) then the conversa docs — swept by
 * the run-scoped `nome` prefix, so UI-created rows on the prefix go too.
 * (`seedSearchMessages`' extra docs live under the same conversas → swept here.)
 */
export async function cleanupConversas(prefix: string): Promise<void> {
  const snap = await db()
    .collection('chat')
    .where('nome', '>=', prefix)
    .where('nome', '<', `${prefix}${PREFIX_MAX}`)
    .get();
  // Firestore batches cap at 500 ops — chunk every delete pass so a message-
  // heavy conversa (bulk-action events, retries) can never blow the teardown.
  const BATCH_CAP = 450;
  const deleteChunked = async (refs: FirebaseFirestore.DocumentReference[]) => {
    for (let i = 0; i < refs.length; i += BATCH_CAP) {
      const b = db().batch();
      refs.slice(i, i + BATCH_CAP).forEach((r) => b.delete(r));
      await b.commit();
    }
  };
  for (const convDoc of snap.docs) {
    for (const sub of ['mensagem', 'turnosIa']) {
      const docs = await convDoc.ref.collection(sub).get();
      await deleteChunked(docs.docs.map((m) => m.ref));
    }
    const ids = whatsappFixtureIds(prefix, convDoc.id);
    await deleteChunked([
      db().collection('whatsappIdentidades').doc(ids.identidadeId),
      db().collection('whatsappConversas').doc(ids.claimId),
      db().collection('clientes').doc(ids.clienteId),
    ]);
  }
  await deleteChunked(snap.docs.map((d) => d.ref));
  await db().collection('integracao').doc(`${prefix}-chat-integracao`).delete();
}

/**
 * Display-only fixtures for the light/dark readability matrix. All outbound
 * messages are already sent; opening the composer never dispatches a provider
 * message. The aviso is addressed to the ephemeral operator, so another
 * suite's read watermark cannot make the populated bell assertion vacuous.
 */
export async function seedThemeReadabilityFixtures(prefix: string, operatorUid: string) {
  const chat = await seedConversas(prefix);
  const now = Date.now();
  const untagged = chat.pendente;
  const batch = db().batch();
  batch.update(db().collection('chat').doc(untagged.id), {
    estadoConversa: 1,
    usuarios: [operatorUid],
  });
  const template = (await db().collection('chat').doc(chat.vermelha.id).get()).data()!;
  const tagged = ETIQUETA_CORES.map((cor, index) => {
    const id = `${prefix}-palette-${index}`;
    batch.set(db().collection('chat').doc(id), {
      ...template,
      ...seedWhatsappFixtureBindings(batch, prefix, id, now),
      nome: id,
      cor_etiqueta: cor,
      ultima_modificacao: now + 10 + index,
    });
    return { id, nome: id, cor };
  });
  await batch.commit();

  const customerText = `${prefix} customer message`;
  const operatorText = `${prefix} current operator reply`;
  const otherOperatorText = `${prefix} other operator note`;
  const quoteId = `${prefix}-quote-source`;
  const referralHeadline = `${prefix} referral headline`;
  const referralBody = `${prefix} referral body`;
  await seedMensagem(untagged.id, quoteId, {
    conteudo: customerText,
    timestampMs: now - 30_000,
    estadoEnvio: ESTADO_ENVIO.recebido,
  });
  await seedMensagem(untagged.id, `${prefix}-other-operator`, {
    conteudo: otherOperatorText,
    timestampMs: now - 20_000,
    estadoEnvio: ESTADO_ENVIO.enviado,
    userId: `${prefix}-other-operator`,
  });
  await seedMensagem(untagged.id, `${prefix}-current-operator`, {
    conteudo: operatorText,
    timestampMs: now - 10_000,
    estadoEnvio: ESTADO_ENVIO.enviado,
    userId: operatorUid,
    context: { mensagemOuterRef: `documents/chat/${untagged.id}/mensagem/${quoteId}` },
  });
  await seedMensagem(untagged.id, `${prefix}-referral`, {
    conteudo: `${prefix} referred customer`,
    timestampMs: now,
    estadoEnvio: ESTADO_ENVIO.recebido,
    referral: { headline: referralHeadline, body: referralBody },
  });

  await seedCategorias(prefix, 3);
  const kit = await seedKitEstoqueFixtures(prefix);
  const stock = await seedProdutoComFilho(prefix);
  const unmatchedId = `${prefix}-pai-filho-m`;
  const stockChild = (await db().collection('produtos').doc(stock.childId).get()).data()!;
  await db()
    .collection('produtos')
    .doc(unmatchedId)
    .set({
      ...stockChild,
      nome: `${prefix}-pai M`,
      sku: `${prefix.toUpperCase().replace(/-/g, '_')}_PAI_M`,
      ordem: 1,
    });
  await seedEstoqueDoc(stock.childId, kit.depositoId, 12, 2);
  await seedEstoqueDoc(unmatchedId, kit.depositoId, 7, 1);

  const avisoId = `${prefix}-aviso`;
  await seedAvisoUnico(avisoId, `${prefix}-shop`);
  await db().collection('avisos').doc(avisoId).update({ destinatarioUid: operatorUid });
  return {
    untagged,
    tagged,
    customerText,
    operatorText,
    otherOperatorText,
    referralHeadline,
    referralBody,
    kit,
    stock: { ...stock, unmatchedId },
    avisoId,
  };
}

/** Prefix-scoped cleanup also works when the seed stopped part way through. */
export async function cleanupThemeReadabilityFixtures(prefix: string): Promise<void> {
  for (const suffix of ['kit', 'comp1', 'comp2', 'pai', 'pai-filho', 'pai-filho-m']) {
    await cleanupProdutoEstoque(`${prefix}-${suffix}`);
  }
  await cleanupConversas(prefix);
  await cleanupAvisos([`${prefix}-aviso`]);
  await Promise.all([
    cleanupByNamePrefix('categorias', prefix),
    cleanupByNamePrefix('produtos', prefix),
    cleanupByNamePrefix('depositos', prefix),
  ]);
}

/**
 * Seed fixtures for the `/logistica/*` suite: one filial (named
 * `<prefix>-ref-filial`) plus `n` Motoboy docs and one Retirada doc in the
 * tipo-discriminated `int_frete` collection. The docs use the **Flutter wire
 * shapes** F1 pinned: `filialIntegracaoFreteOuterRef` is a doc-path STRING
 * (`documents/filiais/<id>`, not a DocumentReference), `dataCadastro` is a
 * required ms-epoch int, and omit-tolerant fields are explicit null.
 */
export async function seedIntFreteFixtures(
  prefix: string,
  n: number,
): Promise<{ filialId: string }> {
  const filialId = `${prefix}-ref-filial`;
  const now = new Date().toISOString();

  await db()
    .collection('filiais')
    .doc(filialId)
    .set({
      razaoSocial: `${prefix}-ref-filial`,
      fantasia: null,
      cnae: null,
      cnpj: '99999999999962',
      ie: '999999999',
      iest: null,
      imun: null,
      sede: {
        idExterno: null,
        logradouro: 'Av. Teste',
        numero: '1',
        bairro: 'Centro',
        complemento: null,
        cep: '01310100',
        codigoMunicipio: null,
        cidade: 'São Paulo',
        estado: 'SP',
        cPais: null,
        pais: null,
        nome: null,
        cpf_cnpj: null,
        rg: null,
        ie: null,
        imun: null,
        email: null,
        telefone: null,
      },
      timestamp: now,
    });

  const batch = db().batch();
  const col = db().collection('int_frete');
  for (let i = 1; i <= n; i += 1) {
    batch.set(col.doc(`${prefix}-${pad(i)}`), {
      tipo: 'motoboy',
      nome: `${prefix}-${pad(i)}`,
      ativo: i % 2 === 1,
      filialIntegracaoFreteOuterRef: `documents/filiais/${filialId}`,
      enderecoDeOrigem: null,
      dataCadastro: Date.now(),
      mapa: null,
      faixaCep: [
        { cepInicial: '01000000', cepFinal: '01999999', custo: 15, valor: 20, prazo: 1 },
        { cepInicial: '02000000', cepFinal: '02999999', custo: 18.5, valor: 25, prazo: 2 },
      ],
      horarioDeCorte: [
        {
          diaDaSemana: 1,
          horaDeCorte: 16,
          minutosDeCorte: 30,
          prazoDePostagem: 0,
          horaPostagem: 18,
          minutosPostagem: 0,
        },
      ],
      prazoExtra: 0,
      client_id: null,
      client_secret: null,
    });
  }
  batch.set(col.doc(`${prefix}-ret-001`), {
    tipo: 'retiradaNaLoja',
    nome: `${prefix}-ret-001`,
    ativo: true,
    filialIntegracaoFreteOuterRef: `documents/filiais/${filialId}`,
    enderecoDeOrigem: null,
    dataCadastro: Date.now(),
    mapa: null,
    faixaCep: null,
    horarioDeCorte: null,
    prazoExtra: 2,
    client_id: null,
    client_secret: null,
  });
  // No token: every Melhor Envio read of the spec is stubbed in the browser.
  batch.set(col.doc(`${prefix}-me-001`), {
    tipo: 'melhorEnvios',
    nome: `${prefix}-me-001`,
    ativo: true,
    filialIntegracaoFreteOuterRef: `documents/filiais/${filialId}`,
    enderecoDeOrigem: {
      logradouro: 'Av. Teste',
      numero: '1',
      bairro: 'Centro',
      cep: '01310100',
      cidade: 'São Paulo',
      estado: 'SP',
      cPais: '1058',
      pais: 'Brasil',
    },
    dataCadastro: Date.now(),
    mapa: null,
    faixaCep: null,
    horarioDeCorte: null,
    prazoExtra: 0,
    client_id: null,
    client_secret: null,
  });
  await batch.commit();

  return { filialId };
}

/** Teardown for `seedIntFreteFixtures` (incl. UI-created docs on the prefix). */
export async function cleanupIntFreteFixtures(prefix: string): Promise<void> {
  await Promise.all([
    cleanupByNamePrefix('int_frete', prefix),
    cleanupByFieldPrefix('filiais', 'razaoSocial', prefix),
  ]);
}

/** Full data of the first `int_frete` doc named `nome`, or null. */
export async function getIntFreteByName(nome: string): Promise<Record<string, unknown> | null> {
  const snap = await db().collection('int_frete').where('nome', '==', nome).limit(1).get();
  const data = snap.docs[0]?.data();
  return data ? (data as Record<string, unknown>) : null;
}

/** First cliente doc whose `nome` equals `nome` (null = not found). */
export async function getClienteByName(nome: string): Promise<Record<string, unknown> | null> {
  const snap = await db().collection('clientes').where('nome', '==', nome).limit(1).get();
  const data = snap.docs[0]?.data();
  return data ? (data as Record<string, unknown>) : null;
}

/** Length of `faixaCep` on the `int_frete` doc named `nome` (-1 = no array/doc). */
export async function intFreteFaixaCount(nome: string): Promise<number> {
  const data = await getIntFreteByName(nome);
  const faixas = data?.faixaCep;
  return Array.isArray(faixas) ? faixas.length : -1;
}

/**
 * Seed minimal fixtures the `/pedidos/novo` e2e flow needs:
 *  - 1 cliente,
 *  - 1 operação (saída, tipo=1),
 *  - 1 integração,
 *  - 1 produto with a SKU.
 *
 * Returns the seeded paths so the spec can build outer refs without
 * hitting the UI search.
 */
export async function seedPedidoFixtures(
  prefix: string,
  { vincularTabela = false } = {},
): Promise<{
  clientePath: string;
  operacaoPath: string;
  integracaoPath: string;
  produtoPath: string;
  clienteNome: string;
  clienteCpfCnpj: string;
  operacaoNome: string;
  integracaoNome: string;
  produtoNome: string;
  produtoSku: string;
  listaPath: string;
  listaNome: string;
  listaPreco: number;
}> {
  const clienteId = `${prefix}-cli-001`;
  const operacaoId = `${prefix}-op-001`;
  const integracaoId = `${prefix}-int-001`;
  const produtoId = `${prefix}-pro-001`;
  const listaId = `${prefix}-lista-001`;
  const clienteNome = `${prefix}-cli-001`;
  // Run-unique valid CNPJ: the quick-create dedup spec fills it expecting
  // exactly ONE blocking candidate (this fixture) in the shared collection.
  const clienteCpfCnpj = fixtureClienteCnpj();
  const operacaoNome = `${prefix}-op-001`;
  const integracaoNome = `${prefix}-int-001`;
  const produtoNome = `${prefix}-pro-001`;
  const produtoSku = `${prefix.toUpperCase().replace(/-/g, '_')}_SKU_001`;
  const listaNome = `${prefix}-lista-001`;
  // Seeded list price for the produto in this lista — the item-entry UI looks it
  // up on pick and autofills `precoDeVenda` (instead of the 0.01 placeholder).
  const listaPreco = 33.5;

  const batch = db().batch();
  const clienteNow = Date.now();
  batch.set(db().collection('clientes').doc(clienteId), {
    tipo: '1',
    nome: clienteNome,
    cpf_cnpj: clienteCpfCnpj,
    idEstrangeiro: null,
    ie: null,
    imun: null,
    isUF: null,
    email: null,
    telefone: null,
    observacoesInternas: null,
    timestamp: clienteNow,
    // Stamped so the fixture cliente shows in `/clientes` (default sort is
    // `ultimaModificacao desc`; Firestore skips docs missing the field).
    ultimaModificacao: clienteNow,
    userCliente: null,
    ...buildClienteBuscaPatch({ nome: clienteNome, telefone: null }),
  });
  batch.set(db().collection('operacao').doc(operacaoId), {
    nome: operacaoNome,
    naturezaDaOperacao: 'Venda',
    tipo: 1,
    ehServico: false,
    ehExterior: false,
    ehConsumidorFinal: true,
    padrao: false,
    ativo: true,
    movimentaEstoque: true,
    movimentaIndisponivelEstoque: true,
    ehFiscal: true,
    finNFe: 1,
    indPres: '2',
    indIntermed: '1',
    cfop: '5102',
    cfopInterestadual: '6102',
    origem: '0',
    NCM: null,
    CEST: null,
    unidade: 'UN',
    estadosDestino: null,
    estados: null,
    configuracaoICMS: null,
    configuracaoIPI: null,
    configuracaoPIS: null,
    configuracaoPISST: null,
    infCpl: null,
    timestamp: Date.now(),
  });
  batch.set(db().collection('integracao').doc(integracaoId), {
    tipo: 7, // balcao
    padrao: false,
    nome: integracaoNome,
    cpf_cnpj: null,
    idCadIntTran: null,
    ativo: true,
    cor: null,
    modalidadeFreteImportacao: null,
    filialIntegracaoPedidoOuterRef: null,
    tabelaNormalOuterRef: vincularTabela ? `documents/listaDePrecos/${listaId}` : null,
    tabelaPromocionalOuterRef: null,
    operacaoOuterRef: null,
    operacaoDevolucaoOuterRef: null,
    depositoOuterRef: null,
    dataCadastro: Date.now(),
  });
  batch.set(db().collection('listaDePrecos').doc(listaId), {
    nome: listaNome,
    padrao: true,
    ativo: true,
    formulasCalculoPreco: null,
    formulasPorCategoria: null,
    timestamp: Date.now(),
    ultimaModificacao: Date.now(),
  });
  batch.set(db().collection('produtos').doc(produtoId), {
    // Firestore `orderBy` SKIPS docs missing the field, and /produtos now
    // defaults to `ultimaModificacao desc` (#159) — an unstamped fixture is
    // invisible in the list. Admin `.set()` bypasses Zod, so the schema
    // default cannot fill this in for us.
    ultimaModificacao: Date.now(),
    nome: produtoNome,
    sku: produtoSku,
    codPai: null,
    paiId: null,
    ordem: null,
    gtin: null,
    codFornecedor: null,
    categoriaProdutoOuterRef: null,
    pesoLiquidoKg: null,
    pesoBrutoKg: null,
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
    ehKit: false,
    ehKitVirtual: false,
    publicado: true,
    ofereceFreteGratis: false,
    permiteVendaSemEstoque: false,
    crossdocking: null,
    // Price in the seeded lista — keyed by the ListaDePrecos doc id. The
    // item-entry UI reads `precos[listaId].valor` to autofill `precoDeVenda`.
    precos: { [listaId]: { valor: listaPreco } },
    grupoDeVariacoesUid: null,
    variacoesUid: null,
    componentesKitKeys: null,
    componentesKit: null,
    integracoesComProduto: [],
    fotos: null,
    videos: null,
    anexos: null,
    fotosArquivosIds: null,
  });
  await batch.commit();

  return {
    clientePath: `clientes/${clienteId}`,
    operacaoPath: `operacao/${operacaoId}`,
    integracaoPath: `integracao/${integracaoId}`,
    produtoPath: `produtos/${produtoId}`,
    clienteNome,
    clienteCpfCnpj,
    operacaoNome,
    integracaoNome,
    produtoNome,
    produtoSku,
    listaPath: `listaDePrecos/${listaId}`,
    listaNome,
    listaPreco,
  };
}

/**
 * Fixtures for the pedido→estoque TRIGGER e2e (#409, emulator lane): depósito +
 * saída operação (both stock flags) + an integração wiring them together + one
 * produto + the pedido itself. Unlike `seedPedidoFixtures` (which predates the
 * sync), the integração carries `depositoOuterRef`/`operacaoOuterRef` — the
 * config `sincronizarEstoquePedido` resolves.
 *
 * The pedido is seeded at `estado: 'iniciado'` ON PURPOSE: in the emulator,
 * Admin SDK writes ALSO fire `onPedidoEstoqueSync`, and `iniciado` has no stock
 * effect — the seed write just warms the function. `operacaoPedidoOuterRef`
 * stays null so the sync exercises the integração-default resolution path. The
 * item carries every field the pedido editor's Zod converter requires
 * (`precoDeVenda` has no default), since the spec opens the real editor.
 */
export async function seedPedidoEstoqueFixtures(prefix: string): Promise<{
  depositoId: string;
  produtoId: string;
  pedidoId: string;
  quantidade: number;
}> {
  const dep = await seedDepositoAtivo(prefix);
  const operacaoId = `${prefix}-op-001`;
  const integracaoId = `${prefix}-int-001`;
  const produtoId = `${prefix}-pro-001`;
  const pedidoId = `${prefix}-ped-001`;
  const quantidade = 5;
  const precoDeVenda = 33.5;
  const now = Date.now();

  const batch = db().batch();
  batch.set(db().collection('operacao').doc(operacaoId), {
    nome: operacaoId,
    naturezaDaOperacao: 'Venda',
    tipo: 1,
    ehServico: false,
    ehExterior: false,
    ehConsumidorFinal: true,
    padrao: false,
    ativo: true,
    movimentaEstoque: true,
    movimentaIndisponivelEstoque: true,
    ehFiscal: true,
    finNFe: 1,
    indPres: '2',
    indIntermed: '1',
    cfop: '5102',
    cfopInterestadual: '6102',
    origem: '0',
    NCM: null,
    CEST: null,
    unidade: 'UN',
    estadosDestino: null,
    estados: null,
    configuracaoICMS: null,
    configuracaoIPI: null,
    configuracaoPIS: null,
    configuracaoPISST: null,
    infCpl: null,
    timestamp: now,
  });
  batch.set(db().collection('integracao').doc(integracaoId), {
    tipo: 7, // balcao
    padrao: false,
    nome: integracaoId,
    cpf_cnpj: null,
    idCadIntTran: null,
    ativo: true,
    cor: null,
    modalidadeFreteImportacao: null,
    filialIntegracaoPedidoOuterRef: null,
    tabelaNormalOuterRef: null,
    tabelaPromocionalOuterRef: null,
    operacaoOuterRef: `documents/operacao/${operacaoId}`,
    operacaoDevolucaoOuterRef: `documents/operacao/${operacaoId}`,
    depositoOuterRef: `documents/depositos/${dep.id}`,
    dataCadastro: now,
  });
  batch.set(db().collection('produtos').doc(produtoId), {
    ultimaModificacao: Date.now(),
    nome: produtoId,
    sku: `${prefix.toUpperCase().replace(/-/g, '_')}_EST_001`,
    codPai: null,
    paiId: null,
    ordem: null,
    gtin: null,
    codFornecedor: null,
    categoriaProdutoOuterRef: null,
    pesoLiquidoKg: null,
    pesoBrutoKg: null,
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
    ehKit: false,
    ehKitVirtual: false,
    publicado: true,
    ofereceFreteGratis: false,
    permiteVendaSemEstoque: false,
    crossdocking: null,
    precos: null,
    grupoDeVariacoesUid: null,
    variacoesUid: null,
    componentesKitKeys: null,
    componentesKit: null,
    integracoesComProduto: [],
    fotos: null,
    videos: null,
    anexos: null,
    fotosArquivosIds: null,
  });
  batch.set(db().collection('pedidos').doc(pedidoId), {
    ehSaida: true,
    estado: 'iniciado',
    numero: pedidoId,
    itens: {
      [produtoId]: [
        {
          produtoUid: produtoId,
          ordem: 1,
          ensureUniqueId: null,
          mktplaceId: null,
          sku: `${prefix.toUpperCase().replace(/-/g, '_')}_EST_001`,
          gtin: null,
          nomeDeVenda: produtoId,
          precoDeVenda,
          descontoUnitario: 0,
          quantidade,
          custo: null,
          timestamp: null,
          imposto: null,
        },
      ],
    },
    itensIds: [produtoId],
    descontoTotal: 0,
    valorCobrado: precoDeVenda * quantidade,
    timestamp: millisToMicros(now),
    ultimaModificacao: millisToMicros(now),
    foiImpresso: false,
    freteInicial: null,
    estoqueAplicado: null,
    dataIndisponivelEstoque: null,
    dataRemocaoEstoque: null,
    vendedorPedidoOuterRef: null,
    integracaoPedidoOuterRef: `documents/integracao/${integracaoId}`,
    operacaoPedidoOuterRef: null,
    clientePedidoOuterRef: null,
    enderecoFiscalOuterRef: null,
    listaDePrecosOuterRef: null,
  });
  await batch.commit();

  return { depositoId: dep.id, produtoId, pedidoId, quantidade };
}

/** Pedido doc + Admin `updateTime` (the no-retrigger stabilization proof, #409). */
export async function getPedidoDoc(pedidoId: string): Promise<{
  data: Record<string, unknown> | null;
  updateTimeMs: number | null;
}> {
  const snap = await db().collection('pedidos').doc(pedidoId).get();
  return {
    data: (snap.data() as Record<string, unknown> | undefined) ?? null,
    updateTimeMs: snap.updateTime?.toMillis() ?? null,
  };
}

/**
 * Teardown for `seedPedidoEstoqueFixtures`. Order matters in the emulator: the
 * pedido is deleted first (its snapshot is null by then, so the deletion-
 * reversal trigger no-ops), then estoques + fixture docs.
 */
export async function cleanupPedidoEstoqueFixtures(
  prefix: string,
  produtoId: string,
): Promise<void> {
  await db().collection('pedidos').doc(`${prefix}-ped-001`).delete();
  await cleanupProdutoEstoque(produtoId);
  await Promise.all([
    cleanupByNamePrefix('operacao', prefix),
    cleanupByNamePrefix('integracao', prefix),
    cleanupByNamePrefix('produtos', prefix),
    cleanupByNamePrefix('depositos', prefix),
  ]);
}

/**
 * Clean up every test pedido whose `numero` starts with `prefix` and
 * every fixture document whose `nome` starts with `prefix`.
 */
export async function cleanupPedidoFixtures(prefix: string): Promise<void> {
  await Promise.all([
    cleanupByFieldPrefix('pedidos', 'numero', prefix),
    cleanupByNamePrefix('clientes', prefix),
    cleanupByNamePrefix('operacao', prefix),
    cleanupByNamePrefix('integracao', prefix),
    cleanupByNamePrefix('produtos', prefix),
    cleanupByNamePrefix('listaDePrecos', prefix),
  ]);
}

/**
 * Fixtures for the pedido print e2e (#342 / PR #319): one cliente, one produto,
 * one integração, and TWO saved pedidos sharing the run prefix — one NOT yet
 * printed (`foiImpresso: false`, `dtImpressao: null`) and one ALREADY printed
 * (`foiImpresso: true`, `dtImpressao` set). Each pedido carries one
 * fully-shaped item so:
 *  - the orçamento capture and the comum batch build assemble a real sheet, and
 *  - the pedido editor's Zod converter parses when the orçamento test opens
 *    `/pedidos/<id>/editar` (`precoDeVenda` has no default — mirrors
 *    `seedPedidoEstoqueFixtures`).
 *
 * The already-printed pedido drives the comum "reprint?" confirm guard: the
 * `/pedidos` TableView projects only the columns' fields, so `foiImpresso` may
 * be absent — `dtImpressao` (the "Imp." column) is the reliable signal the
 * action reads, so it is set alongside `foiImpresso`.
 */
export async function seedPedidoImpressaoFixtures(prefix: string): Promise<{
  clienteId: string;
  produtoId: string;
  integracaoId: string;
  naoImpressoId: string;
  naoImpressoNumero: string;
  impressoId: string;
  impressoNumero: string;
}> {
  const clienteId = `${prefix}-cli-001`;
  const produtoId = `${prefix}-pro-001`;
  const integracaoId = `${prefix}-int-001`;
  const naoImpressoId = `${prefix}-001`;
  const impressoId = `${prefix}-002`;
  const sku = `${prefix.toUpperCase().replace(/-/g, '_')}_IMP_001`;
  const now = Date.now();
  const nowMicros = millisToMicros(now);

  const item = {
    produtoUid: produtoId,
    ordem: 1,
    ensureUniqueId: null,
    mktplaceId: null,
    sku,
    gtin: null,
    nomeDeVenda: produtoId,
    precoDeVenda: 33.5,
    descontoUnitario: 0,
    quantidade: 2,
    custo: null,
    timestamp: null,
    imposto: null,
  };

  // Shared pedido body — the two docs differ only in `numero` + the print flags.
  const pedidoBase = {
    ehSaida: true,
    estado: 'iniciado',
    itens: { [produtoId]: [item] },
    itensIds: [produtoId],
    descontoTotal: 0,
    valorCobrado: 67,
    timestamp: nowMicros,
    ultimaModificacao: nowMicros,
    freteInicial: null,
    estoqueAplicado: null,
    dataIndisponivelEstoque: null,
    dataRemocaoEstoque: null,
    vendedorPedidoOuterRef: null,
    integracaoPedidoOuterRef: `documents/integracao/${integracaoId}`,
    operacaoPedidoOuterRef: null,
    clientePedidoOuterRef: `documents/clientes/${clienteId}`,
    enderecoFiscalOuterRef: null,
    listaDePrecosOuterRef: null,
    observacoesInternas: null,
  };

  const batch = db().batch();
  batch.set(db().collection('clientes').doc(clienteId), {
    tipo: '1',
    nome: clienteId,
    cpf_cnpj: fixtureClienteCnpj(),
    idEstrangeiro: null,
    ie: null,
    imun: null,
    isUF: null,
    email: null,
    telefone: null,
    observacoesInternas: null,
    timestamp: now,
    ultimaModificacao: now,
    userCliente: null,
    ...buildClienteBuscaPatch({ nome: clienteId, telefone: null }),
  });
  batch.set(db().collection('integracao').doc(integracaoId), {
    tipo: 7, // balcao
    padrao: false,
    nome: integracaoId,
    cpf_cnpj: null,
    idCadIntTran: null,
    ativo: true,
    cor: null,
    modalidadeFreteImportacao: null,
    filialIntegracaoPedidoOuterRef: null,
    tabelaNormalOuterRef: null,
    tabelaPromocionalOuterRef: null,
    operacaoOuterRef: null,
    operacaoDevolucaoOuterRef: null,
    depositoOuterRef: null,
    dataCadastro: now,
  });
  batch.set(db().collection('produtos').doc(produtoId), {
    ultimaModificacao: Date.now(),
    nome: produtoId,
    sku,
    codPai: null,
    paiId: null,
    ordem: null,
    gtin: null,
    codFornecedor: null,
    categoriaProdutoOuterRef: null,
    pesoLiquidoKg: null,
    pesoBrutoKg: null,
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
    ehKit: false,
    ehKitVirtual: false,
    publicado: true,
    ofereceFreteGratis: false,
    permiteVendaSemEstoque: false,
    crossdocking: null,
    precos: null,
    grupoDeVariacoesUid: null,
    variacoesUid: null,
    componentesKitKeys: null,
    componentesKit: null,
    integracoesComProduto: [],
    fotos: null,
    videos: null,
    anexos: null,
    fotosArquivosIds: null,
  });
  batch.set(db().collection('pedidos').doc(naoImpressoId), {
    ...pedidoBase,
    numero: naoImpressoId,
    foiImpresso: false,
    dtImpressao: null,
  });
  batch.set(db().collection('pedidos').doc(impressoId), {
    ...pedidoBase,
    numero: impressoId,
    foiImpresso: true,
    dtImpressao: nowMicros,
  });
  await batch.commit();

  return {
    clienteId,
    produtoId,
    integracaoId,
    naoImpressoId,
    naoImpressoNumero: naoImpressoId,
    impressoId,
    impressoNumero: impressoId,
  };
}

/** Teardown for `seedPedidoImpressaoFixtures` (sweeps by the run prefix). */
export async function cleanupPedidoImpressaoFixtures(prefix: string): Promise<void> {
  await cleanupPedidoFixtures(prefix);
}

/**
 * Fixtures for the `/pedidos` LIST FILTER suite (Canal + Cliente → Anônimo).
 *
 * TWO integrações and THREE saída pedidos, chosen so each filter has both a
 * match and a non-match and so the two filters cross:
 *
 *   | pedido | canal | cliente |
 *   |--------|-------|---------|
 *   | `-001` | A     | set     |
 *   | `-002` | B     | set     |
 *   | `-003` | A     | **null**|
 *
 * One entrada with the same cliente exercises the customer link to Entradas.
 *
 * `-003` is the point: `clientePedidoOuterRef: null` is what a marketplace
 * import writes when the buyer was redacted, and it is the only state the
 * Anônimo filter can find.
 *
 * ⚠️ `timestamp` and `ultimaModificacao` are stamped in µs on every doc.
 * `/pedidos` sorts `timestamp desc`, and Firestore `orderBy` SKIPS a document
 * missing the sort field — an unstamped fixture is invisible to the list and the
 * spec fails with nothing on screen to explain it.
 *
 * ⚠️ These go in through the Admin SDK, which bypasses Zod, so every field the
 * list reads is written explicitly rather than left to a schema default.
 */
export async function seedPedidoFiltroFixtures(prefix: string): Promise<{
  clienteId: string;
  canalAId: string;
  canalANome: string;
  canalBId: string;
  canalBNome: string;
  comClienteCanalA: string;
  comClienteCanalB: string;
  anonimoCanalA: string;
  entradaComCliente: string;
}> {
  const clienteId = `${prefix}-cli-001`;
  const canalAId = `${prefix}-int-a`;
  const canalBId = `${prefix}-int-b`;
  const comClienteCanalA = `${prefix}-001`;
  const comClienteCanalB = `${prefix}-002`;
  const anonimoCanalA = `${prefix}-003`;
  const entradaComCliente = `${prefix}-entrada-001`;
  const now = Date.now();
  const nowMicros = millisToMicros(now);

  const pedidoBase = {
    ehSaida: true,
    estado: 'iniciado',
    itens: {},
    itensIds: [],
    descontoTotal: 0,
    valorCobrado: 10,
    timestamp: nowMicros,
    ultimaModificacao: nowMicros,
    freteInicial: null,
    foiImpresso: false,
    dtImpressao: null,
    estoqueAplicado: null,
    dataIndisponivelEstoque: null,
    dataRemocaoEstoque: null,
    vendedorPedidoOuterRef: null,
    operacaoPedidoOuterRef: null,
    enderecoFiscalOuterRef: null,
    listaDePrecosOuterRef: null,
    observacoesInternas: null,
  };

  const integracaoBase = {
    padrao: false,
    cpf_cnpj: null,
    idCadIntTran: null,
    ativo: true,
    cor: null,
    modalidadeFreteImportacao: null,
    filialIntegracaoPedidoOuterRef: null,
    tabelaNormalOuterRef: null,
    tabelaPromocionalOuterRef: null,
    operacaoOuterRef: null,
    operacaoDevolucaoOuterRef: null,
    depositoOuterRef: null,
    dataCadastro: now,
  };

  const batch = db().batch();
  batch.set(db().collection('clientes').doc(clienteId), {
    tipo: '1',
    nome: clienteId,
    ...buildClienteBuscaPatch({ nome: clienteId, telefone: null }),
    cpf_cnpj: fixtureClienteCnpj(),
    idEstrangeiro: null,
    ie: null,
    imun: null,
    isUF: null,
    email: null,
    telefone: null,
    observacoesInternas: null,
    timestamp: now,
    ultimaModificacao: now,
    userCliente: null,
  });
  // Two DIFFERENT tipos, so the option labels differ by more than the nome and
  // a locator cannot match the wrong one by accident.
  batch.set(db().collection('integracao').doc(canalAId), {
    ...integracaoBase,
    tipo: 7, // balcao
    nome: canalAId,
  });
  batch.set(db().collection('integracao').doc(canalBId), {
    ...integracaoBase,
    tipo: 1, // mercadoLivre
    nome: canalBId,
  });
  batch.set(db().collection('pedidos').doc(comClienteCanalA), {
    ...pedidoBase,
    numero: comClienteCanalA,
    integracaoPedidoOuterRef: `documents/integracao/${canalAId}`,
    clientePedidoOuterRef: `documents/clientes/${clienteId}`,
  });
  batch.set(db().collection('pedidos').doc(comClienteCanalB), {
    ...pedidoBase,
    numero: comClienteCanalB,
    integracaoPedidoOuterRef: `documents/integracao/${canalBId}`,
    clientePedidoOuterRef: `documents/clientes/${clienteId}`,
  });
  batch.set(db().collection('pedidos').doc(anonimoCanalA), {
    ...pedidoBase,
    numero: anonimoCanalA,
    integracaoPedidoOuterRef: `documents/integracao/${canalAId}`,
    // ⚠️ Explicit null, not an absent key: Firestore `== null` matches a stored
    // null and NOT a missing field, so omitting it would make the pedido
    // invisible to the very filter under test.
    clientePedidoOuterRef: null,
  });
  batch.set(db().collection('pedidos').doc(entradaComCliente), {
    ...pedidoBase,
    ehSaida: false,
    numero: entradaComCliente,
    integracaoPedidoOuterRef: `documents/integracao/${canalAId}`,
    clientePedidoOuterRef: `documents/clientes/${clienteId}`,
  });
  await batch.commit();

  return {
    clienteId,
    canalAId,
    canalANome: canalAId,
    canalBId,
    canalBNome: canalBId,
    comClienteCanalA,
    comClienteCanalB,
    anonimoCanalA,
    entradaComCliente,
  };
}

/** Teardown for `seedPedidoFiltroFixtures` (sweeps by the run prefix). */
export async function cleanupPedidoFiltroFixtures(prefix: string): Promise<void> {
  await cleanupPedidoFixtures(prefix);
}

/**
 * Fixtures for the pedido **Frete tab** suite: everything
 * `seedPedidoFixtures` provides plus
 *   - one endereço under the cliente (CEP inside the motoboy faixa below);
 *   - a Retirada na Loja and a Motoboy `int_frete` doc (Flutter wire shape —
 *     string `documents/...` refs, ms-epoch `dataCadastro`), both with a
 *     7-day cut-off schedule so `getPrazoDespacho` always resolves;
 *   - a marketplace-managed pedido (`<prefix>-mkt-001`) whose `freteInicial`
 *     points at a Mercado Livre integração, for the read-only rendering;
 *   - a Motoboy-freight pedido (`<prefix>-mot-001`), for the carrier-less
 *     generic-label etiqueta row action.
 */
export async function seedPedidoFreteFixtures(prefix: string): Promise<{
  base: Awaited<ReturnType<typeof seedPedidoFixtures>>;
  clienteId: string;
  enderecoPath: string;
  retiradaId: string;
  retiradaNome: string;
  motoboyId: string;
  motoboyNome: string;
  mlIntId: string;
  mlContaId: string;
  mktPedidoId: string;
  motPedidoId: string;
}> {
  const base = await seedPedidoFixtures(prefix);
  const clienteId = `${prefix}-cli-001`;
  const enderecoId = `${prefix}-end-001`;
  const retiradaId = `${prefix}-fr-ret`;
  const retiradaNome = `${prefix}-frete-retirada`;
  const motoboyId = `${prefix}-fr-mot`;
  const motoboyNome = `${prefix}-frete-motoboy`;
  const mlIntId = `${prefix}-fr-ml`;
  const mlContaId = `${prefix}-conta-ml`;
  const mktPedidoId = `${prefix}-mkt-001`;
  const motPedidoId = `${prefix}-mot-001`;

  // Cut-off at 23:59 every weekday: the inclusive same-day check always
  // passes, so the autofilled prazoDespacho is deterministic (today 18:00).
  const horarioDeCorte = [1, 2, 3, 4, 5, 6, 7].map((diaDaSemana) => ({
    diaDaSemana,
    horaDeCorte: 23,
    minutosDeCorte: 59,
    prazoDePostagem: 0,
    horaPostagem: 18,
    minutosPostagem: 0,
  }));

  const intFreteBase = {
    ativo: true,
    filialIntegracaoFreteOuterRef: `documents/filiais/${prefix}-fil-001`,
    enderecoDeOrigem: null,
    dataCadastro: Date.now(),
    mapa: null,
    horarioDeCorte,
    prazoExtra: 0,
    client_id: null,
    client_secret: null,
    contaMercadoLivreMercadoEnviosOuterRef: null,
  };

  const batch = db().batch();
  batch.set(db().collection('clientes').doc(clienteId).collection('enderecos').doc(enderecoId), {
    idExterno: null,
    logradouro: 'Av Paulista',
    numero: '1000',
    bairro: 'Bela Vista',
    complemento: null,
    cep: '01310100',
    codigoMunicipio: null,
    cidade: 'São Paulo',
    estado: 'SP',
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
  batch.set(db().collection('int_frete').doc(retiradaId), {
    ...intFreteBase,
    tipo: 'retiradaNaLoja',
    nome: retiradaNome,
    faixaCep: null,
  });
  batch.set(db().collection('int_frete').doc(motoboyId), {
    ...intFreteBase,
    tipo: 'motoboy',
    nome: motoboyNome,
    faixaCep: [{ cepInicial: '01000000', cepFinal: '01999999', custo: 15, valor: 20, prazo: 1 }],
  });
  // The ML conta this freight doc belongs to. In production the pair is created by
  // the `onIntegracaoMercadoLivreChanged` trigger (#782), which mirrors the conta
  // onto the freight doc and stamps the back-ref — so the fixture seeds BOTH, and
  // the back-ref in the canonical `documents/integracao/<id>` form the trigger and
  // the order importer agree on. Omitting it (as this fixture used to) validated a
  // shape the product never produces.
  batch.set(db().collection('integracao').doc(mlContaId), {
    tipo: 1, // INTEGRACAO_TIPO.mercadoLivre
    padrao: false,
    nome: `${prefix}-conta-ml`,
    cpf_cnpj: null,
    idCadIntTran: null,
    ativo: true,
    cor: null,
    modalidadeFreteImportacao: null,
    filialIntegracaoPedidoOuterRef: `documents/filiais/${prefix}-fil-001`,
    tabelaNormalOuterRef: null,
    tabelaPromocionalOuterRef: null,
    operacaoOuterRef: null,
    operacaoDevolucaoOuterRef: null,
    depositoOuterRef: null,
    dataCadastro: Date.now(),
  });
  batch.set(db().collection('int_frete').doc(mlIntId), {
    ...intFreteBase,
    tipo: 'mercadoLivre',
    nome: `${prefix}-frete-ml`,
    faixaCep: null,
    contaMercadoLivreMercadoEnviosOuterRef: `documents/integracao/${mlContaId}`,
  });
  batch.set(db().collection('pedidos').doc(mktPedidoId), {
    ehSaida: true,
    estado: 'pago',
    numero: mktPedidoId,
    itens: {},
    itensIds: [],
    descontoTotal: 0,
    timestamp: millisToMicros(Date.now()),
    freteInicial: {
      externalId: 'ML-0001',
      // Real ML importers (legacy and new) NEVER write externalOptionId (nor
      // printLabelId) — the fetch-label UI must light up off
      // externalOptionIntegracao alone, and this fixture pins that shape.
      externalOptionId: null,
      externalOptionIntegracao: 'mercadoLivre',
      externalOptionData: { shipment_id: 'SHP-123' },
      estado: 'postado',
      integracaoFreteOuterRef: `documents/int_frete/${mlIntId}`,
      modalidade: '0',
      codRastreio: 'BR123456789ML',
      valorCobrado: 25.9,
      custoCalculado: null,
      custoFinal: null,
      ehReverso: false,
      prazoExtra: 0,
      prazoDespacho: null,
      dataEntrega: null,
      dataPrevisaoEntrega: null,
      valor_assegurado: null,
      transportadora: null,
      veiculo: null,
      reboques: null,
      vagao: null,
      balsa: null,
      volumes: null,
      integracao_path: null,
      clienteRecebedorOuterReference: null,
      enderecoFreteOuterReference: null,
      ultimaModificacao: null,
    },
  });
  // Motoboy-freight pedido — carrier-less, so its etiqueta is the on-demand
  // generic PDF (no printLabelId, no buy step): `EtiquetaRowAction` must
  // light up 'imprimir' off `FREIGHT_TIPO_CAPS.motoboy` alone.
  batch.set(db().collection('pedidos').doc(motPedidoId), {
    ehSaida: true,
    estado: 'pago',
    numero: motPedidoId,
    itens: {},
    itensIds: [],
    descontoTotal: 0,
    timestamp: millisToMicros(Date.now()),
    clientePedidoOuterRef: `documents/clientes/${clienteId}`,
    freteInicial: {
      externalId: null,
      externalOptionId: null,
      externalOptionIntegracao: null,
      externalOptionData: null,
      estado: 'iniciado',
      integracaoFreteOuterRef: `documents/int_frete/${motoboyId}`,
      modalidade: '0',
      codRastreio: null,
      valorCobrado: 15,
      custoCalculado: null,
      custoFinal: null,
      ehReverso: false,
      prazoExtra: 0,
      prazoDespacho: null,
      dataEntrega: null,
      dataPrevisaoEntrega: null,
      valor_assegurado: null,
      transportadora: null,
      veiculo: null,
      reboques: null,
      vagao: null,
      balsa: null,
      volumes: null,
      integracao_path: null,
      clienteRecebedorOuterReference: null,
      enderecoFreteOuterReference: `documents/clientes/${clienteId}/enderecos/${enderecoId}`,
      ultimaModificacao: null,
    },
  });
  await batch.commit();

  return {
    base,
    clienteId,
    enderecoPath: `clientes/${clienteId}/enderecos/${enderecoId}`,
    retiradaId,
    retiradaNome,
    motoboyId,
    motoboyNome,
    mlIntId,
    mlContaId,
    mktPedidoId,
    motPedidoId,
  };
}

/**
 * Teardown for `seedPedidoFreteFixtures`. The marketplace fixture pedido is
 * seeded with a NON-null `freteInicial` already at `postado`, so the
 * `onPedidoChanged` trigger appends a `historicoFtIni` row for it — and,
 * because that same trigger records an opening row on create, a
 * `historicoEstadoPedido` row too. Both are swept BEFORE
 * `cleanupPedidoFixtures` deletes the parents, which never cascades.
 * (The pedidos this suite creates through `/pedidos/novo` mint a counter
 * `numero` without the run prefix, so no prefix sweep has ever reached them —
 * pre-existing, and the reason this pass is scoped by `numero` like the rest.)
 */
export async function cleanupPedidoFreteFixtures(prefix: string): Promise<void> {
  await cleanupEnderecos(`${prefix}-cli-001`);
  await cleanupPedidoSubcollectionByPrefix('historicoFtIni', prefix);
  await cleanupPedidoSubcollectionByPrefix('historicoEstadoPedido', prefix);
  await Promise.all([
    cleanupPedidoFixtures(prefix),
    cleanupByNamePrefix('int_frete', prefix),
    // The ML conta seeded alongside the marketplace freight doc (#782).
    cleanupByNamePrefix('integracao', prefix),
  ]);
}

/**
 * A canonical positive integer `numero` (15 digits, no leading zero) unique to
 * `prefix`. An imported Loja Integrada order's `numero` is the store's own order
 * number, so it cannot carry the run prefix the other fixtures put there; it is
 * derived from the prefix instead, so a retry (a new worker, a new prefix) gets
 * a new order — and a new deterministic pedido id.
 */
export function numeroPedidoLiE2e(prefix: string): string {
  const n = BigInt(`0x${createHash('sha256').update(prefix).digest('hex').slice(0, 13)}`);
  return String(100_000_000_000_000n + (n % 900_000_000_000_000n));
}

/**
 * The deterministic id an imported Loja Integrada pedido carries: the sha256
 * (lowercase hex, node's `crypto`) of the shared preimage `preimagemPedidoLi`
 * — the id the web's paid re-check recognises an imported order by. Throws for
 * values no imported order can carry, so a fixture can never seed an id the
 * app would read as "not imported".
 */
export function idPedidoLojaIntegradaE2e(contaId: string, numero: string): string {
  const preimagem = preimagemPedidoLi(contaId, numero);
  if (preimagem === null) {
    throw new Error(`idPedidoLojaIntegradaE2e: no preimage for (${contaId}, ${numero})`);
  }
  return createHash('sha256').update(preimagem).digest('hex');
}

/**
 * The Loja Integrada paid re-check on the `/pedidos` row (master plan step 15):
 * {@link seedPedidoFreteFixtures}'s cliente, endereço and Motoboy target, plus
 * ONE Loja Integrada conta and ONE `pago` pedido imported from it and already
 * routed at import to that Motoboy target — so its label is the generic one,
 * and nothing depends on the routing step.
 *
 * The pedido is written at its deterministic id
 * ({@link idPedidoLojaIntegradaE2e}), with the `numero` and the conta ref the id
 * is derived from: that identity is what makes the row run the paid re-check at
 * all. Its `numero` cannot carry the prefix ({@link numeroPedidoLiE2e}), so its
 * teardown deletes it BY ID, and the prefix rides `observacoesInternas` for the
 * stale sweep ({@link corpoPedidoConferenciaLiE2e}).
 *
 * The conta's own Loja Integrada freight doc is written FIRST, at the server
 * core's deterministic id with the canonical back-ref (the
 * {@link seedLojaIntegradaFreteFixtures} order), so a conta trigger on the
 * target project finds it in sync and writes nothing.
 */
export async function seedPedidoEtiquetaConferenciaLiFixtures(prefix: string): Promise<{
  frete: Awaited<ReturnType<typeof seedPedidoFreteFixtures>>;
  contaId: string;
  pedidoId: string;
  numero: string;
}> {
  const frete = await seedPedidoFreteFixtures(prefix);
  const vinculo = VINCULO_INT_FRETE_CONTA.lojaIntegrada;
  const contaId = `${prefix}-li-001`;
  const numero = numeroPedidoLiE2e(prefix);
  const pedidoId = idPedidoLojaIntegradaE2e(contaId, numero);
  const filialRef = `documents/filiais/${prefix}-fil-001`;
  const dataCadastro = Date.now();

  await db()
    .collection('int_frete')
    .doc(intFreteIdDaContaLi(contaId))
    .set({
      ativo: true,
      tipo: vinculo.tipoFrete,
      nome: contaId,
      filialIntegracaoFreteOuterRef: filialRef,
      contaMercadoLivreMercadoEnviosOuterRef: null,
      contaShopeeFreteOuterRef: null,
      [vinculo.campoBackRef]: `documents/integracao/${contaId}`,
      enderecoDeOrigem: null,
      dataCadastro,
      ultimaModificacao: dataCadastro,
      mapa: null,
      faixaCep: null,
      horarioDeCorte: null,
      prazoExtra: 0,
      client_id: null,
      client_secret: null,
    });
  await db().collection('integracao').doc(contaId).set({
    tipo: vinculo.tipoConta,
    padrao: false,
    nome: contaId,
    cpf_cnpj: null,
    idCadIntTran: null,
    ativo: true,
    cor: null,
    modalidadeFreteImportacao: null,
    filialIntegracaoPedidoOuterRef: filialRef,
    tabelaNormalOuterRef: null,
    tabelaPromocionalOuterRef: null,
    operacaoOuterRef: null,
    operacaoDevolucaoOuterRef: null,
    depositoOuterRef: null,
    dataCadastro,
  });
  await db()
    .collection('pedidos')
    .doc(pedidoId)
    .set(
      corpoPedidoConferenciaLiE2e({
        prefix,
        numero,
        contaId,
        clienteId: frete.clienteId,
        motoboyId: frete.motoboyId,
        enderecoPath: frete.enderecoPath,
      }),
    );

  return { frete, contaId, pedidoId, numero };
}

/**
 * The body of {@link seedPedidoEtiquetaConferenciaLiFixtures}'s pedido: `pago`,
 * imported from `contaId` as order `numero`, routed at import to the Motoboy
 * target.
 *
 * ⚠️ Its id (a sha256) and its `numero` (a bare integer) carry no prefix, so
 * the stale sweep could reach it by neither — and `cancel-in-progress` kills a
 * run before its afterAll, the dominant orphan source. So the prefix rides
 * `observacoesInternas`, a field the sweep queries for pedidos and one neither
 * the identity (conta ref + numero) nor the label reads.
 */
export function corpoPedidoConferenciaLiE2e(p: {
  readonly prefix: string;
  readonly numero: string;
  readonly contaId: string;
  readonly clienteId: string;
  readonly motoboyId: string;
  readonly enderecoPath: string;
}): Record<string, unknown> {
  return {
    ehSaida: true,
    estado: ESTADO_PEDIDO.pago,
    numero: p.numero,
    observacoesInternas: `${p.prefix} conferência de pagamento Loja Integrada`,
    itens: {},
    itensIds: [],
    descontoTotal: 0,
    timestamp: millisToMicros(Date.now()),
    clientePedidoOuterRef: `documents/clientes/${p.clienteId}`,
    integracaoPedidoOuterRef: `documents/integracao/${p.contaId}`,
    freteInicial: {
      externalId: null,
      externalOptionId: null,
      externalOptionIntegracao: null,
      // The shipping method the store sent — the conta mapa's key.
      externalOptionData: { id: 1001, code: 'A' },
      estado: ESTADO_FRETE.iniciado,
      // Routed at import: the Motoboy target, not the conta's freight doc.
      integracaoFreteOuterRef: `documents/int_frete/${p.motoboyId}`,
      modalidade: MODALIDADE_FRETE.cif,
      codRastreio: null,
      valorCobrado: 15,
      custoCalculado: null,
      custoFinal: null,
      ehReverso: false,
      prazoExtra: 0,
      prazoDespacho: null,
      dataEntrega: null,
      dataPrevisaoEntrega: null,
      valor_assegurado: null,
      transportadora: null,
      veiculo: null,
      reboques: null,
      vagao: null,
      balsa: null,
      volumes: null,
      integracao_path: null,
      clienteRecebedorOuterReference: null,
      enderecoFreteOuterReference: `documents/${p.enderecoPath}`,
      ultimaModificacao: null,
    },
  };
}

/**
 * Teardown for {@link seedPedidoEtiquetaConferenciaLiFixtures}: the Loja
 * Integrada pedido BY ID (its `numero` carries no prefix) with the trails the
 * `onPedidoChanged` trigger writes under it, then everything the prefix names.
 */
export async function cleanupPedidoEtiquetaConferenciaLiFixtures(
  prefix: string,
  pedidoId: string | null,
): Promise<void> {
  if (pedidoId !== null) {
    await cleanupPedidoSubcollection(pedidoId, 'historicoFtIni');
    await cleanupPedidoSubcollection(pedidoId, 'historicoEstadoPedido');
    await db().collection('pedidos').doc(pedidoId).delete();
  }
  await cleanupPedidoFreteFixtures(prefix);
}

/**
 * Fixture for the Shopee etiqueta row action (#1523, step 15): ONE pedido
 * (`<prefix>-ped-001`) whose `freteInicial` is the block the Shopee order
 * import writes when it stamps no `int_frete` ref, and nothing else — the
 * label route it reaches is stubbed by the spec, so no conta, `int_frete` or
 * cliente is read.
 *
 * What the block pins, each on purpose:
 *   - `externalOptionIntegracao: 'shopee'` and NO `integracaoFreteOuterRef` —
 *     the REF-LESS case, kept deliberately: since 2026-11-18 the importer
 *     stamps its conta's active `int_frete` ref on every pedido it CREATES, but
 *     one created while its conta had no active doc (or, on staging only, one
 *     imported before that) still has none (nothing backfills it), so the row
 *     must reach the provider off
 *     the block alone (`resolverIntFrete`, `fonte: 'bloco'`). The ref'd shape
 *     only adds a document the Shopee provider never reads;
 *   - `externalOptionId: null` — so the HoverCard opens off
 *     `FREIGHT_TIPO_CAPS.shopee.canFetchLabel` alone, never off a stored
 *     option id;
 *   - `externalId: null` — what the import writes whenever the order did not
 *     carry exactly one package; the provider must never need it (W18);
 *   - `estado: 'error'` — step 14's stamp after an NF-e upload failure, an
 *     estado the shared gates treat as ALREADY POSTED (`isFreteJaPostado`), so
 *     a provider without `reimpressao: 'mesmo-documento'` would ask the
 *     posted-risk confirm here. `error` is also stock-neutral, and it is where
 *     a pedido whose note was re-sent still has to arrange its first label.
 *
 * Built through `seedFreteInicial` — the one seeder the import itself starts
 * from — so every other key carries the importer's default. A separate helper
 * rather than a row in `seedPedidoFreteFixtures`: that one serves three other
 * specs, which would each seed (and fire the pedido triggers for) a document
 * they never read.
 */
export async function seedPedidoEtiquetaShopeeFixtures(prefix: string): Promise<{
  pedidoId: string;
}> {
  const pedidoId = `${prefix}-ped-001`;
  const agoraUs = millisToMicros(Date.now());

  await db()
    .collection('pedidos')
    .doc(pedidoId)
    .set({
      ehSaida: true,
      estado: ESTADO_PEDIDO.pago,
      numero: pedidoId,
      itens: {},
      itensIds: [],
      descontoTotal: 0,
      timestamp: agoraUs,
      freteInicial: {
        ...seedFreteInicial(MODALIDADE_FRETE.fob, true),
        externalOptionIntegracao: INTEGRACAO_FRETE.shopee,
        externalId: null,
        externalOptionId: null,
        integracaoFreteOuterRef: null,
        estado: ESTADO_FRETE.error,
        valorCobrado: 19.9,
        custoCalculado: 19.9,
        codRastreio: null,
        ultimaModificacao: agoraUs,
      },
    });

  return { pedidoId };
}

/**
 * Teardown for `seedPedidoEtiquetaShopeeFixtures`. The pedido is seeded with a
 * non-null `freteInicial`, so `onPedidoChanged` appends a `historicoFtIni` row
 * and an opening `historicoEstadoPedido` row — both swept BEFORE the parent is
 * deleted, which never cascades (the `cleanupPedidoFreteFixtures` order).
 */
export async function cleanupPedidoEtiquetaShopeeFixtures(prefix: string): Promise<void> {
  await cleanupPedidoSubcollectionByPrefix('historicoFtIni', prefix);
  await cleanupPedidoSubcollectionByPrefix('historicoEstadoPedido', prefix);
  await cleanupByFieldPrefix('pedidos', 'numero', prefix);
}

/**
 * Seed a pedido (with `numero = <prefix>-NNN`) plus one NFe doc in its
 * `nfev4` subcollection at the requested estado. Returns the pair of ids so
 * the test can mutate the NFe mid-run via `db().collection(...)...update(...)`.
 *
 * The NFe `timestamp` (ms since epoch) is what `NFCell`'s query orders by;
 * the helper stamps `Date.now()` so the seeded doc is the most-recent NFe.
 */
export async function seedPedidoWithNFe(
  prefix: string,
  index: number,
  estado: string,
): Promise<{ pedidoId: string; nfeId: string }> {
  const pedidoId = `${prefix}-${pad(index)}`;
  const nfeId = `${prefix}-${pad(index)}-nfe`;
  const now = Date.now();
  await db()
    .collection('pedidos')
    .doc(pedidoId)
    .set({
      ehSaida: true,
      estado: 'pago',
      numero: pedidoId,
      itens: {},
      itensIds: [],
      descontoTotal: 0,
      timestamp: millisToMicros(now),
      ultimaModificacao: millisToMicros(now),
      foiImpresso: false,
      // The TableView's NF column reads `pedido.id`, not these inner refs;
      // outer refs stay null so the cell exercises the snapshot path
      // without dragging a cliente lookup into the assertion.
      vendedorPedidoOuterRef: null,
      integracaoPedidoOuterRef: null,
      operacaoPedidoOuterRef: null,
      clientePedidoOuterRef: null,
      enderecoFiscalOuterRef: null,
      listaDePrecosOuterRef: null,
    });
  await seedNfeForPedido(pedidoId, nfeId, { estado });
  return { pedidoId, nfeId };
}

/**
 * Clean up a pedido seeded by `seedPedidoWithNFe` together with the NFe
 * docs in its `nfev4` subcollection. Subcollections are not cascaded by
 * the Firestore SDK; we delete them explicitly.
 */
export async function cleanupPedidoWithNFe(pedidoId: string): Promise<void> {
  const nfeSnap = await db().collection('pedidos').doc(pedidoId).collection('nfev4').get();
  if (!nfeSnap.empty) {
    const batch = db().batch();
    nfeSnap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  await db().collection('pedidos').doc(pedidoId).delete();
}

/**
 * Seed one `nfev4` doc under an EXISTING pedido — the same wire body
 * `seedPedidoWithNFe` writes (that helper couples the NF-e to its own pedido
 * seed), so a spec can attach an NF-e at any estado/chave/numeração to an
 * already-seeded pedido (e.g. an APROVADA NF-e whose `<det>` lines the
 * devolução flows reference per item, #1683 — pass `xmlNfeProc` for those).
 */
export async function seedNfeForPedido(
  pedidoId: string,
  nfeId: string,
  opts: {
    estado: string;
    chave?: string | null;
    numeracao?: number;
    /** The authorized `<nfeProc>` — what a devolução reads the origin's dets from. */
    xmlNfeProc?: string | null;
  },
): Promise<void> {
  const now = Date.now();
  await db()
    .collection('pedidos')
    .doc(pedidoId)
    .collection('nfev4')
    .doc(nfeId)
    .set({
      numeracao: opts.numeracao ?? 1,
      serie: 1,
      tpEmis: 1,
      estado: opts.estado,
      chave: opts.chave ?? null,
      idLote: null,
      infNFe: null,
      xml_nfe_proc: opts.xmlNfeProc ?? null,
      xml_epec_proc: null,
      xml_assinado: null,
      nRec: null,
      retries: null,
      cStat: null,
      xMotivo: null,
      error: null,
      timestamp: now,
      ultima_modificacao: now,
    });
}

/**
 * Sweep the devolução graph linked to an origin pedido: every devolução whose
 * `saidasRelacionadas` contains `originId`, and every troca saída linked to
 * each of those devoluções (skipping the origin itself). Query-based on the
 * link fields — these docs mint counter numeros (no run prefix in `numero`),
 * so a prefix sweep can't find them. Covers every retry attempt of a spec.
 */
export async function cleanupDevolucoesLinkedTo(originId: string): Promise<void> {
  const devolucoes = await db()
    .collection('pedidos')
    .where('saidasRelacionadas', 'array-contains', originId)
    .get();
  for (const dev of devolucoes.docs) {
    const saidas = await db()
      .collection('pedidos')
      .where('entradasRelacionadas', 'array-contains', dev.id)
      .get();
    for (const saida of saidas.docs) {
      if (saida.id !== originId) await saida.ref.delete();
    }
    await dev.ref.delete();
  }
}

/**
 * Point an integração's `operacaoDevolucaoOuterRef` at an operação (the
 * Flutter-ODM `documents/…` doc-path string), so the devolução flows resolve
 * a deterministic operação instead of the shared-staging entrada default.
 */
export async function linkIntegracaoOperacaoDevolucao(
  integracaoId: string,
  operacaoId: string,
): Promise<void> {
  await db()
    .collection('integracao')
    .doc(integracaoId)
    .update({ operacaoDevolucaoOuterRef: `documents/operacao/${operacaoId}` });
}

/**
 * Delete every doc of one pedido subcollection (Firestore never cascades) —
 * the pedido counterpart of `cleanupProdutoSubcollection`, for the `nfev4` /
 * `incidentes` docs the devolução flows seed or write on an origin pedido.
 */
export async function cleanupPedidoSubcollection(
  pedidoId: string,
  subcollection: string,
): Promise<void> {
  const snap = await db().collection('pedidos').doc(pedidoId).collection(subcollection).get();
  if (snap.empty) return;
  const batch = db().batch();
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}

/**
 * Sweep one subcollection off EVERY pedido whose `numero` starts with `prefix`
 * — for the trigger-written trails (`historicoEstadoPedido`, `historicoFtIni`)
 * a teardown cannot enumerate by hand: the rows appear asynchronously, on
 * whichever pedidos the run happened to touch. Same prefix range the parent
 * sweep uses, so it reaches exactly the docs `cleanupPedidoFixtures` is about
 * to delete — and it must run BEFORE that, or the rows outlive their parent.
 */
async function cleanupPedidoSubcollectionByPrefix(
  subcollection: string,
  prefix: string,
): Promise<void> {
  const snap = await db()
    .collection('pedidos')
    .where('numero', '>=', prefix)
    .where('numero', '<', `${prefix}${PREFIX_MAX}`)
    .get();
  await Promise.all(snap.docs.map((d) => cleanupPedidoSubcollection(d.id, subcollection)));
}

/**
 * Fixture set for the /nfe/comunicacoes suite: one filial (the page's
 * FilialPicker target), one pedido carrying a single emitted nfev4 doc
 * (deterministic 44-digit chave, denormalized `filialId`, distinctive
 * `numeracao` — the fields the nNF / pedido filter modes resolve through),
 * and three `filiais/{filialId}/enviNfe` audit docs:
 *
 *  - lote send  — estado '3' (Concluído),  cStat '100', targets `chave`
 *  - consulta   — estado '2' (Respondido), targets `chave`
 *  - transporte — estado 'e' (Erro) + error text, targets `chaveErro`
 *                 (a second chave, so filters can prove they exclude it)
 *
 * Timestamps are staggered so the list's `orderBy timestamp desc` is
 * deterministic — the erro doc is the newest and renders first.
 */
export async function seedEnviNfeFixtures(prefix: string): Promise<{
  filialId: string;
  pedidoId: string;
  pedidoNumero: string;
  nfeId: string;
  numeracao: number;
  chave: string;
  chaveErro: string;
  msgConcluidoId: string;
  msgRespondidoId: string;
  msgErroId: string;
}> {
  const filialId = `${prefix}-filial`;
  const pedidoId = `${prefix}-ped-001`;
  const nfeId = `${pedidoId}-nfe`;
  const msgConcluidoId = `${prefix}-msg-1`;
  const msgRespondidoId = `${prefix}-msg-2`;
  const msgErroId = `${prefix}-msg-3`;
  const numeracao = 777001;
  // 44 digits — the schema validates length only, not the check digit. Cross-
  // run isolation comes from the filial-scoped subcollection + the run-scoped
  // `filialId` equality on the nfev4 collection-group lookup.
  const chave = `${'1'.repeat(38)}777001`;
  const chaveErro = `${'2'.repeat(38)}777002`;
  const now = Date.now();

  // Filial — shape from `seedFiliais`.
  await db()
    .collection('filiais')
    .doc(filialId)
    .set({
      razaoSocial: filialId,
      fantasia: null,
      cnae: null,
      cnpj: '77000000000116',
      ie: '770000001',
      iest: null,
      imun: null,
      sede: {
        idExterno: null,
        logradouro: 'Av. Teste',
        numero: '1',
        bairro: 'Centro',
        complemento: null,
        cep: '01310100',
        codigoMunicipio: null,
        cidade: 'São Paulo',
        estado: 'SP',
        cPais: null,
        pais: null,
        nome: null,
        cpf_cnpj: null,
        rg: null,
        ie: null,
        imun: null,
        email: null,
        telefone: null,
      },
      timestamp: now,
    });

  // Pedido + nfev4 child — reuse `seedPedidoWithNFe` (passing `<prefix>-ped`
  // yields the same `<prefix>-ped-001` / `-nfe` ids), then patch the nfev4 doc
  // with the emitted-NFe fields the enviNfe filter resolution reads (`chave`,
  // denormalized `filialId`, `numeracao` for the nNF collection-group lookup).
  await seedPedidoWithNFe(`${prefix}-ped`, 1, 'a');
  await db().collection('pedidos').doc(pedidoId).collection('nfev4').doc(nfeId).update({
    numeracao,
    chave,
    filialId,
    cStat: '100',
    xMotivo: 'Autorizado o uso da NF-e',
  });

  const enviNfe = db().collection('filiais').doc(filialId).collection('enviNfe');
  const batch = db().batch();
  batch.set(enviNfe.doc(msgConcluidoId), {
    targetsChnfe: [chave],
    idLote: 1,
    indSinc: '1',
    xml_enviado: '<enviNFe versao="4.00"><idLote>1</idLote></enviNFe>',
    xml_retorno: JSON.stringify({
      retEnviNFe: { cStat: '104', protNFe: { infProt: { cStat: '100', chNFe: chave } } },
    }),
    nRec: null,
    cStat: '100',
    xMotivo: 'Autorizado o uso da NF-e',
    error: null,
    tpEmis: 1,
    estado: '3',
    timestamp: now,
    ultima_modificacao: now,
  });
  batch.set(enviNfe.doc(msgRespondidoId), {
    targetsChnfe: [chave],
    idLote: null,
    indSinc: null,
    xml_enviado: null,
    xml_retorno: JSON.stringify({
      retConsReciNFe: { cStat: '105', xMotivo: 'Lote em processamento' },
    }),
    nRec: '351000000777001',
    cStat: '105',
    xMotivo: 'Lote em processamento',
    error: null,
    tpEmis: 1,
    estado: '2',
    timestamp: now + 1_000,
    ultima_modificacao: now + 1_000,
  });
  batch.set(enviNfe.doc(msgErroId), {
    targetsChnfe: [chaveErro],
    idLote: 2,
    indSinc: '0',
    xml_enviado: '<enviNFe versao="4.00"><idLote>2</idLote></enviNFe>',
    xml_retorno: null,
    nRec: null,
    cStat: null,
    xMotivo: null,
    error: 'ECONNRESET: falha de transporte ao enviar o lote',
    tpEmis: 1,
    estado: 'e',
    timestamp: now + 2_000,
    ultima_modificacao: now + 2_000,
  });
  await batch.commit();

  return {
    filialId,
    pedidoId,
    pedidoNumero: pedidoId,
    nfeId,
    numeracao,
    chave,
    chaveErro,
    msgConcluidoId,
    msgRespondidoId,
    msgErroId,
  };
}

/**
 * Clean up everything `seedEnviNfeFixtures` wrote. Subcollections are not
 * cascaded by the Firestore SDK (same caveat as `cleanupPedidoWithNFe`):
 * sweep the filial's `enviNfe` docs explicitly, then reuse
 * `cleanupPedidoWithNFe` for the pedido + its `nfev4` docs.
 */
export async function cleanupEnviNfeFixtures(prefix: string): Promise<void> {
  const filialId = `${prefix}-filial`;
  const enviSnap = await db().collection('filiais').doc(filialId).collection('enviNfe').get();
  if (!enviSnap.empty) {
    const batch = db().batch();
    enviSnap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  await db().collection('filiais').doc(filialId).delete();
  await cleanupPedidoWithNFe(`${prefix}-ped-001`);
}

/**
 * Seed two variation groups for the produto-variações suite — Tamanhos
 * (P/M/G, ordem 1) and Cores (Azul/Verde, ordem 2, `permiteFotos`). Names are
 * prefix-scoped for the sweep; variant ids are fixed so the spec can assert
 * generated fake paths deterministically.
 */
export async function seedGruposDeVariacao(prefix: string): Promise<{
  tamanhosId: string;
  coresId: string;
}> {
  const col = db().collection('grupoDeVariacoes');
  const batch = db().batch();
  // grupoDeVariacoes datetimes are millisecondsSinceEpoch INT (#484/#486).
  const now = Date.now();
  const tamanhosId = `${prefix}-tam`;
  const coresId = `${prefix}-cor`;
  batch.set(col.doc(tamanhosId), {
    nome: `${prefix}-Tamanhos`,
    codigo: 'tam',
    ordem: 1,
    tipo: 1,
    permiteFotos: false,
    variacoesIds: ['p', 'm', 'g'],
    variacoes: [
      { id: 'p', nome: 'P', codigo: 'P', timestamp: now },
      { id: 'm', nome: 'M', codigo: 'M', timestamp: now },
      { id: 'g', nome: 'G', codigo: 'G', timestamp: now },
    ],
    timestamp: now,
  });
  batch.set(col.doc(coresId), {
    nome: `${prefix}-Cores`,
    codigo: 'cor',
    ordem: 2,
    tipo: 2,
    permiteFotos: true,
    variacoesIds: ['az', 'vd'],
    variacoes: [
      { id: 'az', nome: 'Azul', codigo: 'AZ', timestamp: now },
      { id: 'vd', nome: 'Verde', codigo: 'VD', timestamp: now },
    ],
    timestamp: now,
  });
  await batch.commit();
  return { tamanhosId, coresId };
}

/** The Loja Integrada linker fixtures (step 10): what the spec reads back. */
export interface VinculadorLojaIntegradaFixtures {
  readonly grupoId: string;
  /** The ACTIVE tipo-3 conta: the tab has one block for it. */
  readonly contaAtivaId: string;
  /** An INACTIVE tipo-3 conta: its stored link is listed apart. */
  readonly contaInativaId: string;
  /** The grupo's stored `linksVariacoesli`, in order. */
  readonly links: Record<string, unknown>[];
}

/**
 * The variation linker's fixtures (master plan step 10): two Loja Integrada
 * contas from `seedLojaIntegradaFixtures` (the first active, the second
 * inactive) and a grupo `Tamanhos` with three variantes (P/M/G) whose
 * `linksVariacoesli` holds three stored entries, in this order:
 *  1. a legacy-shaped valid link of the ACTIVE conta to grade 8946, options
 *     37097 → P, 37098 → M, 37099 → (none);
 *  2. a half-made entry of the active conta (no grade): invalid, carried back;
 *  3. a link of the INACTIVE conta, carried back.
 * Every id is a fake one; nothing here names a real store.
 */
export async function seedVinculadorLojaIntegradaFixtures(
  prefix: string,
): Promise<VinculadorLojaIntegradaFixtures> {
  await seedLojaIntegradaFixtures(prefix, 2);
  const contaAtivaId = `${prefix}-${pad(1)}`;
  const contaInativaId = `${prefix}-${pad(2)}`;
  const opcao = (id: number, nome: string, variantes: string[]) => ({
    li_option_id: id,
    li_option_name: nome,
    arakene_variation_id: variantes,
  });
  const links: Record<string, unknown>[] = [
    {
      name: 'Tamanho',
      grade_id: 8946,
      integracaoLiId: contaAtivaId,
      variationOptions: [opcao(37097, 'P', ['p']), opcao(37098, 'M', ['m']), opcao(37099, 'G', [])],
    },
    { integracaoLiId: contaAtivaId },
    {
      name: 'Cor',
      grade_id: 9001,
      integracaoLiId: contaInativaId,
      variationOptions: [opcao(1, 'Azul', ['g'])],
    },
  ];
  const grupoId = `${prefix}-grupo-li`;
  // grupoDeVariacoes datetimes are millisecondsSinceEpoch INT (#484/#486).
  const now = Date.now();
  await db()
    .collection('grupoDeVariacoes')
    .doc(grupoId)
    .set({
      nome: `${prefix}-Tamanhos`,
      codigo: null,
      ordem: 1,
      tipo: 1,
      permiteFotos: false,
      variacoesIds: ['p', 'm', 'g'],
      variacoes: [
        { id: 'p', nome: 'P', codigo: 'P', timestamp: now },
        { id: 'm', nome: 'M', codigo: 'M', timestamp: now },
        { id: 'g', nome: 'G', codigo: 'G', timestamp: now },
      ],
      linksVariacoesli: links,
      timestamp: now,
      ultimaModificacao: now,
    });
  return { grupoId, contaAtivaId, contaInativaId, links };
}

/** Teardown for `seedVinculadorLojaIntegradaFixtures`. */
export async function cleanupVinculadorLojaIntegradaFixtures(prefix: string): Promise<void> {
  await Promise.all([
    cleanupLojaIntegradaFixtures(prefix),
    cleanupByNamePrefix('grupoDeVariacoes', prefix),
  ]);
}

/** Full data of the `grupoDeVariacoes` doc `id`, or null (an Admin read — strongly consistent). */
export async function getGrupoDeVariacoesDoc(id: string): Promise<Record<string, unknown> | null> {
  const data = (await db().collection('grupoDeVariacoes').doc(id).get()).data();
  return data ? (data as Record<string, unknown>) : null;
}

/**
 * Another operator's save of the grupo's Loja Integrada links, landing while a
 * page has it open: the whole array replaced, the last-modified stamp moved.
 */
export async function escreverLinksVariacoesLiConcorrente(
  id: string,
  links: Record<string, unknown>[],
): Promise<void> {
  await db()
    .collection('grupoDeVariacoes')
    .doc(id)
    .update({ linksVariacoesli: links, ultimaModificacao: Date.now() });
}

/**
 * The fixed ids of the Shopee variation linker's fixtures (#1911 P14), shared
 * by the seed below and the spec's stubbed taxonomy, so the two cannot drift.
 * The category ids and names are INVENTED, never real Shopee categories;
 * `variacaoTamanho` is Shopee's public standard "Tamanho" variation.
 */
export const VINCULADOR_SHOPEE_E2E = {
  /** A Fashion leaf of the active conta: the spec's stub answers its tree. */
  categoriaModa: { categoryId: 990_101, nome: 'Calças inventadas' },
  /** The inactive conta's custom entry: never read from Shopee. */
  categoriaDaContaInativa: { categoryId: 990_105, nome: 'Bolsas inventadas' },
  variacaoTamanho: 101_056,
} as const;

/** The Shopee variation linker's fixtures (#1911 P14): what the spec reads back. */
export interface VinculadorShopeeFixtures {
  /** The grupo holding the stored entries below. */
  readonly grupoId: string;
  /** A grupo with variantes and NO `linksVariacoesShopee` key at all. */
  readonly grupoSemChaveId: string;
  /** That grupo's stored stamp: a save that writes anything moves it. */
  readonly ultimaModificacaoSemChave: number;
  /** The ACTIVE tipo-5 conta: the tab has one block for it. */
  readonly contaAtivaId: string;
  /** An INACTIVE tipo-5 conta: its stored entry is listed apart. */
  readonly contaInativaId: string;
  /** The grupo's stored `linksVariacoesShopee`, in order. */
  readonly links: Record<string, unknown>[];
  /** The grupo's stored `linksVariacoesli`: no save of the Shopee tab may touch it. */
  readonly linksLi: Record<string, unknown>[];
  /** The grupo's stored `linksVariacoesAmazon`: likewise. */
  readonly linksAmazon: Record<string, unknown>[];
}

/**
 * The Shopee variation linker's fixtures (#1911 P14): two Shopee contas from
 * `seedShopeeFixtures` (the first active, the second inactive) and two grupos.
 *
 * Grupo `Tamanhos` (variantes P/M/G) holds, in `linksVariacoesShopee`, in order:
 *  1. an import-shaped STANDARD entry of the active conta in the Fashion leaf,
 *     variation "Tamanho" with `variation_group_list: 0` (the shape the import
 *     wrote before it recorded the group), rows 6857 «P» → [p] and 6933 «M» →
 *     [m] — 6933 is absent from the spec's stubbed tree;
 *  2. a CUSTOM entry (`variation_id: 0`) of the inactive conta.
 * It also holds a Loja Integrada and an Amazon array, each naming a conta that
 * does not exist: the Loja Integrada tab lists its entry apart and reads
 * nothing from the store for it, and no tab on this page authors the Amazon
 * array (it is excluded from the form). Both must come back from every save
 * exactly as stored.
 *
 * Grupo `Cores` (variantes Azul/Verde) has no `linksVariacoesShopee` key.
 *
 * Every `variacoesIds` matches its `variacoes`, so a save that changes nothing
 * derives nothing. Every id is a fixture one; nothing here names a real shop.
 * Teardown: {@link cleanupVinculadorShopeeFixtures}.
 */
export async function seedVinculadorShopeeFixtures(
  prefix: string,
): Promise<VinculadorShopeeFixtures> {
  await seedShopeeFixtures(prefix, 2);
  const contaAtivaId = `${prefix}-${pad(1)}`;
  const contaInativaId = `${prefix}-${pad(2)}`;
  const opcao = (id: number, nome: string, variantes: string[]) => ({
    shopee_option_id: id,
    shopee_option_name: nome,
    arakene_variation_id: variantes,
  });
  const { categoriaModa, categoriaDaContaInativa, variacaoTamanho } = VINCULADOR_SHOPEE_E2E;
  const links: Record<string, unknown>[] = [
    {
      name: categoriaModa.nome,
      category_id: categoriaModa.categoryId,
      variation_id: variacaoTamanho,
      variation_group_list: 0,
      integracaoShopeeId: contaAtivaId,
      variationOptions: [opcao(6857, 'P', ['p']), opcao(6933, 'M', ['m'])],
    },
    {
      name: categoriaDaContaInativa.nome,
      category_id: categoriaDaContaInativa.categoryId,
      variation_id: 0,
      variation_group_list: 0,
      integracaoShopeeId: contaInativaId,
      variationOptions: [opcao(0, 'P', ['p'])],
    },
  ];
  const linksLi: Record<string, unknown>[] = [
    {
      name: 'Tamanho',
      grade_id: 990_201,
      integracaoLiId: `${prefix}-li-inexistente`,
      variationOptions: [
        { li_option_id: 990_211, li_option_name: 'P', arakene_variation_id: ['p'] },
      ],
    },
  ];
  const linksAmazon: Record<string, unknown>[] = [
    {
      integracaoAmazonId: `${prefix}-amazon-inexistente`,
      atributo: 'size_name',
      valores: [{ valor: 'G', arakene_variation_id: ['g'] }],
    },
  ];
  const grupoId = `${prefix}-grupo-shopee`;
  const grupoSemChaveId = `${prefix}-grupo-sem-chave`;
  // grupoDeVariacoes datetimes are millisecondsSinceEpoch INT (#484/#486).
  const now = Date.now();
  const col = db().collection('grupoDeVariacoes');
  const batch = db().batch();
  batch.set(col.doc(grupoId), {
    nome: `${prefix}-Tamanhos`,
    codigo: null,
    ordem: 1,
    tipo: 1,
    permiteFotos: false,
    variacoesIds: ['p', 'm', 'g'],
    variacoes: [
      { id: 'p', nome: 'P', codigo: 'P', timestamp: now },
      { id: 'm', nome: 'M', codigo: 'M', timestamp: now },
      { id: 'g', nome: 'G', codigo: 'G', timestamp: now },
    ],
    linksVariacoesShopee: links,
    linksVariacoesli: linksLi,
    linksVariacoesAmazon: linksAmazon,
    timestamp: now,
    ultimaModificacao: now,
  });
  batch.set(col.doc(grupoSemChaveId), {
    nome: `${prefix}-Cores`,
    codigo: null,
    ordem: 2,
    tipo: 2,
    permiteFotos: false,
    variacoesIds: ['az', 'vd'],
    variacoes: [
      { id: 'az', nome: 'Azul', codigo: 'AZ', timestamp: now },
      { id: 'vd', nome: 'Verde', codigo: 'VD', timestamp: now },
    ],
    timestamp: now,
    ultimaModificacao: now,
  });
  await batch.commit();
  return {
    grupoId,
    grupoSemChaveId,
    ultimaModificacaoSemChave: now,
    contaAtivaId,
    contaInativaId,
    links,
    linksLi,
    linksAmazon,
  };
}

/**
 * Teardown for `seedVinculadorShopeeFixtures`: the contas through
 * `cleanupShopeeFixtures` (their `brandshopee` rows first), then the grupos.
 */
export async function cleanupVinculadorShopeeFixtures(prefix: string): Promise<void> {
  await Promise.all([
    cleanupShopeeFixtures(prefix),
    cleanupByNamePrefix('grupoDeVariacoes', prefix),
  ]);
}

/**
 * The product import's write of a grupo's Shopee links landing while a page has
 * it open: its guarded update replaces the whole array and moves the
 * last-modified stamp (it also names `variacoes`/`variacoesIds`, unchanged here,
 * so they are left out).
 */
export async function escreverLinksVariacoesShopeeConcorrente(
  id: string,
  links: Record<string, unknown>[],
): Promise<void> {
  await db()
    .collection('grupoDeVariacoes')
    .doc(id)
    .update({ linksVariacoesShopee: links, ultimaModificacao: Date.now() });
}

/**
 * Seed a parent produto wired to the groups from `seedGruposDeVariacao` —
 * `grupoDeVariacoesUid` (bare ids) + `variacoesUid` (fake paths, group-major:
 * Tamanhos P + Cores Azul/Verde). Gives the per-variant photo sections
 * something to render. Returns the parent id.
 */
export async function seedProdutoComVariacoes(
  prefix: string,
  grupos: { tamanhosId: string; coresId: string },
): Promise<{ produtoId: string }> {
  const produtoId = `${prefix}-pai`;
  const fake = (g: string, v: string) => `documents/grupoDeVariacoes/${g}/variacoes/${v}`;
  await db()
    .collection('produtos')
    .doc(produtoId)
    .set({
      ultimaModificacao: Date.now(),
      nome: `${prefix}-pai`,
      sku: `${prefix.toUpperCase().replace(/-/g, '_')}_PAI`,
      paiId: null,
      ordem: null,
      grupoDeVariacoesUid: [grupos.tamanhosId, grupos.coresId],
      variacoesUid: [
        fake(grupos.tamanhosId, 'p'),
        fake(grupos.coresId, 'az'),
        fake(grupos.coresId, 'vd'),
      ],
      publicado: true,
      ehKit: false,
      ehKitVirtual: false,
      ofereceFreteGratis: false,
      permiteVendaSemEstoque: false,
      fotos: null,
      videos: null,
      timestamp: new Date().toISOString(),
    });
  return { produtoId };
}

/**
 * Seed a parent produto (`paiId: null`) plus one variation child
 * (`paiId: <parentId>`) — the fixture for the parents-only list filter
 * (#119) and the deletion-integrity flows (#117). Both names are
 * prefix-scoped for the sweep.
 */
export async function seedProdutoComFilho(prefix: string): Promise<{
  parentId: string;
  childId: string;
  parentNome: string;
  childNome: string;
  childSku: string;
}> {
  const parentId = `${prefix}-pai`;
  const childId = `${parentId}-filho`;
  const parentNome = `${prefix}-pai`;
  const childNome = `${prefix}-pai P`;
  const childSku = `${prefix.toUpperCase().replace(/-/g, '_')}_PAI_P`;
  const now = new Date().toISOString();
  const base = {
    ultimaModificacao: Date.now(),
    publicado: true,
    ehKit: false,
    ehKitVirtual: false,
    ofereceFreteGratis: false,
    permiteVendaSemEstoque: false,
    fotos: null,
    videos: null,
    timestamp: now,
  };
  const batch = db().batch();
  batch.set(db().collection('produtos').doc(parentId), {
    ...base,
    nome: parentNome,
    sku: `${prefix.toUpperCase().replace(/-/g, '_')}_PAI`,
    paiId: null,
    ordem: null,
  });
  batch.set(db().collection('produtos').doc(childId), {
    ...base,
    nome: childNome,
    sku: childSku,
    paiId: parentId,
    ordem: 0,
  });
  await batch.commit();
  return { parentId, childId, parentNome, childNome, childSku };
}

/**
 * Seed one simple produto to use as a kit COMPONENT (`ehKit: false`) with a known
 * `custo`, so the Kit tab can add it and recompute the kit cost. Returns id/nome/sku.
 * `suffix` distinguishes multiple components under one prefix (default keeps the
 * historical `<prefix>-comp` id).
 */
export async function seedComponenteKit(
  prefix: string,
  custo = 10,
  suffix = 'comp',
): Promise<{ id: string; nome: string; sku: string }> {
  const id = `${prefix}-${suffix}`;
  const nome = `${prefix}-${suffix}`;
  const sku = `${prefix.toUpperCase().replace(/-/g, '_')}_${suffix.toUpperCase()}`;
  await db().collection('produtos').doc(id).set({
    ultimaModificacao: Date.now(),
    nome,
    sku,
    custo,
    paiId: null,
    ordem: null,
    publicado: true,
    ehKit: false,
    ehKitVirtual: false,
    ofereceFreteGratis: false,
    permiteVendaSemEstoque: false,
    fotos: null,
    videos: null,
    timestamp: new Date().toISOString(),
  });
  return { id, nome, sku };
}

/**
 * Seed a kit produto whose `componentesKit` references `componentId` — the
 * Flutter wire shape: a map keyed by the component's doc id plus the
 * denormalized `componentesKitKeys` id array the delete guard queries.
 */
export async function seedKitReferencing(
  prefix: string,
  componentId: string,
): Promise<{ kitId: string; kitNome: string }> {
  const kitId = `${prefix}-kit`;
  const kitNome = `${prefix}-kit`;
  await db()
    .collection('produtos')
    .doc(kitId)
    .set({
      ultimaModificacao: Date.now(),
      nome: kitNome,
      sku: `${prefix.toUpperCase().replace(/-/g, '_')}_KIT`,
      paiId: null,
      ordem: null,
      publicado: true,
      ehKit: true,
      ehKitVirtual: false,
      ofereceFreteGratis: false,
      permiteVendaSemEstoque: false,
      componentesKitKeys: [componentId],
      componentesKit: { [componentId]: { quantidade: 1, limitarEstoque: false } },
      fotos: null,
      videos: null,
      timestamp: new Date().toISOString(),
    });
  return { kitId, kitNome };
}

/**
 * Seed a per-depósito estoque doc `produtos/<id>/estoques/est-<produtoId>-<depositoId>`
 * with the full wire shape the app's converter parses (see the shape asserted in
 * `produto-estoque.emulator.e2e.spec.ts`). Quantities are Admin-seeded — display
 * tests don't go through the `aplicarEstoque` callable.
 */
export async function seedEstoqueDoc(
  produtoId: string,
  depositoId: string,
  quantidade: number,
  quantidadeReservada = 0,
): Promise<void> {
  await db()
    .collection('produtos')
    .doc(produtoId)
    .collection('estoques')
    .doc(`est-${produtoId}-${depositoId}`)
    .set({
      parentId: produtoId,
      depositoOuterRef: `documents/depositos/${depositoId}`,
      quantidade,
      quantidadeReservada,
      localizacao: null,
      variacoes: null,
      ultimaModificacao: Date.now(),
      dataCriacao: Date.now(),
    });
}

/**
 * Seed the graph the kit available-stock e2e needs (#238): one active depósito,
 * two `limitarEstoque` components with stock there (c1: 10−1 res → 9/2 = 4.5
 * buildable; c2: 11 → 11/3 ≈ 3.67 buildable = the min) and a kit produto
 * (quantidades 2 and 3) holding 1 pre-assembled unit of its own — so the
 * Estoque tab's Disponível cell must read `1,00 (4,67)`.
 */
export async function seedKitEstoqueFixtures(prefix: string): Promise<{
  kitId: string;
  comp1Id: string;
  comp2Id: string;
  depositoId: string;
  depositoNome: string;
}> {
  const dep = await seedDepositoAtivo(prefix);
  const comp1 = await seedComponenteKit(prefix, 10, 'comp1');
  const comp2 = await seedComponenteKit(prefix, 10, 'comp2');

  const kitId = `${prefix}-kit`;
  await db()
    .collection('produtos')
    .doc(kitId)
    .set({
      ultimaModificacao: Date.now(),
      nome: `${prefix}-kit`,
      sku: `${prefix.toUpperCase().replace(/-/g, '_')}_KIT`,
      paiId: null,
      ordem: null,
      publicado: true,
      ehKit: true,
      ehKitVirtual: false,
      ofereceFreteGratis: false,
      permiteVendaSemEstoque: false,
      componentesKitKeys: [comp1.id, comp2.id],
      componentesKit: {
        [comp1.id]: { quantidade: 2, limitarEstoque: true },
        [comp2.id]: { quantidade: 3, limitarEstoque: true },
      },
      fotos: null,
      videos: null,
      timestamp: new Date().toISOString(),
    });

  await seedEstoqueDoc(kitId, dep.id, 1, 0);
  await seedEstoqueDoc(comp1.id, dep.id, 10, 1);
  await seedEstoqueDoc(comp2.id, dep.id, 11, 0);

  return {
    kitId,
    comp1Id: comp1.id,
    comp2Id: comp2.id,
    depositoId: dep.id,
    depositoNome: dep.nome,
  };
}

/**
 * Seed the graph the "Gerar Variações" edit-flow e2e needs:
 *  - a component produto `C` (ehKit:false, custo 10) with two variation children
 *    `C-P` (size P) and `C-M` (size M);
 *  - a kit `K` (ehKit:true) whose `componentesKit` references `C` (quantidade 2,
 *    custo 20 = 10×2 so the parent KitManager's cost recompute leaves the form
 *    pristine) with two kit variations, `K-P` and `K-M`, ready for recipes.
 *
 * No `grupoDeVariacoes` docs are written — the matcher only compares the trailing
 * variant id of each `variacoesUid`, so a synthetic grupo id in the fake path is
 * enough (the C1/overlap path used here never resolves a grupo). After Gerar +
 * save, `K-P.componentesKit` should key `C-P` (overlap on size P).
 */
export async function seedKitParaGerar(prefix: string): Promise<{
  kitId: string;
  varKitPId: string;
  varKitPNome: string;
  varKitMId: string;
  componentId: string;
  componentNome: string;
  varCompPId: string;
  varCompMId: string;
}> {
  const grupoTam = `${prefix}-tam`;
  const fake = (v: string) => `documents/grupoDeVariacoes/${grupoTam}/variacoes/${v}`;
  const sku = (s: string) => `${prefix.toUpperCase().replace(/-/g, '_')}_${s}`;
  const base = {
    ultimaModificacao: Date.now(),
    publicado: true,
    ehKitVirtual: false,
    ofereceFreteGratis: false,
    permiteVendaSemEstoque: false,
    fotos: null,
    videos: null,
    timestamp: new Date().toISOString(),
  };

  const componentId = `${prefix}-comp`;
  const componentNome = `${prefix}-comp`;
  const varCompPId = `${componentId}-p`;
  const varCompMId = `${componentId}-m`;
  const kitId = `${prefix}-kit`;
  const varKitPId = `${kitId}-p`;
  const varKitPNome = `${prefix}-kit P`;
  const varKitMId = `${kitId}-m`;

  const batch = db().batch();
  // Component parent + its two variation children (size P / M).
  batch.set(db().collection('produtos').doc(componentId), {
    ...base,
    nome: componentNome,
    sku: sku('COMP'),
    custo: 10,
    paiId: null,
    ordem: null,
    ehKit: false,
  });
  batch.set(db().collection('produtos').doc(varCompPId), {
    ...base,
    nome: `${componentNome} P`,
    sku: sku('COMP_P'),
    custo: 10,
    paiId: componentId,
    ordem: 0,
    ehKit: false,
    variacoesUid: [fake('p')],
  });
  batch.set(db().collection('produtos').doc(varCompMId), {
    ...base,
    nome: `${componentNome} M`,
    sku: sku('COMP_M'),
    custo: 12,
    paiId: componentId,
    ordem: 1,
    ehKit: false,
    variacoesUid: [fake('m')],
  });
  // Kit parent referencing the component, with size-P and size-M variations.
  batch.set(db().collection('produtos').doc(kitId), {
    ...base,
    nome: `${prefix}-kit`,
    sku: sku('KIT'),
    custo: 20,
    paiId: null,
    ordem: null,
    ehKit: true,
    componentesKit: { [componentId]: { quantidade: 2, limitarEstoque: true } },
    componentesKitKeys: [componentId],
  });
  batch.set(db().collection('produtos').doc(varKitPId), {
    ...base,
    nome: varKitPNome,
    sku: sku('KIT_P'),
    paiId: kitId,
    ordem: 0,
    ehKit: true,
    variacoesUid: [fake('p')],
  });
  batch.set(db().collection('produtos').doc(varKitMId), {
    ...base,
    nome: `${prefix}-kit M`,
    sku: sku('KIT_M'),
    paiId: kitId,
    ordem: 1,
    ehKit: true,
    variacoesUid: [fake('m')],
  });
  await batch.commit();
  return {
    kitId,
    varKitPId,
    varKitPNome,
    varKitMId,
    componentId,
    componentNome,
    varCompPId,
    varCompMId,
  };
}

/**
 * Seed a Mercado Livre variation-link doc under the produto — the Flutter
 * shape: `produtos/<id>/variacaoMercadoLivre/<x>` with `produtoVariacaoOuterRef`
 * pointing back at the produto. The STORED form is `documents/`-prefixed
 * (`pathWithDocuments` — `OuterRefField.toJson`; the provider feeds
 * `pathNoDocuments` into the constructor, but `fromJson` re-prefixes before
 * persisting). Makes the produto "marketplace-linked" for the delete guard.
 */
export async function seedVariacaoMlLink(produtoId: string): Promise<void> {
  await db()
    .collection('produtos')
    .doc(produtoId)
    .collection('variacaoMercadoLivre')
    .doc('mlb-test')
    .set({
      id: 123456789,
      produtoVariacaoOuterRef: `documents/produtos/${produtoId}`,
      produtoMercadoLivreOuterRef: `documents/produtos/${produtoId}/produtoMercadoLivre/mlb-item`,
      sku: null,
    });
}

/**
 * Seed one plain produto plus a PUBLISHED `produtoMercadoLivre` link doc bound
 * to the given integração (the old Flutter wire shape: `contaOuterRef` as the
 * `documents/`-prefixed doc-path string, short-code `estado`), so the produto
 * editor's Mercado Livre tab has a published row to render without any live
 * ML backend.
 */
export async function seedProdutoMlPublicado(
  prefix: string,
  integracaoId: string,
): Promise<{ produtoId: string; nome: string; mlItemId: string }> {
  const produtoId = `${prefix}-prod`;
  const nome = `${prefix}-prod`;
  const mlItemId = 'MLB3609679155';
  const now = Date.now();
  const batch = db().batch();
  batch.set(db().collection('produtos').doc(produtoId), {
    ultimaModificacao: Date.now(),
    nome,
    sku: `${prefix.toUpperCase().replace(/-/g, '_')}_ML`,
    publicado: true,
    ehKit: false,
    ehKitVirtual: false,
    ofereceFreteGratis: false,
    permiteVendaSemEstoque: false,
    fotos: null,
    videos: null,
    paiId: null,
    ordem: null,
    timestamp: new Date().toISOString(),
    // The conta-link denorm the bulk stock push reads to decide which channels
    // a selection touches (#819). Without it the produto looks unlinked and the
    // dialog reports "Produto não tem integrações".
    integracoesComProduto: [integracaoId],
  });
  batch.set(
    db().collection('produtos').doc(produtoId).collection('produtoMercadoLivre').doc(mlItemId),
    {
      contaOuterRef: `documents/integracao/${integracaoId}`,
      channels: ['marketplace'],
      estado: 'p',
      id: mlItemId,
      sku: null,
      descricao: null,
      site_id: 'MLB',
      title: nome,
      category_id: 'MLB31447',
      condition: 'new',
      listing_type_id: 'gold_special',
      crossdocking: 0,
      freteGratis: false,
      precoPublicado: 79.9,
      tarifaFrete: null,
      comissao: null,
      isUserProductModel: false,
      video_id: null,
      attributes: null,
      errors: null,
      ultimaModificacao: now,
      dataCadastro: now,
    },
  );
  await batch.commit();
  return { produtoId, nome, mlItemId };
}

/**
 * Seed a produto published as a **User-Products FAMILY** (#1142): a parent link
 * whose `id` is ML's numeric family key, plus one `variacaoMercadoLivre` member
 * per variation — each with its own `itemId` and its own raw ML status, which is
 * where a family's real state lives.
 *
 * ⚠️ The member links go under the PARENT produto here, not under variation
 * children. Publish writes them under each child, but the editor reads them by
 * `produtoMercadoLivreOuterRef` through a collection-group query, so the parent
 * is a valid — and much cheaper — place to seed them: no child produtos to
 * create, and none to sweep afterwards. The one thing that must be faithful is
 * the ref, because that is the key the query matches on.
 *
 * The statuses are deliberately DIFFERENT from each other and from the parent's,
 * so an assertion cannot pass by reading the family summary instead of the
 * member rows.
 */
export async function seedProdutoMlFamilia(
  prefix: string,
  integracaoId: string,
): Promise<{
  produtoId: string;
  familyId: string;
  membros: Array<{ itemId: string; cor: string }>;
}> {
  const produtoId = `${prefix}-familia`;
  const familyId = '6264141844942250';
  const membros = [
    { itemId: 'MLB4000000001', cor: 'Azul', status: 'active', sub: [] as string[] },
    { itemId: 'MLB4000000002', cor: 'Verde', status: 'paused', sub: ['out_of_stock'] },
  ];
  const now = Date.now();
  const batch = db().batch();
  batch.set(db().collection('produtos').doc(produtoId), {
    ultimaModificacao: now,
    nome: produtoId,
    sku: `${prefix.toUpperCase().replace(/-/g, '_')}_FAM`,
    publicado: true,
    ehKit: false,
    ehKitVirtual: false,
    ofereceFreteGratis: false,
    permiteVendaSemEstoque: false,
    fotos: null,
    videos: null,
    paiId: null,
    ordem: null,
    timestamp: new Date().toISOString(),
    integracoesComProduto: [integracaoId],
  });
  batch.set(
    db().collection('produtos').doc(produtoId).collection('produtoMercadoLivre').doc(familyId),
    {
      contaOuterRef: `documents/integracao/${integracaoId}`,
      channels: ['marketplace'],
      estado: 'p',
      // ⚠️ The FAMILY id, not an item id — that is the shape that made a
      // member's status unreachable before #1142.
      id: familyId,
      sku: null,
      descricao: null,
      site_id: 'MLB',
      title: produtoId,
      category_id: 'MLB31447',
      condition: 'new',
      listing_type_id: 'gold_special',
      crossdocking: 0,
      freteGratis: false,
      precoPublicado: 79.9,
      tarifaFrete: null,
      comissao: null,
      isUserProductModel: true,
      video_id: null,
      attributes: null,
      errors: null,
      status: 'active',
      sub_status: [],
      ultimaModificacao: now,
      dataCadastro: now,
    },
  );
  for (const m of membros) {
    batch.set(
      db().collection('produtos').doc(produtoId).collection('variacaoMercadoLivre').doc(m.itemId),
      {
        id: null,
        itemId: m.itemId,
        userProductId: null,
        contaOuterRef: `documents/integracao/${integracaoId}`,
        produtoVariacaoOuterRef: `documents/produtos/${produtoId}`,
        produtoMercadoLivreOuterRef: `documents/produtos/${produtoId}/produtoMercadoLivre/${familyId}`,
        sku: `${m.itemId}-SKU`,
        attributes: [{ id: 'COLOR', name: 'Cor', value_name: m.cor }],
        status: m.status,
        sub_status: m.sub,
        moderacoes: null,
      },
    );
  }
  await batch.commit();
  return { produtoId, familyId, membros: membros.map((m) => ({ itemId: m.itemId, cor: m.cor })) };
}

/**
 * Fixture ids of the Shopee produto suite — never a real shop or listing. The
 * shop id is what the storefront link is built from, so the spec asserts it.
 */
export const SHOPEE_E2E_SHOP_ID = 987654;
export const SHOPEE_E2E_ITEM_ATIVO = 1000001;
export const SHOPEE_E2E_ITEM_KIT_REMOVIDO = 1000002;

/**
 * Seed one plain produto holding THREE Shopee listing links on one conta, in
 * the `prodshopee` shape apps/shopee writes (parsed through the one write
 * schema, `produtoShopeeLinkSchema`, so a fixture cannot drift from it), so the
 * produto editor's Shopee tab has each reading to render with no apps/shopee
 * running:
 *
 *  - `ativo` — live and deboosted, with one deboost violation and a CURRENT
 *    price refusal (its refusal stamp is newer than its clean-send stamp);
 *  - `kitRemovido` — a native kit Shopee removed (`removido`, `SELLER_DELETE`);
 *  - `rascunho` — a draft never published (`item_id: null`), with NO category
 *    and NO brand chosen (`brand_id: null`) and no publish lock (it reads
 *    `livre`). Two consequences the Shopee tab's draft editor (#1911 P10)
 *    relies on: its `categoria-ausente` and `marca-nao-escolhida` pendências
 *    show in EVERY test that opens the conta, and it makes NO apps/shopee
 *    request on render — a category's bands are read only once a category
 *    exists — so a spec that renders it needs no taxonomy stub.
 *
 * Also stamps the conta's `shop_id` with {@link SHOPEE_E2E_SHOP_ID}: the
 * fixture conta `seedShopeeFixtures` writes carries none, and without it no
 * storefront link can be built.
 *
 * Every id is deterministic (`${prefix}-prod`, `${prefix}-ativo`, …) so
 * `afterAll` can sweep the link subcollection even when `beforeAll` dies
 * mid-way. ⚠️ A seeded `prodshopee` fires the staging link trigger, which only
 * stamps the produto's `integracoesComProduto` (it never calls Shopee); the
 * produto carries no kit recipe, so no recipe aviso is opened for it.
 */
export async function seedProdutoShopeeVinculado(
  prefix: string,
  integracaoId: string,
): Promise<{
  produtoId: string;
  links: { ativo: string; kitRemovido: string; rascunho: string };
}> {
  const produtoId = `${prefix}-prod`;
  const links = {
    ativo: `${prefix}-ativo`,
    kitRemovido: `${prefix}-kit-removido`,
    rascunho: `${prefix}-rascunho`,
  };
  const now = Date.now();
  const contaRef = `documents/integracao/${integracaoId}`;
  const batch = db().batch();
  batch.update(db().collection('integracao').doc(integracaoId), { shop_id: SHOPEE_E2E_SHOP_ID });
  batch.set(db().collection('produtos').doc(produtoId), {
    ultimaModificacao: now,
    nome: produtoId,
    sku: `${prefix.toUpperCase().replace(/-/g, '_')}_SHP`,
    publicado: true,
    ehKit: false,
    ehKitVirtual: false,
    ofereceFreteGratis: false,
    permiteVendaSemEstoque: false,
    fotos: null,
    videos: null,
    paiId: null,
    ordem: null,
    timestamp: new Date().toISOString(),
    integracoesComProduto: [integracaoId],
  });
  const linksCol = db().collection('produtos').doc(produtoId).collection('prodshopee');
  batch.set(
    linksCol.doc(links.ativo),
    produtoShopeeLinkSchema.parse({
      contaProdutoShopeeOuterRef: contaRef,
      item_name: `${prefix}-ativo`,
      item_id: SHOPEE_E2E_ITEM_ATIVO,
      category_id: 100087,
      item_status: SHOPEE_ITEM_STATUS.normal,
      estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo,
      deboost: true,
      publicadoEm: now - 86_400_000,
      violacoesLidasEm: now,
      violations: [
        {
          kind: 'deboost',
          violation_type: 'Imagem de baixa qualidade (e2e)',
          violation_reason: 'A foto principal semeada pelo e2e está desfocada.',
          suggestion: 'Envie uma foto nítida.',
          fix_deadline_time: now + 7 * 86_400_000,
          update_time: now,
          suggested_category: null,
          days_to_fix: null,
        },
      ],
      precoEnviadoEm: now - 3_600_000,
      precoRecusaEm: now,
      precoRecusaCodigo: 'erp:fixture-e2e',
      precoRecusaMotivo: 'fixture-e2e',
      precoRecusaMensagem: 'Recusa de preço semeada pelo e2e.',
    }),
  );
  batch.set(
    linksCol.doc(links.kitRemovido),
    produtoShopeeLinkSchema.parse({
      contaProdutoShopeeOuterRef: contaRef,
      item_name: `${prefix}-kit`,
      item_id: SHOPEE_E2E_ITEM_KIT_REMOVIDO,
      category_id: 100087,
      item_status: SHOPEE_ITEM_STATUS.sellerDelete,
      estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.removido,
      kitNativo: true,
      publicadoEm: now - 2 * 86_400_000,
    }),
  );
  batch.set(
    linksCol.doc(links.rascunho),
    produtoShopeeLinkSchema.parse({
      contaProdutoShopeeOuterRef: contaRef,
      item_name: `${prefix}-rascunho`,
      item_id: null,
      category_id: null,
      brand_id: null,
    }),
  );
  await batch.commit();
  return { produtoId, links };
}

/** Fixture item id of the ONE listing {@link seedEditorRascunhoShopee} seeds on its second conta — never a real one. */
const SHOPEE_E2E_ITEM_REMOVIDO = 1000003;

/** The stored Descrição (`produtos/<id>/extraData/singleton.descricao`) {@link seedEditorRascunhoShopee} gives the produto. */
const DESCRICAO_PRODUTO_SHOPEE_E2E = 'Descrição do produto semeada pelo e2e da Shopee.';

/**
 * What the produto editor's Shopee DRAFT editor (#1911 P10) needs on top of
 * {@link seedProdutoShopeeVinculado} — call it AFTER that seed (same `prefix`)
 * and after `seedShopeeFixtures(prefix, 2)`:
 *
 *  - **a second conta, `contaSoRemovido`, holding ONE `removido` listing** of
 *    the produto (`${prefix}-removido`, an ordinary listing — not a kit). Two
 *    reasons. The tab lists contas through an UNORDERED, bounded query and
 *    reads by id only the contas a link of this produto names, so on a shared
 *    staging project with many Shopee contas a conta holding nothing of this
 *    produto might get no tab at all; the link makes its tab certain. And a
 *    `removido` listing is exactly what the second-listing confirmation
 *    IGNORES (`vinculosQueExigemConfirmacaoShopee`, `@delfrance/schemas` — the
 *    set the draft route's create refuses with too — counts only a live
 *    listing, a superseded one still on Shopee, or a draft), so "Novo
 *    anúncio" there opens the new draft with NO confirmation — the near-miss
 *    of conta 1, whose live listing and draft ask first. The conta is also
 *    made ACTIVE (`seedShopeeFixtures` seeds every even conta inactive):
 *    whether a draft may start on an inactive conta is not what that case
 *    is about.
 *  - **the produto's stored Descrição** (`extraData/singleton`, through the
 *    schema), so a draft with no description of its own has no `sem-descricao`
 *    pendência: the pendências read the STORED produto documents the publish
 *    reads, never the form.
 *
 * Every id is deterministic. Teardown: the spec's `prodshopee` and
 * `extraData` subcollection sweeps (`cleanupProdutoSubcollection`) BEFORE the
 * produto's, then `cleanupShopeeFixtures` — Firestore never cascades.
 */
export async function seedEditorRascunhoShopee(
  prefix: string,
  contaSoRemovido: string,
): Promise<{ removido: string }> {
  const produtoId = `${prefix}-prod`;
  const removido = `${prefix}-removido`;
  const now = Date.now();
  const produtoRef = db().collection('produtos').doc(produtoId);
  const batch = db().batch();
  batch.update(db().collection('integracao').doc(contaSoRemovido), { ativo: true });
  batch.set(
    produtoRef.collection('prodshopee').doc(removido),
    produtoShopeeLinkSchema.parse({
      contaProdutoShopeeOuterRef: `documents/integracao/${contaSoRemovido}`,
      item_name: `${prefix}-removido`,
      item_id: SHOPEE_E2E_ITEM_REMOVIDO,
      category_id: 100087,
      item_status: SHOPEE_ITEM_STATUS.sellerDelete,
      estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.removido,
      publicadoEm: now - 3 * 86_400_000,
    }),
  );
  batch.set(
    produtoRef.collection('extraData').doc(PRODUTO_EXTRA_DATA_DOC_ID),
    produtoExtraDataSchema.parse({ descricao: DESCRICAO_PRODUTO_SHOPEE_E2E }),
  );
  await batch.commit();
  return { removido };
}

/**
 * Fixture Shopee category of the READY draft {@link seedRascunhoProntoShopee}
 * seeds (the one the other seeded links carry) — the spec stubs that
 * category's tree node and bands; its category-pick test also stubs the
 * fixture root above it and one sibling leaf (fixture ids too).
 */
export const SHOPEE_E2E_CATEGORIA = 100087;

/**
 * A SECOND produto, `${prefix}-pronto`, holding ONE Shopee draft READY to
 * publish on `integracaoId` — what the produto editor's «Publicar» on a draft
 * (#1911 P11) needs. Call it AFTER {@link seedProdutoShopeeVinculado} (same
 * `prefix` and conta): that seed stamps the conta's `shop_id`.
 *
 *  - The draft `${prefix}-pronto-rascunho` — `item_id: null`, no publish lock
 *    (it reads `livre`) — has a category ({@link SHOPEE_E2E_CATEGORIA}),
 *    «Sem marca» (`brand_id: 0`: a CHOSEN brand, never the `null` of "not
 *    chosen") and a non-blank title; its description is `null`, so the
 *    produto's STORED Descrição (seeded here, through the schema) stands in.
 *    So it has no pendência once its category's bands are read — and those
 *    are a request to apps/shopee, which the spec stubs, per test, for the
 *    tests that open this produto alone.
 *  - Why a produto of its OWN: the Shopee tab reads the bands of every draft
 *    of ITS produto that has a category, on render — so a categorised draft
 *    beside {@link seedProdutoShopeeVinculado}'s links would add an apps/shopee
 *    read to every test of the spec. And the conta holds nothing else of this
 *    produto, so its Publicar confirmation carries no second-listing warning
 *    (`vinculosQueExigemConfirmacaoShopee`, `@delfrance/schemas`, without the
 *    draft being published).
 *  - The produto has NO weight (neither `pesoBrutoKg` nor `pesoLiquidoKg`), so
 *    `sem-peso` on campo `weight` — what the spec's publish stub answers — is
 *    ONE of the refusals the listing assembly (`montarAnuncio`) raises for it,
 *    and the FIRST row of its answer: the assembly checks the weight right
 *    after the name, the description and the category, which this draft
 *    passes under the spec's stubbed bands. It is not the only row: the real
 *    422 is the UNION of every refusal found, and this produto also has no
 *    dimensions (`sem-dimensoes`), no photos (`fotos: null` ⇒ `sem-fotos`)
 *    and no price (`sem-preco`, a create's) — plus whatever the conta's stock
 *    band and logistics add. The stub's one-row answer («1 problema») is a
 *    deliberate simplification (design-DC-web §3), so the spec asserts row
 *    `-0`, never the row count nor the header's total.
 *
 * Every id is deterministic. Teardown: the spec's `prodshopee` and `extraData`
 * sweeps of THIS produto (`cleanupProdutoSubcollection`) before
 * `cleanupByNamePrefix('produtos', prefix)` — its `nome` carries the prefix —
 * since Firestore never cascades.
 */
export async function seedRascunhoProntoShopee(
  prefix: string,
  integracaoId: string,
): Promise<{ produtoId: string; rascunho: string }> {
  const produtoId = `${prefix}-pronto`;
  const rascunho = `${prefix}-pronto-rascunho`;
  const produtoRef = db().collection('produtos').doc(produtoId);
  const batch = db().batch();
  batch.set(produtoRef, {
    ultimaModificacao: Date.now(),
    nome: produtoId,
    sku: `${prefix.toUpperCase().replace(/-/g, '_')}_SHP_PRONTO`,
    publicado: true,
    ehKit: false,
    ehKitVirtual: false,
    ofereceFreteGratis: false,
    permiteVendaSemEstoque: false,
    fotos: null,
    videos: null,
    paiId: null,
    ordem: null,
    timestamp: new Date().toISOString(),
    integracoesComProduto: [integracaoId],
  });
  batch.set(
    produtoRef.collection('prodshopee').doc(rascunho),
    produtoShopeeLinkSchema.parse({
      contaProdutoShopeeOuterRef: `documents/integracao/${integracaoId}`,
      item_name: `${prefix}-pronto`,
      item_id: null,
      category_id: SHOPEE_E2E_CATEGORIA,
      brand_id: 0,
      original_brand_name: null,
      description: null,
    }),
  );
  batch.set(
    produtoRef.collection('extraData').doc(PRODUTO_EXTRA_DATA_DOC_ID),
    produtoExtraDataSchema.parse({ descricao: DESCRICAO_PRODUTO_SHOPEE_E2E }),
  );
  await batch.commit();
  return { produtoId, rascunho };
}

/**
 * Delete every doc of one produto subcollection (Firestore never cascades —
 * link docs seeded by `seedVariacaoMlLink` must be swept before the produto).
 */
export async function cleanupProdutoSubcollection(
  produtoId: string,
  subcollection: string,
): Promise<void> {
  const snap = await db().collection('produtos').doc(produtoId).collection(subcollection).get();
  if (snap.empty) return;
  const batch = db().batch();
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}

/** Doc id of the first produto whose `sku` equals `sku`, or null. */
export async function getProdutoIdBySku(sku: string): Promise<string | null> {
  const snap = await db().collection('produtos').where('sku', '==', sku).limit(1).get();
  return snap.docs[0]?.id ?? null;
}

/** Doc id of the first produto whose `nome` equals `nome`, or null. */
export async function getProdutoPaiIdByNome(nome: string): Promise<string | null> {
  // Creating a parent also creates its sole child with the same name.
  const snap = await db()
    .collection('produtos')
    .where('nome', '==', nome)
    .where('paiId', '==', null)
    .limit(1)
    .get();
  return snap.docs[0]?.id ?? null;
}

/** Full data of a produto doc, or null when missing. */
export async function getProdutoData(produtoId: string): Promise<Record<string, unknown> | null> {
  const snap = await db().collection('produtos').doc(produtoId).get();
  return (snap.data() as Record<string, unknown> | undefined) ?? null;
}

/**
 * Patch arbitrary fields on an existing produto doc via a raw Admin `update`
 * (bypasses the collection's Zod-parsing handle, same as every other
 * Admin-seeded write in this file) — for fixture setup the real editor UI
 * has no field for yet (`propagatePriceToChildren`) or that must land on a
 * produto without going through it (a variation child's `precos`, to prove
 * the child never gets its own price history).
 */
export async function setProdutoFields(
  produtoId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await db().collection('produtos').doc(produtoId).update(patch);
}

/** The `produtos/<id>/extraData/singleton` doc (Descrição + Google Merchant), or null. */
export async function getProdutoExtraData(
  produtoId: string,
): Promise<Record<string, unknown> | null> {
  const snap = await db()
    .collection('produtos')
    .doc(produtoId)
    .collection('extraData')
    .doc('singleton')
    .get();
  return (snap.data() as Record<string, unknown> | undefined) ?? null;
}

/**
 * The per-depósito estoque doc `produtos/<id>/estoques/est-<produtoId>-<depositoId>`
 * (`makeEstoqueUid`), or null. The Estoque tab edits it directly.
 */
export async function getProdutoEstoque(
  produtoId: string,
  depositoId: string,
): Promise<Record<string, unknown> | null> {
  const snap = await db()
    .collection('produtos')
    .doc(produtoId)
    .collection('estoques')
    .doc(`est-${produtoId}-${depositoId}`)
    .get();
  return (snap.data() as Record<string, unknown> | undefined) ?? null;
}

/**
 * The per-operação imposto doc `produtos/<id>/imposto/<operacaoId>` (doc id is
 * the operação id), or null. Saved atomically with the produto doc.
 */
export async function getProdutoImposto(
  produtoId: string,
  operacaoId: string,
): Promise<Record<string, unknown> | null> {
  const snap = await db()
    .collection('produtos')
    .doc(produtoId)
    .collection('imposto')
    .doc(operacaoId)
    .get();
  return (snap.data() as Record<string, unknown> | undefined) ?? null;
}

/**
 * All `historicoEstoque` movement records of a (produto, depósito) estoque doc
 * (`produtos/<id>/estoques/est-..-../historicoEstoque`), raw wire data.
 */
export async function listHistoricoEstoque(
  produtoId: string,
  depositoId: string,
): Promise<Array<Record<string, unknown>>> {
  const snap = await db()
    .collection('produtos')
    .doc(produtoId)
    .collection('estoques')
    .doc(`est-${produtoId}-${depositoId}`)
    .collection('historicoEstoque')
    .get();
  return snap.docs.map((d) => d.data() as Record<string, unknown>);
}

/**
 * Delete a produto's `estoques` docs AND their nested `historicoEstoque` records
 * (Firestore never cascades subcollections). Call per produto (parent + each
 * variation child) in teardown.
 */
export async function cleanupProdutoEstoque(produtoId: string): Promise<void> {
  const estoques = await db().collection('produtos').doc(produtoId).collection('estoques').get();
  if (estoques.empty) return;
  const batch = db().batch();
  for (const est of estoques.docs) {
    const hist = await est.ref.collection('historicoEstoque').get();
    hist.docs.forEach((h) => batch.delete(h.ref));
    batch.delete(est.ref);
  }
  await batch.commit();
}

/**
 * Seed an OPEN balanço over `depositoId`. Open is `estado: null` — the workflow
 * lock is server-owned and has no stored "aberto" value.
 */
export async function seedBalancoAberto(
  prefix: string,
  depositoId: string,
): Promise<{ id: string; nome: string }> {
  const nome = `${prefix}-contagem`;
  const ref = await db()
    .collection('balanco')
    .add({
      nome,
      depositoOuterRef: `documents/depositos/${depositoId}`,
      estado: null,
      dataFinalizado: null,
      finalizacao: null,
      timestamp: Date.now(),
      ultimaModificacao: Date.now(),
    });
  return { id: ref.id, nome };
}

/** The raw balanço doc, or null. */
export async function getBalanco(balancoId: string): Promise<Record<string, unknown> | null> {
  const snap = await db().collection('balanco').doc(balancoId).get();
  return (snap.data() as Record<string, unknown> | undefined) ?? null;
}

/** Every `movimentos` doc of a balanço, raw wire data. */
export async function listMovimentosBalanco(
  balancoId: string,
): Promise<Array<Record<string, unknown>>> {
  const snap = await db().collection('balanco').doc(balancoId).collection('movimentos').get();
  return snap.docs.map((d) => d.data() as Record<string, unknown>);
}

/** The finalize snapshot, flattened across shards: produtoId → report item. */
export async function getRelatorioBalanco(
  balancoId: string,
): Promise<Record<string, Record<string, unknown>>> {
  const snap = await db().collection('balanco').doc(balancoId).collection('relatorios').get();
  const itens: Record<string, Record<string, unknown>> = {};
  for (const doc of snap.docs) {
    Object.assign(itens, (doc.data() as { itens?: Record<string, never> }).itens ?? {});
  }
  return itens;
}

/**
 * Delete a balanço and its two subcollections. `onBalancoDeleted` would sweep
 * them, but teardown must not depend on a trigger being deployed.
 */
export async function cleanupBalanco(balancoId: string): Promise<void> {
  const ref = db().collection('balanco').doc(balancoId);
  for (const sub of ['movimentos', 'relatorios']) {
    const docs = await ref.collection(sub).get();
    if (docs.empty) continue;
    const batch = db().batch();
    docs.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  await ref.delete();
}

/**
 * Seed two prefix-scoped `listaDePrecos` docs for the Preço/Custo suite:
 * "varejo" carries one deterministic formula (`C*L+T`, L=2 T=5, no weight
 * bands — custo 10 → 25) and "atacado" has none (Recalcular stays disabled).
 */
export async function seedListasDePreco(prefix: string): Promise<{
  varejoId: string;
  varejoNome: string;
  atacadoId: string;
  atacadoNome: string;
}> {
  const varejoId = `${prefix}-varejo`;
  const atacadoId = `${prefix}-atacado`;
  const now = new Date().toISOString();
  const batch = db().batch();
  batch.set(db().collection('listaDePrecos').doc(varejoId), {
    nome: varejoId,
    padrao: true,
    ativo: true,
    formulasCalculoPreco: [
      {
        limiar: 999999,
        formula: 'C*L+T',
        taxaFixa: 5,
        custoFixo: 0,
        margemDeLucro: 2,
        comissaoMarketplace: 0,
        imposto: 0,
        frete: 0,
        marketing: 0,
        faixasTaxaFixaPeso: null,
      },
    ],
    formulasPorCategoria: null,
    timestamp: now,
    ultimaModificacao: now,
  });
  batch.set(db().collection('listaDePrecos').doc(atacadoId), {
    nome: atacadoId,
    padrao: false,
    ativo: true,
    formulasCalculoPreco: null,
    formulasPorCategoria: null,
    timestamp: now,
    ultimaModificacao: now,
  });
  await batch.commit();
  return { varejoId, varejoNome: varejoId, atacadoId, atacadoNome: atacadoId };
}

/** All `historicoDePrecos` docs of a produto (unsorted). */
export async function listHistoricoPrecos(
  produtoId: string,
): Promise<Array<Record<string, unknown>>> {
  const snap = await db()
    .collection('produtos')
    .doc(produtoId)
    .collection('historicoDePrecos')
    .get();
  return snap.docs.map((d) => d.data() as Record<string, unknown>);
}

/** All `historicoDeCusto` records of a produto (raw wire data). */
export async function listHistoricoCusto(
  produtoId: string,
): Promise<Array<Record<string, unknown>>> {
  const snap = await db()
    .collection('produtos')
    .doc(produtoId)
    .collection('historicoDeCusto')
    .get();
  return snap.docs.map((d) => d.data() as Record<string, unknown>);
}

/**
 * All `historicoDeModificacoes` docs of a produto (unsorted, raw wire data) —
 * the unified modification-history entries `onProdutoChanged` writes, one per
 * produto write, each recording only the top-level fields that changed.
 */
export async function listHistoricoModificacoes(
  produtoId: string,
): Promise<Array<Record<string, unknown>>> {
  const snap = await db()
    .collection('produtos')
    .doc(produtoId)
    .collection('historicoDeModificacoes')
    .get();
  return snap.docs.map((d) => d.data() as Record<string, unknown>);
}

/**
 * Seed `n` listaDePrecos docs for the `/listas-de-precos` CRUD suite. `padrao`
 * is true only on the first row and `ativo` alternates, so the boolean column
 * filters have both states to bite on. The composite fields
 * (`formulasCalculoPreco` / `formulasPorCategoria`) start null — the create
 * flow exercises their editors through the UI.
 */
export async function seedListasDePrecos(prefix: string, n: number): Promise<void> {
  const col = db().collection('listaDePrecos');
  const batch = db().batch();
  for (let i = 1; i <= n; i += 1) {
    const now = Date.now();
    batch.set(col.doc(`${prefix}-${pad(i)}`), {
      nome: `${prefix}-${pad(i)}`,
      padrao: i === 1,
      ativo: i % 2 === 0,
      formulasCalculoPreco: null,
      formulasPorCategoria: null,
      timestamp: now,
      ultimaModificacao: now + i,
    });
  }
  await batch.commit();
}

/** Full data of the first `listaDePrecos` doc named `nome`, or null. */
export async function getListaDePrecosByName(
  nome: string,
): Promise<Record<string, unknown> | null> {
  const snap = await db().collection('listaDePrecos').where('nome', '==', nome).limit(1).get();
  const data = snap.docs[0]?.data();
  return data ? (data as Record<string, unknown>) : null;
}

/**
 * Delete every doc in `collection` whose `field` starts with `prefix`. Picks
 * up both seeded docs and UI-created ones (which get Firestore auto-ids).
 */
export async function cleanupByFieldPrefix(
  collection: string,
  field: string,
  prefix: string,
): Promise<void> {
  const snap = await db()
    .collection(collection)
    .where(field, '>=', prefix)
    .where(field, '<', `${prefix}${PREFIX_MAX}`)
    .get();
  if (snap.empty) return;
  const batch = db().batch();
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}

/**
 * Delete every doc in `collection` whose `nome` starts with `prefix`. Picks
 * up both seeded docs and UI-created ones (which get Firestore auto-ids).
 */
export async function cleanupByNamePrefix(collection: string, prefix: string): Promise<void> {
  await cleanupByFieldPrefix(collection, 'nome', prefix);
}

/**
 * Delete every endereco subdoc of `clienteId`. The cliente itself is swept by
 * `cleanupByNamePrefix('clientes', ...)`, but Firestore does not cascade — the
 * `enderecos` subcollection must be cleared explicitly.
 */
export async function cleanupEnderecos(clienteId: string): Promise<void> {
  const snap = await db().collection('clientes').doc(clienteId).collection('enderecos').get();
  if (snap.empty) return;
  const batch = db().batch();
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}

/**
 * Count the endereco subdocs of `clienteId`. The endereco specs poll this to
 * confirm a UI-created/-deleted subdoc actually committed before asserting on
 * the table or running the address search.
 */
export async function enderecoCount(clienteId: string): Promise<number> {
  const snap = await db().collection('clientes').doc(clienteId).collection('enderecos').get();
  return snap.size;
}

/**
 * True once a document with the given `nome` exists in `collection`. The
 * create-flow specs poll this to confirm a UI-created doc actually committed
 * — Admin SDK reads are strongly consistent — before navigating on, so the
 * list query can't race ahead of the write.
 */
export async function docExistsByName(collection: string, nome: string): Promise<boolean> {
  return docExistsByField(collection, 'nome', nome);
}

/**
 * True once a document whose `field` equals `value` exists in `collection`.
 * Generalises `docExistsByName` for collections keyed on a different field
 * (e.g. `filiais.razaoSocial`).
 */
export async function docExistsByField(
  collection: string,
  field: string,
  value: string,
): Promise<boolean> {
  const snap = await db().collection(collection).where(field, '==', value).limit(1).get();
  return !snap.empty;
}

/* -------------------------------------------------------------------------- */
/*        Despacho — Checkout screen fixtures (PR 8, e2e vendas suite)         */
/* -------------------------------------------------------------------------- */

/** A produtos doc shaped like the other pedido fixtures (converter-parseable). */
function checkoutProdutoDoc(nome: string, sku: string, ehKit = false) {
  return {
    ultimaModificacao: Date.now(),
    nome,
    sku,
    codPai: null,
    paiId: null,
    ordem: null,
    gtin: null,
    codFornecedor: null,
    categoriaProdutoOuterRef: null,
    pesoLiquidoKg: null,
    pesoBrutoKg: null,
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
    ehKit,
    ehKitVirtual: false,
    publicado: true,
    ofereceFreteGratis: false,
    permiteVendaSemEstoque: false,
    crossdocking: null,
    precos: null,
    grupoDeVariacoesUid: null,
    variacoesUid: null,
    componentesKitKeys: null,
    componentesKit: null,
    integracoesComProduto: [],
    fotos: null,
    videos: null,
    anexos: null,
    fotosArquivosIds: null,
  };
}

/** One flattened `pedido.itens` line entry (mirrors `seedPedidoImpressaoFixtures`). */
function checkoutItem(produtoId: string, sku: string, nome: string, ordem: number) {
  return {
    produtoUid: produtoId,
    ordem,
    ensureUniqueId: null,
    mktplaceId: null,
    sku,
    gtin: null,
    nomeDeVenda: nome,
    precoDeVenda: 10,
    descontoUnitario: 0,
    quantidade: 1,
    custo: null,
    timestamp: null,
    imposto: null,
  };
}

/**
 * A `freteInicial` block in the Flutter wire shape (mirrors the marketplace
 * frete in `seedPedidoFreteFixtures`). `estado` is seeded inside the
 * `ALLOWED_FRETE_ESTADOS` set the save gate accepts (`emSeparacao`), so Salvar
 * never trips the "frete não está em Despacho autorizado…" confirm dialog; the
 * transaction then flips it to `checkFinalizado`. `printLabelId` +
 * `integracaoFreteOuterRef` are only set for the Melhor Envio reprint pedidos.
 */
function checkoutFrete(opts: {
  printLabelId?: string | null;
  integracaoFreteOuterRef?: string | null;
}) {
  return {
    externalId: null,
    printLabelId: opts.printLabelId ?? null,
    externalOptionId: null,
    externalOptionIntegracao: null,
    externalOptionData: null,
    estado: 'emSeparacao',
    integracaoFreteOuterRef: opts.integracaoFreteOuterRef ?? null,
    modalidade: '0',
    codRastreio: null,
    valorCobrado: 25.9,
    custoCalculado: null,
    custoFinal: null,
    ehReverso: false,
    prazoExtra: 0,
    prazoDespacho: null,
    dataEntrega: null,
    dataPrevisaoEntrega: null,
    valor_assegurado: null,
    transportadora: null,
    veiculo: null,
    reboques: null,
    vagao: null,
    balsa: null,
    volumes: null,
    integracao_path: null,
    clienteRecebedorOuterReference: null,
    enderecoFreteOuterReference: null,
    ultimaModificacao: null,
  };
}

export interface CheckoutFixtures {
  clienteId: string;
  integracaoId: string;
  /** the Melhor Envio `int_frete` the reprint pedidos (A/B) point their frete at. */
  intFreteMelId: string;
  /** the shared single-line produto used by the happy / wrong / A / B pedidos. */
  lineProdutoId: string;
  lineSku: string;
  /** a valid produto NOT on any pedido — scanned in the wrong-product test. */
  extraProdutoId: string;
  extraSku: string;
  /** happy-path pedido (1 line). */
  happyId: string;
  happyNumero: string;
  /** kit pedido (1 whole-kit line) + its component/kit skus. */
  kitPedidoId: string;
  kitPedidoNumero: string;
  kitId: string;
  kitSku: string;
  componentId: string;
  /** wrong-product pedido (1 line; scanning the extra produto errors). */
  wrongId: string;
  wrongNumero: string;
  /** the two Melhor Envio pedidos for the wrong-label reprint regression. */
  pedidoAId: string;
  pedidoANumero: string;
  labelA: string;
  pedidoBId: string;
  pedidoBNumero: string;
  labelB: string;
  /** 120-line bulk pedido + every line's sku, in ordem order. */
  bulkId: string;
  bulkNumero: string;
  bulkSkus: string[];
  /** every pedido id the suite checks out (for `checkout` subcollection cleanup). */
  checkoutPedidoIds: string[];
}

/**
 * Fixtures for the despacho/checkout screen e2e (`despacho-checkout.vendas`).
 *
 * Seeds one cliente + integração, one Melhor Envio `int_frete`, the produtos the
 * five tests scan, and six saída pedidos — all `estado: 'pago'` with a non-null
 * `freteInicial` in an allowed estado so Salvar reaches the transaction:
 *
 *  - happy:  1 line (`lineProduto`), no frete integração.
 *  - kit:    1 whole-kit line; the kit + its component exist as their own
 *            produto docs (the checkout loads components in a wave-2 fetch).
 *  - wrong:  1 line; plus an `extraProduto` NOT on the pedido to scan.
 *  - A / B:  1 line each; frete points at the Melhor Envio `int_frete` and
 *            carries a DISTINCT `printLabelId` (`…-LABEL-A` / `…-LABEL-B`). The
 *            `/imprimir` payload has no pedidoId, so the label id IS the pedido
 *            identity the wrong-label regression asserts on.
 *  - bulk:   120 distinct single-unit lines (the real Firestore load path).
 */
export async function seedCheckoutFixtures(prefix: string): Promise<CheckoutFixtures> {
  const UP = prefix.toUpperCase().replace(/-/g, '_');
  const now = Date.now();
  const nowMicros = millisToMicros(now);

  const clienteId = `${prefix}-cli`;
  const integracaoId = `${prefix}-int`;
  const intFreteMelId = `${prefix}-me`;

  const lineProdutoId = `${prefix}-pro`;
  const lineSku = `${UP}_PRO`;
  const extraProdutoId = `${prefix}-extra`;
  const extraSku = `${UP}_EXTRA`;

  // Kit produtos: reuse the shared kit helpers so the component exists as its
  // own doc (the checkout's wave-2 fetch loads it) and the kit carries the
  // `componentesKit` map + `componentesKitKeys` the engine reads.
  const component = await seedComponenteKit(prefix, 10, 'kitcomp');
  const kit = await seedKitReferencing(prefix, component.id);
  const kitSku = `${UP}_KIT`;

  const happyId = `${prefix}-h`;
  const kitPedidoId = `${prefix}-kp`;
  const wrongId = `${prefix}-w`;
  const pedidoAId = `${prefix}-pa`;
  const pedidoBId = `${prefix}-pb`;
  const bulkId = `${prefix}-bulk`;
  const labelA = `${prefix}-LABEL-A`;
  const labelB = `${prefix}-LABEL-B`;

  const bulkSkus = Array.from({ length: 120 }, (_, i) => `${UP}_B_${pad(i + 1)}`);

  // Shared pedido scaffold (differs per pedido only in numero + itens + frete).
  const pedidoBase = {
    ehSaida: true,
    estado: 'pago', // save gate ESTADO_PEDIDO_PAGO
    descontoTotal: 0,
    valorCobrado: 10,
    timestamp: nowMicros,
    ultimaModificacao: nowMicros,
    estoqueAplicado: null,
    dataIndisponivelEstoque: null,
    dataRemocaoEstoque: null,
    foiImpresso: false,
    dtImpressao: null,
    vendedorPedidoOuterRef: null,
    integracaoPedidoOuterRef: `documents/integracao/${integracaoId}`,
    operacaoPedidoOuterRef: null,
    clientePedidoOuterRef: `documents/clientes/${clienteId}`,
    enderecoFiscalOuterRef: null,
    listaDePrecosOuterRef: null,
    observacoesInternas: null,
  };

  const batch = db().batch();

  batch.set(db().collection('clientes').doc(clienteId), {
    tipo: '1',
    nome: clienteId,
    cpf_cnpj: fixtureClienteCnpj(),
    idEstrangeiro: null,
    ie: null,
    imun: null,
    isUF: null,
    email: null,
    telefone: null,
    observacoesInternas: null,
    timestamp: now,
    ultimaModificacao: now,
    userCliente: null,
    ...buildClienteBuscaPatch({ nome: clienteId, telefone: null }),
  });

  batch.set(db().collection('integracao').doc(integracaoId), {
    tipo: 7, // balcao
    padrao: false,
    nome: integracaoId,
    cpf_cnpj: null,
    idCadIntTran: null,
    ativo: true,
    cor: null,
    modalidadeFreteImportacao: null,
    filialIntegracaoPedidoOuterRef: null,
    tabelaNormalOuterRef: null,
    tabelaPromocionalOuterRef: null,
    operacaoOuterRef: null,
    operacaoDevolucaoOuterRef: null,
    depositoOuterRef: null,
    dataCadastro: now,
  });

  // Melhor Envio int_frete — reprintCheckoutEtiqueta dereferences this via the
  // pedido's `integracaoFreteOuterRef` (a RAW getDoc: only `tipo` is read), then
  // dispatches to the melhorEnvios provider which POSTs `/imprimir`.
  batch.set(db().collection('int_frete').doc(intFreteMelId), {
    tipo: 'melhorEnvios',
    nome: intFreteMelId,
    ativo: true,
    filialIntegracaoFreteOuterRef: null,
    enderecoDeOrigem: null,
    dataCadastro: now,
    mapa: null,
    faixaCep: null,
    horarioDeCorte: null,
    prazoExtra: 0,
    client_id: null,
    client_secret: null,
  });

  // Produtos: the shared line produto + the unexpected extra produto. (The kit +
  // component were already committed above by the kit helpers.)
  batch.set(
    db().collection('produtos').doc(lineProdutoId),
    checkoutProdutoDoc(lineProdutoId, lineSku),
  );
  batch.set(
    db().collection('produtos').doc(extraProdutoId),
    checkoutProdutoDoc(extraProdutoId, extraSku),
  );
  // Stamp the kit produto's own SKU so a whole-kit scan resolves by SKU.
  batch.update(db().collection('produtos').doc(kit.kitId), { sku: kitSku });

  // 120 bulk produtos.
  bulkSkus.forEach((sku, i) => {
    const id = `${bulkId}-p${pad(i + 1)}`;
    batch.set(db().collection('produtos').doc(id), checkoutProdutoDoc(id, sku));
  });

  // Pedidos --------------------------------------------------------------------
  const oneLine = (produtoId: string, sku: string) => ({
    itens: { [produtoId]: [checkoutItem(produtoId, sku, produtoId, 1)] },
    itensIds: [produtoId],
  });

  batch.set(db().collection('pedidos').doc(happyId), {
    ...pedidoBase,
    numero: happyId,
    ...oneLine(lineProdutoId, lineSku),
    freteInicial: checkoutFrete({}),
  });
  batch.set(db().collection('pedidos').doc(kitPedidoId), {
    ...pedidoBase,
    numero: kitPedidoId,
    ...oneLine(kit.kitId, kitSku),
    freteInicial: checkoutFrete({}),
  });
  batch.set(db().collection('pedidos').doc(wrongId), {
    ...pedidoBase,
    numero: wrongId,
    ...oneLine(lineProdutoId, lineSku),
    freteInicial: checkoutFrete({}),
  });
  batch.set(db().collection('pedidos').doc(pedidoAId), {
    ...pedidoBase,
    numero: pedidoAId,
    ...oneLine(lineProdutoId, lineSku),
    freteInicial: checkoutFrete({
      printLabelId: labelA,
      integracaoFreteOuterRef: `documents/int_frete/${intFreteMelId}`,
    }),
  });
  batch.set(db().collection('pedidos').doc(pedidoBId), {
    ...pedidoBase,
    numero: pedidoBId,
    ...oneLine(lineProdutoId, lineSku),
    freteInicial: checkoutFrete({
      printLabelId: labelB,
      integracaoFreteOuterRef: `documents/int_frete/${intFreteMelId}`,
    }),
  });

  // 120-line bulk pedido.
  const bulkItens: Record<string, unknown[]> = {};
  const bulkItensIds: string[] = [];
  bulkSkus.forEach((sku, i) => {
    const id = `${bulkId}-p${pad(i + 1)}`;
    bulkItens[id] = [checkoutItem(id, sku, id, i + 1)];
    bulkItensIds.push(id);
  });
  batch.set(db().collection('pedidos').doc(bulkId), {
    ...pedidoBase,
    numero: bulkId,
    itens: bulkItens,
    itensIds: bulkItensIds,
    freteInicial: checkoutFrete({}),
  });

  await batch.commit();

  return {
    clienteId,
    integracaoId,
    intFreteMelId,
    lineProdutoId,
    lineSku,
    extraProdutoId,
    extraSku,
    happyId,
    happyNumero: happyId,
    kitPedidoId,
    kitPedidoNumero: kitPedidoId,
    kitId: kit.kitId,
    kitSku,
    componentId: component.id,
    wrongId,
    wrongNumero: wrongId,
    pedidoAId,
    pedidoANumero: pedidoAId,
    labelA,
    pedidoBId,
    pedidoBNumero: pedidoBId,
    labelB,
    bulkId,
    bulkNumero: bulkId,
    bulkSkus,
    checkoutPedidoIds: [happyId, kitPedidoId, wrongId, pedidoAId, pedidoBId, bulkId],
  };
}

/**
 * Teardown for `seedCheckoutFixtures`. Firestore never cascades, so every
 * pedido that was checked out must have its subcollections swept BEFORE the
 * parent pedido sweep (`cleanupPedidoFixtures` deletes the pedido doc but not
 * its subcollections). Three of them:
 *  - `checkout`, one doc per conference;
 *  - `historicoFtIni` — every fixture pedido here is seeded with a NON-null
 *    `freteInicial` (`checkoutFrete`, estado `emSeparacao`) and `saveCheckout`
 *    drives it to `checkFinalizado` on EVERY conference, so
 *    `onPedidoChanged` appends a freight-audit row per pedido per run;
 *  - `historicoEstadoPedido` — the SAME trigger records an opening row on
 *    create, and every fixture pedido here is seeded at `pago`, so each run
 *    also mints one estado row per pedido. Leaking since #697; swept here
 *    because it is the identical failure and one line from the frete sweep.
 * Also sweeps the Melhor Envio `int_frete`.
 */
export async function cleanupCheckoutFixtures(prefix: string, pedidoIds: string[]): Promise<void> {
  await Promise.all(
    pedidoIds.flatMap((id) => [
      cleanupPedidoSubcollection(id, 'checkout'),
      cleanupPedidoSubcollection(id, 'historicoFtIni'),
      cleanupPedidoSubcollection(id, 'historicoEstadoPedido'),
    ]),
  );
  await Promise.all([cleanupPedidoFixtures(prefix), cleanupIntFreteFixtures(prefix)]);
}

/**
 * The Loja Integrada paid re-check at the checkout save (master plan step 15,
 * `despacho-checkout-loja-integrada.vendas`):
 * {@link seedPedidoEtiquetaConferenciaLiFixtures}'s imported `pago` pedido — at
 * its deterministic id, routed at import to a Motoboy target, so its post-save
 * label is the generic one and nothing depends on the routing step — made
 * ready for a checkout: ONE line of a prefixed produto (the scan code is its
 * SKU), and its frete in an estado the save accepts without a confirm
 * (`emSeparacao`).
 */
export async function seedCheckoutConferenciaLiFixtures(prefix: string): Promise<{
  pedidoId: string;
  numero: string;
  sku: string;
}> {
  const li = await seedPedidoEtiquetaConferenciaLiFixtures(prefix);
  const produtoId = `${prefix}-pro-li`;
  const sku = `${prefix.toUpperCase().replace(/-/g, '_')}_LI`;
  await db().collection('produtos').doc(produtoId).set(checkoutProdutoDoc(produtoId, sku));
  await db()
    .collection('pedidos')
    .doc(li.pedidoId)
    .update({
      itens: { [produtoId]: [checkoutItem(produtoId, sku, produtoId, 1)] },
      itensIds: [produtoId],
      'freteInicial.estado': ESTADO_FRETE.emSeparacao,
    });
  return { pedidoId: li.pedidoId, numero: li.numero, sku };
}

/**
 * Teardown for {@link seedCheckoutConferenciaLiFixtures}: the pedido's
 * `checkout` docs (a save writes one), then everything
 * {@link cleanupPedidoEtiquetaConferenciaLiFixtures} sweeps — the pedido by id
 * with its trigger trails, and the prefixed produto, conta and freight docs.
 */
export async function cleanupCheckoutConferenciaLiFixtures(
  prefix: string,
  pedidoId: string | null,
): Promise<void> {
  if (pedidoId !== null) await cleanupPedidoSubcollection(pedidoId, 'checkout');
  await cleanupPedidoEtiquetaConferenciaLiFixtures(prefix, pedidoId);
}

/* -------------------------------------------------------------------------- */
/*     Pedidos — Download Anexos bulk action fixtures (#550)                  */
/* -------------------------------------------------------------------------- */

/**
 * Fixtures for the bulk "Download Anexos" action:
 *  - parent produto with one `anexos` entry pointing at a seeded `arquivos` doc
 *  - variation child (`paiId` = parent) with no own anexos
 *  - product with no anexos
 *  - pedido whose line points at the **variation** (forces parent fallback)
 *  - pedido whose product has no anexos (empty path)
 *
 * The arquivo `url` is a deterministic HTTPS placeholder; e2e specs `page.route`
 * it so Playwright never needs a real Storage object / CORS round-trip.
 */
export async function seedPedidoAnexosFixtures(prefix: string): Promise<{
  parentProdutoId: string;
  variationProdutoId: string;
  noAnexoProdutoId: string;
  arquivoId: string;
  arquivoUrl: string;
  arquivoFileName: string;
  withAnexoPedidoId: string;
  withAnexoNumero: string;
  noAnexoPedidoId: string;
  noAnexoNumero: string;
  clienteId: string;
  integracaoId: string;
}> {
  const clienteId = `${prefix}-cli-001`;
  const integracaoId = `${prefix}-int-001`;
  const parentProdutoId = `${prefix}-pro-parent`;
  const variationProdutoId = `${prefix}-pro-var`;
  const noAnexoProdutoId = `${prefix}-pro-empty`;
  const arquivoId = `${prefix}-arq-001`;
  const arquivoUrl = `https://e2e-anexo.invalid/${prefix}/manual.pdf`;
  const arquivoFileName = `${prefix}-manual.pdf`;
  const withAnexoPedidoId = `${prefix}-ped-anexo`;
  const noAnexoPedidoId = `${prefix}-ped-empty`;
  const now = Date.now();
  const nowMicros = millisToMicros(now);
  const skuParent = `${prefix.toUpperCase().replace(/-/g, '_')}_PAR`;
  const skuVar = `${prefix.toUpperCase().replace(/-/g, '_')}_VAR`;
  const skuEmpty = `${prefix.toUpperCase().replace(/-/g, '_')}_EMP`;

  const item = (produtoId: string, sku: string) => ({
    produtoUid: produtoId,
    ordem: 1,
    ensureUniqueId: null,
    mktplaceId: null,
    sku,
    gtin: null,
    nomeDeVenda: produtoId,
    precoDeVenda: 10,
    descontoUnitario: 0,
    quantidade: 1,
    custo: null,
    timestamp: null,
    imposto: null,
  });

  const pedidoBody = (produtoId: string, sku: string, numero: string) => ({
    ehSaida: true,
    estado: 'iniciado',
    numero,
    itens: { [produtoId]: [item(produtoId, sku)] },
    itensIds: [produtoId],
    descontoTotal: 0,
    valorCobrado: 10,
    timestamp: nowMicros,
    ultimaModificacao: nowMicros,
    freteInicial: null,
    estoqueAplicado: null,
    dataIndisponivelEstoque: null,
    dataRemocaoEstoque: null,
    vendedorPedidoOuterRef: null,
    integracaoPedidoOuterRef: `documents/integracao/${integracaoId}`,
    operacaoPedidoOuterRef: null,
    clientePedidoOuterRef: `documents/clientes/${clienteId}`,
    enderecoFiscalOuterRef: null,
    listaDePrecosOuterRef: null,
    observacoesInternas: null,
    foiImpresso: false,
    dtImpressao: null,
  });

  const produtoBody = (nome: string, sku: string, extra: Record<string, unknown> = {}) => ({
    ultimaModificacao: Date.now(),
    nome,
    sku,
    codPai: null,
    paiId: null,
    ordem: null,
    gtin: null,
    codFornecedor: null,
    categoriaProdutoOuterRef: null,
    pesoLiquidoKg: null,
    pesoBrutoKg: null,
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
    ehKit: false,
    ehKitVirtual: false,
    publicado: true,
    ofereceFreteGratis: false,
    permiteVendaSemEstoque: false,
    crossdocking: null,
    precos: null,
    grupoDeVariacoesUid: null,
    variacoesUid: null,
    componentesKitKeys: null,
    componentesKit: null,
    integracoesComProduto: [],
    fotos: null,
    videos: null,
    anexos: null,
    fotosArquivosIds: null,
    ...extra,
  });

  const batch = db().batch();
  batch.set(db().collection('clientes').doc(clienteId), {
    tipo: '1',
    nome: clienteId,
    cpf_cnpj: fixtureClienteCnpj(),
    idEstrangeiro: null,
    ie: null,
    imun: null,
    isUF: null,
    email: null,
    telefone: null,
    observacoesInternas: null,
    timestamp: now,
    ultimaModificacao: now,
    userCliente: null,
    ...buildClienteBuscaPatch({ nome: clienteId, telefone: null }),
  });
  batch.set(db().collection('integracao').doc(integracaoId), {
    tipo: 7,
    padrao: false,
    nome: integracaoId,
    cpf_cnpj: null,
    idCadIntTran: null,
    ativo: true,
    cor: null,
    modalidadeFreteImportacao: null,
    filialIntegracaoPedidoOuterRef: null,
    tabelaNormalOuterRef: null,
    tabelaPromocionalOuterRef: null,
    operacaoOuterRef: null,
    operacaoDevolucaoOuterRef: null,
    depositoOuterRef: null,
    dataCadastro: now,
  });
  batch.set(db().collection('arquivos').doc(arquivoId), {
    filetype: 'document',
    filepath: `produtos/${parentProdutoId}/anexos`,
    filename: `${arquivoId}.pdf`,
    originalFilename: arquivoFileName,
    contentType: 'application/pdf',
    url: arquivoUrl,
    externalIds: [],
    criadoEm: nowMicros,
    resizeState: null,
    uploadState: 'finalized',
    markedForDeletionAt: null,
  });
  batch.set(
    db().collection('produtos').doc(parentProdutoId),
    produtoBody(parentProdutoId, skuParent, {
      anexos: [{ arquivoOuterRef: `documents/arquivos/${arquivoId}` }],
    }),
  );
  batch.set(
    db().collection('produtos').doc(variationProdutoId),
    produtoBody(variationProdutoId, skuVar, {
      paiId: parentProdutoId,
      anexos: null,
    }),
  );
  batch.set(
    db().collection('produtos').doc(noAnexoProdutoId),
    produtoBody(noAnexoProdutoId, skuEmpty, { anexos: null }),
  );
  batch.set(
    db().collection('pedidos').doc(withAnexoPedidoId),
    pedidoBody(variationProdutoId, skuVar, withAnexoPedidoId),
  );
  batch.set(
    db().collection('pedidos').doc(noAnexoPedidoId),
    pedidoBody(noAnexoProdutoId, skuEmpty, noAnexoPedidoId),
  );
  await batch.commit();

  return {
    parentProdutoId,
    variationProdutoId,
    noAnexoProdutoId,
    arquivoId,
    arquivoUrl,
    arquivoFileName,
    withAnexoPedidoId,
    withAnexoNumero: withAnexoPedidoId,
    noAnexoPedidoId,
    noAnexoNumero: noAnexoPedidoId,
    clienteId,
    integracaoId,
  };
}

/** Teardown for `seedPedidoAnexosFixtures`. */
export async function cleanupPedidoAnexosFixtures(
  prefix: string,
  arquivoId: string,
): Promise<void> {
  await db()
    .collection('arquivos')
    .doc(arquivoId)
    .delete()
    .catch(() => undefined);
  await cleanupPedidoFixtures(prefix);
}

/* -------------------------------------------------------------------------- */
/*  Avisos — the operator notification inbox                                  */
/* -------------------------------------------------------------------------- */

/**
 * Seed three avisos for the bell suite: two broadcast (visible to everyone who
 * can act) and one addressed to a DIFFERENT operator, which must never reach the
 * signed-in user's badge.
 *
 * Ids are the dedup `chave` in production; here they are prefix-scoped so the
 * sweep can find them, since an aviso has no `nome` for the shared prefix sweep
 * to match on.
 */
export async function seedAvisos(prefix: string): Promise<{ ids: string[]; broadcast: string[] }> {
  const agoraUs = millisToMicros(Date.now());
  const base = {
    severidade: 'atencao',
    canal: 'shopee',
    motivo: null,
    urlInterna: null,
    urlExterna: null,
    prazo: null,
    relogioEvento: null,
    ocorrencias: 1,
    resolvidoEm: null,
    resolucaoMotivo: null,
    atualizadoEm: agoraUs,
  };

  const broadcast = [`${prefix}-a1`, `${prefix}-a2`];
  const docs: Array<[string, Record<string, unknown>]> = [
    [
      broadcast[0]!,
      {
        ...base,
        tipo: 'shopeeAutorizacaoExpirando',
        params: { loja: `${prefix}-loja`, dias: 29 },
        destinatarioUid: null,
        criadoEm: agoraUs,
      },
    ],
    [
      broadcast[1]!,
      {
        ...base,
        tipo: 'canalSemCredencial',
        params: { canal: `${prefix}-Shopee` },
        destinatarioUid: null,
        criadoEm: agoraUs + 1,
      },
    ],
    [
      `${prefix}-a3`,
      {
        ...base,
        tipo: 'pedidoPrecisaDecisao',
        params: { pedido: `${prefix}-ped`, situacao: 'cancelamento solicitado' },
        // Addressed to somebody else: the routing hint the bell filters on.
        destinatarioUid: `${prefix}-outro-operador`,
        criadoEm: agoraUs + 2,
      },
    ],
  ];

  const batch = db().batch();
  for (const [id, data] of docs) batch.set(db().collection('avisos').doc(id), data);
  await batch.commit();

  return { ids: docs.map(([id]) => id), broadcast };
}

export async function cleanupAvisos(ids: string[]): Promise<void> {
  const batch = db().batch();
  for (const id of ids) batch.delete(db().collection('avisos').doc(id));
  await batch.commit();
}

/**
 * Reset one operator's read state. The suite marks avisos read, and that write
 * outlives the run — without this a second run would start with everything
 * already read and every assertion would pass vacuously.
 */
export async function resetAvisosLeitura(uid: string): Promise<void> {
  // Refuse an empty uid loudly. Firestore's own error for `.doc('')` is
  // "Value for argument \"documentPath\" is not a valid resource path", which
  // says nothing about WHERE the uid went missing — and that is precisely how
  // this helper first failed, masking the real cause (a lookup of an unset
  // superuser email two frames up — that superuser login no longer exists).
  if (!uid) {
    throw new Error(
      'resetAvisosLeitura: empty uid. The signed-in identity in the e2e lanes is ' +
        'the ephemeral test user from `e2eUserEmail()`; resolve its uid from that email.',
    );
  }
  await db().collection('avisosLeitura').doc(uid).delete();
}

/**
 * Seed ONE broadcast aviso, created `now`. Used to prove the read watermark
 * covers what existed when it moved and nothing after it.
 */
export async function seedAvisoUnico(id: string, loja: string): Promise<void> {
  const agoraUs = millisToMicros(Date.now());
  await db()
    .collection('avisos')
    .doc(id)
    .set({
      tipo: 'shopeeAutorizacaoExpirando',
      severidade: 'critico',
      canal: 'shopee',
      params: { loja, dias: 3 },
      motivo: null,
      destinatarioUid: null,
      urlInterna: null,
      urlExterna: null,
      prazo: null,
      criadoEm: agoraUs,
      atualizadoEm: agoraUs,
      ocorrencias: 1,
      relogioEvento: null,
      resolvidoEm: null,
      resolucaoMotivo: null,
    });
}

/**
 * Raise a broadcast aviso through the REAL producer seam, `escreverAviso` — not a
 * hand-written document. Calling it again is a repeat; calling it after
 * {@link resolverAvisoReal} is a reopen. That is the point: the create / repeat /
 * reopen branch, and the `criadoEm` it decides, belong to the writer, and a copy
 * of it here would only prove the copy.
 */
export async function escreverAvisoReal(conta: string, loja: string): Promise<string> {
  const { chave } = await escreverAviso(
    db(),
    {
      tipo: TIPO_AVISO.shopeeAutorizacaoExpirando,
      severidade: SEVERIDADE_AVISO.atencao,
      canal: CANAL_AVISO.shopee,
      conta,
      params: { loja, dias: 5 },
    },
    { increment: (by) => FieldValue.increment(by), agoraUs: millisToMicros(Date.now()) },
  );
  return chave;
}

/**
 * One open listing problem of the Shopee conta `conta`, through the real writer —
 * the one the channel triggers use. Returns the row's id.
 */
export async function escreverProblemaAnuncioReal(
  conta: string,
  p: {
    anuncioId: string;
    sku: string;
    efeito: EfeitoProblemaAnuncio;
    codigo: string;
    /** Default: a produto that does not exist. */
    produtoId?: string;
  },
): Promise<string> {
  const alvo = { canal: CANAL_PROBLEMA_ANUNCIO.shopee, contaId: conta, anuncioId: p.anuncioId };
  await gravarProblemaAnuncio(
    db(),
    alvo,
    { produtoId: p.produtoId ?? `${conta}-produto`, sku: p.sku, linkDocId: null },
    {
      tipo: 'problema',
      conteudo: {
        efeito: p.efeito,
        codigos: [p.codigo],
        problemas: [
          {
            codigo: p.codigo,
            motivo: `Motivo ${p.codigo}`,
            remedio: null,
            secoes: [],
            evidencias: [],
            prazo: null,
          },
        ],
        motivoLido: true,
        prazo: null,
      },
    },
    Date.now(),
  );
  return idProblemaAnuncio(alvo);
}

export async function lerProblemaAnuncio(id: string): Promise<Record<string, unknown> | undefined> {
  return (await db().collection(PROBLEMAS_ANUNCIO_COLLECTION_PATH).doc(id).get()).data();
}

export async function cleanupProblemasAnuncio(ids: string[]): Promise<void> {
  const batch = db().batch();
  for (const id of ids) batch.delete(db().collection(PROBLEMAS_ANUNCIO_COLLECTION_PATH).doc(id));
  await batch.commit();
}

/** Resolve an aviso through the real resolver — the first half of a reopen. */
export async function resolverAvisoReal(chave: string): Promise<void> {
  await resolverAviso(db(), chave, 'e2e', { agoraUs: millisToMicros(Date.now()) });
}

/* -------------------------------------------------------------------------- */
/*  Pedidos — Mercado Pago payment-link tab (#367)                            */
/* -------------------------------------------------------------------------- */

const UM_DIA_MS = 86_400_000;

/**
 * The doc id of a seeded payment link, in the shape the web mints with
 * `newDocId()` — 20 characters of `[A-Za-z0-9]` — but deterministic, so a fixture
 * can name it before it is written. Not derived from the prefix directly: the
 * prefix carries hyphens, and `pagamento.linkPagamentoId` (the field that names
 * this id on the payment side) is validated against the 20-character shape.
 */
function linkPagamentoDocId(prefix: string, tag: string): string {
  return createHash('sha256').update(`${prefix}:${tag}`).digest('hex').slice(0, 20);
}

/** One seeded link — what the spec needs to find it, copy it and count on it. */
export interface LinkPagamentoSeed {
  /** The link's DOC id. */
  id: string;
  /** The checkout URL the operator copies. */
  url: string;
  /** What each payment on the link charges (R$). */
  valor: number;
  /** The link's deadline, epoch MILLISECONDS. */
  expiraMs: number;
}

export interface LinkPagamentoFixtures {
  pedidoId: string;
  numero: string;
  /** The pedido's total (R$). */
  valorCobrado: number;
  /** What Maria's approved, link-attributed payment brought in (R$). */
  valorPago: number;
  /** Still owed: total − paid (R$). */
  restante: number;
  /** Money sitting in OPEN traceable links — João's; the legacy link is NOT counted (R$). */
  emLinksAbertos: number;
  /** What a new batch may still charge: restante − emLinksAbertos (R$). */
  disponivel: number;
  /** The only account the picker may offer. */
  metodoId: string;
  metodoNome: string;
  /** Accounts the picker must NOT offer: not enabled for links / never connected. */
  metodoSemLinkNome: string;
  metodoSemUsuarioNome: string;
  links: { legado: LinkPagamentoSeed; maria: LinkPagamentoSeed; joao: LinkPagamentoSeed };
  /** Every link doc as written, so `resetLinksPagamento` can put them back. */
  linkDocs: Array<{ id: string; data: Record<string, unknown> }>;
}

/**
 * Fixtures for the pedido editor's "Link Pgto" tab (`pedidos-link-pagamento.emulator`):
 * a saída pedido of R$ 100,00 in `aguardandoConfirmacaoDePagamento`, one Mercado Pago
 * account the picker may offer plus two it must not, and three links —
 *
 *  - Maria: an individual link of R$ 30,00, PAID (one approved pagamento attributed to
 *    it through `linkPagamentoId`);
 *  - João:  an individual link of R$ 30,00, still open;
 *  - legado: R$ 20,00 in the six fields the legacy app wrote and nothing else (no
 *    `modo`), so no payment can ever be attributed to it.
 *
 * So restante = 100 − 30 = 70, R$ 30,00 of it sits in João's open link (the legacy link
 * is not counted), and a new batch may charge up to R$ 40,00.
 *
 * The pedido carries one item so the editor's Zod converter parses; the integração has
 * no depósito, so the pedido→estoque trigger ignores it.
 *
 * ⚠️ Seeding the pagamento fires `onPagamentoChanged`, which appends to the pedido's
 * `historicoDeModificacoes` asynchronously — `cleanupLinkPagamentoFixtures` sweeps it.
 * ⚠️ `orderBy` SKIPS documents missing the field: the pagamento needs `dataCadastro` and
 * every link needs `dataCriacao` (the legacy one included) or the tab would never list
 * them.
 */
export async function seedLinkPagamentoFixtures(prefix: string): Promise<LinkPagamentoFixtures> {
  const base = await seedPedidoFixtures(prefix);
  const produtoId = base.produtoPath.split('/')[1]!;
  const nowMs = Date.now();
  const nowUs = millisToMicros(nowMs);

  const pedidoId = `${prefix}-ped`;
  const valorCobrado = 100;
  const valorMaria = 30;
  const valorJoao = 30;
  const valorLegado = 20;

  const metodoId = `${prefix}-mp-ok`;
  const metodoSemLinkNome = `${prefix}-mp-sem-link`;
  const metodoSemUsuarioNome = `${prefix}-mp-sem-usuario`;
  const contaRef = `documents/metodo_pgto/${metodoId}`;

  const pedidoRef = db().collection('pedidos').doc(pedidoId);
  await pedidoRef.set({
    ehSaida: true,
    estado: ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento,
    numero: pedidoId,
    integracaoPedidoOuterRef: `documents/${base.integracaoPath}`,
    clientePedidoOuterRef: `documents/${base.clientePath}`,
    operacaoPedidoOuterRef: `documents/${base.operacaoPath}`,
    itens: {
      [produtoId]: [
        {
          produtoUid: produtoId,
          ordem: 1,
          sku: base.produtoSku,
          nomeDeVenda: base.produtoNome,
          precoDeVenda: valorCobrado,
          descontoUnitario: 0,
          quantidade: 1,
          custo: null,
        },
      ],
    },
    itensIds: [produtoId],
    descontoTotal: 0,
    valorCobrado,
    timestamp: nowUs,
  });

  const metodos = db().collection('metodo_pgto');
  const metodoBase = { tipo: TIPO_INTEGRACAO_PGTO.mercadoPago, dataCadastro: nowUs };
  const salvarMetodo = (nome: string, hasLinkPagamento: boolean, userId: number | null) =>
    metodos.doc(nome).set({ ...metodoBase, nome, hasLinkPagamento, user_id: userId });
  await Promise.all([
    salvarMetodo(metodoId, true, 900_000_101),
    salvarMetodo(metodoSemLinkNome, false, 900_000_102),
    salvarMetodo(metodoSemUsuarioNome, true, null),
  ]);

  const link = (tag: string, valor: number, expiraMs: number): LinkPagamentoSeed => {
    const id = linkPagamentoDocId(prefix, tag);
    return {
      id,
      url: `https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=${prefix}-${tag}`,
      valor,
      expiraMs,
    };
  };
  const maria = link('maria', valorMaria, nowMs + 5 * UM_DIA_MS);
  const joao = link('joao', valorJoao, nowMs + 5 * UM_DIA_MS);
  const legado = link('legado', valorLegado, nowMs + UM_DIA_MS);

  // A link written by the create flow: traceable, one payment, open.
  const docIndividual = (
    seed: LinkPagamentoSeed,
    nomePagador: string,
    ordem: number,
    criadoMs: number,
  ): Record<string, unknown> => ({
    contaMercadoPagoOuterRef: contaRef,
    valorCobrado: seed.valor,
    link: seed.url,
    id: `${prefix}-${nomePagador.toLowerCase()}`,
    dataCriacao: criadoMs,
    dataExpiracao: seed.expiraMs,
    modo: MODO_LINK_PAGAMENTO.individual,
    nomePagador,
    quantidadeMaxima: 1,
    grupoId: linkPagamentoDocId(prefix, 'grupo'),
    ordem,
    status: STATUS_LINK_PAGAMENTO.aberto,
    encerradoEm: null,
    encerradoPorOuterRef: null,
    erroEncerramento: null,
    criadoPorOuterRef: null,
    tiposExcluidos: null,
    parcelasMaximas: null,
  });

  const linkDocs = [
    { id: maria.id, data: docIndividual(maria, 'Maria', 0, nowMs - 2 * 3_600_000) },
    { id: joao.id, data: docIndividual(joao, 'João', 1, nowMs - 3_600_000) },
    {
      id: legado.id,
      // The six fields the legacy app wrote and nothing else: no `modo`, no `status`.
      data: {
        contaMercadoPagoOuterRef: contaRef,
        valorCobrado: legado.valor,
        link: legado.url,
        id: `${prefix}-legado`,
        dataCriacao: nowMs - UM_DIA_MS,
        dataExpiracao: legado.expiraMs,
      },
    },
  ];

  const fixtures: LinkPagamentoFixtures = {
    pedidoId,
    numero: pedidoId,
    valorCobrado,
    valorPago: valorMaria,
    restante: valorCobrado - valorMaria,
    emLinksAbertos: valorJoao,
    disponivel: valorCobrado - valorMaria - valorJoao,
    metodoId,
    metodoNome: metodoId,
    metodoSemLinkNome,
    metodoSemUsuarioNome,
    links: { legado, maria, joao },
    linkDocs,
  };

  await resetLinksPagamento(fixtures);

  // Maria's payment, attributed to her link through the link's DOC id.
  const pagamentoId = `${prefix}-pag-maria`;
  const pagamentoRef = pedidoRef.collection('pagamentos').doc(pagamentoId);
  await pagamentoRef.set({
    id: pagamentoId,
    metodoPagamentoOuterRef: contaRef,
    forma_de_pagamento: FORMA_PAGAMENTO.pix,
    status_pagamento: STATUS_PAGAMENTO.aprovado,
    valor: valorMaria,
    parcelas: 1,
    aVista: true,
    duplicata: false,
    cartao: null,
    cheque: null,
    linkPagamentoId: maria.id,
    primeiroNomePagador: null,
    dataAprovacao: nowUs,
    dataCadastro: nowUs,
    ultimaModificacao: nowUs,
  });

  return fixtures;
}

/**
 * Put the pedido's links back to the three seeded ones: deletes every link doc — the
 * ones a spec's fake backend wrote included — and writes the seeded docs again. Lets each
 * test start from the same list without re-seeding the payment (which would fire the
 * `onPagamentoChanged` trigger again).
 */
export async function resetLinksPagamento(fixtures: LinkPagamentoFixtures): Promise<void> {
  const pedidoRef = db().collection('pedidos').doc(fixtures.pedidoId);
  const colecao = pedidoRef.collection('linkPgtoMercadoPago');
  const existentes = await colecao.get();
  const batch = db().batch();
  existentes.docs.forEach((d) => batch.delete(d.ref));
  fixtures.linkDocs.forEach(({ id, data }) => batch.set(colecao.doc(id), data));
  await batch.commit();
}

/**
 * Teardown for `seedLinkPagamentoFixtures`. Firestore never cascades, so the pedido's
 * subcollections go BEFORE the pedido: the links, the payment, and the three trails the
 * triggers append to asynchronously (`historicoDeModificacoes` from `onPagamentoChanged`,
 * `historicoEstadoPedido` / `historicoFtIni` from `onPedidoChanged`). Then the accounts
 * (`metodo_pgto` is a shared top-level collection, swept by `nome` prefix) and the base
 * pedido fixtures.
 *
 * Keyed on the prefix alone (the pedido is found by its `numero`, like the base
 * fixtures), so it still cleans up after a `beforeAll` that died half-way.
 */
export async function cleanupLinkPagamentoFixtures(prefix: string): Promise<void> {
  const subcolecoes = [
    'linkPgtoMercadoPago',
    'pagamentos',
    'historicoDeModificacoes',
    'historicoEstadoPedido',
    'historicoFtIni',
  ];
  await Promise.all(subcolecoes.map((s) => cleanupPedidoSubcollectionByPrefix(s, prefix)));
  await Promise.all([cleanupByNamePrefix('metodo_pgto', prefix), cleanupPedidoFixtures(prefix)]);
}

/**
 * Fixture for the Amazon etiqueta row action (step 15): TWO pedidos whose
 * `freteInicial` is the block the Amazon order import writes, and nothing else
 * — the label route they reach is stubbed by the spec, so no conta, `int_frete`
 * or cliente is read.
 *
 *   - `<prefix>-ped-001` (`agendado`) sits at `aguardandoPostagem`, what the
 *     import mirrors a scheduled pickup to — an estado the shared gates treat
 *     as ALREADY POSTED (`isFreteJaPostado`), so a provider without
 *     `reimpressao: 'mesmo-documento'` would ask the posted-risk confirm here;
 *   - `<prefix>-ped-002` (`aguardandoNfe`) sits at `aguardandoNFe`, what the
 *     import mirrors an order to while Amazon has not accepted its NF-e: no
 *     pickup scheduled yet, so its first print is the one the route answers
 *     with 409 `AGUARDANDO_NFE`.
 *
 * Both carry `externalOptionIntegracao: 'amz'` and NO `integracaoFreteOuterRef`,
 * so the row reaches the provider off the block alone (`resolverIntFrete`,
 * `fonte: 'bloco'`), and `externalId: null`, which the provider never reads.
 * Built through `seedFreteInicial` with the import's default modalidade (FOB),
 * so every other key carries the importer's default.
 */
export async function seedPedidoEtiquetaAmazonFixtures(prefix: string): Promise<{
  agendado: string;
  aguardandoNfe: string;
}> {
  const agendado = `${prefix}-ped-001`;
  const aguardandoNfe = `${prefix}-ped-002`;
  const agoraUs = millisToMicros(Date.now());

  const pedido = (numero: string, estado: (typeof ESTADO_FRETE)[keyof typeof ESTADO_FRETE]) =>
    db()
      .collection('pedidos')
      .doc(numero)
      .set({
        ehSaida: true,
        estado: ESTADO_PEDIDO.pago,
        numero,
        itens: {},
        itensIds: [],
        descontoTotal: 0,
        timestamp: agoraUs,
        freteInicial: {
          ...seedFreteInicial(MODALIDADE_FRETE.fob, true),
          externalOptionIntegracao: INTEGRACAO_FRETE.amazon,
          externalId: null,
          externalOptionId: null,
          integracaoFreteOuterRef: null,
          estado,
          codRastreio: null,
          ultimaModificacao: agoraUs,
        },
      });

  await Promise.all([
    pedido(agendado, ESTADO_FRETE.aguardandoPostagem),
    pedido(aguardandoNfe, ESTADO_FRETE.aguardandoNFe),
  ]);

  return { agendado, aguardandoNfe };
}

/**
 * Teardown for `seedPedidoEtiquetaAmazonFixtures`: the trails `onPedidoChanged`
 * appends under each pedido (a non-null `freteInicial`) are swept BEFORE the
 * parents, which never cascade (the `cleanupPedidoFreteFixtures` order).
 */
export async function cleanupPedidoEtiquetaAmazonFixtures(prefix: string): Promise<void> {
  await cleanupPedidoSubcollectionByPrefix('historicoFtIni', prefix);
  await cleanupPedidoSubcollectionByPrefix('historicoEstadoPedido', prefix);
  await cleanupByFieldPrefix('pedidos', 'numero', prefix);
}

/**
 * One plain produto (no variations) holding ONE Amazon link, in the field names
 * the produto's Amazon tab reads. Every value is fake. Pass a conta that is
 * INACTIVE and has no seller, so no backend job ever picks the link up.
 *
 * The ids are deterministic so the teardown can sweep the link subcollection
 * (`cleanupProdutoSubcollection`) even after a seed that died half-way.
 */
export async function seedProdutoAmazonVinculado(
  prefix: string,
  integracaoId: string,
): Promise<{ produtoId: string; linkId: string; sku: string }> {
  const produtoId = `${prefix}-prod`;
  const linkId = `${prefix}-link`;
  const sku = `${prefix}-sku`;
  const produtoRef = db().collection('produtos').doc(produtoId);
  const batch = db().batch();
  batch.set(produtoRef, {
    ultimaModificacao: Date.now(),
    nome: produtoId,
    sku,
    publicado: false,
    ehKit: false,
    ehKitVirtual: false,
    ofereceFreteGratis: false,
    permiteVendaSemEstoque: false,
    fotos: null,
    videos: null,
    paiId: null,
    ordem: null,
    timestamp: new Date().toISOString(),
  });
  batch.set(produtoRef.collection('prodAmazon').doc(linkId), {
    contaAmazonOuterRef: `documents/integracao/${integracaoId}`,
    name: `${prefix}-anuncio`,
    sku,
    asin: 'B000000000',
  });
  await batch.commit();
  return { produtoId, linkId, sku };
}

/** Whether a produto's Amazon link doc exists (an Admin read: strongly consistent). */
export async function vinculoAmazonExiste(produtoId: string, linkId: string): Promise<boolean> {
  const snap = await db()
    .collection('produtos')
    .doc(produtoId)
    .collection('prodAmazon')
    .doc(linkId)
    .get();
  return snap.exists;
}
