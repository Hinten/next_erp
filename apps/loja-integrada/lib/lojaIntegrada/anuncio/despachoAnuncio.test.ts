/**
 * One listing dispatch (master plan step 11) over the fake Firestore and the fake store, through
 * the REAL write engine. The steps are test executors defined here: they read the main product,
 * flip `ativo` with the echo body, reserve before the PUT and read it back, as a status step does.
 * Every PUT is checked against the reservation the job document holds at that moment. Invented
 * values only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { LiAuthError, LiHttpError, LiNetworkError } from '@delfrance/integrations-loja-integrada';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  ACAO_ANUNCIO_LI,
  type AnuncioLojaIntegrada,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  type EtapaAnuncioLi,
  MAX_VARIACOES_LI,
  TIPO_AVISO,
  TIPO_TAREFA_ANUNCIO_LI,
  anuncioLojaIntegradaSchema,
  mensagemNotaAnuncioLi,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { docCredencial } from '../core/credentialStore';
import { LiChamadasDesligadasError, LiContaInativaError } from '../core/erros';
import { escreverCorpoProdutoLi, lerBaseAnuncioLi, lerCorpoDeVoltaLi } from '../core/escrita';
import {
  type AlvoLi,
  CANARIO_ENV_LI,
  CHAMADAS_ENV_LI,
  MODO_LI,
  VALVULA_ENV_LI,
} from '../core/valvulas';
import { falhaDoFunctions } from '../testing/falhaDeEnfileiramento';
import { type DocData, FakeDb, asDb, grpc, increment } from '../testing/fakeDb';
import {
  AGORA_MS,
  caminhoAviso,
  caminhoCredencial,
  gravadorDeLog,
  seedConta,
  seedCredencial,
} from '../testing/fixtures';
import {
  ID_PAI_ANUNCIO_LI,
  type OpcoesLojaAnuncioLi,
  criarLojaAnuncioLi,
  edicaoDoPaiLi,
  filhoNaLojaLi,
  paiNaLojaLi,
} from '../testing/lojaAnuncioLi';
import { criarPlataformaEscritaLi, naProxima, respostaJson } from '../testing/plataformaEscritaLi';
import { type OpcoesEnfileiramentoAnuncioLi, criarAgendadorAnuncioLi } from './agendadorAnuncio';
import { chaveDoAvisoAnuncioLi, chaveDoAvisoStatusAnuncioLi } from './avisosAnuncio';
import {
  type AcaoConstruidaLi,
  type DepsAnuncioLi,
  type DesfechoDoPassoLi,
  type EntradaComMotorLi,
  type ExecutorDePassoLi,
  type InicioDaAcaoLi,
  type TabelaDePassosLi,
  despacharAnuncioLi,
  falhaDaEscritaAnuncioLi,
} from './despachoAnuncio';
import { type ErroDoFimLi, type FimAnuncioLi, mesclarFatosLi } from './estadoAnuncio';
import { ACAO_ENVIAR_LI } from './passosEnviar';

const CONTA = 'conta-1';
const RAIZ = 'prod-pai';
const EXEC = 'exec-1';
const DOC = `anunciosLojaIntegrada/${CONTA}:${RAIZ}`;
/** The status row: this file's jobs are Pausar and Reativar, but for the one Enviar below. */
const AVISO = caminhoAviso(chaveDoAvisoStatusAnuncioLi(CONTA, RAIZ));
const AVISO_ENVIAR = caminhoAviso(chaveDoAvisoAnuncioLi(CONTA, RAIZ));
const PAI: AlvoLi = { contaId: CONTA, recurso: ID_PAI_ANUNCIO_LI };
const DETALHE = '/v1/produto/500/';
const PUT = '/v1/produto/500';
const RESUMO = { ecoados: {}, enviados: {}, tinhaPreco: true, estoqueGerenciado: true };
const E = ESTADO_ANUNCIO_LI;
const P = ETAPA_ANUNCIO_LI;

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('despachoAnuncio.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

function docAnuncio(over: DocData = {}): DocData {
  return {
    contaId: CONTA,
    produtoId: RAIZ,
    acao: 'pausar',
    estado: 'executando',
    execucao: EXEC,
    seq: 0,
    pausas: 0,
    despacho: null,
    passo: null,
    atualizadoEm: AGORA_MS - 60_000,
    ...over,
  };
}

const tarefa = (seq: number) => ({
  tipo: TIPO_TAREFA_ANUNCIO_LI,
  contaId: CONTA,
  produtoId: RAIZ,
  execucao: EXEC,
  seq,
});

/* ------------------------------- the steps ------------------------------- */

type Feito = Extract<DesfechoDoPassoLi, { kind: 'feito' }>;

/**
 * The status step, through the real engine: GET, nothing to do when the store already shows
 * `ativo`, else reserve, PUT the echo with `ativo` flipped, read it back.
 */
function naLoja(ativo: boolean, depois: Partial<Omit<Feito, 'kind'>> = {}): ExecutorDePassoLi {
  return {
    async executar(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
      const aberto = await e.abrirMotor();
      const base = await lerBaseAnuncioLi(aberto.motor, PAI, 'produto-completo');
      if (base.kind !== 'lida') throw new TypeError('o produto sumiu');
      const feito = (fatos: Feito['fatos']): Feito => ({
        kind: 'feito',
        fatos,
        decisoes: {},
        notas: [],
        estagioTerminado: true,
        ...depois,
      });
      if (base.detalhe.ativo === ativo) return feito([]);
      const por = {
        idLi: ID_PAI_ANUNCIO_LI,
        resumo: RESUMO,
        vezes: 1,
        despacho: e.posse.despacho,
        em: e.deps.agoraMs(),
      };
      let r: Awaited<ReturnType<typeof escreverCorpoProdutoLi>>;
      try {
        r = await escreverCorpoProdutoLi(
          aberto.motor,
          { familia: RAIZ, alvo: PAI, produto: edicaoDoPaiLi({ ativo }), mudaAtivo: true },
          base,
          () => e.reservar([{ mapa: 'emEscrita', produtoId: RAIZ, por }]),
        );
      } catch (err) {
        const f = await falhaDaEscritaAnuncioLi(e, aberto, { alvo: PAI }, err);
        if (f === null) throw err;
        const fim: FimAnuncioLi =
          f.kind === 'recusado'
            ? erro({
                codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja,
                params: { rotulo: 'SKU-A', status: f.status },
              })
            : erro({ codigo: CODIGO_ANUNCIO_LI.credencial, params: { conta: CONTA } });
        return { kind: 'fim', fim };
      }
      if (r.kind === 'nao-enviado') {
        const n = { n: 1 };
        const nota = {
          codigo: CODIGO_NOTA_ANUNCIO_LI.simulacao,
          caso: null,
          mensagem: mensagemNotaAnuncioLi(CODIGO_NOTA_ANUNCIO_LI.simulacao, n),
          itens: [],
        };
        return { kind: 'fim', fim: { estado: E.simulado, fatos: [], notas: [nota] } };
      }
      if (r.kind === 'sem-restauracao') throw new TypeError('sem cópia segura');
      const volta = await lerCorpoDeVoltaLi(aberto.motor, PAI);
      if (!volta.verificado) {
        return { kind: 'pausa', fatos: [], notas: [], olhada: true };
      }
      return feito([{ mapa: 'emEscrita', produtoId: RAIZ, tirar: por }]);
    },
  };
}

function erro(e: ErroDoFimLi): FimAnuncioLi {
  return { estado: E.erro, fatos: [], notas: [], problemas: [], ...e };
}

const devolve = (d: DesfechoDoPassoLi): ExecutorDePassoLi => ({
  executar: () => Promise.resolve(d),
});
const lanca = (err: Error, antes: () => void = () => undefined): ExecutorDePassoLi => ({
  executar: () => {
    antes();
    return Promise.reject(err);
  },
});

const GATE: AnuncioLojaIntegrada['gate'] = { ids: [501], aConferir: [], voltas: 0 };
const feitoCom = (over: Partial<Omit<Feito, 'kind'>> = {}) =>
  devolve({ kind: 'feito', fatos: [], decisoes: {}, notas: [], estagioTerminado: true, ...over });
const gateFeito = feitoCom({ decisoes: { gate: GATE } });
const olhar = devolve({ kind: 'pausa', fatos: [], notas: [], olhada: true });
const MEMBROS = [{ produtoId: RAIZ, idLi: 500, feito: false, pular: [] }];
const NOTA = {
  codigo: CODIGO_NOTA_ANUNCIO_LI.simulacao,
  caso: null,
  mensagem: mensagemNotaAnuncioLi(CODIGO_NOTA_ANUNCIO_LI.simulacao, { n: 1 }),
  itens: [],
};
/** Another dispatch's reservation on a produto this job does not step on. */
const OUTRA = { idLi: 9, resumo: RESUMO, vezes: 1, despacho: 'despacho-morto', em: 1 };
const tirarOutra = (db: FakeDb) => () =>
  mesclarFatosLi(asDb(db), CONTA, RAIZ, [
    { mapa: 'emEscrita', produtoId: 'prod-outro', tirar: OUTRA },
  ]);

/** An action whose start check counts its runs. */
function acao(
  passos: Partial<Record<EtapaAnuncioLi, ExecutorDePassoLi>>,
  o: { inicio?: InicioDaAcaoLi; pausado?: boolean } = {},
): AcaoConstruidaLi & { readonly conferencias: number[] } {
  const conferencias: number[] = [];
  return {
    conferencias,
    conferirNoInicio: (e) => {
      conferencias.push(e.posse.seq);
      return Promise.resolve(o.inicio ?? { problemas: [], membros: null });
    },
    passos,
    fim: () => ({ estado: E.concluido, fatos: [], notas: [], pausado: o.pausado ?? true }),
  };
}

const pausar = (executor: ExecutorDePassoLi = naLoja(false)): TabelaDePassosLi => ({
  [ACAO_ANUNCIO_LI.pausar]: acao({ [P.pausar]: executor }),
});
const reativar = (gate: ExecutorDePassoLi): TabelaDePassosLi => ({
  [ACAO_ANUNCIO_LI.reativar]: acao({ [P.gate]: gate }, { pausado: false }),
});

/* -------------------------------- the rig -------------------------------- */

interface OpcoesMontagem {
  readonly doc?: DocData | null;
  readonly loja?: OpcoesLojaAnuncioLi;
  readonly valvula?: string;
  readonly chamadas?: string;
  readonly credencial?: DocData;
  /** `null`: no conta document at all. */
  readonly conta?: { readonly ativo: boolean } | null;
  /** Over the main product's detail. */
  readonly pai?: DocData;
  readonly passos?: TabelaDePassosLi;
}

function montar(o: OpcoesMontagem = {}) {
  const db = new FakeDb();
  if (o.conta !== null) seedConta(db, CONTA, o.conta);
  seedCredencial(db, CONTA, o.credencial);
  if (o.doc !== null) db.seed(DOC, docAnuncio(o.doc));
  const p = criarPlataformaEscritaLi({
    produtos: [paiNaLojaLi(o.pai), filhoNaLojaLi()],
    anuncio: criarLojaAnuncioLi(o.loja),
  });
  const gravador = gravadorDeLog();
  const relogio = { agoraMs: AGORA_MS };
  const fila = {
    falha: null as Error | null,
    /** Runs inside the next enqueue, before the queue answers (one-shot). */
    antes: null as (() => Promise<void>) | null,
    chamadas: [] as { payload: unknown; opcoes: OpcoesEnfileiramentoAnuncioLi }[],
  };
  const agendador = criarAgendadorAnuncioLi({
    fila: () => ({
      enqueue: async (payload, opcoes) => {
        fila.chamadas.push({ payload, opcoes });
        const antes = fila.antes;
        fila.antes = null;
        if (antes !== null) await antes();
        if (fila.falha !== null) throw fila.falha;
      },
    }),
    desligado: false,
  });
  /** The reservation the job document held at each PUT. */
  const reservaNoPut: unknown[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    if (init?.method === 'PUT') {
      const emEscrita = db.ler(DOC)?.emEscrita as Record<string, { despacho: string }> | undefined;
      reservaNoPut.push(emEscrita?.[RAIZ]?.despacho ?? null);
    }
    return p.fetch(input, init);
  };
  const logger = { warn: vi.fn(), error: vi.fn() };
  const amb = {
    [CHAMADAS_ENV_LI]: o.chamadas ?? MODO_LI.on,
    [VALVULA_ENV_LI.anuncio]: o.valvula ?? MODO_LI.on,
    [CANARIO_ENV_LI.anuncio]: '*',
  };
  let despachos = 0;
  const depsDaTarefa = (tentativa = 0, passos = o.passos) => ({
    ambiente: amb,
    esperar: p.esperar,
    inicioDaTarefaMs: relogio.agoraMs,
    registro: { escrever: gravador.escrever, tentativa, idTarefa: 'tarefa-1' },
    logger,
    fetch,
    agoraMs: () => relogio.agoraMs,
    increment,
    tentativa,
    agendador,
    agendadorPreco: { enfileirar: () => Promise.reject(new Error('fila de preço não esperada')) },
    agendadorEstoque: {
      enfileirar: () => Promise.reject(new Error('fila de estoque não esperada')),
    },
    novoId: () => `despacho-${String(++despachos)}`,
    passos,
  });
  /** The send runs' deps carry this suite's rejecting producers: no step here runs one. */
  const deps = (tentativa = 0, passos = o.passos): DepsAnuncioLi => {
    const d = depsDaTarefa(tentativa, passos);
    const publicacao = {
      preco: { ...d, agendador: d.agendadorPreco },
      estoque: { ...d, agendador: d.agendadorEstoque },
    };
    return { ...d, publicacao };
  };
  const rodar = (seq = 0, tentativa = 0, passos = o.passos) => {
    relogio.agoraMs += 1_000;
    return despacharAnuncioLi(asDb(db), tarefa(seq), deps(tentativa, passos));
  };
  /** A dispatch of run `execucao`, seq 0, with the listing valve closed: it ends `erro valvula`. */
  const rodarFechado = (execucao: string) => {
    const d = deps();
    const ambiente = { ...d.ambiente, [VALVULA_ENV_LI.anuncio]: MODO_LI.off };
    return despacharAnuncioLi(asDb(db), { ...tarefa(0), execucao }, { ...d, ambiente });
  };
  const lido = () => anuncioLojaIntegradaSchema.parse(db.ler(DOC));
  const metodos = () => p.requisicoes.map((r) => r.metodo);
  const puts = () => p.requisicoes.filter((r) => r.metodo === 'PUT');
  const escritasEm = (caminho: string) => db.escritas.filter((w) => w.caminho === caminho);
  const leuCredencial = () => db.leituras.includes(caminhoCredencial(CONTA));
  return {
    db,
    p,
    fila,
    logger,
    relogio,
    deps,
    rodar,
    rodarFechado,
    lido,
    metodos,
    puts,
    escritasEm,
    leuCredencial,
    reservaNoPut,
  };
}

const enfileirada = (seq: number, atraso: 0 | 60) => ({
  payload: tarefa(seq),
  opcoes:
    atraso === 0
      ? { id: `li-anuncio-${EXEC}-${String(seq)}` }
      : { id: `li-anuncio-${EXEC}-${String(seq)}`, scheduleDelaySeconds: atraso },
});

/* ---------------------------- ownership, plumbing ---------------------------- */

describe('ownership and plumbing', () => {
  it('an unparseable payload is dropped with zero reads', async () => {
    const semLeitura = new Proxy(
      {},
      {
        get: () => {
          throw new Error('despachoAnuncio.test: nenhuma leitura');
        },
      },
    ) as Firestore;
    const m = montar({ passos: pausar() });
    expect(await despacharAnuncioLi(semLeitura, { ...tarefa(0), extra: 1 }, m.deps())).toEqual({
      desfecho: 'payload-invalido',
      estado: null,
      etapa: null,
    });
  });

  it.each([
    ['no document', 'ausente', null, 0],
    ['another run', 'outra-execucao', { execucao: 'exec-2' }, 0],
    ['an ended job', 'encerrado', { estado: 'concluido' }, 0],
    ['an older seq', 'outra-execucao', { seq: 3 }, 1],
  ] as const)('%s ⇒ `%s`: no call, no write, nothing queued', async (_caso, desfecho, doc, seq) => {
    const m = montar({ doc, passos: pausar() });
    const antes = m.db.escritas.length;
    expect((await m.rodar(seq)).desfecho).toBe(desfecho);
    expect(m.metodos()).toEqual([]);
    expect(m.db.escritas).toHaveLength(antes);
    expect(m.fila.chamadas).toEqual([]);
  });

  it('the stored seq one ahead ⇒ its task queued again at 60 s, no call, no write', async () => {
    const m = montar({ doc: { seq: 1 }, passos: pausar() });
    const antes = m.db.escritas.length;
    expect((await m.rodar(0)).desfecho).toBe('cortesia');
    expect(m.fila.chamadas).toEqual([enfileirada(1, 60)]);
    expect(m.metodos()).toEqual([]);
    expect(m.db.escritas).toHaveLength(antes);
  });

  it('the valve `off` ⇒ `erro valvula`, aviso raised, the credential never read', async () => {
    const m = montar({ valvula: MODO_LI.off, passos: pausar() });
    expect(await m.rodar()).toMatchObject({ desfecho: 'fim', estado: E.erro });
    expect(m.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.valvula });
    expect(m.db.ler(AVISO)).toMatchObject({ motivo: CODIGO_ANUNCIO_LI.valvula });
    expect(m.leuCredencial()).toBe(false);
    expect(m.metodos()).toEqual([]);
  });

  it('a Pausar error raises the status row and leaves an open Enviar row as it is', async () => {
    const m = montar({ valvula: MODO_LI.off, passos: pausar() });
    const enviar = {
      tipo: TIPO_AVISO.lojaIntegradaAnuncio,
      conta: CONTA,
      entidade: RAIZ,
      severidade: 'atencao',
      params: { acao: 'enviar', codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu },
      motivo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
      relogioEvento: 1,
      criadoEm: 1,
      atualizadoEm: 1,
      ocorrencias: 1,
      resolvidoEm: null,
      resolucaoMotivo: null,
    };
    m.db.seed(AVISO_ENVIAR, enviar);
    expect(await m.rodar()).toMatchObject({ desfecho: 'fim', estado: E.erro });
    expect(m.db.ler(AVISO)).toMatchObject({
      tipo: TIPO_AVISO.lojaIntegradaAnuncioStatus,
      motivo: CODIGO_ANUNCIO_LI.valvula,
    });
    expect(m.db.escritasEm(AVISO_ENVIAR)).toEqual([]);
    expect(m.db.ler(AVISO_ENVIAR)).toEqual(enviar);
  });

  it('the read switch off ⇒ `erro valvula`, zero calls', async () => {
    const m = montar({ chamadas: MODO_LI.off, passos: pausar() });
    expect(await m.rodar()).toMatchObject({ desfecho: 'fim', estado: E.erro });
    expect(m.lido().codigo).toBe(CODIGO_ANUNCIO_LI.valvula);
    expect(m.metodos()).toEqual([]);
  });

  it('⚠️ not built — an Enviar step its table has no executor for ⇒ `erro falha-interna`, one ERROR line, aviso, no credential read', async () => {
    const passo = { produtoId: RAIZ, etapa: P.foto, pausas: 0 };
    const { [P.foto]: _foto, ...semFoto } = ACAO_ENVIAR_LI.passos;
    const passos = { [ACAO_ANUNCIO_LI.enviar]: { ...ACAO_ENVIAR_LI, passos: semFoto } };
    const m = montar({ passos, doc: { acao: 'enviar', seq: 1, passo } });
    expect(await m.rodar(1)).toEqual({ desfecho: 'fim', estado: E.erro, etapa: P.foto });
    expect(m.lido()).toMatchObject({
      codigo: CODIGO_ANUNCIO_LI.falhaInterna,
      codigoDe: 'enviar',
    });
    expect(m.logger.error).toHaveBeenCalledTimes(1);
    expect(m.logger.error).toHaveBeenCalledWith(
      '[loja-integrada/anuncio] passo-nao-construido',
      expect.objectContaining({ produtoId: RAIZ, execucao: EXEC, seq: 1, etapa: P.foto }),
    );
    expect(m.db.ler(AVISO_ENVIAR)).toMatchObject({ motivo: CODIGO_ANUNCIO_LI.falhaInterna });
    expect(m.db.ler(AVISO)).toBeUndefined();
    expect(m.lido().mensagem).toContain('Clique em Enviar para continuar.');
    expect(m.leuCredencial()).toBe(false);
    expect(m.metodos()).toEqual([]);
  });

  it.each([
    ['an action not in the table', reativar(gateFeito), null],
    ['an action without the step', { [ACAO_ANUNCIO_LI.pausar]: acao({}) }, P.pausar],
  ] as const)(
    '⚠️ not built — %s ⇒ `erro falha-interna`, one ERROR line, aviso, no credential read',
    async (_caso, passos, etapa) => {
      const m = montar({ passos });
      expect(await m.rodar()).toEqual({ desfecho: 'fim', estado: E.erro, etapa });
      expect(m.lido()).toMatchObject({
        codigo: CODIGO_ANUNCIO_LI.falhaInterna,
        codigoDe: 'pausar',
      });
      expect(m.logger.error).toHaveBeenCalledTimes(1);
      expect(m.logger.error).toHaveBeenCalledWith(
        '[loja-integrada/anuncio] passo-nao-construido',
        expect.objectContaining({ produtoId: RAIZ, execucao: EXEC, seq: 0, etapa }),
      );
      expect(m.db.ler(AVISO)).toMatchObject({ motivo: CODIGO_ANUNCIO_LI.falhaInterna });
      expect(m.lido().mensagem).toContain('Clique em Pausar de novo.');
      expect(m.leuCredencial()).toBe(false);
      expect(m.metodos()).toEqual([]);
    },
  );

  it('seq 0 runs the start check once; its problems end `erro conferencia` with them', async () => {
    const problema = { produtoId: RAIZ, codigo: 'sem-vinculo', mensagem: 'Sem vínculo.' };
    const a = acao(
      { [P.pausar]: naLoja(false) },
      { inicio: { problemas: [problema], membros: null } },
    );
    const m = montar({ passos: { [ACAO_ANUNCIO_LI.pausar]: a } });
    await m.rodar();
    expect(a.conferencias).toEqual([0]);
    expect(m.lido()).toMatchObject({
      codigo: CODIGO_ANUNCIO_LI.conferencia,
      problemas: [problema],
    });
    expect(m.metodos()).toEqual([]);
  });

  it('seq 1 never runs the start check; the members it found ride the first decision', async () => {
    const membros = [{ produtoId: RAIZ, idLi: 500, feito: false, pular: [] }];
    const a = acao({ [P.gate]: gateFeito }, { inicio: { problemas: [], membros } });
    const m = montar({ doc: { acao: 'reativar' }, passos: { [ACAO_ANUNCIO_LI.reativar]: a } });
    await m.rodar(0);
    expect(m.lido().membros).toEqual(membros);
    m.db.seed(DOC, { ...m.db.ler(DOC), passo: { produtoId: RAIZ, etapa: 'gate', pausas: 0 } });
    await m.rodar(1);
    expect(a.conferencias).toEqual([0]);
  });

  it('`feito` ⇒ the next step stored one seq ahead and queued at 0 s', async () => {
    const m = montar({ doc: { acao: 'reativar' }, passos: reativar(gateFeito) });
    expect(await m.rodar()).toEqual({
      desfecho: 'passo',
      estado: E.executando,
      etapa: P.mostrarPai,
    });
    expect(m.lido()).toMatchObject({
      seq: 1,
      estado: E.executando,
      gate: GATE,
      passo: { produtoId: RAIZ, etapa: P.mostrarPai, pausas: 0 },
      despacho: 'despacho-1',
    });
    expect(m.fila.chamadas).toEqual([enfileirada(1, 0)]);
  });

  it('the last step ⇒ the end stamped at the SAME seq, under its own step, nothing queued', async () => {
    const m = montar({ passos: pausar() });
    expect(await m.rodar()).toEqual({ desfecho: 'fim', estado: E.concluido, etapa: P.pausar });
    expect(m.lido()).toMatchObject({ estado: E.concluido, seq: 0, pausado: true });
    // `toEqual`: a `toMatchObject` on `{}` matches any map.
    expect(m.lido().emEscrita).toEqual({});
    expect(m.puts()).toHaveLength(1);
    expect(m.reservaNoPut).toEqual(['despacho-1']);
    expect(m.fila.chamadas).toEqual([]);
  });

  it('the start check’s problems end the job WITH the members it found', async () => {
    const problema = { produtoId: RAIZ, codigo: 'sem-vinculo', mensagem: 'Sem vínculo.' };
    const a = acao(
      { [P.pausar]: naLoja(false) },
      { inicio: { problemas: [problema], membros: MEMBROS } },
    );
    const m = montar({ passos: { [ACAO_ANUNCIO_LI.pausar]: a } });
    await m.rodar();
    expect(m.lido()).toMatchObject({ codigo: CODIGO_ANUNCIO_LI.conferencia, membros: MEMBROS });
  });

  it('a stored passo runs as stored, never decided again from the start', async () => {
    const a = acao(
      { [P.gate]: lanca(new TypeError('o gate não devia rodar')), [P.mostrarPai]: olhar },
      { pausado: false },
    );
    const m = montar({
      doc: {
        acao: 'reativar',
        seq: 1,
        passo: { produtoId: RAIZ, etapa: 'mostrar-pai', pausas: 0 },
      },
      passos: { [ACAO_ANUNCIO_LI.reativar]: a },
    });
    expect(await m.rodar(1)).toMatchObject({ desfecho: 'pausa', etapa: P.mostrarPai });
    expect(m.lido().passo).toEqual({ produtoId: RAIZ, etapa: P.mostrarPai, pausas: 1 });
  });

  it('the next step is decided on the step’s own decisions: a child to check ⇒ `conferir-filho`', async () => {
    const gate = { ids: [501], aConferir: [501], voltas: 0 };
    const m = montar({
      doc: { acao: 'reativar' },
      passos: reativar(feitoCom({ decisoes: { gate } })),
    });
    expect(await m.rodar()).toMatchObject({ desfecho: 'passo', etapa: P.conferirFilho });
    expect(m.lido()).toMatchObject({ seq: 1, gate, passo: { etapa: P.conferirFilho } });
  });

  it('a finished step’s notes ride its checkpoint, a status job’s with its action as their case', async () => {
    const m = montar({
      doc: { acao: 'reativar' },
      passos: reativar(feitoCom({ decisoes: { gate: GATE }, notas: [NOTA] })),
    });
    expect((await m.rodar()).desfecho).toBe('passo');
    expect(m.lido().avisos).toMatchObject([
      { codigo: CODIGO_NOTA_ANUNCIO_LI.simulacao, caso: 'reativar' },
    ]);
  });

  const PROBLEMA = { produtoId: 'prod-filho-1', codigo: 'produto-removido', mensagem: 'frase' };

  it('a finished step’s problems ride its checkpoint as a decision', async () => {
    const m = montar({
      doc: { acao: 'reativar' },
      passos: reativar(feitoCom({ decisoes: { gate: GATE, problemas: [PROBLEMA] } })),
    });
    expect((await m.rodar()).desfecho).toBe('passo');
    expect(m.lido().problemas).toEqual([PROBLEMA]);
  });

  it('the action’s end is handed the last step’s decisions, beside the document it started from', async () => {
    const vistos: unknown[] = [];
    const a: AcaoConstruidaLi = {
      ...acao({ [P.pausar]: feitoCom({ decisoes: { problemas: [PROBLEMA] } }) }),
      fim: (e, decisoes) => {
        vistos.push({ guardados: e.doc.problemas, decisoes });
        return { estado: E.concluido, fatos: [], notas: [] };
      },
    };
    const m = montar({ passos: { [ACAO_ANUNCIO_LI.pausar]: a } });
    expect((await m.rodar()).desfecho).toBe('fim');
    expect(vistos).toEqual([{ guardados: [], decisoes: { problemas: [PROBLEMA] } }]);
  });
});

/* -------------------------------- soft pause -------------------------------- */

describe('the soft pause', () => {
  it('the same step one seq ahead, both counts up, queued at 60 s; the task resolves', async () => {
    const m = montar({ passos: pausar(olhar) });
    expect(await m.rodar()).toMatchObject({ desfecho: 'pausa', etapa: P.pausar });
    expect(m.lido()).toMatchObject({
      seq: 1,
      pausas: 1,
      passo: { produtoId: RAIZ, etapa: P.pausar, pausas: 1 },
    });
    expect(m.fila.chamadas).toEqual([enfileirada(1, 60)]);
  });

  it.each([
    [9, 'pausa', 10],
    [10, 'fim', 10],
  ] as const)('the run’s cap: stored %i ⇒ `%s`', async (pausas, desfecho, depois) => {
    const passo = { produtoId: RAIZ, etapa: 'pausar', pausas: 0 };
    const m = montar({ doc: { pausas, seq: 3, passo }, passos: pausar(olhar) });
    expect(await m.rodar(3)).toMatchObject({ desfecho, etapa: P.pausar });
    expect(m.lido().pausas).toBe(depois);
    if (desfecho === 'fim') expect(m.lido().codigo).toBe(CODIGO_ANUNCIO_LI.lojaNaoRespondeu);
  });

  it('a 429 on the deciding GET ⇒ a look, no PUT, no attempt spent', async () => {
    const m = montar({ passos: pausar() });
    m.p.fila.push(naProxima(DETALHE, 'GET', () => respostaJson(429, { erro: 'limite' })));
    expect((await m.rodar()).desfecho).toBe('pausa');
    expect(m.puts()).toEqual([]);
    expect(m.lido().passo).toEqual({ produtoId: RAIZ, etapa: P.pausar, pausas: 1 });
  });

  it('a 503 on the GET pauses; on the PUT (sent) it is rethrown, the reservation kept', async () => {
    const leitura = montar({ passos: pausar() });
    leitura.p.fila.push(naProxima(DETALHE, 'GET', () => respostaJson(503, { erro: 'x' })));
    expect((await leitura.rodar()).desfecho).toBe('pausa');

    const escrita = montar({
      passos: pausar(),
      loja: { putProduto: { uma: [{ status: 503, chegou: false }] } },
    });
    await expect(escrita.rodar()).rejects.toBeInstanceOf(LiHttpError);
    expect(escrita.puts()).toHaveLength(1);
    expect(escrita.lido()).toMatchObject({ seq: 0, estado: E.executando });
    expect(escrita.lido().emEscrita[RAIZ]?.despacho).toBe('despacho-1');
  });

  it('⚠️ a 429 on the PUT is rethrown, never a refusal', async () => {
    const m = montar({
      passos: pausar(),
      loja: { putProduto: { uma: [{ status: 429, chegou: false }] } },
    });
    await expect(m.rodar()).rejects.toBeInstanceOf(LiHttpError);
    expect(m.lido().estado).toBe(E.executando);
  });

  it('⚠️ a failure naming a PUT is rethrown even when this run sent nothing', async () => {
    const recusa = new LiHttpError({
      operacao: 'teste',
      metodo: 'PUT',
      caminho: PUT,
      correlationId: 'c-1',
      refCredencial: null,
      status: 503,
    });
    const m = montar({ passos: pausar(lanca(recusa)) });
    await expect(m.rodar()).rejects.toBe(recusa);
    expect(m.lido()).toMatchObject({ seq: 0, pausas: 0 });
  });

  it('another dispatch’s write under 5 minutes old ⇒ a WAIT, zero calls', async () => {
    const em = AGORA_MS;
    const emEscrita = {
      [RAIZ]: { idLi: 500, resumo: RESUMO, vezes: 1, despacho: 'despacho-outro', em },
    };
    const m = montar({ doc: { emEscrita }, passos: pausar() });
    expect((await m.rodar()).desfecho).toBe('pausa');
    expect(m.metodos()).toEqual([]);
    expect(m.lido()).toMatchObject({ pausas: 1, passo: { pausas: 0 } });
    expect(m.fila.chamadas).toEqual([enfileirada(1, 60)]);
  });

  it.each([
    [299_999, 'pausa', 0],
    [300_000, 'fim', 1],
  ] as const)(
    'another dispatch’s write exactly %i ms old ⇒ `%s`',
    async (idade, desfecho, puts) => {
      // `rodar` moves the clock 1 s before the dispatch reads it.
      const em = AGORA_MS + 1_000 - idade;
      const emEscrita = {
        [RAIZ]: { idLi: 500, resumo: RESUMO, vezes: 1, despacho: 'despacho-outro', em },
      };
      const m = montar({ doc: { emEscrita }, passos: pausar() });
      expect((await m.rodar()).desfecho).toBe(desfecho);
      expect(m.puts()).toHaveLength(puts);
    },
  );

  it('a stored passo keeps its own looks: one more look ⇒ one more on them', async () => {
    const passo = { produtoId: RAIZ, etapa: 'pausar', pausas: 3 };
    const m = montar({ doc: { seq: 2, pausas: 2, passo }, passos: pausar(olhar) });
    expect((await m.rodar(2)).desfecho).toBe('pausa');
    expect(m.lido()).toMatchObject({ seq: 3, pausas: 3, passo: { etapa: P.pausar, pausas: 4 } });
  });

  it('a pause at seq 0 stores the members the start check found', async () => {
    const a = acao({ [P.pausar]: olhar }, { inicio: { problemas: [], membros: MEMBROS } });
    const m = montar({ passos: { [ACAO_ANUNCIO_LI.pausar]: a } });
    expect((await m.rodar()).desfecho).toBe('pausa');
    expect(m.lido()).toMatchObject({ seq: 1, membros: MEMBROS });
  });

  it('the deciding GET cut by the network ⇒ a look, no PUT, nothing rethrown', async () => {
    const m = montar({ passos: pausar() });
    m.p.fila.push(naProxima(DETALHE, 'GET', () => new TypeError('conexão caiu')));
    expect((await m.rodar()).desfecho).toBe('pausa');
    expect(m.puts()).toEqual([]);
    expect(m.lido().passo).toEqual({ produtoId: RAIZ, etapa: P.pausar, pausas: 1 });
  });

  it('the task’s write deadline passed before the PUT ⇒ a look, nothing sent, nothing reserved', async () => {
    const m = montar({ passos: pausar() });
    let movido = false;
    m.p.fila.push((r) => {
      if (!movido && r.metodo === 'GET' && r.caminho === DETALHE) {
        movido = true;
        m.relogio.agoraMs += 261_000;
      }
      return null;
    });
    expect((await m.rodar()).desfecho).toBe('pausa');
    expect(m.puts()).toEqual([]);
    expect(m.lido().emEscrita).toEqual({});
    expect(m.lido().passo).toEqual({ produtoId: RAIZ, etapa: P.pausar, pausas: 1 });
  });

  it('the credential saved again after the deciding GET ⇒ a look, no PUT', async () => {
    const m = montar({ passos: pausar() });
    let salva = false;
    m.p.fila.push((r) => {
      if (!salva && r.metodo === 'GET' && r.caminho === DETALHE) {
        salva = true;
        seedCredencial(m.db, CONTA, { tokenAtualizadoEmMs: AGORA_MS - 1_000 });
      }
      return null;
    });
    expect((await m.rodar()).desfecho).toBe('pausa');
    expect(m.metodos()).toEqual(['GET']);
    expect(m.puts()).toEqual([]);
    expect(m.lido().passo).toEqual({ produtoId: RAIZ, etapa: P.pausar, pausas: 1 });
  });

  it('a 401 on the PUT whose confirming read answers 503 ⇒ a look, never `recusado-pela-loja`', async () => {
    const m = montar({
      passos: pausar(),
      loja: { putProduto: { uma: [{ status: 401, chegou: false }] } },
    });
    let gets = 0;
    m.p.fila.push((r) => {
      if (r.metodo !== 'GET' || r.caminho !== DETALHE) return null;
      gets += 1;
      return gets === 2 ? respostaJson(503, { erro: 'x' }) : null;
    });
    expect((await m.rodar()).desfecho).toBe('pausa');
    expect(m.lido()).toMatchObject({ estado: E.executando, seq: 1, codigo: null });
    expect(m.metodos()).toEqual(['GET', 'PUT', 'GET']);
  });

  it('NEAR-MISS: one older than 5 minutes ⇒ the step runs', async () => {
    const em = AGORA_MS - 300_000;
    const emEscrita = {
      [RAIZ]: { idLi: 500, resumo: RESUMO, vezes: 1, despacho: 'despacho-outro', em },
    };
    const m = montar({ doc: { emEscrita }, passos: pausar() });
    expect((await m.rodar()).desfecho).toBe('fim');
    expect(m.puts()).toHaveLength(1);
  });
});

/* --------------------------------- failures --------------------------------- */

describe('a compare-and-set reservation nothing followed', () => {
  /** A photo record of store product 500, in phase `fase`. */
  const registro = (fase: string): DocData => ({
    idLi: 500,
    fase,
    totalFotos: 1,
    lista: [{ arquivoId: 'arq-1', tabela: false }],
    novas: [],
    recusadas: [],
    antigas: [],
    emEnvio: null,
    naLoja: [],
    em: AGORA_MS,
  });
  /** Reserves the record `enviando` over `completa`, runs `depois`, then looks: nothing is sent. */
  const reservaELha = (depois: () => void): ExecutorDePassoLi => ({
    async executar(e) {
      await e.reservar([
        { campo: 'fotos', por: registro('enviando'), antes: registro('completa') },
      ]);
      depois();
      return { kind: 'pausa', fatos: [], notas: [], olhada: true };
    },
  });

  it('the pause puts back exactly the value it replaced', async () => {
    const m = montar({
      doc: { fotos: registro('completa') },
      passos: pausar(reservaELha(() => undefined)),
    });
    expect((await m.rodar()).desfecho).toBe('pausa');
    expect(m.lido().fotos).toEqual(registro('completa'));
  });

  it('⚠️ NEAR-MISS: a record another writer stored over ours is never overwritten', async () => {
    const outro = { m: null as ReturnType<typeof montar> | null };
    const m = montar({
      doc: { fotos: registro('completa') },
      passos: pausar(
        reservaELha(() => {
          const db = outro.m?.db;
          if (db !== undefined) db.seed(DOC, { ...db.ler(DOC), fotos: registro('mantida') });
        }),
      ),
    });
    outro.m = m;
    expect((await m.rodar()).desfecho).toBe('pausa');
    expect(m.lido().fotos).toEqual(registro('mantida'));
  });
});

describe('failures', () => {
  it('a 403 on the PUT while reads work ⇒ `recusado-pela-loja`, nothing parked, aviso', async () => {
    const m = montar({
      passos: pausar(),
      loja: { putProduto: { uma: [{ status: 403, chegou: false }] } },
    });
    const antes = m.db.ler(caminhoCredencial(CONTA));
    expect((await m.rodar()).estado).toBe(E.erro);
    expect(m.lido()).toMatchObject({ codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja });
    expect(m.lido().emEscrita).toEqual({});
    expect(m.db.ler(caminhoCredencial(CONTA))).toEqual(antes);
    expect(m.metodos()).toEqual(['GET', 'PUT', 'GET']);
    expect(m.db.ler(AVISO)?.params).toMatchObject({ codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja });
  });

  it('a 401 on the PUT and on the confirming read ⇒ parked, `erro credencial`', async () => {
    const m = montar({
      passos: pausar(),
      loja: { putProduto: { uma: [{ status: 401, chegou: false }] } },
    });
    let gets = 0;
    // Stays at the head of the queue: only the second GET (the confirming read) is refused.
    m.p.fila.push((r) => {
      if (r.metodo !== 'GET' || r.caminho !== DETALHE) return null;
      gets += 1;
      return gets === 2 ? respostaJson(401, { erro: 'x' }) : null;
    });
    expect((await m.rodar()).estado).toBe(E.erro);
    expect(m.lido().codigo).toBe(CODIGO_ANUNCIO_LI.credencial);
    expect(m.metodos()).toEqual(['GET', 'PUT', 'GET']);
    expect(m.db.ler(caminhoCredencial(CONTA))?.reconexaoPendente).toMatchObject({ status: 401 });
  });

  it('a 401 on the deciding GET ⇒ parked, `erro credencial`, no PUT', async () => {
    const m = montar({ passos: pausar() });
    m.p.fila.push(naProxima(DETALHE, 'GET', () => respostaJson(401, { erro: 'x' })));
    expect((await m.rodar()).estado).toBe(E.erro);
    expect(m.lido().codigo).toBe(CODIGO_ANUNCIO_LI.credencial);
    expect(m.puts()).toEqual([]);
    expect(m.db.ler(caminhoCredencial(CONTA))?.reconexaoPendente).toMatchObject({ status: 401 });
  });

  it('a 400 on the PUT ⇒ `recusado-pela-loja` {400}, one PUT, our reservation cleared', async () => {
    const m = montar({
      passos: pausar(),
      loja: { putProduto: { uma: [{ status: 400, chegou: false }] } },
    });
    await m.rodar();
    expect(m.puts()).toHaveLength(1);
    expect(m.reservaNoPut).toEqual(['despacho-1']);
    expect(m.lido()).toMatchObject({ codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja });
    expect(m.lido().emEscrita).toEqual({});
    expect(m.lido().mensagem).toContain('400');
  });

  it('a parked conta ⇒ `erro credencial`, zero calls', async () => {
    const parada = montar({
      passos: pausar(),
      credencial: { reconexaoPendente: { desdeMs: 1, status: 401, refCredencial: 'a.1' } },
    });
    await parada.rodar();
    expect(parada.lido().codigo).toBe(CODIGO_ANUNCIO_LI.credencial);
    expect(parada.metodos()).toEqual([]);
  });

  it('an inactive conta ⇒ `erro conferencia` with its problem, zero calls', async () => {
    const inativa = montar({ passos: pausar(), conta: { ativo: false } });
    await inativa.rodar();
    expect(inativa.lido()).toMatchObject({
      codigo: CODIGO_ANUNCIO_LI.conferencia,
      problemas: [{ produtoId: null, codigo: 'conta-inativa' }],
    });
    expect(inativa.metodos()).toEqual([]);
  });

  it('a conta gone ⇒ `erro conferencia` too, zero calls', async () => {
    const sem = montar({ passos: pausar(), conta: null });
    await sem.rodar();
    expect(sem.lido()).toMatchObject({
      codigo: CODIGO_ANUNCIO_LI.conferencia,
      problemas: [{ produtoId: null, codigo: 'conta-inativa' }],
    });
    expect(sem.metodos()).toEqual([]);
  });

  it('the credential deleted mid-job ⇒ `erro credencial`, zero calls, nothing rethrown', async () => {
    const m = montar({ passos: pausar() });
    await docCredencial(asDb(m.db), CONTA).delete();
    expect(await m.rodar()).toMatchObject({ desfecho: 'fim', estado: E.erro });
    expect(m.lido().codigo).toBe(CODIGO_ANUNCIO_LI.credencial);
    expect(m.metodos()).toEqual([]);
  });

  it('a read 401 for a token saved again meanwhile ⇒ rethrown, nothing parked, the job running', async () => {
    const m = montar({ passos: pausar() });
    m.p.fila.push(
      naProxima(DETALHE, 'GET', () => {
        seedCredencial(m.db, CONTA, { tokenAtualizadoEmMs: AGORA_MS - 1_000 });
        return respostaJson(401, { erro: 'x' });
      }),
    );
    await expect(m.rodar()).rejects.toBeInstanceOf(LiAuthError);
    expect(m.lido()).toMatchObject({ estado: E.executando, seq: 0, codigo: null });
    expect(m.db.ler(caminhoCredencial(CONTA))?.reconexaoPendente).toBeNull();
    expect(m.puts()).toEqual([]);
  });

  it.each([
    ['a Pausar', 'pausar', pausar(), true],
    [
      'NEAR-MISS: a Reativar',
      'reativar',
      reativar(naLoja(true, { decisoes: { gate: GATE } })),
      false,
    ],
  ] as const)(
    '%s ended `credencial`: “may still be on sale” on the card and on the aviso ⇒ %s',
    async (_caso, acaoDoJob, passos, naVenda) => {
      const m = montar({ doc: { acao: acaoDoJob }, passos });
      m.p.fila.push(naProxima(DETALHE, 'GET', () => respostaJson(401, { erro: 'x' })));
      expect((await m.rodar()).estado).toBe(E.erro);
      const { codigo, mensagem } = m.lido();
      expect(codigo).toBe(CODIGO_ANUNCIO_LI.credencial);
      expect(mensagem?.includes('ainda pode estar à venda')).toBe(naVenda);
      expect(m.db.ler(AVISO)?.params).toMatchObject({ mensagem });
    },
  );

  it.each([
    [
      'a Pausar, the read switch off at the write context',
      'pausar',
      pausar(lanca(new LiChamadasDesligadasError(CONTA))),
      CODIGO_ANUNCIO_LI.valvula,
      'desligado no meio. O produto ainda pode estar à venda. Tente',
      P.pausar,
    ],
    [
      'a Pausar, the conta made inactive',
      'pausar',
      pausar(lanca(new LiContaInativaError(CONTA))),
      CODIGO_ANUNCIO_LI.conferencia,
      'problemas. O produto ainda pode estar à venda. Corrija os itens da lista e clique em Pausar.',
      P.pausar,
    ],
    [
      'NEAR-MISS: a Reativar, the read switch off at the write context',
      'reativar',
      reativar(lanca(new LiChamadasDesligadasError(CONTA))),
      CODIGO_ANUNCIO_LI.valvula,
      'desligado no meio. Tente de novo quando ele voltar.',
      P.gate,
    ],
    [
      'NEAR-MISS: a Reativar, the conta made inactive',
      'reativar',
      reativar(lanca(new LiContaInativaError(CONTA))),
      CODIGO_ANUNCIO_LI.conferencia,
      'problemas. Corrija os itens da lista e clique em Reativar.',
      P.gate,
    ],
  ] as const)(
    '%s mid-step ⇒ told as that action, under the step it ran',
    async (_caso, acaoDoJob, passos, codigo, trecho, etapa) => {
      const m = montar({ doc: { acao: acaoDoJob }, passos });
      expect(await m.rodar()).toEqual({ desfecho: 'fim', estado: E.erro, etapa });
      expect(m.lido().codigo).toBe(codigo);
      expect(m.lido().mensagem).toContain(trecho);
    },
  );

  it('an aviso after the context opened names the conta by its name; before it, by its id', async () => {
    const m = montar({
      passos: pausar(),
      loja: { putProduto: { uma: [{ status: 403, chegou: false }] } },
    });
    await m.rodar();
    expect(m.db.ler(AVISO)?.params).toMatchObject({ loja: `Loja ${CONTA}` });
    const fechada = montar({ valvula: MODO_LI.off, passos: pausar() });
    await fechada.rodar();
    expect(fechada.db.ler(AVISO)?.params).toMatchObject({ loja: CONTA });
  });

  it('a dry run ⇒ `simulado` with its note, `pausado` unchanged, no PUT, no aviso', async () => {
    const m = montar({ valvula: MODO_LI.dryRun, passos: pausar() });
    expect((await m.rodar()).estado).toBe(E.simulado);
    expect(m.puts()).toEqual([]);
    expect(m.lido()).toMatchObject({ estado: E.simulado, pausado: false });
    expect(m.lido().avisos).toMatchObject([
      { codigo: CODIGO_NOTA_ANUNCIO_LI.simulacao, caso: 'pausar' },
    ]);
    expect(m.db.ler(AVISO)).toBeUndefined();
  });
});

/* --------------------------- the end and its aviso --------------------------- */

describe('the end stamp and its aviso', () => {
  it('the last step’s decisions and notes ride the end stamp, the notes with the action as their case', async () => {
    const url = 'https://loja.invalid/produto/sku-a';
    const m = montar({ passos: pausar(naLoja(false, { decisoes: { url }, notas: [NOTA] })) });
    expect((await m.rodar()).estado).toBe(E.concluido);
    expect(m.lido().url).toBe(url);
    expect(m.lido().avisos).toMatchObject([
      { codigo: CODIGO_NOTA_ANUNCIO_LI.simulacao, caso: 'pausar' },
    ]);
  });

  it.each([
    ['a finished step', { kind: 'feito', fatos: [], decisoes: { gate: GATE }, notas: [] }, 1],
    ['a pause', { kind: 'pausa', fatos: [], notas: [], olhada: true }, 1],
    ['an end', { kind: 'fim', fim: { estado: E.concluido, fatos: [], notas: [] } }, 0],
    [
      'an end in error',
      {
        kind: 'fim',
        fim: {
          estado: E.erro,
          codigo: CODIGO_ANUNCIO_LI.falhaInterna,
          params: { acao: 'reativar' },
          problemas: [],
          fatos: [],
          notas: [],
        },
      },
      0,
    ],
  ] as const)(
    'the address a step read lands with that dispatch’s own write: %s',
    async (_caso, d, seq) => {
      const url = 'https://loja.invalid/produto/sku-a';
      const desfecho = d.kind === 'feito' ? { ...d, estagioTerminado: false } : d;
      const executor: ExecutorDePassoLi = {
        executar: (e) => {
          e.anotarEndereco(500, url);
          e.anotarEndereco(501, '/relativo');
          return Promise.resolve(desfecho);
        },
      };
      const m = montar({ doc: { membros: MEMBROS }, passos: reativar(executor) });
      m.db.seed(DOC, { ...m.db.ler(DOC), acao: 'reativar' });
      await m.rodar();
      expect(m.lido()).toMatchObject({ url, urlDe: 500, seq });
      expect(m.escritasEm(DOC)).toHaveLength(1);
    },
  );

  it.each([
    ['an Enviar', 'enviar', CODIGO_ANUNCIO_LI.lojaNaoRespondeu],
    ['NEAR-MISS: a Pausar', 'pausar', null],
  ] as const)(
    '%s’s error on the card, then a Pausar that ends well ⇒ codigo %s',
    async (_caso, codigoDe, codigo) => {
      const m = montar({
        doc: {
          codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
          codigoDe,
          mensagem: 'A loja não respondeu.',
        },
        passos: pausar(),
      });
      expect((await m.rodar()).estado).toBe(E.concluido);
      expect(m.lido()).toMatchObject({ codigo, codigoDe: codigo === null ? null : codigoDe });
    },
  );

  it('more problems than the schema holds ⇒ the end stamps the first ones only', async () => {
    const problemas = Array.from({ length: MAX_VARIACOES_LI + 5 }, (_, i) => ({
      produtoId: null,
      codigo: 'sem-vinculo',
      mensagem: `Problema ${String(i)}.`,
    }));
    const a = acao({ [P.pausar]: naLoja(false) }, { inicio: { problemas, membros: null } });
    const m = montar({ passos: { [ACAO_ANUNCIO_LI.pausar]: a } });
    expect(await m.rodar()).toMatchObject({ desfecho: 'fim', estado: E.erro });
    expect(m.lido().problemas).toEqual(problemas.slice(0, MAX_VARIACOES_LI + 1));
  });

  it('an `erro` end whose aviso fails leaves the job running for the retry', async () => {
    const m = montar({ valvula: MODO_LI.off, passos: pausar() });
    m.db.falharEscrita(AVISO, grpc(14, 'indisponivel'));
    await expect(m.rodar()).rejects.toThrow();
    expect(m.lido()).toMatchObject({ estado: E.executando, seq: 0, codigo: null });
  });

  it('⚠️ a dead job’s `concluido` after a takeover never closes the aviso the takeover raised', async () => {
    const m = montar({});
    const tomada: { r?: unknown } = {};
    const tomarEFazer: ExecutorDePassoLi = {
      executar: async () => {
        // Another run (a Reativar) takes the job over, and its first dispatch ends at once.
        m.db.seed(DOC, docAnuncio({ acao: 'reativar', execucao: 'exec-2' }));
        tomada.r = await m.rodarFechado('exec-2');
        m.relogio.agoraMs += 5_000;
        return { kind: 'feito', fatos: [], decisoes: {}, notas: [], estagioTerminado: true };
      },
    };
    expect((await m.rodar(0, 0, pausar(tomarEFazer))).desfecho).toBe('parado');
    expect(tomada.r).toMatchObject({ desfecho: 'fim', estado: E.erro });
    expect(m.lido()).toMatchObject({ execucao: 'exec-2', codigo: CODIGO_ANUNCIO_LI.valvula });
    expect(m.db.ler(AVISO)).toMatchObject({
      motivo: CODIGO_ANUNCIO_LI.valvula,
      params: { acao: 'reativar' },
    });
    expect(m.db.ler(AVISO)?.resolvidoEm ?? null).toBeNull();
  });

  it('NEAR-MISS: the job’s own `concluido` closes the aviso an earlier run raised', async () => {
    const m = montar({ passos: pausar() });
    expect(await m.rodarFechado(EXEC)).toMatchObject({ desfecho: 'fim', estado: E.erro });
    m.db.seed(DOC, docAnuncio());
    expect(await m.rodar()).toMatchObject({ desfecho: 'fim', estado: E.concluido });
    expect(m.db.ler(AVISO)).toMatchObject({ resolucaoMotivo: 'anuncio-concluido' });
  });
});

/* ------------------------- lost replies and overlap ------------------------- */

describe('lost replies and overlapping dispatches', () => {
  it('the reservation’s reply lost ⇒ recognised as ours: exactly one PUT, the step ends', async () => {
    const m = montar({ passos: pausar() });
    m.db.respostaPerdidaNaProximaEscrita(DOC);
    expect((await m.rodar()).estado).toBe(E.concluido);
    expect(m.puts()).toHaveLength(1);
    expect(m.reservaNoPut).toEqual(['despacho-1']);
  });

  it('the checkpoint’s reply lost ⇒ the chain goes on with our delay', async () => {
    const m = montar({ doc: { acao: 'reativar' }, passos: reativar(gateFeito) });
    m.db.respostaPerdidaNaProximaEscrita(DOC);
    expect((await m.rodar()).desfecho).toBe('passo');
    expect(m.fila.chamadas).toEqual([enfileirada(1, 0)]);
  });

  it('⚠️ the checkpoint’s reply lost and a fact merge before the re-read ⇒ still ours: the chain goes on at 0 s', async () => {
    const m = montar({
      doc: { acao: 'reativar', pausado: true, emEscrita: { 'prod-outro': OUTRA } },
      pai: { ativo: false },
      passos: reativar(naLoja(true, { decisoes: { gate: GATE } })),
    });
    m.db.antesDaProximaEscrita(DOC, () => undefined);
    m.db.antesDaProximaEscrita(DOC, () => {
      m.db.respostaPerdidaNaProximaEscrita(DOC);
      m.db.antesDaProximaLeitura(DOC, tirarOutra(m.db));
    });
    expect(await m.rodar()).toMatchObject({ desfecho: 'passo', etapa: P.mostrarPai });
    expect(m.fila.chamadas).toEqual([enfileirada(1, 0)]);
    expect(m.lido()).toMatchObject({ seq: 1, despacho: 'despacho-1' });
    expect(m.lido().emEscrita).toEqual({});
  });

  describe('the checkpoint beaten by another dispatch’s checkpoint of the same step', () => {
    const comFato = devolve({
      kind: 'feito',
      fatos: [{ mapa: 'ocultos', produtoId: 'prod-filho', por: 501 }],
      decisoes: { gate: GATE },
      notas: [],
      estagioTerminado: true,
    });
    const outro = { produtoId: RAIZ, etapa: 'mostrar-pai', pausas: 0 };
    const vencer = (m: ReturnType<typeof montar>) => () => {
      m.db.seed(
        DOC,
        docAnuncio({ acao: 'reativar', seq: 1, despacho: 'despacho-outro', passo: outro }),
      );
    };

    it('⇒ our facts merged, its decisions kept, the courtesy at 60 s, never rethrown', async () => {
      const m = montar({ doc: { acao: 'reativar' }, passos: reativar(comFato) });
      m.db.antesDaProximaEscrita(DOC, vencer(m));
      expect((await m.rodar()).desfecho).toBe('cortesia');
      expect(m.fila.chamadas).toEqual([enfileirada(1, 60)]);
      expect(m.lido()).toMatchObject({
        seq: 1,
        despacho: 'despacho-outro',
        passo: outro,
        ocultos: { 'prod-filho': 501 },
      });
      expect(m.lido().gate).toBeNull();
    });

    it('the courtesy refused ⇒ `parado` on the FIRST attempt too, nothing stamped', async () => {
      const m = montar({ doc: { acao: 'reativar' }, passos: reativar(comFato) });
      m.fila.falha = falhaDoFunctions('unknown-error', 503);
      m.db.antesDaProximaEscrita(DOC, vencer(m));
      expect((await m.rodar(0, 0)).desfecho).toBe('parado');
      expect(m.lido()).toMatchObject({ seq: 1, estado: E.executando, despacho: 'despacho-outro' });
      expect(m.db.ler(AVISO)).toBeUndefined();
    });
  });

  it('⚠️ two dispatches of one seq at once ⇒ one PUT, one successor, the next step stored once', async () => {
    const m = montar({
      doc: { acao: 'reativar', pausado: true },
      pai: { ativo: false },
      passos: reativar(naLoja(true, { decisoes: { gate: GATE } })),
    });
    const segundo: { r?: unknown } = {};
    m.db.antesDaProximaEscrita(DOC, async () => {
      segundo.r = await m.rodar(0);
    });
    expect((await m.rodar(0)).desfecho).toBe('parado');
    expect(segundo.r).toMatchObject({ desfecho: 'passo' });
    expect(m.puts()).toHaveLength(1);
    expect(m.reservaNoPut).toEqual(['despacho-2']);
    expect(m.fila.chamadas).toEqual([enfileirada(1, 0)]);
    expect(m.lido()).toMatchObject({
      seq: 1,
      passo: { etapa: P.mostrarPai },
      despacho: 'despacho-2',
    });
  });

  it('⚠️ a second dispatch between the first’s reservation and its checkpoint ⇒ one PUT in all', async () => {
    const m = montar({
      doc: { acao: 'reativar', pausado: true },
      pai: { ativo: false },
      passos: reativar(naLoja(true, { decisoes: { gate: GATE } })),
    });
    const segundo: { r?: unknown } = {};
    m.db.antesDaProximaEscrita(DOC, () => undefined);
    m.db.antesDaProximaEscrita(DOC, async () => {
      segundo.r = await m.rodar(0);
      // The queue refuses the courtesy: the first dispatch stops, it does not rethrow.
      m.fila.falha = falhaDoFunctions('unknown-error', 503);
    });
    expect((await m.rodar(0)).desfecho).toBe('parado');
    expect(segundo.r).toMatchObject({ desfecho: 'pausa' });
    expect(m.lido()).toMatchObject({ seq: 1, passo: { etapa: P.gate, pausas: 0 } });
    expect(m.lido().emEscrita).toEqual({});
    m.fila.falha = null;
    expect((await m.rodar(1)).desfecho).toBe('passo');
    expect(m.puts()).toHaveLength(1);
  });

  it('a same-run fact merge before the reservation ⇒ nothing sent, a wait on the fresh version', async () => {
    const m = montar({ passos: pausar() });
    m.db.antesDaProximaEscrita(DOC, () => {
      m.db.seed(DOC, { ...m.db.ler(DOC), ocultos: { 'prod-filho': 501 } });
    });
    expect((await m.rodar()).desfecho).toBe('pausa');
    expect(m.puts()).toEqual([]);
    expect(m.lido()).toMatchObject({
      seq: 1,
      pausas: 1,
      ocultos: { 'prod-filho': 501 },
      passo: { pausas: 0 },
    });
    expect(m.fila.chamadas).toEqual([enfileirada(1, 60)]);
  });

  it('a takeover between the deciding read and the reservation ⇒ no PUT, the new run untouched', async () => {
    const m = montar({ passos: pausar() });
    let tomado: DocData | undefined;
    m.db.antesDaProximaEscrita(DOC, () => {
      m.db.seed(DOC, docAnuncio({ execucao: 'exec-2', seq: 4, despacho: 'despacho-outro' }));
      tomado = m.db.ler(DOC);
    });
    expect((await m.rodar()).desfecho).toBe('parado');
    expect(m.puts()).toEqual([]);
    expect(m.db.ler(DOC)).toEqual(tomado);
    expect(m.fila.chamadas).toEqual([]);
  });
});

/* ------------------------------ the last attempt ------------------------------ */

describe('the queue’s last attempt', () => {
  const ULTIMA = 2;
  const CONTEXTO_HTTP = {
    operacao: 'teste',
    caminho: PUT,
    correlationId: 'c-1',
    refCredencial: null,
  };
  const ordem = (m: ReturnType<typeof montar>) =>
    m.db.escritas.map((w) =>
      w.caminho === DOC ? 'anuncio' : w.caminho === AVISO ? 'aviso' : 'outro',
    );

  it('a 503 on the PUT ⇒ the aviso, THEN `loja-nao-respondeu` stamped, then rethrown', async () => {
    const m = montar({
      passos: pausar(),
      loja: { putProduto: { uma: [{ status: 503, chegou: false }] } },
    });
    await expect(m.rodar(0, ULTIMA)).rejects.toBeInstanceOf(LiHttpError);
    expect(m.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu });
    expect(ordem(m).slice(-2)).toEqual(['aviso', 'anuncio']);
    // Sent, so maybe in flight: the reservation stays.
    expect(m.lido().emEscrita[RAIZ]?.despacho).toBe('despacho-1');
  });

  it('a TypeError ⇒ `falha-interna`, the same error rethrown', async () => {
    const bug = new TypeError('defeito');
    const m = montar({ passos: pausar(lanca(bug)) });
    await expect(m.rodar(0, ULTIMA)).rejects.toBe(bug);
    expect(m.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.falhaInterna });
    expect(m.db.ler(AVISO)).toMatchObject({ motivo: CODIGO_ANUNCIO_LI.falhaInterna });
  });

  it('NEAR-MISS: the same TypeError before the last attempt ⇒ rethrown, nothing written', async () => {
    const bug = new TypeError('defeito');
    const m = montar({ passos: pausar(lanca(bug)) });
    const antes = m.db.escritas.length;
    await expect(m.rodar(0, ULTIMA - 1)).rejects.toBe(bug);
    expect(m.db.escritas).toHaveLength(antes);
  });

  it('a Firestore failure of the checkpoint ⇒ the aviso and the error stamp still land', async () => {
    const m = montar({ doc: { acao: 'reativar' }, passos: reativar(gateFeito) });
    const queda = grpc(14, 'indisponivel');
    m.db.falharEscrita(DOC, queda);
    m.db.antesDaProximaEscrita(AVISO, () => {
      m.db.falharEscrita(DOC, null);
    });
    await expect(m.rodar(0, ULTIMA)).rejects.toBe(queda);
    expect(m.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.falhaInterna,
      seq: 0,
    });
    expect(m.db.ler(AVISO)).toMatchObject({ motivo: CODIGO_ANUNCIO_LI.falhaInterna });
  });

  it('our checkpoint landed and the queue refuses ⇒ `erro falha-interna` on seq + 1, not rethrown', async () => {
    const m = montar({ doc: { acao: 'reativar' }, passos: reativar(gateFeito) });
    m.fila.falha = falhaDoFunctions('unknown-error', 503);
    expect((await m.rodar(0, ULTIMA)).desfecho).toBe('parado');
    expect(m.lido()).toMatchObject({
      seq: 1,
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.falhaInterna,
      codigoDe: 'reativar',
    });
    expect(m.db.ler(AVISO)).toMatchObject({ motivo: CODIGO_ANUNCIO_LI.falhaInterna });
  });

  it('NEAR-MISS: before the last attempt the same refusal is rethrown, the job left running', async () => {
    const m = montar({ doc: { acao: 'reativar' }, passos: reativar(gateFeito) });
    m.fila.falha = falhaDoFunctions('unknown-error', 503);
    await expect(m.rodar(0, ULTIMA - 1)).rejects.toThrow();
    expect(m.lido()).toMatchObject({ seq: 1, estado: E.executando });
  });

  it('⚠️ seq + 1 moved by ANOTHER dispatch: the courtesy, never a stamp, never rethrown', async () => {
    const bug = new TypeError('defeito');
    const mover = (m: ReturnType<typeof montar>) => () => {
      m.db.seed(DOC, docAnuncio({ acao: 'reativar', seq: 1, despacho: 'despacho-outro' }));
    };
    const ok = montar({ doc: { acao: 'reativar' } });
    expect((await ok.rodar(0, ULTIMA, reativar(lanca(bug, mover(ok))))).desfecho).toBe('cortesia');
    expect(ok.fila.chamadas).toEqual([enfileirada(1, 60)]);

    const recusada = montar({ doc: { acao: 'reativar' } });
    recusada.fila.falha = falhaDoFunctions('unknown-error', 503);
    const r = await recusada.rodar(0, ULTIMA, reativar(lanca(bug, mover(recusada))));
    expect(r.desfecho).toBe('parado');
    expect(recusada.lido()).toMatchObject({
      seq: 1,
      estado: E.executando,
      despacho: 'despacho-outro',
    });
    expect(recusada.db.ler(AVISO)).toBeUndefined();
  });

  describe('an Enviar standing at a create whose intent is open', () => {
    const NOVO = [{ produtoId: RAIZ, idLi: null, feito: false, pular: [] }];
    const intencaoDe = (produtoId: string, despacho = 'despacho-anterior') => ({
      produtoId,
      sku: 'SKU-A',
      execucao: EXEC,
      despacho,
      em: AGORA_MS - 120_000,
    });
    const criando = (o: { etapa?: EtapaAnuncioLi; intencao?: DocData | null } = {}) =>
      montar({
        doc: {
          acao: 'enviar',
          seq: 1,
          membros: NOVO,
          passo: { produtoId: RAIZ, etapa: o.etapa ?? P.criar, pausas: 0 },
          intencao: o.intencao === undefined ? intencaoDe(RAIZ) : o.intencao,
        },
      });
    const enviarCom = (executor: ExecutorDePassoLi): TabelaDePassosLi => ({
      [ACAO_ANUNCIO_LI.enviar]: acao({ [P.criar]: executor, [P.corpo]: executor }),
    });

    it('any error on the last attempt ⇒ `criacao-incerta` naming its SKU, the intent kept', async () => {
      const bug = new TypeError('defeito');
      const m = criando();
      await expect(m.rodar(1, ULTIMA, enviarCom(lanca(bug)))).rejects.toBe(bug);
      expect(m.lido()).toMatchObject({
        estado: E.erro,
        codigo: CODIGO_ANUNCIO_LI.criacaoIncerta,
        intencao: intencaoDe(RAIZ),
      });
      expect(m.lido().mensagem).toContain('SKU-A');
      expect(m.db.ler(AVISO_ENVIAR)).toMatchObject({ motivo: CODIGO_ANUNCIO_LI.criacaoIncerta });
    });

    it('a credential refusal counts too ⇒ `criacao-incerta` before `credencial`, the intent kept', async () => {
      const recusa = new LiAuthError({ ...CONTEXTO_HTTP, metodo: 'POST', status: 401 });
      const m = criando();
      await expect(m.rodar(1, ULTIMA, enviarCom(lanca(recusa)))).rejects.toBe(recusa);
      expect(m.lido()).toMatchObject({
        estado: E.erro,
        codigo: CODIGO_ANUNCIO_LI.criacaoIncerta,
        intencao: intencaoDe(RAIZ),
      });
    });

    it('an intent an EARLIER run left at this step counts too ⇒ `criacao-incerta`, the intent kept', async () => {
      const bug = new TypeError('defeito');
      const antiga = { ...intencaoDe(RAIZ), execucao: 'exec-anterior' };
      const m = criando({ intencao: antiga });
      await expect(m.rodar(1, ULTIMA, enviarCom(lanca(bug)))).rejects.toBe(bug);
      expect(m.lido()).toMatchObject({
        estado: E.erro,
        codigo: CODIGO_ANUNCIO_LI.criacaoIncerta,
        intencao: antiga,
      });
    });

    it.each<[string, { etapa?: EtapaAnuncioLi; intencao?: DocData | null }]>([
      ['no intent', { intencao: null }],
      ['an intent naming another produto', { intencao: intencaoDe('prod-filho-1') }],
      ['the intent standing at another step', { etapa: P.corpo }],
    ])('NEAR-MISS: %s ⇒ the usual `falha-interna`', async (_caso, o) => {
      const bug = new TypeError('defeito');
      const m = criando(o);
      await expect(m.rodar(1, ULTIMA, enviarCom(lanca(bug)))).rejects.toBe(bug);
      expect(m.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.falhaInterna });
    });

    it('NEAR-MISS: an intent this very dispatch reserved, nothing sent ⇒ taken back, the usual `falha-interna`', async () => {
      const bug = new TypeError('defeito');
      const m = criando({ intencao: null });
      const reservaELanca: ExecutorDePassoLi = {
        async executar(e) {
          await e.reservar([{ campo: 'intencao', por: intencaoDe(RAIZ, e.posse.despacho) }]);
          throw bug;
        },
      };
      await expect(m.rodar(1, ULTIMA, enviarCom(reservaELanca))).rejects.toBe(bug);
      expect(m.lido()).toMatchObject({
        estado: E.erro,
        codigo: CODIGO_ANUNCIO_LI.falhaInterna,
        intencao: null,
      });
    });

    it('NEAR-MISS: before the last attempt ⇒ rethrown, the job left running', async () => {
      const bug = new TypeError('defeito');
      const m = criando();
      await expect(m.rodar(1, ULTIMA - 1, enviarCom(lanca(bug)))).rejects.toBe(bug);
      expect(m.lido()).toMatchObject({ estado: E.executando, intencao: intencaoDe(RAIZ) });
    });
  });

  it('the first read finds seq + 1 and the queue refuses ⇒ `erro falha-interna` on it; before: rethrown', async () => {
    const m = montar({ doc: { seq: 1 }, passos: pausar() });
    m.fila.falha = falhaDoFunctions('unknown-error', 503);
    await expect(m.rodar(0, ULTIMA - 1)).rejects.toThrow();
    expect(m.lido().estado).toBe(E.executando);
    expect((await m.rodar(0, ULTIMA)).desfecho).toBe('parado');
    expect(m.lido()).toMatchObject({
      seq: 1,
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.falhaInterna,
      codigoDe: 'pausar',
    });
    expect(m.lido().mensagem).toContain('ainda pode estar à venda');
    expect(m.db.ler(AVISO)).toMatchObject({
      motivo: CODIGO_ANUNCIO_LI.falhaInterna,
      params: { acao: 'pausar' },
    });
  });

  it('another run took the job ⇒ rethrown, nothing written', async () => {
    const bug = new TypeError('defeito');
    const m = montar({});
    const passos = pausar(
      lanca(bug, () => {
        m.db.seed(DOC, docAnuncio({ execucao: 'exec-2' }));
      }),
    );
    const antes = m.db.escritas.length;
    await expect(m.rodar(0, ULTIMA, passos)).rejects.toBe(bug);
    expect(m.db.escritas).toHaveLength(antes);
    expect(m.lido().execucao).toBe('exec-2');
  });

  it('⚠️ our checkpoint landed, a fact merge rewrote one of its maps, the queue refuses ⇒ still ours: the stamp on seq + 1', async () => {
    const m = montar({
      doc: { acao: 'reativar', pausado: true, emEscrita: { 'prod-outro': OUTRA } },
      pai: { ativo: false },
      passos: reativar(naLoja(true, { decisoes: { gate: GATE } })),
    });
    m.fila.falha = falhaDoFunctions('unknown-error', 503);
    m.fila.antes = tirarOutra(m.db);
    expect((await m.rodar(0, ULTIMA)).desfecho).toBe('parado');
    expect(m.lido()).toMatchObject({
      seq: 1,
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.falhaInterna,
    });
    expect(m.lido().emEscrita).toEqual({});
    expect(m.db.ler(AVISO)).toMatchObject({ motivo: CODIGO_ANUNCIO_LI.falhaInterna });
  });

  it('a transient Firestore failure of the aviso ⇒ one ERROR line, the stamp still lands, the error rethrown', async () => {
    const bug = new TypeError('defeito');
    const m = montar({ passos: pausar(lanca(bug)) });
    m.db.falharEscrita(AVISO, grpc(14, 'indisponivel'));
    await expect(m.rodar(0, ULTIMA)).rejects.toBe(bug);
    expect(m.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.falhaInterna });
    expect(m.logger.error).toHaveBeenCalledWith(
      '[loja-integrada/anuncio] aviso-falhou',
      expect.objectContaining({ produtoId: RAIZ, code: 14 }),
    );
  });

  it('the queue refused and the aviso fails transiently ⇒ the stamp on seq + 1 still lands', async () => {
    const m = montar({ doc: { acao: 'reativar' }, passos: reativar(gateFeito) });
    m.fila.falha = falhaDoFunctions('unknown-error', 503);
    m.db.falharEscrita(AVISO, grpc(14, 'indisponivel'));
    expect((await m.rodar(0, ULTIMA)).desfecho).toBe('parado');
    expect(m.lido()).toMatchObject({
      seq: 1,
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.falhaInterna,
    });
    expect(m.db.ler(AVISO)).toBeUndefined();
    expect(m.logger.error).toHaveBeenCalledWith(
      '[loja-integrada/anuncio] aviso-falhou',
      expect.objectContaining({ code: 14 }),
    );
  });

  it('NEAR-MISS: an aviso failure that is not transient ⇒ that failure thrown, nothing stamped', async () => {
    const negado = grpc(7, 'negado');
    const bug = new TypeError('defeito');
    const m = montar({ passos: pausar(lanca(bug)) });
    m.db.falharEscrita(AVISO, negado);
    await expect(m.rodar(0, ULTIMA)).rejects.toBe(negado);
    expect(m.lido()).toMatchObject({ estado: E.executando, codigo: null });

    const fila = montar({ doc: { acao: 'reativar' }, passos: reativar(gateFeito) });
    fila.fila.falha = falhaDoFunctions('unknown-error', 503);
    fila.db.falharEscrita(AVISO, negado);
    await expect(fila.rodar(0, ULTIMA)).rejects.toBe(negado);
    expect(fila.lido()).toMatchObject({ seq: 1, estado: E.executando, codigo: null });
  });

  it.each([
    [ULTIMA - 1, E.executando, null],
    [ULTIMA, E.erro, CODIGO_ANUNCIO_LI.credencial],
  ] as const)(
    'a read 401 for a token saved again meanwhile, attempt %i ⇒ the job `%s`, nothing parked',
    async (tentativa, estado, codigo) => {
      const m = montar({ passos: pausar() });
      m.p.fila.push(
        naProxima(DETALHE, 'GET', () => {
          seedCredencial(m.db, CONTA, { tokenAtualizadoEmMs: AGORA_MS - 1_000 });
          return respostaJson(401, { erro: 'x' });
        }),
      );
      await expect(m.rodar(0, tentativa)).rejects.toBeInstanceOf(LiAuthError);
      expect(m.lido()).toMatchObject({ estado, codigo });
      expect(m.db.ler(caminhoCredencial(CONTA))?.reconexaoPendente).toBeNull();
    },
  );

  it.each([
    [ULTIMA - 1, E.executando, null],
    [ULTIMA, E.erro, CODIGO_ANUNCIO_LI.recusadoPelaLoja],
  ] as const)(
    'a 400 on the deciding GET, attempt %i ⇒ the job `%s`',
    async (tentativa, estado, codigo) => {
      const m = montar({ passos: pausar() });
      m.p.fila.push(naProxima(DETALHE, 'GET', () => respostaJson(400, { erro: 'x' })));
      await expect(m.rodar(0, tentativa)).rejects.toBeInstanceOf(LiHttpError);
      expect(m.lido()).toMatchObject({ estado, codigo });
      expect(m.puts()).toEqual([]);
      if (codigo !== null) expect(m.lido().mensagem).toContain(`recusou ${RAIZ} (erro 400)`);
    },
  );

  it('seq + 1 found first and the enqueue fails with a bug on the last attempt ⇒ rethrown, nothing stamped', async () => {
    const m = montar({ doc: { seq: 1 }, passos: pausar() });
    const bug = new TypeError('defeito da fila');
    m.fila.falha = bug;
    const antes = m.db.escritas.length;
    await expect(m.rodar(0, ULTIMA)).rejects.toBe(bug);
    expect(m.db.escritas).toHaveLength(antes);
    expect(m.lido()).toMatchObject({ seq: 1, estado: E.executando });
  });

  it('a 401 no step concluded on ⇒ `erro credencial`', async () => {
    const recusa = new LiAuthError({ ...CONTEXTO_HTTP, metodo: 'PUT', status: 401 });
    const m = montar({ passos: pausar(lanca(recusa)) });
    await expect(m.rodar(0, ULTIMA)).rejects.toBe(recusa);
    expect(m.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.credencial });
  });

  it('a clear 400 no step concluded on ⇒ `recusado-pela-loja`, with its status', async () => {
    const recusa = new LiHttpError({ ...CONTEXTO_HTTP, metodo: 'PUT', status: 400 });
    const m = montar({ passos: pausar(lanca(recusa)) });
    await expect(m.rodar(0, ULTIMA)).rejects.toBe(recusa);
    expect(m.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja });
    expect(m.lido().mensagem).toContain('400');
  });

  it('a cut connection ⇒ `loja-nao-respondeu`', async () => {
    const queda = new LiNetworkError({ ...CONTEXTO_HTTP, metodo: 'PUT' }, new TypeError('x'));
    const m = montar({ passos: pausar(lanca(queda)) });
    await expect(m.rodar(0, ULTIMA)).rejects.toBe(queda);
    expect(m.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu });
  });

  it('the stamp clears our reservation when nothing was sent', async () => {
    const bug = new TypeError('defeito');
    const reservaEFalha: ExecutorDePassoLi = {
      executar: async (e) => {
        const por = {
          idLi: ID_PAI_ANUNCIO_LI,
          resumo: RESUMO,
          vezes: 1,
          despacho: e.posse.despacho,
          em: e.deps.agoraMs(),
        };
        await e.reservar([{ mapa: 'emEscrita', produtoId: RAIZ, por }]);
        throw bug;
      },
    };
    const m = montar({ passos: pausar(reservaEFalha) });
    await expect(m.rodar(0, ULTIMA)).rejects.toBe(bug);
    expect(m.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.falhaInterna });
    expect(m.lido().emEscrita).toEqual({});
  });

  it('a job another writer ENDED at our seq ⇒ rethrown, nothing written', async () => {
    const bug = new TypeError('defeito');
    const m = montar({});
    const passos = pausar(
      lanca(bug, () => {
        m.db.seed(DOC, docAnuncio({ estado: 'concluido', despacho: 'despacho-outro' }));
      }),
    );
    const antes = m.db.escritas.length;
    await expect(m.rodar(0, ULTIMA, passos)).rejects.toBe(bug);
    expect(m.db.escritas).toHaveLength(antes);
    expect(m.lido()).toMatchObject({ estado: E.concluido, codigo: null });
  });

  it('an unparseable document still ours by its raw fields ⇒ `falha-interna` stamped', async () => {
    const m = montar({ doc: { pausas: -1 }, passos: pausar() });
    await expect(m.rodar(0, ULTIMA - 1)).rejects.toBeInstanceOf(TypeError);
    await expect(m.rodar(0, ULTIMA)).rejects.toBeInstanceOf(TypeError);
    expect(m.db.ler(DOC)).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.falhaInterna });
    expect(m.metodos()).toEqual([]);
  });
});

describe('a step that decides the members', () => {
  const comInicio = (decisoes: Feito['decisoes']) => ({
    [ACAO_ANUNCIO_LI.reativar]: acao(
      { [P.gate]: feitoCom({ decisoes }) },
      { inicio: { problemas: [], membros: MEMBROS }, pausado: false },
    ),
  });

  it('at `seq` 0, where the start decided them ⇒ `TypeError` on the last attempt: `falha-interna`, no checkpoint', async () => {
    const m = montar({ doc: { acao: 'reativar' }, passos: comInicio({ membros: MEMBROS }) });
    await expect(m.rodar(0, 2)).rejects.toThrow('anuncio: membros decididos duas vezes');
    expect(m.lido()).toMatchObject({
      seq: 0,
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.falhaInterna,
    });
  });

  it('NEAR-MISS: the same start and a step that decides none ⇒ checkpointed at `seq` 1', async () => {
    const m = montar({ doc: { acao: 'reativar' }, passos: comInicio({ gate: GATE }) });
    await m.rodar(0, 2);
    expect(m.lido()).toMatchObject({ seq: 1, estado: E.executando });
  });
});
