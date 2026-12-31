import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Firestore } from 'firebase-admin/firestore';
import { VertexApiError, type ConversarArgs, type RespostaModelo } from '@delfrance/ai/admin';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  arquivoCollection,
  avisoCollection,
  clienteCollection,
  configAtendimentoIaCollection,
  controleIaCollection,
  conversaCollection,
  integracaoCollection,
  intFreteCollection,
  limiteIaCollection,
  mensagemCollection,
  produtoCollection,
  turnoIaCollection,
} from '@delfrance/data/admin/collections';
import {
  CODIGO_SUGESTAO_MENSAGEM_NOVA,
  CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID,
  configAtendimentoIaSchema,
  ESTADO_CONVERSA,
  ESTADO_ENVIO,
  INTEGRACAO_FRETE,
  INTEGRACAO_TIPO,
  MODO_ATENDIMENTO_IA,
  TIPO_AVISO,
  type ConfigAtendimentoIa,
} from '@delfrance/schemas';
import type { z } from 'zod';
import { processMessagesField } from '@/lib/whatsapp/processMessages';
import { trocarClienteWhatsapp } from '@/lib/whatsapp/trocarCliente';
import type { TarefaTurnoIa } from './fila';
import { gastoHoje } from './limites';
import { LEASE_TURNO_MS, processarTurnoIa, type ProcessarTurnoDeps } from './processarTurno';
import { avisarEsperaIa } from './avisar';
import { lerRevisao } from './revisao';
import { controleIaRef, PRAZO_TURNO_MS } from './sessao';
import { prepararRespostaDePessoa, responderSugestaoIa } from './sugestao';
import { varrerTurnosIa } from './varrer';

// From the webhook to the turn log, on real transactions. Only Google and the queue are fake.
const host = process.env.FIRESTORE_EMULATOR_HOST;
const project = process.env.FIREBASE_PROJECT_ID ?? process.env.GCLOUD_PROJECT;
if (!host || !/^(127\.0\.0\.1|localhost):\d+$/.test(host) || project !== 'demo-erp')
  throw new Error('Run only on the local Firestore emulator, project demo-erp.');
const db = new Firestore({ projectId: project, databaseId: 'default' });
afterAll(() => db.terminate());

let conta: string;
let telefone: string;
let fila: { tarefa: TarefaTurnoIa; atraso?: number }[];
let proximoTelefone = 0;
let filaFora = false;
const agendar = async (tarefa: TarefaTurnoIa, atraso?: number) => {
  if (filaFora) throw new Error('403');
  fila.push({ tarefa, atraso });
};
/** WhatsApp counts in whole seconds. */
const segundo = () => Math.floor(Date.now() / 1000) * 1000;

type ConfigEntrada = z.input<typeof configAtendimentoIaSchema>;
async function configurar(patch: ConfigEntrada = {}, modo = MODO_ATENDIMENTO_IA.sombra as string) {
  const config: ConfigAtendimentoIa = configAtendimentoIaSchema.parse({
    ativo: true,
    contas: { [conta]: { modo } },
    limites: { gastoDiarioUsd: 1_000 },
    ...patch,
  });
  await configAtendimentoIaCollection.set(db, {}, CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID, config);
}

beforeEach(async () => {
  __resetAllReadCaches();
  conta = randomUUID();
  telefone = `55119${String(Date.now() + proximoTelefone++).slice(-8)}`;
  fila = [];
  filaFora = false;
  await integracaoCollection.set(db, {}, conta, {
    tipo: INTEGRACAO_TIPO.whatsapp,
    nome: 'Loja',
    wa_id: conta,
    phoneNumberId: conta,
    tabelaNormalOuterRef: `documents/tabelasDePreco/lista-${conta}`,
  });
  await configurar();
});

async function chega(
  texto: string | Record<string, unknown>,
  { id = randomUUID(), em = segundo() }: { id?: string; em?: number } = {},
) {
  await processMessagesField(
    db,
    {
      messaging_product: 'whatsapp',
      metadata: { display_phone_number: '+5511888888888', phone_number_id: conta },
      contacts: [{ profile: { name: 'Maria Souza' }, wa_id: telefone }],
      messages: [
        {
          id,
          from: telefone,
          timestamp: String(em / 1000),
          ...(typeof texto === 'string' ? { type: 'text', text: { body: texto } } : texto),
        },
      ],
    } as never,
    {
      mediaContext: async () => {
        throw new Error('No media here.');
      },
      agendarTurnoIa: agendar,
    },
  );
  return id;
}
const conversaDaConta = async () => {
  const { docs } = await conversaCollection
    .ref(db, {})
    .where('integracaoOuterRef', '==', `documents/integracao/${conta}`)
    .get();
  expect(docs).toHaveLength(1);
  return { ...conversaCollection.parseRead(docs[0]!.data()), id: docs[0]!.id };
};
const controle = async (conversaId: string) => {
  const snap = await controleIaRef(db, conversaId).get();
  return snap.exists ? controleIaCollection.parseRead(snap.data()) : null;
};
const turnos = async (conversaId: string) =>
  (await turnoIaCollection.ref(db, { conversaId }).orderBy('criadoEm').get()).docs.map((d) =>
    turnoIaCollection.parseRead(d.data()),
  );
const mensagens = async (conversaId: string) =>
  (await mensagemCollection.ref(db, { conversaId }).get()).docs.map((d) => d.id).sort();
const escreveOperador = (conversaId: string, texto: string, em: number, extra = {}) =>
  mensagemCollection.set(db, { conversaId }, randomUUID(), {
    user_id: 'operador-1',
    conteudo: texto,
    timestamp: em,
    ...extra,
  });

const diz = (texto: string): RespostaModelo => ({
  estado: 'completa',
  texto,
  chamadas: [],
  conteudo: null,
  uso: { tokensEntrada: 1_000, tokensCache: 0, tokensSaida: 100 },
  motivo: 'STOP',
});
const chama = (nome: string, args: unknown): RespostaModelo => ({
  ...diz(''),
  chamadas: [{ id: null, nome, args }],
  conteudo: {},
});
/** Runs one task with what the model says in order; a function runs in the middle of it. */
async function rodar(
  roteiro: (RespostaModelo | (() => Promise<RespostaModelo>))[],
  tarefa = fila.shift()!.tarefa,
  deps: ProcessarTurnoDeps = {},
) {
  const pedidos: ConversarArgs[] = [];
  const desfecho = await processarTurnoIa(db, tarefa, {
    conversar: async (args) => {
      pedidos.push(structuredClone({ ...args, sinal: undefined }) as never);
      const passo = roteiro[pedidos.length - 1];
      if (!passo) throw new Error('The model was called more often than the test expects.');
      return typeof passo === 'function' ? passo() : passo;
    },
    modelo: async (m) => ({ modelo: m ?? 'gemini-3.5-flash-lite' }),
    agendar,
    ...deps,
  });
  return { desfecho, pedidos };
}

describe('the start of a session', () => {
  it('a first message starts one, counted and queued in the same delivery', async () => {
    await chega('oi');
    const c = await conversaDaConta();
    expect(c.atendimentoIa).toMatchObject({ status: 'ativa', modo: 'sombra', motivo: null });
    const ctl = await controle(c.id);
    expect(ctl).toMatchObject({
      sessaoId: c.atendimentoIa!.sessaoId,
      seq: 1,
      seqAtendida: 0,
      versaoPrompt: 0,
    });
    expect(ctl!.prazoTurno).toBeGreaterThan(Date.now());
    expect(fila).toEqual([
      {
        tarefa: {
          conversaId: c.id,
          sessaoId: ctl!.sessaoId,
          seq: 1,
          imediata: false,
          falhas: 0,
        },
        atraso: undefined,
      },
    ]);
  });

  it.each([
    ['off', () => configurar({ ativo: false })],
    ['an account nobody turned on', () => configurar({ contas: {} })],
    ['the account off', () => configurar({}, 'desligada')],
    [
      'no conversas for the AI',
      () =>
        configurar({ contas: { [conta]: { modo: MODO_ATENDIMENTO_IA.sombra, percentual: 0 } } }),
    ],
    [
      'broken settings',
      () =>
        configAtendimentoIaCollection
          .docRef(db, {}, CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID)
          .update({ limites: 'x' }),
    ],
  ])('nothing starts with %s', async (_, preparar) => {
    await preparar();
    await chega('oi');
    const c = await conversaDaConta();
    expect(c.atendimentoIa ?? null).toBeNull();
    expect(await controle(c.id)).toBeNull();
    expect(fila).toEqual([]);
    // The message itself is there as always.
    expect(await mensagens(c.id)).toHaveLength(3);
  });

  it('never enters a conversa that began without it, until a person finishes it', async () => {
    await configurar({ ativo: false });
    const em = segundo() - 3_600_000;
    await chega('oi', { em });
    await configurar();
    await chega('tudo bem?', { em: em + 1_000 });
    const c = await conversaDaConta();
    expect(c.atendimentoIa ?? null).toBeNull();
    expect(fila).toEqual([]);

    await conversaCollection.merge(db, {}, c.id, {
      estadoConversa: ESTADO_CONVERSA.atendimentoFinalizado,
      iaPausadaEm: 1,
    });
    await chega('oi de novo');
    expect(await conversaDaConta()).toMatchObject({
      atendimentoIa: { status: 'ativa' },
      iaPausadaEm: null,
      estadoConversa: ESTADO_CONVERSA.naoRespondido,
    });
    expect(fila).toHaveLength(1);
  });

  it.each([
    ['a person wrote 29 minutes before', 29, {}, 'aguardandoHumano'],
    ['a person wrote 31 minutes before', 31, {}, 'ativa'],
    ['a template went out 71 hours before', 71 * 60, { whatsappTemplate: 't' }, 'aguardandoHumano'],
    ['a template went out 73 hours before', 73 * 60, { whatsappTemplate: 't' }, 'ativa'],
  ])('a reopened conversa where %s', async (_, minutos, extra, status) => {
    await configurar({ ativo: false });
    const agora = segundo();
    await chega('oi', { em: agora - 80 * 3_600_000 });
    const { id } = await conversaDaConta();
    await escreveOperador(id, 'até logo', agora - minutos * 60_000, extra);
    await conversaCollection.merge(db, {}, id, {
      estadoConversa: ESTADO_CONVERSA.atendimentoFinalizado,
    });
    await configurar();
    await chega('obrigado', { em: agora });
    const c = await conversaDaConta();
    expect(c.atendimentoIa).toMatchObject({
      status,
      motivo: status === 'ativa' ? null : 'atendenteRecente',
    });
    expect(fila).toHaveLength(status === 'ativa' ? 1 : 0);
  });

  it('a reopening with the AI off ends the old session for good', async () => {
    await chega('oi', { em: segundo() - 60_000 });
    const { id } = await conversaDaConta();
    await conversaCollection.merge(db, {}, id, {
      estadoConversa: ESTADO_CONVERSA.atendimentoFinalizado,
    });
    await configurar({ ativo: false });
    fila = [];
    await chega('oi de novo');
    expect((await conversaDaConta()).atendimentoIa).toBeNull();
    expect(fila).toEqual([]);
  });

  it('a redelivery counts nothing, and asks again only for a turn that never came', async () => {
    const id = await chega('oi');
    await chega('oi', { id });
    const c = await conversaDaConta();
    expect((await controle(c.id))!.seq).toBe(1);
    expect(fila).toHaveLength(2);
    fila.pop();
    await rodar([diz('Olá!')]);
    await chega('oi', { id });
    expect(fila).toEqual([]);
  });

  it('a queue that refuses does not lose the message', async () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => {});
    filaFora = true;
    await chega('oi');
    const { id } = await conversaDaConta();
    expect(await mensagens(id)).toHaveLength(3);
    // The deadline is set, so the sweep finds it.
    expect((await controle(id))!.prazoTurno).not.toBeNull();
    expect(erro).toHaveBeenCalled();
    erro.mockRestore();
  });

  it('"Trocar cliente" hands the session to a person', async () => {
    await chega('oi');
    const c = await conversaDaConta();
    const outro = randomUUID();
    await clienteCollection.set(db, {}, outro, { nome: 'Outra Pessoa' });
    await trocarClienteWhatsapp(
      db,
      c.id,
      { clienteAtualId: c.clienteOuterRef!.split('/').pop()!, novoClienteId: outro },
      'operador-1',
      Date.now(),
    );
    expect((await conversaDaConta()).atendimentoIa).toMatchObject({
      sessaoId: c.atendimentoIa!.sessaoId,
      status: 'aguardandoHumano',
      motivo: 'clienteTrocado',
    });
    expect((await rodar([])).desfecho).toEqual({ fim: 'nada', porque: 'sessaoParada' });
  });
});

describe('a turn', () => {
  it('quotes freight with the CEP of the chat, whichever message it came in', async () => {
    await intFreteCollection.set(db, {}, conta, {
      tipo: INTEGRACAO_FRETE.motoboy,
      nome: 'Motoboy',
      filialIntegracaoFreteOuterRef: 'documents/filial/f',
      ativo: true,
      dataCadastro: 1,
      faixaCep: [{ cepInicial: '01000000', cepFinal: '01999999', custo: 9, valor: 15, prazo: 1 }],
    });
    await produtoCollection.set(db, {}, conta, {
      nome: 'Camiseta',
      precos: { [`lista-${conta}`]: { valor: 59.9 } },
    });
    await configurar({ integracoesFrete: [conta] });
    await chega('meu cep é 01310-100', { em: segundo() - 1_000 });
    await chega('quanto fica o frete?');
    const { id } = await conversaDaConta();
    await rodar(
      [
        chama('cotar_frete', { cep: '01310-100', itens: [{ produtoId: conta, quantidade: 1 }] }),
        diz('Temos {{frete:f1}}.'),
      ],
      fila.at(-1)!.tarefa,
    );
    const [turno] = await turnos(id);
    expect(turno!.resposta).toContain(
      'Motoboy por R$\u00a015,00, prazo estimado de 1 dia útil após o envio.',
    );
  });

  it('answers with real products into the log, and changes nothing in the chat', async () => {
    const sku = `SKU-${conta.slice(0, 8)}`;
    await produtoCollection.set(db, {}, conta, {
      nome: 'Camiseta',
      sku,
      precos: { [`lista-${conta}`]: { valor: 59.9 } },
    });
    await chega(`tem o ${sku}? meu cpf é 529.982.247-25`);
    const antes = await conversaDaConta();
    const lista = await mensagens(antes.id);
    const gasto = await gastoHoje(db, Date.now());

    const { desfecho, pedidos } = await rodar([
      chama('buscar_produtos', { termo: sku }),
      diz(`Temos {{produto:${conta}}}.`),
    ]);
    expect(desfecho).toMatchObject({ fim: 'sombra' });
    const [turno] = await turnos(antes.id);
    expect(turno).toMatchObject({
      estado: 'sombra',
      modo: 'sombra',
      seq: 1,
      motivo: null,
      ferramentas: [{ nome: 'buscar_produtos', ok: true }],
      uso: { chamadas: 2, tokensEntrada: 2_000 },
    });
    expect(turno!.resposta).toContain('Camiseta por R$\u00a059,90.');
    // Not to Google, not to the log.
    expect(JSON.stringify(pedidos)).not.toContain('529.982.247-25');
    expect(turno!.entrada).toContain(sku);
    expect(turno!.entrada).not.toContain('529.982.247-25');

    expect(await conversaDaConta()).toEqual(antes);
    expect(await mensagens(antes.id)).toEqual(lista);
    expect(await controle(antes.id)).toMatchObject({
      seqAtendida: 1,
      turnos: 1,
      lease: null,
      prazoTurno: null,
    });
    // 2,000 in and 200 out on Flash-Lite.
    expect((await gastoHoje(db, Date.now())) - gasto).toBeCloseTo(0.0011, 6);
    expect(fila).toEqual([]);
  });

  it('several messages get one answer, asked for by the last', async () => {
    await chega('oi');
    await chega('tem camiseta?');
    const [um, dois] = fila.splice(0).map((f) => f.tarefa);
    expect((await rodar([], um)).desfecho).toEqual({ fim: 'nada', porque: 'digitando' });
    const { pedidos } = await rodar([diz('Vou ver.')], dois);
    expect(pedidos[0]!.mensagens).toEqual([
      { papel: 'usuario', texto: 'oi' },
      { papel: 'usuario', texto: 'tem camiseta?' },
    ]);
    expect((await rodar([], dois)).desfecho).toEqual({ fim: 'nada', porque: 'jaAtendida' });
  });

  it('the second message stored first does not hide the first', async () => {
    const em = segundo() - 60_000;
    await chega('tamanho M', { em });
    await chega('tem camiseta?', { em: em - 1_000 });
    const { id, atendimentoIa } = await conversaDaConta();
    expect(atendimentoIa!.iniciadoEm).toBe(em - 1_000);
    await rodar([diz('Vou ver.')], fila[1]!.tarefa);
    expect((await turnos(id))[0]!.entrada).toBe('tem camiseta?\ntamanho M');

    // Hours late is history, and no turn would read it.
    await chega('oi', { em: em - 11 * 60_000 });
    expect((await controle(id))!.seq).toBe(2);
    expect((await conversaDaConta()).atendimentoIa!.iniciadoEm).toBe(em - 1_000);
  });

  it('charges and shows the model that ran, not the one Google retired', async () => {
    await configurar({ modelo: 'gemini-3.5-flash' });
    await chega('oi');
    const gasto = await gastoHoje(db, Date.now());
    await rodar([diz('Olá!')], undefined, {
      modelo: async () => ({ modelo: 'gemini-3.5-flash-lite' }),
    });
    const [turno] = await turnos((await conversaDaConta()).id);
    expect(turno!.modelo).toBe('gemini-3.5-flash-lite');
    expect((await gastoHoje(db, Date.now())) - gasto).toBeCloseTo(0.00055, 6);
  });

  it('someone who never stops typing is answered after 30 seconds', async () => {
    await chega('oi');
    await chega('tem camiseta?');
    const { desfecho } = await rodar([diz('Vou ver.')], fila[0]!.tarefa, {
      relogio: () => Date.now() + 31_000,
    });
    expect(desfecho).toMatchObject({ fim: 'sombra' });
  });

  it('a message in the middle runs it once more, and then it stands', async () => {
    await chega('oi');
    const chegaNoMeio = (texto: string) => async () => {
      await chega(texto);
      return diz('Resposta.');
    };
    const primeira = await rodar([chegaNoMeio('tem calça?')]);
    expect(primeira.desfecho).toMatchObject({ fim: 'descartado', motivo: 'mensagemNova' });
    // The new message's own task finds the turn done or running, and the rerun does the work.
    const seguinte = fila.find((f) => f.tarefa.imediata)!;
    expect(seguinte).toMatchObject({ tarefa: { seq: 2 }, atraso: 0 });
    fila = [];
    const segunda = await rodar([chegaNoMeio('preta')], seguinte.tarefa);
    expect(segunda.desfecho).toMatchObject({ fim: 'sombra' });
    const { id } = await conversaDaConta();
    expect(await controle(id)).toMatchObject({ seq: 3, seqAtendida: 2, lease: null });
    expect((await controle(id))!.prazoTurno).not.toBeNull();
    // One from the message, one from the turn. Whichever comes first does it.
    expect(fila.map((f) => f.tarefa)).toEqual([
      expect.objectContaining({ seq: 3, imediata: false }),
      expect.objectContaining({ seq: 3, imediata: false }),
    ]);
    expect((await rodar([diz('Preta.')])).desfecho).toMatchObject({ fim: 'sombra' });
    expect((await rodar([])).desfecho).toEqual({ fim: 'nada', porque: 'jaAtendida' });
  });

  it('two tasks at once make one turn', async () => {
    await chega('oi');
    const [{ tarefa }] = fila as [{ tarefa: TarefaTurnoIa }];
    const fins = await Promise.all([rodar([diz('Olá!')], tarefa), rodar([diz('Olá!')], tarefa)]);
    expect(fins.map((f) => f.desfecho.fim).sort()).toEqual(['nada', 'sombra']);
    expect(await turnos((await conversaDaConta()).id)).toHaveLength(1);
  });

  it.each([
    ['the switch went off', () => configurar({ ativo: false }), 'desligada'],
    [
      'a person finished the conversa',
      async () =>
        conversaCollection.merge(db, {}, (await conversaDaConta()).id, {
          estadoConversa: ESTADO_CONVERSA.atendimentoFinalizado,
        }),
      'conversaFechada',
    ],
  ])('an answer is thrown away when %s meanwhile', async (_, mudar, motivo) => {
    await chega('oi');
    const { desfecho } = await rodar([
      async () => {
        await mudar();
        return diz('Olá!');
      },
    ]);
    expect(desfecho).toMatchObject({ fim: 'descartado', motivo });
    // Nothing is left for the sweep.
    expect((await controle((await conversaDaConta()).id))!.prazoTurno).toBeNull();
  });

  it('a person who asked for a person gets one, and the AI stops', async () => {
    await chega('quero falar com um atendente');
    expect((await rodar([])).desfecho).toMatchObject({ fim: 'transferido', motivo: 'pediuPessoa' });
    expect((await conversaDaConta()).atendimentoIa).toMatchObject({
      status: 'aguardandoHumano',
      motivo: 'pediuPessoa',
    });
    await chega('alô?');
    expect(fila).toEqual([]);
  });

  it.each([
    ['turnosPorSessao', 'turnos por atendimento'],
    ['turnosPorHora', 'turnos por hora'],
    ['turnosPorDia', 'turnos por dia'],
  ])('past %s a person takes over, without a model call', async (limite, detalhe) => {
    await configurar({ limites: { gastoDiarioUsd: 1_000, [limite]: 1 } });
    await chega('oi');
    await rodar([diz('Olá!')]);
    await chega('tem camiseta?');
    expect((await rodar([])).desfecho).toMatchObject({
      fim: 'transferido',
      motivo: 'limiteAtingido',
    });
    const { id } = await conversaDaConta();
    expect((await turnos(id))[1]).toMatchObject({ estado: 'transferido', detalhe });
  });

  it('past the spending of the day too', async () => {
    await configurar({ limites: { gastoDiarioUsd: 0 } });
    await chega('oi');
    await rodar([]);
    expect((await turnos((await conversaDaConta()).id))[0]).toMatchObject({
      motivo: 'limiteAtingido',
      detalhe: 'gasto do dia',
    });
  });

  it('a provider that fails twice calls a person', async () => {
    const cai = () => Promise.reject(new VertexApiError({ message: 'x', status: 503 }));
    await chega('oi');
    expect((await rodar([cai])).desfecho).toMatchObject({ fim: 'erro' });
    expect(fila).toMatchObject([{ tarefa: { imediata: true, falhas: 1 }, atraso: 20 }]);
    expect((await conversaDaConta()).atendimentoIa!.status).toBe('ativa');
    expect((await rodar([cai])).desfecho).toMatchObject({ fim: 'erro', motivo: 'falhaTecnica' });
    expect((await conversaDaConta()).atendimentoIa).toMatchObject({
      status: 'aguardandoHumano',
      motivo: 'falhaTecnica',
    });
  });

  it('a request Google refuses is not tried again', async () => {
    await chega('oi');
    await rodar([() => Promise.reject(new VertexApiError({ message: 'x', status: 400 }))]);
    expect(fila).toEqual([]);
    expect((await conversaDaConta()).atendimentoIa!.status).toBe('aguardandoHumano');
  });

  it('a bug leaves the lease, and the retry closes the dead turn', async () => {
    await chega('oi');
    const { tarefa } = fila.shift()!;
    await expect(rodar([() => Promise.reject(new Error('bug'))], tarefa)).rejects.toThrow('bug');
    expect((await rodar([], tarefa)).desfecho).toEqual({ fim: 'nada', porque: 'emAndamento' });
    await rodar([diz('Olá!')], tarefa, { relogio: () => Date.now() + LEASE_TURNO_MS + 1 });
    expect((await turnos((await conversaDaConta()).id)).map((t) => [t.estado, t.detalhe])).toEqual([
      ['erro', 'interrompido'],
      ['sombra', null],
    ]);
  });
});

describe('an audio', () => {
  const OGG = (segundos: number) => {
    const pagina = Buffer.alloc(27);
    pagina.write('OggS');
    pagina.writeBigInt64LE(BigInt(segundos * 48_000), 6);
    return pagina;
  };
  /** As the webhook leaves it, but without downloading from Meta. */
  async function chegaAudio(contentType = 'audio/ogg; codecs=opus') {
    await chega('oi');
    const { id: conversaId, clienteOuterRef } = await conversaDaConta();
    const arquivo = `wa_${conta}`;
    await arquivoCollection.set(db, {}, arquivo, {
      filetype: 'audio',
      filepath: `whatsapp/${conta}`,
      filename: 'm1',
      contentType,
    });
    const mensagemId = `audio-${conta}`;
    await mensagemCollection.set(db, { conversaId }, mensagemId, {
      tipo: 'a',
      clienteMensagemOuterRef: clienteOuterRef,
      audio: { audio: `documents/arquivos/${arquivo}` },
      timestamp: segundo() + 1_000,
    });
    const transcrita = async () =>
      (await mensagemCollection.docRef(db, { conversaId }, mensagemId).get()).get('transcription');
    return { conversaId, transcrita };
  }

  it('is transcribed once, masked, and then read as text', async () => {
    const { transcrita } = await chegaAudio();
    const caminhos: string[] = [];
    const baixar = async (caminho: string) => {
      caminhos.push(caminho);
      return OGG(12);
    };
    const { pedidos } = await rodar(
      [diz('quero uma camiseta, meu cpf é 529.982.247-25'), diz('Vou ver.')],
      undefined,
      { baixar },
    );
    expect(caminhos).toEqual([`whatsapp/${conta}/m1`]);
    expect(pedidos[0]).toMatchObject({
      mensagens: [{ midias: [{ mimeType: 'audio/ogg' }] }],
      ferramentas: [],
    });
    expect(pedidos[1]!.mensagens.at(-1)).toMatchObject({
      texto: expect.stringContaining('quero uma camiseta') as string,
    });
    expect(await transcrita()).toContain('quero uma camiseta');
    expect(await transcrita()).not.toContain('529');

    // The next turn does not pay for it again.
    await chega('e aí?', { em: segundo() + 2_000 });
    await rodar([diz('Já vejo.')], undefined, { baixar });
    expect(caminhos).toHaveLength(1);
  });

  it.each([
    ['another format', 'audio/amr', 0],
    ['no speech', 'audio/ogg', 1],
  ])('with %s, the AI is told it could not hear', async (_, tipo, chamadas) => {
    const { transcrita } = await chegaAudio(tipo);
    const { pedidos } = await rodar(
      [...(chamadas ? [diz('[sem fala]')] : []), diz('Pode escrever?')],
      undefined,
      { baixar: async () => OGG(3) },
    );
    expect(pedidos.at(-1)!.mensagens.at(-1)).toMatchObject({ texto: '[áudio não transcrito]' });
    expect(await transcrita()).toBeNull();

    // Heard once. The next turn neither pays nor counts the seconds again.
    await chega('e aí?', { em: segundo() + 2_000 });
    const baixar = vi.fn();
    const outra = await rodar([diz('Pode escrever?')], undefined, { baixar });
    expect(outra.pedidos).toHaveLength(1);
    expect(baixar).not.toHaveBeenCalled();
  });

  it('past the seconds of the day a person takes over', async () => {
    await configurar({ limites: { gastoDiarioUsd: 1_000, segundosAudioPorDia: 11 } });
    await chegaAudio();
    const { desfecho } = await rodar([], undefined, { baixar: async () => OGG(12) });
    expect(desfecho).toMatchObject({ fim: 'transferido', motivo: 'limiteAtingido' });
  });
});

describe('the sweep', () => {
  const tarde = () => Date.now() + PRAZO_TURNO_MS + 1_000;

  it('calls a person for a turn that never came, and only once it is late', async () => {
    await chega('oi');
    await varrerTurnosIa(db, Date.now());
    expect((await conversaDaConta()).atendimentoIa!.status).toBe('ativa');
    expect((await varrerTurnosIa(db, tarde())).erros).toEqual([]);
    const c = await conversaDaConta();
    expect(c.atendimentoIa).toMatchObject({ status: 'aguardandoHumano', motivo: 'falhaTecnica' });
    expect((await controle(c.id))!.prazoTurno).toBeNull();
    // The task that shows up later finds nothing to do.
    expect((await rodar([])).desfecho).toEqual({ fim: 'nada', porque: 'sessaoParada' });
  });

  it('leaves a turn that is running, an answered one, and an account that is off', async () => {
    await chega('oi');
    const { id } = await conversaDaConta();
    await controleIaCollection.merge(db, { conversaId: id }, 'atual', {
      lease: { id: 'x', ate: tarde() + 60_000 },
    });
    await varrerTurnosIa(db, tarde());
    expect((await conversaDaConta()).atendimentoIa!.status).toBe('ativa');

    await controleIaCollection.merge(db, { conversaId: id }, 'atual', { lease: null });
    await configurar({ ativo: false });
    await varrerTurnosIa(db, tarde());
    expect((await conversaDaConta()).atendimentoIa!.status).toBe('ativa');
    expect((await controle(id))!.prazoTurno).toBeNull();

    await configurar();
    await chega('tem camiseta?');
    await rodar([diz('Vou ver.')], fila.at(-1)!.tarefa);
    await varrerTurnosIa(db, tarde());
    expect((await conversaDaConta()).atendimentoIa!.status).toBe('ativa');
  });
});

it('the review list pairs the answer with what a person wrote next, and only that', async () => {
  const em = segundo() - 60_000;
  await chega('tem camiseta?', { em });
  const { id } = await conversaDaConta();
  await escreveOperador(id, 'bom dia', em - 1_000);
  await rodar([diz('Vou ver.')]);
  await chega('é pra hoje', { em: em + 1_000 });
  await escreveOperador(id, 'temos sim', em + 2_000);
  await escreveOperador(id, 'qual tamanho?', em + 3_000);
  await escreveOperador(id, 'falhou', em + 3_500, { estadoEnvio: ESTADO_ENVIO.erro });
  await chega('M', { em: em + 4_000 });
  await escreveOperador(id, 'ok', em + 5_000);

  const { itens } = await lerRevisao(db, null);
  const item = itens.find((i) => i.conversaId === id)!;
  expect(item).toMatchObject({
    nome: 'Maria Souza',
    entrada: 'tem camiseta?',
    estado: 'sombra',
    respostaDaPessoa: ['temos sim', 'qual tamanho?'],
  });
  expect(item.resposta).toContain('Vou ver.');
  // The next page starts after the last one seen.
  const depois = await lerRevisao(db, item.criadoEm);
  expect(depois.itens.every((i) => i.criadoEm < item.criadoEm)).toBe(true);
});

it('the review list ends with the attendance, and leaves out turns that read nothing', async () => {
  const em = segundo() - 60_000;
  await chega('obrigado!', { em });
  await rodar([diz('De nada!')]);
  const { id } = await conversaDaConta();
  await conversaCollection.merge(db, {}, id, {
    estadoConversa: ESTADO_CONVERSA.atendimentoFinalizado,
  });
  await chega('tem camiseta preta?', { em: em + 10_000 });
  await rodar([diz('Vou ver.')]);
  await escreveOperador(id, 'temos', em + 20_000);
  await configurar({ limites: { gastoDiarioUsd: 0 } });
  await chega('e azul?', { em: em + 30_000 });
  await rodar([]);

  const { itens } = await lerRevisao(db, null);
  expect(
    itens.filter((i) => i.conversaId === id).map((i) => [i.entrada, i.respostaDaPessoa]),
  ).toEqual([
    ['tem camiseta preta?', ['temos']],
    ['obrigado!', []],
  ]);
});

it('the counters expire, and are nobody else’s', async () => {
  await chega('oi');
  await rodar([diz('Olá!')]);
  const { id } = await conversaDaConta();
  const { docs } = await limiteIaCollection.ref(db, {}).get();
  const meus = docs.filter((d) => d.id.includes(id));
  expect(meus.map((d) => d.get('used') as number)).toEqual([1, 1]);
  for (const d of docs) expect(d.get('expiraEm').toMillis()).toBeGreaterThan(Date.now());
});

describe('suggestion mode', () => {
  beforeEach(() => configurar({}, MODO_ATENDIMENTO_IA.sugestao));

  /** A customer message answered by the AI: the chat with one suggestion open. */
  async function sugerida(texto = 'tem camiseta?') {
    await chega(texto);
    await rodar([diz('Temos sim!')]);
    const { id } = await conversaDaConta();
    const { sugestaoId } = (await controle(id))!;
    return { id, turnoId: sugestaoId! };
  }
  const entrar = (id: string, uid = 'operador-1') =>
    conversaCollection.merge(db, {}, id, {
      usuarios: [uid],
      estadoConversa: ESTADO_CONVERSA.emResposta,
    });
  const enviar = (
    { id, turnoId }: { id: string; turnoId: string },
    extra: { texto?: string; comImagem?: boolean; mesmoAssim?: boolean } = {},
  ) =>
    responderSugestaoIa(db, 'operador-1', {
      acao: 'enviar',
      conversaId: id,
      turnoId,
      texto: 'Temos sim!',
      comImagem: false,
      mesmoAssim: false,
      ...extra,
    });
  const enviadas = async (id: string) =>
    (await mensagemCollection.ref(db, { conversaId: id }).where('user_id', '!=', null).get()).docs
      .map((d) => mensagemCollection.parseRead(d.data()))
      .filter((m) => m.sugestaoIa);
  /** What the claim of `dispatchOutbound` does with a message a person typed. */
  const saiMensagemDePessoa = (
    conversaId: string,
    {
      escritaEm = Date.now(),
      ...extra
    }: { escritaEm?: number | null } & Record<string, unknown> = {},
  ) =>
    db.runTransaction(async (tx) => {
      const conversa = conversaCollection.parseRead(
        (await tx.get(conversaCollection.docRef(db, {}, conversaId))).data(),
      );
      const encerrar = await prepararRespostaDePessoa(tx, db, {
        conversaId,
        conversa,
        escritaEm,
        mensagem: mensagemCollection.parse({
          user_id: 'operador-1',
          conteudo: 'Oi',
          timestamp: Date.now(),
          ...extra,
        }),
      });
      encerrar?.();
      return encerrar !== null;
    });

  it('leaves the answer for a person, and sends nothing', async () => {
    await chega('tem camiseta?');
    const antes = await conversaDaConta();
    const lista = await mensagens(antes.id);
    const { pedidos } = await rodar([diz('Temos sim!')]);
    const [turno] = await turnos(antes.id);
    // Without the presentation: it leaves as a message of the person who sends it.
    expect(turno).toMatchObject({ estado: 'sugerido', modo: 'sugestao', resposta: 'Temos sim!' });
    expect(pedidos[0]!.instrucao).toContain('Uma pessoa da loja vai ler');
    // The person who sends it does see the photo, and is a person.
    expect(pedidos[0]!.instrucao).not.toMatch(/nunca diz ser uma pessoa|Diga isso e peça/);
    expect(await mensagens(antes.id)).toEqual(lista);
    const depois = await conversaDaConta();
    expect(depois.atendimentoIa).toEqual({
      ...antes.atendimentoIa,
      aguardandoPessoaDesde: expect.any(Number),
    });
    expect(depois).toEqual({ ...antes, atendimentoIa: depois.atendimentoIa });
  });

  it('a newer answer replaces it, and the wait counts from the first', async () => {
    const { id, turnoId } = await sugerida();
    const desde = (await conversaDaConta()).atendimentoIa!.aguardandoPessoaDesde;
    await chega('e calça?');
    await rodar([diz('Também.')]);
    expect(await turnos(id)).toMatchObject([
      { estado: 'descartado', detalhe: 'mensagemNova' },
      { estado: 'sugerido', resposta: 'Também.' },
    ]);
    expect((await controle(id))!.sugestaoId).not.toBe(turnoId);
    expect((await conversaDaConta()).atendimentoIa!.aguardandoPessoaDesde).toBe(desde);
    await entrar(id);
    await expect(enviar({ id, turnoId })).rejects.toThrow('já foi respondida');
  });

  it('a suggestion that expired does not stop the next turn', async () => {
    const { id, turnoId } = await sugerida();
    await turnoIaCollection.docRef(db, { conversaId: id }, turnoId).delete();
    await chega('e calça?');
    expect((await rodar([diz('Também.')])).desfecho).toMatchObject({ fim: 'sugerido' });
  });

  it('a person sends it as theirs, once', async () => {
    const s = await sugerida();
    await expect(enviar(s)).rejects.toThrow('Entre na conversa');
    await entrar(s.id, 'outra-pessoa');
    await expect(enviar(s)).rejects.toThrow('Entre na conversa');
    await entrar(s.id);
    const fins = await Promise.allSettled([enviar(s), enviar(s)]);
    expect(fins.map((f) => f.status).sort()).toEqual(['fulfilled', 'rejected']);
    const [mensagem, ...resto] = await enviadas(s.id);
    expect(resto).toEqual([]);
    expect(mensagem).toMatchObject({
      tipo: 'c',
      estadoEnvio: ESTADO_ENVIO.salva,
      conteudo: 'Temos sim!',
      user_id: 'operador-1',
      usarioMensagemOuterRef: 'documents/usuarios/operador-1',
      whatsappIntegracaoId: conta,
      sugestaoIa: { turnoId: s.turnoId, editada: false },
    });
    expect(mensagem!.autorIa ?? null).toBeNull();
    expect(mensagem!.whatsappDestino).toEqual((await conversaDaConta()).whatsappDestino);
    expect((await turnos(s.id))[0]!.estado).toBe('publicado');
    expect((await controle(s.id))!.sugestaoId).toBeNull();
    expect((await conversaDaConta()).atendimentoIa!.aguardandoPessoaDesde).toBeNull();
    // Leaving for WhatsApp closes nothing more: there may be a newer suggestion by then.
    expect(await saiMensagemDePessoa(s.id, { sugestaoIa: mensagem!.sugestaoIa })).toBe(false);
    // The next turn knows what was said, and it is not the first any more.
    await chega('e calça?');
    const { pedidos } = await rodar([diz('Também.')]);
    expect(pedidos[0]!.mensagens.at(-2)).toEqual({ papel: 'modelo', texto: 'Temos sim!' });
  });

  it('says that the customer wrote again, and sends anyway only when told', async () => {
    const s = await sugerida();
    await entrar(s.id);
    await chega('esquece, quero calça');
    await expect(enviar(s)).rejects.toMatchObject({ code: CODIGO_SUGESTAO_MENSAGEM_NOVA });
    expect(await enviadas(s.id)).toEqual([]);
    await enviar(s, { mesmoAssim: true, texto: 'Temos sim! E calça também.' });
    expect((await enviadas(s.id))[0]!.sugestaoIa!.editada).toBe(true);
    // The newer message still has its turn, and the customer still waits.
    expect((await controle(s.id))!.prazoTurno).not.toBeNull();
    expect((await conversaDaConta()).atendimentoIa!.aguardandoPessoaDesde).not.toBeNull();
    const { desfecho, pedidos } = await rodar([diz('Temos calça.')]);
    expect(desfecho).toMatchObject({ fim: 'sugerido' });
    // What was sent answered the first message, and only the second still needs an answer.
    expect(pedidos[0]!.mensagens).toEqual([
      { papel: 'usuario', texto: 'tem camiseta?' },
      { papel: 'modelo', texto: 'Temos sim! E calça também.' },
      { papel: 'usuario', texto: 'esquece, quero calça' },
    ]);
    expect(pedidos[0]!.instrucao).not.toContain('É a primeira mensagem ao cliente');
    expect((await turnos(s.id)).at(-1)!.entrada).toBe('esquece, quero calça');
  });

  it('sent anyway with the AI turned off since, nobody waits any more', async () => {
    const s = await sugerida();
    await entrar(s.id);
    await configurar({ ativo: false });
    await chega('e calça?');
    expect((await rodar([])).desfecho).toMatchObject({ fim: 'nada' });
    await enviar(s, { mesmoAssim: true });
    expect((await conversaDaConta()).atendimentoIa!.aguardandoPessoaDesde).toBeNull();
  });

  it('lowered to shadow, an open session calls nobody any more', async () => {
    await chega('oi');
    await configurar();
    await chega('quero falar com um atendente');
    fila.shift();
    expect((await rodar([])).desfecho).toMatchObject({ fim: 'transferido' });
    expect((await conversaDaConta()).atendimentoIa).toMatchObject({
      status: 'aguardandoHumano',
      aguardandoPessoaDesde: null,
    });
  });

  it('lowered to shadow, whoever already waited still does', async () => {
    await sugerida();
    const desde = (await conversaDaConta()).atendimentoIa!.aguardandoPessoaDesde;
    await configurar();
    await chega('quero falar com um atendente');
    await rodar([]);
    expect((await conversaDaConta()).atendimentoIa).toMatchObject({
      status: 'aguardandoHumano',
      aguardandoPessoaDesde: desde,
    });
  });

  it.each([
    ['a template of days ago', 71 * 60, { whatsappTemplate: 't' }, true],
    ['a person of minutes ago', 5, {}, false],
    ['a template of minutes ago', 5, { whatsappTemplate: 't' }, false],
  ])('a chat reopened after %s', async (_, minutos, extra, espera) => {
    await configurar({ ativo: false });
    const agora = segundo();
    await chega('oi', { em: agora - 80 * 3_600_000 });
    const { id } = await conversaDaConta();
    await escreveOperador(id, 'até logo', agora - minutos * 60_000, extra);
    await conversaCollection.merge(db, {}, id, {
      estadoConversa: ESTADO_CONVERSA.atendimentoFinalizado,
    });
    await configurar({}, MODO_ATENDIMENTO_IA.sugestao);
    await chega('quero sim', { em: agora });
    const { atendimentoIa } = await conversaDaConta();
    expect(atendimentoIa!.motivo).toBe('atendenteRecente');
    expect(atendimentoIa!.aguardandoPessoaDesde !== null).toBe(espera);
  });

  it('sends the picture with the text as its caption', async () => {
    const s = await sugerida();
    await entrar(s.id);
    await turnoIaCollection.merge(db, { conversaId: s.id }, s.turnoId, { imagemArquivoId: conta });
    await expect(enviar(s, { comImagem: true })).rejects.toThrow('A foto não existe mais');
    const arquivo = arquivoCollection.docRef(db, {}, conta);
    await arquivo.set({ markedForDeletionAt: Date.now() } as never);
    await expect(enviar(s, { comImagem: true })).rejects.toThrow('A foto não existe mais');
    await arquivo.set({ markedForDeletionAt: null } as never);
    await expect(enviar(s, { comImagem: true, texto: 'a'.repeat(1_025) })).rejects.toThrow('1024');
    await enviar(s, { comImagem: true });
    expect((await enviadas(s.id))[0]).toMatchObject({
      image: { image: `documents/arquivos/${conta}`, caption: 'Temos sim!' },
      anexoStorage: `documents/arquivos/${conta}`,
      sugestaoIa: { editada: false },
    });
  });

  it('a picture left out is an edit, and a long text goes without it', async () => {
    const s = await sugerida();
    await entrar(s.id);
    await turnoIaCollection.merge(db, { conversaId: s.id }, s.turnoId, { imagemArquivoId: conta });
    await enviar(s);
    const [mensagem] = await enviadas(s.id);
    expect(mensagem!.sugestaoIa!.editada).toBe(true);
    expect(mensagem!.image ?? null).toBeNull();
  });

  it('does not send after the 24 hours of WhatsApp', async () => {
    const s = await sugerida();
    await entrar(s.id);
    await expect(
      responderSugestaoIa(
        db,
        'operador-1',
        {
          acao: 'enviar',
          conversaId: s.id,
          turnoId: s.turnoId,
          texto: 'Oi',
          comImagem: false,
          mesmoAssim: false,
        },
        Date.now() + 24 * 3_600_000,
      ),
    ).rejects.toThrow('janela de 24 horas');
  });

  it('discarded, the customer still waits for a person', async () => {
    const { id, turnoId } = await sugerida();
    await responderSugestaoIa(db, 'operador-1', { acao: 'descartar', conversaId: id, turnoId });
    expect((await turnos(id))[0]).toMatchObject({ estado: 'recusado', detalhe: 'descartada' });
    expect((await controle(id))!.sugestaoId).toBeNull();
    expect((await conversaDaConta()).atendimentoIa!.aguardandoPessoaDesde).not.toBeNull();
  });

  it('a message a person typed ends the suggestion and the wait', async () => {
    const { id } = await sugerida();
    expect(await saiMensagemDePessoa(id)).toBe(true);
    expect((await turnos(id))[0]).toMatchObject({ estado: 'recusado', detalhe: 'respondida' });
    expect(await controle(id)).toMatchObject({ sugestaoId: null, prazoTurno: null });
    expect((await conversaDaConta()).atendimentoIa!.aguardandoPessoaDesde).toBeNull();
  });

  it('and the turn that is running, which finds nothing to do', async () => {
    await chega('tem camiseta?');
    const { id } = await conversaDaConta();
    const { desfecho } = await rodar([
      async () => {
        await saiMensagemDePessoa(id);
        return diz('Temos sim!');
      },
    ]);
    expect(desfecho).toMatchObject({ fim: 'descartado', motivo: 'semLease' });
    expect(await controle(id)).toMatchObject({ seqAtendida: 1, sugestaoId: null });
    expect((await conversaDaConta()).atendimentoIa!.aguardandoPessoaDesde).toBeNull();
  });

  it.each<[string, () => Promise<Record<string, unknown>>]>([
    ['a message was stored after it', async () => ({ escritaEm: Date.now() - 60_000 })],
    ['it is not from a person', async () => ({ user_id: null })],
  ])('a message closes nothing when %s', async (_, extra) => {
    const { id, turnoId } = await sugerida();
    expect(await saiMensagemDePessoa(id, await extra())).toBe(false);
    expect((await controle(id))!.sugestaoId).toBe(turnoId);
  });

  it('a reaction is no new message, however late it was sent', async () => {
    const { id } = await sugerida();
    const escritaEm = Date.now();
    await conversaCollection.docRef(db, {}, id).update({
      'whatsappDestino.ultimaMensagemEm': escritaEm + 5_000,
    } as never);
    expect(await saiMensagemDePessoa(id, { escritaEm })).toBe(true);
  });

  it('nor in shadow mode, where the answer is wanted for comparing', async () => {
    await configurar();
    await chega('oi');
    const { id } = await conversaDaConta();
    expect(await saiMensagemDePessoa(id)).toBe(false);
    expect((await rodar([diz('Olá!')])).desfecho).toMatchObject({ fim: 'sombra' });
    expect((await conversaDaConta()).atendimentoIa!.aguardandoPessoaDesde).toBeNull();
  });

  it('"Trocar cliente" ends the suggestion, which may state the other person’s data', async () => {
    const s = await sugerida();
    await entrar(s.id);
    const outro = randomUUID();
    await clienteCollection.set(db, {}, outro, { nome: 'Ana', telefone: telefone.slice(2) });
    await trocarClienteWhatsapp(
      db,
      s.id,
      {
        clienteAtualId: (await conversaDaConta()).clienteOuterRef!.split('/').pop()!,
        novoClienteId: outro,
      },
      'operador-1',
    );
    await expect(enviar(s)).rejects.toThrow('já foi respondida');
    expect((await conversaDaConta()).atendimentoIa!.aguardandoPessoaDesde).not.toBeNull();
  });

  it.each([
    ['nobody waits when everything was answered', false],
    ['and somebody does with a turn still running', true],
  ])('"Trocar cliente": %s', async (_, pendente) => {
    const { id } = await sugerida();
    await saiMensagemDePessoa(id);
    if (pendente) await chega('e calça?');
    const outro = randomUUID();
    await clienteCollection.set(db, {}, outro, { nome: 'Ana', telefone: telefone.slice(2) });
    const clienteAtualId = (await conversaDaConta()).clienteOuterRef!.split('/').pop()!;
    await trocarClienteWhatsapp(db, id, { clienteAtualId, novoClienteId: outro }, 'operador-1');
    const { atendimentoIa } = await conversaDaConta();
    expect(atendimentoIa!.status).toBe('aguardandoHumano');
    expect(atendimentoIa!.aguardandoPessoaDesde !== null).toBe(pendente);
  });

  describe('the bell', () => {
    const avisos = async (id: string) =>
      (await avisoCollection.ref(db, {}).where('params.conversa', '==', id).get()).docs.map((d) =>
        avisoCollection.parseRead(d.data()),
      );
    const daqui = (minutos: number) => Date.now() + minutos * 60_000;

    it('rings once, after the minutes of the settings, and stops when a person enters', async () => {
      await configurar({ limites: { minutosParaAviso: 7 } }, MODO_ATENDIMENTO_IA.sugestao);
      const { id } = await sugerida();
      await avisarEsperaIa(db, daqui(6));
      expect(await avisos(id)).toEqual([]);
      await avisarEsperaIa(db, daqui(8));
      await avisarEsperaIa(db, daqui(13));
      const [aviso, ...resto] = await avisos(id);
      expect(resto).toEqual([]);
      expect(aviso).toMatchObject({
        tipo: TIPO_AVISO.atendimentoIaAguardando,
        ocorrencias: 1,
        resolvidoEm: null,
        params: { conversa: id, motivo: 'sugestao' },
        urlInterna: { rota: `/chat/${id}` },
      });
      // A public place for a name or a number to leak into.
      expect(JSON.stringify(aviso)).not.toMatch(new RegExp(`Maria|${telefone}`));
      await entrar(id);
      await avisarEsperaIa(db, daqui(18));
      expect((await avisos(id))[0]!.resolvidoEm).not.toBeNull();
    });

    it('rings for a hand-over too, also with the AI turned off since', async () => {
      await chega('quero falar com um atendente');
      await rodar([]);
      const { id } = await conversaDaConta();
      await configurar({ ativo: false }, MODO_ATENDIMENTO_IA.sugestao);
      await avisarEsperaIa(db, daqui(11));
      expect((await avisos(id))[0]!.params).toEqual({ conversa: id, motivo: 'pediuPessoa' });
      await saiMensagemDePessoa(id);
      await avisarEsperaIa(db, daqui(16));
      expect((await avisos(id))[0]!.resolvidoEm).not.toBeNull();
    });

    it('rings again for a customer who was answered and waits once more', async () => {
      const { id } = await sugerida();
      await avisarEsperaIa(db, daqui(11));
      const [antes] = await avisos(id);
      // Answered, and asked something new, all between two runs.
      const sessao = (await conversaDaConta()).atendimentoIa!;
      await conversaCollection.merge(db, {}, id, {
        atendimentoIa: { ...sessao, aguardandoPessoaDesde: daqui(12) },
      });
      await avisarEsperaIa(db, daqui(16));
      expect((await avisos(id))[0]!.resolvidoEm).not.toBeNull();
      await avisarEsperaIa(db, daqui(23));
      const [depois, ...resto] = await avisos(id);
      expect(resto).toEqual([]);
      expect(depois).toMatchObject({ resolvidoEm: null, ocorrencias: 2 });
      expect(depois!.criadoEm).toBeGreaterThan(antes!.criadoEm);
    });

    it('still rings for a new customer behind hundreds of old waits', async () => {
      const { id } = await sugerida();
      const { id: _, ...modelo } = await conversaDaConta();
      const lote = db.batch();
      const antigas = Array.from({ length: 205 }, () => randomUUID());
      for (const [i, outra] of antigas.entries())
        lote.set(
          conversaCollection.docRef(db, {}, outra),
          conversaCollection.parse({
            ...modelo,
            integracaoOuterRef: null,
            atendimentoIa: {
              ...modelo.atendimentoIa,
              aguardandoPessoaDesde: Date.now() - 86_400_000 + i,
            },
          }),
        );
      await lote.commit();
      // The first run spends itself on the old ones, the second finds them already told.
      expect((await avisarEsperaIa(db, daqui(11))).criados).toBe(200);
      await avisarEsperaIa(db, daqui(16));
      expect(await avisos(id)).toHaveLength(1);
      const fim = db.batch();
      for (const outra of antigas) fim.delete(conversaCollection.docRef(db, {}, outra));
      await fim.commit();
      expect((await avisarEsperaIa(db, daqui(21))).resolvidos).toBeGreaterThanOrEqual(205);
    });

    it('never rings for shadow mode', async () => {
      await configurar();
      await chega('quero falar com um atendente');
      await rodar([]);
      await avisarEsperaIa(db, daqui(60));
      expect(await avisos((await conversaDaConta()).id)).toEqual([]);
    });
  });
});
