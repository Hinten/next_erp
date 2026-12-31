/**
 * One turn of the attendant: from what the customer wrote to a text that may be sent, or
 * to a person. The Testar tab and the live queue both run this, so a test shows what a
 * customer would get.
 *
 * It decides and writes nothing on the conversa: that is for the caller.
 */
import {
  executarAgente,
  ferramentaIa,
  FerramentaRecusouError,
  novoRegistroAgente,
  type ConversarFn,
  type FerramentaIa,
  type MensagemAgente,
  type UsoDeFerramenta,
} from '@delfrance/ai/admin';
import {
  RecusaAtendenteError,
  type FerramentaAtendente,
  type MemoriaDoTurno,
} from '@delfrance/data/admin/atendimento-ia';
import {
  MAX_LEGENDA_WHATSAPP,
  MAX_TEXTO_WHATSAPP,
  MOTIVO_TRANSFERENCIA_IA,
  type ConfigAtendimentoIa,
  type MensagemDeTurnoIa,
  type MotivoTransferenciaIa,
  type PromptAtendimentoIa,
  type RespostaRecusadaIa,
  type ResumoSessaoIa,
} from '@delfrance/schemas';
import {
  CATEGORIAS_DADO_PESSOAL,
  mascararDadosPessoais,
  type CategoriaDadoPessoal,
} from '@delfrance/schemas/mascara';
import { conferirResposta, novasFontes, textosDe, type FontesDoTurno } from './conferencia';
import { comApresentacao, montarInstrucao } from './instrucao';
import {
  lerTransferencia,
  motivoPelaMensagem,
  TRANSFERIR,
  transferirParaHumano,
} from './transferencia';

/** What it has to work with. The model never sees the rest: CPF, e-mail, card, password… */
const VISIVEL: readonly CategoriaDadoPessoal[] = [
  'link',
  'data',
  'endereco',
  'cep',
  'telefone',
  'rastreio',
  'pedido',
  'numero',
  'usuario',
  'campo',
  'nome',
];
const ESCONDER = CATEGORIAS_DADO_PESSOAL.filter((c) => !VISIVEL.includes(c));
export const mascararParaOModelo = (texto: string) =>
  mascararDadosPessoais(texto, { categorias: ESCONDER }).texto;

/** What the model is sent of a long conversation. */
const MAX_MENSAGENS = 30;
/** One second try. A model that fails twice needs a person. */
const MAX_TENTATIVAS = 2;
/** Kept by the caller, so a turn that throws halfway still has its cost and its reason. */
export interface RegistroTurno {
  agente: ReturnType<typeof novoRegistroAgente>;
  /** Answers the check refused. */
  recusadas: RespostaRecusadaIa[];
}
export const novoRegistroTurno = (): RegistroTurno => ({
  agente: novoRegistroAgente(),
  recusadas: [],
});

export type ResultadoTurno =
  | { fim: 'resposta'; texto: string }
  | {
      fim: 'transferir';
      motivo: MotivoTransferenciaIa;
      resumo: ResumoSessaoIa | null;
      /** Technical, for the log. Holds no customer data. */
      detalhe: string | null;
    };

export interface GerarTurnoArgs {
  conversar: ConversarFn;
  /** Everything it may use, except the transfer, which is always there. */
  ferramentas: Readonly<Record<string, FerramentaAtendente>>;
  memoria: MemoriaDoTurno;
  modelo: string;
  config: Pick<ConfigAtendimentoIa, 'temperatura' | 'maxOutputTokens' | 'raciocinio' | 'limites'>;
  prompt: PromptAtendimentoIa;
  /** Of this session, oldest first, ending with the customer. */
  mensagens: readonly MensagemDeTurnoIa[];
  agora: number;
  sinal: AbortSignal;
  registro: RegistroTurno;
  /**
   * Put the presentation and the "assistente virtual" notice before the first answer. Not
   * when a person sends it: it would be false.
   */
  apresentar?: boolean;
  /** For the test page only: it carries what the customer wrote. */
  aoUsar?: (uso: UsoDeFerramenta) => void;
}

const FONTE_DA_FERRAMENTA: Readonly<Record<string, keyof FontesDoTurno>> = {
  consultar_politica: 'politicas',
  buscar_pedidos: 'pedidos',
};

function paraOAgente(
  ferramentas: GerarTurnoArgs['ferramentas'],
  fontes: FontesDoTurno,
): Record<string, FerramentaIa> {
  const prontas = Object.entries(ferramentas).map(([nome, f]) => {
    const fonte = fontes[FONTE_DA_FERRAMENTA[nome] ?? 'catalogo'] as string[];
    return [
      nome,
      ferramentaIa({
        descricao: f.descricao,
        schema: f.schema,
        executar: async (args) => {
          try {
            const saida = await f.executar(args);
            fonte.push(...textosDe(saida));
            return saida;
          } catch (err) {
            if (err instanceof RecusaAtendenteError) throw new FerramentaRecusouError(err.message);
            throw err;
          }
        },
      }),
    ] as const;
  });
  return { ...Object.fromEntries(prontas), [TRANSFERIR]: transferirParaHumano };
}

/** Throws what the provider or a tool throws, and the reason of `sinal`. */
export async function gerarTurno({
  conversar,
  ferramentas,
  memoria,
  modelo,
  config,
  prompt,
  mensagens,
  agora,
  sinal,
  registro,
  apresentar = true,
  aoUsar,
}: GerarTurnoArgs): Promise<ResultadoTurno> {
  const doCliente = mensagens.filter((m) => m.de === 'cliente').map((m) => m.texto);
  const jaRespondidas = mensagens.map((m) => m.de).lastIndexOf('loja') + 1;
  const primeira = jaRespondidas === 0;

  const pedido = motivoPelaMensagem(
    mensagens.slice(jaRespondidas).map((m) => m.texto),
    config.limites.palavrasParaHumano,
  );
  if (pedido) return { fim: 'transferir', motivo: pedido, resumo: null, detalhe: null };

  const paraOModelo = mensagens.slice(-MAX_MENSAGENS).map(
    ({ de, texto }): MensagemAgente => ({
      papel: de === 'loja' ? 'modelo' : 'usuario',
      texto: mascararParaOModelo(texto),
    }),
  );
  const fontes = novasFontes(doCliente);
  const prontas = paraOAgente(ferramentas, fontes);

  let correcao: string[] = [];
  for (let tentativa = 1; tentativa <= MAX_TENTATIVAS; tentativa++) {
    // The picture of an answer nobody got does not go with the next one.
    memoria.imagem = null;
    const r = await executarAgente({
      conversar,
      ferramentas: prontas,
      registro: registro.agente,
      aoUsar,
      modelo,
      instrucao: montarInstrucao(prompt, { agora, primeira, apresentar, correcao }),
      mensagens: paraOModelo,
      temperatura: config.temperatura,
      maxOutputTokens: config.maxOutputTokens,
      raciocinio: config.raciocinio,
      sinal,
    });
    // Code's own reason goes over anything the model decided.
    if (memoria.transferencia)
      return { fim: 'transferir', motivo: memoria.transferencia, resumo: null, detalhe: null };
    if (r.fim === 'ferramenta')
      return { fim: 'transferir', ...lerTransferencia(r.saida), detalhe: null };
    if (r.fim !== 'resposta')
      return {
        fim: 'transferir',
        motivo: MOTIVO_TRANSFERENCIA_IA.falhaTecnica,
        resumo: null,
        detalhe: `${r.fim}: ${r.detalhe}`,
      };
    const conferida = conferirResposta(r.texto, memoria, fontes);
    const { problemas } = conferida;
    const texto =
      primeira && apresentar ? comApresentacao(prompt, conferida.texto) : conferida.texto;
    const maximo = memoria.imagem ? MAX_LEGENDA_WHATSAPP : MAX_TEXTO_WHATSAPP;
    if (texto.length > maximo) problemas.push('a resposta ficou longa demais');
    if (problemas.length === 0) return { fim: 'resposta', texto };
    registro.recusadas.push({ texto: conferida.texto, problemas });
    correcao = problemas;
  }
  return {
    fim: 'transferir',
    motivo: MOTIVO_TRANSFERENCIA_IA.naoSoubeResponder,
    resumo: null,
    detalhe: 'a conferência recusou a resposta duas vezes',
  };
}
