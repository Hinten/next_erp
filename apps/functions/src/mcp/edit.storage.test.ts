import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getStorage } from 'firebase-admin/storage';
import { z } from 'zod';
import {
  buildFotoRefsFromArquivoId,
  INTEGRACAO_TIPO,
  productAnexoPath,
  productOriginalPath,
  TIPO_VARIACAO,
  varianteFakePath,
} from '@delfrance/schemas';
import { mlStrictChart } from '@delfrance/schemas/mercado-livre';
import {
  arquivoCollection,
  categoriaCollection,
  fotoReferenciaCollection,
  grupoDeVariacoesCollection,
  integracaoCollection,
  listaDePrecosCollection,
  mcpRecords,
  produtoCollection,
  produtoExtraDataCollection,
  produtoMercadoLivreLinkCollection,
  tabelaDeMedidasCollection,
  usuarioCollection,
} from '@delfrance/data/admin/collections';
import { getDb } from '../lib/admin';
import { controlRef, scopes, type Principal } from './auth';
import * as marketplace from './marketplace';
import { editedGuide } from './mlCharts';
import { stage } from './photos';
import { review, runTool, type Proposal } from './review';

if (!process.env.FIRESTORE_EMULATOR_HOST || process.env.GCLOUD_PROJECT !== 'demo-erp')
  throw new Error('Run only via firebase emulators:exec --project demo-erp');
const app =
  getApps()[0] ?? initializeApp({ projectId: 'demo-erp', storageBucket: 'demo-erp.appspot.com' });
const db = getDb();
const uid = randomUUID();
const operator: Principal = {
  uid,
  mask: (1n << 180n) - 1n,
  authTime: Math.floor(Date.now() / 1000),
};
const grantId = randomUUID();
const agent: Principal = { ...operator, grant: { id: grantId, scopes, hash: 'test-hash' } };
const EDIT = 'propor_edicao_produto';

beforeEach(async () => {
  vi.stubEnv('ERP_MCP_ENABLED', '1');
  await usuarioCollection.docRef(db, {}, uid).set({ ativo: true, isSuperUser: true });
  await controlRef(db).set({ generation: 1, enabled: true });
  await mcpRecords.sessions.docRef(db, {}, grantId).set({
    uid,
    revoked: false,
    generation: 1,
    accessHash: agent.grant!.hash,
    accessUntil: Date.now() + 600000,
    expiresAt: Date.now() + 600000,
  });
});
afterEach(() => vi.unstubAllEnvs());

const produto = (id: string) => produtoCollection.docRef(db, {}, id);
const ler = async (id: string) => (await produto(id).get()).data();
async function propor(tool: string, input: Record<string, unknown>) {
  const requestId = randomUUID();
  return (await runTool(db, agent, tool, { requestId, ...input })) as Proposal;
}
/** Approves with every confirmation the review shows, as the operator would tick them. */
const aprovar = ({ id, revision, confirmations }: Proposal) =>
  review(db, operator, { action: 'review', id, revision, decision: 'approve', confirmations });

const guia = (grupoId: string, sizes: string[], id: string | null = null) => {
  const chart = editedGuide(
    mlStrictChart.parse({
      domain_id: 'MLB-T_SHIRTS',
      nome: 'Guia adulto',
      tipo: 'BODY_MEASURE',
      main_attribute_id: 'SIZE',
      attributes: [{ id: 'GENDER', value_id: '1', value_name: 'Adulto' }],
      rows: sizes.map((varianteId) => ({
        varianteId,
        attributes: [{ id: 'SIZE', value_name: varianteId.toUpperCase() }],
      })),
    }),
    grupoId,
    null,
    false,
  );
  return id
    ? { ...chart, id, rows: chart.rows!.map((r, i) => ({ ...r, id: `${id}:${i + 1}` })) }
    : chart;
};

/** Invented data, shaped like a real family: two sizes, a price list and a size chart. */
async function cenario() {
  const [grupoId, listaId, tabMediId, peca] = Array.from({ length: 4 }, () => randomUUID()) as [
    string,
    string,
    string,
    string,
  ];
  const opcao = (v: string) => varianteFakePath(grupoId, v);
  await grupoDeVariacoesCollection.docRef(db, {}, grupoId).set({
    nome: 'Tamanho',
    tipo: TIPO_VARIACAO.tamanho,
    variacoes: ['p', 'm', 'g'].map((id) => ({ id, nome: id.toUpperCase(), codigo: '-' + id })),
  });
  await listaDePrecosCollection.docRef(db, {}, listaId).set({
    nome: 'Varejo',
    ativo: true,
    formulasCalculoPreco: [{ limiar: 100000, formula: 'C * 2' }],
  });
  await tabelaDeMedidasCollection.docRef(db, {}, tabMediId).set({
    nome: 'Camisetas',
    codigo: null,
    descricao: null,
    tabelasDeMedidasMercadoLivre: { conta: { tabelas: [guia(grupoId, ['p', 'm', 'g'])] } },
  });
  const salvar = (id: string, data: object) => produto(id).set(produtoCollection.parse(data));
  await salvar(peca, { nome: 'Peça', sku: 'PC' + peca.slice(0, 8), custo: 40 });
  for (const v of ['p', 'm'])
    await salvar(peca + '-' + v, {
      nome: 'Peça ' + v,
      sku: 'PC' + peca.slice(0, 8) + v,
      paiId: peca,
      variacoesUid: [opcao(v)],
    });
  async function familia() {
    const id = randomUUID();
    const comum = {
      precos: { [listaId]: { valor: 100 } },
      grupoDeVariacoesUid: ['documents/grupoDeVariacoes/' + grupoId],
      pesoBrutoKg: 0.2,
    };
    await salvar(id, {
      ...comum,
      nome: 'Conjunto',
      sku: 'CJ' + id.slice(0, 8),
      custo: 50,
      variacoesUid: [opcao('p'), opcao('m')],
      fotos: [
        { ...buildFotoRefsFromArquivoId(id + '_antiga'), grupoDeVariacoesOuterRef: null },
        { ...buildFotoRefsFromArquivoId(id + '_fica'), grupoDeVariacoesOuterRef: null },
      ],
    });
    for (const [ordem, v] of ['p', 'm'].entries())
      await salvar(id + '-' + v, {
        ...comum,
        nome: 'Conjunto ' + v.toUpperCase(),
        sku: 'CJ' + id.slice(0, 8) + '-' + v,
        paiId: id,
        ordem,
        variacoesUid: [opcao(v)],
      });
    return id;
  }
  const kit = (id: string) => ({
    componentes: [{ produtoId: peca, quantidade: 2 }],
    variacoes: ['p', 'm'].map((v) => ({
      produtoId: id + '-' + v,
      componentes: [{ produtoId: peca + '-' + v, quantidade: 2 }],
    })),
  });
  return { grupoId, listaId, tabMediId, peca, opcao, familia, kit };
}
async function foto(background: string) {
  const image = sharp({ create: { width: 90, height: 90, channels: 3, background } }).png();
  return stage(db, operator, { base64: (await image.toBuffer()).toString('base64') });
}
async function anexo() {
  const pdf = Buffer.from('%PDF-1.4\n%fixture ' + randomUUID() + '\n%%EOF');
  const { uploadId } = z.object({ uploadId: z.uuid() }).parse(
    await runTool(db, agent, 'enviar_arquivo', {
      tipo: 'anexo',
      nome: 'ficha.pdf',
      base64: pdf.toString('base64'),
    }),
  );
  return { uploadId, hash: createHash('sha512').update(pdf).digest('hex') };
}
const recalcular = { tipo: 'recalcular' };

it('applies every part of a complete edit with one approval, each part on top of the earlier ones', async () => {
  const c = await cenario();
  const id = await c.familia();
  const [nova, ficha] = [await foto('red'), await anexo()];
  const input = {
    produtoId: id,
    alteracoes: { nome: 'Conjunto Verão', extraData: { marca: 'Marca X' } },
    variacoes: { variacoes: [{ produtoId: id + '-p', codFornecedor: 'F-1' }] },
    kit: c.kit(id),
    tabelaMedidas: { tabMediId: c.tabMediId },
    fotos: { uploadIds: [nova.uploadId], remover: [0], order: [1, 0] },
    anexos: { uploadIds: [ficha.uploadId] },
    precos: [{ listaId: c.listaId, regra: recalcular }],
  };
  const before = await ler(id);
  const proposal = await propor(EDIT, input);
  expect(proposal).toMatchObject({
    status: 'review',
    blocked: [],
    preview: {
      produtoId: id,
      nome: 'Conjunto',
      antes: { nome: 'Conjunto', custo: 50, componentes: [], extraData: null },
      depois: {
        nome: 'Conjunto Verão',
        custo: 80,
        ehKit: true,
        extraData: { marca: 'Marca X' },
        precos: { [c.listaId]: { valor: 160 } },
      },
      variacoes: [
        { produtoId: id + '-p', depois: { codFornecedor: 'F-1', ehKit: true, custo: 80 } },
        { produtoId: id + '-m', depois: { codFornecedor: null, ehKit: true, custo: 80 } },
      ],
      tabelaMedidas: { nome: 'Camisetas', tabMediId: c.tabMediId },
      fotos: { removidas: [0], arquivadas: [0] },
      // The cost the price uses is the one this same proposal gives the kit.
      precos: [
        { nomeLista: 'Varejo', alteracoes: [{ custo: 80, precoAtual: 100, precoNovo: 160 }] },
      ],
    },
  });
  expect(proposal.preview.componentes).toHaveLength(3);
  expect(proposal.confirmations).toEqual([
    expect.stringMatching(/A tabela vale para todo o produto/),
    expect.stringMatching(/^Varejo — Confirmo o aumento acima de 20%/),
  ]);
  expect(proposal.warnings).toContainEqual(expect.stringMatching(/^Composição do kit: /));
  const bucket = getStorage(app).bucket();
  const objects = [
    bucket.file(productOriginalPath(id, nova.hash, 'jpg')),
    bucket.file(productAnexoPath(id, ficha.hash, 'pdf')),
  ];
  for (const file of objects) expect((await file.exists())[0]).toBe(false);
  expect(await ler(id)).toEqual(before);

  const races = await Promise.allSettled([aprovar(proposal), aprovar(proposal)]);
  expect(races.filter((r) => r.status === 'fulfilled')).toMatchObject([
    { value: { status: 'applied' } },
  ]);
  for (const file of objects) expect((await file.exists())[0]).toBe(true);
  expect(await ler(id)).toMatchObject({
    nome: 'Conjunto Verão',
    ehKit: true,
    custo: 80,
    componentesKitKeys: [c.peca],
    tabelaDeMedidasModaUid: 'documents/tabMedi/' + c.tabMediId,
    fotos: [
      { arquivoOuterRef: 'documents/arquivos/' + id + '_' + nova.hash },
      { arquivoOuterRef: expect.stringContaining(id + '_fica') },
    ],
    anexos: [{ arquivoOuterRef: 'documents/arquivos/' + id + '_' + ficha.hash }],
    precos: { [c.listaId]: { valor: 160 } },
  });
  expect(await ler(id + '-p')).toMatchObject({
    codFornecedor: 'F-1',
    componentesKitKeys: [c.peca + '-p'],
  });
  expect(
    (await produtoExtraDataCollection.docRef(db, { produtoId: id }, 'singleton').get()).get(
      'marca',
    ),
  ).toBe('Marca X');
  // The photo that left the gallery is kept as a reference, as organizar_fotos does.
  expect(
    (await fotoReferenciaCollection.docRef(db, { produtoId: id }, id + '_antiga').get()).get(
      'propostaId',
    ),
  ).toBe(proposal.id);
});

it('replaces the gallery of six colours with 54 photos in one approval', async () => {
  const c = await cenario();
  const id = await c.familia();
  const grupoId = randomUUID();
  const cores = ['azul', 'verde', 'preto', 'branco', 'rosa', 'cinza'];
  await grupoDeVariacoesCollection.docRef(db, {}, grupoId).set({
    nome: 'Cor',
    tipo: TIPO_VARIACAO.cor,
    variacoes: cores.map((cor) => ({ id: cor, nome: cor, codigo: '-' + cor })),
  });
  const variacoesUid = cores.map((cor) => varianteFakePath(grupoId, cor));
  await produto(id).update({ variacoesUid });
  const variations = variacoesUid.flatMap((uid) => Array.from({ length: 9 }, () => uid));
  const envios = await Promise.all(
    variations.map((_, i) => foto('rgb(' + String(i * 4) + ', 20, 90)')),
  );
  const proposal = await propor(EDIT, {
    produtoId: id,
    fotos: { uploadIds: envios.map((e) => e.uploadId), variations, remover: [0, 1] },
  });
  expect(proposal).toMatchObject({ status: 'review', blocked: [] });
  expect(await aprovar(proposal)).toMatchObject({ status: 'applied' });
  const { fotos } = z
    .object({ fotos: z.array(z.object({ arquivoOuterRef: z.string(), variantePath: z.string() })) })
    .parse(await ler(id));
  expect(fotos).toEqual(
    envios.map(({ hash }, i) => ({
      arquivoOuterRef: 'documents/arquivos/' + id + '_' + hash,
      variantePath: variations[i],
    })),
  );
  const arquivos = await db.getAll(
    ...envios.map(({ hash }) => arquivoCollection.docRef(db, {}, id + '_' + hash)),
  );
  expect(arquivos.filter((a) => !a.get('url'))).toEqual([]);
  const guardadas = await fotoReferenciaCollection.ref(db, { produtoId: id }).get();
  expect(guardadas.docs.map((d) => d.id).sort()).toEqual([id + '_antiga', id + '_fica']);
}, 60_000);

it('lets the other parts use the variations the same proposal creates', async () => {
  const c = await cenario();
  const id = await c.familia();
  const { uploadId } = await foto('blue');
  const proposal = await propor(EDIT, {
    produtoId: id,
    alteracoes: { nome: 'Conjunto Inverno', pesoBrutoKg: 0.9 },
    novasVariacoes: {
      variacoes: ['p', 'm', 'g'].map((varianteId) => ({ grupoId: c.grupoId, varianteId })),
    },
    tabelaMedidas: { tabMediId: c.tabMediId },
    fotos: { uploadIds: [uploadId], variations: [c.opcao('g')] },
    precos: [{ listaId: c.listaId, regra: { tipo: 'percentual', percentual: 10 } }],
  });
  const g = proposal.id + '-v3';
  expect(proposal).toMatchObject({
    status: 'review',
    // Only what this proposal writes: the two existing variations stay as they are.
    preview: {
      variacoes: [{ produtoId: g, antes: null, depois: { nome: 'Conjunto Inverno G' } }],
      tabelaMedidas: { guias: [{ completa: true }] },
    },
  });
  expect(await aprovar(proposal)).toMatchObject({ status: 'applied' });
  expect(await ler(g)).toMatchObject({
    paiId: id,
    nome: 'Conjunto Inverno G',
    pesoBrutoKg: 0.9,
    variacoesUid: [c.opcao('g')],
  });
  expect(await ler(id)).toMatchObject({
    nome: 'Conjunto Inverno',
    variacoesUid: ['p', 'm', 'g'].map(c.opcao),
    fotos: [{}, {}, { variantePath: c.opcao('g') }],
    precos: { [c.listaId]: { valor: 110 } },
  });
  expect(await ler(id + '-p')).toMatchObject({ nome: 'Conjunto P', pesoBrutoKg: 0.2 });
});

it('turns a simple product into variations as the two separate tools do, stock unit included', async () => {
  const c = await cenario();
  const categoria = randomUUID();
  await categoriaCollection
    .docRef(db, {}, categoria)
    .set(categoriaCollection.parse({ nome: 'Vestidos' }));
  const simples = async () => {
    const id = randomUUID();
    const sku = 'SP' + id.slice(0, 8);
    const comum = {
      nome: 'Vestido',
      pesoBrutoKg: 0.2,
      codPai: 'VELHO',
      gtin: '7891234567895',
      publicado: false,
    };
    await produto(id).set(produtoCollection.parse({ ...comum, sku, filhoUnicoId: id + '-un' }));
    // The operator gave the unit its own width: neither way may undo that.
    await produto(id + '-un').set(
      produtoCollection.parse({ ...comum, sku: sku + '-UN', paiId: id, larguraCm: 9 }),
    );
    return { id, sku };
  };
  const alteracoes = {
    nome: 'Vestido longo',
    pesoBrutoKg: 0.9,
    larguraCm: 30,
    codPai: 'NOVO',
    ehUsado: true,
    categoriaId: categoria,
  };
  const novas = (sku: string) => ({
    variacoes: ['p', 'm'].map((varianteId) => ({ grupoId: c.grupoId, varianteId })),
    reaproveitarEmSku: sku + '-p',
  });
  const [junto, separado] = [await simples(), await simples()];
  const proposal = await propor(EDIT, {
    produtoId: junto.id,
    alteracoes,
    novasVariacoes: novas(junto.sku),
  });
  expect(await aprovar(proposal)).toMatchObject({ status: 'applied' });
  for (const [tool, input] of [
    ['propor_alteracao_produto', { alteracoes }],
    ['propor_variacoes', novas(separado.sku)],
  ] as const)
    await aprovar(await propor(tool, { produtoId: separado.id, ...input }));

  const lido = async ({ id, sku }: typeof junto) => {
    const { ultimaModificacao: _u, timestamp: _t, ...dados } = (await ler(id + '-un'))!;
    return JSON.parse(JSON.stringify(dados).replaceAll(id, 'ID').replaceAll(sku, 'SKU')) as object;
  };
  expect(await lido(junto)).toEqual(await lido(separado));
  expect(await lido(junto)).toMatchObject({
    nome: 'Vestido longo P',
    sku: 'SKU-p',
    gtin: null,
    pesoBrutoKg: 0.9,
    larguraCm: 9,
    codPai: 'NOVO',
    ehUsado: true,
  });
  // The operator sees it before approving.
  expect(proposal.preview.variacoes).toMatchObject([
    { produtoId: junto.id + '-un', antes: { pesoBrutoKg: 0.2 }, depois: { pesoBrutoKg: 0.9 } },
    { antes: null, depois: { pesoBrutoKg: 0.9 } },
  ]);
});

it('orders the existing variations and puts the created ones after them', async () => {
  const c = await cenario();
  const id = await c.familia();
  const sku = 'CJ' + id.slice(0, 8);
  const proposal = await propor(EDIT, {
    produtoId: id,
    novasVariacoes: {
      variacoes: ['p', 'm', 'g'].map((varianteId) => ({ grupoId: c.grupoId, varianteId })),
    },
    variacoes: { ordem: [id + '-m', id + '-p'] },
  });
  expect(proposal.preview).toMatchObject({
    ordemAntes: [sku + '-p', sku + '-m'],
    ordemDepois: [sku + '-m', sku + '-p', sku + '-g'],
  });
  await aprovar(proposal);
  for (const [ordem, filho] of [id + '-m', id + '-p', proposal.id + '-v3'].entries())
    expect(await ler(filho)).toMatchObject({ ordem });
  // An existing variation left out is still refused.
  await expect(
    propor(EDIT, { produtoId: id, variacoes: { ordem: [id + '-m', id + '-p'] } }),
  ).rejects.toThrow(/cada variação/);
});

it('turns a product into a kit with the variations created in the same proposal', async () => {
  const c = await cenario();
  const grupo = (varianteId: string) => ({ grupoId: c.grupoId, varianteId });
  await produto(c.peca + '-g').set(
    produtoCollection.parse({
      nome: 'Peça g',
      sku: 'PC' + c.peca.slice(0, 8) + 'g',
      paiId: c.peca,
      variacoesUid: [c.opcao('g')],
    }),
  );
  const receita = (v: string) => [{ produtoId: c.peca + '-' + v, quantidade: 2 }];
  // One size added to a family of two.
  const id = await c.familia();
  const kit = c.kit(id);
  const input = {
    produtoId: id,
    novasVariacoes: { variacoes: ['p', 'm', 'g'].map(grupo) },
    kit: {
      ...kit,
      variacoes: [...kit.variacoes, { opcoes: [grupo('g')], componentes: receita('g') }],
    },
    precos: [{ listaId: c.listaId, regra: recalcular }],
  };
  await expect(propor(EDIT, { ...input, kit })).rejects.toThrow(/Faltam: Conjunto G \(nova\)\.$/);
  // One refusal names every variation without a recipe, the existing ones by id.
  await expect(propor(EDIT, { ...input, kit: { ...kit, variacoes: [] } })).rejects.toThrow(
    `Faltam: CJ${id.slice(0, 8)}-p (${id}-p), CJ${id.slice(0, 8)}-m (${id}-m), Conjunto G (nova).`,
  );
  await expect(
    propor(EDIT, {
      ...input,
      kit: { ...kit, variacoes: [{ opcoes: [grupo('gg')], componentes: receita('g') }] },
    }),
  ).rejects.toThrow(/variacoes\[0\]: opcoes precisa/);
  await expect(
    propor(EDIT, {
      ...input,
      kit: {
        ...kit,
        variacoes: [{ produtoId: id + '-p', opcoes: [grupo('p')], componentes: receita('p') }],
      },
    }),
  ).rejects.toThrow();
  const proposal = await propor(EDIT, input);
  expect(proposal).toMatchObject({
    status: 'review',
    blocked: [],
    preview: { variacoes: [{ produtoId: id + '-p' }, { produtoId: id + '-m' }, { antes: null }] },
  });
  expect(await aprovar(proposal)).toMatchObject({ status: 'applied' });
  expect(await ler(proposal.id + '-v3')).toMatchObject({
    paiId: id,
    nome: 'Conjunto G',
    ehKit: true,
    custo: 80,
    componentesKitKeys: [c.peca + '-g'],
    variacoesUid: [c.opcao('g')],
  });
  expect(await ler(id)).toMatchObject({ ehKit: true, precos: { [c.listaId]: { valor: 160 } } });

  // A simple product: its single unit becomes one of the sizes.
  const simples = randomUUID();
  const sku = 'SP' + simples.slice(0, 8);
  const unidade = { nome: 'Conjunto novo', custo: 10 };
  await produto(simples).set(
    produtoCollection.parse({ ...unidade, sku, filhoUnicoId: simples + '-un' }),
  );
  await produto(simples + '-un').set(
    produtoCollection.parse({ ...unidade, sku: sku + '-UN', paiId: simples }),
  );
  const novasVariacoes = { variacoes: ['p', 'm'].map(grupo), reaproveitarEmSku: sku + '-p' };
  // The reused unit is one of the sizes too, so it is named with the new one.
  await expect(
    propor(EDIT, {
      produtoId: simples,
      novasVariacoes,
      kit: { componentes: kit.componentes, variacoes: [] },
    }),
  ).rejects.toThrow(`Faltam: ${sku}-p (${simples}-un), Conjunto novo M (nova).`);
  const novo = await propor(EDIT, {
    produtoId: simples,
    novasVariacoes,
    kit: {
      componentes: kit.componentes,
      variacoes: ['p', 'm'].map((v) => ({ opcoes: [grupo(v)], componentes: receita(v) })),
    },
  });
  expect(novo.confirmations).toEqual([expect.stringMatching(/reaproveitamento do cadastro/)]);
  expect(await aprovar(novo)).toMatchObject({ status: 'applied' });
  expect(await ler(simples)).toMatchObject({ ehKit: true, filhoUnicoId: null });
  expect(await ler(simples + '-un')).toMatchObject({
    sku: sku + '-p',
    ehKit: true,
    componentesKitKeys: [c.peca + '-p'],
  });
  expect(await ler(novo.id + '-v2')).toMatchObject({
    sku: sku + '-m',
    ehKit: true,
    componentesKitKeys: [c.peca + '-m'],
  });
});

it('saves for each part exactly what the tool that does only that part saves', async () => {
  const c = await cenario();
  const grupo = (varianteId: string) => ({ grupoId: c.grupoId, varianteId });
  const { uploadId } = await foto('green');
  const ficha = await anexo();
  const partes: [string, string, (id: string) => Record<string, unknown>, string?][] = [
    ['novasVariacoes', 'propor_variacoes', () => ({ variacoes: ['p', 'm', 'g'].map(grupo) })],
    ['kit', 'propor_kit', c.kit],
    [
      'variacoes',
      'propor_alteracao_variacoes',
      (id) => ({ ordem: [id + '-m', id + '-p'], variacoes: [{ produtoId: id + '-p', nome: 'N' }] }),
    ],
    ['tabelaMedidas', 'propor_vinculo_tabela', () => ({ tabMediId: c.tabMediId })],
    ['fotos', 'organizar_fotos', () => ({ uploadIds: [uploadId], remover: [1] }), 'product'],
    ['anexos', 'organizar_midia', () => ({ uploadIds: [ficha.uploadId] }), 'anexo'],
  ];
  /** The stored family with its own ids and clock taken out, so two of them compare. */
  async function salvo(id: string, proposal: Proposal) {
    expect(await aprovar(proposal)).toMatchObject({ status: 'applied' });
    const filhos = await produtoCollection.ref(db, {}).where('paiId', '==', id).get();
    const docs = [await produto(id).get(), ...filhos.docs].map((d) => {
      const { ultimaModificacao: _u, timestamp: _t, ...data } = d.data()!;
      return { id: d.id, ...data };
    });
    return JSON.parse(
      JSON.stringify(docs)
        .replaceAll(id.slice(0, 8), 'SKU')
        .replaceAll(id.slice(8), '')
        .replaceAll(proposal.id, 'NOVA'),
    ) as { id: string }[];
  }
  const porId = (rows: { id: string }[]) => rows.sort((a, b) => a.id.localeCompare(b.id));
  for (const [area, tool, parte, dono] of partes) {
    const [sozinha, junta] = [await c.familia(), await c.familia()];
    const alvo = !dono
      ? { produtoId: sozinha }
      : { id: sozinha, ...(dono === 'product' ? { owner: dono } : { tipo: dono }) };
    const [a, b] = [
      await propor(tool, { ...alvo, ...parte(sozinha) }),
      await propor(EDIT, { produtoId: junta, [area]: parte(junta) }),
    ];
    expect(porId(await salvo(junta, b)), area).toEqual(porId(await salvo(sozinha, a)));
  }
});

it('refuses the whole edit when one part is wrong, and names every wrong part', async () => {
  const c = await cenario();
  const id = await c.familia();
  const before = await ler(id);
  const requestId = randomUUID();
  const wrong = runTool(db, agent, EDIT, {
    requestId,
    produtoId: id,
    alteracoes: { nome: 'Outro nome' },
    variacoes: { variacoes: [{ produtoId: 'de-outra-familia', nome: 'X' }] },
    fotos: { remover: [9] },
  });
  await expect(wrong).rejects.toThrow(/Dados das variações: Variação fora[\s\S]*Fotos: Índice/);
  expect((await mcpRecords.proposals.docRef(db, {}, requestId).get()).exists).toBe(false);
  // A part that is only blocked stops the approval of all of them.
  const blocked = await propor(EDIT, {
    produtoId: id,
    alteracoes: { nome: 'Outro nome' },
    precos: [{ listaId: c.listaId, regra: { tipo: 'valorFixo', novoPreco: 90 } }],
  });
  expect(blocked).toMatchObject({
    status: 'draft',
    blocked: [expect.stringMatching(/^Preços: Varejo — .*Somente aumentos/)],
  });
  await expect(aprovar(blocked)).rejects.toThrow();
  // The operator takes that part out and approves the rest.
  const { precos: _precos, ...rest } = blocked.input;
  const edited = (await review(db, operator, {
    action: 'edit',
    id: blocked.id,
    revision: 1,
    input: rest,
  })) as Proposal;
  expect(edited).toMatchObject({ status: 'review', blocked: [], revision: 2 });
  expect(edited.preview).not.toHaveProperty('precos');
  expect(await ler(id)).toEqual(before);
  expect(await aprovar(edited)).toMatchObject({ status: 'applied' });
  expect(await ler(id)).toMatchObject({
    ...before,
    nome: 'Outro nome',
    ultimaModificacao: expect.any(Number),
  });
});

it('applies nothing when the product changed after the review, and copies no file', async () => {
  const c = await cenario();
  const id = await c.familia();
  const nova = await foto('white');
  const edit = (extra: object) =>
    propor(EDIT, { produtoId: id, alteracoes: { nome: 'Novo' }, ...extra });
  const plain = await edit({});
  const withFile = await edit({ fotos: { uploadIds: [nova.uploadId] } });
  await produto(id).update({ codFornecedor: 'mudou' });
  expect(await aprovar(plain)).toMatchObject({ status: 'conflict' });
  await expect(aprovar(withFile)).rejects.toThrow(/alterados/);
  expect(await ler(id)).toMatchObject({ nome: 'Conjunto', codFornecedor: 'mudou' });
  const file = getStorage(app)
    .bucket()
    .file(productOriginalPath(id, nova.hash, 'jpg'));
  expect((await file.exists())[0]).toBe(false);
});

it('asks the operator to confirm a deleted attachment', async () => {
  const c = await cenario();
  const id = await c.familia();
  await produto(id).update({ anexos: [{ arquivoOuterRef: 'documents/arquivos/' + id + '_x' }] });
  const removal = await propor(EDIT, { produtoId: id, anexos: { remover: [0] } });
  expect(removal.confirmations).toEqual([expect.stringMatching(/exclusão definitiva dos anexos/)]);
  await expect(aprovar({ ...removal, confirmations: [] })).rejects.toThrow(/confirme/);
  expect(await aprovar(removal)).toMatchObject({ status: 'applied' });
  expect(await ler(id)).toMatchObject({ anexos: [] });
});

it('keeps the Mercado Livre check of the chart when the same approval also copies a photo', async () => {
  const c = await cenario();
  const id = await c.familia();
  const conta = randomUUID();
  const sent = guia(c.grupoId, ['p', 'm'], '501');
  await integracaoCollection.docRef(db, {}, conta).set({
    user_id: 7,
    nome: 'Loja',
    ativo: true,
    tipo: INTEGRACAO_TIPO.mercadoLivre,
  });
  await tabelaDeMedidasCollection
    .docRef(db, {}, c.tabMediId)
    .update({ tabelasDeMedidasMercadoLivre: { [conta]: { tabelas: [sent] } } });
  await produtoMercadoLivreLinkCollection.docRef(db, { produtoId: id }, 'anuncio').set({
    id: 'MLB1',
    contaOuterRef: 'documents/integracao/' + conta,
    category_id: 'MLB31447',
    attributes: sent.attributes,
  });
  const preflight = vi.spyOn(marketplace, 'marketplaceRemote').mockResolvedValue({
    sellerId: 7,
    modeloUP: false,
    categorias: [
      {
        category_id: 'MLB31447',
        usaGuia: true,
        leaf: true,
        dominio: 'MLB-T_SHIRTS',
        atributos: [],
        omitidos: [],
      },
    ],
    guiasVinculo: [{ guia: sent, versao: 'f'.repeat(64) }],
  });
  try {
    const { uploadId } = await foto('black');
    const proposal = await propor(EDIT, {
      produtoId: id,
      tabelaMedidas: { tabMediId: c.tabMediId, integracaoId: conta },
      fotos: { uploadIds: [uploadId] },
    });
    expect(proposal).toMatchObject({
      status: 'review',
      blocked: [],
      preview: { tabelaMedidas: { compatibilidade: [{ id: 'MLB1', guia: '501' }] } },
    });
    expect(await aprovar(proposal)).toMatchObject({ status: 'applied' });
    expect(preflight).toHaveBeenCalledTimes(2);
  } finally {
    preflight.mockRestore();
  }
  expect(await ler(id)).toMatchObject({
    tabelaDeMedidasModaUid: 'documents/tabMedi/' + c.tabMediId,
    fotos: [{}, {}, {}],
  });
});

const JUNTAR = 'juntar_propostas';
const cite = ({ id, revision }: Proposal) => ({ id, revision });
type Junta = Proposal & {
  criada: boolean;
  conflitos: { campo: string }[];
  juntadas: object[];
  propostasPendentesMesmoProduto?: { id: string }[];
};
const juntar = async (
  propostas: Proposal[],
  extra: object = {},
  requestId: string = randomUUID(),
) =>
  (await runTool(db, agent, JUNTAR, {
    requestId,
    propostas: propostas.map(cite),
    ...extra,
  })) as Junta;
const guardada = async (id: string) =>
  z
    .object({ json: z.string(), replacedBy: z.string().optional() })
    .transform(({ json, replacedBy }) => ({ ...(JSON.parse(json) as Proposal), replacedBy }))
    .parse((await mcpRecords.proposals.docRef(db, {}, id).get()).data());

it('merges the separate proposals of one product and applies them with one approval', async () => {
  const c = await cenario();
  const id = await c.familia();
  const nova = await foto('orange');
  const ficha = await anexo();
  const originais = [
    await propor('propor_alteracao_produto', {
      produtoId: id,
      alteracoes: { nome: 'Conjunto Festa', extraData: { marca: 'Marca Y' } },
    }),
    await propor('propor_alteracao_variacoes', {
      produtoId: id,
      variacoes: [{ produtoId: id + '-m', codFornecedor: 'F-2' }],
    }),
    await propor('propor_vinculo_tabela', { produtoId: id, tabMediId: c.tabMediId }),
    await propor('organizar_fotos', {
      owner: 'product',
      id,
      uploadIds: [nova.uploadId],
      remover: [0],
    }),
    await propor('organizar_midia', { tipo: 'anexo', id, uploadIds: [ficha.uploadId] }),
    await propor('propor_precos', {
      produtoIds: [id],
      listaId: c.listaId,
      regra: { tipo: 'percentual', percentual: 10 },
    }),
  ];
  // From the second one on, the answer tells the agent about the others.
  expect(originais[0]).not.toHaveProperty('propostasPendentesMesmoProduto');
  expect((originais[5] as Junta).propostasPendentesMesmoProduto?.map((p) => p.id).sort()).toEqual(
    originais
      .slice(0, 5)
      .map((p) => p.id)
      .sort(),
  );
  // The advice is not part of the proposal: it would turn into a false conflict later.
  expect(await guardada(originais[5]!.id)).not.toHaveProperty('propostasPendentesMesmoProduto');
  const { items } = z
    .object({ items: z.array(z.object({ produtoId: z.string().nullable() })) })
    .parse(await runTool(db, agent, 'listar_propostas', {}));
  expect(items.filter((p) => p.produtoId === id)).toHaveLength(6);

  const requestId = randomUUID();
  const junta = await juntar(originais, { motivo: 'Tudo do mesmo pedido' }, requestId);
  expect(junta).toMatchObject({ criada: true, status: 'review', tool: EDIT, blocked: [] });
  expect(junta.juntadas).toHaveLength(6);
  expect(junta).not.toHaveProperty('propostasPendentesMesmoProduto');
  for (const o of originais)
    expect(await guardada(o.id)).toMatchObject({
      status: 'withdrawn',
      revision: 2,
      replacedBy: requestId,
      comment: 'Juntada pelo agente na proposta ' + requestId,
    });
  // The same call again returns the same proposal; another call with its key does not.
  expect(await juntar(originais, { motivo: 'Tudo do mesmo pedido' }, requestId)).toMatchObject({
    id: requestId,
    revision: 1,
  });
  await expect(juntar(originais, { motivo: 'Outro' }, requestId)).rejects.toThrow(/repetição/);

  expect(await aprovar(junta)).toMatchObject({
    status: 'applied',
    juncao: { motivo: 'Tudo do mesmo pedido' },
  });
  expect(await ler(id)).toMatchObject({
    nome: 'Conjunto Festa',
    tabelaDeMedidasModaUid: 'documents/tabMedi/' + c.tabMediId,
    fotos: [
      { arquivoOuterRef: expect.stringContaining(id + '_fica') },
      { arquivoOuterRef: 'documents/arquivos/' + id + '_' + nova.hash },
    ],
    anexos: [{ arquivoOuterRef: 'documents/arquivos/' + id + '_' + ficha.hash }],
    precos: { [c.listaId]: { valor: 110 } },
  });
  expect(await ler(id + '-m')).toMatchObject({ codFornecedor: 'F-2' });
});

it('creates nothing while a conflict is open, then keeps the agent’s decisions for the operator', async () => {
  const c = await cenario();
  const id = await c.familia();
  const nome = (nome: string) =>
    propor('propor_alteracao_produto', { produtoId: id, alteracoes: { nome } });
  const [a, b] = [await nome('Nome A'), await nome('Nome B')];
  const foto0 = await propor('organizar_fotos', {
    owner: 'product',
    id,
    uploadIds: [],
    remover: [0],
  });
  // The gallery changed after the proposal: position 0 is another photo now.
  await produto(id).update({ fotos: [...((await ler(id))!.fotos as object[])].reverse() });
  const requestId = randomUUID();
  const aberta = await juntar([a, b, foto0], {}, requestId);
  expect(aberta.criada).toBe(false);
  expect(aberta.conflitos.map((x) => x.campo)).toEqual(['alteracoes.nome', 'fotos']);
  expect((await mcpRecords.proposals.docRef(db, {}, requestId).get()).exists).toBe(false);
  for (const o of [a, b, foto0])
    expect(await guardada(o.id)).toMatchObject({ status: 'review', revision: 1 });

  const ajustes = { alteracoes: { nome: 'Nome B' }, fotos: { uploadIds: [], remover: [1] } };
  const junta = await juntar([a, b, foto0], { ajustes }, requestId);
  expect(junta).toMatchObject({ criada: true, status: 'review' });
  const edited = (await review(db, operator, {
    action: 'edit',
    id: requestId,
    revision: 1,
    input: { ...junta.input, alteracoes: { nome: 'Nome C' } },
  })) as Proposal;
  // The operator's own edit keeps the record of where the proposal came from.
  expect(edited.juncao?.decisoes).toEqual([
    {
      campo: 'alteracoes.nome',
      opcoes: [
        { proposta: a.id, valor: 'Nome A' },
        { proposta: b.id, valor: 'Nome B' },
      ],
      escolhido: 'Nome B',
    },
    expect.objectContaining({ campo: 'fotos' }),
  ]);
  expect(await aprovar(edited)).toMatchObject({ status: 'applied' });
  expect(await ler(id)).toMatchObject({
    nome: 'Nome C',
    fotos: [{ arquivoOuterRef: expect.stringContaining(id + '_fica') }],
  });
});

it('merges with an untouched product, or with a value already saved, without a false conflict', async () => {
  const c = await cenario();
  const id = await c.familia();
  const tabela = (produtoId: string) =>
    propor('propor_vinculo_tabela', { produtoId, tabMediId: c.tabMediId });
  const kit = await propor(EDIT, {
    produtoId: id,
    kit: c.kit(id),
    variacoes: { ordem: [id + '-m', id + '-p'] },
  });
  const junta = await juntar([kit, await tabela(id)]);
  expect(junta).toMatchObject({ criada: true, status: 'review' });
  await aprovar(junta);
  expect(await ler(id + '-m')).toMatchObject({ ordem: 0, ehKit: true });

  const outro = await c.familia();
  const nome = await propor('propor_alteracao_produto', {
    produtoId: outro,
    alteracoes: { nome: 'Já salvo' },
  });
  const nova = await propor(EDIT, {
    produtoId: outro,
    novasVariacoes: {
      variacoes: ['p', 'm', 'g'].map((varianteId) => ({ grupoId: c.grupoId, varianteId })),
    },
    variacoes: { ordem: [outro + '-m', outro + '-p'] },
  });
  await produto(outro).update({ nome: 'Já salvo' });
  const segunda = await juntar([nome, nova, await tabela(outro)]);
  expect(segunda).toMatchObject({ criada: true, status: 'review' });
  expect(segunda.input).not.toHaveProperty('alteracoes');
  expect(await aprovar(segunda)).toMatchObject({ status: 'applied' });
  expect(await ler(segunda.id + '-v3')).toMatchObject({ paiId: outro, ordem: 2 });
  expect(await ler(outro + '-m')).toMatchObject({ ordem: 0 });
});

it('lets exactly one side win when the operator decides an original during the merge', async () => {
  const c = await cenario();
  for (let i = 0; i < 3; i++) {
    const id = await c.familia();
    const a = await propor('propor_alteracao_produto', {
      produtoId: id,
      alteracoes: { nome: 'Novo' },
    });
    const b = await propor('propor_vinculo_tabela', { produtoId: id, tabMediId: c.tabMediId });
    const requestId = randomUUID();
    const [junta, aprovada] = await Promise.allSettled([juntar([a, b], {}, requestId), aprovar(a)]);
    const criada = (await mcpRecords.proposals.docRef(db, {}, requestId).get()).exists;
    expect(criada).toBe(junta.status === 'fulfilled');
    expect(aprovada.status).toBe(criada ? 'rejected' : 'fulfilled');
    expect((await guardada(a.id)).status).toBe(criada ? 'withdrawn' : 'applied');
    expect((await guardada(b.id)).status).toBe(criada ? 'withdrawn' : 'review');
  }
  // An original already decided, or edited since, stops the merge before it writes anything.
  const id = await c.familia();
  const a = await propor('propor_alteracao_produto', {
    produtoId: id,
    alteracoes: { nome: 'Novo' },
  });
  const b = await propor('propor_vinculo_tabela', { produtoId: id, tabMediId: c.tabMediId });
  await review(db, operator, {
    action: 'edit',
    id: a.id,
    revision: 1,
    input: { ...a.input, alteracoes: { nome: 'Do operador' } },
  });
  await expect(juntar([a, b])).rejects.toThrow(a.id);
  await aprovar(b);
  await expect(juntar([{ ...a, revision: 2 }, b])).rejects.toThrow(/applied/);
  expect(await guardada(a.id)).toMatchObject({ status: 'review', revision: 2 });
});

it('merges only the caller’s own proposals, once each', async () => {
  const c = await cenario();
  const id = await c.familia();
  const a = await propor('propor_alteracao_produto', {
    produtoId: id,
    alteracoes: { nome: 'Novo' },
  });
  const b = await propor('propor_vinculo_tabela', { produtoId: id, tabMediId: c.tabMediId });
  await expect(juntar([a, a])).rejects.toThrow(/repetida/);
  await expect(juntar([a, b], {}, a.id)).rejects.toThrow(/requestId novo/);
  await expect(juntar([a, b], { substitui: cite(a) })).rejects.toThrow(/sem substitui/);
  const alheia = randomUUID();
  await mcpRecords.proposals.docRef(db, {}, alheia).set({
    uid: 'outra-pessoa',
    updatedAt: Date.now(),
    json: JSON.stringify({ ...(await guardada(b.id)), id: alheia }),
  });
  await expect(juntar([a, { ...b, id: alheia }])).rejects.toThrow();
  const reading: Principal = { ...agent, grant: { ...agent.grant!, scopes: ['catalog.read'] } };
  await expect(runTool(db, reading, JUNTAR, { propostas: [a, b].map(cite) })).rejects.toThrow();
  expect((await guardada(a.id)).status).toBe('review');
});
