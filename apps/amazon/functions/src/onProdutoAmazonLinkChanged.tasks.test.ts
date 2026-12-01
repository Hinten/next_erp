/**
 * The step-9b anchor trigger, end to end, against the real emulators (`ci-amazon.yml`) — and the
 * FIRST real-Firestore run of the shared `integracoesComProduto` core under the Amazon binding:
 * its `arrayUnion`, its guarded remove (the core's inventoried multi-document read-and-write,
 * which this app's fake does not model) and the binding's closure inside it: the produto's anchor
 * read masked, the conta's `tipo` read masked, the projected `prodAmazon` partition listing and,
 * for a root, the children query.
 *
 * What runs for real here, with nothing mocked:
 *
 *   a write to produtos/{produtoId}/prodAmazon/{linkId} from THIS process
 *     → the Firestore emulator → the Functions emulator
 *     → onProdutoAmazonLinkChanged                   the real deployed onDocumentWritten
 *     → planejarMudancaDeLinkAmazon → lerTitularAmazon
 *     → adicionarContaAmazon | removerConta(DaRaiz)AmazonSeOrfa (the core)
 *     → produtos/{produtoId}.integracoesComProduto, read back RAW
 *
 * Six behaviours, one case each:
 *   - a counting link (canonical ref) on a root ADDS its conta;
 *   - a second counting link of the same conta in the BARE ref form, each add observed, then both
 *     deleted one after the other: the conta leaves through the real guarded write, the children
 *     query included;
 *   - a re-point moves the produto from one conta to the other;
 *   - a link under a produto with NO document writes nothing, and never creates the document;
 *   - another conta's entry survives the removal of this one's last link;
 *   - a link on a variation CHILD lists its conta on the child AND its root, and its deletion
 *     removes it from both (the family query inside a real guarded write).
 *
 * ⚠️ NOT covered here, and deliberately so (all pinned offline, in
 * `onProdutoAmazonLinkChanged.test.ts` and the binding's
 * `lib/amazon/ancora/integracoesComProdutoAmazon.test.ts`):
 *   - "keeps": a check that keeps writes nothing, so nothing marks when it ended, and the
 *     emulator need not serialize two invocations. The case with two links shows only that the
 *     real guarded write runs and that losing the LAST counting link removes the conta;
 *   - every zero-read ABSENCE (a write-back, a status flip, a ref-form rewrite): an emulator
 *     cannot prove that a function did nothing;
 *   - the `tipo` keep (this suite seeds no conta, so every `tipo` read finds no document and goes
 *     on), the 50-children bound and the remove-only prefix's other answers;
 *   - the DATABASE binding: the emulator serves whatever database it is asked for, so a wrong one
 *     is not proven to fail here; `index.test.ts` pins `eventFilters.database` to exactly
 *     `'default'`. The positive existence read of each seeded produto is what stops a mis-targeted
 *     suite from passing on "not found";
 *   - Eventarc's ordering and redelivery: the emulator delivers each write once. The remove
 *     re-derives from what is stored, so it is order-proof; the add is not (the accepted residual
 *     in the trigger's docblock).
 *
 * D11: the trigger has no Amazon path (`estrutura.test.ts` pins its import closure), and the
 * lane's env keeps `AMAZON_CHAMADAS` off for every dispatched function.
 *
 * ⚠️ This suite SHARES its emulators with every other `*.tasks.test.ts` / `*.firestore.test.ts`
 * file, and this trigger fires on THEIR `prodAmazon` writes too (`vitest.tasks.config.ts`, the
 * fifth sharing rule). So: its produto ids (`e2e-ancora-*`) and conta ids (`conta-amz-ancora-ci-*`)
 * are seeded by no other suite; it writes no `integracao` document, so the conta trigger never
 * runs for it; and every case ends by deleting its links and awaiting each produto's array EMPTY
 * (the anchor's last write) before the produtos go, so no anchor write of this file lands in the
 * next one.
 */
import type { DocumentData, DocumentReference, Firestore } from 'firebase-admin/firestore';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { getAdminFirestore } from '@/lib/firebase/admin';

const EMULATED = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
/** The functions emulator is mandatory in this lane; the tasks host proves the `--only` set. */
const TASKS = Boolean(process.env.CLOUD_TASKS_EMULATOR_HOST);

/** Obviously fake produto ids, seeded by no other emulator suite. */
const PRODUTO = {
  criar: 'e2e-ancora-criar',
  dois: 'e2e-ancora-dois-vinculos',
  repontar: 'e2e-ancora-repontar',
  semDocumento: 'e2e-ancora-sem-documento',
  sentinela: 'e2e-ancora-sentinela',
  outraConta: 'e2e-ancora-outra-conta',
  raiz: 'e2e-ancora-raiz',
  filho: 'e2e-ancora-filho',
} as const;

/** Obviously fake conta ids: no `integracao` document is ever seeded for them. */
const CONTA = {
  a: 'conta-amz-ancora-ci-a',
  b: 'conta-amz-ancora-ci-b',
  c: 'conta-amz-ancora-ci-c',
} as const;

function db(): Firestore {
  return getAdminFirestore();
}

function produtoRef(produto: string): DocumentReference {
  return db().collection('produtos').doc(produto);
}

function linkRef(produto: string, link: string): DocumentReference {
  return produtoRef(produto).collection('prodAmazon').doc(link);
}

/** A counting link of `conta`: a canonical conta ref and a seller SKU. */
function link(conta: string, over: DocumentData = {}): DocumentData {
  return {
    contaAmazonOuterRef: `documents/integracao/${conta}`,
    name: 'Produto de teste da âncora',
    sku: `SKU-ANCORA-CI-${conta}`,
    asin: null,
    ...over,
  };
}

/** The produto's anchor as stored, RAW: an absent field reads as an empty list. */
async function contasDaAncora(produto: string): Promise<string[]> {
  const snap = await produtoRef(produto).get();
  expect(snap.exists, `produtos/${produto} existe`).toBe(true);
  const lista: unknown = snap.data()?.integracoesComProduto;
  return Array.isArray(lista) ? (lista as string[]) : [];
}

function aguardar(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Poll the produto's anchor until `pronto` holds, and return it.
 *
 * The write travels this process → Firestore emulator → functions emulator → trigger, so there is
 * no promise to await, only the effect. Waiting on the effect is also what keeps an anchor write of
 * this file from landing inside the next one.
 */
async function aguardarAncora(
  produto: string,
  pronto: (contas: readonly string[]) => boolean,
  esperado: string,
  timeoutMs = 40_000,
): Promise<string[]> {
  const prazo = Date.now() + timeoutMs;
  for (;;) {
    const contas = await contasDaAncora(produto);
    if (pronto(contas)) return contas;
    if (Date.now() > prazo) {
      throw new Error(
        `produtos/${produto}.integracoesComProduto não chegou a "${esperado}" em ` +
          `${String(timeoutMs)}ms; estado atual: ${JSON.stringify(contas)}. Uma conta que nunca ` +
          'chega significa que o gatilho não disparou: confira que prepare-deploy.mjs rodou antes ' +
          'do emulators:exec (o artefato carrega onProdutoAmazonLinkChanged), que o emulador de ' +
          'functions está no --only, e a saída do emulador de functions.',
      );
    }
    await aguardar(250);
  }
}

const comConta = (conta: string) => (contas: readonly string[]) => contas.includes(conta);
const semConta = (conta: string) => (contas: readonly string[]) => !contas.includes(conta);

/**
 * Seed the produto by a CREATE (before any of its links), and prove by a POSITIVE read that this
 * process sees the trigger's database.
 */
async function semearProduto(produto: string, extra: DocumentData = {}): Promise<void> {
  await produtoRef(produto).create({ nome: `Produto ${produto}`, sku: `sku-${produto}`, ...extra });
  expect(await contasDaAncora(produto)).toEqual([]);
}

/** Per case: a few seconds locally (the first pays the cold start). CI headroom, not a budget. */
const PRAZO_DO_CASO_MS = 120_000;

describe.skipIf(!EMULATED || !TASKS)(
  'onProdutoAmazonLinkChanged → o integracoesComProduto segue os vínculos Amazon (emuladores)',
  () => {
    beforeAll(() => {
      db();
    });

    /**
     * Delete every link of this suite ONE BY ONE, wait for each produto's anchor to be EMPTY (every
     * conta here exists only through this suite's links, so the last check of each finds no
     * survivor), then delete the produtos. In that order, so no anchor write of this file is still
     * running when the next file starts. In a fresh emulator nothing here exists yet, so these
     * deletes fire no trigger; they only matter after an earlier case failed mid-way.
     */
    async function limpar(): Promise<void> {
      const produtos = Object.values(PRODUTO);
      for (const produto of produtos) {
        const links = await produtoRef(produto).collection('prodAmazon').get();
        for (const doc of links.docs) await doc.ref.delete();
      }
      for (const produto of produtos) {
        if ((await produtoRef(produto).get()).exists) {
          await aguardarAncora(produto, (contas) => contas.length === 0, 'vazio (encerramento)');
        }
      }
      for (const produto of produtos) await produtoRef(produto).delete();
    }

    beforeEach(limpar);
    // The teardown that keeps this file's anchor writes inside this file.
    afterEach(limpar);

    it(
      'um vínculo que conta (ref canônica) numa raiz ADICIONA a conta — e só a chave da âncora é escrita',
      async () => {
        const produto = PRODUTO.criar;
        await semearProduto(produto);

        await linkRef(produto, 'vinculo-1').set(link(CONTA.a));

        const contas = await aguardarAncora(produto, comConta(CONTA.a), 'com a conta A');
        // Exactly the bare conta id: the array stores ids, the link stores a ref.
        expect(contas).toEqual([CONTA.a]);
        expect((await produtoRef(produto).get()).data()).toEqual({
          nome: `Produto ${produto}`,
          sku: `sku-${produto}`,
          integracoesComProduto: [CONTA.a],
        });
      },
      PRAZO_DO_CASO_MS,
    );

    it(
      'dois vínculos da MESMA conta (canônico e nu): apagados um a um, a conta sai pela escrita guardada real',
      async () => {
        const produto = PRODUTO.dois;
        await semearProduto(produto);
        await linkRef(produto, 'vinculo-1').set(link(CONTA.a));
        await aguardarAncora(produto, comConta(CONTA.a), 'com a conta A (vínculo 1)');
        // `arrayUnion` is idempotent, so one wait after both creates would prove ONE add, and a
        // late second add would land after the removal (the accepted residual) and red this case.
        // Emptying the anchor from here (a `produtos` write, which fires no trigger of this
        // codebase) makes the second add observable: every add lands before any delete.
        await produtoRef(produto).update({ integracoesComProduto: [] });
        // The same conta in the BARE stored form, and another SKU.
        await linkRef(produto, 'vinculo-2').set(
          link(CONTA.a, { contaAmazonOuterRef: `integracao/${CONTA.a}`, sku: 'SKU-ANCORA-CI-2' }),
        );
        await aguardarAncora(produto, comConta(CONTA.a), 'com a conta A (vínculo 2)');

        await linkRef(produto, 'vinculo-1').delete();
        await linkRef(produto, 'vinculo-2').delete();

        // The last check ran the whole remove-only closure on the server: the anchor read, the
        // (absent) conta read, the projected partition listing and, this produto being a root,
        // the children query — and committed the removal.
        const contas = await aguardarAncora(produto, semConta(CONTA.a), 'sem a conta A');
        expect(contas).toEqual([]);
        // The links are gone and the produto stays: the anchor writes only the produto's key.
        expect((await produtoRef(produto).get()).data()).toEqual({
          nome: `Produto ${produto}`,
          sku: `sku-${produto}`,
          integracoesComProduto: [],
        });
      },
      PRAZO_DO_CASO_MS,
    );

    it(
      'um re-apontamento A → B no único vínculo: B entra e A sai',
      async () => {
        const produto = PRODUTO.repontar;
        await semearProduto(produto);
        await linkRef(produto, 'vinculo-1').set(link(CONTA.a));
        await aguardarAncora(produto, comConta(CONTA.a), 'com a conta A');

        await linkRef(produto, 'vinculo-1').update({
          contaAmazonOuterRef: `documents/integracao/${CONTA.b}`,
        });

        const contas = await aguardarAncora(
          produto,
          (c) => c.includes(CONTA.b) && !c.includes(CONTA.a),
          'com B e sem A',
        );
        expect(contas).toEqual([CONTA.b]);
      },
      PRAZO_DO_CASO_MS,
    );

    it(
      'um vínculo sob um produto SEM documento não escreve nada — e nunca cria o documento',
      async () => {
        const semDocumento = PRODUTO.semDocumento;
        await linkRef(semDocumento, 'vinculo-1').set(link(CONTA.a));

        // A LATER positive on another produto: once it landed, the earlier invocation (one holder
        // read, no write) is looked at — as far as the emulator serializes the two.
        const sentinela = PRODUTO.sentinela;
        await semearProduto(sentinela);
        await linkRef(sentinela, 'vinculo-1').set(link(CONTA.a));
        expect(await aguardarAncora(sentinela, comConta(CONTA.a), 'com a conta A')).toEqual([
          CONTA.a,
        ]);

        // No husk: the core's add never re-creates a produto, and the trigger stopped before it.
        expect((await produtoRef(semDocumento).get()).exists).toBe(false);
        // Anti-vacuity: the link itself IS there.
        expect((await linkRef(semDocumento, 'vinculo-1').get()).exists).toBe(true);
      },
      PRAZO_DO_CASO_MS,
    );

    it(
      'a entrada de OUTRA conta sobrevive à remoção do último vínculo desta',
      async () => {
        const produto = PRODUTO.outraConta;
        await semearProduto(produto);
        await linkRef(produto, 'vinculo-b').set(link(CONTA.b));
        await aguardarAncora(produto, comConta(CONTA.b), 'com a conta B');
        await linkRef(produto, 'vinculo-a').set(link(CONTA.a));
        const ambas = await aguardarAncora(produto, comConta(CONTA.a), 'com a conta A');
        expect([...ambas].sort()).toEqual([CONTA.a, CONTA.b].sort());

        await linkRef(produto, 'vinculo-a').delete();

        // A positive read: A's removal is a write, and once it landed B is still listed.
        const semA = await aguardarAncora(produto, semConta(CONTA.a), 'sem a conta A');
        expect(semA).toEqual([CONTA.b]);
      },
      PRAZO_DO_CASO_MS,
    );

    it(
      'um vínculo num FILHO lista a conta no filho E na raiz; apagá-lo a remove dos dois',
      async () => {
        const raiz = PRODUTO.raiz;
        const filho = PRODUTO.filho;
        await semearProduto(raiz);
        // A variation child: its parent pointer and a `nome` (the family query orders by it).
        await semearProduto(filho, { paiId: raiz });

        await linkRef(filho, 'vinculo-1').set(link(CONTA.c));

        expect(await aguardarAncora(filho, comConta(CONTA.c), 'filho com C')).toEqual([CONTA.c]);
        expect(await aguardarAncora(raiz, comConta(CONTA.c), 'raiz com C')).toEqual([CONTA.c]);

        await linkRef(filho, 'vinculo-1').delete();

        // The child's own check, then the root's: the root has no link of its own, so its
        // family read lists the child and its (now empty) partition inside the guarded write.
        expect(await aguardarAncora(filho, semConta(CONTA.c), 'filho sem C')).toEqual([]);
        expect(await aguardarAncora(raiz, semConta(CONTA.c), 'raiz sem C')).toEqual([]);
        // The child's parent pointer was never written.
        expect((await produtoRef(filho).get()).data()?.paiId).toBe(raiz);
      },
      PRAZO_DO_CASO_MS,
    );
  },
);
