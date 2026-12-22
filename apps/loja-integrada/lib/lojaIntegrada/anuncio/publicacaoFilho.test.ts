/**
 * The `preco` and `estoque` steps of a variation a publish holds hidden: the maps of the runs'
 * answers (pure), then the steps through the Enviar rig over a variation new beside a main product
 * the store already has. Invented values only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { estoqueCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  MOTIVO_NAO_CHEGOU_LI,
  ORIGEM_TAREFA_ESTOQUE_LI,
  TIPO_TAREFA_ESTOQUE_LI,
  type MotivoNaoChegouLi,
  makeEstoqueUid,
  paramsNaoChegouLi,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import {
  CANARIO_ENV_LI,
  FLUXO_LI,
  MODO_LI,
  type MotivoDryRunLi,
  VALVULA_ENV_LI,
} from '../core/valvulas';
import { criarAgendadorEstoqueLi } from '../estoque/agendadorEstoque';
import {
  type MotivoDescarteEstoqueLi,
  type MotivoPuloEstoqueLi,
  type ResultadoEstoqueLi,
  processarTarefaEstoqueLi,
} from '../estoque/processarEstoque';
import { chaveDoAvisoPrecoRecusadoLi } from '../preco/avisosPreco';
import type {
  MotivoDescartePrecoLi,
  MotivoPuloPrecoLi,
  ResultadoPrecoLi,
} from '../preco/processarPreco';
import { type DocData, asDb, increment } from '../testing/fakeDb';
import { AGORA_MS, caminhoAviso, caminhoConta } from '../testing/fixtures';
import { gravarPrecoPadraoLi, respostaJson } from '../testing/plataformaEscritaLi';
import {
  DEPOSITO_ENVIAR_LI,
  FILHO_2_ENVIAR_LI,
  ID_NOVO_ENVIAR_LI,
  RAIZ_ENVIAR_LI,
  type RigEnviarLi,
  ateOPassoLi,
  montarComFilhoNovoLi,
} from '../testing/rigEnviarLi';
import { desfechoStatusLi } from '../testing/rigStatusLi';
import { chaveDoAvisoAnuncioLi } from './avisosAnuncio';
import { mensagemDoErroLi } from './estadoAnuncio';
import {
  type DesfechoDaPublicacaoLi,
  desfechoDoEstoqueLi,
  desfechoDoPrecoLi,
} from './publicacaoFilho';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('publicacaoFilho.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

/** A step result as one word: `feito`, `olhar`, or `nao-chegou <the message motive>`. */
const ler = (d: DesfechoDaPublicacaoLi): string =>
  d.kind === 'nao-chegou' ? `nao-chegou ${d.motivo}` : d.kind;

/** Every entry of a table whose keys the `satisfies` below makes exhaustive. */
const linhas = <K extends string>(t: Readonly<Record<K, string>>) =>
  Object.entries(t) as [K, string][];

const NAO_ENVIADO = {
  valvula: 'nao-chegou desligado',
  'sem-canario': 'nao-chegou desligado',
  'fora-do-canario': 'nao-chegou desligado',
  'alvo-invalido': 'nao-chegou vinculo',
} satisfies Record<MotivoDryRunLi, string>;

const PRECO_PULADO = {
  'conta-inexistente': 'nao-chegou conta',
  'conta-inativa': 'nao-chegou conta',
  'sem-tabela': 'nao-chegou sem-tabela',
  'tabela-mudou': 'nao-chegou conta-mudou',
  'produto-inexistente': 'nao-chegou vinculo',
  'sem-vinculo': 'nao-chegou vinculo',
  pai: 'nao-chegou vinculo',
  'nao-suportado': 'nao-chegou vinculo',
  'vinculo-ambiguo': 'nao-chegou vinculo',
  retido: 'nao-chegou sem-preco-no-erp',
  'vinculo-duplicado': 'nao-chegou vinculo',
  'alvo-invalido': 'nao-chegou vinculo',
} satisfies Record<MotivoPuloPrecoLi, string>;

const PRECO_DESCARTADO = {
  'chamadas-desligadas': 'nao-chegou chamadas-desligadas',
  'conta-inexistente': 'nao-chegou conta',
  'conta-inativa': 'nao-chegou conta',
  'credencial-ausente': 'nao-chegou credencial',
  'credencial-invalida': 'nao-chegou credencial',
  'conta-parada': 'nao-chegou credencial',
  ausente: 'olhar',
  'linha-divergente': 'nao-chegou vinculo',
  'nao-e-variacao': 'nao-chegou vinculo',
  removido: 'nao-chegou removido-ou-bloqueado',
  bloqueado: 'nao-chegou removido-ou-bloqueado',
  'guarda-ilegivel': 'nao-chegou leitura',
  'sob-consulta-ilegivel': 'nao-chegou leitura',
  'atual-ilegivel': 'nao-chegou leitura',
  'leitura-ilegivel': 'nao-chegou leitura',
  'leitura-recusada': 'nao-chegou leitura',
  'sem-restauracao': 'nao-chegou sem-copia',
} satisfies Record<MotivoDescartePrecoLi, string>;

const ESTOQUE_PULADO = {
  'conta-inexistente': 'nao-chegou conta',
  'conta-inativa': 'nao-chegou conta',
  'conta-sem-deposito': 'nao-chegou sem-deposito',
  'deposito-mudou': 'nao-chegou conta-mudou',
  'produto-inexistente': 'nao-chegou vinculo',
  'sem-vinculo': 'nao-chegou vinculo',
  pai: 'nao-chegou vinculo',
  'nao-suportado': 'nao-chegou vinculo',
  'vinculo-ambiguo': 'nao-chegou vinculo',
  paridade: 'nao-chegou estoque-indeciso',
  retido: 'nao-chegou estoque-indeciso',
  'estoque-ambiguo': 'nao-chegou estoque-indeciso',
  'vinculo-duplicado': 'nao-chegou vinculo',
  'alvo-invalido': 'nao-chegou vinculo',
} satisfies Record<MotivoPuloEstoqueLi, string>;

const ESTOQUE_DESCARTADO = {
  'chamadas-desligadas': 'nao-chegou chamadas-desligadas',
  'conta-inexistente': 'nao-chegou conta',
  'conta-inativa': 'nao-chegou conta',
  'credencial-ausente': 'nao-chegou credencial',
  'credencial-invalida': 'nao-chegou credencial',
  'conta-parada': 'nao-chegou credencial',
  ausente: 'olhar',
  'linha-divergente': 'nao-chegou vinculo',
  'leitura-ilegivel': 'nao-chegou leitura',
  'leitura-recusada': 'nao-chegou leitura',
  'reserva-ilegivel': 'nao-chegou leitura',
  'sem-restauracao': 'nao-chegou sem-copia',
} satisfies Record<MotivoDescarteEstoqueLi, string>;

/** Every price answer whose kind carries no motive, with what the step makes of it. */
const PRECO_SEM_MOTIVO = [
  [{ kind: 'refletido' }, 'feito'],
  [{ kind: 'escrito', seguimento: 'nenhum' }, 'feito'],
  [{ kind: 'escrito', seguimento: 'enfileirado' }, 'nao-chegou nao-confirmado'],
  [{ kind: 'escrito', seguimento: 'tarefas-desligadas' }, 'nao-chegou nao-confirmado'],
  [{ kind: 'desligado' }, 'nao-chegou desligado'],
  [{ kind: 'forma-invalida' }, 'nao-chegou configuracao'],
  [{ kind: 'variacao-invalida' }, 'nao-chegou configuracao'],
  [{ kind: 'variacao-suspeita', folhas: ['cheio'], pct: 400 }, 'nao-chegou variacao-suspeita'],
  [{ kind: 'recusado', status: 400 }, 'nao-chegou recusado'],
] as const satisfies readonly (readonly [ResultadoPrecoLi, string])[];

/** The price answers no publish's run can give. */
const PRECO_IMPOSSIVEL = [
  { kind: 'escrito', seguimento: 'sem-seguimento' },
  { kind: 'escrito-lote' },
  { kind: 'payload-invalido' },
  { kind: 'nao-baixado', folhas: [] },
] as const satisfies readonly ResultadoPrecoLi[];

const ESTOQUE_SEM_MOTIVO = [
  [{ kind: 'refletido' }, 'feito'],
  [{ kind: 'escrito', seguimento: 'nenhum' }, 'feito'],
  [{ kind: 'escrito', seguimento: 'enfileirado' }, 'olhar'],
  [{ kind: 'escrito', seguimento: 'tarefas-desligadas' }, 'olhar'],
  [{ kind: 'desligado' }, 'nao-chegou desligado'],
  [{ kind: 'teto-invalido' }, 'nao-chegou configuracao'],
  [{ kind: 'recusado', status: 400 }, 'nao-chegou recusado'],
] as const satisfies readonly (readonly [ResultadoEstoqueLi, string])[];

const ESTOQUE_IMPOSSIVEL = [
  { kind: 'escrito', seguimento: 'sem-seguimento' },
  { kind: 'escrito-lote' },
  { kind: 'payload-invalido' },
] as const satisfies readonly ResultadoEstoqueLi[];

describe('the lists below name every answer a run can give', () => {
  it('every price kind is in a list (checked at compile time)', () => {
    type Listados =
      | (typeof PRECO_SEM_MOTIVO)[number][0]['kind']
      | (typeof PRECO_IMPOSSIVEL)[number]['kind']
      | 'nao-enviado'
      | 'pulado'
      | 'descartado';
    expectTypeOf<Exclude<ResultadoPrecoLi['kind'], Listados>>().toBeNever();
  });

  it('every stock kind is in a list (checked at compile time)', () => {
    type Listados =
      | (typeof ESTOQUE_SEM_MOTIVO)[number][0]['kind']
      | (typeof ESTOQUE_IMPOSSIVEL)[number]['kind']
      | 'nao-enviado'
      | 'pulado'
      | 'descartado';
    expectTypeOf<Exclude<ResultadoEstoqueLi['kind'], Listados>>().toBeNever();
  });
});

describe('desfechoDoPrecoLi: the price run’s answer, as the step reads it', () => {
  it.each(PRECO_SEM_MOTIVO)('%o ⇒ %s', (r, esperado) => {
    expect(ler(desfechoDoPrecoLi(r))).toBe(esperado);
  });

  it.each(linhas(NAO_ENVIADO))('nao-enviado %s ⇒ %s', (motivo, esperado) => {
    expect(ler(desfechoDoPrecoLi({ kind: 'nao-enviado', motivo }))).toBe(esperado);
  });

  it.each(linhas(PRECO_PULADO))('pulado %s ⇒ %s', (motivo, esperado) => {
    expect(ler(desfechoDoPrecoLi({ kind: 'pulado', motivo }))).toBe(esperado);
  });

  it.each(linhas(PRECO_DESCARTADO))('descartado %s ⇒ %s', (motivo, esperado) => {
    expect(ler(desfechoDoPrecoLi({ kind: 'descartado', motivo }))).toBe(esperado);
  });

  it.each(PRECO_IMPOSSIVEL)('%o ⇒ TypeError', (r) => {
    expect(() => desfechoDoPrecoLi(r)).toThrow(TypeError);
  });
});

describe('desfechoDoEstoqueLi: the stock run’s answer, as the step reads it', () => {
  it.each(ESTOQUE_SEM_MOTIVO)('%o ⇒ %s', (r, esperado) => {
    expect(ler(desfechoDoEstoqueLi(r))).toBe(esperado);
  });

  it.each(linhas(NAO_ENVIADO))('nao-enviado %s ⇒ %s', (motivo, esperado) => {
    expect(ler(desfechoDoEstoqueLi({ kind: 'nao-enviado', motivo }))).toBe(esperado);
  });

  it.each(linhas(ESTOQUE_PULADO))('pulado %s ⇒ %s', (motivo, esperado) => {
    expect(ler(desfechoDoEstoqueLi({ kind: 'pulado', motivo }))).toBe(esperado);
  });

  it.each(linhas(ESTOQUE_DESCARTADO))('descartado %s ⇒ %s', (motivo, esperado) => {
    expect(ler(desfechoDoEstoqueLi({ kind: 'descartado', motivo }))).toBe(esperado);
  });

  it.each(ESTOQUE_IMPOSSIVEL)('%o ⇒ TypeError', (r) => {
    expect(() => desfechoDoEstoqueLi(r)).toThrow(TypeError);
  });
});

describe('near-misses between the two maps and within each', () => {
  it('a price read back differently is not confirmed; a stock one is a look; read back as written, both are done', () => {
    const enfileirado = { kind: 'escrito', seguimento: 'enfileirado' } as const;
    const nenhum = { kind: 'escrito', seguimento: 'nenhum' } as const;
    expect(ler(desfechoDoPrecoLi(enfileirado))).toBe('nao-chegou nao-confirmado');
    expect(ler(desfechoDoEstoqueLi(enfileirado))).toBe('olhar');
    expect(ler(desfechoDoPrecoLi(nenhum))).toBe('feito');
    expect(ler(desfechoDoEstoqueLi(nenhum))).toBe('feito');
  });

  it('outside the canary is "desligado"; a target the decision cannot read is "vinculo"', () => {
    const fora = { kind: 'nao-enviado', motivo: 'fora-do-canario' } as const;
    const alvo = { kind: 'nao-enviado', motivo: 'alvo-invalido' } as const;
    expect(ler(desfechoDoPrecoLi(fora))).toBe('nao-chegou desligado');
    expect(ler(desfechoDoPrecoLi(alvo))).toBe('nao-chegou vinculo');
  });

  it('a row not found is a look; a product removed in the store ends the job', () => {
    expect(ler(desfechoDoPrecoLi({ kind: 'descartado', motivo: 'ausente' }))).toBe('olhar');
    expect(ler(desfechoDoPrecoLi({ kind: 'descartado', motivo: 'removido' }))).toBe(
      'nao-chegou removido-ou-bloqueado',
    );
  });

  it('a held price is "no price in the ERP"; a held stock is "stock undecided"', () => {
    expect(ler(desfechoDoPrecoLi({ kind: 'pulado', motivo: 'retido' }))).toBe(
      'nao-chegou sem-preco-no-erp',
    );
    expect(ler(desfechoDoEstoqueLi({ kind: 'pulado', motivo: 'retido' }))).toBe(
      'nao-chegou estoque-indeciso',
    );
  });

  it('no restore copy is its own motive, never a read the store refused', () => {
    const semCopia = { kind: 'descartado', motivo: 'sem-restauracao' } as const;
    const ilegivel = { kind: 'descartado', motivo: 'leitura-ilegivel' } as const;
    expect(ler(desfechoDoPrecoLi(semCopia))).toBe('nao-chegou sem-copia');
    expect(ler(desfechoDoEstoqueLi(semCopia))).toBe('nao-chegou sem-copia');
    expect(ler(desfechoDoPrecoLi(ilegivel))).toBe('nao-chegou leitura');
  });
});

/* -------------------------------------------------------------------------- */
/*                           The steps through the rig                         */
/* -------------------------------------------------------------------------- */

const E = ESTADO_ANUNCIO_LI;
const ETAPA = ETAPA_ANUNCIO_LI;
const NOVO = ID_NOVO_ENVIAR_LI;
const DETALHE = `/v1/produto/${String(NOVO)}/`;
const PRECO = `/v1/produto_preco/${String(NOVO)}`;
const ESTOQUE = `/v1/produto_estoque/${String(NOVO)}`;

/** Both invariants of the rig, after every run. */
function conferir(rig: RigEnviarLi): void {
  expect(rig.invariantesPublicacao()).toEqual([]);
  expect(rig.invariantesFilas()).toEqual([]);
}

/** The store's answers to a direct run's path, by method. */
const enviados = (rig: RigEnviarLi, metodo: string, caminho: string) =>
  rig.p.enviados(metodo, caminho).length;

/** The tasks a queue recorded for `prod-filho-2`. */
const doNovo = (chamadas: readonly { readonly payload: object }[]) =>
  chamadas
    .map((c) => c.payload)
    .filter((t) => 'produtoId' in t && t.produtoId === FILHO_2_ENVIAR_LI);

/** The new variation's error end, as the card says it. */
function naoChegou(fluxo: 'preco' | 'estoque', motivo: MotivoNaoChegouLi) {
  const codigo =
    fluxo === 'preco' ? CODIGO_ANUNCIO_LI.precoNaoChegou : CODIGO_ANUNCIO_LI.estoqueNaoChegou;
  const params = paramsNaoChegouLi(fluxo, motivo, 'SKU-A-2', false);
  return {
    estado: E.erro,
    codigo,
    mensagem: mensagemDoErroLi(ACAO_ANUNCIO_LI.enviar, { codigo, params }),
  };
}

/** A new variation and a click on Enviar, run until its `etapa` waits. */
async function ate(etapa: typeof ETAPA.preco | typeof ETAPA.estoque, o = {}): Promise<RigEnviarLi> {
  const rig = await montarComFilhoNovoLi(o);
  await rig.iniciarEnviar();
  await ateOPassoLi(rig, FILHO_2_ENVIAR_LI, etapa);
  return rig;
}

/** The ERP holds no stock record of `prod-filho-2`. */
async function semEstoqueNoErp(rig: RigEnviarLi): Promise<void> {
  const id = makeEstoqueUid(FILHO_2_ENVIAR_LI, DEPOSITO_ENVIAR_LI);
  await estoqueCollection.docRef(asDb(rig.db), { produtoId: FILHO_2_ENVIAR_LI }, id).delete();
  expect(rig.db.idsEm(`produtos/${FILHO_2_ENVIAR_LI}/estoques`)).toEqual([]);
}

describe('preco and estoque of a new variation, through the rig', () => {
  it('the price run sends the ERP price and the stock run the ERP stock; the variation is then shown', async () => {
    const rig = await ate(ETAPA.preco);
    const antes = rig.p.chamadas().length;
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('passo');
    expect(rig.p.chamadas().slice(antes)).toEqual([
      `GET ${DETALHE}`,
      `PUT ${PRECO}`,
      `GET ${DETALHE}`,
    ]);
    expect(rig.lido().passo).toMatchObject({ produtoId: FILHO_2_ENVIAR_LI, etapa: ETAPA.estoque });
    // The run's own valve line: under this listing task, at its attempt.
    const valvulas = rig.gravador.linhas.filter((l) => l.campos.evento === 'valvula');
    const i = valvulas.findIndex((l) => l.campos.fluxo === FLUXO_LI.preco);
    expect(valvulas[i - 1]?.campos).toMatchObject({ fluxo: 'anuncio', tentativa: 0 });
    expect(valvulas[i]?.campos.idTarefa).toBe(valvulas[i - 1]?.campos.idTarefa);
    expect(valvulas[i]?.campos.idTarefa).toMatch(/^li-anuncio-/);

    await rig.rodarTudo();
    const corpos = rig.registroDosPuts.map((p) => [p.caminho, p.corpo]);
    expect(corpos.slice(0, 2)).toEqual([
      [PRECO, { cheio: 50, promocional: null, sob_consulta: false }],
      [
        ESTOQUE,
        { gerenciado: true, quantidade: 3, situacao_em_estoque: 0, situacao_sem_estoque: -1 },
      ],
    ]);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.lido().ocultos).toEqual({});
    expect(rig.lido().avisos.map((n) => n.codigo)).not.toContain(
      CODIGO_NOTA_ANUNCIO_LI.novasComZero,
    );
    expect(doNovo(rig.filaPreco.chamadas)).toEqual([]);
    expect(doNovo(rig.filaEstoque.chamadas)).toEqual([]);
    conferir(rig);
  });

  it('a price the store already shows ⇒ one read, no PUT, the step done', async () => {
    const rig = await ate(ETAPA.preco);
    const detalhe = rig.p.estado.produtos.get(NOVO);
    if (detalhe === undefined) throw new Error('sem o produto criado');
    detalhe.preco_cheio = '50.00';
    const antes = rig.p.chamadas().length;
    await rig.rodarProxima();
    expect(rig.p.chamadas().slice(antes)).toEqual([`GET ${DETALHE}`]);
    expect(rig.lido().passo).toMatchObject({ produtoId: FILHO_2_ENVIAR_LI, etapa: ETAPA.estoque });
    conferir(rig);
  });

  it('a price read back differently ⇒ ONE PUT, ONE generation-1 follow-up; the job ends `nao-confirmado`, the variation hidden', async () => {
    const rig = await ate(ETAPA.preco);
    rig.p.fila.push((r) =>
      r.metodo === 'GET' && r.caminho === DETALHE && enviados(rig, 'PUT', PRECO) > 0
        ? respostaJson(200, { ...rig.p.estado.produtos.get(NOVO), preco_cheio: '49.00' })
        : null,
    );
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject(naoChegou('preco', MOTIVO_NAO_CHEGOU_LI.naoConfirmado));
    expect(rig.lido().ocultos).toEqual({ [FILHO_2_ENVIAR_LI]: NOVO });
    expect(rig.lido().mensagem).toMatch(/Clique em Enviar de novo em alguns minutos\.$/);
    expect(enviados(rig, 'PUT', PRECO)).toBe(1);
    expect(rig.p.enviados('PUT', `/v1/produto/${String(NOVO)}`)).toEqual([]);
    expect(rig.p.estado.produtos.get(NOVO)?.ativo).toBe(false);
    expect(doNovo(rig.filaPreco.chamadas)).toEqual([
      expect.objectContaining({ origem: 'deriva', geracao: 1, baixar: true }),
    ]);
    conferir(rig);
  });

  it('a stock read back differently ⇒ a look; the next run reads it as written, with no second PUT', async () => {
    const rig = await ate(ETAPA.estoque);
    rig.p.fila.push((r) =>
      r.metodo === 'GET' && r.caminho === ESTOQUE && enviados(rig, 'PUT', ESTOQUE) > 0
        ? respostaJson(200, {
            ...rig.p.estado.estoque.get(NOVO),
            quantidade: 2,
            quantidade_disponivel: 2,
          })
        : null,
    );
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    expect(rig.lido().passo).toMatchObject({ produtoId: FILHO_2_ENVIAR_LI, etapa: ETAPA.estoque });
    await rig.rodarTudo();
    expect(enviados(rig, 'PUT', ESTOQUE)).toBe(1);
    expect(doNovo(rig.filaEstoque.chamadas)).toEqual([
      expect.objectContaining({ origem: 'deriva', geracao: 1 }),
    ]);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.lido().ocultos).toEqual({});
    conferir(rig);
  });

  it('the price PUT refused (400) ⇒ `preco-nao-chegou`, still hidden, ONE PUT, both avisos raised', async () => {
    const rig = await ate(ETAPA.preco);
    rig.p.fila.push((r) =>
      r.metodo === 'PUT' && r.caminho === PRECO ? respostaJson(400, {}) : null,
    );
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject(naoChegou('preco', MOTIVO_NAO_CHEGOU_LI.recusado));
    expect(rig.lido().mensagem).toContain('a loja recusou o envio');
    expect(rig.lido().ocultos).toEqual({ [FILHO_2_ENVIAR_LI]: NOVO });
    expect(enviados(rig, 'PUT', PRECO)).toBe(1);
    expect(
      rig.db.ler(caminhoAviso(chaveDoAvisoAnuncioLi('conta-1', RAIZ_ENVIAR_LI))),
    ).toBeDefined();
    expect(
      rig.db.ler(caminhoAviso(chaveDoAvisoPrecoRecusadoLi('conta-1', FILHO_2_ENVIAR_LI))),
    ).toBeDefined();
    // The price run's own line says which flow sent it: the publish, never the manual push.
    expect(rig.logger.error).toHaveBeenCalledWith(
      '[loja-integrada/preco] recusado',
      expect.objectContaining({ produtoId: FILHO_2_ENVIAR_LI, origem: 'publicacao', baixar: true }),
    );
    conferir(rig);
  });

  it('a price PUT that landed and answered 503 ⇒ the step again reads it as written, with no second PUT', async () => {
    const rig = await ate(ETAPA.preco);
    rig.p.fila.push((r) => {
      const detalhe = rig.p.estado.produtos.get(NOVO);
      if (r.metodo !== 'PUT' || r.caminho !== PRECO || detalhe === undefined) return null;
      gravarPrecoPadraoLi(r.corpo as DocData, detalhe);
      return respostaJson(503, {});
    });
    expect(desfechoStatusLi(await rig.rodarProxima())).not.toBe('passo');
    await rig.rodarTudo();
    expect(enviados(rig, 'PUT', PRECO)).toBe(1);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.lido().ocultos).toEqual({});
    conferir(rig);
  });

  it('the new variation outside the price canary ⇒ `preco-nao-chegou` "desligado ou em teste", no price PUT', async () => {
    const rig = await ate(ETAPA.preco, { ambiente: { [CANARIO_ENV_LI.preco]: 'conta-1:500' } });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject(naoChegou('preco', MOTIVO_NAO_CHEGOU_LI.desligado));
    expect(rig.lido().mensagem).toContain('desligado ou em teste');
    expect(enviados(rig, 'PUT', PRECO)).toBe(0);
    conferir(rig);
  });

  it('the price valve switched off after the start ⇒ `preco-nao-chegou` "desligado", no call at all', async () => {
    const rig = await ate(ETAPA.preco);
    rig.ambiente[VALVULA_ENV_LI.preco] = MODO_LI.off;
    const antes = rig.p.chamadas().length;
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject(naoChegou('preco', MOTIVO_NAO_CHEGOU_LI.desligado));
    expect(rig.lido().mensagem).toMatch(/Tente de novo quando o envio voltar\.$/);
    expect(rig.p.chamadas().slice(antes)).toEqual([]);
    conferir(rig);
  });

  it('the conta re-pointed to another tabela while cached ⇒ the run sends the new tabela’s price', async () => {
    const rig = await ate(ETAPA.preco);
    rig.db.seed(caminhoConta('conta-1'), {
      ...rig.db.ler(caminhoConta('conta-1')),
      tabelaNormalOuterRef: 'documents/listaDePrecos/tab-2',
    });
    rig.db.seed(`produtos/${RAIZ_ENVIAR_LI}`, {
      ...rig.db.ler(`produtos/${RAIZ_ENVIAR_LI}`),
      precos: { 'tab-1': { valor: 50 }, 'tab-2': { valor: 60 } },
    });
    await rig.rodarProxima();
    expect(rig.registroDosPuts.map((p) => [p.caminho, p.corpo.cheio])).toEqual([[PRECO, 60]]);
    conferir(rig);
  });

  it('no ERP stock record ⇒ the stock goes with zero and ONE note names the SKU; the stock queue’s own run holds it', async () => {
    const rig = await montarComFilhoNovoLi();
    await semEstoqueNoErp(rig);
    await rig.iniciarEnviar();
    await rig.rodarTudo();
    expect(rig.registroDosPuts.find((p) => p.caminho === ESTOQUE)?.corpo).toMatchObject({
      gerenciado: true,
      quantidade: 0,
    });
    expect(
      rig.lido().avisos.filter((n) => n.codigo === CODIGO_NOTA_ANUNCIO_LI.novasComZero),
    ).toEqual([expect.objectContaining({ itens: ['SKU-A-2'] })]);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.lido().ocultos).toEqual({});
    conferir(rig);

    // The neighbour: the same db through the stock queue's run, which has no zero option.
    const antes = rig.p.chamadas().length;
    const r = await processarTarefaEstoqueLi(
      asDb(rig.db),
      {
        tipo: TIPO_TAREFA_ESTOQUE_LI.estoque,
        contaId: 'conta-1',
        produtoId: FILHO_2_ENVIAR_LI,
        origem: ORIGEM_TAREFA_ESTOQUE_LI.publicacao,
        janela: 1,
        estoqueId: null,
        apagado: false,
        estoqueIds: null,
        geracao: 0,
      },
      {
        ambiente: rig.ambiente,
        esperar: rig.p.esperar,
        inicioDaTarefaMs: rig.relogio.agoraMs,
        registro: { escrever: rig.gravador.escrever, tentativa: 0, idTarefa: 'estoque-1' },
        logger: rig.logger,
        fetch: rig.p.fetch,
        agoraMs: () => rig.relogio.agoraMs,
        increment,
        tentativa: 0,
        agendador: criarAgendadorEstoqueLi({ fila: rig.filaEstoque.fila, desligado: false }),
      },
    );
    expect(r).toMatchObject({ kind: 'pulado', motivo: 'retido' });
    expect(rig.p.chamadas().slice(antes)).toEqual([]);
  });

  it('the stock depósito removed from the conta after the start ⇒ `estoque-nao-chegou` "sem depósito"', async () => {
    const rig = await ate(ETAPA.estoque);
    rig.db.seed(caminhoConta('conta-1'), {
      ...rig.db.ler(caminhoConta('conta-1')),
      depositoOuterRef: null,
    });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject(naoChegou('estoque', MOTIVO_NAO_CHEGOU_LI.semDeposito));
    expect(enviados(rig, 'PUT', ESTOQUE)).toBe(0);
    conferir(rig);
  });

  it('a `preco` step for a member the store does not hold hidden ⇒ `falha-interna`, no call', async () => {
    const rig = await ate(ETAPA.preco);
    rig.db.seed(rig.caminhos.doc, { ...rig.bruto(), ocultos: {} });
    const antes = rig.p.chamadas().length;
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.falhaInterna });
    expect(rig.p.chamadas().slice(antes)).toEqual([]);
    conferir(rig);
  });

  it('NEAR-MISS: a `preco` step for a variation the hidden map names but whose link now names another store id ⇒ `falha-interna`, no call', async () => {
    const rig = await ate(ETAPA.preco);
    const caminho = `produtos/${FILHO_2_ENVIAR_LI}/produtolojaintegrada/${String(NOVO)}`;
    rig.db.seed(caminho, { ...rig.db.ler(caminho), id: 70_999 });
    const antes = rig.p.chamadas().length;
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.falhaInterna });
    expect(rig.p.chamadas().slice(antes)).toEqual([]);
  });

  it('the stock PUT refused (400) ⇒ `estoque-nao-chegou` "recusou", still hidden, ONE PUT; the stock run’s own line names the publish', async () => {
    const rig = await ate(ETAPA.estoque);
    rig.p.fila.push((r) =>
      r.metodo === 'PUT' && r.caminho === ESTOQUE ? respostaJson(400, {}) : null,
    );
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject(naoChegou('estoque', MOTIVO_NAO_CHEGOU_LI.recusado));
    expect(rig.lido().ocultos).toEqual({ [FILHO_2_ENVIAR_LI]: NOVO });
    expect(enviados(rig, 'PUT', ESTOQUE)).toBe(1);
    expect(rig.logger.error).toHaveBeenCalledWith(
      '[loja-integrada/estoque] recusado',
      expect.objectContaining({ produtoId: FILHO_2_ENVIAR_LI, origem: 'publicacao', geracao: 0 }),
    );
    conferir(rig);
  });

  it('the stock run’s valve line carries the listing task’s id', async () => {
    const rig = await ate(ETAPA.estoque);
    await rig.rodarProxima();
    const valvulas = rig.gravador.linhas.filter((l) => l.campos.evento === 'valvula');
    const i = valvulas.findIndex((l) => l.campos.fluxo === FLUXO_LI.estoque);
    expect(i).toBeGreaterThan(0);
    expect(valvulas[i - 1]?.campos).toMatchObject({ fluxo: 'anuncio', tentativa: 0 });
    expect(valvulas[i]?.campos.idTarefa).toBe(valvulas[i - 1]?.campos.idTarefa);
    expect(valvulas[i]?.campos.idTarefa).toMatch(/^li-anuncio-/);
  });

  it('a stock read back differently ⇒ its follow-up is a generation-1 `deriva` naming no deleted record', async () => {
    const rig = await ate(ETAPA.estoque);
    rig.p.fila.push((r) =>
      r.metodo === 'GET' && r.caminho === ESTOQUE && enviados(rig, 'PUT', ESTOQUE) > 0
        ? respostaJson(200, {
            ...rig.p.estado.estoque.get(NOVO),
            quantidade: 2,
            quantidade_disponivel: 2,
          })
        : null,
    );
    await rig.rodarTudo();
    expect(doNovo(rig.filaEstoque.chamadas)).toEqual([
      expect.objectContaining({
        origem: 'deriva',
        geracao: 1,
        apagado: false,
        estoqueId: null,
        estoqueIds: null,
      }),
    ]);
    conferir(rig);
  });

  it('the stock valve switched off after the start ⇒ `estoque-nao-chegou` worded for the stock flow, no stock call', async () => {
    const rig = await ate(ETAPA.estoque);
    rig.ambiente[VALVULA_ENV_LI.estoque] = MODO_LI.off;
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject(naoChegou('estoque', MOTIVO_NAO_CHEGOU_LI.desligado));
    expect(rig.lido().mensagem).toContain('o envio de estoque está desligado ou em teste');
    expect(enviados(rig, 'PUT', ESTOQUE)).toBe(0);
    conferir(rig);
  });

  it('a listing canary naming only the family’s main product ⇒ the new variation is priced and stocked too', async () => {
    const rig = await ate(ETAPA.preco, {
      ambiente: { [CANARIO_ENV_LI.anuncio]: 'conta-1:erp:prod-pai' },
    });
    await rig.rodarTudo();
    expect(enviados(rig, 'PUT', PRECO)).toBe(1);
    expect(enviados(rig, 'PUT', ESTOQUE)).toBe(1);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.lido().ocultos).toEqual({});
    conferir(rig);
  });
});
