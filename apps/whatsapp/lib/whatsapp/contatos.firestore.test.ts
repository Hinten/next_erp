import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Firestore,
  Query,
  Timestamp,
  Transaction,
  type DocumentReference,
} from 'firebase-admin/firestore';
import {
  clienteCollection,
  conversaCollection,
  integracaoCollection,
  mensagemCollection,
  usuarioCollection,
  whatsappConversaCollection,
  whatsappIdentidadeCollection,
  whatsappMensagemCollection,
  whatsappVinculoCollection,
  whatsappVinculoMensagemCollection,
} from '@delfrance/data/admin/collections';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { findOrCreateCliente } from '@delfrance/data/admin/clientes';
import {
  buildClienteTelefonePatch,
  ESTADO_CONVERSA,
  ESTADO_ENVIO,
  INTEGRACAO_TIPO,
  RETENCAO_VINCULO_WHATSAPP_DIAS,
  TIPO_MENSAGEM,
} from '@delfrance/schemas';
import { valuePayloadSchema } from '@delfrance/integrations-whatsapp-cloud-api';
import {
  aplicarTransicaoWhatsapp,
  clienteAutomaticoWhatsappId,
  conversaWhatsappKey,
  identidadeWhatsappId,
  resolverContatoWhatsapp,
  vinculoWhatsappId,
  WhatsappVinculoConflitoError,
  type ContatoWhatsapp,
} from './contatos';
import {
  confirmarVinculoSchema,
  confirmarVinculoWhatsapp,
  guardarContatoPendente,
} from './vinculos';
import { replayVinculoWhatsapp } from './vinculoReplay';
import { processMessagesField, type WhatsappProcessDeps } from './processMessages';
import { mensagemDocId } from './ids';
import { trocarClienteWhatsapp } from './trocarCliente';

// Collection-wide cleanup is safe only on this named local emulator database.
// Missing configuration is a failing suite, never a silent skip or a staging fallback.
const host = process.env.FIRESTORE_EMULATOR_HOST;
const project = process.env.FIREBASE_PROJECT_ID ?? process.env.GCLOUD_PROJECT;
if (!host || !/^(127\.0\.0\.1|localhost):\d+$/.test(host) || project !== 'demo-erp') {
  throw new Error(
    'WhatsApp Firestore tests require FIRESTORE_EMULATOR_HOST on localhost and project demo-erp.',
  );
}
if (process.env.FIREBASE_DATABASE_ID && process.env.FIREBASE_DATABASE_ID !== 'default') {
  throw new Error('WhatsApp Firestore tests require the named database default.');
}
const db = new Firestore({ projectId: project, databaseId: 'default', host, ssl: false });
const A = '5511999998888';
const B = '14155552671';
const T = 1_800_000_000_000;
const accountId = 'whatsapp-integration';
const portfolio = 'business-portfolio';
const graphPhoneId = 'graph-phone-id';
const deps: WhatsappProcessDeps = {
  mediaContext: async () => {
    throw new Error('Text-only fixture unexpectedly requested media/network.');
  },
};
const contato = (patch: Partial<ContatoWhatsapp> = {}): ContatoWhatsapp => ({
  integracaoId: accountId,
  portfolioId: portfolio,
  bsuid: null,
  telefone: A,
  nome: 'Contato',
  timestamp: T,
  ...patch,
});
const payload = (id: string, contact = contato()) => ({
  messaging_product: 'whatsapp',
  metadata: { display_phone_number: '+5511888888888', phone_number_id: graphPhoneId },
  contacts: [
    {
      profile: { name: contact.nome },
      ...(contact.telefone ? { wa_id: contact.telefone } : {}),
      ...(contact.bsuid ? { user_id: contact.bsuid } : {}),
    },
  ],
  messages: [
    {
      id,
      type: 'text',
      timestamp: String(contact.timestamp / 1000),
      text: { body: 'Mensagem ' + id },
      ...(contact.telefone ? { from: contact.telefone } : {}),
      ...(contact.bsuid ? { from_user_id: contact.bsuid } : {}),
    },
  ],
});
async function seedCliente(id = 'cliente-a', telefone: string | null = A) {
  await clienteCollection
    .docRef(db, {}, id)
    .create(clienteCollection.parse({ nome: id, telefone }));
}
async function seedIdentity(clienteId: string, c: ContatoWhatsapp, type: 'telefone' | 'bsuid') {
  const scope = type === 'bsuid' ? portfolio : c.integracaoId;
  const value = type === 'bsuid' ? c.bsuid! : c.telefone!;
  const id = identidadeWhatsappId(scope, type, value);
  await whatsappIdentidadeCollection.docRef(db, {}, id).create(
    whatsappIdentidadeCollection.parse({
      escopo: scope,
      tipo: type,
      valor: value,
      clienteId,
      ativa: true,
      telefoneClienteNoVinculo: type === 'telefone' ? A : null,
    }),
  );
  return id;
}
/**
 * Seeds a queue entry exactly as the pipeline parks a contact it cannot decide.
 * An unknown contact is no longer one of those (it gets a cliente automatically),
 * so the entry is written directly rather than provoked through the resolver.
 */
async function park(c = contato(), sourceNotificationId: string | null = null) {
  const value = valuePayloadSchema.parse(payload('wamid.parked', c));
  const message = value.messages?.[0];
  if (!message) throw new Error('Fixture payload has no message.');
  const id = await guardarContatoPendente(
    db,
    c,
    'Revisão manual.',
    value,
    message,
    () => deps.mediaContext(db, accountId),
    sourceNotificationId,
  );
  expect(id).toBe(vinculoWhatsappId(c));
  expect((await whatsappVinculoCollection.docRef(db, {}, id).get()).exists).toBe(true);
  return id;
}
const existingChoice = (clienteId: string, requestId: string) =>
  confirmarVinculoSchema.parse({
    requestId,
    revision: 0,
    choice: { kind: 'existing', clienteId },
  });

async function clearFixtureDocument(ref: DocumentReference): Promise<void> {
  for (const collection of await ref.listCollections()) {
    for (const child of await collection.listDocuments()) await clearFixtureDocument(child);
  }
  await ref.delete();
}

beforeEach(async () => {
  __resetAllReadCaches();
  for (const collection of [
    clienteCollection.ref(db, {}),
    conversaCollection.ref(db, {}),
    integracaoCollection.ref(db, {}),
    usuarioCollection.ref(db, {}),
    whatsappConversaCollection.ref(db, {}),
    whatsappIdentidadeCollection.ref(db, {}),
    whatsappMensagemCollection.ref(db, {}),
    whatsappVinculoCollection.ref(db, {}),
  ]) {
    // Verify isolation explicitly, including subcollections under missing parents.
    for (const ref of await collection.listDocuments()) await clearFixtureDocument(ref);
    expect((await collection.get()).empty).toBe(true);
  }
  await integracaoCollection.docRef(db, {}, accountId).create(
    integracaoCollection.parse({
      tipo: INTEGRACAO_TIPO.whatsapp,
      nome: 'Conta local',
      wa_id: graphPhoneId,
      phoneNumberId: graphPhoneId,
      portfolioId: portfolio,
    }),
  );
  expect((await integracaoCollection.docRef(db, {}, accountId).get()).exists).toBe(true);
});
afterAll(async () => {
  await db.terminate();
});

describe('WhatsApp identity and linkage against Firestore transactions', () => {
  it.each(
    ['customer_identity_changed', 'future_provider_event'].flatMap((systemType) =>
      ['none', 'expired', 'same-timestamp'].map((history) => ({ systemType, history })),
    ),
  )(
    '$systemType preserves the $history customer window, including redelivery',
    async ({ systemType, history }) => {
      await seedCliente();
      await integracaoCollection.docRef(db, {}, accountId).update({
        horario_funcionamento: [],
        mensagem_inatividade: 'Recebemos sua mensagem.',
      });
      const timestamp = Math.floor(Date.now() / 1000) * 1000;
      const previousClock =
        history === 'none' ? null : timestamp - (history === 'expired' ? 2 * 86400000 : 0);
      if (previousClock != null) {
        const resolved = await resolverContatoWhatsapp(db, contato({ timestamp: previousClock }));
        expect(resolved.kind).toBe('resolved');
        if (resolved.kind !== 'resolved') throw new Error('Fixture contact did not resolve.');
        await conversaCollection.docRef(db, {}, resolved.conversaId).update({
          estadoConversa: ESTADO_CONVERSA.atendimentoFinalizado,
        });
      }
      const value = {
        ...payload('wamid.system', contato({ timestamp })),
        messages: [
          {
            id: 'wamid.system',
            from: A,
            timestamp: String(timestamp / 1000),
            type: 'system',
            system: { type: systemType, body: 'Provider identity notice' },
          },
        ],
      };
      expect((await processMessagesField(db, value, deps)).kind).toBe('processed');
      expect((await processMessagesField(db, value, deps)).kind).toBe('processed');
      const chats = await conversaCollection.ref(db, {}).get();
      expect(chats.size).toBe(1);
      const chat = chats.docs[0]!;
      expect(chat.data()).toMatchObject({
        prazo_resposta: previousClock == null ? null : previousClock + 86400000,
        whatsappDestino: { ultimaMensagemEm: previousClock },
        ...(previousClock == null
          ? {}
          : {
              estadoConversa: ESTADO_CONVERSA.atendimentoFinalizado,
              ultima_modificacao: previousClock,
              ultimaModificacaoIntegracao: previousClock,
            }),
      });
      const messages = await mensagemCollection.ref(db, { conversaId: chat.id }).get();
      expect(messages.docs.filter((d) => d.id.startsWith('autoreply_'))).toHaveLength(0);
      expect(messages.docs.filter((d) => d.id.startsWith('evento_reaberto_'))).toHaveLength(0);
      expect(messages.docs.filter((d) => d.data().mid === 'wamid.system')).toHaveLength(1);
      expect(messages.docs.find((d) => d.data().mid === 'wamid.system')?.data().tipo).toBe(
        TIPO_MENSAGEM.evento,
      );

      // A real customer message still opens the window, reopens service and replies.
      expect(
        (
          await processMessagesField(
            db,
            payload('wamid.customer', contato({ timestamp: timestamp + 1000 })),
            deps,
          )
        ).kind,
      ).toBe('processed');
      expect((await chat.ref.get()).data()).toMatchObject({
        estadoConversa: ESTADO_CONVERSA.naoRespondido,
        prazo_resposta: timestamp + 1000 + 86400000,
        whatsappDestino: { ultimaMensagemEm: timestamp + 1000 },
      });
      expect(
        (await mensagemCollection.ref(db, { conversaId: chat.id }).get()).docs.filter((d) =>
          d.id.startsWith('autoreply_'),
        ),
      ).toHaveLength(1);
    },
  );

  it('two simultaneous messages and redelivery create one conversation and two messages', async () => {
    await seedCliente();
    const results = await Promise.all([
      processMessagesField(db, payload('wamid.first'), deps),
      processMessagesField(db, payload('wamid.second'), deps),
    ]);
    expect(results.map((r) => r.kind)).toEqual(['processed', 'processed']);
    expect((await processMessagesField(db, payload('wamid.first'), deps)).kind).toBe('processed');
    const chats = await conversaCollection.ref(db, {}).get();
    expect(chats.size).toBe(1);
    const messages = await mensagemCollection.ref(db, { conversaId: chats.docs[0]!.id }).get();
    expect(
      messages.docs.filter((d) => d.data().estadoEnvio === ESTADO_ENVIO.recebido),
    ).toHaveLength(2);
    expect((await whatsappConversaCollection.ref(db, {}).get()).size).toBe(1);
    expect((await whatsappMensagemCollection.ref(db, {}).get()).size).toBe(2);
    expect((await usuarioCollection.ref(db, {}).get()).empty).toBe(true);
  });

  it('a verified BSUID without phone resolves the existing client and preserves a null phone', async () => {
    await seedCliente('cliente-a', null);
    const c = contato({ telefone: null, bsuid: 'business-user-A' });
    const identityId = await seedIdentity('cliente-a', c, 'bsuid');
    expect((await processMessagesField(db, payload('wamid.bsuid', c), deps)).kind).toBe(
      'processed',
    );
    const chats = await conversaCollection.ref(db, {}).get();
    expect(chats.size).toBe(1);
    expect(chats.docs[0]!.data()).toMatchObject({
      clienteOuterRef: 'documents/clientes/cliente-a',
      whatsappDestino: { tipo: 'bsuid', valor: c.bsuid },
    });
    const message = await mensagemCollection
      .docRef(db, { conversaId: chats.docs[0]!.id }, mensagemDocId(accountId, 'wamid.bsuid'))
      .get();
    expect(message.data()?.whatsappIdentidadeId).toBe(identityId);
    expect((await clienteCollection.docRef(db, {}, 'cliente-a').get()).data()?.telefone).toBeNull();
    expect((await usuarioCollection.ref(db, {}).get()).empty).toBe(true);
  });

  it('a contact waiting in the manual queue keeps waiting and deduplicates the payload', async () => {
    const id = await park();
    // Even a matching cadastro does not pre-empt the operator's pending decision.
    await seedCliente();
    expect((await processMessagesField(db, payload('wamid.parked'), deps)).kind).toBe('parked');
    expect(
      (
        await processMessagesField(
          db,
          payload('wamid.later', contato({ timestamp: T + 1000 })),
          deps,
        )
      ).kind,
    ).toBe('parked');
    expect((await whatsappVinculoMensagemCollection.ref(db, { vinculoId: id }).get()).size).toBe(2);
    expect((await whatsappVinculoCollection.docRef(db, {}, id).get()).data()).toMatchObject({
      quantidadeMensagens: 2,
      motivo: 'Revisão manual.',
      estado: 'aguardando',
    });
    expect((await clienteCollection.ref(db, {}).get()).size).toBe(1);
    expect((await whatsappIdentidadeCollection.ref(db, {}).get()).empty).toBe(true);
    expect((await usuarioCollection.ref(db, {}).get()).empty).toBe(true);
    expect((await conversaCollection.ref(db, {}).get()).empty).toBe(true);
  });

  it('an unknown number creates one cliente and conversation, and says so in the chat', async () => {
    const c = contato({ nome: 'Maria Silva' });
    expect((await processMessagesField(db, payload('wamid.new', c), deps)).kind).toBe('processed');
    expect((await processMessagesField(db, payload('wamid.new', c), deps)).kind).toBe('processed');
    const clientes = await clienteCollection.ref(db, {}).get();
    expect(clientes.docs.map((d) => d.id)).toEqual([clienteAutomaticoWhatsappId(c)]);
    expect(clientes.docs[0]!.data()).toMatchObject({
      nome: 'Maria Silva',
      telefone: A,
      telefoneGerenciado: true,
      nomeBusca: 'maria silva',
    });
    const chats = await conversaCollection.ref(db, {}).get();
    expect(chats.size).toBe(1);
    expect(chats.docs[0]!.data()).toMatchObject({
      nome: 'Maria Silva',
      clienteOuterRef: 'documents/clientes/' + clienteAutomaticoWhatsappId(c),
      whatsappDestino: { tipo: 'telefone', valor: A },
    });
    const messages = await mensagemCollection.ref(db, { conversaId: chats.docs[0]!.id }).get();
    expect(messages.docs.map((d) => d.data().conteudo)).toContain(
      'Cliente criado automaticamente a partir do WhatsApp.',
    );
    expect(
      messages.docs.filter((d) => d.data().estadoEnvio === ESTADO_ENVIO.recebido),
    ).toHaveLength(1);
    expect(
      (
        await whatsappIdentidadeCollection
          .docRef(db, {}, identidadeWhatsappId(accountId, 'telefone', A))
          .get()
      ).data(),
    ).toMatchObject({ clienteId: clientes.docs[0]!.id, ativa: true, confirmadaManualmente: false });
    expect((await whatsappVinculoCollection.ref(db, {}).get()).empty).toBe(true);
    expect((await usuarioCollection.ref(db, {}).get()).empty).toBe(true);
  });

  it('two simultaneous first messages from an unknown number create exactly one cliente', async () => {
    const results = await Promise.all([
      processMessagesField(db, payload('wamid.first'), deps),
      processMessagesField(db, payload('wamid.second', contato({ timestamp: T + 1 })), deps),
    ]);
    expect(results.map((r) => r.kind)).toEqual(['processed', 'processed']);
    expect((await clienteCollection.ref(db, {}).get()).size).toBe(1);
    const chats = await conversaCollection.ref(db, {}).get();
    expect(chats.size).toBe(1);
    const messages = await mensagemCollection.ref(db, { conversaId: chats.docs[0]!.id }).get();
    expect(
      messages.docs.filter((d) => d.data().estadoEnvio === ESTADO_ENVIO.recebido),
    ).toHaveLength(2);
  });

  it('a one-character profile name becomes the phone until a real name arrives', async () => {
    await processMessagesField(db, payload('wamid.dot', contato({ nome: '.' })), deps);
    const [cliente] = (await clienteCollection.ref(db, {}).get()).docs;
    expect(cliente!.data().nome).toBe('+55 (11) 99999-8888');
    const [chat] = (await conversaCollection.ref(db, {}).get()).docs;
    expect(chat!.data().nome).toBe('+55 (11) 99999-8888');
    await processMessagesField(
      db,
      payload('wamid.real', contato({ nome: 'Maria', timestamp: T + 1000 })),
      deps,
    );
    expect((await cliente!.ref.get()).data()).toMatchObject({ nome: 'Maria', nomeBusca: 'maria' });
    expect((await chat!.ref.get()).data()?.nome).toBe('Maria');
    // A later placeholder never replaces the real name.
    await processMessagesField(
      db,
      payload('wamid.dot2', contato({ nome: '👍🏽', timestamp: T + 2000 })),
      deps,
    );
    expect((await cliente!.ref.get()).data()?.nome).toBe('Maria');
  });

  it('a recycled number never goes back to the auto-created cliente that left it', async () => {
    const first = contato();
    expect((await processMessagesField(db, payload('wamid.first', first), deps)).kind).toBe(
      'processed',
    );
    const autoId = clienteAutomaticoWhatsappId(first);
    if (!autoId) throw new Error('Fixture contact has no automatic id.');
    expect(
      (
        await aplicarTransicaoWhatsapp(
          db,
          { ...first, timestamp: T + 1000 },
          { type: 'user_changed_number', wa_id: B },
        )
      ).kind,
    ).toBe('resolved');
    const autoRef = clienteCollection.docRef(db, {}, autoId);
    expect((await autoRef.get()).data()?.telefone).toBe(B);
    const phoneA = whatsappIdentidadeCollection.docRef(
      db,
      {},
      identidadeWhatsappId(accountId, 'telefone', A),
    );
    const retired = (await phoneA.get()).data();
    expect(retired).toMatchObject({ clienteId: autoId, ativa: false });

    // Someone else now writes from A: its id still names A, but it is not theirs.
    expect(
      await resolverContatoWhatsapp(db, contato({ nome: 'Pessoa nova', timestamp: T + 2000 })),
    ).toEqual({
      kind: 'pending',
      motivo: 'Este número já pertenceu a outro cliente, que mudou de número. Confirme o cliente.',
    });
    expect((await phoneA.get()).data()).toEqual(retired);
    expect((await autoRef.get()).data()?.telefone).toBe(B);
    expect((await clienteCollection.ref(db, {}).get()).size).toBe(1);
  });

  it("a late message from before a number changed owner is never the new owner's", async () => {
    await seedCliente();
    const alice = contato({ nome: 'Alice' });
    await seedIdentity('cliente-a', alice, 'telefone');
    expect((await resolverContatoWhatsapp(db, alice)).kind).toBe('resolved');
    expect(
      (
        await aplicarTransicaoWhatsapp(
          db,
          { ...alice, timestamp: T + 1000 },
          { type: 'user_changed_number', wa_id: B },
        )
      ).kind,
    ).toBe('resolved');
    // Someone else now writes from A: a cliente is created and A is handed to it.
    const bob = await resolverContatoWhatsapp(db, contato({ nome: 'Bob', timestamp: T + 2000 }));
    expect(bob).toMatchObject({ kind: 'resolved', clienteId: clienteAutomaticoWhatsappId(alice) });
    if (bob.kind !== 'resolved') throw new Error('unreachable');
    const phoneA = whatsappIdentidadeCollection.docRef(
      db,
      {},
      identidadeWhatsappId(accountId, 'telefone', A),
    );
    const handed = (await phoneA.get()).data();
    expect(handed).toMatchObject({
      clienteId: bob.clienteId,
      ativa: true,
      ultimaTransicaoEm: T + 1000,
      sucessoraId: null,
      vinculadaDesde: T + 2000,
    });
    const bobMessages = (await mensagemCollection.ref(db, { conversaId: bob.conversaId }).get())
      .size;

    // Alice's messages from before her change arrive late (a retry, a sweep re-drive).
    for (const timestamp of [T + 500, T + 1000])
      expect(await resolverContatoWhatsapp(db, contato({ nome: 'Alice', timestamp }))).toEqual({
        kind: 'pending',
        motivo: 'Mensagem anterior à troca de dono deste número. Confirme o cliente.',
      });
    expect((await phoneA.get()).data()).toEqual(handed);
    expect((await mensagemCollection.ref(db, { conversaId: bob.conversaId }).get()).size).toBe(
      bobMessages,
    );
    // The new owner's own messages keep routing to him.
    expect(
      await resolverContatoWhatsapp(db, contato({ nome: 'Bob', timestamp: T + 3000 })),
    ).toMatchObject({ kind: 'resolved', clienteId: bob.clienteId });
  });

  it("a cadastro edit that moves a number keeps a late earlier message out of the new owner's chat", async () => {
    await seedCliente();
    expect(await resolverContatoWhatsapp(db, contato({ nome: 'Alice' }))).toMatchObject({
      kind: 'resolved',
      clienteId: 'cliente-a',
    });
    // No provider event: the operators simply move A from Alice to Bob.
    await clienteCollection
      .docRef(db, {}, 'cliente-a')
      .update({ telefone: '5511912345678', telefonesAdicionais: [A] });
    await seedCliente('cliente-b', A);
    const moving = contato({ nome: 'Bob', timestamp: T + 2000 });
    const bob = await resolverContatoWhatsapp(db, moving);
    expect(bob).toMatchObject({ kind: 'resolved', clienteId: 'cliente-b' });
    const phoneA = whatsappIdentidadeCollection.docRef(
      db,
      {},
      identidadeWhatsappId(accountId, 'telefone', A),
    );
    const moved = (await phoneA.get()).data();
    expect(moved).toMatchObject({ clienteId: 'cliente-b', vinculadaDesde: T + 2000 });

    // Sent before the move, delivered after it: whose it is cannot be established.
    expect(
      await resolverContatoWhatsapp(db, contato({ nome: 'Alice', timestamp: T + 1000 })),
    ).toEqual({
      kind: 'pending',
      motivo: 'Mensagem anterior à troca de dono deste número. Confirme o cliente.',
    });
    // A redelivery of the message that moved the number, and later ones, stay Bob's.
    for (const c of [moving, contato({ nome: 'Bob', timestamp: T + 3000 })])
      expect(await resolverContatoWhatsapp(db, c)).toMatchObject({
        kind: 'resolved',
        clienteId: 'cliente-b',
      });
    expect((await phoneA.get()).data()).toEqual(moved);
  });

  it("a delayed number change from before the number moved never rewrites the new owner's cadastro", async () => {
    await seedCliente();
    expect((await resolverContatoWhatsapp(db, contato({ nome: 'Alice' }))).kind).toBe('resolved');
    await clienteCollection
      .docRef(db, {}, 'cliente-a')
      .update({ telefone: '5511912345678', telefonesAdicionais: [A] });
    await seedCliente('cliente-b', A);
    const bob = await resolverContatoWhatsapp(db, contato({ nome: 'Bob', timestamp: T + 2000 }));
    expect(bob).toMatchObject({ kind: 'resolved', clienteId: 'cliente-b' });
    const phoneA = whatsappIdentidadeCollection.docRef(
      db,
      {},
      identidadeWhatsappId(accountId, 'telefone', A),
    );
    const moved = (await phoneA.get()).data();
    expect(moved).toMatchObject({ clienteId: 'cliente-b', vinculadaDesde: T + 2000 });
    const C = '5511977776666';
    const phoneC = whatsappIdentidadeCollection.docRef(
      db,
      {},
      identidadeWhatsappId(accountId, 'telefone', C),
    );

    // Alice changed number BEFORE A moved; the event is only delivered now.
    expect(
      await aplicarTransicaoWhatsapp(
        db,
        { ...contato({ nome: 'Alice' }), timestamp: T + 1000 },
        { type: 'user_changed_number', wa_id: C },
      ),
    ).toEqual({
      kind: 'pending',
      motivo: 'Troca de número anterior à troca de dono deste número. Revise o contato.',
    });
    expect((await clienteCollection.docRef(db, {}, 'cliente-b').get()).data()?.telefone).toBe(A);
    expect((await phoneA.get()).data()).toEqual(moved);
    expect((await phoneC.get()).exists).toBe(false);

    // Bob's own number change, after the move, still applies.
    expect(
      await aplicarTransicaoWhatsapp(
        db,
        { ...contato({ nome: 'Bob' }), timestamp: T + 3000 },
        { type: 'user_changed_number', wa_id: C },
      ),
    ).toMatchObject({ kind: 'resolved', clienteId: 'cliente-b' });
    expect((await clienteCollection.docRef(db, {}, 'cliente-b').get()).data()?.telefone).toBe(C);
    expect((await phoneC.get()).data()).toMatchObject({ clienteId: 'cliente-b', ativa: true });
  });

  it('a number change completes for a cliente stored with the 9th digit its wa_id lacks', async () => {
    const eightDigits = contato({ telefone: '551187654321' });
    expect((await processMessagesField(db, payload('wamid.eight', eightDigits), deps)).kind).toBe(
      'processed',
    );
    const autoId = clienteAutomaticoWhatsappId(eightDigits);
    if (!autoId) throw new Error('Fixture contact has no automatic id.');
    const clienteRef = clienteCollection.docRef(db, {}, autoId);
    expect((await clienteRef.get()).data()?.telefone).toBe('5511987654321');
    expect(
      await aplicarTransicaoWhatsapp(
        db,
        { ...eightDigits, timestamp: T + 1000 },
        { type: 'user_changed_number', wa_id: B },
      ),
    ).toMatchObject({ kind: 'resolved', clienteId: autoId });
    expect((await clienteRef.get()).data()).toMatchObject({
      telefone: B,
      telefonesAdicionais: ['5511987654321'],
    });
    expect(
      (
        await whatsappIdentidadeCollection
          .docRef(db, {}, identidadeWhatsappId(accountId, 'telefone', '551187654321'))
          .get()
      ).data(),
    ).toMatchObject({ clienteId: autoId, ativa: false });
  });

  it('a number change still stops when the cadastro moved to a different number', async () => {
    await seedCliente('cliente-a', '5511912345678');
    await seedIdentity('cliente-a', contato(), 'telefone');
    expect(
      await aplicarTransicaoWhatsapp(
        db,
        { ...contato(), timestamp: T + 1000 },
        { type: 'user_changed_number', wa_id: B },
      ),
    ).toEqual({
      kind: 'pending',
      motivo: 'O telefone atual mudou desde a identificação do telefone anterior.',
    });
    expect((await clienteCollection.docRef(db, {}, 'cliente-a').get()).data()?.telefone).toBe(
      '5511912345678',
    );
  });

  describe('a number change that names a BSUID we never stored', () => {
    // Meta's live `user_changed_number` names the BSUID the contact had, while the
    // cutover seeded phone identities only. `processInboundMessage` hands the
    // transition that old BSUID and the number the contact changed FROM.
    const identity = (escopo: string, tipo: 'telefone' | 'bsuid', valor: string) =>
      whatsappIdentidadeCollection.docRef(db, {}, identidadeWhatsappId(escopo, tipo, valor));
    const event = (patch: Partial<ContatoWhatsapp> = {}) =>
      contato({ nome: 'Alice', bsuid: 'business-user-A', timestamp: T + 1000, ...patch });

    it('falls back to the phone identity and keeps the customer on one cliente', async () => {
      await seedCliente();
      const migrated = contato({ nome: 'Alice' });
      await seedIdentity('cliente-a', migrated, 'telefone');
      const first = await resolverContatoWhatsapp(db, migrated);
      if (first.kind !== 'resolved') throw new Error('Fixture contact did not resolve.');

      expect(
        await aplicarTransicaoWhatsapp(db, event(), {
          type: 'user_changed_number',
          previous_user_id: 'business-user-A',
          user_id: 'business-user-B',
          wa_id: B,
        }),
      ).toMatchObject({ kind: 'resolved', clienteId: 'cliente-a', conversaId: first.conversaId });
      expect((await clienteCollection.docRef(db, {}, 'cliente-a').get()).data()).toMatchObject({
        telefone: B,
        telefonesAdicionais: [A],
      });
      expect((await identity(accountId, 'telefone', A).get()).data()).toMatchObject({
        clienteId: 'cliente-a',
        ativa: false,
        ultimaTransicaoEm: T + 1000,
      });
      for (const ref of [
        identity(accountId, 'telefone', B),
        identity(portfolio, 'bsuid', 'business-user-B'),
      ])
        expect((await ref.get()).data()).toMatchObject({ clienteId: 'cliente-a', ativa: true });

      // The customer's next message, from the new number, is the same cliente's.
      expect(
        await resolverContatoWhatsapp(
          db,
          contato({ nome: 'Alice', bsuid: 'business-user-B', telefone: B, timestamp: T + 2000 }),
        ),
      ).toMatchObject({ kind: 'resolved', clienteId: 'cliente-a', conversaId: first.conversaId });
      expect((await clienteCollection.ref(db, {}).get()).size).toBe(1);
      expect((await conversaCollection.ref(db, {}).get()).size).toBe(1);
    });

    it('still waits for an operator when the contact is unknown by both', async () => {
      expect(
        await aplicarTransicaoWhatsapp(db, event(), {
          type: 'user_changed_number',
          previous_user_id: 'business-user-A',
          user_id: 'business-user-B',
          wa_id: B,
        }),
      ).toEqual({ kind: 'pending', motivo: 'Identidade anterior não vinculada.' });
      expect((await whatsappIdentidadeCollection.ref(db, {}).get()).empty).toBe(true);
      expect((await clienteCollection.ref(db, {}).get()).empty).toBe(true);
    });

    it('never retires the phone for a BSUID rotation, which keeps its number', async () => {
      await seedCliente();
      const migrated = contato({ nome: 'Alice' });
      await seedIdentity('cliente-a', migrated, 'telefone');
      await resolverContatoWhatsapp(db, migrated);
      const phone = (await identity(accountId, 'telefone', A).get()).data();

      expect(
        await aplicarTransicaoWhatsapp(db, event(), {
          type: 'user_changed_user_id',
          previous_user_id: 'business-user-A',
          user_id: 'business-user-B',
        }),
      ).toEqual({ kind: 'pending', motivo: 'Identidade anterior não vinculada.' });
      expect((await identity(accountId, 'telefone', A).get()).data()).toEqual(phone);
      expect((await clienteCollection.docRef(db, {}, 'cliente-a').get()).data()?.telefone).toBe(A);
    });
  });

  it('an old 9th-digit-less wa_id finds the cliente registered with the 9', async () => {
    await seedCliente('cliente-a', '5511987654321');
    const resolved = await resolverContatoWhatsapp(db, contato({ telefone: '551187654321' }));
    expect(resolved).toMatchObject({ kind: 'resolved', clienteId: 'cliente-a' });
    expect((await clienteCollection.ref(db, {}).get()).size).toBe(1);
  });

  it('several clientes with the number: migration rule 6 picks one and the chat says so', async () => {
    const seed = (id: string, extra: Record<string, unknown>) =>
      clienteCollection
        .docRef(db, {}, id)
        .create(clienteCollection.parse({ nome: id, telefone: A, ...extra }));
    await seed('cliente-novo', { timestamp: T });
    await seed('cliente-cpf', { cpf_cnpj: '52998224725', timestamp: T - 5000 });
    await seed('cliente-velho', { timestamp: T - 9000 });
    const resolved = await resolverContatoWhatsapp(db, contato());
    expect(resolved).toMatchObject({ kind: 'resolved', clienteId: 'cliente-cpf' });
    if (resolved.kind !== 'resolved') throw new Error('unreachable');
    const messages = await mensagemCollection.ref(db, { conversaId: resolved.conversaId }).get();
    expect(messages.docs.map((d) => d.data().conteudo)).toContain(
      'Telefone encontrado em 3 cadastros; conversa vinculada automaticamente a cliente-cpf.',
    );
    expect((await clienteCollection.ref(db, {}).get()).size).toBe(3);
  });

  it('without a portfolio the phone identifies a contact that also carries a BSUID', async () => {
    await integracaoCollection.docRef(db, {}, accountId).update({ portfolioId: null });
    await seedCliente();
    const c = contato({ portfolioId: null, bsuid: 'business-user-A' });
    expect(await resolverContatoWhatsapp(db, c)).toMatchObject({
      kind: 'resolved',
      clienteId: 'cliente-a',
      destino: { tipo: 'telefone', valor: A },
    });
    const identities = await whatsappIdentidadeCollection.ref(db, {}).get();
    expect(identities.docs.map((d) => d.data().tipo)).toEqual(['telefone']);
  });

  // Regression coverage for #1629. Keep the real contention and assertions below: under
  // Firestore Emulator 1.22.0, lock contention is normally surfaced as retryable ABORTED.
  // Do not mask a non-retryable "Transaction is invalid or closed" with a test retry.
  it('two simultaneous create confirmations with the same request reserve one client and conversation', async () => {
    const id = await park();
    const choice = confirmarVinculoSchema.parse({
      requestId: 'request-create',
      revision: 0,
      choice: { kind: 'create', cliente: { nome: 'Cadastro confirmado', telefone: A } },
    });
    const [first, second] = await Promise.all([
      confirmarVinculoWhatsapp(db, id, choice, 'operator-a'),
      confirmarVinculoWhatsapp(db, id, choice, 'operator-b'),
    ]);
    expect(first).toEqual(second);
    expect((await clienteCollection.ref(db, {}).get()).size).toBe(1);
    expect((await conversaCollection.ref(db, {}).get()).size).toBe(1);
    expect((await whatsappVinculoCollection.docRef(db, {}, id).get()).data()?.revision).toBe(1);
  });

  it('two operators choosing the same existing client converge even with different requests', async () => {
    const id = await park();
    await seedCliente();
    const [first, second] = await Promise.all([
      confirmarVinculoWhatsapp(db, id, existingChoice('cliente-a', 'request-a'), 'operator-a'),
      confirmarVinculoWhatsapp(db, id, existingChoice('cliente-a', 'request-b'), 'operator-b'),
    ]);
    expect(first).toEqual(second);
    expect((await clienteCollection.ref(db, {}).get()).size).toBe(1);
    expect((await conversaCollection.ref(db, {}).get()).size).toBe(1);
  });

  it('simultaneous different choices expose the winning binding as a conflict', async () => {
    const id = await park();
    await seedCliente('cliente-a');
    await seedCliente('cliente-b', B);
    const results = await Promise.allSettled([
      confirmarVinculoWhatsapp(db, id, existingChoice('cliente-a', 'request-a'), 'operator-a'),
      confirmarVinculoWhatsapp(db, id, existingChoice('cliente-b', 'request-b'), 'operator-b'),
    ]);
    const winner = results.find((r) => r.status === 'fulfilled');
    const loser = results.find((r) => r.status === 'rejected');
    expect(winner?.status).toBe('fulfilled');
    expect(loser?.status).toBe('rejected');
    if (winner?.status !== 'fulfilled' || loser?.status !== 'rejected')
      throw new Error('Expected one winner and one loser.');
    expect(loser.reason).toBeInstanceOf(WhatsappVinculoConflitoError);
    expect(loser.reason).toMatchObject({
      clienteId: winner.value.clienteId,
      conversaId: winner.value.conversaId,
    });
    expect((await conversaCollection.ref(db, {}).get()).size).toBe(1);
  });

  // This is the second #1629 contention shape. Both attempts must derive their result from
  // current transaction snapshots while converging on the canonical conversation.
  it('two verified phones share one client conversation without changing its principal phone', async () => {
    await seedCliente();
    await seedIdentity('cliente-a', contato(), 'telefone');
    await seedIdentity('cliente-a', contato({ telefone: B }), 'telefone');
    const [first, second] = await Promise.all([
      resolverContatoWhatsapp(db, contato()),
      resolverContatoWhatsapp(db, contato({ telefone: B, timestamp: T + 1000 })),
    ]);
    expect(first.kind).toBe('resolved');
    expect(second.kind).toBe('resolved');
    const chats = await conversaCollection.ref(db, {}).get();
    expect(chats.size).toBe(1);
    expect(chats.docs[0]!.data().whatsappDestino).toMatchObject({
      valor: B,
      ultimaMensagemEm: T + 1000,
    });
    expect((await clienteCollection.docRef(db, {}, 'cliente-a').get()).data()?.telefone).toBe(A);
  });

  it('an old number stays with its cliente after a phone edit, unless another cliente takes it', async () => {
    await seedCliente();
    const first = await resolverContatoWhatsapp(db, contato());
    if (first.kind !== 'resolved') throw new Error('Fixture contact did not resolve.');
    await clienteCollection
      .docRef(db, {}, 'cliente-a')
      .update({ telefone: B, telefonesAdicionais: [A] });
    const claimRef = whatsappIdentidadeCollection.docRef(
      db,
      {},
      identidadeWhatsappId(accountId, 'telefone', A),
    );
    expect(await resolverContatoWhatsapp(db, contato({ timestamp: T + 1000 }))).toMatchObject({
      kind: 'resolved',
      clienteId: 'cliente-a',
      conversaId: first.conversaId,
    });
    // The inbound message re-proves the number for the outbound guard.
    expect((await claimRef.get()).data()).toMatchObject({
      clienteId: 'cliente-a',
      telefoneClienteNoVinculo: B,
    });

    await seedCliente('cliente-b', A);
    const moved = await resolverContatoWhatsapp(db, contato({ timestamp: T + 2000 }));
    expect(moved).toMatchObject({ kind: 'resolved', clienteId: 'cliente-b' });
    if (moved.kind !== 'resolved') throw new Error('unreachable');
    expect(moved.conversaId).not.toBe(first.conversaId);
    expect((await claimRef.get()).data()).toMatchObject({
      clienteId: 'cliente-b',
      ativa: true,
      confirmadaManualmente: false,
      telefoneClienteNoVinculo: A,
    });
    const events = await mensagemCollection.ref(db, { conversaId: moved.conversaId }).get();
    expect(events.docs.map((d) => d.data().conteudo)).toContain(
      'Este número está no cadastro de cliente-b; conversa vinculada automaticamente.',
    );
    expect((await clienteCollection.docRef(db, {}, 'cliente-a').get()).data()?.telefone).toBe(B);
  });

  it('a manually confirmed number never moves to another cliente on its own', async () => {
    await seedCliente('cliente-a', B);
    await seedCliente('cliente-b', A);
    const id = await seedIdentity('cliente-a', contato(), 'telefone');
    await whatsappIdentidadeCollection
      .docRef(db, {}, id)
      .update({ confirmadaManualmente: true, telefoneClienteNoVinculo: B });
    expect(await resolverContatoWhatsapp(db, contato())).toMatchObject({
      kind: 'resolved',
      clienteId: 'cliente-a',
    });
    expect((await whatsappIdentidadeCollection.docRef(db, {}, id).get()).data()).toMatchObject({
      clienteId: 'cliente-a',
      confirmadaManualmente: true,
    });
  });

  it('replay recovers each retained message once and can resume after completion', async () => {
    const id = await park();
    await seedCliente();
    const link = await confirmarVinculoWhatsapp(
      db,
      id,
      existingChoice('cliente-a', 'link'),
      'operator',
    );
    const redrive = vi.fn(async (_id: string) => undefined);
    expect((await replayVinculoWhatsapp(db, id, deps, redrive)).kind).toBe('processed');
    expect((await replayVinculoWhatsapp(db, id, deps, redrive)).kind).toBe('processed');
    const stored = await whatsappVinculoMensagemCollection.ref(db, { vinculoId: id }).get();
    expect(stored.docs.map((d) => d.data().processada)).toEqual([true]);
    // Processed ⇒ the retained copy is redundant, so the same write starts its
    // TTL clock — as a real Timestamp, since the policy ignores a numeric epoch.
    const expiraEm = stored.docs[0]!.get('expiraEm');
    expect(expiraEm).toBeInstanceOf(Timestamp);
    const diasAteExpirar = ((expiraEm as Timestamp).toMillis() - Date.now()) / 86_400_000;
    expect(diasAteExpirar).toBeGreaterThan(RETENCAO_VINCULO_WHATSAPP_DIAS - 1);
    expect(diasAteExpirar).toBeLessThanOrEqual(RETENCAO_VINCULO_WHATSAPP_DIAS);
    expect((await whatsappVinculoCollection.docRef(db, {}, id).get()).data()?.estado).toBe(
      'resolvido',
    );
    const messages = await mensagemCollection.ref(db, { conversaId: link.conversaId }).get();
    expect(messages.docs.filter((d) => d.data().mid === 'wamid.parked')).toHaveLength(1);
    expect(redrive).not.toHaveBeenCalled();
  });

  it('manual linkage of an ambiguous telephone allows retained-message replay for the chosen client', async () => {
    await seedCliente('cliente-a');
    await seedCliente('cliente-b');
    const id = await park();
    const linked = await confirmarVinculoWhatsapp(
      db,
      id,
      existingChoice('cliente-b', 'manual-choice'),
      'operator',
    );
    expect((await replayVinculoWhatsapp(db, id, deps, async () => undefined)).kind).toBe(
      'processed',
    );
    expect((await whatsappVinculoCollection.docRef(db, {}, id).get()).data()?.estado).toBe(
      'resolvido',
    );
    const stored = await mensagemCollection
      .docRef(db, { conversaId: linked.conversaId }, mensagemDocId(accountId, 'wamid.parked'))
      .get();
    expect(stored.data()?.clienteMensagemOuterRef).toBe('documents/clientes/cliente-b');
    expect((await conversaCollection.ref(db, {}).get()).size).toBe(1);
  });

  it('a replay interruption after writing history resumes without duplicate messages', async () => {
    const id = await park(contato(), 'original-notification');
    await seedCliente();
    const linked = await confirmarVinculoWhatsapp(
      db,
      id,
      existingChoice('cliente-a', 'link'),
      'operator',
    );
    const redrive = vi
      .fn(async (_id: string) => undefined)
      .mockRejectedValueOnce(new Error('simulated source-redrive interruption'));
    await expect(replayVinculoWhatsapp(db, id, deps, redrive)).rejects.toThrow(
      'simulated source-redrive interruption',
    );
    const pending = await whatsappVinculoMensagemCollection.ref(db, { vinculoId: id }).get();
    expect(pending.docs[0]!.data().processada).toBe(false);
    // Not processed ⇒ still the ONLY copy of the message: it must never expire.
    expect(pending.docs[0]!.get('expiraEm')).toBeUndefined();
    expect((await replayVinculoWhatsapp(db, id, deps, redrive)).kind).toBe('processed');
    const messages = await mensagemCollection.ref(db, { conversaId: linked.conversaId }).get();
    expect(messages.docs.filter((d) => d.data().mid === 'wamid.parked')).toHaveLength(1);
    expect(redrive).toHaveBeenCalledTimes(2);
    expect(redrive).toHaveBeenLastCalledWith('original-notification');
  });

  it('a BSUID rotation without wa_id preserves the current telephone and its history', async () => {
    await seedCliente();
    await clienteCollection.docRef(db, {}, 'cliente-a').update({ telefonesAdicionais: [B] });
    const original = contato({ bsuid: 'business-user-A', telefone: null });
    await seedIdentity('cliente-a', original, 'bsuid');
    await resolverContatoWhatsapp(db, original);
    const system = {
      type: 'user_changed_user_id',
      previous_user_id: original.bsuid!,
      user_id: 'business-user-B',
    };
    expect(
      (await aplicarTransicaoWhatsapp(db, { ...original, timestamp: T + 1000 }, system)).kind,
    ).toBe('resolved');
    expect((await clienteCollection.docRef(db, {}, 'cliente-a').get()).data()).toMatchObject({
      telefone: A,
      telefonesAdicionais: [B],
    });
    const chats = await conversaCollection.ref(db, {}).get();
    expect(chats.docs[0]!.data()).toMatchObject({
      prazo_resposta: null,
      whatsappDestino: {
        valor: 'business-user-B',
        ultimaMensagemEm: null,
        ultimaIdentificacaoEm: T + 1000,
      },
    });
  });

  it('a parked system-only transition replays after manual linkage without opening a reply window', async () => {
    await seedCliente();
    const original = contato({ bsuid: 'business-user-A', telefone: null });
    const value = payload('wamid.system-only', original);
    const systemOnly = {
      ...value,
      messages: [
        {
          id: 'wamid.system-only',
          from_user_id: original.bsuid,
          type: 'system',
          timestamp: String(T / 1000),
          system: {
            type: 'user_changed_user_id',
            previous_user_id: original.bsuid,
            user_id: 'business-user-B',
            body: 'Identity changed',
          },
        },
      ],
    };
    expect((await processMessagesField(db, systemOnly, deps)).kind).toBe('parked');
    const id = vinculoWhatsappId(original);
    expect(
      (await whatsappVinculoCollection.docRef(db, {}, id).get()).data()?.ultimaMensagemClienteEm,
    ).toBeNull();
    const linked = await confirmarVinculoWhatsapp(
      db,
      id,
      existingChoice('cliente-a', 'system-link'),
      'operator',
    );
    expect((await replayVinculoWhatsapp(db, id, deps, async () => undefined)).kind).toBe(
      'processed',
    );
    expect((await conversaCollection.docRef(db, {}, linked.conversaId).get()).data()).toMatchObject(
      {
        prazo_resposta: null,
        whatsappDestino: {
          valor: 'business-user-B',
          ultimaMensagemEm: null,
          ultimaIdentificacaoEm: T,
        },
      },
    );
    expect((await clienteCollection.docRef(db, {}, 'cliente-a').get()).data()?.telefone).toBe(A);
  });

  it('stale transitions and old-BSUID replay preserve the current destination and phone', async () => {
    await seedCliente();
    const original = contato({ bsuid: 'business-user-A' });
    const oldIdentity = await seedIdentity('cliente-a', original, 'bsuid');
    expect((await resolverContatoWhatsapp(db, original)).kind).toBe('resolved');
    const system = {
      type: 'user_changed_user_id',
      previous_user_id: original.bsuid!,
      user_id: 'business-user-B',
      wa_id: B,
    };
    const fresh = await aplicarTransicaoWhatsapp(db, { ...original, timestamp: T + 2000 }, system);
    expect(fresh.kind).toBe('resolved');
    const claim = await whatsappConversaCollection
      .docRef(db, {}, conversaWhatsappKey(accountId, 'cliente-a'))
      .get();
    const chatRef = conversaCollection.docRef(db, {}, String(claim.data()?.conversaId));
    const before = (await chatRef.get()).data()?.whatsappDestino;
    expect(
      (await aplicarTransicaoWhatsapp(db, { ...original, timestamp: T + 1000 }, system)).kind,
    ).toBe('resolved');
    const oldMessage = contato({ telefone: null, bsuid: original.bsuid, timestamp: T - 1000 });
    expect((await processMessagesField(db, payload('wamid.old', oldMessage), deps)).kind).toBe(
      'processed',
    );
    expect((await chatRef.get()).data()?.whatsappDestino).toEqual(before);
    expect((await clienteCollection.docRef(db, {}, 'cliente-a').get()).data()).toMatchObject({
      telefone: B,
      telefonesAdicionais: [A],
    });
    const message = await mensagemCollection
      .docRef(db, { conversaId: chatRef.id }, mensagemDocId(accountId, 'wamid.old'))
      .get();
    expect(message.data()?.whatsappIdentidadeId).toBe(oldIdentity);
    expect((await conversaCollection.ref(db, {}).get()).size).toBe(1);
  });

  it('a delayed transition from a retired predecessor cannot reactivate an intermediate BSUID', async () => {
    await seedCliente('cliente-a', null);
    const original = contato({ bsuid: 'business-user-A', telefone: null });
    await seedIdentity('cliente-a', original, 'bsuid');
    await resolverContatoWhatsapp(db, original);
    const first = {
      type: 'user_changed_user_id',
      previous_user_id: 'business-user-A',
      user_id: 'business-user-B',
    };
    expect(
      (await aplicarTransicaoWhatsapp(db, { ...original, timestamp: T + 1000 }, first)).kind,
    ).toBe('resolved');
    const second = {
      type: 'user_changed_user_id',
      previous_user_id: 'business-user-B',
      user_id: 'business-user-C',
    };
    expect(
      (
        await aplicarTransicaoWhatsapp(
          db,
          { ...original, bsuid: 'business-user-B', timestamp: T + 3000 },
          second,
        )
      ).kind,
    ).toBe('resolved');
    const intermediateRef = whatsappIdentidadeCollection.docRef(
      db,
      {},
      identidadeWhatsappId(portfolio, 'bsuid', 'business-user-B'),
    );
    const before = (await intermediateRef.get()).data();
    expect(before?.ativa).toBe(false);
    await aplicarTransicaoWhatsapp(db, { ...original, timestamp: T + 2000 }, first);
    expect((await intermediateRef.get()).data()).toEqual(before);
    const active = await whatsappIdentidadeCollection.ref(db, {}).where('ativa', '==', true).get();
    expect(active.docs.map((d) => d.data().valor)).toEqual(['business-user-C']);
  });
  it('a retired BSUID can append history without claiming an unseen telephone', async () => {
    await seedCliente('cliente-a', null);
    const original = contato({ bsuid: 'business-user-A', telefone: null });
    await seedIdentity('cliente-a', original, 'bsuid');
    const initial = await resolverContatoWhatsapp(db, original);
    expect(initial.kind).toBe('resolved');
    await aplicarTransicaoWhatsapp(
      db,
      { ...original, timestamp: T + 3000 },
      {
        type: 'user_changed_user_id',
        previous_user_id: 'business-user-A',
        user_id: 'business-user-B',
      },
    );
    const retiredMessage = contato({
      bsuid: 'business-user-A',
      telefone: A,
      timestamp: T + 1000,
    });
    expect(
      (await processMessagesField(db, payload('wamid.retired-unseen-phone', retiredMessage), deps))
        .kind,
    ).toBe('processed');
    expect(
      (
        await whatsappIdentidadeCollection
          .docRef(db, {}, identidadeWhatsappId(accountId, 'telefone', A))
          .get()
      ).exists,
    ).toBe(false);
    const chat = (await conversaCollection.ref(db, {}).get()).docs[0]!;
    expect(chat.data().whatsappDestino?.valor).toBe('business-user-B');
    expect(
      (
        await mensagemCollection
          .docRef(
            db,
            { conversaId: chat.id },
            mensagemDocId(accountId, 'wamid.retired-unseen-phone'),
          )
          .get()
      ).data()?.clienteMensagemOuterRef,
    ).toBe('documents/clientes/cliente-a');
    // The phone alone was never this cliente's: as an unknown number it gets its own.
    const phoneOnly = await resolverContatoWhatsapp(
      db,
      contato({ telefone: A, timestamp: T + 4000 }),
    );
    expect(phoneOnly).toMatchObject({
      kind: 'resolved',
      clienteId: clienteAutomaticoWhatsappId(contato({ telefone: A })),
    });
  });

  it('an active alternative predecessor cannot rewind a target retired by a later transition', async () => {
    await seedCliente('cliente-a', null);
    const original = contato({ bsuid: 'business-user-A', telefone: null });
    await seedIdentity('cliente-a', original, 'bsuid');
    await resolverContatoWhatsapp(db, original);
    const alternative = contato({ bsuid: 'business-user-B', telefone: null });
    await seedIdentity('cliente-a', alternative, 'bsuid');
    expect(
      (
        await aplicarTransicaoWhatsapp(
          db,
          { ...alternative, timestamp: T + 3000 },
          {
            type: 'user_changed_user_id',
            previous_user_id: 'business-user-B',
            user_id: 'business-user-C',
          },
        )
      ).kind,
    ).toBe('resolved');
    const targetRef = whatsappIdentidadeCollection.docRef(
      db,
      {},
      identidadeWhatsappId(portfolio, 'bsuid', 'business-user-B'),
    );
    const before = (await targetRef.get()).data();
    const beforeChat = (await conversaCollection.ref(db, {}).get()).docs[0]!.data();
    expect(
      (
        await aplicarTransicaoWhatsapp(
          db,
          { ...original, timestamp: T + 2000 },
          {
            type: 'user_changed_user_id',
            previous_user_id: 'business-user-A',
            user_id: 'business-user-B',
          },
        )
      ).kind,
    ).toBe('pending');
    expect((await targetRef.get()).data()).toEqual(before);
    expect((await conversaCollection.ref(db, {}).get()).docs[0]!.data()).toEqual(beforeChat);
    expect(
      (
        await whatsappIdentidadeCollection
          .docRef(db, {}, identidadeWhatsappId(portfolio, 'bsuid', 'business-user-A'))
          .get()
      ).data()?.ativa,
    ).toBe(true);
  });
  it('a reviewed BSUID conflict preserves both owners and ignores only the reviewed telephone', async () => {
    await seedCliente('cliente-a', null);
    await seedCliente('cliente-b', A);
    const original = contato({ bsuid: 'business-user-A', telefone: A });
    const bsuidId = await seedIdentity('cliente-a', original, 'bsuid');
    const phoneId = await seedIdentity('cliente-b', original, 'telefone');
    const phoneRef = whatsappIdentidadeCollection.docRef(db, {}, phoneId);
    const phoneBefore = (await phoneRef.get()).data();
    const id = await park(original);
    const linked = await confirmarVinculoWhatsapp(
      db,
      id,
      existingChoice('cliente-a', 'confirm-bsuid-owner'),
      'operator',
    );
    expect((await replayVinculoWhatsapp(db, id, deps, async () => undefined)).kind).toBe(
      'processed',
    );
    const message = await mensagemCollection
      .docRef(db, { conversaId: linked.conversaId }, mensagemDocId(accountId, 'wamid.parked'))
      .get();
    expect(message.data()?.clienteMensagemOuterRef).toBe('documents/clientes/cliente-a');
    expect((await phoneRef.get()).data()).toEqual(phoneBefore);
    expect((await whatsappIdentidadeCollection.docRef(db, {}, bsuidId).get()).data()).toMatchObject(
      {
        clienteId: 'cliente-a',
        ativa: true,
        confirmadaManualmente: true,
        aliasesTelefoneIgnorados: [phoneId],
      },
    );
    const phoneOnly = await resolverContatoWhatsapp(db, contato({ timestamp: T + 1000 }));
    expect(phoneOnly).toMatchObject({ kind: 'resolved', clienteId: 'cliente-b' });
    expect((await phoneRef.get()).data()).toEqual(phoneBefore);

    // A verified identity-only rotation preserves the explicit telephone exception.
    expect(
      (
        await aplicarTransicaoWhatsapp(
          db,
          { ...original, telefone: null, timestamp: T + 2000 },
          {
            type: 'user_changed_user_id',
            previous_user_id: 'business-user-A',
            user_id: 'business-user-D',
          },
        )
      ).kind,
    ).toBe('resolved');
    const rotated = contato({ bsuid: 'business-user-D', telefone: A, timestamp: T + 3000 });
    expect(await resolverContatoWhatsapp(db, rotated)).toMatchObject({
      kind: 'resolved',
      clienteId: 'cliente-a',
      conversaId: linked.conversaId,
    });
    expect(
      (
        await whatsappIdentidadeCollection
          .docRef(db, {}, identidadeWhatsappId(portfolio, 'bsuid', 'business-user-D'))
          .get()
      ).data()?.aliasesTelefoneIgnorados,
    ).toEqual([phoneId]);
    expect((await phoneRef.get()).data()).toEqual(phoneBefore);

    // Confirmation of one contradictory phone cannot suppress a new contradiction.
    await seedCliente('cliente-c', B);
    await seedIdentity('cliente-c', contato({ telefone: B }), 'telefone');
    // A new contradictory phone does not move the reviewed BSUID: the person's
    // identity wins and the other cliente's phone claim is left as it is.
    const phoneC = whatsappIdentidadeCollection.docRef(
      db,
      {},
      identidadeWhatsappId(accountId, 'telefone', B),
    );
    const phoneCBefore = (await phoneC.get()).data();
    expect(
      await resolverContatoWhatsapp(db, { ...rotated, telefone: B, timestamp: T + 4000 }),
    ).toMatchObject({ kind: 'resolved', clienteId: 'cliente-a', conversaId: linked.conversaId });
    expect((await phoneC.get()).data()).toEqual(phoneCBefore);
    expect((await whatsappConversaCollection.ref(db, {}).get()).size).toBe(2);
  });
  it.each([false, true])(
    'a reviewed BSUID keeps routing, without claiming a contradictory new phone (ambiguous=%s)',
    async (ambiguous) => {
      await seedCliente('cliente-a', null);
      await seedCliente('cliente-b', A);
      const reviewed = contato({ bsuid: 'business-user-A' });
      const bsuidId = await seedIdentity('cliente-a', reviewed, 'bsuid');
      const reviewedPhoneId = await seedIdentity('cliente-b', reviewed, 'telefone');
      const id = await park(reviewed);
      const linked = await confirmarVinculoWhatsapp(
        db,
        id,
        existingChoice('cliente-a', 'review-one-phone'),
        'operator',
      );

      // The exact phone approved by the operator still continues the canonical chat.
      expect(await resolverContatoWhatsapp(db, { ...reviewed, timestamp: T + 1000 })).toMatchObject(
        {
          kind: 'resolved',
          clienteId: 'cliente-a',
          conversaId: linked.conversaId,
        },
      );
      const bsuidRef = whatsappIdentidadeCollection.docRef(db, {}, bsuidId);
      const reviewedPhoneRef = whatsappIdentidadeCollection.docRef(db, {}, reviewedPhoneId);
      const chatRef = conversaCollection.docRef(db, {}, linked.conversaId);
      const beforeBsuid = await bsuidRef.get();
      const beforeReviewedPhone = await reviewedPhoneRef.get();
      const beforeChat = await chatRef.get();

      await seedCliente('cliente-c', B);
      if (ambiguous) await seedCliente('cliente-d', B);
      const newPhoneRef = whatsappIdentidadeCollection.docRef(
        db,
        {},
        identidadeWhatsappId(accountId, 'telefone', B),
      );
      expect((await newPhoneRef.get()).exists).toBe(false);
      expect(
        await resolverContatoWhatsapp(db, { ...reviewed, telefone: B, timestamp: T + 2000 }),
      ).toMatchObject({ kind: 'resolved', clienteId: 'cliente-a', conversaId: linked.conversaId });
      // The cadastro gives B to someone else, so the BSUID's cliente does not claim it.
      expect((await newPhoneRef.get()).exists).toBe(false);
      expect((await bsuidRef.get()).updateTime).toEqual(beforeBsuid.updateTime);
      expect((await reviewedPhoneRef.get()).updateTime).toEqual(beforeReviewedPhone.updateTime);
      expect((await chatRef.get()).data()?.clienteOuterRef).toBe(
        beforeChat.data()?.clienteOuterRef,
      );
      expect((await clienteCollection.ref(db, {}).get()).size).toBe(ambiguous ? 4 : 3);
      expect((await whatsappConversaCollection.ref(db, {}).get()).size).toBe(1);
    },
  );

  it('a stale manual phone edit conflicts after the webhook wins and its reviewed retry preserves both histories', async () => {
    await seedCliente();
    await resolverContatoWhatsapp(db, contato());
    const clienteRef = clienteCollection.docRef(db, {}, 'cliente-a');
    const editingSnapshot = await clienteRef.get();
    const manualPhone = '442071838750';
    const staleEdit = buildClienteTelefonePatch(editingSnapshot.data()!, {
      tipo: 'manual',
      patch: { telefone: manualPhone },
    });

    expect(
      (
        await aplicarTransicaoWhatsapp(db, contato({ timestamp: T + 1000 }), {
          type: 'user_changed_number',
          wa_id: B,
        })
      ).kind,
    ).toBe('resolved');
    await expect(
      clienteRef.update(staleEdit, {
        lastUpdateTime: editingSnapshot.updateTime!,
      }),
    ).rejects.toMatchObject({ code: 9 });
    expect((await clienteRef.get()).data()).toMatchObject({
      telefone: B,
      telefonesAdicionais: [A],
      telefoneGerenciado: true,
    });

    const reviewed = await clienteRef.get();
    await clienteRef.update(
      buildClienteTelefonePatch(reviewed.data()!, {
        tipo: 'manual',
        patch: { telefone: manualPhone },
      }),
      { lastUpdateTime: reviewed.updateTime! },
    );
    const afterReview = (await clienteRef.get()).data();
    expect(afterReview).toMatchObject({
      telefone: manualPhone,
      telefonesAdicionais: [A, B],
      telefoneGerenciado: true,
    });

    // A later-delivered provider event still has to prove its predecessor
    // against the current human choice, even when its own timestamp is newer.
    expect(
      (
        await aplicarTransicaoWhatsapp(db, contato({ telefone: B, timestamp: T + 3000 }), {
          type: 'user_changed_number',
          wa_id: '5511988887777',
        })
      ).kind,
    ).toBe('pending');
    expect((await clienteRef.get()).data()).toEqual(afterReview);
  });

  it('serializes an importer with an operator clear and never restores the reviewed phone on replay', async () => {
    await seedCliente('cliente-a', null);
    const cpf = '52998224725';
    const clienteRef = clienteCollection.docRef(db, {}, 'cliente-a');
    await clienteRef.update({ cpf_cnpj: cpf });
    const expectedQuery = clienteCollection.ref(db, {}).where('cpf_cnpj', '==', cpf).limit(10);
    let snapshotRead!: () => void;
    let releaseSnapshot!: () => void;
    const readReached = new Promise<void>((resolve) => {
      snapshotRead = resolve;
    });
    const snapshotReleased = new Promise<void>((resolve) => {
      releaseSnapshot = resolve;
    });
    const originalGet = Transaction.prototype.get;
    let observedReads = 0;
    const getSpy = vi.spyOn(Transaction.prototype, 'get').mockImplementation(async function (
      this: Transaction,
      target: Parameters<Transaction['get']>[0],
    ) {
      const snapshot = await originalGet.call(this, target as never);
      if (target instanceof Query && target.isEqual(expectedQuery)) {
        observedReads++;
        if (observedReads === 1) {
          snapshotRead();
          await snapshotReleased;
        }
      }
      return snapshot;
    });
    const input = {
      fields: {
        tipo: null,
        nome: 'cliente-a',
        cpf_cnpj: cpf,
        idEstrangeiro: null,
        ie: null,
        telefone: A,
        email: null,
      },
      nowMs: T,
    };
    const importing = findOrCreateCliente(db, input);
    try {
      await readReached;
      const editingSnapshot = await clienteRef.get();
      const firstClear = clienteRef
        .update(
          buildClienteTelefonePatch(editingSnapshot.data()!, {
            tipo: 'manual',
            patch: { telefone: null, telefonesAdicionais: [] },
          }),
          { lastUpdateTime: editingSnapshot.updateTime! },
        )
        .then(
          () => null,
          (err: unknown) => err,
        );
      releaseSnapshot();

      expect(await importing).toMatchObject({ clienteId: 'cliente-a', created: false });
      // The server transaction held the cliente read lock; the operator's stale
      // precondition therefore loses visibly instead of silently overwriting.
      expect(await firstClear).toMatchObject({ code: 9 });

      const reviewed = await clienteRef.get();
      await clienteRef.update(
        buildClienteTelefonePatch(reviewed.data()!, {
          tipo: 'manual',
          patch: { telefone: null, telefonesAdicionais: [] },
        }),
        { lastUpdateTime: reviewed.updateTime! },
      );
      expect(observedReads).toBe(1);
      const afterRace = await clienteRef.get();
      expect(afterRace.data()).toMatchObject({
        telefone: null,
        // The serialized import observed A first; the later human clear keeps
        // that former primary as history while marking the primary managed.
        telefonesAdicionais: [A],
        telefoneGerenciado: true,
      });
      expect(await findOrCreateCliente(db, input)).toMatchObject({
        clienteId: 'cliente-a',
        created: false,
      });
      const afterReplay = await clienteRef.get();
      expect(afterReplay.data()).toEqual(afterRace.data());
      expect(afterReplay.updateTime!.isEqual(afterRace.updateTime!)).toBe(true);
    } finally {
      releaseSnapshot();
      getSpy.mockRestore();
    }
  });
});

describe('Trocar cliente moves a WhatsApp conversation to the right cliente', () => {
  const C = '5511912345678';
  const D = '5511977776666';
  const bsuid = 'BR.bsuid-1';
  async function linked() {
    await seedCliente();
    await seedCliente('cliente-b', C);
    const first = await resolverContatoWhatsapp(db, contato({ bsuid }));
    if (first.kind !== 'resolved') throw new Error('Fixture contact did not resolve.');
    return first.conversaId;
  }
  const identity = (type: 'telefone' | 'bsuid', value: string, scope?: string) =>
    whatsappIdentidadeCollection.docRef(
      db,
      {},
      identidadeWhatsappId(scope ?? (type === 'bsuid' ? portfolio : accountId), type, value),
    );
  const trocaEventos = async (conversaId: string) =>
    (await mensagemCollection.ref(db, { conversaId }).get()).docs.filter((d) =>
      d.id.startsWith('evento_troca_cliente_'),
    );
  const troca = (conversaId: string, clienteAtualId: string, novoClienteId: string) =>
    trocarClienteWhatsapp(db, conversaId, { clienteAtualId, novoClienteId }, 'operador-1', T + 500);
  const integracao = (id: string, portfolioId: string | null) =>
    integracaoCollection.docRef(db, {}, id).create(
      integracaoCollection.parse({
        tipo: INTEGRACAO_TIPO.whatsapp,
        nome: id,
        wa_id: 'wa-' + id,
        phoneNumberId: 'wa-' + id,
        portfolioId,
      }),
    );

  it('moves the conversation, its reservation and the contact; later messages follow', async () => {
    const conversaId = await linked();
    // The contact's BSUID before a rotation: retired, but the resolver still
    // files its late messages under its cliente, so it moves too.
    const anterior = 'BR.bsuid-0';
    const predecessora = identity('bsuid', anterior);
    await predecessora.create(
      whatsappIdentidadeCollection.parse({
        escopo: portfolio,
        tipo: 'bsuid',
        valor: anterior,
        clienteId: 'cliente-a',
        ativa: false,
        sucessoraId: identidadeWhatsappId(portfolio, 'bsuid', bsuid),
        ultimaTransicaoEm: T - 1,
      }),
    );
    // Identities that do NOT route into this conversation stay with the old cliente.
    await seedIdentity('cliente-a', contato({ integracaoId: 'outra-integracao' }), 'telefone');
    const retired = identity('telefone', D);
    await retired.create(
      whatsappIdentidadeCollection.parse({
        escopo: accountId,
        tipo: 'telefone',
        valor: D,
        clienteId: 'cliente-a',
        ativa: false,
      }),
    );

    expect(await troca(conversaId, 'cliente-a', 'cliente-b')).toEqual({
      conversaId,
      clienteId: 'cliente-b',
    });
    expect((await conversaCollection.docRef(db, {}, conversaId).get()).data()).toMatchObject({
      clienteOuterRef: 'documents/clientes/cliente-b',
      nome: 'cliente-b',
    });
    const reservas = whatsappConversaCollection;
    expect(
      (await reservas.docRef(db, {}, conversaWhatsappKey(accountId, 'cliente-a')).get()).exists,
    ).toBe(false);
    expect(
      (await reservas.docRef(db, {}, conversaWhatsappKey(accountId, 'cliente-b')).get()).data(),
    ).toMatchObject({ clienteId: 'cliente-b', conversaId });
    for (const ref of [identity('telefone', A), identity('bsuid', bsuid)])
      expect((await ref.get()).data()).toMatchObject({
        clienteId: 'cliente-b',
        ativa: true,
        confirmadaManualmente: true,
        // What the outbound guard compares with cliente-b's main phone.
        telefoneClienteNoVinculo: C,
        vinculadaDesde: null,
      });
    expect((await identity('telefone', A, 'outra-integracao').get()).data()?.clienteId).toBe(
      'cliente-a',
    );
    expect((await retired.get()).data()?.clienteId).toBe('cliente-a');
    expect((await predecessora.get()).data()).toMatchObject({
      clienteId: 'cliente-b',
      ativa: false,
      sucessoraId: identidadeWhatsappId(portfolio, 'bsuid', bsuid),
    });
    const [evento, ...extra] = await trocaEventos(conversaId);
    expect(extra).toEqual([]);
    expect(evento?.data()).toMatchObject({
      tipo: TIPO_MENSAGEM.evento,
      conteudo: 'Cliente da conversa alterado de cliente-a para cliente-b.',
      user_id: 'operador-1',
      timestamp: T + 500,
    });

    // A retry of the same switch answers the same and writes nothing more.
    expect(await troca(conversaId, 'cliente-a', 'cliente-b')).toEqual({
      conversaId,
      clienteId: 'cliente-b',
    });
    expect(await trocaEventos(conversaId)).toHaveLength(1);
    // The operator's decision holds: the contact's next messages are cliente-b's,
    // although cliente-a's cadastro still has the number.
    for (const c of [
      contato({ bsuid, timestamp: T + 1000 }),
      contato({ timestamp: T + 2000 }),
      // A late message from the retired BSUID joins the moved history.
      contato({ bsuid: anterior, telefone: null, timestamp: T - 2 }),
    ])
      expect(await resolverContatoWhatsapp(db, c)).toMatchObject({
        kind: 'resolved',
        clienteId: 'cliente-b',
        conversaId,
      });
  });

  it("refuses when a moving BSUID also routes the old cliente's chat in another integration of the portfolio", async () => {
    const conversaId = await linked();
    await integracao('integracao-2', portfolio);
    const there = await resolverContatoWhatsapp(
      db,
      contato({ integracaoId: 'integracao-2', bsuid, timestamp: T + 100 }),
    );
    if (there.kind !== 'resolved' || there.clienteId !== 'cliente-a')
      throw new Error('Fixture contact did not resolve to cliente-a.');
    const before = async () => ({
      conversa: (await conversaCollection.docRef(db, {}, conversaId).get()).data(),
      bsuid: (await identity('bsuid', bsuid).get()).data(),
      phone: (await identity('telefone', A).get()).data(),
    });
    const snapshot = await before();

    await expect(troca(conversaId, 'cliente-a', 'cliente-b')).rejects.toMatchObject({
      message:
        'O cliente atual também conversa com este contato por outra integração do mesmo portfólio do WhatsApp. Trocar só aqui separaria o contato entre dois clientes.',
      clienteId: 'cliente-a',
      conversaId: there.conversaId,
    });
    expect(await before()).toEqual(snapshot);
    expect(await trocaEventos(conversaId)).toEqual([]);

    // An integration in another portfolio does not share the BSUID.
    await integracaoCollection.docRef(db, {}, 'integracao-2').update({ portfolioId: 'outro' });
    expect(await troca(conversaId, 'cliente-a', 'cliente-b')).toEqual({
      conversaId,
      clienteId: 'cliente-b',
    });
  });

  it('a phone-only contact moves although the old cliente talks through another integration', async () => {
    await seedCliente();
    await seedCliente('cliente-b', C);
    await integracao('integracao-2', portfolio);
    const here = await resolverContatoWhatsapp(db, contato());
    const there = await resolverContatoWhatsapp(db, contato({ integracaoId: 'integracao-2' }));
    if (here.kind !== 'resolved' || there.kind !== 'resolved')
      throw new Error('Fixture contacts did not resolve.');
    // Phones are scoped per integration: the other conversation keeps its cliente.
    expect(await troca(here.conversaId, 'cliente-a', 'cliente-b')).toEqual({
      conversaId: here.conversaId,
      clienteId: 'cliente-b',
    });
    expect(
      await resolverContatoWhatsapp(
        db,
        contato({ integracaoId: 'integracao-2', timestamp: T + 1 }),
      ),
    ).toMatchObject({ kind: 'resolved', clienteId: 'cliente-a', conversaId: there.conversaId });
  });

  it('refuses while a manual link is still recovering retained messages into the conversation', async () => {
    await seedCliente();
    await seedCliente('cliente-b', C);
    await seedCliente('cliente-c', D);
    // The operator linked the parked contact to cliente-a; its replay has not run yet.
    const vinculo = whatsappVinculoCollection.docRef(db, {}, await park());
    const decided = await confirmarVinculoWhatsapp(
      db,
      vinculo.id,
      existingChoice('cliente-a', 'request-a'),
      'operator-a',
    );
    // Another contact's unfinished recovery, into ANOTHER conversation, is not this one's.
    const outro = await park(contato({ telefone: D, timestamp: T + 10 }));
    await confirmarVinculoWhatsapp(
      db,
      outro,
      existingChoice('cliente-c', 'request-c'),
      'operator-a',
    );
    const conversaId = decided.conversaId;
    const before = async () => ({
      conversa: (await conversaCollection.docRef(db, {}, conversaId).get()).data(),
      phone: (await identity('telefone', A).get()).data(),
      vinculo: (await vinculo.get()).data(),
    });

    for (const estado of ['recuperando', 'erro'] as const) {
      await vinculo.update({ estado });
      const snapshot = await before();
      await expect(troca(conversaId, 'cliente-a', 'cliente-b')).rejects.toMatchObject({
        message:
          'Ainda há mensagens retidas deste contato sendo recuperadas para esta conversa. Conclua a recuperação em "Contatos aguardando vínculo" antes de trocar o cliente.',
      });
      expect(await before()).toEqual(snapshot);
    }
    expect(await trocaEventos(conversaId)).toEqual([]);

    // Once its history is recovered, the switch goes through.
    await vinculo.update({ estado: 'resolvido' });
    expect(await troca(conversaId, 'cliente-a', 'cliente-b')).toEqual({
      conversaId,
      clienteId: 'cliente-b',
    });
  });

  it("the old cliente's next conversation never lands in the one that moved", async () => {
    const conversaId = await linked();
    await troca(conversaId, 'cliente-a', 'cliente-b');
    // cliente-a's id derived the moved conversation's id; its next one must differ.
    await clienteCollection.docRef(db, {}, 'cliente-a').update({ telefone: D });
    const next = await resolverContatoWhatsapp(db, contato({ telefone: D, timestamp: T + 3000 }));
    expect(next).toMatchObject({ kind: 'resolved', clienteId: 'cliente-a' });
    if (next.kind !== 'resolved') throw new Error('unreachable');
    expect(next.conversaId).not.toBe(conversaId);
    expect((await conversaCollection.docRef(db, {}, next.conversaId).get()).data()).toMatchObject({
      clienteOuterRef: 'documents/clientes/cliente-a',
    });
    expect((await conversaCollection.docRef(db, {}, conversaId).get()).data()).toMatchObject({
      clienteOuterRef: 'documents/clientes/cliente-b',
    });
  });

  it('refuses a stale view, a cliente that already has a conversation here, and a missing cliente', async () => {
    const conversaId = await linked();
    await seedCliente('cliente-c', D);
    const other = await resolverContatoWhatsapp(db, contato({ telefone: D, timestamp: T + 100 }));
    if (other.kind !== 'resolved') throw new Error('Fixture contact did not resolve.');
    const before = async () => ({
      conversa: (await conversaCollection.docRef(db, {}, conversaId).get()).data(),
      phone: (await identity('telefone', A).get()).data(),
    });
    const snapshot = await before();

    await expect(troca(conversaId, 'cliente-z', 'cliente-b')).rejects.toMatchObject({
      message: 'O cliente desta conversa mudou. Atualize a página e confira antes de trocar.',
      clienteId: 'cliente-a',
    });
    await expect(troca(conversaId, 'cliente-a', 'cliente-c')).rejects.toMatchObject({
      message:
        'O cliente escolhido já tem uma conversa nesta integração. Abra-a para continuar o atendimento.',
      conversaId: other.conversaId,
    });
    await expect(troca(conversaId, 'cliente-a', 'cliente-x')).rejects.toBeInstanceOf(
      WhatsappVinculoConflitoError,
    );
    await whatsappConversaCollection
      .docRef(db, {}, conversaWhatsappKey(accountId, 'cliente-a'))
      .update({ conversaId: 'outra-conversa' });
    await expect(troca(conversaId, 'cliente-a', 'cliente-b')).rejects.toMatchObject({
      message: 'Esta não é a conversa principal do cliente nesta integração.',
    });
    expect(await before()).toEqual(snapshot);
    expect(await trocaEventos(conversaId)).toEqual([]);
  });
});
