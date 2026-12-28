import { afterAll, beforeAll, describe, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  arrayUnion,
  collection,
  collectionGroup,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  type Firestore,
} from 'firebase/firestore';
import { rulesClaimsFromBits } from '@delfrance/auth';
import { AVISOS_LEITURA_MAX_LIDOS } from '@delfrance/schemas';
import { createTestEnv, EMULATED } from './helpers';

// Behavior matrix for the GENERATED firestore.rules, on the emulator. Each
// context carries hand-picked d_* claims so every assertion is bit-exact —
// the old project's `>=`-lattice model would have passed several of the
// "denied" cases here.
describe.skipIf(!EMULATED)('generated firestore.rules', () => {
  let env: RulesTestEnvironment;

  function db(claims?: Record<string, unknown>): Firestore {
    const uid = `u${Math.random().toString(36).slice(2)}`;
    const ctx = claims ? env.authenticatedContext(uid, claims) : env.unauthenticatedContext();
    return ctx.firestore() as unknown as Firestore;
  }

  async function seed(path: string, data: Record<string, unknown>): Promise<void> {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore() as unknown as Firestore, path), data);
    });
  }

  beforeAll(async () => {
    env = await createTestEnv();
    await env.clearFirestore();
  });

  afterAll(async () => {
    await env?.cleanup();
  });

  describe('authentication baseline', () => {
    it('denies unauthenticated reads and writes everywhere', async () => {
      await seed('produtos/p-anon', { nome: 'x' });
      await assertFails(getDoc(doc(db(), 'produtos/p-anon')));
      await assertFails(setDoc(doc(db(), 'produtos/p-anon2'), { nome: 'y' }));
      await assertFails(getDoc(doc(db(), 'grupoEconomico/g1')));
    });

    it('denies signed-in users without claims (token.get defaults to 0)', async () => {
      await seed('produtos/p-noclaims', { nome: 'x' });
      await assertFails(getDoc(doc(db({}), 'produtos/p-noclaims')));
    });

    it('denies paths with no match block at all (default deny)', async () => {
      const su = db(rulesClaimsFromBits((1n << 128n) - 1n));
      await assertFails(getDoc(doc(su, 'colecao-inexistente/x')));
    });

    it('denies even a superuser on the admin-only filial cert secret', async () => {
      // The encrypted A1 private key lives at filiais/{id}/certificadoSecreto —
      // intentionally unregistered in ALL_DOMAINS, so no client (even max
      // claims) can read or write it. Only the Admin SDK (apps/nfe), which
      // bypasses rules, reaches the secret.
      await seed('filiais/F-1/certificadoSecreto/default', {
        encPrivateKey: { ciphertext: 'x' },
      });
      const su = db(rulesClaimsFromBits((1n << 128n) - 1n));
      await assertFails(getDoc(doc(su, 'filiais/F-1/certificadoSecreto/default')));
      await assertFails(setDoc(doc(su, 'filiais/F-1/certificadoSecreto/default'), { x: 1 }));
    });
  });

  describe('bit-exactness (no >= lattice)', () => {
    it('{d_cliente: 4} deletes but cannot read or write', async () => {
      await seed('clientes/c-del', { nome: 'a' });
      await seed('clientes/c-del2', { nome: 'b' });
      const deleter = db({ d_cliente: 4 });
      await assertFails(getDoc(doc(deleter, 'clientes/c-del')));
      await assertFails(updateDoc(doc(deleter, 'clientes/c-del'), { nome: 'x' }));
      await assertSucceeds(deleteDoc(doc(deleter, 'clientes/c-del2')));
    });

    it('{d_cliente: 1} reads but cannot delete', async () => {
      await seed('clientes/c-read', { nome: 'a' });
      const reader = db({ d_cliente: 1 });
      await assertSucceeds(getDoc(doc(reader, 'clientes/c-read')));
      await assertFails(deleteDoc(doc(reader, 'clientes/c-read')));
    });
  });

  describe('byte-sharing independence', () => {
    it('cliente claims do not leak into enderecos (byte 0)', async () => {
      await seed('clientes/c1/enderecos/e1', { rua: 'r' });
      await assertFails(getDoc(doc(db({ d_cliente: 7 }), 'clientes/c1/enderecos/e1')));
      await assertSucceeds(getDoc(doc(db({ d_endereco: 1 }), 'clientes/c1/enderecos/e1')));
    });

    it('produto claims do not leak into categorias (byte 1, promoted domain)', async () => {
      await seed('categorias/cat1', { nome: 'c' });
      await assertFails(getDoc(doc(db({ d_produto: 7 }), 'categorias/cat1')));
      await assertSucceeds(getDoc(doc(db({ d_categoria: 1 }), 'categorias/cat1')));
    });

    it('chat claims do not grant the mensagem subcollection (byte 6)', async () => {
      await seed('chat/conv1/mensagem/m1', { texto: 'oi' });
      await assertFails(getDoc(doc(db({ d_chat: 7 }), 'chat/conv1/mensagem/m1')));
      await assertSucceeds(getDoc(doc(db({ d_mensagem: 1 }), 'chat/conv1/mensagem/m1')));
    });
  });

  describe('action-bit reuse metas', () => {
    it('cargos writes require the admin endpoint even with configuracoes.write', async () => {
      await seed('cargos/cg1', { nome: 'admin' });
      await seed('cargos/cg2', { nome: 'op' });
      await assertFails(deleteDoc(doc(db({ d_configuracoes: 1 }), 'cargos/cg1')));
      await assertFails(deleteDoc(doc(db({ d_configuracoes: 2 }), 'cargos/cg2')));
      await assertFails(deleteDoc(doc(db({ su: true }), 'cargos/cg2')));
    });

    it('filiais stay client-editable but deny delete even to superuser', async () => {
      const path = 'filiais/f-no-delete';
      const writer = db({ d_configuracoes: 2 });

      await assertSucceeds(setDoc(doc(writer, path), { razaoSocial: 'Filial preservada' }));
      await assertSucceeds(updateDoc(doc(writer, path), { fantasia: 'Editada' }));
      await assertFails(deleteDoc(doc(writer, path)));
      await assertFails(deleteDoc(doc(db({ su: true }), path)));
    });
  });

  describe('produto validator', () => {
    const writer = () => db({ d_produto: 2 });

    it('accepts a well-typed create', async () => {
      await assertSucceeds(
        setDoc(doc(writer(), 'produtos/v-ok'), { nome: 'Caneca', sku: null, ehKit: false }),
      );
    });

    it('rejects a wrongly-typed field', async () => {
      await assertFails(setDoc(doc(writer(), 'produtos/v-tipo'), { nome: 123 }));
      await assertFails(setDoc(doc(writer(), 'produtos/v-bool'), { nome: 'ok', ehKit: 'sim' }));
    });

    it('rejects oversize strings', async () => {
      await assertFails(setDoc(doc(writer(), 'produtos/v-size'), { nome: 'x'.repeat(101) }));
    });

    it('denies removing a required field via deleteField()', async () => {
      await seed('produtos/v-req', { nome: 'tem-nome' });
      await assertFails(updateDoc(doc(writer(), 'produtos/v-req'), { nome: deleteField() }));
    });

    it('allows removing a nullable field via deleteField()', async () => {
      await seed('produtos/v-null', { nome: 'n', sku: 'SKU-1' });
      await assertSucceeds(updateDoc(doc(writer(), 'produtos/v-null'), { sku: deleteField() }));
    });

    it('allows partial updates on legacy docs with out-of-schema shapes', async () => {
      // Flutter-era doc: ordem as string would fail today's clause, but an
      // update not touching it must pass (affectedKeys short-circuit).
      await seed('produtos/v-legacy', { nome: 'velho', ordem: 'not-an-int' });
      await assertSucceeds(updateDoc(doc(writer(), 'produtos/v-legacy'), { publicado: true }));
      await assertFails(updateDoc(doc(writer(), 'produtos/v-legacy'), { ordem: 'still-wrong' }));
    });
  });

  describe('collection-group reads', () => {
    it('nfeconfig group queries follow the fiscal read bit', async () => {
      await seed('filiais/f1/nfeconfig/n1', { ambiente: '2' });
      await assertSucceeds(getDocs(collectionGroup(db({ d_fiscal: 1 }), 'nfeconfig')));
      await assertFails(getDocs(collectionGroup(db({ d_nfe: 7 }), 'nfeconfig')));
    });

    it('enderecos group queries follow the endereco read bit', async () => {
      await seed('clientes/c2/enderecos/e2', { rua: 'x' });
      await assertSucceeds(getDocs(collectionGroup(db({ d_endereco: 1 }), 'enderecos')));
      await assertFails(getDocs(collectionGroup(db({ d_cliente: 7 }), 'enderecos')));
    });

    it('checkout group queries follow the pedido read bit', async () => {
      await seed('pedidos/p-chk/checkout/c1', {
        freteNoMomentoDoCheckout: { estado: 'checkFinalizado' },
        usuarioCheckoutFretePedidoOuterRef: 'documents/usuarios/u1',
        itensCheckout: [],
        timestamp: 1_700_000_000_000,
      });
      await assertSucceeds(getDocs(collectionGroup(db({ d_pedido: 1 }), 'checkout')));
      await assertFails(getDocs(collectionGroup(db({ d_nfe: 7 }), 'checkout')));
    });
  });

  describe('server-owned pedido estoque fields (meta.serverOwnedFields)', () => {
    // All three fields in `CAMPOS_ESTOQUE_SYNC` are written ONLY by the
    // `sincronizarEstoquePedido` Cloud Function; only the Admin SDK
    // (rules-bypassing) may write real values.
    //
    // Forging `estoqueAplicado` could make the admin-privileged sync mint or
    // leak stock. Forging either legacy marker is milder — it makes the sync
    // SKIP the pedido — but both were left open for a reason that is now VOID
    // ("the Flutter app writes them back on every full-doc save"; there is no
    // dual run, root `CLAUDE.md` rule 8), so all three are locked.
    const writer = () => db({ d_pedido: 2 });
    const snapshotForjado = {
      depositoId: 'dep1',
      ehSaida: true,
      removido: { p1: 1000 },
      atualizadoEm: 1,
    };

    it('allows a create carrying the field only as null (client parse default)', async () => {
      await assertSucceeds(
        setDoc(doc(writer(), 'pedidos/so-null'), {
          estado: 'iniciado',
          ehSaida: true,
          estoqueAplicado: null,
        }),
      );
      await assertSucceeds(
        setDoc(doc(writer(), 'pedidos/so-absent'), { estado: 'iniciado', ehSaida: true }),
      );
    });

    it('denies a create forging a snapshot', async () => {
      await assertFails(
        setDoc(doc(writer(), 'pedidos/so-forge'), {
          estado: 'cancelado',
          ehSaida: true,
          estoqueAplicado: snapshotForjado,
        }),
      );
    });

    it('denies any update touching the field — set, clear, or delete', async () => {
      await seed('pedidos/so-upd', {
        estado: 'pago',
        ehSaida: true,
        estoqueAplicado: { depositoId: 'dep1', ehSaida: true, reservado: { p1: 5 } },
      });
      await assertFails(
        updateDoc(doc(writer(), 'pedidos/so-upd'), { estoqueAplicado: snapshotForjado }),
      );
      await assertFails(updateDoc(doc(writer(), 'pedidos/so-upd'), { estoqueAplicado: null }));
      await assertFails(
        updateDoc(doc(writer(), 'pedidos/so-upd'), { estoqueAplicado: deleteField() }),
      );
    });

    it('allows updates that leave the field untouched', async () => {
      await seed('pedidos/so-other', {
        estado: 'pago',
        ehSaida: true,
        estoqueAplicado: { depositoId: 'dep1', ehSaida: true, reservado: { p1: 5 } },
      });
      await assertSucceeds(updateDoc(doc(writer(), 'pedidos/so-other'), { foiImpresso: true }));
    });

    it('does not yield to the super-user claim (server-owned beats su)', async () => {
      await seed('pedidos/so-su', { estado: 'pago', ehSaida: true });
      const su = db(rulesClaimsFromBits((1n << 128n) - 1n));
      await assertFails(updateDoc(doc(su, 'pedidos/so-su'), { estoqueAplicado: snapshotForjado }));
    });

    // ── the two legacy markers, locked as of #1168 ──────────────────────────
    //
    // These ran unprotected until the dual-run premise was retired. The
    // exposure was a denial of sync rather than a stock move — `ehMarcadorLegado`
    // makes `sincronizarEstoquePedido` SKIP a pedido carrying one — which is
    // why this is hardening and not an incident. Covered here so a future edit
    // that drops them from `serverOwnedFields` fails instead of going unnoticed.

    for (const campo of ['dataIndisponivelEstoque', 'dataRemocaoEstoque'] as const) {
      it(`allows a create carrying ${campo} only as null`, async () => {
        // PedidoForm seeds both null on create — that path must keep working.
        await assertSucceeds(
          setDoc(doc(writer(), `pedidos/marc-null-${campo}`), {
            estado: 'iniciado',
            ehSaida: true,
            [campo]: null,
          }),
        );
      });

      it(`denies a create forging ${campo}`, async () => {
        await assertFails(
          setDoc(doc(writer(), `pedidos/marc-forge-${campo}`), {
            estado: 'iniciado',
            ehSaida: true,
            [campo]: 1_700_000_000_000_000,
          }),
        );
      });

      it(`denies any update touching ${campo} — set, clear, or delete`, async () => {
        await seed(`pedidos/marc-upd-${campo}`, {
          estado: 'pago',
          ehSaida: true,
          [campo]: 1_700_000_000_000_000,
        });
        const ref = () => doc(writer(), `pedidos/marc-upd-${campo}`);
        await assertFails(updateDoc(ref(), { [campo]: 1_800_000_000_000_000 }));
        await assertFails(updateDoc(ref(), { [campo]: null }));
        await assertFails(updateDoc(ref(), { [campo]: deleteField() }));
      });

      it(`allows an update that leaves ${campo} untouched`, async () => {
        // The guard keys on `diff().affectedKeys()`, so an ordinary edit to an
        // unrelated field still goes through on a pedido that carries a marker.
        await seed(`pedidos/marc-other-${campo}`, {
          estado: 'pago',
          ehSaida: true,
          [campo]: 1_700_000_000_000_000,
        });
        await assertSucceeds(
          updateDoc(doc(writer(), `pedidos/marc-other-${campo}`), { foiImpresso: true }),
        );
      });
    }
  });

  describe('server-owned provider watermarks', () => {
    const pedidoWriter = () => db({ d_pedido: 2 });
    const pagamentoWriter = () => db({ d_pagamento: 2 });
    const su = () => db(rulesClaimsFromBits((1n << 128n) - 1n));

    it('allows clients to omit or create the watermarks as null', async () => {
      await assertSucceeds(
        setDoc(doc(pedidoWriter(), 'pedidos/wm-null'), {
          estado: 'iniciado',
          ehSaida: true,
          lastMarketplaceUpdate: null,
        }),
      );
      await assertSucceeds(
        setDoc(doc(pagamentoWriter(), 'pedidos/wm-null/pagamentos/p-null'), {
          valor: 10,
          lastProviderUpdate: null,
        }),
      );
      await assertSucceeds(
        setDoc(doc(pagamentoWriter(), 'pedidos/wm-null/pagamentos/p-absent'), { valor: 10 }),
      );
    });

    it('denies forged watermark values on create for normal and super users', async () => {
      for (const [client, id] of [
        [pedidoWriter(), 'normal'],
        [su(), 'su'],
      ] as const) {
        await assertFails(
          setDoc(doc(client, `pedidos/wm-forge-${id}`), {
            estado: 'iniciado',
            ehSaida: true,
            lastMarketplaceUpdate: 1_700_000_000_000_000,
          }),
        );
      }
      for (const [client, id] of [
        [pagamentoWriter(), 'normal'],
        [su(), 'su'],
      ] as const) {
        await assertFails(
          setDoc(doc(client, `pedidos/wm-forge/pagamentos/p-${id}`), {
            valor: 10,
            lastProviderUpdate: 1_700_000_000_000_000,
          }),
        );
      }
    });

    it('denies changing, clearing or removing either watermark while normal fields remain writable', async () => {
      await seed('pedidos/wm-upd', {
        estado: 'iniciado',
        ehSaida: true,
        lastMarketplaceUpdate: 1_700_000_000_000_000,
      });
      await seed('pedidos/wm-upd/pagamentos/p1', {
        valor: 10,
        lastProviderUpdate: 1_700_000_000_000_000,
      });

      for (const client of [pedidoWriter(), su()]) {
        const ref = doc(client, 'pedidos/wm-upd');
        await assertFails(updateDoc(ref, { lastMarketplaceUpdate: 1_800_000_000_000_000 }));
        await assertFails(updateDoc(ref, { lastMarketplaceUpdate: null }));
        await assertFails(updateDoc(ref, { lastMarketplaceUpdate: deleteField() }));
      }
      for (const client of [pagamentoWriter(), su()]) {
        const ref = doc(client, 'pedidos/wm-upd/pagamentos/p1');
        await assertFails(updateDoc(ref, { lastProviderUpdate: 1_800_000_000_000_000 }));
        await assertFails(updateDoc(ref, { lastProviderUpdate: null }));
        await assertFails(updateDoc(ref, { lastProviderUpdate: deleteField() }));
      }

      await assertSucceeds(updateDoc(doc(pedidoWriter(), 'pedidos/wm-upd'), { foiImpresso: true }));
      await assertSucceeds(
        updateDoc(doc(pagamentoWriter(), 'pedidos/wm-upd/pagamentos/p1'), { valor: 20 }),
      );
    });

    it('allows the rules-bypassing admin fixture to write both watermarks', async () => {
      await seed('pedidos/wm-admin', {
        estado: 'iniciado',
        ehSaida: true,
        lastMarketplaceUpdate: 1_700_000_000_000_000,
      });
      await seed('pedidos/wm-admin/pagamentos/p1', {
        valor: 10,
        lastProviderUpdate: 1_700_000_000_000_000,
      });
    });
  });

  describe('server-owned pagamento link attribution (meta.serverOwnedFields) — #367', () => {
    // `linkPagamentoId` (which Checkout Pro link a payment settled) and
    // `primeiroNomePagador` (the payer's FIRST name, LGPD-minimised) are stamped
    // ONLY by apps/mercado-pago, through the rules-bypassing Admin SDK. A client
    // able to write them could re-attribute money from one payer's link to
    // another's, or plant a name on a payment — so the guard is ANDed outside the
    // `su` bypass, exactly like `lastProviderUpdate` above.
    //
    // ⚠️ Every "forged" value below is WELL-FORMED for `v_pedidos_pagamentos`
    // (20-character id, short name), on purpose: a value the validator rejects
    // would fail for that reason and prove nothing about the serverOwnedFields
    // guard. The guard is what these cases pin.
    const pagamentoWriter = () => db({ d_pagamento: 2 });
    const su = () => db(rulesClaimsFromBits((1n << 128n) - 1n));

    const CAMPOS = [
      {
        campo: 'linkPagamentoId',
        gravado: 'AbCdEfGhIjKlMnOpQrSt',
        forjado: 'ZyXwVuTsRqPoNmLkJiHg',
      },
      { campo: 'primeiroNomePagador', gravado: 'Maria', forjado: 'Joana' },
    ] as const;

    for (const { campo, gravado, forjado } of CAMPOS) {
      it(`allows a create carrying ${campo} only as null, or omitting it`, async () => {
        await assertSucceeds(
          setDoc(doc(pagamentoWriter(), `pedidos/atr-null-${campo}/pagamentos/p-null`), {
            valor: 10,
            [campo]: null,
          }),
        );
        await assertSucceeds(
          setDoc(doc(pagamentoWriter(), `pedidos/atr-null-${campo}/pagamentos/p-absent`), {
            valor: 10,
          }),
        );
      });

      it(`denies a create forging ${campo} for normal and super users`, async () => {
        for (const [client, quem] of [
          [pagamentoWriter(), 'normal'],
          [su(), 'su'],
        ] as const) {
          await assertFails(
            setDoc(doc(client, `pedidos/atr-forge-${campo}/pagamentos/p-${quem}`), {
              valor: 10,
              [campo]: forjado,
            }),
          );
        }
      });

      it(`denies any update touching ${campo} — replace, clear or delete`, async () => {
        await seed(`pedidos/atr-upd-${campo}/pagamentos/p1`, { valor: 10, [campo]: gravado });
        for (const client of [pagamentoWriter(), su()]) {
          const ref = doc(client, `pedidos/atr-upd-${campo}/pagamentos/p1`);
          // Re-attribution: point the payment at someone else.
          await assertFails(updateDoc(ref, { [campo]: forjado }));
          await assertFails(updateDoc(ref, { [campo]: null }));
          await assertFails(updateDoc(ref, { [campo]: deleteField() }));
        }
      });

      it(`denies stamping ${campo} onto a pagamento that has none yet`, async () => {
        // The near-miss for the case above: a guard that only protected a value
        // ALREADY on the document would let a client attribute an unattributed
        // payment (absent key) or one stored as null.
        await seed(`pedidos/atr-stamp-${campo}/pagamentos/p-absent`, { valor: 10 });
        await seed(`pedidos/atr-stamp-${campo}/pagamentos/p-null`, { valor: 10, [campo]: null });
        for (const client of [pagamentoWriter(), su()]) {
          await assertFails(
            updateDoc(doc(client, `pedidos/atr-stamp-${campo}/pagamentos/p-absent`), {
              [campo]: gravado,
            }),
          );
          await assertFails(
            updateDoc(doc(client, `pedidos/atr-stamp-${campo}/pagamentos/p-null`), {
              [campo]: gravado,
            }),
          );
        }
      });

      it(`keeps a pagamento carrying ${campo} editable and deletable`, async () => {
        await seed(`pedidos/atr-other-${campo}/pagamentos/p1`, { valor: 10, [campo]: gravado });
        await seed(`pedidos/atr-other-${campo}/pagamentos/p2`, { valor: 10, [campo]: gravado });
        await assertSucceeds(
          updateDoc(doc(pagamentoWriter(), `pedidos/atr-other-${campo}/pagamentos/p1`), {
            valor: 20,
          }),
        );
        // The lock is on the attribution, not on the payment: an operator can
        // still remove a payment that was entered by mistake.
        await assertSucceeds(
          deleteDoc(doc(db({ d_pagamento: 4 }), `pedidos/atr-other-${campo}/pagamentos/p2`)),
        );
      });
    }

    it('guards the two fields independently — a null on one does not excuse the other', async () => {
      await assertSucceeds(
        setDoc(doc(pagamentoWriter(), 'pedidos/atr-both/pagamentos/p-nulls'), {
          valor: 10,
          linkPagamentoId: null,
          primeiroNomePagador: null,
        }),
      );
      // The guards are ANDed: an OR between them would let the null field vouch
      // for the forged one.
      await assertFails(
        setDoc(doc(pagamentoWriter(), 'pedidos/atr-both/pagamentos/p-nome'), {
          valor: 10,
          linkPagamentoId: null,
          primeiroNomePagador: 'Maria',
        }),
      );
      await assertFails(
        setDoc(doc(pagamentoWriter(), 'pedidos/atr-both/pagamentos/p-link'), {
          valor: 10,
          linkPagamentoId: 'AbCdEfGhIjKlMnOpQrSt',
          primeiroNomePagador: null,
        }),
      );
    });

    it('does not disturb the pre-existing lastProviderUpdate guard next to them', async () => {
      // Adding fields to `serverOwnedFields` rewrites the whole guard list; pin
      // that the original member is still locked and still null-tolerant.
      await assertSucceeds(
        setDoc(doc(pagamentoWriter(), 'pedidos/atr-lpu/pagamentos/p-null'), {
          valor: 10,
          lastProviderUpdate: null,
        }),
      );
      await assertFails(
        setDoc(doc(pagamentoWriter(), 'pedidos/atr-lpu/pagamentos/p-forge'), {
          valor: 10,
          lastProviderUpdate: 1_700_000_000_000_000,
        }),
      );
    });
  });

  describe('server-owned metodo_pgto.user_id (meta.serverOwnedFields) — #1034', () => {
    // The Mercado Pago sibling of the `integracao` case below: `user_id` is the
    // COLLECTOR id an inbound payment notification resolves the account by, so a
    // client able to write it could repoint another seller's payment stream —
    // and the money with it. Only the OAuth exchange writes it, via the Admin SDK.
    //
    // ⚠️ `metodo_pgto` is validator-whitelisted, so the emitted guard is ANDed
    // with `v_metodo_pgto(...)` rather than standing alone as `integracao`'s
    // does. These cases pin that the composition still denies.
    const writer = () => db({ d_metodoPagamento: 2 });

    it('allows a create carrying the field only as null (client parse default)', async () => {
      await assertSucceeds(
        setDoc(doc(writer(), 'metodo_pgto/mp-null'), { nome: 'MP', tipo: 1, user_id: null }),
      );
      await assertSucceeds(setDoc(doc(writer(), 'metodo_pgto/mp-absent'), { nome: 'MP', tipo: 1 }));
    });

    it('denies a create forging a collector id', async () => {
      await assertFails(
        setDoc(doc(writer(), 'metodo_pgto/mp-forge'), { nome: 'MP', tipo: 1, user_id: 123456789 }),
      );
    });

    it('denies any update touching the field — set, clear, or delete', async () => {
      await seed('metodo_pgto/mp-upd', { nome: 'MP', tipo: 1, user_id: 111 });
      // The hijack: repoint this account at another collector.
      await assertFails(updateDoc(doc(writer(), 'metodo_pgto/mp-upd'), { user_id: 222 }));
      await assertFails(updateDoc(doc(writer(), 'metodo_pgto/mp-upd'), { user_id: null }));
      await assertFails(updateDoc(doc(writer(), 'metodo_pgto/mp-upd'), { user_id: deleteField() }));
    });

    it('allows updates that leave the field untouched', async () => {
      await seed('metodo_pgto/mp-other', { nome: 'MP', tipo: 1, user_id: 111 });
      await assertSucceeds(updateDoc(doc(writer(), 'metodo_pgto/mp-other'), { nome: 'MP 2' }));
    });

    it('does not yield to the super-user claim (server-owned beats su)', async () => {
      await seed('metodo_pgto/mp-su', { nome: 'MP', tipo: 1, user_id: 111 });
      const su = db(rulesClaimsFromBits((1n << 128n) - 1n));
      await assertFails(updateDoc(doc(su, 'metodo_pgto/mp-su'), { user_id: 222 }));
    });
  });

  describe('server-owned integracao.user_id (meta.serverOwnedFields) — #821/T4', () => {
    // `user_id` is the Mercado Livre webhook ROUTING key: an inbound
    // notification finds its account with `where('user_id','==',…)`. A client
    // able to write it could repoint another seller's notification stream at
    // its own integração, or break routing outright. The only legitimate writer
    // is the OAuth exchange, through the rules-bypassing Admin SDK.
    const writer = () => db({ d_integracao: 2 });

    it('allows a create carrying the field only as null (client parse default)', async () => {
      await assertSucceeds(
        setDoc(doc(writer(), 'integracao/uid-null'), {
          nome: 'ML',
          tipo: 'mercadoLivre',
          user_id: null,
        }),
      );
      await assertSucceeds(
        setDoc(doc(writer(), 'integracao/uid-absent'), { nome: 'ML', tipo: 'mercadoLivre' }),
      );
    });

    it('denies a create forging a seller id', async () => {
      await assertFails(
        setDoc(doc(writer(), 'integracao/uid-forge'), {
          nome: 'ML',
          tipo: 'mercadoLivre',
          user_id: 123456789,
        }),
      );
    });

    it('denies any update touching the field — set, clear, or delete', async () => {
      await seed('integracao/uid-upd', { nome: 'ML', tipo: 'mercadoLivre', user_id: 111 });
      // The hijack: repoint this account at another seller's stream.
      await assertFails(updateDoc(doc(writer(), 'integracao/uid-upd'), { user_id: 222 }));
      await assertFails(updateDoc(doc(writer(), 'integracao/uid-upd'), { user_id: null }));
      await assertFails(updateDoc(doc(writer(), 'integracao/uid-upd'), { user_id: deleteField() }));
    });

    it('allows updates that leave the field untouched', async () => {
      await seed('integracao/uid-other', { nome: 'ML', tipo: 'mercadoLivre', user_id: 111 });
      await assertSucceeds(updateDoc(doc(writer(), 'integracao/uid-other'), { nome: 'ML 2' }));
    });

    it('does not yield to the super-user claim (server-owned beats su)', async () => {
      await seed('integracao/uid-su', { nome: 'ML', tipo: 'mercadoLivre', user_id: 111 });
      const su = db(rulesClaimsFromBits((1n << 128n) - 1n));
      await assertFails(updateDoc(doc(su, 'integracao/uid-su'), { user_id: 222 }));
    });
  });

  describe('server-owned integracao.selling_partner_id (meta.serverOwnedFields)', () => {
    // The Amazon sibling of the `user_id` case above: `selling_partner_id` is
    // the notification ROUTING key an inbound Amazon event resolves its conta
    // by. A client able to write it could repoint another seller's stream at
    // its own conta — or pre-bind a fresh conta to a seller before the OAuth
    // callback's wrong-seller guard runs. The only legitimate writer is that
    // callback, through the rules-bypassing Admin SDK.
    //
    // ⚠️ The owned fields share ONE sorted update list, so the untouched case
    // also seeds `user_id`: an `updateDoc` that leaves them alone must pass.
    const writer = () => db({ d_integracao: 2 });
    const SPID = 'AXXXXXXXXXXXXX';

    it('allows a create carrying the field only as null (client parse default)', async () => {
      await assertSucceeds(
        setDoc(doc(writer(), 'integracao/spid-null'), {
          nome: 'Amazon',
          tipo: 8,
          selling_partner_id: null,
        }),
      );
    });

    it('allows a create with the field absent', async () => {
      await assertSucceeds(
        setDoc(doc(writer(), 'integracao/spid-absent'), { nome: 'Amazon', tipo: 8 }),
      );
    });

    it('denies a create forging a seller id', async () => {
      await assertFails(
        setDoc(doc(writer(), 'integracao/spid-forge'), {
          nome: 'Amazon',
          tipo: 8,
          selling_partner_id: SPID,
        }),
      );
    });

    it('denies any update touching the field — set, change, clear, or delete', async () => {
      // Set: a conta created unconnected (null) is bound to a seller.
      await seed('integracao/spid-set', { nome: 'Amazon', tipo: 8, selling_partner_id: null });
      await assertFails(
        updateDoc(doc(writer(), 'integracao/spid-set'), { selling_partner_id: SPID }),
      );
      // Change / clear / delete: the hijack and the unbind of a connected conta.
      await seed('integracao/spid-upd', { nome: 'Amazon', tipo: 8, selling_partner_id: SPID });
      await assertFails(
        updateDoc(doc(writer(), 'integracao/spid-upd'), { selling_partner_id: 'AYYYYYYYYYYYYY' }),
      );
      await assertFails(
        updateDoc(doc(writer(), 'integracao/spid-upd'), { selling_partner_id: null }),
      );
      await assertFails(
        updateDoc(doc(writer(), 'integracao/spid-upd'), { selling_partner_id: deleteField() }),
      );
    });

    it('allows updates that leave the field untouched', async () => {
      await seed('integracao/spid-other', {
        nome: 'Amazon',
        tipo: 8,
        selling_partner_id: SPID,
        user_id: null,
      });
      await assertSucceeds(updateDoc(doc(writer(), 'integracao/spid-other'), { nome: 'Amazon 2' }));
    });

    it('does not yield to the super-user claim (server-owned beats su)', async () => {
      // ⚠️ Two different callers. `rulesClaimsFromBits` emits only `d_*` claims,
      // so `todas` holds every permission bit but NOT `su`; the claim that
      // short-circuits `p(...)` is `su: true`, and it needs legs of its own.
      const todas = db(rulesClaimsFromBits((1n << 128n) - 1n));
      const su = () => db({ su: true });
      const forjado = { nome: 'Amazon', tipo: 8, selling_partner_id: SPID };
      await assertFails(setDoc(doc(todas, 'integracao/spid-su-forge'), forjado));
      await assertFails(setDoc(doc(su(), 'integracao/spid-su-forge'), forjado));
      await seed('integracao/spid-su', { nome: 'Amazon', tipo: 8, selling_partner_id: SPID });
      await assertFails(
        updateDoc(doc(todas, 'integracao/spid-su'), { selling_partner_id: 'AYYYYYYYYYYYYY' }),
      );
      await assertFails(
        updateDoc(doc(su(), 'integracao/spid-su'), { selling_partner_id: 'AYYYYYYYYYYYYY' }),
      );
      // The near-miss: the same super-user create WITHOUT the field passes, so
      // the denials above come from the field guard and nothing else.
      await assertSucceeds(setDoc(doc(su(), 'integracao/spid-su-ok'), { nome: 'Amazon', tipo: 8 }));
    });
  });

  describe('server-owned integracao.shop_id (meta.serverOwnedFields)', () => {
    // The Shopee sibling of the two cases above: `shop_id` names the shop a
    // conta is bound to, and its only legitimate writer is the Shopee OAuth
    // callback, through the rules-bypassing Admin SDK. The Shopee form shows it
    // read-only and an update sends only the dirty patch, so no screen writes it.
    //
    // ⚠️ All three owned fields share ONE sorted update list, so the untouched
    // case also seeds the other two: an `updateDoc` that leaves all alone must
    // pass.
    const writer = () => db({ d_integracao: 2 });
    const SHOP = 987654;

    it('allows a create carrying the field only as null, or absent', async () => {
      await assertSucceeds(
        setDoc(doc(writer(), 'integracao/shop-null'), { nome: 'Shopee', tipo: 5, shop_id: null }),
      );
      await assertSucceeds(
        setDoc(doc(writer(), 'integracao/shop-absent'), { nome: 'Shopee', tipo: 5 }),
      );
    });

    it('denies a create carrying a shop id', async () => {
      await assertFails(
        setDoc(doc(writer(), 'integracao/shop-forge'), { nome: 'Shopee', tipo: 5, shop_id: SHOP }),
      );
    });

    it('denies any update touching the field — set, change, clear, or delete', async () => {
      await seed('integracao/shop-set', { nome: 'Shopee', tipo: 5, shop_id: null });
      await assertFails(updateDoc(doc(writer(), 'integracao/shop-set'), { shop_id: SHOP }));
      // A conta stored without the key at all: adding it is a touch too.
      await seed('integracao/shop-add', { nome: 'Shopee', tipo: 5 });
      await assertFails(updateDoc(doc(writer(), 'integracao/shop-add'), { shop_id: SHOP }));
      await seed('integracao/shop-upd', { nome: 'Shopee', tipo: 5, shop_id: SHOP });
      await assertFails(updateDoc(doc(writer(), 'integracao/shop-upd'), { shop_id: 123 }));
      await assertFails(updateDoc(doc(writer(), 'integracao/shop-upd'), { shop_id: null }));
      await assertFails(
        updateDoc(doc(writer(), 'integracao/shop-upd'), { shop_id: deleteField() }),
      );
    });

    it('allows updates that leave the field untouched', async () => {
      await seed('integracao/shop-other', {
        nome: 'Shopee',
        tipo: 5,
        shop_id: SHOP,
        user_id: null,
        selling_partner_id: null,
      });
      await assertSucceeds(updateDoc(doc(writer(), 'integracao/shop-other'), { nome: 'Shopee 2' }));
      // The near-miss: its neighbour `main_account_id` is NOT server-owned.
      await assertSucceeds(
        updateDoc(doc(writer(), 'integracao/shop-other'), { main_account_id: 42 }),
      );
    });

    it('does not yield to the super-user claim (server-owned beats su)', async () => {
      // ⚠️ Two different callers. `rulesClaimsFromBits` emits only `d_*` claims,
      // so `todas` holds every permission bit but NOT `su`; the claim that
      // short-circuits `p(...)` is `su: true`, and it needs legs of its own.
      const todas = db(rulesClaimsFromBits((1n << 128n) - 1n));
      const su = () => db({ su: true });
      const forjado = { nome: 'Shopee', tipo: 5, shop_id: SHOP };
      await assertFails(setDoc(doc(todas, 'integracao/shop-su-forge'), forjado));
      await assertFails(setDoc(doc(su(), 'integracao/shop-su-forge'), forjado));
      await seed('integracao/shop-su', { nome: 'Shopee', tipo: 5, shop_id: SHOP });
      await assertFails(updateDoc(doc(todas, 'integracao/shop-su'), { shop_id: 123 }));
      await assertFails(updateDoc(doc(su(), 'integracao/shop-su'), { shop_id: 123 }));
      // The near-miss: the same super-user create WITHOUT the field passes, so
      // the denials above come from the field guard and nothing else.
      await assertSucceeds(setDoc(doc(su(), 'integracao/shop-su-ok'), { nome: 'Shopee', tipo: 5 }));
    });
  });

  describe('server-owned produtos/historicoDeModificacoes (meta.serverOwned)', () => {
    // Written EXCLUSIVELY by the onProdutoChanged trigger (Admin SDK, which
    // bypasses rules entirely). Reads follow the ordinary produto read bit;
    // ALL client writes are denied outright — including a superuser, unlike
    // the per-field serverOwnedFields guard tested above.
    const entry = {
      path: 'produtos/p-hist',
      subcolecao: null,
      docId: 'p-hist',
      kind: 'update',
      campos: ['nome'],
      changes: { nome: { old: 'a', new: 'b' } },
      timestamp: 1_700_000_000_000,
      eventId: 'evt-1',
    };

    it('the produto read bit reads a single entry and lists the subcollection', async () => {
      await seed('produtos/p-hist/historicoDeModificacoes/evt-1', entry);
      const reader = db({ d_produto: 1 });
      await assertSucceeds(getDoc(doc(reader, 'produtos/p-hist/historicoDeModificacoes/evt-1')));
      await assertSucceeds(getDocs(collection(reader, 'produtos/p-hist/historicoDeModificacoes')));
    });

    it('denies the collection-group read entirely, for every domain', async () => {
      // `noCollectionGroupRead` on BOTH metas, so no `{path=**}` block is
      // emitted for this leaf at all.
      //
      // It used to be emitted, and `d_produto` used to pass here. That stopped
      // being safe the moment `pedidos/{id}/historicoDeModificacoes` joined the
      // same leaf name: `emit.ts` makes a group block's read check the UNION of
      // every owning collection's read claim, so the block would have granted
      // `d_produto` reads over every PEDIDO's edit history (and `d_pedido` over
      // every produto's custo/precos changes). Nothing in the app ever issued
      // this query — every read resolves a concrete `{ produtoId }` /
      // `{ pedidoId }` — so removing it costs nothing and closes the widening.
      await assertFails(getDocs(collectionGroup(db({ d_produto: 1 }), 'historicoDeModificacoes')));
      await assertFails(getDocs(collectionGroup(db({ d_pedido: 7 }), 'historicoDeModificacoes')));
    });

    it('denies every client write, even with the produto write bit', async () => {
      const writer = db({ d_produto: 2 });
      await assertFails(
        setDoc(doc(writer, 'produtos/p-hist/historicoDeModificacoes/evt-2'), entry),
      );
      await assertFails(
        updateDoc(doc(writer, 'produtos/p-hist/historicoDeModificacoes/evt-1'), { campos: [] }),
      );
      await assertFails(deleteDoc(doc(writer, 'produtos/p-hist/historicoDeModificacoes/evt-1')));
    });

    it('denies every write even for a superuser (no su bypass)', async () => {
      const su = db(rulesClaimsFromBits((1n << 128n) - 1n));
      await assertFails(setDoc(doc(su, 'produtos/p-hist/historicoDeModificacoes/evt-3'), entry));
      await assertFails(
        updateDoc(doc(su, 'produtos/p-hist/historicoDeModificacoes/evt-1'), { campos: [] }),
      );
      await assertFails(deleteDoc(doc(su, 'produtos/p-hist/historicoDeModificacoes/evt-1')));
    });
  });

  describe('server-owned pedidos/historicoDeModificacoes (meta.serverOwned)', () => {
    // The pedido twin of the block above: same schema, same serverOwned posture,
    // its OWN permission domain. Written by the pedido trigger family; rows for
    // `pagamentos` / `incidentes` land here too, tagged by `subcolecao`.
    const entry = {
      path: 'pedidos/ped-hist/pagamentos/pag-1',
      subcolecao: 'pagamentos',
      docId: 'pag-1',
      kind: 'update',
      campos: ['status_pagamento'],
      changes: { status_pagamento: { old: 1, new: 3 } },
      timestamp: 1_700_000_000_000_000,
      eventId: 'evt-p1',
    };

    it('the pedido read bit reads a single entry and lists the subcollection', async () => {
      await seed('pedidos/ped-hist/historicoDeModificacoes/evt-p1', entry);
      const reader = db({ d_pedido: 1 });
      await assertSucceeds(getDoc(doc(reader, 'pedidos/ped-hist/historicoDeModificacoes/evt-p1')));
      await assertSucceeds(getDocs(collection(reader, 'pedidos/ped-hist/historicoDeModificacoes')));
    });

    it('a produto claim does NOT read the pedido history', async () => {
      // The whole point of `noCollectionGroupRead` on both metas: sharing a leaf
      // name must not share a read claim.
      await assertFails(
        getDocs(collection(db({ d_produto: 7 }), 'pedidos/ped-hist/historicoDeModificacoes')),
      );
    });

    it('denies every client write, even with the pedido write bit', async () => {
      const writer = db({ d_pedido: 2 });
      await assertFails(
        setDoc(doc(writer, 'pedidos/ped-hist/historicoDeModificacoes/evt-p2'), entry),
      );
      await assertFails(
        updateDoc(doc(writer, 'pedidos/ped-hist/historicoDeModificacoes/evt-p1'), { campos: [] }),
      );
      await assertFails(deleteDoc(doc(writer, 'pedidos/ped-hist/historicoDeModificacoes/evt-p1')));
    });

    it('denies every write even for a superuser (no su bypass)', async () => {
      const su = db(rulesClaimsFromBits((1n << 128n) - 1n));
      await assertFails(setDoc(doc(su, 'pedidos/ped-hist/historicoDeModificacoes/evt-p3'), entry));
      await assertFails(deleteDoc(doc(su, 'pedidos/ped-hist/historicoDeModificacoes/evt-p1')));
    });
  });

  describe('server-owned pedidos/linkPgtoMercadoPago (meta.serverOwned) — #367', () => {
    // The Mercado Pago Checkout Pro links of a pedido, written EXCLUSIVELY by
    // apps/mercado-pago (Admin SDK, which bypasses rules). Reads ride the
    // PAGAMENTO read bit — not the pedido's — so anyone who can see a link can
    // always see the payments that settle it. ALL client writes are denied,
    // including a superuser (no `su` bypass), unlike the per-field guard above.
    const linkId = 'AbCdEfGhIjKlMnOpQrSt';
    const colecao = 'pedidos/lk-ped/linkPgtoMercadoPago';
    const link = {
      contaMercadoPagoOuterRef: 'documents/metodo_pgto/mp1',
      valorCobrado: 50.5,
      link: 'https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=1-x',
      id: '1-x',
      dataCriacao: 1_727_000_000_000,
      dataExpiracao: 1_727_100_000_000,
      modo: 'individual',
      nomePagador: 'Maria',
      quantidadeMaxima: 1,
      status: 'aberto',
    };

    it('the pagamento read bit reads a single link and lists the subcollection', async () => {
      await seed(`${colecao}/${linkId}`, link);
      const leitor = db({ d_pagamento: 1 });
      await assertSucceeds(getDoc(doc(leitor, `${colecao}/${linkId}`)));
      await assertSucceeds(getDocs(collection(leitor, colecao)));
    });

    it('is bit-exact: only the pagamento READ bit reads a link', async () => {
      await seed(`${colecao}/${linkId}`, link);
      // The pedido bits (all three of them) do not reach a link, and neither do
      // the pagamento write/delete bits without the read bit — a `>=` lattice
      // would have let {d_pagamento: 6} through.
      for (const claims of [
        { d_pedido: 1 },
        { d_pedido: 7 },
        { d_pagamento: 2 },
        { d_pagamento: 6 },
        { d_metodoPagamento: 7 },
      ]) {
        const cliente = db(claims);
        await assertFails(getDoc(doc(cliente, `${colecao}/${linkId}`)));
        await assertFails(getDocs(collection(cliente, colecao)));
      }
      await assertFails(getDoc(doc(db(), `${colecao}/${linkId}`)));
    });

    it('denies every client write, even with the pagamento and pedido write bits', async () => {
      await seed(`${colecao}/${linkId}`, link);
      const escritor = db({ d_pagamento: 7, d_pedido: 7 });
      await assertFails(setDoc(doc(escritor, `${colecao}/ZyXwVuTsRqPoNmLkJiHg`), link));
      await assertFails(updateDoc(doc(escritor, `${colecao}/${linkId}`), { status: 'cancelado' }));
      await assertFails(deleteDoc(doc(escritor, `${colecao}/${linkId}`)));
    });

    it('denies every write even for a superuser (no su bypass)', async () => {
      await seed(`${colecao}/${linkId}`, link);
      const su = db(rulesClaimsFromBits((1n << 128n) - 1n));
      await assertFails(setDoc(doc(su, `${colecao}/ZyXwVuTsRqPoNmLkJiHg`), link));
      await assertFails(updateDoc(doc(su, `${colecao}/${linkId}`), { status: 'cancelado' }));
      await assertFails(deleteDoc(doc(su, `${colecao}/${linkId}`)));
    });

    it('collection-group queries follow the same pagamento read bit', async () => {
      // The default `{path=**}/linkPgtoMercadoPago` block is emitted (the leaf is
      // unique, so the union of read claims is just the pagamento bit). The
      // near-misses: the pedido and metodo_pgto bits, and the write-only bit.
      await seed(`${colecao}/${linkId}`, link);
      await assertSucceeds(getDocs(collectionGroup(db({ d_pagamento: 1 }), 'linkPgtoMercadoPago')));
      await assertFails(getDocs(collectionGroup(db({ d_pedido: 7 }), 'linkPgtoMercadoPago')));
      await assertFails(
        getDocs(collectionGroup(db({ d_metodoPagamento: 7 }), 'linkPgtoMercadoPago')),
      );
      await assertFails(getDocs(collectionGroup(db({ d_pagamento: 2 }), 'linkPgtoMercadoPago')));
    });
  });

  describe('balanço (#454)', () => {
    // The counting screen writes movimentos freely; everything that decides
    // whether a count has been APPLIED to stock is server-owned, so a client
    // with estoque-write can open a balanço and never move it forward.
    const escritor = () => db({ d_estoque: 2 });

    it('opens a balanço only with the workflow fields null or absent', async () => {
      await assertSucceeds(
        setDoc(doc(escritor(), 'balanco/b-null'), {
          nome: 'Contagem',
          depositoOuterRef: 'documents/depositos/dep1',
          estado: null,
          dataFinalizado: null,
          finalizacao: null,
        }),
      );
      await assertSucceeds(
        setDoc(doc(escritor(), 'balanco/b-absent'), {
          nome: 'Contagem',
          depositoOuterRef: 'documents/depositos/dep1',
        }),
      );
    });

    it('denies a create that opens straight into a finalized state', async () => {
      await assertFails(
        setDoc(doc(escritor(), 'balanco/b-forjado'), {
          nome: 'Já contado',
          depositoOuterRef: 'documents/depositos/dep1',
          estado: 'finalizado',
          dataFinalizado: 1_700_000_000_000,
        }),
      );
    });

    it('denies any update touching estado, dataFinalizado or finalizacao', async () => {
      await seed('balanco/b-upd', {
        nome: 'Contagem',
        depositoOuterRef: 'documents/depositos/dep1',
        estado: 'finalizado',
        dataFinalizado: 1_700_000_000_000,
      });
      // Re-opening a finalized balanço is the attack this blocks: it would let
      // the same movimentos be applied a second time over whatever stock moved
      // since.
      await assertFails(updateDoc(doc(escritor(), 'balanco/b-upd'), { estado: null }));
      await assertFails(updateDoc(doc(escritor(), 'balanco/b-upd'), { estado: 'finalizando' }));
      await assertFails(
        updateDoc(doc(escritor(), 'balanco/b-upd'), { dataFinalizado: deleteField() }),
      );
      await assertFails(
        updateDoc(doc(escritor(), 'balanco/b-upd'), { finalizacao: { shardCursor: 99 } }),
      );
      // Renaming is still an ordinary write.
      await assertSucceeds(updateDoc(doc(escritor(), 'balanco/b-upd'), { nome: 'Contagem 2' }));
    });

    it('does not yield the workflow lock to the super-user claim', async () => {
      await seed('balanco/b-su', {
        nome: 'Contagem',
        depositoOuterRef: 'documents/depositos/dep1',
        estado: 'finalizado',
        dataFinalizado: 1,
      });
      const su = db(rulesClaimsFromBits((1n << 128n) - 1n));
      await assertFails(updateDoc(doc(su, 'balanco/b-su'), { estado: null }));
    });

    it('lets the estoque write bit lançar and soft-cancel a movimento', async () => {
      await assertSucceeds(
        setDoc(doc(escritor(), 'balanco/b-null/movimentos/m1'), {
          produtoOuterRef: 'documents/produtos/p1',
          produtoId: 'p1',
          quantidade: 3,
          usuarioOuterRef: 'documents/usuarios/u1',
          error: false,
          removido: false,
        }),
      );
      await assertSucceeds(
        updateDoc(doc(escritor(), 'balanco/b-null/movimentos/m1'), { removido: true }),
      );
    });

    it('denies every client write to the stored relatório (serverOwned, no su)', async () => {
      const shard = { itens: { p1: { sku: 'A', nome: 'N', estoque: 8, contado: 5 } } };
      await seed('balanco/b-null/relatorios/0000', shard);
      await assertSucceeds(getDoc(doc(db({ d_estoque: 1 }), 'balanco/b-null/relatorios/0000')));
      await assertFails(setDoc(doc(escritor(), 'balanco/b-null/relatorios/0001'), shard));
      await assertFails(
        updateDoc(doc(escritor(), 'balanco/b-null/relatorios/0000'), { itens: {} }),
      );
      await assertFails(deleteDoc(doc(escritor(), 'balanco/b-null/relatorios/0000')));
      const su = db(rulesClaimsFromBits((1n << 128n) - 1n));
      await assertFails(deleteDoc(doc(su, 'balanco/b-null/relatorios/0000')));
    });

    it('denies collection-group reads of movimentos and relatorios', async () => {
      // `meta.noCollectionGroupRead` — every read of these is scoped to one
      // balanço, so the recursive `{path=**}` block the generator emits by
      // default is a query surface with no caller. The legacy ruleset shipped
      // exactly that block for both (#454).
      const leitor = db({ d_estoque: 1 });
      await assertFails(getDocs(collectionGroup(leitor, 'movimentos')));
      await assertFails(getDocs(collectionGroup(leitor, 'relatorios')));
      // The parent-scoped list still works — this is about the query SHAPE.
      await assertSucceeds(getDocs(collection(leitor, 'balanco/b-null/movimentos')));
    });

    it('keeps balanço on the estoque bits — produto claims do not reach it', async () => {
      await assertFails(getDoc(doc(db({ d_produto: 7 }), 'balanco/b-upd')));
      await assertSucceeds(getDoc(doc(db({ d_estoque: 1 }), 'balanco/b-upd')));
    });
  });

  // These stores are reached only through the Admin SDK, which bypasses rules.
  // None of them is registered in ALL_DOMAINS, so the generated ruleset has no
  // match block for them — document or collection group — and every client is
  // default-denied, whatever claims it holds.
  describe('server-only integration stores are default-denied', () => {
    /** Every permission bit set — the widest ordinary claim set there is. */
    const todasAsPermissoes = () => db(rulesClaimsFromBits((1n << 128n) - 1n));
    /** The super-user claim, which short-circuits every ordinary `p(...)` check. */
    const superUsuario = () => db({ su: true });

    const STORES = [
      ['integracao/i-ml/token6h/t1', 'token6h', { token: 'TG-code', expires_in: 1 }],
      [
        'integracao/i-ml/tokenDuravel/current',
        'tokenDuravel',
        { access_token: 'a', refresh_token: 'r', expires_in: 1 },
      ],
      [
        'int_frete/i-me/tokenMelEnv/t1',
        'tokenMelEnv',
        { access_token: 'a', refresh_token: 'r', expirationDate: 1 },
      ],
    ] as const;

    const FILAS = [
      ['notificacoesMercadoLivre/n1', { resource: '/orders/1', topic: 'orders_v2' }],
      ['questionsML/q1', { id: 1, seller_id: 2, item_id: 'MLB1', text: 'oi' }],
    ] as const;

    it.each(STORES)('denies a document get on %s', async (path, _grupo, data) => {
      await seed(path, data);
      await assertFails(getDoc(doc(todasAsPermissoes(), path)));
      await assertFails(getDoc(doc(superUsuario(), path)));
      // The claims that used to carry these paths, bit by bit.
      await assertFails(getDoc(doc(db({ d_integracao: 7 }), path)));
      await assertFails(getDoc(doc(db({ d_frete: 7 }), path)));
    });

    it.each(STORES)('denies listing the parent-scoped collection of %s', async (path) => {
      const parent = path.slice(0, path.lastIndexOf('/'));
      await assertFails(getDocs(collection(todasAsPermissoes(), parent)));
      await assertFails(getDocs(collection(superUsuario(), parent)));
    });

    it.each(STORES)('denies the %s collection group (%s)', async (_path, grupo) => {
      await assertFails(getDocs(collectionGroup(todasAsPermissoes(), grupo)));
      await assertFails(getDocs(collectionGroup(superUsuario(), grupo)));
      await assertFails(getDocs(collectionGroup(db({ d_integracao: 7 }), grupo)));
      await assertFails(getDocs(collectionGroup(db({ d_frete: 7 }), grupo)));
    });

    it.each(STORES)('denies create, update and delete on %s', async (path, _grupo, data) => {
      await seed(path, data);
      const parent = path.slice(0, path.lastIndexOf('/'));
      for (const cliente of [todasAsPermissoes, superUsuario]) {
        await assertFails(setDoc(doc(cliente(), `${parent}/novo`), data));
        await assertFails(setDoc(doc(cliente(), path), data));
        await assertFails(updateDoc(doc(cliente(), path), { expires_in: 2 }));
        await assertFails(deleteDoc(doc(cliente(), path)));
      }
    });

    it.each(FILAS)('denies every client operation on %s', async (path, data) => {
      await seed(path, data);
      const colecao = path.slice(0, path.indexOf('/'));
      for (const cliente of [todasAsPermissoes, superUsuario, () => db({ d_integracao: 7 })]) {
        await assertFails(getDoc(doc(cliente(), path)));
        await assertFails(getDocs(collection(cliente(), colecao)));
        await assertFails(setDoc(doc(cliente(), `${colecao}/novo`), data));
        await assertFails(updateDoc(doc(cliente(), path), { topic: 'x' }));
        await assertFails(deleteDoc(doc(cliente(), path)));
      }
    });

    it('leaves the parent documents on their ordinary permission bits', async () => {
      // The near-miss: only the stores are closed. The account documents a
      // channel screen lists and edits keep working on the same claims.
      await seed('integracao/i-ml', { nome: 'ML', tipo: 'mercadoLivre' });
      await seed('int_frete/i-me', { nome: 'ME', tipo: 'melhorEnvios' });
      await assertSucceeds(getDoc(doc(db({ d_integracao: 1 }), 'integracao/i-ml')));
      await assertSucceeds(getDoc(doc(db({ d_frete: 1 }), 'int_frete/i-me')));
      await assertSucceeds(
        updateDoc(doc(db({ d_integracao: 2 }), 'integracao/i-ml'), { nome: 'ML 2' }),
      );
    });

    it('keeps the sibling credential stores denied too, even for a superuser', async () => {
      // `credenciais`, `credenciaisWhatsapp` and `credenciaisLojaIntegrada` hold
      // live tokens and are unregistered for the same reason.
      await seed('integracao/i-ml/credenciais/c1', { access_token: 'a', refresh_token: 'r' });
      await seed('integracao/i-wa/credenciaisWhatsapp/c1', { permanent_token: 'p' });
      await seed('integracao/i-li/credenciaisLojaIntegrada/current', { personalToken: 't' });
      const su = db(rulesClaimsFromBits((1n << 128n) - 1n));
      await assertFails(getDoc(doc(su, 'integracao/i-ml/credenciais/c1')));
      await assertFails(getDoc(doc(su, 'integracao/i-wa/credenciaisWhatsapp/c1')));
      await assertFails(getDoc(doc(su, 'integracao/i-li/credenciaisLojaIntegrada/current')));
      await assertFails(setDoc(doc(su, 'integracao/i-ml/credenciais/c2'), { x: 1 }));
      await assertFails(
        setDoc(doc(su, 'integracao/i-li/credenciaisLojaIntegrada/current'), { x: 1 }),
      );
    });
  });

  describe('grupoEconomico tenant registry', () => {
    it('signed-in users read exactly their own grupo doc', async () => {
      await seed('grupoEconomico/g1', { nome: 'Grupo 1' });
      await seed('grupoEconomico/g2', { nome: 'Grupo 2' });
      const tenant = db({ grupoEconomico: 'g1' });
      await assertSucceeds(getDoc(doc(tenant, 'grupoEconomico/g1')));
      await assertFails(getDoc(doc(tenant, 'grupoEconomico/g2')));
      await assertFails(updateDoc(doc(tenant, 'grupoEconomico/g1'), { nome: 'hack' }));
    });
  });

  describe('avisosLeitura per-operator read state', () => {
    // The operator owns `avisosLeitura/<their uid>` and nothing else. No claims
    // on purpose: the block is gated by the uid alone, so the narrowest
    // signed-in account is the one whose writes the validation has to shape.
    function owner(uid: string): Firestore {
      return env.authenticatedContext(uid, {}).firestore() as unknown as Firestore;
    }
    const leitura = (fs: Firestore, uid: string) => doc(fs, `avisosLeitura/${uid}`);
    const AGORA_US = 1_766_000_000_000_000;

    it('accepts both writes useAvisos makes, in the order an operator makes them', async () => {
      const fs = owner('op-writers');
      // First individual read: a merge onto a MISSING doc → `{ lidos: [entry] }`,
      // no watermark yet.
      await assertSucceeds(
        setDoc(leitura(fs, 'op-writers'), { lidos: arrayUnion('a1@1') }, { merge: true }),
      );
      // Second individual read: the same merge onto the existing doc.
      await assertSucceeds(
        setDoc(leitura(fs, 'op-writers'), { lidos: arrayUnion('a2@2') }, { merge: true }),
      );
      // "Marcar todas": a full overwrite with both fields.
      await assertSucceeds(
        setDoc(leitura(fs, 'op-writers'), { ultimaVisualizacaoUs: AGORA_US, lidos: [] }),
      );
      // A merge after the watermark exists keeps both keys in the result.
      await assertSucceeds(
        setDoc(leitura(fs, 'op-writers'), { lidos: arrayUnion('a3@3') }, { merge: true }),
      );
      await assertSucceeds(getDoc(leitura(fs, 'op-writers')));
    });

    it('refuses a key outside the schema, on create and on a merge', async () => {
      const fs = owner('op-extra');
      await assertFails(setDoc(leitura(fs, 'op-extra'), { lidos: [], extra: 'x' }));
      await assertSucceeds(setDoc(leitura(fs, 'op-extra'), { ultimaVisualizacaoUs: 0, lidos: [] }));
      await assertFails(setDoc(leitura(fs, 'op-extra'), { extra: 'x' }, { merge: true }));
      await assertFails(updateDoc(leitura(fs, 'op-extra'), { extra: 'x' }));
    });

    it('refuses a wrong type on either field', async () => {
      const fs = owner('op-types');
      const ref = leitura(fs, 'op-types');
      await assertFails(setDoc(ref, { ultimaVisualizacaoUs: String(AGORA_US), lidos: [] }));
      await assertFails(setDoc(ref, { ultimaVisualizacaoUs: 1.5, lidos: [] }));
      await assertFails(setDoc(ref, { ultimaVisualizacaoUs: -1, lidos: [] }));
      await assertFails(setDoc(ref, { ultimaVisualizacaoUs: null, lidos: [] }));
      await assertFails(setDoc(ref, { ultimaVisualizacaoUs: 0, lidos: 'a1@1' }));
      await assertFails(setDoc(ref, { ultimaVisualizacaoUs: 0, lidos: { a1: 1 } }));
      await assertFails(setDoc(ref, { ultimaVisualizacaoUs: 0, lidos: null }));
    });

    it(`caps lidos at ${String(AVISOS_LEITURA_MAX_LIDOS)} entries, merges included`, async () => {
      const fs = owner('op-cap');
      const ref = leitura(fs, 'op-cap');
      const cheio = Array.from({ length: AVISOS_LEITURA_MAX_LIDOS }, (_, i) => `a${String(i)}@1`);
      await assertFails(setDoc(ref, { lidos: [...cheio, 'um-a-mais@1'] }));
      await assertSucceeds(setDoc(ref, { lidos: cheio.slice(1) }));
      // The cap is on the MERGED result: the merge that reaches it lands, the
      // one past it is refused, and "marcar todas" still empties the array.
      await assertSucceeds(setDoc(ref, { lidos: arrayUnion('a0@1') }, { merge: true }));
      await assertFails(setDoc(ref, { lidos: arrayUnion('um-a-mais@1') }, { merge: true }));
      await assertSucceeds(setDoc(ref, { ultimaVisualizacaoUs: AGORA_US, lidos: [] }));
    });

    it('a stored key outside the schema refuses the next merge; the overwrite clears it', async () => {
      await seed('avisosLeitura/op-legado', { ultimaVisualizacaoUs: 0, lidos: [], extra: 1 });
      const fs = owner('op-legado');
      await assertFails(
        setDoc(leitura(fs, 'op-legado'), { lidos: arrayUnion('a1@1') }, { merge: true }),
      );
      await assertSucceeds(
        setDoc(leitura(fs, 'op-legado'), { ultimaVisualizacaoUs: AGORA_US, lidos: [] }),
      );
      await assertSucceeds(
        setDoc(leitura(fs, 'op-legado'), { lidos: arrayUnion('a1@1') }, { merge: true }),
      );
    });

    it("denies every access to another operator's doc, and anonymous access", async () => {
      await seed('avisosLeitura/op-alvo', { ultimaVisualizacaoUs: 0, lidos: [] });
      const outro = owner('op-outro');
      await assertFails(getDoc(leitura(outro, 'op-alvo')));
      await assertFails(setDoc(leitura(outro, 'op-alvo'), { ultimaVisualizacaoUs: 0, lidos: [] }));
      await assertFails(
        setDoc(leitura(outro, 'op-alvo'), { lidos: arrayUnion('a1@1') }, { merge: true }),
      );
      await assertFails(setDoc(leitura(outro, 'op-novo'), { lidos: [] }));
      await assertFails(deleteDoc(leitura(outro, 'op-alvo')));
      // Claims change nothing: the block is keyed on the uid alone.
      const su = db(rulesClaimsFromBits((1n << 128n) - 1n));
      await assertFails(getDoc(doc(su, 'avisosLeitura/op-alvo')));
      await assertFails(setDoc(doc(su, 'avisosLeitura/op-alvo'), { lidos: [] }));
      await assertFails(getDoc(doc(db(), 'avisosLeitura/op-alvo')));
      await assertFails(setDoc(doc(db(), 'avisosLeitura/op-alvo'), { lidos: [] }));
    });

    it('the owner cannot delete the doc — no client path deletes it', async () => {
      await seed('avisosLeitura/op-delete', { ultimaVisualizacaoUs: 0, lidos: [] });
      await assertFails(deleteDoc(leitura(owner('op-delete'), 'op-delete')));
    });
  });

  describe('superuser-shaped claims', () => {
    it('the minted superuser projection passes everywhere gated by claims', async () => {
      const su = db(rulesClaimsFromBits((1n << 128n) - 1n));
      await seed('pedidos/su-p', { ehSaida: true });
      await assertSucceeds(getDoc(doc(su, 'pedidos/su-p')));
      await assertSucceeds(updateDoc(doc(su, 'pedidos/su-p'), { foiImpresso: true }));
      await assertSucceeds(deleteDoc(doc(su, 'pedidos/su-p')));
      await assertSucceeds(
        setDoc(doc(su, 'metodo_pgto/su-m'), { tipo: 1, nome: 'MP', hasLinkPagamento: true }),
      );
      await assertSucceeds(getDocs(collection(su, 'usuarios')));
    });
  });
});
