/**
 * People clicking Pausar and Reativar (master plan step 11), end to end: the start core, then every
 * queued task through the REAL dispatch, over the fake Firestore and the fake listing store. Double clicks, a pause over every step of a running job, a pause landing
 * inside another run's write, and a resume over an unfinished first send. Every row ends by checking
 * what every pause and resume keeps (`invariantes`). Invented values only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { produtoLojaIntegradaLinkCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { falhaDoFunctions } from '../testing/falhaDeEnfileiramento';
import { type DocData, asDb } from '../testing/fakeDb';
import { AGORA_MS } from '../testing/fixtures';
import { ID_FILHO_ANUNCIO_LI, ID_PAI_ANUNCIO_LI } from '../testing/lojaAnuncioLi';
import { naProxima, respostaJson } from '../testing/plataformaEscritaLi';
import { seedLinkFilho } from '../testing/reconcileEstoqueLi';
import {
  type RigStatusLi,
  type RodadaStatusLi,
  desfechoStatusLi,
  montarStatusLi,
  ocultoStatusLi,
} from '../testing/rigStatusLi';
import { PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS } from './estadoAnuncio';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('cliquesStatus.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const CONTA = 'conta-1';
const RAIZ = 'prod-pai';
const FILHO = 'prod-filho-1';
const DETALHE = '/v1/produto/500/';
const PUT = '/v1/produto/500';
const E = ESTADO_ANUNCIO_LI;
const ETAPA = ETAPA_ANUNCIO_LI;
const { pausar, reativar } = ACAO_ANUNCIO_LI;

const execucaoDe = (r: RodadaStatusLi) => (r.tarefa as { readonly execucao?: unknown }).execucao;
const ativosEnviados = (rig: RigStatusLi) => rig.corpoDosPuts().map((c) => c.ativo);
const escritasNoDoc = (rig: RigStatusLi) => rig.db.escritasEm(rig.caminhos.doc).length;

/** The job's facts, as stored. */
function fatos(rig: RigStatusLi): DocData {
  const b = rig.bruto() ?? {};
  return { pausado: b.pausado, ocultos: b.ocultos, intencao: b.intencao, emEscrita: b.emEscrita };
}

/** A click and every task it queues. */
async function clicarTudo(
  rig: RigStatusLi,
  acao: typeof pausar | typeof reativar,
): Promise<RodadaStatusLi[]> {
  expect((await rig.iniciar(acao)).kind).toBe('iniciado');
  return rig.rodarTudo();
}

/** A Reativar click and its first dispatch (the `seq` 0 check and the gate). */
async function ateOPortao(rig: RigStatusLi): Promise<void> {
  expect((await rig.iniciar(reativar)).kind).toBe('iniciado');
  expect(desfechoStatusLi(await rig.rodarProxima())).toBe('passo');
}

interface RodadaVelha {
  readonly desfecho: string;
  readonly chamadas: number;
  readonly escritas: number;
}

/** Every task until the queue is empty; what each dispatch of the run `velha` did. */
async function rodarSeparando(rig: RigStatusLi, velha: string): Promise<RodadaVelha[]> {
  const velhas: RodadaVelha[] = [];
  for (let n = 0; rig.pendentes() > 0; n++) {
    if (n >= 40) throw new Error('cliquesStatus.test: despachos demais');
    const chamadas = rig.p.requisicoes.length;
    const escritas = escritasNoDoc(rig);
    const r = await rig.rodarProxima();
    if (execucaoDe(r) !== velha) continue;
    velhas.push({
      desfecho: desfechoStatusLi(r),
      chamadas: rig.p.requisicoes.length - chamadas,
      escritas: escritasNoDoc(rig) - escritas,
    });
  }
  return velhas;
}

/**
 * A running Enviar creating a variation, built by hand: one variation believed hidden, a create
 * whose answer may be lost, and its next task queued. Its run id.
 */
async function enviarEmCurso(rig: RigStatusLi): Promise<string> {
  rig.db.seed(rig.caminhos.doc, {
    contaId: CONTA,
    produtoId: RAIZ,
    acao: 'enviar',
    estado: 'executando',
    execucao: 'exec-0',
    seq: 3,
    pausas: 0,
    despacho: 'despacho-0',
    passo: { produtoId: 'prod-filho-2', etapa: ETAPA.criar, pausas: 0 },
    ocultos: { [FILHO]: ID_FILHO_ANUNCIO_LI },
    intencao: {
      produtoId: 'prod-filho-2',
      sku: 'SKU-A-2',
      execucao: 'exec-0',
      despacho: 'despacho-0',
      em: AGORA_MS - 60_000,
    },
    atualizadoEm: AGORA_MS - 60_000,
  });
  const tarefa = {
    tipo: 'anuncio',
    contaId: CONTA,
    produtoId: RAIZ,
    execucao: 'exec-0',
    seq: 3,
  } as const;
  await rig.agendador.enfileirar(tarefa, { atrasoS: 0 });
  return 'exec-0';
}

/** `over` written over the stored job, as another writer's merge would land. */
function mesclarNoDoc(rig: RigStatusLi, over: (b: DocData) => DocData): void {
  const b = rig.bruto() ?? {};
  rig.db.seed(rig.caminhos.doc, { ...b, ...over(b) });
}

/** `fn` runs right before the job's SECOND write from now (the first is let through). */
function antesDaSegundaEscrita(rig: RigStatusLi, fn: () => Promise<void> | void): void {
  rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, fn);
  });
}

describe('double clicks', () => {
  it('Pausar twice ⇒ the second start takes the job over; the first task does nothing; ONE PUT, paused', async () => {
    const rig = montarStatusLi();
    expect(await rig.iniciar(pausar)).toMatchObject({ kind: 'iniciado', execucao: 'exec-1' });
    expect(await rig.iniciar(pausar)).toMatchObject({ kind: 'iniciado', execucao: 'exec-2' });
    expect(await rodarSeparando(rig, 'exec-1')).toEqual([
      { desfecho: 'outra-execucao', chamadas: 0, escritas: 0 },
    ]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true, execucao: 'exec-2' });
    expect(ativosEnviados(rig)).toEqual([false]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('Reativar twice ⇒ the second answers `em-andamento` and writes nothing; ONE PUT, shown', async () => {
    const rig = ocultoStatusLi();
    expect((await rig.iniciar(reativar)).kind).toBe('iniciado');
    const antes = rig.bruto();
    const escritas = escritasNoDoc(rig);
    expect(await rig.iniciar(reativar)).toEqual({ kind: 'em-andamento', produtoId: RAIZ });
    expect(rig.bruto()).toEqual(antes);
    expect(escritasNoDoc(rig)).toBe(escritas);
    expect(rig.fila.chamadas).toHaveLength(1);
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
    expect(ativosEnviados(rig)).toEqual([true]);
    expect(rig.invariantes()).toEqual([]);
  });
});

describe('a Pausar over a running job', () => {
  it.each([
    [
      'an Enviar creating a variation',
      async () => {
        const rig = montarStatusLi();
        return { rig, velha: await enviarEmCurso(rig) };
      },
      [false],
    ],
    [
      'a Reativar before its gate',
      async () => {
        const rig = ocultoStatusLi();
        expect((await rig.iniciar(reativar)).kind).toBe('iniciado');
        return { rig, velha: 'exec-1' };
      },
      [],
    ],
    [
      'a Reativar at `conferir-filho`',
      async () => {
        const rig = ocultoStatusLi({ filho: { preco_cheio: null } });
        await ateOPortao(rig);
        expect(rig.lido().passo).toMatchObject({ etapa: ETAPA.conferirFilho });
        return { rig, velha: 'exec-1' };
      },
      [],
    ],
    [
      'a Reativar at `mostrar-pai`',
      async () => {
        const rig = ocultoStatusLi();
        await ateOPortao(rig);
        expect(rig.lido().passo).toMatchObject({ etapa: ETAPA.mostrarPai });
        return { rig, velha: 'exec-1' };
      },
      [],
    ],
    [
      'a Pausar waiting to look again',
      async () => {
        const rig = montarStatusLi();
        rig.p.fila.push(naProxima(DETALHE, 'GET', () => respostaJson(429, {})));
        expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
        expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
        return { rig, velha: 'exec-1' };
      },
      [false],
    ],
  ] as const)(
    '%s ⇒ taken over at `seq` 0, the facts kept; the old task does nothing; the product hidden',
    async (_caso, montar, ativos) => {
      const { rig, velha } = await montar();
      const antes = fatos(rig);
      expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
      expect(rig.bruto()).toMatchObject({ acao: pausar, estado: E.executando, seq: 0 });
      expect(rig.bruto()?.execucao).not.toBe(velha);
      expect(fatos(rig)).toEqual(antes);
      expect(await rodarSeparando(rig, velha)).toEqual([
        { desfecho: 'outra-execucao', chamadas: 0, escritas: 0 },
      ]);
      expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
      expect(rig.paiNaLoja().ativo).toBe(false);
      expect(ativosEnviados(rig)).toEqual(ativos);
      expect(rig.invariantes()).toEqual([]);
    },
  );

  it('a fact of the old Enviar landing right before the pause’s last write is kept; the product hidden', async () => {
    const rig = montarStatusLi();
    const velha = await enviarEmCurso(rig);
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    // The pause's first write is its reservation, the second its end.
    antesDaSegundaEscrita(rig, () => {
      mesclarNoDoc(rig, (b) => ({ ocultos: { ...(b.ocultos as DocData), 'prod-filho-2': 502 } }));
    });
    await rodarSeparando(rig, velha);
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      pausado: true,
      ocultos: { [FILHO]: ID_FILHO_ANUNCIO_LI, 'prod-filho-2': 502 },
    });
    expect(rig.lido().emEscrita).toEqual({});
    expect(ativosEnviados(rig)).toEqual([false]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('⚠️ NEAR-MISS: the root unlinked under an Enviar creating a VARIATION ⇒ the pause ends `conferencia` with `nao-vinculado`, never "already out"', async () => {
    const rig = montarStatusLi();
    await enviarEmCurso(rig);
    await produtoLojaIntegradaLinkCollection
      .docRef(asDb(rig.db), { produtoId: RAIZ }, 'link-500')
      .delete();
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.conferencia });
    expect(rig.lido().problemas).toMatchObject([
      { produtoId: RAIZ, codigo: CODIGO_RECUSA_ANUNCIO_LI.naoVinculado },
    ]);
    expect(rig.lido().avisos).toEqual([]);
    expect(rig.p.chamadas()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });
});

describe('a Pausar landing inside another run’s write', () => {
  it('after a resume’s PUT, before its end ⇒ the resume ends `parado` with its fingerprint removed; the pause hides the product again', async () => {
    const rig = ocultoStatusLi();
    await ateOPortao(rig);
    antesDaSegundaEscrita(rig, async () => {
      expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    });
    const velha = await rig.rodarProxima();
    expect(desfechoStatusLi(velha)).toBe('parado');
    expect(rig.lido()).toMatchObject({ acao: pausar, estado: E.executando });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.paiNaLoja().ativo).toBe(true);

    const depois = rig.p.chamadas().length;
    await rig.rodarTudo();
    expect(rig.p.chamadas().slice(depois)).toEqual([
      `GET ${DETALHE}`,
      `PUT ${PUT}`,
      `GET ${DETALHE}`,
    ]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().emEscrita).toEqual({});
    expect(ativosEnviados(rig)).toEqual([true, false]);
    expect(rig.paiNaLoja().ativo).toBe(false);
    expect(rig.invariantes()).toEqual([]);
  });

  it('the same with the resume’s read-back unanswered ⇒ its fingerprint kept; the pause waits it out with zero calls, judges it, then PUTs', async () => {
    const rig = ocultoStatusLi();
    await ateOPortao(rig);
    rig.depoisDoPut(429);
    antesDaSegundaEscrita(rig, async () => {
      expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    });
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('parado');
    expect(rig.lido().emEscrita[RAIZ]).toMatchObject({ idLi: ID_PAI_ANUNCIO_LI, vezes: 0 });
    const reservadaEm = rig.lido().emEscrita[RAIZ]?.em ?? Number.NaN;

    const depois = rig.p.chamadas().length;
    const rodadas = await rig.rodarTudo();
    const esperas = rodadas.slice(0, -1);
    expect(esperas.length).toBeGreaterThan(0);
    expect(esperas.map(desfechoStatusLi)).toEqual(esperas.map(() => 'pausa'));
    expect(rig.relogio.agoraMs - reservadaEm).toBeGreaterThanOrEqual(300_000);
    expect(rig.p.chamadas().slice(depois)).toEqual([
      `GET ${DETALHE}`,
      `PUT ${PUT}`,
      `GET ${DETALHE}`,
    ]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().emEscrita).toEqual({});
    expect(ativosEnviados(rig)).toEqual([true, false]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('after a resume’s PUT the store accepted but does not show yet ⇒ the pause waits it out with zero calls, then reads, PUTs and hides the product', async () => {
    const rig = ocultoStatusLi({ loja: { leiturasAtrasadas: 1 } });
    await ateOPortao(rig);
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    expect(rig.lido().emEscrita[RAIZ]).toMatchObject({ idLi: ID_PAI_ANUNCIO_LI, vezes: 0 });
    const reservadaEm = rig.lido().emEscrita[RAIZ]?.em ?? Number.NaN;
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');

    const depois = rig.p.chamadas().length;
    const rodadas: {
      readonly desfecho: string;
      readonly chamadas: number;
      readonly idadeMs: number;
    }[] = [];
    for (let n = 0; rig.pendentes() > 0; n++) {
      if (n >= 40) throw new Error('cliquesStatus.test: despachos demais');
      const antes = rig.p.requisicoes.length;
      const r = await rig.rodarProxima();
      rodadas.push({
        desfecho: desfechoStatusLi(r),
        chamadas: rig.p.requisicoes.length - antes,
        idadeMs: rig.relogio.agoraMs - reservadaEm,
      });
    }
    // The store shows the pause's own PUT one read late too: one look, then the end.
    const comChamadas = rodadas.filter((r) => r.chamadas > 0);
    expect(comChamadas.map((r) => [r.desfecho, r.chamadas])).toEqual([
      ['pausa', 3],
      ['fim', 1],
    ]);
    expect(comChamadas[0]?.idadeMs).toBeGreaterThanOrEqual(PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS);
    expect(
      rodadas.filter((r) => r.chamadas === 0 && r.desfecho === 'pausa').length,
    ).toBeGreaterThan(0);
    expect(rig.p.chamadas().slice(depois)).toEqual([
      `GET ${DETALHE}`,
      `PUT ${PUT}`,
      `GET ${DETALHE}`,
      `GET ${DETALHE}`,
    ]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().emEscrita).toEqual({});
    expect(ativosEnviados(rig)).toEqual([true, false]);
    expect(rig.paiNaLoja().ativo).toBe(false);
    expect(rig.invariantes()).toEqual([]);
  });

  it.each([
    [
      'a Pausar',
      async () => {
        const rig = montarStatusLi();
        expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
        return rig;
      },
      [false],
    ],
    [
      'a Reativar at `mostrar-pai`',
      async () => {
        const rig = ocultoStatusLi();
        await ateOPortao(rig);
        return rig;
      },
      [],
    ],
  ] as const)(
    'right before %s reserves its PUT ⇒ it ends `parado` with NO PUT; the pause leaves the product hidden',
    async (_caso, montar, ativos) => {
      const rig = await montar();
      rig.db.antesDaProximaEscrita(rig.caminhos.doc, async () => {
        expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
      });
      const antes = rig.p.chamadas().length;
      expect(desfechoStatusLi(await rig.rodarProxima())).toBe('parado');
      expect(rig.p.chamadas().slice(antes)).toEqual([`GET ${DETALHE}`]);
      await rig.rodarTudo();
      expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
      expect(rig.lido().emEscrita).toEqual({});
      expect(ativosEnviados(rig)).toEqual(ativos);
      expect(rig.paiNaLoja().ativo).toBe(false);
      expect(rig.invariantes()).toEqual([]);
    },
  );
});

describe('a Reativar over an unfinished first send', () => {
  /** An Enviar that ended before showing the main product it created hidden at `idLi`. */
  const envioParado = (idLi: number): DocData => ({
    contaId: CONTA,
    produtoId: RAIZ,
    acao: 'enviar',
    estado: 'erro',
    execucao: 'exec-0',
    seq: 4,
    pausas: 0,
    ocultos: { [RAIZ]: idLi },
    atualizadoEm: AGORA_MS - 3_600_000,
  });

  it('the main product believed hidden at its linked id ⇒ the click is refused, nothing written or queued', async () => {
    const rig = ocultoStatusLi();
    rig.db.seed(rig.caminhos.doc, envioParado(ID_PAI_ANUNCIO_LI));
    const escritas = escritasNoDoc(rig);
    const r = await rig.iniciar(reativar);
    expect(r).toMatchObject({
      kind: 'recusado',
      recusas: [{ codigo: CODIGO_RECUSA_ANUNCIO_LI.envioNaoTerminou, produtoId: RAIZ }],
    });
    expect(escritasNoDoc(rig)).toBe(escritas);
    expect(rig.fila.chamadas).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('neighbour: believed hidden at another store id ⇒ the click starts and the product is shown', async () => {
    const rig = ocultoStatusLi();
    rig.db.seed(rig.caminhos.doc, envioParado(999));
    await clicarTudo(rig, reativar);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
    expect(ativosEnviados(rig)).toEqual([true]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('believed hidden only after the click ⇒ the first task refuses it, `erro conferencia`, zero store calls', async () => {
    const rig = ocultoStatusLi();
    expect((await rig.iniciar(reativar)).kind).toBe('iniciado');
    mesclarNoDoc(rig, () => ({ ocultos: { [RAIZ]: ID_PAI_ANUNCIO_LI } }));
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.conferencia });
    expect(rig.lido().problemas).toMatchObject([
      { produtoId: RAIZ, codigo: CODIGO_RECUSA_ANUNCIO_LI.envioNaoTerminou },
    ]);
    expect(rig.p.chamadas()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });
});

describe('what a pause and a resume never touch', () => {
  it('a variation hidden in the panel stays hidden through a pause and a resume', async () => {
    const rig = montarStatusLi({ filho: { ativo: false } });
    const filho = structuredClone(rig.p.estado.produtos.get(ID_FILHO_ANUNCIO_LI));
    await clicarTudo(rig, pausar);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    await clicarTudo(rig, reativar);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
    expect(ativosEnviados(rig)).toEqual([false, true]);
    expect(rig.p.estado.produtos.get(ID_FILHO_ANUNCIO_LI)).toEqual(filho);
    expect(rig.invariantes()).toEqual([]);
  });

  it('two contas on one product: a Pausar on one never touches the other’s job, store product or log', async () => {
    const rig = montarStatusLi();
    const outroDoc = `anunciosLojaIntegrada/conta-2:${RAIZ}`;
    seedLinkFilho(rig.db, RAIZ, 'link-900', 'conta-2', 900, { paiProdutoIntegradaId: null });
    rig.db.seed(outroDoc, {
      contaId: 'conta-2',
      produtoId: RAIZ,
      acao: 'reativar',
      estado: 'executando',
      execucao: 'exec-9',
      seq: 1,
      pausas: 0,
      passo: { produtoId: RAIZ, etapa: ETAPA.mostrarPai, pausas: 0 },
      atualizadoEm: AGORA_MS - 60_000,
    });
    const outro = rig.db.ler(outroDoc);
    await clicarTudo(rig, pausar);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.db.ler(outroDoc)).toEqual(outro);
    expect(rig.db.escritasEm(outroDoc)).toEqual([]);
    expect(rig.p.chamadas()).toEqual([`GET ${DETALHE}`, `PUT ${PUT}`, `GET ${DETALHE}`]);
    const contas = rig.gravador.linhas.map((l) => l.campos.conta);
    expect(contas.length).toBeGreaterThan(0);
    expect(new Set(contas)).toEqual(new Set([CONTA]));
    expect(rig.invariantes()).toEqual([]);
  });
});

describe('the enqueue fails', () => {
  it('a transient queue failure ⇒ `fila`, nothing sent; the same click again ⇒ the job runs and hides the product', async () => {
    const rig = montarStatusLi();
    rig.fila.falha = falhaDoFunctions('unknown-error', 503);
    expect(await rig.iniciar(pausar)).toEqual({ kind: 'fila', produtoId: RAIZ });
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.fila });
    expect(rig.pendentes()).toBe(0);
    expect(rig.p.chamadas()).toEqual([]);
    await clicarTudo(rig, pausar);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().avisos.map((a) => a.codigo)).toEqual([]);
    expect(ativosEnviados(rig)).toEqual([false]);
    expect(rig.invariantes()).toEqual([]);
  });
});
