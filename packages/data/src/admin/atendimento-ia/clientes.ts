import { createHash } from 'node:crypto';
import type { DocumentSnapshot, Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';
import { telefoneShapesWhatsapp } from '@delfrance/core/phone';
import {
  CONTROLE_IA_DOC_ID,
  emailLookupShapes,
  idFromRefOrNull,
  MOTIVO_TRANSFERENCIA_IA,
  telefoneLookupShapes,
  toDocPathOrNull,
  toOuterRef,
  type ControleIa,
  type Pedido,
} from '@delfrance/schemas';
import {
  clienteCollection,
  controleIaCollection,
  conversaCollection,
  pedidoCollection,
} from '../collections';
import {
  ferramenta,
  RecusaAtendenteError,
  type ContextoDoCliente,
  type MemoriaDoTurno,
} from './contexto';
import {
  dadosQueOClienteEscreveu,
  FATOS_PARA_CONFIRMAR,
  formasDoNome,
  fatosQueConferem,
  numeroDigitado,
  quantosFatos,
  temNomeCompleto,
  type DadosConferiveis,
} from './identidade';
import { situacaoDoPedido } from './situacoes';

/** More rows than this on one phone or name is a placeholder, not a person. */
const MAX_CANDIDATOS = 10;
/** The orders whose delivery address may prove a customer. */
const MAX_PEDIDOS_POR_CLIENTE = 20;
/** After this many failures the session belongs to a person. */
export const MAX_FALHAS_DE_CONFIRMACAO = 3;

export interface PedidoLido {
  id: string;
  data: Pedido;
}

/** Drafts are not orders: the attendant creates them, so they cannot prove anything. */
const ehPedidoReal = ({ data }: PedidoLido) => situacaoDoPedido(data.estado) != null;

const lerPedidos = (docs: { id: string; data(): unknown }[]): PedidoLido[] =>
  docs.map((d) => ({ id: d.id, data: pedidoCollection.parseRead(d.data()) })).filter(ehPedidoReal);

export async function pedidosPeloNumero(
  tx: Transaction,
  { db }: ContextoDoCliente,
  digitado: string,
): Promise<PedidoLido[]> {
  const numero = numeroDigitado(digitado);
  if (numero === '') return [];
  const { docs } = await tx.get(
    pedidoCollection
      .ref(db, {})
      .where('ehSaida', '==', true)
      .where('numero', '==', numero)
      .limit(MAX_CANDIDATOS),
  );
  return lerPedidos(docs);
}

/** Newest first. */
export async function pedidosDoCliente(
  tx: Transaction,
  { db }: ContextoDoCliente,
  clienteId: string,
): Promise<PedidoLido[]> {
  const { docs } = await tx.get(
    pedidoCollection
      .ref(db, {})
      .where('ehSaida', '==', true)
      .where('clientePedidoOuterRef', '==', toOuterRef(`clientes/${clienteId}`))
      .orderBy('timestamp', 'desc')
      .limit(MAX_PEDIDOS_POR_CLIENTE),
  );
  return lerPedidos(docs);
}

export const clienteDoPedido = ({ data }: PedidoLido) =>
  idFromRefOrNull(data.clientePedidoOuterRef);

/**
 * The session's own state, or a refusal when the session is over. A confirmation made
 * for another cliente of the conversa ("Trocar cliente") is nobody's.
 */
export async function lerSessao(tx: Transaction, ctx: ContextoDoCliente) {
  const controleRef = controleIaCollection.docRef(
    ctx.db,
    { conversaId: ctx.conversaId },
    CONTROLE_IA_DOC_ID,
  );
  const [conversaSnap, controleSnap] = await tx.getAll(
    conversaCollection.docRef(ctx.db, {}, ctx.conversaId),
    controleRef,
  );
  const conversa = conversaSnap?.exists ? conversaCollection.parseRead(conversaSnap.data()) : null;
  const controle = controleSnap?.exists
    ? controleIaCollection.parseRead(controleSnap.data())
    : null;
  if (conversa?.atendimentoIa?.sessaoId !== ctx.sessaoId || controle?.sessaoId !== ctx.sessaoId)
    throw new RecusaAtendenteError('Este atendimento já terminou. Não responda mais nada.');
  const clienteDaConversaId = idFromRefOrNull(conversa.clienteOuterRef);
  const salva = controle.confirmacao ?? null;
  const vale = salva?.clienteDaConversaId === clienteDaConversaId;
  const confirmacao: NonNullable<ControleIa['confirmacao']> = {
    clienteDaConversaId,
    clienteIds: (vale && salva?.clienteIds) || [],
    falhas: salva?.falhas ?? 0,
    tentativas: salva?.tentativas ?? [],
  };
  return { controleRef, confirmacao };
}

/** Everyone the data may be about, with the orders the number found. */
async function acharCandidatos(
  tx: Transaction,
  ctx: ContextoDoCliente,
  dados: DadosConferiveis,
  clienteDaConversaId: string | null,
) {
  const clientes = clienteCollection.ref(ctx.db, {});
  const buscar = async (
    campo: string,
    valores: string[],
    op: 'in' | 'array-contains-any' = 'in',
  ) =>
    valores.length === 0
      ? []
      : (await tx.get(clientes.where(campo, op, valores).limit(MAX_CANDIDATOS))).docs;
  // WhatsApp still sends some numbers without the ninth digit.
  const telefones = [
    ...new Set([
      ...(ctx.telefone ? telefoneShapesWhatsapp(ctx.telefone) : []),
      ...telefoneLookupShapes(dados.telefone),
    ]),
  ];
  const [pedidos, ...paginas] = await Promise.all([
    dados.numeroPedido === null ? [] : pedidosPeloNumero(tx, ctx, dados.numeroPedido),
    buscar('telefone', telefones),
    buscar('telefonesAdicionais', telefones, 'array-contains-any'),
    buscar('email', emailLookupShapes(dados.email)),
    buscar('cpf_cnpj', dados.documentos),
    buscar('nomeBusca', formasDoNome(dados.nome)),
  ]);
  const achados = new Map<string, DocumentSnapshot>(paginas.flat().map((d) => [d.id, d]));
  const faltam = [clienteDaConversaId, ...pedidos.map(clienteDoPedido)].filter(
    (id): id is string => id !== null && !achados.has(id),
  );
  if (faltam.length > 0) {
    const refs = [...new Set(faltam)].map((id) => clienteCollection.docRef(ctx.db, {}, id));
    for (const d of await tx.getAll(...refs)) if (d.exists) achados.set(d.id, d);
  }
  return {
    pedidos,
    candidatos: [...achados.values()].map((d) => ({
      id: d.id,
      data: clienteCollection.parseRead(d.data()),
    })),
  };
}

/** The CEPs a cliente's orders were really delivered to, not every address on file. */
async function cepsDeEntrega(tx: Transaction, ctx: ContextoDoCliente, pedidos: PedidoLido[]) {
  const caminhos = new Set(
    pedidos.flatMap((p) => {
      const caminho = toDocPathOrNull(p.data.freteInicial?.enderecoFreteOuterReference);
      return caminho === null ? [] : [caminho];
    }),
  );
  if (caminhos.size === 0) return [];
  const docs = await tx.getAll(...[...caminhos].map((c) => ctx.db.doc(c)));
  return docs.map((d) => d.data()?.cep as unknown);
}

const dadosSchema = {
  numeroPedido: z
    .string()
    .max(40)
    .nullable()
    .default(null)
    .describe('Número do pedido, como o cliente escreveu.'),
  nome: z
    .string()
    .max(200)
    .nullable()
    .default(null)
    .describe('Nome completo, como o cliente escreveu.'),
  telefone: z
    .string()
    .max(30)
    .nullable()
    .default(null)
    .describe('Outro telefone que o cliente informou. O desta conversa já é usado.'),
};

const SIGILO =
  'Nunca diga ao cliente o que está no cadastro nem qual dado não conferiu: peça, não sugira. ' +
  'E-mail e CPF chegam mascarados para você, mas são lidos das mensagens: não os repasse e não peça CPF.';

/** What the two tools answer. The test customer (`clienteDeTeste.ts`) gives the same. */
export const respostaBusca = {
  confirmado: { confirmado: true },
  nenhum: {
    confirmado: false,
    cadastro: 'nenhum',
    pedir: ['número do pedido', 'e-mail', 'telefone usado na compra'],
  },
  achados: (quantos: number, { email, nome }: { email: boolean; nome: boolean }) => ({
    confirmado: false,
    cadastro: quantos === 1 ? 'um' : 'varios',
    pedirDois: [
      'número do pedido',
      'CEP de entrega',
      ...(email ? ['e-mail'] : []),
      ...(nome ? ['nome completo'] : []),
    ],
  }),
};

export function exigirDoisFatos(dados: DadosConferiveis): void {
  if (quantosFatos(dados) < FATOS_PARA_CONFIRMAR)
    throw new RecusaAtendenteError(
      'Faltam dados: peça ao cliente dois entre número do pedido, CEP de entrega, e-mail e nome completo. ' +
        // A transcript is masked before anything reads it, so an address said aloud is lost.
        'Só vale o que ele escreveu nesta conversa: e-mail dito em áudio não conta, peça para digitar.',
    );
}

/** What an attempt compares, unreadable: one hash for each thing the customer gave. */
function impressaoDosDados(d: DadosConferiveis): string[] {
  const partes: [string, string | null][] = [
    ['numero', d.numeroPedido && numeroDigitado(d.numeroPedido)],
    ['cep', d.cep && d.cep.replace(/\D/g, '')],
    ['email', d.email && d.email.trim().toLowerCase()],
    ['nome', formasDoNome(d.nome).join('|')],
    ['telefone', d.telefone && d.telefone.replace(/\D/g, '')],
    ...d.documentos.map((doc): [string, string] => ['documento', doc]),
  ];
  return partes.flatMap(([tipo, valor]) =>
    valor ? [createHash('sha256').update(`${tipo}:${valor}`).digest('hex').slice(0, 16)] : [],
  );
}

/** After the attempt is counted. */
export function responderConferencia(
  memoria: MemoriaDoTurno,
  { conferiu, falhas }: { conferiu: boolean; falhas: number },
) {
  const esgotou = !conferiu && falhas >= MAX_FALHAS_DE_CONFIRMACAO;
  if (esgotou) memoria.transferencia = MOTIVO_TRANSFERENCIA_IA.clienteNaoConfirmado;
  memoria.conferencia = conferiu
    ? { confirmado: true }
    : {
        confirmado: false,
        instrucao: esgotou
          ? 'Não tente de novo. Diga que uma pessoa da equipe vai continuar o atendimento.'
          : 'Os dados não conferem com o cadastro. Peça para o cliente revisar ou informar outro dado, sem dizer qual não conferiu.',
      };
  return memoria.conferencia;
}

export const buscarCliente = (ctx: ContextoDoCliente) =>
  ferramenta({
    descricao:
      'Procura o cadastro de quem está na conversa pelo telefone dela e pelo que o cliente escreveu ' +
      '(outro telefone, e-mail, CPF, nome completo ou número do pedido). Diz só se há cadastro e quais ' +
      `dados pedir para confirmar com confirmar_cliente. ${SIGILO}`,
    schema: z.object(dadosSchema),
    async executar(args) {
      const dados = dadosQueOClienteEscreveu(args, ctx.textosDoCliente);
      return ctx.db.runTransaction(
        async (tx) => {
          const { confirmacao } = await lerSessao(tx, ctx);
          if (confirmacao.clienteIds.length > 0) return respostaBusca.confirmado;
          const { candidatos } = await acharCandidatos(
            tx,
            ctx,
            dados,
            confirmacao.clienteDaConversaId,
          );
          if (candidatos.length === 0) return respostaBusca.nenhum;
          return respostaBusca.achados(candidatos.length, {
            email: candidatos.some((c) => c.data.email),
            nome: candidatos.some((c) => temNomeCompleto(c.data.nome)),
          });
        },
        { readOnly: true },
      );
    },
  });

export const confirmarCliente = (ctx: ContextoDoCliente) =>
  ferramenta({
    descricao:
      'Confere os dados que o cliente escreveu com o cadastro. Precisa de dois entre número do pedido, ' +
      'CEP de entrega, e-mail e nome completo. Obrigatória antes de falar de qualquer pedido. ' +
      `Use uma vez por resposta. ${SIGILO}`,
    schema: z.object({
      ...dadosSchema,
      cep: z
        .string()
        .max(12)
        .nullable()
        .default(null)
        .describe('CEP de entrega, como o cliente escreveu.'),
    }),
    async executar(args) {
      if (ctx.memoria.conferencia) return ctx.memoria.conferencia;
      const dados = dadosQueOClienteEscreveu(args, ctx.textosDoCliente);
      exigirDoisFatos(dados);

      // The count and the confirmation are read and written together: two attempts at once
      // must not count as one.
      const resultado = await ctx.db.runTransaction(async (tx) => {
        const { controleRef, confirmacao } = await lerSessao(tx, ctx);
        if (confirmacao.falhas >= MAX_FALHAS_DE_CONFIRMACAO)
          return { ...confirmacao, conferiu: false };
        const { candidatos, pedidos } = await acharCandidatos(
          tx,
          ctx,
          dados,
          confirmacao.clienteDaConversaId,
        );
        const provados = await Promise.all(
          candidatos.map(async ({ id, data }) => {
            const peloNumero = pedidos.filter((p) => clienteDoPedido(p) === id);
            const entregues =
              dados.cep === null ? [] : [...peloNumero, ...(await pedidosDoCliente(tx, ctx, id))];
            const fatos = fatosQueConferem(dados, {
              nome: data.nome,
              email: data.email,
              numerosDePedido: peloNumero.map((p) => p.data.numero),
              cepsDeEntrega: await cepsDeEntrega(tx, ctx, entregues),
            });
            return fatos.length >= FATOS_PARA_CONFIRMAR
              ? [{ id, tudo: fatos.length === quantosFatos(dados) }]
              : [];
          }),
        );
        const novos = provados.flat();
        // A wrong fact beside two right ones still counts: with their own data in every
        // message, someone could guess another customer's order number for ever.
        const falhou = !novos.some((n) => n.tudo);
        // A turn that runs again reads the same messages: that is not a second mistake. Only
        // data that was ALL in one earlier attempt, for a new combination is a new guess.
        const impressao = impressaoDosDados(dados);
        const repetida = confirmacao.tentativas.some((t) => impressao.every((i) => t.includes(i)));
        const conta = falhou && !repetida;
        const nova = {
          ...confirmacao,
          clienteIds: [...new Set([...confirmacao.clienteIds, ...novos.map((n) => n.id)])],
          falhas: confirmacao.falhas + (conta ? 1 : 0),
          tentativas: conta
            ? [...confirmacao.tentativas, impressao.join(' ')]
            : confirmacao.tentativas,
        };
        tx.update(controleRef, controleIaCollection.parseMerge({ confirmacao: nova }));
        return { ...nova, conferiu: novos.length > 0 };
      });
      return responderConferencia(ctx.memoria, resultado);
    },
  });
