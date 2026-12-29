import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { deleteApp, initializeApp, type FirebaseApp, type FirebaseError } from 'firebase/app';
import {
  connectAuthEmulator,
  initializeAuth,
  inMemoryPersistence,
  signInWithEmailAndPassword,
} from 'firebase/auth';
import {
  connectFirestoreEmulator,
  getDocFromServer,
  getDocsFromServer,
  initializeFirestore,
  limit,
  memoryLocalCache,
  query,
  terminate,
  type Firestore,
} from 'firebase/firestore';
import { execute } from 'firebase/firestore/pipelines';
import { getAuth } from 'firebase-admin/auth';
import { PERM, rulesClaimsFromBits } from '@delfrance/auth';
import { arquivoCollection } from '@delfrance/storage';
import { db, getApp } from '@delfrance/test-fixtures';
import {
  ARQUIVO_ACESSO,
  ARQUIVO_ACESSO_FIELD,
  ARQUIVOS_COLLECTION,
  FILETYPE,
} from '@delfrance/schemas';
import { e2ePrefix } from './_helpers/seed-data';
import { readEmulatorAccessConfig } from './_helpers/verify-emulator-access';

// The read rule of `arquivos`, through the real client SDK and Auth claims: the
// file of a conversation needs the Mensagens read permission on top of the
// Arquivos one, and every query needs both. A pipeline read is judged as a
// query even when it names its documents, and pipelines run only on the
// Enterprise edition — so these cases live here, on the emulator this lane
// starts, and not in the rules lane (`packages/rules-gen/test`), whose emulator
// is Standard edition. Refusals are asserted by error code only.
test.describe.serial('Arquivos — reads with and without the Mensagens read permission', () => {
  const prefix = e2ePrefix('arquivos-leitura');
  const produtoId = prefix + '-produto';
  const fotoId = prefix + '-foto';
  const conversaId = prefix + '-conversa';
  const fotoUrl = 'https://example.com/' + fotoId + '.jpg';
  const conversaUrl = 'https://example.com/' + conversaId + '.jpg';
  const fotoPath = ARQUIVOS_COLLECTION + '/' + fotoId;
  const conversaPath = ARQUIVOS_COLLECTION + '/' + conversaId;
  const produtoPath = 'produtos/' + produtoId;
  const denied = { code: 'permission-denied' } satisfies Partial<FirebaseError>;

  const paths: string[] = [];
  const apps: FirebaseApp[] = [];
  const clients: Firestore[] = [];
  const uids: string[] = [];
  /** Arquivos read and Produtos read. */
  let semMensagens: Firestore;
  /** The same, plus Mensagens read. */
  let comMensagens: Firestore;

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    // Validate every destination before the first Admin fixture can write.
    const config = readEmulatorAccessConfig();
    const write = (path: string, data: Record<string, unknown>) => {
      paths.push(path);
      return db().doc(path).set(data);
    };
    await Promise.all([
      write(produtoPath, { nome: prefix + '-Produto', paiId: null, ehKit: false }),
      // Catalogue content: no folder and no marker.
      write(fotoPath, { url: fotoUrl, filename: 'foto.jpg', filetype: FILETYPE.image }),
      // The file of a conversation, by the server-only marker.
      write(conversaPath, {
        url: conversaUrl,
        filename: 'conversa.jpg',
        filetype: FILETYPE.image,
        [ARQUIVO_ACESSO_FIELD]: ARQUIVO_ACESSO.mensagem,
      }),
    ]);

    const auth = getAuth(getApp());
    const base = PERM.arquivo.read | PERM.produto.read;
    const signIn = async (tag: string, permissions: bigint): Promise<Firestore> => {
      const email = 'e2e-user-arquivos-leitura-' + tag + '-' + randomUUID() + '@example.com';
      const password = randomUUID();
      const { uid } = await auth.createUser({ email, password, emailVerified: true });
      uids.push(uid);
      await auth.setCustomUserClaims(uid, {
        permissions: permissions.toString(),
        ...rulesClaimsFromBits(permissions),
      });
      const app = initializeApp(
        { projectId: config.projectId, apiKey: config.apiKey },
        prefix + '-' + tag,
      );
      apps.push(app);
      const clientAuth = initializeAuth(app, { persistence: inMemoryPersistence });
      connectAuthEmulator(clientAuth, 'http://' + config.authHost + ':9099', {
        disableWarnings: true,
      });
      const instance = initializeFirestore(app, { localCache: memoryLocalCache() }, 'default');
      clients.push(instance);
      connectFirestoreEmulator(instance, config.firestoreHost, 8080);
      await signInWithEmailAndPassword(clientAuth, email, password);
      return instance;
    };
    semMensagens = await signIn('sem-mensagens', base);
    comMensagens = await signIn('com-mensagens', base | PERM.mensagem.read);
  });

  test.afterAll(async () => {
    try {
      await Promise.all(clients.map((client) => terminate(client)));
    } finally {
      try {
        await Promise.all(apps.map((app) => deleteApp(app)));
      } finally {
        try {
          await Promise.all(paths.map((path) => db().doc(path).delete()));
        } finally {
          await Promise.all(uids.map((uid) => getAuth(getApp()).deleteUser(uid)));
        }
      }
    }
  });

  test('gets a catalogue file by id with Arquivos read alone, and requires Mensagens read for the file of a conversation', async () => {
    const foto = await getDocFromServer(arquivoCollection.docRef(semMensagens, {}, fotoId));
    expect(foto.data()?.url).toBe(fotoUrl);
    await expect(
      getDocFromServer(arquivoCollection.docRef(semMensagens, {}, conversaId)),
    ).rejects.toMatchObject(denied);
  });

  test('requires Mensagens read for every query on arquivos, a pipeline that names a catalogue file included', async () => {
    for (const pipeline of [
      semMensagens.pipeline().documents([fotoPath]),
      semMensagens.pipeline().documents([fotoPath, conversaPath]),
      semMensagens.pipeline().collection(ARQUIVOS_COLLECTION).limit(1),
    ]) {
      await expect(execute(pipeline)).rejects.toMatchObject(denied);
    }
    await expect(
      getDocsFromServer(query(arquivoCollection.ref(semMensagens, {}), limit(1))),
    ).rejects.toMatchObject(denied);
    // Near-miss: the same user's pipeline over a collection with a plain read
    // rule answers, so the refusals above come from the arquivos rule.
    const produtos = await execute(semMensagens.pipeline().documents([produtoPath]));
    expect(produtos.results.map((result) => result.data().nome)).toEqual([prefix + '-Produto']);
  });

  test('answers the same reads once the user also holds Mensagens read', async () => {
    const porId = await execute(comMensagens.pipeline().documents([fotoPath, conversaPath]));
    expect(porId.results.map((result) => result.data().url as string).sort()).toEqual(
      [fotoUrl, conversaUrl].sort(),
    );
    const porColecao = await execute(
      comMensagens.pipeline().collection(ARQUIVOS_COLLECTION).limit(1),
    );
    expect(porColecao.results).toHaveLength(1);
    const lista = await getDocsFromServer(query(arquivoCollection.ref(comMensagens, {}), limit(1)));
    expect(lista.size).toBe(1);
    const conversa = await getDocFromServer(arquivoCollection.docRef(comMensagens, {}, conversaId));
    expect(conversa.data()?.url).toBe(conversaUrl);
  });
});
