/**
 * Between what the model wrote and what a customer reads: code puts name, price and deadline in,
 * and refuses the rest of the text when it states or promises something nobody backs.
 */
import { formatReais } from '@delfrance/core/money';
import {
  semCepsDoCliente,
  type MemoriaDoTurno,
  type OpcaoDeFrete,
} from '@delfrance/data/admin/atendimento-ia';
import { afirmacoes, sustenta, textoParaConferir, type TipoAfirmacao } from './afirmacoes';

/** What the answer may repeat, by how much each source is trusted. */
export interface FontesDoTurno {
  /** Texts the store approved. */
  politicas: string[];
  /** The customer's own confirmed orders. */
  pedidos: string[];
  /** Product names, descriptions and measures. */
  catalogo: string[];
  /** Anyone can write anything here: it never supports a price, a deadline or a promise. */
  cliente: readonly string[];
}

export const novasFontes = (cliente: readonly string[]): FontesDoTurno => ({
  politicas: [],
  pedidos: [],
  catalogo: [],
  cliente,
});

/** The keys of a tool's answer the text may not repeat: prices go in a block, ids nowhere. */
const FORA_DO_TEXTO = /^(?:preco|aPartirDe|opcao|prazoDiasUteis)$|Id$/;

/** Every readable value of a tool's answer. */
export function textosDe(saida: unknown): string[] {
  if (typeof saida === 'string') return [saida];
  if (typeof saida === 'number') return [String(saida)];
  if (Array.isArray(saida)) return saida.flatMap(textosDe);
  if (typeof saida !== 'object' || saida === null) return [];
  return Object.entries(saida).flatMap(([campo, valor]) =>
    FORA_DO_TEXTO.test(campo) ? [] : textosDe(valor),
  );
}

const QUEM_SUSTENTA: Record<TipoAfirmacao, readonly (keyof FontesDoTurno)[]> = {
  dinheiro: ['politicas'],
  parcelas: ['politicas'],
  prazo: ['politicas'],
  // "100% algodão".
  percentual: ['politicas', 'catalogo'],
  // "38/40" is a size as well.
  data: ['politicas', 'pedidos', 'catalogo'],
  numero: ['politicas', 'pedidos', 'catalogo', 'cliente'],
};
const O_QUE_FAZER: Record<TipoAfirmacao, string> = {
  dinheiro:
    'preço só pode aparecer com {{produto:ID}} ou {{frete:OPCAO}}, ou como está em uma política consultada',
  parcelas: 'parcelamento só como está em uma política consultada',
  prazo: 'prazo só pode aparecer com {{frete:OPCAO}}, ou como está em uma política consultada',
  percentual: 'percentual só como veio de uma ferramenta',
  data: 'data só como veio de uma ferramenta',
  numero: 'número que não veio de uma ferramenta nem do cliente',
};

/** "não posso", "não temos": said of the word that follows, never "não se preocupe, …". */
const NEGACAO =
  '(?<!\\p{L})(?:nao|nem) (?:\\p{L}+ )?' +
  '(?:posso|podemos|consigo|conseguimos|tenho|temos|ha|trabalhamos com|estamos com|sei|ofereco|oferecemos|faco|fazemos|prometo|da para|e possivel)' +
  '(?: (?:o|a|um|uma|de|do|da|em|te|lhe|dar|fazer|oferecer|prometer|aplicar|confirmar|garantir|informar|se|que|nenhum|nenhuma|esse|essa|este|esta|valor|com|ter)){0,4} |(?<!\\p{L})nao ';
const DIAS =
  '(?:hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo|(?:essa|esta|proxima|na outra) semana|semana que vem|fim de semana)';

const PROMESSAS: ReadonlyArray<readonly [assunto: string, palavras: string]> = [
  [
    'gratuidade',
    'gratis|gratuit[oa]s?|de graca|brindes?|mimos?|cortesia|por (?:nossa conta|conta da (?:loja|casa))|sem (?:custos?|cobranca)|isent[oa]s?|(?:sem|com o|nao (?:cobramos|cobro|paga|tem)(?: o| pelo)?) (?:frete|entrega)|(?:frete|entrega) (?:e |sai |fica |vai )?(?:zero|free|inclus[oa]|por conta)',
  ],
  [
    'desconto',
    'descont(?:os?|inhos?|ao)|abatimentos?|preco (?:melhor|especial)|precinho|condicao especial|promoc(?:ao|oes)|promocional|cupo(?:m|ns)|off(?![ -]?white)',
  ],
  [
    'reserva',
    'reserv(?:ar|arei|ei|ad[oa]s?|amos)|(?:separei|separamos)(?! (?:\\d+|\\p{L}+) (?:opc|model|produt)\\p{L}+)|(?:deix\\p{L}+|fica|esta) separad[oa]s?|(?:vou|posso|vamos|podemos) (?:separar|guardar)|guardei|guardamos',
  ],
  ['garantia de resultado', 'garant(?:o|imos|id[oa]s?)|prometo|prometemos'],
  [
    'reembolso',
    'reembols\\p{L}+|estorn\\p{L}+|dinheiro de volta|devolv\\p{L}+ (?:o |seu )*(?:dinheiro|valor)',
  ],
  [
    'ação que não foi feita',
    '(?:pedido|compra|troca|devolucao|pagamento|orcamento)(?: (?:foi|esta|ja|ficou))* (?:feit|registrad|confirmad|aprovad|criad|solicitad|concluid|finalizad|cancelad)[oa]' +
      '|(?:fiz|registrei|solicitei|cancelei|confirmei|criei|finalizei|abri|vou (?:fazer|registrar|solicitar|cancelar|confirmar|criar|finalizar|abrir)) (?:o |a |seu |sua |um |uma )*(?:pedido|compra|troca|devolucao|reembolso|estorno)',
  ],
  [
    'data de entrega',
    `(?:cheg\\p{L}+|entreg\\p{L}+|receb(?:e|er|era|em)|envi(?:o|ar|amos|aremos|ado)|despach\\p{L}+|post(?:o|ar|amos|aremos|ado)|mand(?:o|ar|amos)|previsao|sai):?(?: \\p{L}+:?){0,5} ${DIAS}(?! (?:opc|cor|foto|pec|tent|via|model)\\p{L}+)`,
  ],
  [
    'dizer que é uma pessoa',
    '(?<!nao )sou (?:um |uma )?(?:human[oa]|pessoa|atendente(?! virtual)|funcionari[oa]|vendedora?|gerente)|nao sou (?:um |uma )?(?:robo|ia|bot|maquina|assistente|inteligencia)',
  ],
];
const EXPRESSOES = PROMESSAS.map(
  ([assunto, palavras]) =>
    [
      assunto,
      new RegExp(`(?<!\\p{L})(?:${palavras})(?!\\p{L})`, 'gu'),
      new RegExp(`(?:${NEGACAO})$`, 'u'),
    ] as const,
);

/**
 * ⚠️ Wider than NEGACAO, and for a source only: a denial missed there would approve what it
 * denies. It stops at the comma: "Se não servir, a troca é gratuita" does promise.
 */
const NEGADO_NA_FONTE = /(?<!\p{L})(?:nao|nem|nenhum|nenhuma|nunca|sem)(?!\p{L})[^.,;:!?\n]*$/u;

/** A free exchange does not make the freight free, and a paid order is not an exchange. */
function detalhesDaPromessa(assunto: string, texto: string, m: RegExpExecArray): string[] {
  if (assunto === 'ação que não foi feita') {
    const feita = /\p{L}+$/u.exec(m[0])?.[0].slice(0, -1) ?? '';
    // "Pedido", "compra" and "pagamento" are the same order.
    const oQue = /troca|devolucao|orcamento/.exec(m[0])?.[0] ?? 'pedido';
    return [`${oQue} ${feita === 'finalizad' ? 'concluid' : feita}`];
  }
  // An order that was refunded says so; it does not promise a refund.
  if (assunto === 'reembolso') {
    const futuro = /(?<!\p{L})(?:ser|sera|serao) $/u.test(texto.slice(0, m.index));
    return [/ad[oa]$/.test(m[0]) && !futuro ? 'feito' : ''];
  }
  if (assunto !== 'gratuidade' && assunto !== 'desconto') return [''];
  const antes = /[^.!?\n]*$/.exec(texto.slice(0, m.index))?.[0] ?? '';
  const frase = antes + (/^[^.!?\n]*/.exec(texto.slice(m.index))?.[0] ?? '');
  const sobre = [/frete|entreg|envi/, /troca|devoluc/, /pix|a vista|boleto/].filter((re) =>
    re.test(frase),
  );
  return sobre.length === 0 ? [''] : sobre.map((re) => re.source);
}

/** "Acima de R$ 200", "a partir de 3 peças", "compra mínima de 150 reais". */
const CONDICAO =
  /(?<!\p{L})(?:acima d|a partir d|mais de|superior|maior|minim|pelo menos|passa[mr]? d)[^\d.!?\n]{0,30}(\d[\d.,]*)/gu;
const soNumero = (v: string) =>
  v
    .replace(/[.,]+$/, '')
    .replace(/,00?$/, '')
    .replace(/\./g, '');
/** The numbers a benefit depends on, read from the sentence that gives it. */
const condicoesDe = (texto: string, m: RegExpExecArray): string[] => {
  const antes = /[^.!?\n]*$/.exec(texto.slice(0, m.index))?.[0] ?? '';
  // The dot of "R$ 1.500" ends no sentence.
  const depois = /^(?:[^.!?\n]|\.(?=\d))*/.exec(texto.slice(m.index))?.[0] ?? '';
  return [...(antes + depois).matchAll(CONDICAO)].map(([, n]) => soNumero(n!));
};

interface Promessa {
  assunto: string;
  trecho: string;
  /** One list for each time the text says it. A free benefit has an empty one. */
  condicoes: string[][];
}
/** What a text promises, by subject and detail. "Não temos desconto" promises nothing. */
function promessas(textos: readonly string[], fonte: boolean): Map<string, Promessa> {
  const achadas = new Map<string, Promessa>();
  for (const texto of textos.map(textoParaConferir))
    for (const [assunto, re, negacao] of EXPRESSOES)
      for (const m of texto.matchAll(re)) {
        if ((fonte ? NEGADO_NA_FONTE : negacao).test(texto.slice(0, m.index))) continue;
        const condicoes = condicoesDe(texto, m);
        for (const detalhe of detalhesDaPromessa(assunto, texto, m)) {
          const chave = `${assunto}|${detalhe}`;
          const outras = achadas.get(chave)?.condicoes ?? [];
          achadas.set(chave, { assunto, trecho: m[0], condicoes: [...outras, condicoes] });
        }
      }
  return achadas;
}

const ENDERECO_DIGITAL =
  /https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w-]+\.\S+|(?<![\w.])[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|br|link|me|ly|app|shop|store)(?![\w-])\S*/giu;
const enderecos = (texto: string) =>
  (texto.normalize('NFKC').match(ENDERECO_DIGITAL) ?? []).map((e) =>
    e
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .replace(/[/).,;!?*_]+$/, ''),
  );

const BLOCO = /\{\{\s*(produto|frete):([^{}]*)\}\}/g;

const dias = (n: number) => `${n} ${n === 1 ? 'dia útil' : 'dias úteis'}`;
/** Also what the customer reads as the offer, so it says from when the days count. */
function textoDoFrete({ tipo, nome, preco, prazoDiasUteis: prazo }: OpcaoDeFrete): string {
  const valor = preco > 0 ? ` por ${formatReais(preco)}` : ', sem custo';
  if (prazo === null) return nome + valor;
  const quando =
    tipo === 'retirada'
      ? `disponível em até ${dias(prazo)}`
      : `prazo estimado de ${prazo === 0 ? 'até ' : ''}${dias(Math.max(prazo, 1))} após o envio`;
  return `${nome}${valor}, ${quando}`;
}

export interface Conferida {
  /** As the customer would read it. */
  texto: string;
  /** Empty = it may be sent. In words the model and an operator understand. */
  problemas: string[];
}

/** Puts what the tool found in place of each block, and checks everything around them. */
export function conferirResposta(
  resposta: string,
  { produtos, fretes }: Pick<MemoriaDoTurno, 'produtos' | 'fretes'>,
  fontes: FontesDoTurno,
): Conferida {
  const problemas: string[] = [];
  // Only what the model wrote is checked: a product may be called "Kit 3 peças".
  const doModelo = resposta.replace(BLOCO, ' ');
  const texto = resposta.replace(BLOCO, (bloco, tipo: string, id: string) => {
    if (tipo === 'produto') {
      const produto = produtos.get(id.trim());
      if (produto) return `${produto.nome} por ${formatReais(produto.preco)}`;
    } else {
      const frete = fretes.get(id.trim());
      if (frete) return textoDoFrete(frete);
    }
    // It goes back to the model as an instruction, so free text never rides along.
    const visivel = /^[\w -]{1,60}$/.test(id) ? bloco : `{{${tipo}:…}}`;
    problemas.push(
      tipo === 'produto'
        ? `${visivel}: nenhuma ferramenta trouxe o preço deste produto nesta resposta`
        : `${visivel}: cotar_frete não devolveu esta opção nesta resposta`,
    );
    return bloco;
  });
  // A price written beside a block would be read as the block's own.
  if (/\{\{|\}\}/.test(doModelo)) problemas.push('bloco {{…}} escrito errado');
  const lacuna = /\[[A-Z]+\]/.exec(doModelo);
  if (lacuna) problemas.push(`${lacuna[0]}: trecho sem preencher`);

  const apoio = Object.fromEntries(
    Object.entries(fontes).map(([f, textos]) => [f, sustenta(textos as string[])]),
  ) as Record<keyof FontesDoTurno, ReturnType<typeof sustenta>>;
  // "De 3 a 6 meses" is a size in baby clothes, unless the text is about a deadline.
  const falaDePrazo = /garanti|troca|entreg|devol|parcel/i.test(doModelo);
  // "O frete para o CEP 40010-000 fica": that is where, not how much. A word stays in its
  // place, so that a price after it still reads as one.
  for (const a of afirmacoes(semCepsDoCliente(doModelo, fontes.cliente))) {
    const tamanho =
      a.tipo === 'prazo' && a.chave.endsWith(' mes') && !falaDePrazo && apoio.catalogo(a);
    if (!tamanho && !QUEM_SUSTENTA[a.tipo].some((f) => apoio[f](a)))
      problemas.push(`"${a.trecho.trim()}": ${O_QUE_FAZER[a.tipo]}`);
  }

  /** By subject and detail, what each approved text asks for in return. */
  const aprovadas = new Map(
    [...promessas(fontes.politicas, true)].map(([chave, p]) => [chave, p.condicoes]),
  );
  // An order's state comes alone ("concluído"): said of the order it is. Nothing else counts
  // there, or an item called "Caneca brinde" would approve a gift.
  const doPedido = fontes.pedidos.map((p) => `pedido ${p}`);
  if (doPedido.length > 0) doPedido.push('pedido feito');
  for (const [chave, { assunto }] of promessas(doPedido, true))
    if (assunto === 'ação que não foi feita' || assunto === 'reembolso') aprovadas.set(chave, [[]]);
  const ditos = new Set(
    (textoParaConferir(doModelo).match(/\d[\d.,]*/g) ?? []).map((n) => soNumero(n)),
  );
  for (const [chave, { assunto, trecho }] of promessas([doModelo], false)) {
    const condicoes = aprovadas.get(chave);
    if (!condicoes) problemas.push(`"${trecho}": ${assunto} não pode ser prometido`);
    // "Frete grátis acima de R$ 200" does not make "o frete é grátis" true.
    else if (!condicoes.some((c) => c.every((n) => ditos.has(n))))
      problemas.push(`"${trecho}": diga também a condição que está na política`);
  }

  const conhecidos = [...fontes.politicas, ...fontes.pedidos].flatMap(enderecos);
  for (const e of enderecos(doModelo))
    if (!conhecidos.includes(e))
      problemas.push(`"${e.slice(0, 80)}": endereço que não veio de uma política`);

  return { texto, problemas: [...new Set(problemas)] };
}
