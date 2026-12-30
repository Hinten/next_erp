/**
 * The start of an Enviar (master plan step 11), through the Enviar rig: the pre-flight and the card
 * a refused click keeps, a job that may still resume, a running job, a stale card, an unreadable
 * listing document, two clicks at once, lost writes and a failed enqueue. Every value is invented;
 * nothing here may reach a store.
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
import { ID_PAI_ANUNCIO_LI } from '../testing/lojaAnuncioLi';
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

/** The ERP's variation loses its name, which the pre-flight refuses. Returns the correction. */
function tirarNomeDoFilho(rig: RigEnviarLi): () => void {
  const caminho = `produtos/${FILHO_ENVIAR_LI}`;
  const { nome, ...resto } = rig.db.ler(caminho) ?? {};
  rig.db.seed(caminho, { ...resto, nome: '' });
  return () => {
    rig.db.seed(caminho, { ...resto, nome });
  };
}

type RespostaDoClique = Awaited<ReturnType<RigEnviarLi['clicarEnviar']>>;

const codigos = (r: RespostaDoClique) =>
  r.kind === 'recusado' ? r.recusas.map((x) => x.codigo) : r.kind;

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

  it.each([
    { mostrar: true, baixarPreco: false },
    { mostrar: false, baixarPreco: true },
  ])('one choice never stands for the other: %j', async (opcoes) => {
    const rig = montar();
    await rig.clicarEnviar({ opcoes });
    expect(rig.lido()).toMatchObject({ opcoes });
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
    ['no such produto', () => 'prod-ausente', CODIGO_RECUSA_ANUNCIO_LI.produtoAusente],
  ] as const)(
    '%s ⇒ recusado with no card stamp, nothing written, nothing queued',
    async (_c, preparar, codigo) => {
      const rig = montar();
      const r = await rig.clicarEnviar({ produtoId: preparar(rig) });
      expect(codigos(r)).toEqual([codigo]);
      expect(r).toMatchObject({ fichaEm: null });
      expect(rig.db.escritas).toEqual([]);
      expect(rig.fila.chamadas).toEqual([]);
    },
  );

  it.each([
    ['closed (the rig’s default)', undefined, [CODIGO_RECUSA_ANUNCIO_LI.fluxoFechado]],
    ['open', 'abertas' as const, []],
  ])(
    'a variation not yet in the store, the price and stock flows %s ⇒ `fluxo-fechado` as they say, the card stored',
    async (_c, filas, esperadas) => {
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
      expect(recusas.filter((c) => c === CODIGO_RECUSA_ANUNCIO_LI.fluxoFechado)).toEqual(esperadas);
      expect(r).toMatchObject({ kind: 'recusado', fichaEm: AGORA_MS });
      expect(rig.lido()).toMatchObject({ ficha: FICHA_ENVIAR_LI, fichaEm: AGORA_MS });
    },
  );
});

describe('a refused click keeps the typed card', () => {
  const SEM_NOME = [CODIGO_RECUSA_ANUNCIO_LI.nomeVazio];
  const ESCOLHAS = {
    opcoes: { mostrar: true, baixarPreco: true },
    ausenciaConfirmada: 'ausencia-1',
  };

  it('no document yet ⇒ one that never ran, with the card and its stamp; the click’s choices are not stored, nothing queued', async () => {
    const rig = montar();
    tirarNomeDoFilho(rig);
    const r = await rig.clicarEnviar({ ficha: OUTRA_FICHA, ...ESCOLHAS });
    expect(codigos(r)).toEqual(SEM_NOME);
    expect(r).toMatchObject({ fichaEm: AGORA_MS });
    expect(rig.lido()).toMatchObject({
      acao: ACAO_ANUNCIO_LI.enviar,
      estado: E.rascunho,
      execucao: null,
      ficha: OUTRA_FICHA,
      fichaEm: AGORA_MS,
      opcoes: { mostrar: false, baixarPreco: false },
      ausenciaConfirmada: null,
    });
    expect(rig.fila.chamadas).toEqual([]);
  });

  it('over a job that ended ⇒ the card and its stamp move, everything else byte for byte as it was', async () => {
    const rig = montar();
    const guardadaEm = await enviadoAntes(rig, FICHA_ENVIAR_LI);
    escreverPorFora(rig, {
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.skuJaExiste,
      codigoDe: ACAO_ANUNCIO_LI.enviar,
      mensagem: 'frase do envio',
      ocultos: { [FILHO_ENVIAR_LI]: 501 },
    });
    const antes = rig.bruto();
    tirarNomeDoFilho(rig);
    const r = await rig.clicarEnviar({
      ficha: OUTRA_FICHA,
      fichaVistaEm: guardadaEm,
      ...ESCOLHAS,
    });
    const fichaEm = guardadaEm + MINUTO_MS;
    expect(codigos(r)).toEqual(SEM_NOME);
    expect(r).toMatchObject({ fichaEm });
    expect(rig.bruto()).toEqual({ ...antes, ficha: OUTRA_FICHA, fichaEm });
  });

  it('the corrected click, from a page holding the returned stamp ⇒ iniciado', async () => {
    const rig = montar();
    const corrigir = tirarNomeDoFilho(rig);
    const r = await rig.clicarEnviar({ ficha: OUTRA_FICHA });
    if (r.kind !== 'recusado') throw new TypeError('esperava uma recusa');
    corrigir();
    rig.relogio.agoraMs += MINUTO_MS;
    expect((await rig.clicarEnviar({ fichaVistaEm: r.fichaEm })).kind).toBe('iniciado');
    expect(rig.lido()).toMatchObject({
      estado: E.executando,
      ficha: FICHA_ENVIAR_LI,
      fichaEm: AGORA_MS + MINUTO_MS,
    });
  });

  it('the same refused click twice from one page ⇒ saved twice; ⚠️ NEAR-MISS: another card from that page ⇒ ficha-desatualizada, the stored card kept', async () => {
    const rig = montar();
    tirarNomeDoFilho(rig);
    await rig.clicarEnviar({ ficha: OUTRA_FICHA });
    rig.relogio.agoraMs += MINUTO_MS;
    const fichaEm = AGORA_MS + MINUTO_MS;
    const segunda = await rig.clicarEnviar({ ficha: OUTRA_FICHA });
    expect(codigos(segunda)).toEqual(SEM_NOME);
    expect(segunda).toMatchObject({ fichaEm });
    const antes = rig.bruto();
    expect(antes).toMatchObject({ ficha: OUTRA_FICHA, fichaEm });
    expect(await rig.clicarEnviar({ ficha: FICHA_ENVIAR_LI })).toEqual({
      kind: 'ficha-desatualizada',
      produtoId: RAIZ_ENVIAR_LI,
      fichaEm,
    });
    expect(rig.bruto()).toEqual(antes);
  });

  it('over a running job ⇒ em-andamento, the document byte for byte as it was', async () => {
    const rig = montar();
    await rig.clicarEnviar();
    const antes = rig.bruto();
    tirarNomeDoFilho(rig);
    expect((await rig.clicarEnviar({ ficha: OUTRA_FICHA })).kind).toBe('em-andamento');
    expect(rig.bruto()).toEqual(antes);
  });

  it('the typed card is the one judged: the stored one passes, a typed text the store does not take ⇒ recusado; the stored text now too long, a typed one that fits ⇒ iniciado', async () => {
    const rig = montar();
    const vistaEm = await enviadoAntes(rig, FICHA_ENVIAR_LI);
    const grande = { ...FICHA_ENVIAR_LI, descricao: 'é'.repeat(51_201) };
    const r = await rig.clicarEnviar({ ficha: grande, fichaVistaEm: vistaEm });
    expect(codigos(r)).toEqual([CODIGO_RECUSA_ANUNCIO_LI.descricaoGrande]);
    if (r.kind !== 'recusado') throw new TypeError('esperava uma recusa');
    expect(rig.lido()).toMatchObject({ ficha: grande });
    rig.relogio.agoraMs += MINUTO_MS;
    expect((await rig.clicarEnviar({ fichaVistaEm: r.fichaEm })).kind).toBe('iniciado');
  });

  it('a stored card that does not read ⇒ replaced by the typed one', async () => {
    const rig = montar();
    const guardadaEm = await enviadoAntes(rig, FICHA_ENVIAR_LI);
    escreverPorFora(rig, { ficha: 'nao-e-uma-ficha' });
    tirarNomeDoFilho(rig);
    const r = await rig.clicarEnviar({ ficha: OUTRA_FICHA, fichaVistaEm: guardadaEm });
    expect(codigos(r)).toEqual(SEM_NOME);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, ficha: OUTRA_FICHA });
  });
});

describe('a refused click over a job with no decision for the whole window, which may still resume', () => {
  const SEM_NOME = [CODIGO_RECUSA_ANUNCIO_LI.nomeVazio];
  /** The job's card and the refused click's: each changes one flag of the main product. */
  const DO_TRABALHO: FichaAnuncioLi = { ...FICHA_ENVIAR_LI, destaque: true };
  const RECUSADA: FichaAnuncioLi = { ...FICHA_ENVIAR_LI, usado: true };

  /** An Enviar of `DO_TRABALHO` past its first step, its next task late by the whole window. */
  async function enviarAtrasado(rig: RigEnviarLi): Promise<void> {
    expect((await rig.clicarEnviar({ ficha: DO_TRABALHO })).kind).toBe('iniciado');
    await rig.rodarProxima();
    rig.relogio.agoraMs += PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS;
    expect(rig.lido()).toMatchObject({ estado: E.executando, seq: 1 });
    expect(rig.pendentes()).toBe(1);
  }

  /** `RECUSADA` clicked while the variation has no name; the name is back after it. */
  async function clicarRecusada(rig: RigEnviarLi): Promise<RespostaDoClique> {
    const corrigir = tirarNomeDoFilho(rig);
    const r = await rig.clicarEnviar({ ficha: RECUSADA, fichaVistaEm: AGORA_MS });
    corrigir();
    return r;
  }

  /** What each PUT of the main product said of the two flags. */
  const marcasEnviadas = (rig: RigEnviarLi) =>
    rig
      .putsPorId()
      .filter((put) => put.id === ID_PAI_ANUNCIO_LI)
      .map(({ corpo: { destaque, usado } }) => ({ destaque, usado }));

  it.each([
    ['the whole window', 0],
    ['a whole day more', 24 * 60 * MINUTO_MS],
  ])(
    'after %s ⇒ recusado with no card stamp, the document byte for byte as it was, nothing queued',
    async (_c, aMais) => {
      const rig = montar();
      await enviarAtrasado(rig);
      rig.relogio.agoraMs += aMais;
      const antes = rig.bruto();
      const r = await clicarRecusada(rig);
      expect(codigos(r)).toEqual(SEM_NOME);
      expect(r).toMatchObject({ fichaEm: null });
      expect(rig.bruto()).toEqual(antes);
      expect(rig.pendentes()).toBe(1);
    },
  );

  it('⇒ the late job then sends the card it started with, never the refused one', async () => {
    const rig = montar();
    await enviarAtrasado(rig);
    await clicarRecusada(rig);
    await rig.rodarTudo();
    expect(marcasEnviadas(rig)).toEqual([{ destaque: true, usado: false }]);
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      execucao: 'exec-clique-1',
      ficha: DO_TRABALHO,
      fichaEm: AGORA_MS,
    });
    expect(rig.invariantesEnviar()).toEqual([]);
  });

  it('then the corrected click, from the same page ⇒ iniciado; the late job does nothing, only the new card is sent', async () => {
    const rig = montar();
    await enviarAtrasado(rig);
    await clicarRecusada(rig);
    const corrigido = await rig.clicarEnviar({ ficha: RECUSADA, fichaVistaEm: AGORA_MS });
    expect(corrigido).toMatchObject({ kind: 'iniciado', execucao: 'exec-clique-3' });
    const antes = { doc: rig.bruto(), requisicoes: rig.p.requisicoes.length };
    expect((await rig.rodarProxima()).tarefa).toMatchObject({ execucao: 'exec-clique-1' });
    expect(rig.p.requisicoes).toHaveLength(antes.requisicoes);
    expect(rig.bruto()).toEqual(antes.doc);
    const rodadas = await rig.rodarTudo();
    expect(rodadas.map((x) => (x.tarefa as { execucao: string }).execucao)).not.toContain(
      'exec-clique-1',
    );
    expect(marcasEnviadas(rig)).toEqual([{ destaque: false, usado: true }]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, ficha: RECUSADA });
    expect(rig.invariantesEnviar()).toEqual([]);
  });

  it('that job a Pausar ⇒ nothing saved either', async () => {
    const rig = montar();
    await enviadoAntes(rig, DO_TRABALHO);
    expect((await rig.iniciar(ACAO_ANUNCIO_LI.pausar)).kind).toBe('iniciado');
    rig.relogio.agoraMs += PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS;
    const antes = rig.bruto();
    const r = await clicarRecusada(rig);
    expect(codigos(r)).toEqual(SEM_NOME);
    expect(r).toMatchObject({ fichaEm: null });
    expect(rig.bruto()).toEqual(antes);
  });

  it.each([
    ['a field', { pausas: 'nao-e-um-numero' }],
    ['the card', { ficha: 'nao-e-uma-ficha' }],
  ])('%s of that job’s document does not read ⇒ nothing saved either', async (_c, ilegivel) => {
    const rig = montar();
    await enviarAtrasado(rig);
    escreverPorFora(rig, ilegivel);
    const antes = rig.bruto();
    const r = await clicarRecusada(rig);
    expect(codigos(r)).toEqual(SEM_NOME);
    expect(r).toMatchObject({ fichaEm: null });
    expect(rig.bruto()).toEqual(antes);
  });

  it('that job landing between the click’s read and its save ⇒ judged again, nothing saved over it', async () => {
    const rig = montar();
    await enviadoAntes(rig, DO_TRABALHO);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
      escreverPorFora(rig, { estado: E.executando, execucao: 'exec-outro' });
      rig.relogio.agoraMs += PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS;
    });
    const antes = rig.bruto();
    const r = await clicarRecusada(rig);
    expect(codigos(r)).toEqual(SEM_NOME);
    expect(r).toMatchObject({ fichaEm: null });
    expect(rig.bruto()).toEqual({ ...antes, estado: E.executando, execucao: 'exec-outro' });
  });

  it.each([E.concluido, E.erro, E.simulado])(
    '⚠️ NEAR-MISS: that job ended `%s` ⇒ the typed card saved',
    async (estado) => {
      const rig = montar();
      await enviarAtrasado(rig);
      escreverPorFora(rig, { estado });
      const antes = rig.bruto();
      const fichaEm = rig.relogio.agoraMs;
      const r = await clicarRecusada(rig);
      expect(codigos(r)).toEqual(SEM_NOME);
      expect(r).toMatchObject({ fichaEm });
      expect(rig.bruto()).toEqual({ ...antes, ficha: RECUSADA, fichaEm });
    },
  );

  it('⚠️ NEAR-MISS: a document that never ran, as old ⇒ the typed card saved', async () => {
    const rig = montar();
    const corrigir = tirarNomeDoFilho(rig);
    await rig.clicarEnviar({ ficha: DO_TRABALHO });
    corrigir();
    expect(rig.lido()).toMatchObject({ estado: E.rascunho, execucao: null });
    rig.relogio.agoraMs += PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS;
    const fichaEm = rig.relogio.agoraMs;
    expect(await clicarRecusada(rig)).toMatchObject({ kind: 'recusado', fichaEm });
    expect(rig.lido()).toMatchObject({ estado: E.rascunho, ficha: RECUSADA, fichaEm });
  });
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

  it('an Enviar running AND an inactive conta ⇒ em-andamento, nothing written, only the listing document read', async () => {
    const rig = montar();
    expect((await rig.clicarEnviar()).kind).toBe('iniciado');
    const conta = caminhoConta(CONTA_ENVIAR_LI);
    rig.db.seed(conta, { ...rig.db.ler(conta), ativo: false });
    const antes = {
      escritas: rig.db.escritas.length,
      leituras: rig.db.leituras.length,
      consultas: rig.db.consultas.length,
    };
    expect((await rig.clicarEnviar()).kind).toBe('em-andamento');
    expect(rig.db.escritas).toHaveLength(antes.escritas);
    expect(rig.db.leituras.slice(antes.leituras)).toEqual([rig.caminhos.doc]);
    expect(rig.db.consultas).toHaveLength(antes.consultas);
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
  it('not even its header reads ⇒ documento-ilegivel, nothing written, nothing queued, the family not read', async () => {
    const rig = montar();
    await enviadoAntes(rig, FICHA_ENVIAR_LI);
    escreverPorFora(rig, { estado: 'estado-futuro' });
    const antes = rig.bruto();
    const leituras = rig.db.leituras.length;
    expect(await rig.clicarEnviar({ ficha: OUTRA_FICHA })).toEqual({
      kind: 'documento-ilegivel',
      produtoId: RAIZ_ENVIAR_LI,
    });
    expect(rig.db.leituras.slice(leituras)).toEqual([rig.caminhos.doc]);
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
    let primeira: RespostaDoClique | null = null;
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, async () => {
      primeira = await rig.clicarEnviar();
    });
    const segunda = await rig.clicarEnviar();
    expect(segunda).toEqual({ kind: 'em-andamento', produtoId: RAIZ_ENVIAR_LI });
    expect(primeira).toMatchObject({ kind: 'iniciado', execucao: 'exec-clique-2' });
    expect(rig.lido().execucao).toBe('exec-clique-2');
    expect(rig.fila.chamadas).toMatchObject([{ payload: { execucao: 'exec-clique-2', seq: 0 } }]);
  });

  it('two clicks in the same millisecond over a finished job ⇒ the second em-andamento, the first’s run kept, ONE task', async () => {
    const rig = montar();
    const vistaEm = await enviadoAntes(rig, FICHA_ENVIAR_LI);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, async () => {
      expect((await rig.clicarEnviar({ fichaVistaEm: vistaEm })).kind).toBe('iniciado');
    });
    expect((await rig.clicarEnviar({ fichaVistaEm: vistaEm })).kind).toBe('em-andamento');
    expect(rig.lido()).toMatchObject({ execucao: 'exec-clique-3' });
    expect(rig.fila.chamadas).toHaveLength(2);
  });

  it.each([
    ['refused', 'recusado', true],
    ['accepted', 'iniciado', false],
  ] as const)(
    'a click %s, the clock moving during its write ⇒ %s with the stamp the document holds',
    async (_c, esperado, recusar) => {
      const rig = montar();
      if (recusar) tirarNomeDoFilho(rig);
      rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
        rig.relogio.agoraMs += 5;
      });
      expect(await rig.clicarEnviar()).toMatchObject({ kind: esperado, fichaEm: AGORA_MS });
      expect(rig.lido()).toMatchObject({ fichaEm: AGORA_MS });
    },
  );

  it.each([
    ['refused', true],
    ['accepted', false],
  ])(
    'a click %s, the document no longer readable between its read and its write ⇒ documento-ilegivel, nothing written over it',
    async (_c, recusar) => {
      const rig = montar();
      const vistaEm = await enviadoAntes(rig, FICHA_ENVIAR_LI);
      if (recusar) tirarNomeDoFilho(rig);
      rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
        escreverPorFora(rig, { estado: 'estado-futuro' });
      });
      const antes = rig.bruto();
      const r = await rig.clicarEnviar({ ficha: OUTRA_FICHA, fichaVistaEm: vistaEm });
      expect(r).toEqual({ kind: 'documento-ilegivel', produtoId: RAIZ_ENVIAR_LI });
      expect(rig.bruto()).toEqual({ ...antes, estado: 'estado-futuro' });
      expect(rig.fila.chamadas).toHaveLength(1);
    },
  );

  it.each([
    ['another Enviar', (rig: RigEnviarLi) => rig.clicarEnviar()],
    ['a Pausar', (rig: RigEnviarLi) => rig.iniciar(ACAO_ANUNCIO_LI.pausar)],
  ])(
    'a refused click, %s starting between its read and its save ⇒ em-andamento, that job untouched',
    async (_c, comecar) => {
      const rig = montar();
      const corrigir = tirarNomeDoFilho(rig);
      let doOutro: DocData | undefined;
      rig.db.antesDaProximaEscrita(rig.caminhos.doc, async () => {
        corrigir();
        expect((await comecar(rig)).kind).toBe('iniciado');
        doOutro = rig.bruto();
      });
      expect((await rig.clicarEnviar({ ficha: OUTRA_FICHA })).kind).toBe('em-andamento');
      expect(doOutro).toMatchObject({ estado: E.executando });
      expect(rig.bruto()).toEqual(doOutro);
      expect(rig.fila.chamadas).toHaveLength(1);
    },
  );

  it.each([
    ['refused', true],
    ['accepted', false],
  ])(
    'a click %s, another card saved between its read and its write ⇒ ficha-desatualizada, that card kept, nothing queued',
    async (_c, recusar) => {
      const rig = montar();
      const vistaEm = await enviadoAntes(rig, FICHA_ENVIAR_LI);
      if (recusar) tirarNomeDoFilho(rig);
      const deOutro = { ficha: { ...FICHA_ENVIAR_LI, marca: 2 }, fichaEm: vistaEm + 1 };
      rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
        escreverPorFora(rig, deOutro);
      });
      expect(await rig.clicarEnviar({ ficha: OUTRA_FICHA, fichaVistaEm: vistaEm })).toEqual({
        kind: 'ficha-desatualizada',
        produtoId: RAIZ_ENVIAR_LI,
        fichaEm: deOutro.fichaEm,
      });
      expect(rig.bruto()).toMatchObject({ ...deOutro, estado: E.concluido });
      expect(rig.fila.chamadas).toHaveLength(1);
    },
  );

  it.each([
    ['refused', 'recusado', true],
    ['accepted', 'iniciado', false],
  ] as const)(
    'a click %s, a fact landing between its read and its write ⇒ %s on the second turn, the fact kept, the stamp answered is the stored one',
    async (_c, esperado, recusar) => {
      const rig = montar();
      const vistaEm = await enviadoAntes(rig, FICHA_ENVIAR_LI);
      if (recusar) tirarNomeDoFilho(rig);
      const fato = { ocultos: { [FILHO_ENVIAR_LI]: 501 } };
      rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
        escreverPorFora(rig, fato);
        rig.relogio.agoraMs += 1;
      });
      const fichaEm = rig.relogio.agoraMs + 1;
      const r = await rig.clicarEnviar({ ficha: OUTRA_FICHA, fichaVistaEm: vistaEm });
      expect(r).toMatchObject({ kind: esperado, fichaEm });
      expect(rig.bruto()).toMatchObject({ ...fato, ficha: OUTRA_FICHA, fichaEm });
    },
  );

  it('a lost write ⇒ the ERP is not read again', async () => {
    const leiturasDoErp = async (perdas: number) => {
      const rig = montar();
      await enviadoAntes(rig, FICHA_ENVIAR_LI);
      for (let i = 0; i < perdas; i++) {
        rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
          escreverPorFora(rig, { execucao: `exec-outro-${String(i)}` });
        });
      }
      const antes = { leituras: rig.db.leituras.length, consultas: rig.db.consultas.length };
      expect((await rig.clicarEnviar()).kind).toBe('iniciado');
      return {
        leituras: rig.db.leituras.slice(antes.leituras).filter((c) => c !== rig.caminhos.doc),
        consultas: rig.db.consultas.length - antes.consultas,
      };
    };
    const semPerda = await leiturasDoErp(0);
    expect(semPerda.leituras).toContain(`produtos/${RAIZ_ENVIAR_LI}`);
    expect(await leiturasDoErp(1)).toEqual(semPerda);
  });

  it('a refused click beaten three times ⇒ em-conflito, the typed card not stored; ⚠️ NEAR-MISS: twice ⇒ saved', async () => {
    for (const [vezes, esperado, ficha] of [
      [3, 'em-conflito', FICHA_ENVIAR_LI],
      [2, 'recusado', OUTRA_FICHA],
    ] as const) {
      const rig = montar();
      const fichaVistaEm = await enviadoAntes(rig, FICHA_ENVIAR_LI);
      tirarNomeDoFilho(rig);
      for (let i = 0; i < vezes; i++) {
        rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
          escreverPorFora(rig, { execucao: `exec-outro-${String(i)}` });
        });
      }
      expect((await rig.clicarEnviar({ ficha: OUTRA_FICHA, fichaVistaEm })).kind).toBe(esperado);
      expect(rig.lido()).toMatchObject({ ficha });
    }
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
      expect(await rig.clicarEnviar()).toEqual({
        kind: 'fila',
        produtoId: RAIZ_ENVIAR_LI,
        fichaEm: AGORA_MS,
      });
      expect(rig.lido()).toMatchObject({
        ficha: FICHA_ENVIAR_LI,
        fichaEm: AGORA_MS,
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
