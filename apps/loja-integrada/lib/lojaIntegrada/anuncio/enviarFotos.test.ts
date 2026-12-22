/**
 * Whole Enviar runs with photos (master plan step 11), over the production step table: a new
 * family's first publish, an edit that replaces a photo set, the same edit with nothing changed, a
 * Pausar taking each photo step over, a task delivered twice, and what each photo task costs. Every
 * run ends with the rig's rules. Invented values only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  ACAO_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  type EtapaAnuncioLi,
  FASE_FOTOS_LI,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { AGORA_MS } from '../testing/fixtures';
import { ID_PAI_ANUNCIO_LI } from '../testing/lojaAnuncioLi';
import { naProxima, respostaJson } from '../testing/plataformaEscritaLi';
import {
  ID_NOVO_ENVIAR_LI,
  type OpcoesRigEnviarLi,
  PRECO_DA_RAIZ_ENVIAR_LI,
  RAIZ_ENVIAR_LI,
  type RigEnviarLi,
  ateOPassoLi,
  fotosApagadasLi,
  fotosNaLojaLi,
  fotosPostadasLi,
  montarEnviarLi,
  porFotosNoPainelLi,
} from '../testing/rigEnviarLi';
import { desfechoStatusLi } from '../testing/rigStatusLi';
import { PIOR_PASSO_ANUNCIO_LI_MS } from './passosStatus';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('enviarFotos.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const E = ESTADO_ANUNCIO_LI;
const F = FASE_FOTOS_LI;
const ETAPA = ETAPA_ANUNCIO_LI;
const RAIZ = RAIZ_ENVIAR_LI;
/** The `n`th id the store gives what a run creates (from 1). */
const novo = (n: number) => ID_NOVO_ENVIAR_LI + n - 1;
/** Two photos a person put in the store's panel. */
const PAINEL_1 = 901;
const PAINEL_2 = 902;

const get = (id: number) => `GET /v1/produto/${String(id)}/`;
const put = (id: number) => `PUT /v1/produto/${String(id)}`;
const apagar = (id: number) => `DELETE /v1/produto_imagem/${String(id)}`;
const GET_PAI = get(ID_PAI_ANUNCIO_LI);
const POST_FOTO = 'POST /v1/produto_imagem';

const vista = (arquivoId: string, idLi: number, posicao: number) => ({
  arquivoId,
  idLi,
  tabela: false,
  posicao,
  principal: posicao === 0,
});

function conferir(rig: RigEnviarLi): void {
  expect(rig.invariantesPublicacao()).toEqual([]);
  expect(rig.invariantesFilas()).toEqual([]);
}

/** A click on Enviar and every task it queues. */
async function enviar(rig: RigEnviarLi, mostrar = false): Promise<void> {
  await rig.iniciarEnviar({ mostrar });
  await rig.rodarTudo();
  conferir(rig);
}

/** The store calls `f` makes. */
async function chamadasDe(rig: RigEnviarLi, f: () => Promise<unknown>): Promise<string[]> {
  const antes = rig.p.chamadas().length;
  await f();
  return rig.p.chamadas().slice(antes);
}

/** A family the store does not have, each variation with its own photo and two of the main product. */
const familiaNova = (o: OpcoesRigEnviarLi = {}): RigEnviarLi =>
  montarEnviarLi({
    ...o,
    filas: 'abertas',
    familia: {
      semVinculos: true,
      raiz: PRECO_DA_RAIZ_ENVIAR_LI,
      fotos: { raiz: ['arq-1', 'arq-2'], filho: ['arq-3'], segundoFilho: ['arq-4'] },
      segundoFilho: {},
    },
  });

/** A published family with three ERP photos over two a person put in the store. */
function familiaComPainel(o: OpcoesRigEnviarLi = {}): RigEnviarLi {
  const rig = montarEnviarLi({
    ...o,
    familia: { fotos: { raiz: ['arq-1', 'arq-2', 'arq-3'] } },
  });
  porFotosNoPainelLi(rig, ID_PAI_ANUNCIO_LI, [PAINEL_1, PAINEL_2]);
  return rig;
}
const TRES = [novo(1), novo(2), novo(3)];

describe('whole runs', () => {
  it('a new family of two with "Mostrar na loja" ⇒ created, priced, stocked, shown, its photos posted and checked, then the main product shown', async () => {
    const rig = familiaNova();
    const [raiz, v1, v2] = [novo(1), novo(2), novo(3)];
    const [f1, f2, f3, f4] = [novo(4), novo(5), novo(6), novo(7)];
    const calls = await chamadasDe(rig, () => enviar(rig, true));
    const fotos = calls.slice(calls.indexOf(POST_FOTO) - 1);
    expect(fotos).toEqual([
      ...[get(raiz), POST_FOTO],
      ...[get(raiz), POST_FOTO],
      ...[get(raiz), POST_FOTO],
      ...[get(raiz), POST_FOTO],
      // None left to post; then the check, which closes the phase: no old photo, no delete step.
      get(raiz),
      get(raiz),
      // The gate, then the main product's show.
      get(raiz),
      `GET /v1/produto_preco/set/${String(v1)};${String(v2)}`,
      ...[get(raiz), put(raiz), get(raiz)],
    ]);
    expect(fotosPostadasLi(rig)).toEqual([
      { arquivo: 'arq-3_jpeg', mime: 'image/jpeg', principal: true, posicao: 0 },
      { arquivo: 'arq-4_jpeg', mime: 'image/jpeg', principal: false, posicao: 1 },
      { arquivo: 'arq-1_jpeg', mime: 'image/jpeg', principal: false, posicao: 2 },
      { arquivo: 'arq-2_jpeg', mime: 'image/jpeg', principal: false, posicao: 3 },
    ]);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.lido().ocultos).toEqual({});
    expect(rig.db.ler(`produtos/${RAIZ}`)?.publicado).toBe(true);
    expect(rig.p.estado.produtos.get(raiz)?.ativo).toBe(true);
    const lista = ['arq-3', 'arq-4', 'arq-1', 'arq-2'].map((id) => ({
      arquivoId: `${id}_jpeg`,
      tabela: false,
    }));
    const { fotos: registro } = rig.lido();
    expect(registro).toEqual({
      idLi: raiz,
      fase: F.completa,
      totalFotos: 4,
      lista,
      novas: lista.map((f, i) => ({ ...f, idLi: [f1, f2, f3, f4][i] })),
      recusadas: [],
      antigas: [],
      emEnvio: null,
      naLoja: [
        vista('arq-3_jpeg', f1, 0),
        vista('arq-4_jpeg', f2, 1),
        vista('arq-1_jpeg', f3, 2),
        vista('arq-2_jpeg', f4, 3),
      ],
      em: registro?.em,
    });
  });

  it('two panel photos replaced by three ⇒ three POSTs, one check, two DELETEs, one closing read; the same edit again ⇒ one read per member', async () => {
    const rig = familiaComPainel();
    expect(await chamadasDe(rig, () => enviar(rig))).toEqual([
      ...[GET_PAI, get(501)],
      ...[GET_PAI, POST_FOTO],
      ...[GET_PAI, POST_FOTO],
      ...[GET_PAI, POST_FOTO],
      GET_PAI,
      GET_PAI,
      ...[GET_PAI, apagar(PAINEL_1)],
      ...[GET_PAI, apagar(PAINEL_2)],
      GET_PAI,
    ]);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.lido().fotos).toMatchObject({ fase: F.completa, antigas: [], emEnvio: null });
    expect(fotosNaLojaLi(rig, ID_PAI_ANUNCIO_LI)).toEqual(TRES);

    const { fotos } = rig.lido();
    expect(await chamadasDe(rig, () => enviar(rig))).toEqual([GET_PAI, get(501)]);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.lido().fotos).toEqual(fotos);
  });
});

/* -------------------------------------------------------------------------- */
/*                                  Takeovers                                  */
/* -------------------------------------------------------------------------- */

describe('a Pausar takes over a running Enviar at each photo step', () => {
  const pausar = ACAO_ANUNCIO_LI.pausar;

  /** The Enviar run until the main product's `etapa` waits, after `antes` more of its tasks. */
  async function ate(rig: RigEnviarLi, etapa: EtapaAnuncioLi, antes = 0): Promise<void> {
    await rig.iniciarEnviar();
    await ateOPassoLi(rig, RAIZ, etapa);
    for (let i = 0; i < antes; i++) await rig.rodarProxima();
    expect(rig.lido().passo).toMatchObject({ produtoId: RAIZ, etapa });
  }

  /** After the takeover: the Pausar ends, then an Enviar finishes the photos. */
  async function pausarETerminar(rig: RigEnviarLi): Promise<void> {
    const escritas = rig.registroDasFotos.length;
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.registroDasFotos).toHaveLength(escritas);
    expect(rig.lido()).toMatchObject({ acao: pausar, estado: E.concluido });
    expect(rig.paiNaLoja().ativo).toBe(false);
    await enviar(rig);
    expect(rig.lido()).toMatchObject({ acao: ACAO_ANUNCIO_LI.enviar, estado: E.concluido });
    expect(rig.lido().fotos).toMatchObject({ fase: F.completa, antigas: [], emEnvio: null });
    // Each photo posted once and each old one deleted once, over both runs.
    expect(fotosPostadasLi(rig).map((f) => f.arquivo)).toEqual([
      'arq-1_jpeg',
      'arq-2_jpeg',
      'arq-3_jpeg',
    ]);
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1, PAINEL_2]);
    expect(fotosNaLojaLi(rig, ID_PAI_ANUNCIO_LI)).toEqual(TRES);
  }

  const FRONTEIRAS = [
    ['between two photo POSTs', ETAPA.foto, 1, 1],
    ['between the check and the first DELETE', ETAPA.apagarFoto, 0, 3],
    ['between two DELETEs', ETAPA.apagarFoto, 1, 4],
  ] as const;

  it.each(FRONTEIRAS)(
    '%s ⇒ the waiting task calls nothing; the Pausar ends; the next Enviar finishes the set',
    async (_caso, etapa, antes, escritas) => {
      const rig = familiaComPainel();
      await ate(rig, etapa, antes);
      expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
      expect(rig.registroDasFotos).toHaveLength(escritas);
      expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([]);
      await pausarETerminar(rig);
    },
  );

  it.each(FRONTEIRAS)(
    '%s, the task already past its read ⇒ the photo write is stopped in its reservation',
    async (_caso, etapa, antes, escritas) => {
      const rig = familiaComPainel();
      await ate(rig, etapa, antes);
      rig.db.antesDaProximaEscrita(rig.caminhos.doc, async () => {
        expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
      });
      // Its read of the main product, then nothing.
      expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([GET_PAI]);
      expect(rig.registroDasFotos).toHaveLength(escritas);
      expect(rig.lido().fotos?.emEnvio).toBeNull();
      await pausarETerminar(rig);
    },
  );

  it('⚠️ while a photo POST is out ⇒ the Pausar owns the job, and the photo is still recorded as ours', async () => {
    const rig = familiaComPainel();
    await ate(rig, ETAPA.foto, 1);
    // The reservation lands; the Pausar starts right before the write that follows the POST.
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => undefined);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, async () => {
      expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    });
    expect(await chamadasDe(rig, () => rig.rodarProxima())).toEqual([GET_PAI, POST_FOTO]);
    expect(rig.lido().acao).toBe(pausar);
    expect(rig.lido().fotos).toMatchObject({
      novas: [{ idLi: novo(1) }, { idLi: novo(2) }],
      emEnvio: null,
    });
    await pausarETerminar(rig);
  });

  it('between the last photo step and the gate ⇒ no show; the next Enviar with "Mostrar na loja" shows it with no photo call', async () => {
    const rig = familiaNova();
    await rig.iniciarEnviar({ mostrar: true });
    await ateOPassoLi(rig, RAIZ, ETAPA.gate);
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    const raiz = novo(1);
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.lido()).toMatchObject({ acao: pausar, estado: E.concluido });
    expect(rig.p.estado.produtos.get(raiz)?.ativo).toBe(false);
    const escritas = rig.registroDasFotos.length;
    await enviar(rig, true);
    expect(rig.registroDasFotos).toHaveLength(escritas);
    expect(fotosPostadasLi(rig)).toHaveLength(4);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, fotos: { fase: F.completa } });
    expect(rig.p.estado.produtos.get(raiz)?.ativo).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/*                          The same task delivered twice                      */
/* -------------------------------------------------------------------------- */

describe('a photo task delivered twice', () => {
  /** Where the set ends, whatever was delivered twice: each photo posted once. */
  function inteira(rig: RigEnviarLi): void {
    conferir(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, problemas: [] });
    expect(rig.lido().fotos).toMatchObject({ fase: F.completa, antigas: [], emEnvio: null });
    expect(fotosPostadasLi(rig)).toHaveLength(3);
    expect(fotosApagadasLi(rig)).toEqual([PAINEL_1, PAINEL_2]);
    expect(fotosNaLojaLi(rig, ID_PAI_ANUNCIO_LI)).toEqual(TRES);
  }

  it.each([ETAPA.foto, ETAPA.conferirFotos, ETAPA.apagarFoto] as const)(
    '`%s`, the copy after it ⇒ one effect; the job ends',
    async (etapa) => {
      const rig = familiaComPainel();
      await rig.iniciarEnviar();
      await ateOPassoLi(rig, RAIZ, etapa);
      rig.duplicarProxima();
      await rig.rodarTudo();
      inteira(rig);
    },
  );

  it.each([ETAPA.foto, ETAPA.apagarFoto] as const)(
    '⚠️ `%s`, the copy run while the first one is between its store write and its own ⇒ the copy goes on, the first one never puts its older record back',
    async (etapa) => {
      const rig = familiaComPainel();
      await rig.iniciarEnviar();
      await ateOPassoLi(rig, RAIZ, etapa);
      rig.duplicarProxima();
      // The first write is the reservation; the second, what the store answered.
      rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => undefined);
      rig.db.antesDaProximaEscrita(rig.caminhos.doc, async () => {
        expect(desfechoStatusLi(await rig.rodarProxima())).toBe('passo');
      });
      await rig.rodarProxima();
      expect(rig.registroDasFotos.length).toBeGreaterThan(1);
      await rig.rodarTudo();
      inteira(rig);
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                                    Cost                                     */
/* -------------------------------------------------------------------------- */

describe('what each photo task costs', () => {
  const FOTOS = [ETAPA.foto, ETAPA.conferirFotos, ETAPA.apagarFoto] as const;

  /** Every task of a run with the step it ran, and how long it took. */
  async function medir(rig: RigEnviarLi): Promise<{ etapa: string; ms: number }[]> {
    const medidas: { etapa: string; ms: number }[] = [];
    while (rig.pendentes() > 0) {
      expect(medidas.length).toBeLessThan(60);
      const etapa = rig.lido().passo?.etapa ?? '';
      medidas.push({ etapa, ms: (await rig.rodarProxima()).decorridoMs });
    }
    return medidas.filter((m) => FOTOS.some((etapa) => etapa === m.etapa));
  }

  // Each row runs the real engine's waits on the rig's clock; CI runs it several times slower.
  it.each([
    ['a new family', familiaNova, true, FOTOS.slice(0, 2)],
    ['a set replaced', familiaComPainel, false, FOTOS],
  ] as const)(
    '%s ⇒ every photo task inside PIOR_PASSO_ANUNCIO_LI_MS',
    { timeout: 30_000 },
    async (_caso, montar, mostrar, etapas) => {
      const rig = montar({ cronometrado: true });
      await rig.iniciarEnviar({ mostrar });
      const medidas = await medir(rig);
      expect(new Set(medidas.map((m) => m.etapa))).toEqual(new Set(etapas));
      for (const { ms } of medidas) {
        expect(ms).toBeGreaterThan(0);
        expect(ms).toBeLessThanOrEqual(PIOR_PASSO_ANUNCIO_LI_MS);
      }
      expect(rig.lido().estado).toBe(E.concluido);
      conferir(rig);
    },
  );

  it(
    'the slowest one, a photo answered 401 while the credential still reads ⇒ exactly PIOR_PASSO_ANUNCIO_LI_MS',
    { timeout: 30_000 },
    async () => {
      const rig = familiaComPainel({ cronometrado: true });
      await rig.iniciarEnviar();
      await ateOPassoLi(rig, RAIZ, ETAPA.foto);
      rig.p.fila.push(naProxima('/v1/produto_imagem', 'POST', () => respostaJson(401, {})));
      const antes = rig.p.chamadas().length;
      const r = await rig.rodarProxima();
      expect(rig.p.chamadas().slice(antes)).toEqual([GET_PAI, POST_FOTO, GET_PAI]);
      expect(r.decorridoMs).toBe(PIOR_PASSO_ANUNCIO_LI_MS);
      const outras = await medir(rig);
      expect(Math.max(...outras.map((m) => m.ms))).toBeLessThan(r.decorridoMs);
      conferir(rig);
    },
  );
});
