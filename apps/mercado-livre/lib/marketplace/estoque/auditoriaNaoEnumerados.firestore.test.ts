/**
 * The monthly link audit (#1200) against a REAL Firestore (the emulator lane).
 *
 * `auditoriaNaoEnumerados.test.ts` pins every decision through injected seams and
 * a FakeDb that agrees with its author by construction. What only a real
 * Firestore can show is that the pieces the audit is BUILT from behave the way
 * those decisions assume:
 *
 *  - the shared walk pages a real COLLECTION GROUP across real keyset cursors
 *    (`pageLimit: 2`, so every test crosses several pages) and drains — one
 *    stored ref form at a time, each `contaOuterRef ==` from its own cursor;
 *  - the tier-1 heal really adds the conta inside a real transaction, KEEPING the
 *    array's other entries — and really refuses when the only link closed after
 *    the walk read it;
 *  - `escreverAviso` really creates the row and `resolverAviso` really resolves it;
 *  - the run's ONE open-avisos read (`resolvidoEm == null`) lists real OPEN rows
 *    only — a row `resolverAviso` closed is gone from it, and so is a row with no
 *    `resolvidoEm` at all (an equality matches no absent field) — and the
 *    in-memory filter keeps exactly one conta's rows of this tipo and canal: a
 *    malformed id and a conta whose id merely STARTS with this one's (`X` vs
 *    `X2`) are never touched;
 *  - the pre-resolve re-read sees a link created after the walk drained;
 *  - the read really projects `canal`, so the inactive-conta pass closes an ML
 *    row and leaves another channel's row of the same tipo open.
 *
 * Every query on this path is CLASSIC (the walk, the re-read, the open-avisos
 * read), so all of it runs in the emulator — no pipeline anywhere.
 *
 * ⚠️ The conta enumeration is COLLECTION-WIDE (`tipo` + `ativo`), so a fresh
 * random id buys no isolation there: `beforeEach` purges `integracao` (the
 * `notificacao.firestore.test.ts` precedent) and this tipo's avisos (the
 * inactive-conta pass judges every open row of the tipo). The open-avisos read
 * spans EVERY tipo, so its assertions are scoped to this test's own random ids. ⚠️ `db` comes from the production
 * accessor, and every test carries a POSITIVE existence assertion — in the
 * emulator a mis-targeted database silently auto-creates, so "not found"
 * assertions alone would pass against the wrong one.
 */
import { randomUUID } from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/logger';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { escreverAviso, resolverAviso } from '@delfrance/data/admin/avisos';
import {
  avisoCollection,
  integracaoCollection,
  produtoCollection,
  produtoMercadoLivreLinkCollection,
} from '@delfrance/data/admin/collections';
import {
  CANAL_AVISO,
  INTEGRACAO_TIPO,
  SEVERIDADE_AVISO,
  SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO,
  TIPO_AVISO,
  chaveDeAviso,
} from '@delfrance/schemas';

import { getAdminFirestore } from '@/lib/firebase/admin';

import { adicionarContaSeViva, contaRefForms } from '../anuncios/integracoesComProduto';
import {
  CODIGO_NAO_ENUMERADO,
  type CodigoNaoEnumerado,
  type LinkNaoEnumerado,
  type LinksNaoEnumeradosPage,
  reclassificarProdutoNaoEnumerado,
  type FetchLinksNaoEnumeradosPage,
  fetchLinksNaoEnumeradosPage,
} from '../anuncios/linksNaoEnumerados';
import { STOCK_SYNC_FLAG_ENV } from './bulkEstoquePlan';
import {
  RESOLUCAO_AUDITORIA,
  avisosDaConta,
  chaveDoAviso,
  classificarAvisosAbertos,
  listarAvisosAbertos,
  planoDoAviso,
  runAuditoriaNaoEnumerados,
} from './auditoriaNaoEnumerados';

import {
  AVISO,
  AVISOS_ABERTOS,
  AVISOS_RESOLVIDOS,
  CAMINHOS_DE_X,
  FORMAS_DE_X,
  OUTRA,
  P,
  PAGINA,
  RESOLVIDO_SENTINELA_US,
  RUN,
  X,
  X2,
  contasDo,
  limpar,
  semearAvisos,
  semearProdutosELinks,
  sobras,
} from './auditoriaNaoEnumerados.fixture';

const EMULATED = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const TIPO = TIPO_AVISO.anuncioForaDaSincronizacao;

function db(): Firestore {
  return getAdminFirestore();
}

async function purge(): Promise<void> {
  const contas = await integracaoCollection.ref(db(), {}).listDocuments();
  await Promise.all(contas.map((r) => r.delete()));
  const avisos = await avisoCollection.ref(db(), {}).listDocuments();
  await Promise.all(avisos.filter((r) => r.id.startsWith(TIPO)).map((r) => r.delete()));
}

async function conta(id: string): Promise<void> {
  await integracaoCollection
    .docRef(db(), {}, id)
    .set({ tipo: INTEGRACAO_TIPO.mercadoLivre, ativo: true, nome: id });
}

async function produto(id: string, data: { paiId: string | null; contas: string[] }) {
  await produtoCollection
    .docRef(db(), {}, id)
    .set({ nome: id, paiId: data.paiId, integracoesComProduto: data.contas });
}

/** A link on `produtoId`, using ref form `forma` (0 = `documents/…`, 1 = bare). */
async function link(
  produtoId: string,
  linkId: string,
  data: { conta: string; itemId: string; estado: string; forma?: 0 | 1 },
): Promise<void> {
  await produtoMercadoLivreLinkCollection.docRef(db(), { produtoId }, linkId).set({
    id: data.itemId,
    estado: data.estado,
    contaOuterRef: contaRefForms(data.conta)[data.forma ?? 0],
  });
}

/** An open row exactly as the audit itself would have raised it last month. */
async function avisoAberto(
  integracaoId: string,
  produtoId: string,
  itemIds: string[],
): Promise<void> {
  await escreverAviso(
    db(),
    planoDoAviso(
      integracaoId,
      produtoId,
      SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.linkEmVariacao,
      new Set(itemIds),
    ),
    { increment: (by) => FieldValue.increment(by), agoraUs: 1_000_000 },
  );
}

async function lerAviso(chave: string) {
  const snap = await avisoCollection.docRef(db(), {}, chave).get();
  return { exists: snap.exists, data: snap.data() as Record<string, unknown> | undefined };
}

async function lerContas(produtoId: string): Promise<unknown> {
  const snap = await produtoCollection.docRef(db(), {}, produtoId).get();
  return (snap.data() as Record<string, unknown> | undefined)?.integracoesComProduto;
}

/**
 * The real walk, plus a hook that runs once, right after conta `alvo`'s walk
 * drains — its LAST ref form, since the walk drains them one after the other.
 */
function walkComGancho(alvo: string, gancho: () => Promise<void>): FetchLinksNaoEnumeradosPage {
  let disparado = false;
  const ultimaForma = contaRefForms(alvo).at(-1);
  return async (firestore, args) => {
    const page = await fetchLinksNaoEnumeradosPage(firestore, args);
    if (
      args.integracaoId === alvo &&
      args.contaRef === ultimaForma &&
      page.nextAfterLinkPath == null &&
      !disparado
    ) {
      disparado = true;
      await gancho();
    }
    return page;
  };
}

describe.skipIf(!EMULATED)('the monthly link audit (Firestore emulator)', () => {
  beforeEach(async () => {
    process.env[STOCK_SYNC_FLAG_ENV] = '1';
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    await purge();
  });

  afterEach(() => {
    delete process.env[STOCK_SYNC_FLAG_ENV];
    vi.restoreAllMocks();
  });

  it('⭐ walks real pages, heals class 2 keeping the array, raises, resolves — and touches no row but its own', async () => {
    const u = randomUUID().replace(/-/g, '');
    const X = `aud${u}`;
    // Shares X's whole id as a PREFIX: only comparing the id's conta segment
    // WHOLE keeps `<tipo>:X2:…` out of X's rows.
    const X2 = `${X}2`;
    await conta(X);
    await conta(X2);
    const p = (s: string) => `p${u}${s}`;

    // Class 2: an anchor carrying ANOTHER conta but not X → healed, entry kept.
    await produto(p('A'), { paiId: null, contas: ['outra-conta'] });
    await link(p('A'), 'l1', { conta: X, itemId: 'MLB-A', estado: 'a', forma: 0 });
    await link(p('A'), 'l2', { conta: X, itemId: 'MLB-A-velho', estado: 'c', forma: 1 });
    // Class 3: a live link on a variation child → a NEW aviso.
    await produto(p('B'), { paiId: `pai${u}`, contas: [] });
    await link(p('B'), 'l1', { conta: X, itemId: 'MLB-B', estado: 'a', forma: 1 });
    // Closed history on a child: the noise guard, never a finding.
    await produto(p('C'), { paiId: `pai${u}`, contas: [] });
    await link(p('C'), 'l1', { conta: X, itemId: 'MLB-C', estado: 'c' });
    // Open last month, fixed since: resolved.
    await avisoAberto(X, p('D'), ['MLB-D']);
    // Open last month, its child link created AFTER this walk drained (below):
    // the re-read sees it, so it must stay open.
    await produto(p('E'), { paiId: `pai${u}`, contas: [] });
    await avisoAberto(X, p('E'), ['MLB-E']);
    // An OPEN row of this tipo and canal whose id this producer never writes
    // (`<tipo>:X;` — two segments): listed, and still never X's.
    const foraDoFormato = `${chaveDeAviso({ tipo: TIPO, conta: X })};`;
    await avisoCollection.docRef(db(), {}, foraDoFormato).set(
      avisoCollection.parse({
        tipo: TIPO,
        severidade: SEVERIDADE_AVISO.atencao,
        canal: CANAL_AVISO.mercadoLivre,
        criadoEm: 1_000_000,
        atualizadoEm: 1_000_000,
      }),
    );
    // X2's own still-current finding and its row, raised last month.
    await produto(p('G'), { paiId: `pai${u}`, contas: [] });
    await link(p('G'), 'l1', { conta: X2, itemId: 'MLB-G', estado: 'a' });
    await avisoAberto(X2, p('G'), ['MLB-G']);
    const x2Antes = await lerAviso(chaveDoAviso(X2, p('G')));

    const result = await runAuditoriaNaoEnumerados(db(), {
      agora: () => Date.now(),
      pageLimit: 2,
      fetchPage: walkComGancho(X, () =>
        link(p('E'), 'l1', { conta: X, itemId: 'MLB-E', estado: 'a' }),
      ),
    });

    expect(result.enabled).toBe(true);
    const rx = result.contas.find((c) => c.integracaoId === X)!;
    // 4 links of X, two per ref form, at pageLimit 2: per form one FULL page,
    // then an empty one that drains.
    expect(rx).toMatchObject({
      truncada: null,
      error: null,
      paginas: 4,
      linksLidos: 4,
      curados: 1,
      curasSemEfeito: 0,
      resolvidos: 1,
      mantidos: 1,
      avisos: { criado: 1, repetido: 0, reaberto: 0, ignorado: 0 },
    });

    // The heal: X added, the other conta's entry kept.
    expect(await lerContas(p('A'))).toEqual(['outra-conta', X]);

    // The new aviso, created for real.
    const b = await lerAviso(chaveDoAviso(X, p('B')));
    expect(b.exists).toBe(true);
    expect(b.data).toMatchObject({
      tipo: TIPO,
      severidade: 'atencao',
      canal: 'mercadoLivre',
      params: { situacao: 'link-em-variacao', anuncio: 'MLB-B', anuncios: 1 },
      motivo: 'link-em-variacao',
      urlInterna: { rota: `/produtos/${p('B')}` },
      resolvidoEm: null,
      ocorrencias: 1,
    });
    expect(b.data!.relogioEvento).toBeNull();
    // No aviso for the healed produto, nor for closed history.
    expect((await lerAviso(chaveDoAviso(X, p('A')))).exists).toBe(false);
    expect((await lerAviso(chaveDoAviso(X, p('C')))).exists).toBe(false);

    // Resolved for real, with the producer's motivo.
    const d = await lerAviso(chaveDoAviso(X, p('D')));
    expect(d.data).toMatchObject({ resolucaoMotivo: RESOLUCAO_AUDITORIA.naoEncontrado });
    expect(typeof d.data!.resolvidoEm).toBe('number');
    // Re-read found the late link: still open.
    expect((await lerAviso(chaveDoAviso(X, p('E')))).data).toMatchObject({ resolvidoEm: null });
    // The malformed id and the prefix-sharing conta: byte-for-byte untouched.
    expect((await lerAviso(foraDoFormato)).data).toMatchObject({
      resolvidoEm: null,
      ocorrencias: 1,
    });
    expect(await lerAviso(chaveDoAviso(X2, p('G')))).toEqual(x2Antes);
    expect(result.inativasResolvidas).toBe(0);
  });

  it('the open-avisos read on real docs: OPEN rows only, of every tipo — and the in-memory filter keeps exactly one conta’s', async () => {
    const u = randomUUID().replace(/-/g, '');
    const X = `aud${u}`;
    await avisoAberto(X, 'p1', ['MLB1']);
    await avisoAberto(X, 'p2', ['MLB2']);
    // Resolved for real: `resolverAviso` stamps a number, so the read drops it.
    await avisoAberto(X, 'p3', ['MLB3']);
    expect(await resolverAviso(db(), chaveDoAviso(X, 'p3'), 'teste', { agoraUs: 2_000_000 })).toBe(
      true,
    );
    // Prefix-sharing contas.
    await avisoAberto(`${X}2`, 'p4', ['MLB4']);
    await avisoAberto(`${X}0`, 'p5', ['MLB5']);
    // This tipo and canal, ids this producer never writes.
    const prefixo = chaveDeAviso({ tipo: TIPO, conta: X });
    const malformados = [prefixo, `${prefixo};`, `${chaveDoAviso(X, 'p6')}:x`];
    for (const id of malformados) {
      await avisoCollection.docRef(db(), {}, id).set(
        avisoCollection.parse({
          tipo: TIPO,
          severidade: SEVERIDADE_AVISO.atencao,
          canal: CANAL_AVISO.mercadoLivre,
          criadoEm: 1,
          atualizadoEm: 1,
        }),
      );
    }
    // ANOTHER tipo, open, under X's id shape.
    const outroTipo = chaveDeAviso({
      tipo: TIPO_AVISO.estoqueAcimaDoDisponivel,
      conta: X,
      entidade: 'p7',
    });
    await escreverAviso(
      db(),
      {
        tipo: TIPO_AVISO.estoqueAcimaDoDisponivel,
        conta: X,
        entidade: 'p7',
        severidade: SEVERIDADE_AVISO.atencao,
        canal: CANAL_AVISO.mercadoLivre,
      },
      { increment: (by) => FieldValue.increment(by), agoraUs: 1_000_000 },
    );
    // No `resolvidoEm` at all — a shape no writer produces (every create and
    // reopen stamps `null` explicitly): an equality matches no ABSENT field.
    const semCampo = chaveDoAviso(X, 'p8');
    await avisoCollection
      .docRef(db(), {}, semCampo)
      .set({ tipo: TIPO, severidade: SEVERIDADE_AVISO.atencao, canal: CANAL_AVISO.mercadoLivre });

    const { linhas, truncada } = await listarAvisosAbertos(db());
    const meus = linhas.filter((l) => l.chave.includes(u));

    expect(truncada).toBe(false);
    expect(meus.map((l) => l.chave).sort()).toEqual(
      [
        chaveDoAviso(X, 'p1'),
        chaveDoAviso(X, 'p2'),
        chaveDoAviso(`${X}2`, 'p4'),
        chaveDoAviso(`${X}0`, 'p5'),
        ...malformados,
        outroTipo,
      ].sort(),
    );
    expect(meus.find((l) => l.chave === outroTipo)).toMatchObject({
      tipo: TIPO_AVISO.estoqueAcimaDoDisponivel,
      canal: CANAL_AVISO.mercadoLivre,
    });

    const { doProdutor, foraDoFormato } = classificarAvisosAbertos(meus);
    // Sorted: with no `orderBy` the read promises no order (Enterprise gives none).
    expect([...avisosDaConta(doProdutor, X)].sort((a, b) => (a.chave < b.chave ? -1 : 1))).toEqual([
      {
        chave: chaveDoAviso(X, 'p1'),
        prefixo,
        produtoId: 'p1',
        params: { situacao: 'link-em-variacao', anuncio: 'MLB1', anuncios: 1 },
      },
      {
        chave: chaveDoAviso(X, 'p2'),
        prefixo,
        produtoId: 'p2',
        params: { situacao: 'link-em-variacao', anuncio: 'MLB2', anuncios: 1 },
      },
    ]);
    expect(foraDoFormato.sort()).toEqual([...malformados].sort());
    // The rows the read leaves out EXIST — otherwise their absence proves nothing.
    expect((await lerAviso(chaveDoAviso(X, 'p3'))).data).toMatchObject({
      resolucaoMotivo: 'teste',
    });
    expect((await lerAviso(semCampo)).exists).toBe(true);
  });

  it('the tier-1 guard on a real transaction: a link closed after the walk read it is NOT healed', async () => {
    const u = randomUUID().replace(/-/g, '');
    const X = `aud${u}`;
    await conta(X);
    const pA = `p${u}A`;
    await produto(pA, { paiId: null, contas: ['outra-conta'] });
    await link(pA, 'l1', { conta: X, itemId: 'MLB-A', estado: 'a' });

    const result = await runAuditoriaNaoEnumerados(db(), {
      agora: () => Date.now(),
      pageLimit: 2,
      // The listing closes between the walk's read and the heal.
      fetchPage: walkComGancho(X, () => link(pA, 'l1', { conta: X, itemId: 'MLB-A', estado: 'c' })),
    });

    expect(result.contas.find((c) => c.integracaoId === X)).toMatchObject({
      curados: 0,
      curasSemEfeito: 1,
    });
    expect(await lerContas(pA)).toEqual(['outra-conta']);
  });

  it('closes the rows of a conta that is no longer an active integração — never another channel’s', async () => {
    const u = randomUUID().replace(/-/g, '');
    const ativa = `aud${u}`;
    const inativa = `aud${u}off`;
    const lojaShopee = `aud${u}shp`;
    await conta(ativa);
    await integracaoCollection
      .docRef(db(), {}, inativa)
      .set({ tipo: INTEGRACAO_TIPO.mercadoLivre, ativo: false, nome: inativa });
    await avisoAberto(inativa, 'p1', ['MLB1']);
    // The same channel-neutral tipo raised by ANOTHER channel: its conta is never
    // an ML integração, and only the stored `canal` — projected by the real
    // open-avisos read — keeps this pass off it.
    await escreverAviso(
      db(),
      {
        ...planoDoAviso(
          lojaShopee,
          'p2',
          SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.linkEmVariacao,
          new Set(['SHP1']),
        ),
        canal: CANAL_AVISO.shopee,
      },
      { increment: (by) => FieldValue.increment(by), agoraUs: 1_000_000 },
    );

    const result = await runAuditoriaNaoEnumerados(db(), { agora: () => Date.now(), pageLimit: 2 });

    expect(result.inativasResolvidas).toBe(1);
    const row = await lerAviso(chaveDoAviso(inativa, 'p1'));
    expect(row.exists).toBe(true);
    expect(row.data).toMatchObject({ resolucaoMotivo: RESOLUCAO_AUDITORIA.contaInativa });
    const outroCanal = await lerAviso(chaveDoAviso(lojaShopee, 'p2'));
    expect(outroCanal.exists).toBe(true);
    expect(outroCanal.data).toMatchObject({ canal: 'shopee', resolvidoEm: null });
  });
});

/** What (a) must find and (b) must re-derive, per produto. `null` = clean / not a finding. */
const ESPERADO: Readonly<Record<string, CodigoNaoEnumerado | null>> = {
  [P.derivado]: CODIGO_NAO_ENUMERADO.contaForaDoProduto,
  [P.filho]: CODIGO_NAO_ENUMERADO.linkEmVariacao,
  [P.paiVazio]: CODIGO_NAO_ENUMERADO.paiIdInvalido,
  [P.saudavel]: null,
  [P.soFechado]: null,
  [P.nuncaPublicado]: null,
  [P.orfao]: CODIGO_NAO_ENUMERADO.produtoAusente,
};

describe.skipIf(!EMULATED)('link audit query behavior on Enterprise Firestore', () => {
  let db: Firestore;
  /** (a)'s outcome, for (b) to agree with. */
  let achadosDaVarredura: LinkNaoEnumerado[] | null = null;
  let limposDaVarredura: string[] | null = null;

  beforeAll(async () => {
    db = getAdminFirestore();
    await semearProdutosELinks(db);
    await semearAvisos(db);
    expect((await produtoCollection.docRef(db, {}, P.saudavel).get()).exists).toBe(true);
  });

  afterAll(async () => {
    if (db == null) return;
    await limpar(db);
    expect(await sobras(db)).toEqual([]);
  });

  async function exigirDeriva(): Promise<void> {
    expect(await contasDo(db, P.derivado)).toEqual([OUTRA]);
  }

  it('(a) drains the audit’s walk — one ref form at a time — over real cursors: every link exactly once, every finding classified', async () => {
    await exigirDeriva();

    const paginas: LinksNaoEnumeradosPage[] = [];
    for (const { ref, caminhos } of FORMAS_DE_X) {
      // Each form from ITS first page: a cursor belongs to the form that made it.
      const daForma: LinksNaoEnumeradosPage[] = [];
      let apos: string | null = null;
      for (let i = 0; i < 20; i += 1) {
        const pagina = await fetchLinksNaoEnumeradosPage(db, {
          integracaoId: X,
          contaRef: ref,
          pageLimit: PAGINA,
          afterLinkPath: apos,
        });
        daForma.push(pagina);
        if (pagina.nextAfterLinkPath == null) break;
        apos = pagina.nextAfterLinkPath;
      }
      // The cursors are this form's own sorted paths at every PAGINA-th step — the
      // walk resumed exactly after each REAL DocumentReference, never from the top,
      // and never into the other form's links.
      expect(
        daForma.map((p) => p.nextAfterLinkPath).filter((c) => c != null),
        `${ref}: the cursors`,
      ).toEqual(caminhos.filter((_, i) => (i + 1) % PAGINA === 0));
      // 4 links at 2 a page: two FULL pages, then the empty one that drains.
      expect(
        daForma.map((p) => p.lidos),
        `${ref}: links read per page`,
      ).toEqual([2, 2, 0]);
      paginas.push(...daForma);
    }

    const lidos = paginas.reduce((s, p) => s + p.lidos, 0);
    // EXACTLY the seeded count: fewer is a skipped page, more a repeated one —
    // or another conta's link (X2's sits on the same produto) admitted by `==`.
    expect(lidos, 'links read across the whole walk').toBe(CAMINHOS_DE_X.length);
    // The noise guard: the closed and never-published links are read, not inspected.
    expect(paginas.reduce((s, p) => s + p.inspecionados, 0)).toBe(5);
    expect(paginas.reduce((s, p) => s + p.produtosLidos, 0)).toBe(5);

    const achados = paginas
      .flatMap((p) => p.naoEnumerados)
      .sort((a, b) => (a.produtoId < b.produtoId ? -1 : 1));
    expect(achados).toEqual([
      { produtoId: P.derivado, itemId: 'MLB-A', code: CODIGO_NAO_ENUMERADO.contaForaDoProduto },
      { produtoId: P.filho, itemId: 'MLB-B', code: CODIGO_NAO_ENUMERADO.linkEmVariacao },
      { produtoId: P.paiVazio, itemId: 'MLB-C', code: CODIGO_NAO_ENUMERADO.paiIdInvalido },
      { produtoId: P.orfao, itemId: 'MLB-O', code: CODIGO_NAO_ENUMERADO.produtoAusente },
    ]);
    const limpos = paginas.flatMap((p) => p.limpos);
    expect(limpos, 'the healthy anchor is the walk’s only clean produto').toEqual([P.saudavel]);

    achadosDaVarredura = achados;
    limposDaVarredura = limpos;
  });

  it('(b) the pre-resolve re-read agrees with the walk, produto by produto', async () => {
    await exigirDeriva();

    const relidos: Record<string, CodigoNaoEnumerado | null> = {};
    for (const produtoId of Object.keys(ESPERADO)) {
      relidos[produtoId] = await reclassificarProdutoNaoEnumerado(db, produtoId, X);
    }
    expect(relidos).toEqual(ESPERADO);

    // And with (a)'s OWN output, when (a) ran: same code for every finding,
    // null for every clean produto.
    if (achadosDaVarredura != null && limposDaVarredura != null) {
      for (const achado of achadosDaVarredura) expect(relidos[achado.produtoId]).toBe(achado.code);
      for (const limpo of limposDaVarredura) expect(relidos[limpo]).toBeNull();
    }
  });

  it('(c) the tier-1 heal on a real transaction: adds the conta keeping the array, refuses a closed-only produto without writing, never resurrects', async () => {
    await exigirDeriva();

    expect(await adicionarContaSeViva(db, P.derivado, X)).toBe(true);
    expect(await contasDo(db, P.derivado), 'healed — and the other conta’s entry kept').toEqual([
      OUTRA,
      X,
    ]);

    const antes = await produtoCollection.docRef(db, {}, P.soFechado).get();
    expect(await adicionarContaSeViva(db, P.soFechado, X)).toBe(false);
    const depois = await produtoCollection.docRef(db, {}, P.soFechado).get();
    expect(depois.get('integracoesComProduto')).toEqual([OUTRA]);
    expect(
      depois.updateTime?.isEqual(antes.updateTime!),
      'a refused heal must not write at all — the produto’s updateTime moved',
    ).toBe(true);

    // The orphan's link is live, so the survivor read says yes — and the commit
    // must still fail NOT_FOUND rather than create a one-field husk.
    expect(await adicionarContaSeViva(db, P.orfao, X)).toBe(false);
    expect((await produtoCollection.docRef(db, {}, P.orfao).get()).exists).toBe(false);
  });

  it('(d) the open-avisos read on real docs: every OPEN row, never a resolved one — and the in-memory filter keeps exactly X’s', async () => {
    const { linhas, truncada } = await listarAvisosAbertos(db);
    expect(truncada).toBe(false);

    // This run's rows only — the rest of the bell is not this suite's.
    const daRodada = linhas.filter((l) => l.chave.includes(RUN));
    expect(daRodada.map((l) => l.chave).sort()).toEqual([...AVISOS_ABERTOS].sort());
    // The read PROJECTS what the audit decides on — the stored canal and tipo.
    expect(daRodada.find((l) => l.chave === AVISO.outroCanal)).toMatchObject({
      tipo: TIPO,
      canal: CANAL_AVISO.shopee,
    });
    expect(daRodada.find((l) => l.chave === AVISO.outroTipo)).toMatchObject({
      tipo: TIPO_AVISO.estoqueAcimaDoDisponivel,
      canal: CANAL_AVISO.mercadoLivre,
    });

    // The audit's in-memory filter over the real rows. Sorted before comparing:
    // with no `orderBy` the Enterprise read promises NO order — and gives none
    // (2026-10-09: X's two rows came back out of key order) — which the audit
    // never needs.
    const { doProdutor, foraDoFormato } = classificarAvisosAbertos(daRodada);
    expect([...avisosDaConta(doProdutor, X)].sort((a, b) => (a.chave < b.chave ? -1 : 1))).toEqual([
      {
        chave: AVISO.aberto1,
        prefixo: chaveDeAviso({ tipo: TIPO, conta: X }),
        produtoId: P.filho,
        params: {
          situacao: SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.linkEmVariacao,
          anuncio: 'MLB-B',
          anuncios: 1,
        },
      },
      {
        chave: AVISO.aberto2,
        prefixo: chaveDeAviso({ tipo: TIPO, conta: X }),
        produtoId: P.paiVazio,
        params: {
          situacao: SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.paiIdInvalido,
          anuncio: 'MLB-C',
          anuncios: 1,
        },
      },
    ]);
    expect(avisosDaConta(doProdutor, X2).map((a) => a.chave)).toEqual([AVISO.outraConta]);
    expect([...foraDoFormato].sort()).toEqual([AVISO.semEntidade, AVISO.segmentoExtra].sort());

    // The rows left out EXIST — otherwise their absence above proves nothing.
    for (const chave of AVISOS_RESOLVIDOS) {
      const snap = await avisoCollection.docRef(db, {}, chave).get();
      expect(snap.exists, chave).toBe(true);
      // Resolved — and at the sentinel EXACTLY: the stale sweep finds a crashed
      // run's witness by that one point, so a handle that rewrote the value
      // would leak every witness silently.
      expect(snap.get('resolvidoEm'), `${chave}: resolved at RESOLVIDO_SENTINELA_US`).toBe(
        RESOLVIDO_SENTINELA_US,
      );
    }
  });
});
