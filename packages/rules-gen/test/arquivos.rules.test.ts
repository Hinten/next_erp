import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  collectionGroup,
  deleteDoc,
  deleteField,
  doc,
  documentId,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { PERM, rulesClaimsFromBits } from '@delfrance/auth';
import {
  ARQUIVO_ACESSO,
  ARQUIVO_ACESSO_FIELD,
  ARQUIVOS_COLLECTION,
  arquivoDeMensagem,
  chatArquivoId,
  chatMediaPath,
  derivativeArquivoId,
  mediaPath,
  productAnexoPath,
  productArquivoId,
  productDerivativePath,
  productOriginalPath,
  productVideoPath,
  tabMediArquivoId,
  tabMediOriginalPath,
  whatsappArquivoId,
  whatsappMediaPath,
} from '@delfrance/schemas';
import { createE2ETestEnv, createTestEnv, EMULATED } from './helpers';

/**
 * `arquivos` path binding (`src/writeGuards.ts`). `onArquivoDeleted` (Admin)
 * deletes the object a deleted doc names, so a client that could create a doc
 * naming ANY object could make the server delete it. The rule binds a created
 * doc's `filepath`/`filename` to what its id implies and freezes both on
 * update.
 *
 * Every allowed case is built with the SAME `storagePaths` helpers the client
 * writers in `@delfrance/storage` (`upload.ts`, `putArquivo`) use, and writes
 * the same shapes: a full create-first anchor, then `{ url }` and the dedup
 * heal's `{ resizeState: 'pending' }`.
 */
const WRITER = rulesClaimsFromBits(PERM.arquivo.read | PERM.arquivo.write);
const SUPERUSER = rulesClaimsFromBits((1n << 128n) - 1n);
const READ_ONLY = rulesClaimsFromBits(PERM.arquivo.read);

const sha = (s: string): string => createHash('sha512').update(s).digest('hex');
const H = sha('bytes-1');
const H2 = sha('bytes-2');

/** `<dir>/<file>` → the `{ filepath, filename }` split `putArquivo` stores. */
function split(storagePath: string): { filepath: string; filename: string } {
  const slash = storagePath.lastIndexOf('/');
  return { filepath: storagePath.slice(0, slash), filename: storagePath.slice(slash + 1) };
}

/** The create-first anchor `putArquivo` writes. */
function anchor(storagePath: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    filetype: 'image',
    ...split(storagePath),
    originalFilename: 'foto.png',
    contentType: 'image/png',
    url: null,
    externalIds: [],
    criadoEm: 1_700_000_000_000_000,
    resizeState: null,
    uploadState: 'pending',
    markedForDeletionAt: null,
    ...extra,
  };
}

describe.skipIf(!EMULATED)('arquivos: storage path bound to the doc id', () => {
  let env: RulesTestEnvironment;

  function db(claims: Record<string, unknown> = WRITER): Firestore {
    const uid = `u${Math.random().toString(36).slice(2)}`;
    return env.authenticatedContext(uid, claims).firestore() as unknown as Firestore;
  }

  async function seed(id: string, data: Record<string, unknown>): Promise<void> {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore() as unknown as Firestore, `arquivos/${id}`), data);
    });
  }

  const create = (id: string, data: Record<string, unknown>, claims?: Record<string, unknown>) =>
    setDoc(doc(db(claims), `arquivos/${id}`), data);

  beforeAll(async () => {
    env = await createTestEnv();
  });

  beforeEach(async () => {
    await env.clearFirestore();
  });

  afterAll(async () => {
    await env?.cleanup();
  });

  describe('create — every client writer still passes', () => {
    it('uploadProductImage / uploadProductVideo / uploadProductAnexo (with and without ext)', async () => {
      await assertSucceeds(
        create(
          productArquivoId('P1', H),
          anchor(productOriginalPath('P1', H, 'png'), { resizeState: 'pending' }),
        ),
      );
      await assertSucceeds(
        create(productArquivoId('P2', H), anchor(productVideoPath('P2', H, 'mp4'))),
      );
      await assertSucceeds(
        create(productArquivoId('P3', H), anchor(productAnexoPath('P3', H, 'pdf'))),
      );
      await assertSucceeds(
        create(productArquivoId('P4', H), anchor(productAnexoPath('P4', H, null))),
      );
    });

    it('accepts an owner id that itself contains an underscore', async () => {
      await assertSucceeds(
        create(productArquivoId('legacy_P', H), anchor(productOriginalPath('legacy_P', H, 'jpeg'))),
      );
    });

    it('uploadTabMediImage', async () => {
      await assertSucceeds(
        create(
          tabMediArquivoId('T1', H),
          anchor(tabMediOriginalPath('T1', H, 'png'), { resizeState: 'pending' }),
        ),
      );
    });

    it('uploadChatFile (chat_<hash>) and its pre-namespace legacy id (<hash>)', async () => {
      await assertSucceeds(create(chatArquivoId(H), anchor(chatMediaPath(H, 'png'))));
      await assertSucceeds(create(H2, anchor(chatMediaPath(H2, 'pdf'))));
    });

    it('uploadFile / uploadFromUrl (bare <hash> under media/)', async () => {
      await assertSucceeds(create(H, anchor(mediaPath(H, 'png'))));
      await assertSucceeds(create(H2, anchor(mediaPath(H2, null))));
    });

    it('the full create-first flow: anchor, then the url patch', async () => {
      const id = productArquivoId('P1', H);
      await assertSucceeds(create(id, anchor(productOriginalPath('P1', H, 'png'))));
      await assertSucceeds(updateDoc(doc(db(), `arquivos/${id}`), { url: 'https://x/y' }));
    });
  });

  describe('create — a doc naming an object its id does not imply is denied', () => {
    it("the attack: another produto's photo, under an id the attacker owns", async () => {
      await assertFails(
        create(productArquivoId('ATTACKER', H), anchor(productOriginalPath('VICTIM', H, 'png'))),
      );
      // …and with the victim's hash under a different one of the attacker's hashes.
      await assertFails(
        create(productArquivoId('VICTIM', H2), anchor(productOriginalPath('VICTIM', H, 'png'))),
      );
    });

    it('is denied for a super user too (the guard sits outside the su bypass)', async () => {
      await assertFails(
        create(
          productArquivoId('ATTACKER', H),
          anchor(productOriginalPath('VICTIM', H, 'png')),
          SUPERUSER,
        ),
      );
    });

    it('never names a server-owned prefix: derivatives, whatsapp/', async () => {
      await assertFails(
        create(productArquivoId('P1', H), anchor(productDerivativePath('P1', H, '200'))),
      );
      await assertFails(
        create(derivativeArquivoId('P1', H, '200'), anchor(productDerivativePath('P1', H, '200'))),
      );
      await assertFails(create(whatsappArquivoId('m1'), anchor(whatsappMediaPath('conta1', 'm1'))));
      await assertFails(create(H, { ...anchor(mediaPath(H, 'png')), filepath: 'whatsapp/conta1' }));
    });

    it('rejects a mismatched root for the id shape', async () => {
      await assertFails(create(H, anchor(productOriginalPath('P1', H, 'png')))); // bare id, owned path
      await assertFails(create(productArquivoId('P1', H), anchor(mediaPath(H, 'png')))); // owned id, media
      await assertFails(create(chatArquivoId(H), anchor(mediaPath(H, 'png')))); // chat id, media
      await assertFails(create(tabMediArquivoId('T1', H), anchor(`tabMedi/T1/videos/${H}.mp4`)));
      await assertFails(create(productArquivoId('P1', H), anchor(`produtos/P1/outro/${H}.png`)));
      await assertFails(create(productArquivoId('P1', H), anchor(`fotos/P1/originals/${H}.png`)));
      await assertFails(
        create(productArquivoId('P1', H), anchor(`produtos/P1/originals/x/${H}.png`)),
      );
      await assertFails(create(`_${H}`, anchor(`produtos//originals/${H}.png`)));
    });

    it('rejects a filename that is not the id hash, content-addressed', async () => {
      const path = (file: string) => ({ filepath: 'produtos/P1/originals', filename: file });
      const id = productArquivoId('P1', H);
      await assertFails(create(id, { ...anchor(mediaPath(H)), ...path(`${H2}.png`) }));
      await assertFails(create(id, { ...anchor(mediaPath(H)), ...path('foto.png') }));
      await assertFails(create(id, { ...anchor(mediaPath(H)), ...path(`${H.toUpperCase()}.png`) }));
      await assertFails(create(id, { ...anchor(mediaPath(H)), ...path(`${H}.png/../../x`) }));
      await assertFails(create(id, { ...anchor(mediaPath(H)), ...path(`${H}_200.jpeg`) }));
      await assertFails(create(id, { ...anchor(mediaPath(H)), ...path(`${H.slice(0, 127)}.png`) }));
    });

    it('rejects a missing, null or non-string filepath/filename', async () => {
      const id = productArquivoId('P1', H);
      const ok = anchor(productOriginalPath('P1', H, 'png'));
      const { filepath: _fp, ...noPath } = ok;
      const { filename: _fn, ...noName } = ok;
      await assertFails(create(id, noPath));
      await assertFails(create(id, noName));
      await assertFails(create(id, { ...ok, filepath: null }));
      await assertFails(create(id, { ...ok, filepath: ['produtos', 'P1', 'originals'] }));
      await assertFails(create(H, { ...anchor(mediaPath(H, 'png')), filepath: null })); // root-level object
    });

    it('a chat object can have only ONE owning doc: <hash> and chat_<hash> exclude each other', async () => {
      // chat_<hash> exists → a bare <hash> naming the same object is refused…
      await seed(chatArquivoId(H), anchor(chatMediaPath(H, 'png')));
      await assertFails(create(H, anchor(chatMediaPath(H, 'png'))));
      // …and a legacy bare <hash> exists → chat_<hash> is refused.
      await seed(H2, anchor(chatMediaPath(H2, 'png')));
      await assertFails(create(chatArquivoId(H2), anchor(chatMediaPath(H2, 'png'))));
      // Near-miss: a bare <hash> under media/ owns a DIFFERENT object, so it must
      // not block chat_<hash> — uploadChatFile falls through to it exactly then.
      const H3 = sha('bytes-3');
      await seed(H3, anchor(mediaPath(H3, 'png')));
      await assertFails(create(H3, anchor(chatMediaPath(H3, 'png')))); // H3 exists: an update, path frozen
      await assertSucceeds(create(chatArquivoId(H3), anchor(chatMediaPath(H3, 'png'))));
    });

    it('one batch cannot create BOTH chat anchors for the same object', async () => {
      // exists()/get() would see the pre-write state and pass both writes; the
      // guard reads the sibling with existsAfter()/getAfter() (Codex, #2238).
      await assertFails(
        (() => {
          const fs = db();
          const batch = writeBatch(fs);
          batch.set(doc(fs, `arquivos/${H}`), anchor(chatMediaPath(H, 'png')));
          batch.set(doc(fs, `arquivos/${chatArquivoId(H)}`), anchor(chatMediaPath(H, 'png')));
          return batch.commit();
        })(),
      );
      // Near-miss: a batch with one chat anchor plus an unrelated media/ upload
      // of the same bytes is fine.
      const fs = db();
      const ok = writeBatch(fs);
      ok.set(doc(fs, `arquivos/${H}`), anchor(mediaPath(H, 'png')));
      ok.set(doc(fs, `arquivos/${chatArquivoId(H)}`), anchor(chatMediaPath(H, 'png')));
      await assertSucceeds(ok.commit());
    });

    it('still needs the arquivo write bit', async () => {
      await assertFails(create(H, anchor(mediaPath(H, 'png')), READ_ONLY));
    });
  });

  describe('update — filepath/filename are frozen, everything else stays writable', () => {
    it('putArquivo dedup heals on an imported legacy doc (no filepath, ISO criadoEm, unmodelled keys)', async () => {
      const id = productArquivoId('P1', H);
      await seed(id, {
        filetype: 'image',
        filename: 'IMG_0001.JPG',
        criadoEm: '2021-03-04T05:06:07.000Z',
        fotoFlutter: true,
      });
      await assertSucceeds(updateDoc(doc(db(), `arquivos/${id}`), { resizeState: 'pending' }));
      await assertSucceeds(updateDoc(doc(db(), `arquivos/${id}`), { url: 'https://x/y' }));
    });

    it('heals a legacy doc whose stored path the guard would never accept on create', async () => {
      await seed('legacy-id', anchor('fotos/antigas/IMG_0001.JPG'));
      await assertSucceeds(updateDoc(doc(db(), 'arquivos/legacy-id'), { url: 'https://x/y' }));
    });

    it("uploadChatFile's legacy branch: a bare <hash> chat anchor gets its url", async () => {
      await seed(H, anchor(chatMediaPath(H, 'png')));
      await assertSucceeds(updateDoc(doc(db(), `arquivos/${H}`), { url: 'https://x/y' }));
    });

    it('denies re-pointing filepath or filename — for a super user too', async () => {
      const id = productArquivoId('P1', H);
      await seed(id, anchor(productOriginalPath('P1', H, 'png')));
      const ref = (claims?: Record<string, unknown>) => doc(db(claims), `arquivos/${id}`);
      await assertFails(updateDoc(ref(), { filepath: 'produtos/VICTIM/originals' }));
      await assertFails(updateDoc(ref(), { filename: `${H}.jpeg` }));
      await assertFails(updateDoc(ref(), { filepath: deleteField() }));
      await assertFails(updateDoc(ref(SUPERUSER), { filepath: 'produtos/VICTIM/originals' }));
      // A full overwrite carrying the SAME location is not a change.
      await assertSucceeds(
        setDoc(ref(), anchor(productOriginalPath('P1', H, 'png'), { url: 'u' })),
      );
    });

    it('denies ADDING a location to a legacy doc that never had one', async () => {
      await seed('legacy-sem-path', { filetype: 'image', filename: 'x.jpg' });
      await assertFails(
        updateDoc(doc(db(), 'arquivos/legacy-sem-path'), { filepath: 'produtos/VICTIM/originals' }),
      );
    });
  });
});

/**
 * `arquivos` read guard (`src/readGuards.ts`): the file of a conversation needs
 * the Mensagens read permission on top of the Arquivos one.
 *
 * `LINHAS` is the table. Each row states BY HAND whether the record is the file
 * of a conversation, and the suite checks both the classifier
 * (`arquivoDeMensagem`, `@delfrance/schemas`) and the generated rule against
 * that column, so neither is the other's oracle and the two cannot drift apart
 * unnoticed. Every conversation row has a near-miss beside it.
 *
 * Both rulesets are exercised — `firestore.rules` and the staging/e2e variant,
 * whose extra namespace block must leave `arquivos` as it is.
 *
 * A refusal is asserted as a refusal only, never on the text of its message.
 * ⚠️ This lane runs the Standard-edition emulator, where no pipeline executes:
 * pipeline reads of `arquivos` are not covered here. They are covered on the
 * Enterprise-edition emulator by
 * `apps/web/e2e/arquivos-leitura.emulator.e2e.spec.ts`.
 */
const RULESETS = [
  { ficheiro: 'firestore.rules', criar: createTestEnv },
  { ficheiro: 'firestore.e2e.rules', criar: createE2ETestEnv },
];

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const HASH_PRODUTO = sha('produto-original');

interface Linha {
  nome: string;
  id: string;
  /** The stored document, or `null` for an id that is never created. */
  data: Record<string, unknown> | null;
  /** Written by hand: is this the file of a conversation? */
  mensagem: boolean;
}

const linha = (
  nome: string,
  id: string,
  data: Record<string, unknown> | null,
  mensagem: boolean,
): Linha => ({ nome, id, data: data === null ? null : { ...data, filename: 'arquivo' }, mensagem });

const ID_PRODUTO = productArquivoId('p1', HASH_PRODUTO);
const ID_LEGADO_MEDIA = sha('legado-media');
const ID_WHATSAPP = whatsappArquivoId('abc');
const ID_MERCADO_LIVRE = sha256('mercado-livre');
const ID_CHAT_AUSENTE = chatArquivoId(sha('nunca-criado-chat'));

const LINHAS: Linha[] = [
  // ── catalogue content: Arquivos read is enough ──────────────────────────
  linha('a product original', ID_PRODUTO, { filepath: 'produtos/p1/originals' }, false),
  linha('a legacy bare hash under media', ID_LEGADO_MEDIA, { filepath: 'media' }, false),
  // The legacy uploader overwrote the folder on every upload of the same bytes,
  // so `chat` on a bare hash does not say the record is not a product photo.
  linha('a legacy bare hash under chat', sha('legado-pasta-chat'), { filepath: 'chat' }, false),
  linha('a record with no folder', sha('sem-pasta'), {}, false),
  // An owner whose id is literally `chat` / `wa` yields a chat-shaped id; the
  // owner folder does not confirm it.
  linha(
    'chat_<128 hex> under an owner folder',
    chatArquivoId(sha('produto-dono-chat')),
    { filepath: 'produtos/chat/originals' },
    false,
  ),
  linha(
    'wa_<hash> under an owner folder',
    whatsappArquivoId(sha('produto-dono-wa')),
    { filepath: 'produtos/wa/originals' },
    false,
  ),
  linha('a wa_ id under media', whatsappArquivoId('def'), { filepath: 'media' }, false),
  linha('a wa_ id with no folder', whatsappArquivoId('sem-pasta'), {}, false),
  linha('a wa_ id with a null folder', whatsappArquivoId('nula'), { filepath: null }, false),
  linha('a bare hash under chat/x', sha('pasta-chat-sub'), { filepath: 'chat/x' }, false),
  linha(
    'chat_<128 hex> under chat/x',
    chatArquivoId(sha('chat-sub')),
    { filepath: 'chat/x' },
    false,
  ),
  linha(
    'chat_<128 hex> with a numeric folder',
    chatArquivoId(sha('chat-numero')),
    { filepath: 7 },
    false,
  ),
  linha(
    'chat_ with 127 hex under chat',
    `chat_${sha('chat-127').slice(0, 127)}`,
    { filepath: 'chat' },
    false,
  ),
  linha(
    'chat_ with upper-case hex under chat',
    `chat_${sha('chat-maiusculo').toUpperCase()}`,
    { filepath: 'chat' },
    false,
  ),
  linha(
    'an id that only ends like a chat id',
    `xchat_${sha('xchat')}`,
    { filepath: 'chat' },
    false,
  ),
  linha(
    'a folder that only starts like whatsapp',
    sha('pasta-whatsappx'),
    { filepath: 'whatsappx/1' },
    false,
  ),
  linha(
    'a folder that only starts like mercado-livre',
    sha('pasta-mlx'),
    { filepath: 'mercado-livrex/1' },
    false,
  ),
  linha(
    'the whatsapp folder in another case',
    sha('pasta-caixa'),
    { filepath: 'WhatsApp/c1' },
    false,
  ),
  linha(
    'a folder that only contains whatsapp',
    sha('pasta-contem'),
    { filepath: 'media/whatsapp/c1' },
    false,
  ),
  linha(
    'a marker in another case',
    sha('acesso-quase'),
    { filepath: 'media', acesso: 'Mensagem' },
    false,
  ),
  linha('a boolean marker', sha('acesso-bool'), { filepath: 'media', acesso: true }, false),
  linha(
    'a null folder and a null marker',
    sha('pasta-nula'),
    { filepath: null, acesso: null },
    false,
  ),
  linha('a numeric folder', sha('pasta-numero'), { filepath: 7 }, false),
  linha('a map folder', sha('pasta-mapa'), { filepath: { a: 1 } }, false),

  // ── the file of a conversation: Mensagens read as well ──────────────────
  linha(
    'chat_<128 hex> under chat',
    chatArquivoId(sha('chat-namespace')),
    { filepath: 'chat' },
    true,
  ),
  linha('a wa_ id under whatsapp/<conta>', ID_WHATSAPP, { filepath: 'whatsapp/c1' }, true),
  linha(
    'a record under mercado-livre/<conta>/packs/<pack>',
    ID_MERCADO_LIVRE,
    { filepath: 'mercado-livre/c1/packs/9' },
    true,
  ),
  linha(
    'a record under mercado-livre/<conta>/claims/<claim>',
    sha256('mercado-livre-claim'),
    { filepath: 'mercado-livre/c1/claims/7' },
    true,
  ),
  linha(
    'a legacy bare hash under whatsapp/<conta>/<conversa>',
    sha('legado-whatsapp'),
    { filepath: 'whatsapp/c1/conv1' },
    true,
  ),
  linha(
    'a legacy id stamped acesso: mensagem',
    sha('carimbado'),
    { filepath: 'media', acesso: 'mensagem' },
    true,
  ),
  linha(
    'a stamped record with no folder',
    sha('carimbado-sem-pasta'),
    { acesso: 'mensagem' },
    true,
  ),
  linha('the folder whatsapp itself', sha('pasta-whatsapp-exata'), { filepath: 'whatsapp' }, true),
  linha(
    'the folder mercado-livre itself',
    sha('pasta-ml-exata'),
    { filepath: 'mercado-livre' },
    true,
  ),

  // ── never created: judged by the id alone ───────────────────────────────
  linha('a missing derivative id', derivativeArquivoId('p1', HASH_PRODUTO, '200'), null, false),
  linha('a missing bare hash', sha('nunca-criado'), null, false),
  linha('a missing chat_<128 hex>', ID_CHAT_AUSENTE, null, true),
  linha('a missing wa_ id', whatsappArquivoId('zzz'), null, true),
  linha('a missing id that is only the wa_ prefix', whatsappArquivoId(''), null, true),
  linha(
    'a missing chat_ with 127 hex',
    `chat_${sha('nunca-criado-chat').slice(0, 127)}`,
    null,
    false,
  ),
  linha('a missing xchat_<128 hex>', `xchat_${sha('nunca-criado-chat')}`, null, false),
  linha(
    'a missing chat_ with upper-case hex',
    `chat_${sha('nunca-criado-chat').toUpperCase()}`,
    null,
    false,
  ),
  linha('a missing id "wa"', 'wa', null, false),
  linha('a missing WA_ id', 'WA_zzz', null, false),
];

const GUARDADAS = LINHAS.filter((l) => l.data !== null);

interface Usuario {
  quem: string;
  /** `null` = signed out. */
  claims: Record<string, unknown> | null;
  /** May this user `get` the row? */
  le: (l: Linha) => boolean;
  /** May this user list or query the collection? */
  lista: boolean;
}

const soCatalogo = (l: Linha): boolean => !l.mensagem;

const USUARIOS: Usuario[] = [
  {
    quem: 'Arquivos read only',
    claims: rulesClaimsFromBits(PERM.arquivo.read),
    le: soCatalogo,
    lista: false,
  },
  {
    quem: 'Arquivos read and Mensagens read',
    claims: rulesClaimsFromBits(PERM.arquivo.read | PERM.mensagem.read),
    le: () => true,
    lista: true,
  },
  {
    quem: 'Mensagens read only',
    claims: rulesClaimsFromBits(PERM.mensagem.read),
    le: () => false,
    lista: false,
  },
  { quem: 'neither permission', claims: {}, le: () => false, lista: false },
  { quem: 'signed out', claims: null, le: () => false, lista: false },
  { quem: 'super user', claims: { su: true }, le: () => true, lista: true },
  // Near-misses of the Mensagens READ claim: another action of the same domain,
  // and the read action of the neighbouring Conversas (`chat`) domain.
  {
    quem: 'Arquivos read and Mensagens write, not read',
    claims: rulesClaimsFromBits(PERM.arquivo.read | PERM.mensagem.write | PERM.mensagem.delete),
    le: soCatalogo,
    lista: false,
  },
  {
    quem: 'Arquivos read and Conversas read',
    claims: rulesClaimsFromBits(PERM.arquivo.read | PERM.chat.read),
    le: soCatalogo,
    lista: false,
  },
  // …and of the Arquivos READ claim.
  {
    quem: 'Arquivos write and Mensagens read, no Arquivos read',
    claims: rulesClaimsFromBits(PERM.arquivo.write | PERM.arquivo.delete | PERM.mensagem.read),
    le: () => false,
    lista: false,
  },
];

const CONSULTAS: Array<{ consulta: string; correr: (fs: Firestore) => Promise<unknown> }> = [
  {
    consulta: 'the whole collection',
    correr: (fs) => getDocs(collection(fs, ARQUIVOS_COLLECTION)),
  },
  {
    // Rules are not filters: a query that names only catalogue records is still
    // a list, and a list is decided from the request alone.
    consulta: 'catalogue records by id (in)',
    correr: (fs) =>
      getDocs(
        query(
          collection(fs, ARQUIVOS_COLLECTION),
          where(documentId(), 'in', [ID_PRODUTO, ID_LEGADO_MEDIA]),
        ),
      ),
  },
  {
    consulta: 'one catalogue record by id (==)',
    correr: (fs) =>
      getDocs(query(collection(fs, ARQUIVOS_COLLECTION), where(documentId(), '==', ID_PRODUTO))),
  },
  {
    consulta: 'one product folder',
    correr: (fs) =>
      getDocs(
        query(
          collection(fs, ARQUIVOS_COLLECTION),
          where('filepath', '==', 'produtos/p1/originals'),
        ),
      ),
  },
  {
    consulta: 'the first record (limit 1)',
    correr: (fs) => getDocs(query(collection(fs, ARQUIVOS_COLLECTION), limit(1))),
  },
  {
    consulta: 'a count',
    correr: (fs) => getCountFromServer(collection(fs, ARQUIVOS_COLLECTION)),
  },
];

describe('arquivos read guard: the table', () => {
  // Runs with or without the emulator: it is what makes the columns below mean
  // the same thing to the classifier and to the rule.
  it('agrees with the classifier, row by row', () => {
    for (const l of LINHAS) {
      expect(arquivoDeMensagem(l.id, l.data), l.nome).toBe(l.mensagem);
    }
  });

  it('holds both sides of every signal', () => {
    expect(new Set(LINHAS.map((l) => l.id)).size).toBe(LINHAS.length);
    expect(new Set(LINHAS.map((l) => l.nome)).size).toBe(LINHAS.length);
    const conta = (guardada: boolean, mensagem: boolean): number =>
      LINHAS.filter((l) => (l.data !== null) === guardada && l.mensagem === mensagem).length;
    expect(conta(true, true)).toBe(9);
    expect(conta(true, false)).toBe(24);
    expect(conta(false, true)).toBe(3);
    expect(conta(false, false)).toBe(7);
  });
});

describe.skipIf(!EMULATED).each(RULESETS)(
  'arquivos: who reads the file of a conversation ($ficheiro)',
  ({ criar }) => {
    let env: RulesTestEnvironment;
    const clientes = new Map<string, Firestore>();

    /** One client per user, reused: this block only reads. */
    function db(usuario: Usuario): Firestore {
      const existente = clientes.get(usuario.quem);
      if (existente) return existente;
      const ctx =
        usuario.claims === null
          ? env.unauthenticatedContext()
          : env.authenticatedContext(`u${String(clientes.size)}`, usuario.claims);
      const fs = ctx.firestore() as unknown as Firestore;
      clientes.set(usuario.quem, fs);
      return fs;
    }

    beforeAll(async () => {
      env = await criar();
      await env.clearFirestore();
      await env.withSecurityRulesDisabled(async (ctx) => {
        const fs = ctx.firestore() as unknown as Firestore;
        for (const l of GUARDADAS) await setDoc(doc(fs, ARQUIVOS_COLLECTION, l.id), l.data ?? {});
      });
    });

    afterAll(async () => {
      await env?.cleanup();
    });

    describe.each(USUARIOS)('$quem', (usuario) => {
      it.each(LINHAS)('get: $nome', async (l) => {
        const leitura = getDoc(doc(db(usuario), ARQUIVOS_COLLECTION, l.id));
        if (usuario.le(l)) {
          const snap = await assertSucceeds(leitura);
          expect(snap.exists()).toBe(l.data !== null);
        } else {
          await assertFails(leitura);
        }
      });

      it.each(CONSULTAS)('list: $consulta', async ({ correr }) => {
        const leitura = correr(db(usuario));
        await (usuario.lista ? assertSucceeds(leitura) : assertFails(leitura));
      });

      // No collection-group rule exists for `arquivos`, so that query shape is
      // not a second way to list the collection — for a super user either.
      it('list: the collection group is refused', async () => {
        await assertFails(getDocs(collectionGroup(db(usuario), ARQUIVOS_COLLECTION)));
      });
    });

    it('a user who may list reads every stored record', async () => {
      for (const usuario of USUARIOS.filter((u) => u.lista)) {
        const snap = await getDocs(collection(db(usuario), ARQUIVOS_COLLECTION));
        expect(snap.size, usuario.quem).toBe(GUARDADAS.length);
      }
      // Near-miss: the matrix does hold users on both sides of that filter.
      expect(USUARIOS.filter((u) => u.lista).map((u) => u.quem)).toEqual([
        'Arquivos read and Mensagens read',
        'super user',
      ]);
    });

    it('a transaction read follows the get rule', async () => {
      const ler = (usuario: Usuario, id: string): Promise<unknown> =>
        runTransaction(db(usuario), (tx) => tx.get(doc(db(usuario), ARQUIVOS_COLLECTION, id)));
      const [soArquivos, ambos] = USUARIOS;
      if (!soArquivos || !ambos) throw new RangeError('the user table lost its first two rows');

      await assertSucceeds(ler(soArquivos, ID_PRODUTO));
      await assertSucceeds(ler(soArquivos, derivativeArquivoId('p1', HASH_PRODUTO, '200')));
      await assertFails(ler(soArquivos, ID_WHATSAPP));
      await assertFails(ler(soArquivos, ID_MERCADO_LIVRE));
      await assertFails(ler(soArquivos, ID_CHAT_AUSENTE));
      for (const id of [ID_PRODUTO, ID_WHATSAPP, ID_MERCADO_LIVRE, ID_CHAT_AUSENTE]) {
        await assertSucceeds(ler(ambos, id));
      }
    });
  },
);

describe.skipIf(!EMULATED).each(RULESETS)(
  'arquivos: an open listener of a user without Mensagens read ($ficheiro)',
  ({ criar }) => {
    let env: RulesTestEnvironment;
    const paradas: Array<() => void> = [];

    type Evento = { existe: boolean } | { erro: string };

    /** Listens to one record as a user with Arquivos read only. */
    function escutar(id: string): Evento[] {
      const fs = env
        .authenticatedContext(`u${Math.random().toString(36).slice(2)}`, {
          ...rulesClaimsFromBits(PERM.arquivo.read),
        })
        .firestore() as unknown as Firestore;
      const eventos: Evento[] = [];
      paradas.push(
        onSnapshot(
          doc(fs, ARQUIVOS_COLLECTION, id),
          (snap) => eventos.push({ existe: snap.exists() }),
          (err) => eventos.push({ erro: err.code }),
        ),
      );
      return eventos;
    }

    const chegaram = (eventos: Evento[], quantos: number): Promise<void> =>
      vi.waitFor(() => expect(eventos).toHaveLength(quantos), { timeout: 15_000, interval: 50 });

    async function comoServidor(escrever: (fs: Firestore) => Promise<void>): Promise<void> {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await escrever(ctx.firestore() as unknown as Firestore);
      });
    }

    beforeAll(async () => {
      env = await criar();
    });

    beforeEach(async () => {
      await env.clearFirestore();
    });

    afterAll(async () => {
      for (const parar of paradas) parar();
      await env?.cleanup();
    });

    it('ends when the record it watches is stamped as the file of a conversation', async () => {
      const id = sha('legado-escutado');
      await comoServidor((fs) =>
        setDoc(doc(fs, ARQUIVOS_COLLECTION, id), { filepath: 'media', filename: 'arquivo' }),
      );
      const eventos = escutar(id);
      await chegaram(eventos, 1);
      await comoServidor((fs) =>
        updateDoc(doc(fs, ARQUIVOS_COLLECTION, id), {
          [ARQUIVO_ACESSO_FIELD]: ARQUIVO_ACESSO.mensagem,
        }),
      );
      await chegaram(eventos, 2);
      expect(eventos).toEqual([{ existe: true }, { erro: 'permission-denied' }]);
    });

    it('ends when a missing record is created under a conversation folder', async () => {
      const id = sha('ausente-escutado');
      const eventos = escutar(id);
      await chegaram(eventos, 1);
      await comoServidor((fs) =>
        setDoc(doc(fs, ARQUIVOS_COLLECTION, id), {
          filepath: 'whatsapp/c1/conv1',
          filename: 'arquivo',
        }),
      );
      await chegaram(eventos, 2);
      expect(eventos).toEqual([{ existe: false }, { erro: 'permission-denied' }]);
    });

    // Near-misses: the same two changes on catalogue content keep the listener.
    it('stays open while a missing derivative is created', async () => {
      const id = derivativeArquivoId('p1', HASH_PRODUTO, '200');
      const eventos = escutar(id);
      await chegaram(eventos, 1);
      await comoServidor((fs) =>
        setDoc(
          doc(fs, ARQUIVOS_COLLECTION, id),
          split(productDerivativePath('p1', HASH_PRODUTO, '200')),
        ),
      );
      await chegaram(eventos, 2);
      expect(eventos).toEqual([{ existe: false }, { existe: true }]);
    });

    it('stays open while a catalogue record changes in any other field', async () => {
      const id = sha('legado-escutado-2');
      await comoServidor((fs) =>
        setDoc(doc(fs, ARQUIVOS_COLLECTION, id), { filepath: 'media', filename: 'arquivo' }),
      );
      const eventos = escutar(id);
      await chegaram(eventos, 1);
      await comoServidor((fs) =>
        updateDoc(doc(fs, ARQUIVOS_COLLECTION, id), { url: 'https://example.invalid/u' }),
      );
      await chegaram(eventos, 2);
      expect(eventos).toEqual([{ existe: true }, { existe: true }]);
    });
  },
);

/**
 * The `acesso` marker decides who reads a stored record, so it is server-only
 * (`arquivoMeta.serverOwnedFields`): only the Admin SDK, which rules do not
 * govern, writes it. No client may set, change or remove it — a super user
 * included, because the guard sits outside the su branch.
 */
const ESCRITORES: Array<{ quem: string; claims: Record<string, unknown> }> = [
  { quem: 'Arquivos write', claims: WRITER },
  {
    quem: 'Arquivos and Mensagens, every action',
    claims: rulesClaimsFromBits(
      PERM.arquivo.read |
        PERM.arquivo.write |
        PERM.arquivo.delete |
        PERM.mensagem.read |
        PERM.mensagem.write |
        PERM.mensagem.delete,
    ),
  },
  { quem: 'every permission bit', claims: SUPERUSER },
  { quem: 'super user', claims: { su: true } },
];

describe.skipIf(!EMULATED).each(RULESETS)(
  'arquivos: the acesso marker is server-only ($ficheiro)',
  ({ criar }) => {
    let env: RulesTestEnvironment;

    function ref(claims: Record<string, unknown>, id: string) {
      const uid = `u${Math.random().toString(36).slice(2)}`;
      const fs = env.authenticatedContext(uid, claims).firestore() as unknown as Firestore;
      return doc(fs, ARQUIVOS_COLLECTION, id);
    }

    async function seed(id: string, data: Record<string, unknown>): Promise<void> {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore() as unknown as Firestore, ARQUIVOS_COLLECTION, id), data);
      });
    }

    const CARIMBO = { [ARQUIVO_ACESSO_FIELD]: ARQUIVO_ACESSO.mensagem };
    /** A legacy record: bare hash, generic folder. */
    const legado = anchor(mediaPath(H, 'png'), { uploadState: null });

    beforeAll(async () => {
      env = await criar();
    });

    beforeEach(async () => {
      await env.clearFirestore();
    });

    afterAll(async () => {
      await env?.cleanup();
    });

    describe.each(ESCRITORES)('$quem', ({ claims }) => {
      it('create: refused with a marker, allowed without one', async () => {
        const produto = productArquivoId('P1', H);
        const original = anchor(productOriginalPath('P1', H, 'png'));
        const composer = anchor(chatMediaPath(H2, 'png'));
        await assertFails(setDoc(ref(claims, produto), { ...original, ...CARIMBO }));
        await assertFails(setDoc(ref(claims, produto), { ...original, acesso: 'publico' }));
        await assertFails(setDoc(ref(claims, produto), { ...original, acesso: true }));
        await assertFails(setDoc(ref(claims, chatArquivoId(H2)), { ...composer, ...CARIMBO }));
        // Near-misses: the same documents without the key, and with the null
        // the classifier reads as "no marker".
        await assertSucceeds(setDoc(ref(claims, produto), original));
        await assertSucceeds(setDoc(ref(claims, chatArquivoId(H2)), { ...composer, acesso: null }));
      });

      it('update: refused when it sets the marker', async () => {
        await seed(H, legado);
        await assertFails(updateDoc(ref(claims, H), CARIMBO));
        await assertFails(updateDoc(ref(claims, H), { ...CARIMBO, url: 'https://x/y' }));
        await assertFails(updateDoc(ref(claims, H), { acesso: null }));
        await assertFails(setDoc(ref(claims, H), { ...legado, ...CARIMBO }));
        // Near-miss: the heal every client writer does on a legacy record.
        await assertSucceeds(updateDoc(ref(claims, H), { url: 'https://x/y' }));
      });

      it('update: refused when it changes the marker', async () => {
        await seed(H, { ...legado, ...CARIMBO });
        await assertFails(updateDoc(ref(claims, H), { acesso: 'Mensagem' }));
        await assertFails(updateDoc(ref(claims, H), { acesso: 'publico' }));
        await assertFails(updateDoc(ref(claims, H), { acesso: null }));
        await assertFails(updateDoc(ref(claims, H), { acesso: true, url: 'https://x/y' }));
        // Near-misses: another field of the stamped record, and a write that
        // carries the SAME marker (not a change).
        await assertSucceeds(updateDoc(ref(claims, H), { url: 'https://x/y' }));
        await assertSucceeds(updateDoc(ref(claims, H), { ...CARIMBO, resizeState: 'pending' }));
      });

      it('update: refused when it removes the marker', async () => {
        await seed(H, { ...legado, ...CARIMBO });
        await assertFails(updateDoc(ref(claims, H), { acesso: deleteField() }));
        await assertFails(updateDoc(ref(claims, H), { acesso: deleteField(), url: 'https://x' }));
        // A full overwrite that leaves the key out removes it.
        await assertFails(setDoc(ref(claims, H), { ...legado, url: 'https://x/y' }));
        // Near-miss: a full overwrite that carries what was read (the schema
        // keeps the key through a parse) is not a removal.
        await assertSucceeds(setDoc(ref(claims, H), { ...legado, ...CARIMBO, url: 'https://x/y' }));
      });
    });

    it('a stamped record is still deleted with the Arquivos delete permission', async () => {
      const [semDelete, comDelete] = ESCRITORES;
      if (!semDelete || !comDelete) throw new RangeError('the writer table lost its first rows');
      await seed(H, { ...legado, ...CARIMBO });
      await assertFails(deleteDoc(ref(semDelete.claims, H)));
      await assertSucceeds(deleteDoc(ref(comDelete.claims, H)));
    });
  },
);
