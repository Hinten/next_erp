/**
 * The start of an Enviar (master plan step 11), through the Enviar rig: the pre-flight, a running
 * job, a stale card, an unreadable listing document, two clicks at once, lost writes and a failed
 * enqueue. Every value is invented; nothing here may reach a store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { produtoLojaIntegradaLinkCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  type FichaAnuncioLi,
} from '@delfrance/schemas';

import { type DocData, asDb } from '../testing/fakeDb';
import { falhaDoFunctions } from '../testing/falhaDeEnfileiramento';
import { AGORA_MS, caminhoConta } from '../testing/fixtures';
import {
  CONTA_ENVIAR_LI,
  FICHA_ENVIAR_LI,
  FILHO_2_ENVIAR_LI,
  FILHO_ENVIAR_LI,
  PASSOS_COM_FOTOS_LI,
  RAIZ_ENVIAR_LI,
  type RigEnviarLi,
  montarEnviarLi,
} from '../testing/rigEnviarLi';
import { PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS } from './estadoAnuncio';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('inicioEnviar.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const E = ESTADO_ANUNCIO_LI;
const MINUTO_MS = 60_000;
/** Another card than the store's. */
const OUTRA_FICHA: FichaAnuncioLi = { ...FICHA_ENVIAR_LI, destaque: true };

const montar = () => montarEnviarLi({ passos: PASSOS_COM_FOTOS_LI });

/** The stored listing document as another writer leaves it: `over` merged over it. */
function escreverPorFora(rig: RigEnviarLi, over: DocData): void {
  rig.db.seed(rig.caminhos.doc, { ...rig.db.ler(rig.caminhos.doc), ...over });
}

/**
 * A finished Enviar of `ficha`, started at the clock: its card stored with that stamp. The clock
 * then moves a minute on.
 */
async function enviadoAntes(rig: RigEnviarLi, ficha: FichaAnuncioLi): Promise<number> {
  const em = rig.relogio.agoraMs;
  expect((await rig.clicarEnviar({ ficha })).kind).toBe('iniciado');
  escreverPorFora(rig, { estado: E.concluido });
  rig.relogio.agoraMs += MINUTO_MS;
  return em;
}

describe('a click on an idle product', () => {
  it('⇒ iniciado at the clock; the document holds the card, its stamp, both choices and the confirmed absence; ONE task at seq 0', async () => {
    const rig = montar();
    const r = await rig.clicarEnviar({
      ficha: OUTRA_FICHA,
      opcoes: { mostrar: true, baixarPreco: true },
      ausenciaConfirmada: 'ausencia-1',
    });
    expect(r).toEqual({
      kind: 'iniciado',
      execucao: 'exec-clique-1',
      produtoId: RAIZ_ENVIAR_LI,
      fichaEm: AGORA_MS,
    });
    expect(rig.lido()).toMatchObject({
      acao: ACAO_ANUNCIO_LI.enviar,
      estado: E.executando,
      execucao: 'exec-clique-1',
      seq: 0,
      ficha: OUTRA_FICHA,
      fichaEm: AGORA_MS,
      opcoes: { mostrar: true, baixarPreco: true },
      ausenciaConfirmada: 'ausencia-1',
    });
    expect(rig.fila.chamadas).toMatchObject([
      {
        payload: {
          tipo: 'anuncio',
          contaId: CONTA_ENVIAR_LI,
          produtoId: RAIZ_ENVIAR_LI,
          execucao: 'exec-clique-1',
          seq: 0,
        },
      },
    ]);
  });

  it('⚠️ NEAR-MISS: the default choices ⇒ stored as given, no absence', async () => {
    const rig = montar();
    await rig.clicarEnviar();
    expect(rig.lido()).toMatchObject({
      opcoes: { mostrar: false, baixarPreco: false },
      ausenciaConfirmada: null,
    });
  });
});

describe('the pre-flight refuses', () => {
  it.each([
    [
      'an inactive conta',
      (rig: RigEnviarLi) => {
        const conta = caminhoConta(CONTA_ENVIAR_LI);
        rig.db.seed(conta, { ...rig.db.ler(conta), ativo: false });
        return RAIZ_ENVIAR_LI;
      },
      CODIGO_RECUSA_ANUNCIO_LI.contaInativa,
    ],
    ['a variation as the product', () => FILHO_ENVIAR_LI, CODIGO_RECUSA_ANUNCIO_LI.naoERaiz],
  ] as const)('%s ⇒ recusado, nothing written, nothing queued', async (_c, preparar, codigo) => {
    const rig = montar();
    const produtoId = preparar(rig);
    const r = await rig.clicarEnviar({ produtoId });
    expect(r.kind === 'recusado' ? r.recusas.map((x) => x.codigo) : r).toEqual([codigo]);
    expect(rig.db.escritas).toEqual([]);
    expect(rig.fila.chamadas).toEqual([]);
  });

  it('an Enviar running AND an inactive conta ⇒ recusado: the pre-flight is answered first', async () => {
    const rig = montar();
    expect((await rig.clicarEnviar()).kind).toBe('iniciado');
    const conta = caminhoConta(CONTA_ENVIAR_LI);
    rig.db.seed(conta, { ...rig.db.ler(conta), ativo: false });
    const r = await rig.clicarEnviar();
    expect(r.kind === 'recusado' ? r.recusas.map((x) => x.codigo) : r).toEqual([
      CODIGO_RECUSA_ANUNCIO_LI.contaInativa,
    ]);
    expect(rig.fila.chamadas).toHaveLength(1);
  });

  it.each([
    ['closed (the rig’s default)', undefined, [CODIGO_RECUSA_ANUNCIO_LI.fluxoFechado]],
    ['open', 'abertas' as const, []],
  ])(
    'a variation not yet in the store, the price and stock flows %s ⇒ `fluxo-fechado` as they say',
    async (_c, filas, codigos) => {
      const rig = montarEnviarLi({
        passos: PASSOS_COM_FOTOS_LI,
        familia: { segundoFilho: {} },
        ...(filas === undefined ? {} : { filas }),
      });
      await produtoLojaIntegradaLinkCollection
        .docRef(asDb(rig.db), { produtoId: FILHO_2_ENVIAR_LI }, 'link-502')
        .delete();
      const r = await rig.clicarEnviar();
      const recusas = r.kind === 'recusado' ? r.recusas.map((x) => x.codigo) : [];
      expect(recusas.filter((c) => c === CODIGO_RECUSA_ANUNCIO_LI.fluxoFechado)).toEqual(codigos);
    },
  );
});

describe('over a running job', () => {
  it('an Enviar running ⇒ em-andamento, the document byte for byte as it was, nothing queued', async () => {
    const rig = montar();
    await rig.clicarEnviar();
    const antes = rig.bruto();
    rig.relogio.agoraMs += MINUTO_MS;
    expect(await rig.clicarEnviar()).toEqual({ kind: 'em-andamento', produtoId: RAIZ_ENVIAR_LI });
    expect(rig.bruto()).toEqual(antes);
    expect(rig.fila.chamadas).toHaveLength(1);
  });

  it('⚠️ NEAR-MISS: the same job with no decision for the whole window ⇒ iniciado, a new run', async () => {
    const rig = montar();
    await rig.clicarEnviar();
    rig.relogio.agoraMs += PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS;
    expect((await rig.clicarEnviar()).kind).toBe('iniciado');
    expect(rig.lido()).toMatchObject({ execucao: 'exec-clique-2', estado: E.executando });
    expect(rig.fila.chamadas).toHaveLength(2);
  });

  it('a Pausar running ⇒ em-andamento, the pause untouched', async () => {
    const rig = montar();
    expect((await rig.iniciar(ACAO_ANUNCIO_LI.pausar)).kind).toBe('iniciado');
    const antes = rig.bruto();
    expect((await rig.clicarEnviar()).kind).toBe('em-andamento');
    expect(rig.bruto()).toEqual(antes);
  });

  it('a running job AND a stale card ⇒ em-andamento: the running job is looked at first', async () => {
    const rig = montar();
    await rig.clicarEnviar();
    rig.relogio.agoraMs += MINUTO_MS;
    const r = await rig.clicarEnviar({ ficha: OUTRA_FICHA, fichaVistaEm: AGORA_MS - MINUTO_MS });
    expect(r.kind).toBe('em-andamento');
  });
});

describe('a stale card', () => {
  it('another card saved after the page opened ⇒ ficha-desatualizada with the stored stamp, nothing written', async () => {
    const rig = montar();
    const guardadaEm = await enviadoAntes(rig, FICHA_ENVIAR_LI);
    const escritas = rig.db.escritas.length;
    const r = await rig.clicarEnviar({ ficha: OUTRA_FICHA, fichaVistaEm: guardadaEm - MINUTO_MS });
    expect(r).toEqual({
      kind: 'ficha-desatualizada',
      produtoId: RAIZ_ENVIAR_LI,
      fichaEm: guardadaEm,
    });
    expect(rig.db.escritas).toHaveLength(escritas);
    expect(rig.fila.chamadas).toHaveLength(1);
  });

  it.each([
    ['the same card from an older page (a click repeated after a lost answer)', 'mesma', 'antes'],
    ['another card from a page opened on the stored stamp', 'outra', 'guardada'],
  ] as const)('⚠️ NEAR-MISS: %s ⇒ iniciado, the new card stored', async (_c, qual, vista) => {
    const rig = montar();
    const guardadaEm = await enviadoAntes(rig, FICHA_ENVIAR_LI);
    const ficha = qual === 'mesma' ? FICHA_ENVIAR_LI : OUTRA_FICHA;
    const fichaVistaEm = vista === 'guardada' ? guardadaEm : guardadaEm - MINUTO_MS;
    const r = await rig.clicarEnviar({ ficha, fichaVistaEm });
    expect(r).toEqual({
      kind: 'iniciado',
      execucao: 'exec-clique-2',
      produtoId: RAIZ_ENVIAR_LI,
      fichaEm: guardadaEm + MINUTO_MS,
    });
    expect(rig.lido()).toMatchObject({ ficha, fichaEm: guardadaEm + MINUTO_MS });
  });
});

describe('an unreadable listing document', () => {
  it('not even its header reads ⇒ documento-ilegivel, nothing written, nothing queued', async () => {
    const rig = montar();
    await enviadoAntes(rig, FICHA_ENVIAR_LI);
    escreverPorFora(rig, { estado: 'estado-futuro' });
    const antes = rig.bruto();
    expect(await rig.clicarEnviar({ ficha: OUTRA_FICHA })).toEqual({
      kind: 'documento-ilegivel',
      produtoId: RAIZ_ENVIAR_LI,
    });
    expect(rig.bruto()).toEqual(antes);
    expect(rig.fila.chamadas).toHaveLength(1);
  });

  it('its stamp does not read, the page shows none ⇒ iniciado, and the click repairs it', async () => {
    const rig = montar();
    await enviadoAntes(rig, FICHA_ENVIAR_LI);
    escreverPorFora(rig, { fichaEm: 'nao-e-um-numero' });
    const r = await rig.clicarEnviar({ ficha: OUTRA_FICHA, fichaVistaEm: null });
    expect(r.kind).toBe('iniciado');
    expect(rig.lido()).toMatchObject({ ficha: OUTRA_FICHA, fichaEm: AGORA_MS + MINUTO_MS });
  });

  it('⚠️ NEAR-MISS: another field does not read, the stamp does and is newer than the page ⇒ ficha-desatualizada', async () => {
    const rig = montar();
    const guardadaEm = await enviadoAntes(rig, FICHA_ENVIAR_LI);
    escreverPorFora(rig, { pausas: 'nao-e-um-numero' });
    const r = await rig.clicarEnviar({ ficha: OUTRA_FICHA, fichaVistaEm: guardadaEm - MINUTO_MS });
    expect(r).toEqual({
      kind: 'ficha-desatualizada',
      produtoId: RAIZ_ENVIAR_LI,
      fichaEm: guardadaEm,
    });
  });

  it('⚠️ NEAR-MISS: another field does not read, the card does and is the click’s, from an older page ⇒ iniciado', async () => {
    const rig = montar();
    const guardadaEm = await enviadoAntes(rig, FICHA_ENVIAR_LI);
    escreverPorFora(rig, { pausas: 'nao-e-um-numero' });
    const r = await rig.clicarEnviar({
      ficha: FICHA_ENVIAR_LI,
      fichaVistaEm: guardadaEm - MINUTO_MS,
    });
    expect(r.kind).toBe('iniciado');
  });

  it.each([
    ['the stored stamp', 'iniciado'],
    ['an older one', 'ficha-desatualizada'],
  ] as const)(
    'its card does not read, the stamp does; the page shows %s ⇒ %s',
    async (vista, esperado) => {
      const rig = montar();
      const guardadaEm = await enviadoAntes(rig, FICHA_ENVIAR_LI);
      escreverPorFora(rig, { ficha: 'nao-e-uma-ficha' });
      const fichaVistaEm = vista === 'the stored stamp' ? guardadaEm : guardadaEm - MINUTO_MS;
      const r = await rig.clicarEnviar({ ficha: OUTRA_FICHA, fichaVistaEm });
      expect(r.kind).toBe(esperado);
      if (r.kind === 'ficha-desatualizada') expect(r.fichaEm).toBe(guardadaEm);
      else expect(rig.lido()).toMatchObject({ ficha: OUTRA_FICHA });
    },
  );
});

describe('races', () => {
  it('two clicks at once: the first lands between the second’s read and write ⇒ the second em-andamento, ONE job, ONE task', async () => {
    const rig = montar();
    let primeira: Awaited<ReturnType<RigEnviarLi['clicarEnviar']>> | null = null;
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, async () => {
      primeira = await rig.clicarEnviar();
    });
    const segunda = await rig.clicarEnviar();
    expect(segunda).toEqual({ kind: 'em-andamento', produtoId: RAIZ_ENVIAR_LI });
    expect(primeira).toMatchObject({ kind: 'iniciado', execucao: 'exec-clique-2' });
    expect(rig.lido().execucao).toBe('exec-clique-2');
    expect(rig.fila.chamadas).toMatchObject([{ payload: { execucao: 'exec-clique-2', seq: 0 } }]);
  });

  it('beaten three times ⇒ em-conflito, nothing queued; ⚠️ NEAR-MISS: twice ⇒ iniciado, ONE task', async () => {
    for (const [vezes, esperado] of [
      [3, 'em-conflito'],
      [2, 'iniciado'],
    ] as const) {
      const rig = montar();
      await enviadoAntes(rig, FICHA_ENVIAR_LI);
      for (let i = 0; i < vezes; i++) {
        rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
          escreverPorFora(rig, { execucao: `exec-outro-${String(i)}` });
        });
      }
      expect((await rig.clicarEnviar()).kind).toBe(esperado);
      expect(rig.fila.chamadas).toHaveLength(esperado === 'iniciado' ? 2 : 1);
    }
  });
});

describe('the enqueue fails', () => {
  it.each([
    ['the tasks valve closed', 'desligado'],
    ['a transient queue failure', 'transitoria'],
  ] as const)(
    '%s ⇒ fila, the document `erro fila`; the same click again ⇒ iniciado, and the job ends `concluido`',
    async (_c, caso) => {
      const rig = montar();
      if (caso === 'desligado') rig.fila.desligado = true;
      else rig.fila.falha = falhaDoFunctions('unknown-error', 503);
      expect(await rig.clicarEnviar()).toEqual({ kind: 'fila', produtoId: RAIZ_ENVIAR_LI });
      expect(rig.lido()).toMatchObject({
        estado: E.erro,
        codigo: CODIGO_ANUNCIO_LI.fila,
        codigoDe: ACAO_ANUNCIO_LI.enviar,
        execucao: 'exec-clique-1',
      });
      expect(rig.pendentes()).toBe(0);
      rig.fila.desligado = false;
      rig.relogio.agoraMs += MINUTO_MS;
      expect((await rig.clicarEnviar()).kind).toBe('iniciado');
      await rig.rodarTudo();
      expect(rig.lido()).toMatchObject({ estado: E.concluido, execucao: 'exec-clique-2' });
      expect(rig.invariantesEnviar()).toEqual([]);
    },
  );

  it('⚠️ NEAR-MISS: the first task’s decision landed before the stamp ⇒ iniciado, that decision untouched', async () => {
    const rig = montar();
    rig.fila.falha = falhaDoFunctions('unknown-error', 503);
    const decisao = { despacho: 'despacho-da-tarefa', atualizadoEm: AGORA_MS + 1 };
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
      rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
        escreverPorFora(rig, decisao);
      });
    });
    expect(await rig.clicarEnviar()).toEqual({
      kind: 'iniciado',
      execucao: 'exec-clique-1',
      produtoId: RAIZ_ENVIAR_LI,
      fichaEm: AGORA_MS,
    });
    expect(rig.bruto()).toMatchObject({ ...decisao, estado: E.executando, codigo: null });
  });
});
