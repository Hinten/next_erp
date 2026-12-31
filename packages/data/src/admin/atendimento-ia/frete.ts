import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { roundReais } from '@delfrance/core/money';
import {
  faltaParaCotarFrete,
  INTEGRACAO_FRETE,
  intFreteSchema,
  selectableFaixas,
  volumeConhecido,
  type Volume,
} from '@delfrance/schemas';
import { intFreteCollection } from '../collections';
import { CarregadorDimensoes } from '../produtos';
import {
  ferramenta,
  lerCatalogo,
  RecusaAtendenteError,
  type FerramentaAtendente,
  type MemoriaDoTurno,
  type OpcaoDeFrete,
} from './contexto';
import { familiaVisivel } from './familiaVisivel';

const MAX_ITENS = 20;

/** The carriers did not answer. The other options are still good. */
export class CotacaoIndisponivelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CotacaoIndisponivelError';
  }
}

export interface PedidoDeCotacao {
  intFreteId: string;
  /** Eight digits. */
  de: string;
  para: string;
  volume: Volume;
}
/** A carrier's service, its price and its deadline. */
export type CotacaoDeTransportadora = Pick<OpcaoDeFrete, 'nome' | 'preco' | 'prazoDiasUteis'>;

export interface ContextoDoFrete {
  db: Firestore;
  /** The `int_frete` the store lets the AI quote. */
  integracoes: readonly string[];
  /** What the customer wrote in this session: the CEP has to be there. */
  textosDoCliente: readonly string[];
  memoria: MemoriaDoTurno;
  /** Asks Melhor Envio. Throws {@link CotacaoIndisponivelError} when it cannot answer. */
  cotar: (pedido: PedidoDeCotacao) => Promise<CotacaoDeTransportadora[]>;
}

/** Only what a quote needs: an old record may be broken somewhere else. */
const contaSchema = intFreteSchema
  .pick({ tipo: true, nome: true, ativo: true, faixaCep: true, prazoExtra: true })
  .extend({ enderecoDeOrigem: z.object({ cep: z.string().nullish() }).nullish() });
type Conta = z.output<typeof contaSchema> & { id: string };

const soDigitos = (v: string) => v.replace(/\D/g, '');
const CEP = /(?<!\d)\d{2}\.?\d{3}[-\s]*\d{3}(?!\d)/g;
const cepsDe = (textos: readonly string[]) =>
  new Set(textos.flatMap((t) => t.match(CEP) ?? []).map(soDigitos));
/** `texto` with the word "cep" where it repeats one the customer wrote, however it is dotted. */
export function semCepsDoCliente(texto: string, textosDoCliente: readonly string[]): string {
  const ceps = cepsDe(textosDoCliente);
  return texto.replace(CEP, (cep) => (ceps.has(soDigitos(cep)) ? 'cep' : cep));
}

async function lerContas({ db, integracoes }: ContextoDoFrete): Promise<Conta[]> {
  const snaps = await db.getAll(
    ...[...new Set(integracoes)].map((id) => intFreteCollection.docRef(db, {}, id)),
  );
  return snaps.flatMap((s) => {
    const lida = contaSchema.safeParse(s.data());
    const falta = lida.success ? faltaParaCotarFrete(lida.data) : 'cadastro ilegível';
    if (lida.success && falta === null) return [{ ...lida.data, id: s.id }];
    console.warn('[atendimento-ia] frete não cotado', { intFreteId: s.id, falta });
    return [];
  });
}

/** Each item as the unit that ships: a variation, or the product that has none. */
function lerUnidades(ctx: ContextoDoFrete, itens: readonly { produtoId: string }[]) {
  return lerCatalogo(ctx.db, (leitura) =>
    Promise.all(
      itens.map(async ({ produtoId }) => {
        const { pedido, parent, implicit, variacoes } = await familiaVisivel(leitura, produtoId);
        if (variacoes.length === 0) return (implicit ?? parent).id;
        if (variacoes.includes(pedido)) return pedido.id;
        throw new RecusaAtendenteError(
          `O produto ${produtoId} tem variações. Use detalhar_produto e informe o produtoId da variação que o cliente quer; se ele não disse qual, pergunte.`,
        );
      }),
    ),
  );
}

/** Slower and dearer than another one: nobody would choose it. */
const semPiores = <T extends CotacaoDeTransportadora>(opcoes: readonly T[]): T[] => {
  const prazo = (o: T) => o.prazoDiasUteis ?? Infinity;
  return [...opcoes]
    .sort((a, b) => a.preco - b.preco || prazo(a) - prazo(b))
    .filter((o, i, todas) => todas.slice(0, i).every((melhor) => prazo(o) < prazo(melhor)));
};

export function cotarFrete(ctx: ContextoDoFrete) {
  return ferramenta({
    descricao:
      'Calcula as opções de frete e de retirada para um CEP e os produtos do cliente. Peça o CEP e só use o que ele escreveu. Em cada item, use o produtoId da variação escolhida. Para falar de uma opção, escreva {{frete:OPCAO}}: o sistema troca por nome, valor e prazo. Exemplo: "Para o seu CEP temos {{frete:f1}} ou {{frete:f2}}. Qual prefere?" Se houver "aviso", siga o que ele diz.',
    schema: z.object({
      cep: z.string().transform(soDigitos).pipe(z.string().length(8, 'O CEP tem 8 números.')),
      itens: z
        .array(
          z.object({
            produtoId: z.string().min(1).max(200),
            quantidade: z.number().int().min(1).max(1_000),
          }),
        )
        .min(1)
        .max(MAX_ITENS),
    }),
    async executar({ cep, itens }) {
      if (!cepsDe(ctx.textosDoCliente).has(cep))
        throw new RecusaAtendenteError(
          'O cliente não escreveu este CEP. Peça o CEP de entrega e use exatamente o que ele mandar.',
        );
      const [unidades, contas] = await Promise.all([lerUnidades(ctx, itens), lerContas(ctx)]);

      const transportadoras = contas.filter((c) => c.tipo === INTEGRACAO_FRETE.melhorEnvios);
      const linhas = itens.map((item, i) => ({ ...item, produtoUid: unidades[i]! }));
      let volume: Volume | null = null;
      if (transportadoras.length > 0) {
        const medidas = new CarregadorDimensoes(ctx.db);
        await medidas.carregar(unidades);
        volume = volumeConhecido(linhas, medidas.mapa());
      }

      let motivo: string | null = null;
      const cotacoes = await Promise.all(
        contas.map(async (conta): Promise<OpcaoDeFrete[]> => {
          // The extra days of the integration count on top of any deadline.
          const comExtra = (dias: number) => dias + Math.max(0, conta.prazoExtra);
          if (conta.tipo === INTEGRACAO_FRETE.retiradaNaLoja)
            return [
              {
                tipo: 'retirada',
                nome: conta.nome,
                preco: 0,
                prazoDiasUteis: comExtra(0) || null,
              },
            ];
          if (conta.tipo === INTEGRACAO_FRETE.motoboy)
            return selectableFaixas(conta.faixaCep, cep).map((f) => ({
              tipo: 'entrega',
              nome: conta.nome,
              preco: roundReais(f.valor),
              prazoDiasUteis: comExtra(f.prazo),
            }));
          if (!volume) {
            motivo = 'falta peso ou medida no cadastro de um produto, ou não cabe em um pacote só';
            return [];
          }
          try {
            const de = soDigitos(conta.enderecoDeOrigem?.cep ?? '');
            const lidas = await ctx.cotar({ intFreteId: conta.id, de, para: cep, volume });
            return lidas
              .filter((o) => o.preco > 0)
              .map((o) => ({
                tipo: 'entrega',
                nome: o.nome,
                preco: roundReais(o.preco),
                prazoDiasUteis: o.prazoDiasUteis === null ? null : comExtra(o.prazoDiasUteis),
              }));
          } catch (err) {
            if (!(err instanceof CotacaoIndisponivelError)) throw err;
            console.warn('[atendimento-ia] transportadora não cotada', {
              intFreteId: conta.id,
              motivo: err.message,
            });
            motivo = 'o serviço de cotação não respondeu';
            return [];
          }
        }),
      );

      const todas = cotacoes.flat();
      const opcoes = [
        ...semPiores(todas.filter((o) => o.tipo === 'entrega')),
        ...todas.filter((o) => o.tipo === 'retirada'),
      ];
      if (opcoes.length === 0 && motivo === null)
        throw new RecusaAtendenteError(
          'Não há opção de entrega para este CEP. Confira o CEP com o cliente ou passe para uma pessoa.',
        );
      return {
        opcoes: opcoes.map((o) => {
          // Numbered through the turn: a second quote must not change what the first one said.
          const opcao = `f${ctx.memoria.fretes.size + 1}`;
          ctx.memoria.fretes.set(opcao, o);
          return { opcao, ...o };
        }),
        ...(motivo
          ? {
              aviso: `Entrega por transportadora não calculada: ${motivo}. Não explique o motivo ao cliente. Se ele quiser essa entrega, passe para uma pessoa.`,
            }
          : {}),
      };
    },
  });
}

/** Nothing when the store chose no integration: the model must not be offered an empty tool. */
export const ferramentaDeFrete = (ctx: ContextoDoFrete): Record<string, FerramentaAtendente> =>
  ctx.integracoes.length > 0 ? { cotar_frete: cotarFrete(ctx) } : {};
