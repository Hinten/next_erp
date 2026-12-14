/**
 * `nadaEnviadoLi` (master plan step 11): whether a run holds no write that landed or may have
 * landed. A listing dispatch pauses softly only then. Invented values; the store is the fake.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';

import { FakeDb, asDb } from '../testing/fakeDb';
import { AGORA_MS, gravadorDeLog, seedConta, seedCredencial } from '../testing/fixtures';
import {
  ID_PAI_ANUNCIO_LI,
  type RespostaRoteirizadaLi,
  criarLojaAnuncioLi,
  edicaoDoPaiLi,
  filhoNaLojaLi,
  paiNaLojaLi,
} from '../testing/lojaAnuncioLi';
import { criarPlataformaEscritaLi } from '../testing/plataformaEscritaLi';
import { __setRelogioDoCacheParaTestes } from './contaCache';
import { loadLojaIntegradaContextoEscrita } from './contextoEscrita';
import {
  criarMotorEscritaLi,
  escreverCorpoProdutoLi,
  iniciarEscritaLi,
  lerBaseAnuncioLi,
  nadaEnviadoLi,
} from './escrita';
import {
  type AlvoLi,
  type AmbienteLi,
  CANARIO_ENV_LI,
  CHAMADAS_ENV_LI,
  FLUXO_LI,
  MODO_LI,
  VALVULA_ENV_LI,
} from './valvulas';

const ID = 'conta-1';
const PAI: AlvoLi = { contaId: ID, recurso: ID_PAI_ANUNCIO_LI };

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('escritaAnuncioAcessor.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** One run over the fake store; `muda`: the store takes every request and never answers. */
async function montar(put: RespostaRoteirizadaLi | null) {
  const db = new FakeDb();
  seedConta(db, ID);
  seedCredencial(db, ID);
  const p = criarPlataformaEscritaLi({
    produtos: [paiNaLojaLi(), filhoNaLojaLi()],
    anuncio: criarLojaAnuncioLi({ putProduto: put === null ? {} : { uma: [put] } }),
  });
  const rede = { muda: false };
  const amb: AmbienteLi = {
    [CHAMADAS_ENV_LI]: MODO_LI.on,
    [VALVULA_ENV_LI.anuncio]: MODO_LI.on,
    [CANARIO_ENV_LI.anuncio]: '*',
  };
  const gravador = gravadorDeLog();
  const inicio = iniciarEscritaLi(FLUXO_LI.anuncio, amb, {
    conta: ID,
    escrever: gravador.escrever,
  });
  if (inicio.kind !== 'ativo') throw new TypeError('montar: a válvula está desligada');
  const contexto = await loadLojaIntegradaContextoEscrita(asDb(db), ID, {
    ambiente: amb,
    esperar: p.esperar,
    fetch: async (input, init) => {
      const resposta = await p.fetch(input, init);
      if (!rede.muda) return resposta;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason);
        });
      });
    },
    registro: { escrever: gravador.escrever, fluxo: FLUXO_LI.anuncio },
  });
  const motor = criarMotorEscritaLi({
    inicio,
    contexto,
    agora: () => AGORA_MS,
    inicioDaTarefaMs: AGORA_MS,
    registro: { escrever: gravador.escrever },
  });
  return { motor, rede, p };
}

it.each([
  ['an open run that sent nothing', true, null, 'nenhum'],
  ['after a PUT answered 2xx', false, null, 'normal'],
  ['after a PUT answered 400 (the run reopens)', true, { status: 400, chegou: false }, 'normal'],
  ['after a PUT cut by its deadline', false, null, 'prazo'],
] as const)('nadaEnviadoLi: %s ⇒ %s', async (_caso, esperado, put, envio) => {
  const m = await montar(put);
  if (envio !== 'nenhum') {
    const base = await lerBaseAnuncioLi(m.motor, PAI, 'produto-completo');
    if (base.kind !== 'lida') throw new TypeError('a base veio ausente');
    if (envio === 'prazo') {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      m.rede.muda = true;
    }
    let fim = false;
    const escrita = Promise.allSettled([
      escreverCorpoProdutoLi(
        m.motor,
        {
          familia: 'prod-pai',
          alvo: PAI,
          produto: edicaoDoPaiLi({ ativo: false }),
          mudaAtivo: true,
        },
        base,
        () => Promise.resolve(),
      ),
    ]).finally(() => {
      fim = true;
    });
    for (let i = 0; envio === 'prazo' && i < 60 && !fim; i++) {
      await vi.advanceTimersByTimeAsync(1_000);
    }
    await escrita;
    vi.useRealTimers();
    expect(m.p.requisicoes.filter((r) => r.metodo === 'PUT')).toHaveLength(1);
  }
  expect(nadaEnviadoLi(m.motor)).toBe(esperado);
});
