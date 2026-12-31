/**
 * Replaces personal data in a Brazilian Portuguese chat message with typed
 * placeholders (`[CPF]`, `[TELEFONE]`, `[CLIENTE]`), so the text can be sent to a
 * model or kept in a log without saying who wrote it.
 *
 * Two consumers need the SAME answer, which is why it lives here (root
 * `CLAUDE.md`, "Extract it to `packages/schemas`"): the old-chats tool
 * (`tools/migrations`, `2027-01-mineracao-chats`), which masks everything, and
 * the WhatsApp attendant (ADR 0017), which masks only {@link OpcoesMascara}'s
 * `categorias` — a phone or a CEP is something it may need to work with.
 *
 * ⚠️ **Wrong in the safe direction.** A masked size chart costs a little signal;
 * a CPF left in clear cannot be taken back. Where a number is ambiguous it is
 * masked: a typed-wrong but punctuated CPF, a bare 11-digit phone, any long run
 * of digits nothing else recognised (`numero`).
 *
 * ⚠️ **It is not anonymisation.** Rules find patterns, not meaning: "sou a dona
 * da padaria da esquina" passes untouched, and so does a name nobody introduced
 * and no caller supplied in `nomes`. That is why the mining tool asks a person to
 * read a sample before anything leaves the machine.
 *
 * Pure and total: no clock, no network, no Firestore; never throws.
 * Imported through the `@delfrance/schemas/mascara` entry, never the barrel: only
 * servers use it, and its expressions would be compiled on every ERP page load.
 */
import { normalizeDocumento, validateCNPJ, validateCPF } from '@delfrance/core/documents';

/** What a masked stretch was. The key becomes the placeholder, upper-cased. */
export const CATEGORIAS_DADO_PESSOAL = [
  'email',
  'link',
  'pix',
  'boleto',
  'cnpj',
  'cpf',
  'rg',
  'cartao',
  'banco',
  'senha',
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
] as const;
export type CategoriaDadoPessoal = (typeof CATEGORIAS_DADO_PESSOAL)[number];

/** Names the caller already knows, and the placeholder that stands for them. */
export interface NomesConhecidos {
  /** Upper-case ASCII word: `CLIENTE`, `ATENDENTE`. */
  rotulo: string;
  nomes: readonly (string | null | undefined)[];
  /**
   * Each entry is one exact expression ("apto 45", "JP") instead of a person's
   * name, whose every word is masked on its own.
   */
  literal?: boolean;
}

export interface OpcoesMascara {
  nomes?: readonly NomesConhecidos[];
  /** Mask only these. Omit to mask everything (`nomes` always applies). */
  categorias?: readonly CategoriaDadoPessoal[];
}

export interface TextoMascarado {
  texto: string;
  /** Placeholder → how many are in `texto`. Never carries a value. */
  contagem: Record<string, number>;
}

/* -------------------------------------------------------------------------- */
/*                                  Detectors                                 */
/* -------------------------------------------------------------------------- */

/** `[start, end)` in the text being masked. */
type Trecho = readonly [number, number];
type Detector = (texto: string) => Trecho[];

/** What surrounds a candidate: enough to tell `2500 3000 peças` from a phone. */
interface Contexto {
  antes: string;
  depois: string;
}
type Aceita = (casado: string, contexto: Contexto) => boolean;

/**
 * Every match; `grupo` narrows the span to one capture group. `re` needs the `d`
 * and `g` flags. ⚠️ A REFUSED match retries one character later instead of being
 * skipped: in `10 123.456.789-09` the first eleven digits are not the CPF, and
 * jumping past them would step over the one that is. `pularRecusado` turns that
 * off where the refusal is a verdict on the whole run.
 */
function porRegex(
  re: RegExp,
  aceita: Aceita = () => true,
  grupo = 0,
  pularRecusado = false,
): Detector {
  return (texto) => {
    const trechos: Trecho[] = [];
    re.lastIndex = 0;
    for (let m = re.exec(texto); m !== null; m = re.exec(texto)) {
      const trecho = m.indices?.[grupo];
      const contexto = {
        antes: texto.slice(Math.max(0, m.index - 24), m.index),
        depois: texto.slice(m.index + m[0].length, m.index + m[0].length + 24),
      };
      if (trecho && aceita(m[grupo] ?? '', contexto)) trechos.push(trecho);
      else if (!pularRecusado) re.lastIndex = m.index + 1;
    }
    return trechos;
  };
}

const soDigitos = (v: string): string => v.replace(/\D/g, '');

/** No letter or digit glued to either side: `ABC12345678901` is a code, not a CPF. */
const ANTES = '(?<![\\p{L}\\p{N}])';
const DEPOIS = '(?![\\p{L}\\p{N}])';

/** One digit and `n` more, with at most three separators between neighbours. */
const digitos = (n: number | string, separador = ' .\\-/'): string =>
  `\\d(?:[${separador}]{0,3}\\d){${n}}`;
/**
 * A document in its own groups, `S` being whatever people type between them. ⚠️
 * Never "any eleven digits": the tail of one phone and the head of the next pass a
 * check digit now and then, and what is left of both stays in clear.
 */
const emGrupos = (forma: string): RegExp =>
  new RegExp(`${ANTES}(?:${forma})${DEPOIS}`.replaceAll('S', '[\\s.,_*\\-/]{0,3}'), 'dgu');

/* ------------------------- Numbers that identify nobody ------------------- */

/** Goods, money and time: a number right before one of these is a quantity. */
const UNIDADE =
  '(?:pe[çc]as?|p[çc]s?|unidades?|unid|un|reais|real|contos?|camis\\p{L}*|cal[çc]\\p{L}*|bermud\\p{L}*|short\\p{L}*|uniform\\p{L}*|jaleco\\p{L}*|bon[ée]s?|mole[t]?om\\p{L}*|jaquet\\p{L}*|aventa\\p{L}*|kits?|pares?|polos?|coletes?|cuecas?|conjuntos?|meias|regatas?|toalhas?|blusas?|vestidos?|macac\\p{L}*|casacos?|agasalhos?|itens|caixas?|rolos?|estampas?|bordados?|jogador\\p{L}*|pessoas?|funcion[áa]ri\\p{L}*|bot[õo]es|zelador[ea]s|porteiros|vigilantes|alunos|atletas|trabalhadores|gar[çc]ons|dias?|horas?|anos?|m[êe]s(?:es)?|cm|metros?|mil|%)(?!\\p{L})';
const UNIDADE_DEPOIS = new RegExp(`^ {0,2}${UNIDADE}`, 'iu');
const VALOR_ANTES =
  /(?:r\$|(?<!\p{L})(?:valor|total|estoque|quantidade|fica|entre)(?: d[eo])?):? *$/iu;
const naoEhQuantidade: Aceita = (_v, { depois }) => !UNIDADE_DEPOIS.test(depois);

const partir = (valor: string): number[] =>
  valor
    .split(/[^\d]+/)
    .filter(Boolean)
    .map(Number);

const ANO = /^(?:19|20)\d{2}$/;

/** Neighbouring sizes: one direction, never more than 4 apart (`38 40 42`, `46 44 42`). */
function ehEscala(n: readonly number[]): boolean {
  const passos = n.slice(1).map((v, i) => v - (n[i] as number));
  return passos.every((p) => p >= 0 && p <= 4) || passos.every((p) => p <= 0 && p >= -4);
}

/**
 * The long digit runs a clothing chat is full of and nobody is identified by:
 * sizes (`36/38/40/42`), size-quantity pairs (`38-10 40-20 42-30`), round
 * quantities in order (`100 200 300`), decimal prices (`89.90 119.90`) and years.
 * Deliberately narrow: a phone dictated in pairs may ascend, but not 4 at a time,
 * and a wrong guess here must fall on the side of masking.
 */
function ehListaDeCompras(valor: string): boolean {
  const grupos = valor.split(/\D+/).filter(Boolean);
  const n = grupos.map(Number);
  if (grupos.every((g) => ANO.test(g))) return true;
  if (grupos.length >= 4 && grupos.every((g) => g.length <= 2)) {
    if (ehEscala(n)) return true;
  }
  // `38/2 40/3 42/5`: adult sizes in order, each with its quantity.
  const tamanhos = n.filter((_, i) => i % 2 === 0);
  if (
    grupos.length >= 6 &&
    grupos.length % 2 === 0 &&
    grupos.every((g) => g.length <= 3) &&
    tamanhos.every((t, i) => t >= 34 && t <= 70 && (i === 0 || t > (tamanhos[i - 1] as number))) &&
    ehEscala(tamanhos)
  ) {
    return true;
  }
  if (
    grupos.length >= 3 &&
    n.every((v, i) => v % 10 === 0 && v <= 9990 && (i === 0 || v > (n[i - 1] as number)))
  ) {
    return true;
  }
  const precos = valor.split(/[ \-/]+/);
  return (
    precos.length >= 2 &&
    precos.some((p) => p.includes('.')) &&
    precos.every((p) => /^(?:\d{1,4}\.\d{2}|\d{1,2})$/.test(p))
  );
}

/** `medidas 90 70 100 45`, `calça 38 42 40 38`: the word before says what the run is. */
const MEDIDA_ANTES =
  /(?<!\p{L})(?:medidas?|t[óo]rax|comprimento|largura|altura|manga|quantidades?|qtde?|busto|cintura|quadril|boleto|pre[çc]os?(?: para)?|tam(?:anhos?)?|grade|numera[çc][ãa]o|cal[çc]as?|bermudas?|camisas?|camisetas?)[ :]{1,3}$/iu;
const saoMedidas = (valor: string, antes: string): boolean =>
  (MEDIDA_ANTES.test(antes) && partir(valor).every((v) => v <= 200)) ||
  // `Ref 1020 38/40/42/44`: a product and its sizes.
  (/(?<!\p{L})(?:ref(?:er[êe]ncia)?|modelo|c[óo]d(?:igo)?)[.: ]{1,3}$/iu.test(antes) &&
    /^\d{3,5}(?:\D+\d+){3,}$/.test(valor) &&
    partir(valor)
      .slice(1)
      .every((v) => v <= 70) &&
    ehEscala(partir(valor).slice(1)));

/** `2500-3000 peças`, `R$ 2500 5000`, `2024 2025`: shaped like a phone, not one. */
const naoEhFaixa: Aceita = (valor, { antes, depois }) => {
  // Anything longer than two bare groups of four has an area code or a 9.
  if (!/^\d{4}[ .,_*-]{1,4}\d{4}$/.test(valor)) return true;
  const [a = '', b = ''] = [soDigitos(valor).slice(-8, -4), soDigitos(valor).slice(-4)];
  if (ANO.test(a) && ANO.test(b)) return false;
  if (/(?:r\$|(?<!\p{L})(?:ref|modelos?))[.:]?[ \d]*$/iu.test(antes)) return false;
  const redondos = a.endsWith('00') && b.endsWith('00');
  return !(redondos && (UNIDADE_DEPOIS.test(depois) || VALOR_ANTES.test(antes)));
};

/* ---------------------------------- Phones -------------------------------- */

/** A Brazilian area code + number, with or without `+55`, the 9 and the punctuation. */
const TELEFONE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:\\+?\\s?55[ .\\-]*)?(?:[([]\\s*0?[1-9]\\d\\s*[)\\]]|0?[1-9]\\d)[ .\\-_/]{0,3}(?:9[ .\\-]?)?[2-9]\\d{3}[\\s.,_*\\-]{0,4}\\d{4}${DEPOIS}`,
  'dgu',
);
/** Without the area code, only the unambiguous spellings: `99999-9999`, `9999-9999`. */
const TELEFONE_LOCAL = new RegExp(
  `${ANTES}(?:9[ .]?)?[2-9]\\d{3}(?: ?[\\-._] ?| )\\d{4}${DEPOIS}`,
  'dgu',
);
const TELEFONE_INTERNACIONAL = new RegExp(
  `(?:\\+\\s?|(?<![\\p{L}\\p{N}]|\\d[ .\\-/])00(?=[1-9]))\\d(?:[ .\\-()]{0,3}\\d){7,14}${DEPOIS}`,
  'dgu',
);

const NUMERO_FALADO =
  '(?:zero|uma?|dois|duas|tr[êe]s|quatro|cinco|seis|meia|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento)';

function passaNoLuhn(valor: string): boolean {
  const d = soDigitos(valor);
  let soma = 0;
  for (let i = 0; i < d.length; i += 1) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    soma += n;
  }
  return soma % 10 === 0;
}

/**
 * Any number after its own name, whatever its shape: `rg 1234567`, `tel 987-6543`,
 * `rg do [CLIENTE] 123.456`.
 */
const rotulado = (rotulos: string, minimo: number): Detector =>
  porRegex(
    new RegExp(
      `(?<!\\p{L})(?:${rotulos})(?!\\p{L})[^\\d\\n\\0]{0,14}?(?:(?<=d[aeo] )\\0+ )?((?:[A-Z]{1,2}-?)?${digitos(`${minimo - 1},`, ' .,|\\-/_')}x?)`,
      'dgiu',
    ),
    (v, c) => naoEhQuantidade(v, c) && !ehListaDeCompras(v),
    1,
  );

/* ----------------------------------- Words -------------------------------- */

/**
 * Lower-case, accent-free, SAME LENGTH as the input — a match on the folded text
 * must point at the original characters.
 */
function dobrar(texto: string): string {
  let saida = '';
  for (let i = 0; i < texto.length; i += 1) {
    const c = texto[i] as string;
    const dobrado = c.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    saida += dobrado.length === 1 ? dobrado : c;
  }
  return saida;
}

const conjunto = (palavras: string): ReadonlySet<string> =>
  new Set(dobrar(palavras).trim().split(/\s+/));

const CONECTIVOS = conjunto('da de do das dos e di del');

/**
 * Words that follow a greeting, an introduction or a street word without being a
 * name. Also skipped inside known names: an account called "Loja Vendas" must not
 * delete "loja" from every chat.
 */
const PALAVRAS_COMUNS = conjunto(`
  a o as os um uma uns umas eu voce voces vc vcs ele ela eles elas nos me te se lhe meu minha meus
  minhas seu sua seus suas nosso nossa esse essa esses essas este esta estes estas isso isto aquele
  aquela que quem qual quais quando quanto quanta quantos quantas como onde porque por para pra pro
  com sem sob sobre ate em no na nos nas num numa ao aos mas ou se ja ainda agora hoje ontem amanha
  aqui ali la entao tambem muito muita mais menos bem bom boa bons boas dia tarde noite sim nao tudo
  todo toda todos todas algum alguma nenhum nada certo certa ok blz beleza perfeito perfeita otimo
  otima claro obrigado obrigada obg valeu desculpa desculpe favor gentileza grato grata oi ola opa
  tem tenho temos tinha tiver teria ter e eh era foi sera ser sou somos sao esta estao estou estava
  fica ficou ficam ficar vai vou vamos vao ir quer quero queria querem queremos gostaria gostaríamos
  gostei gosto amei adorei pode posso podem podemos poderia preciso precisa precisamos precisava faz
  fazem fazemos fazer fiz fez manda mande mandar mandei envia enviar enviei enviou recebi recebeu
  receber chegou chega chegar comprei comprar compra compramos comprou vi ver vejo viu vendo sei sabe
  saber segue seguem deu dar da deve acho achei passar passa passo trocar troca devolver devolucao
  aguardo aguardando verificar verifico consultar falar falo fala trabalha trabalham trabalho atende
  atendem entrega entregam entregar tudo bem interesse interessado interessada informacao informacoes
  duvida duvidas ajuda ajudar catalogo orcamento orcamentos pedido pedidos frete preco precos valor
  valores tamanho tamanhos tam numeracao medida medidas estoque prazo nota fiscal pagamento boleto pix
  cartao link site foto fotos video cor cores modelo modelos produto produtos item itens peca pecas
  calca calcas camisa camisas camiseta camisetas uniforme uniformes bermuda bermudas jaqueta jaleco
  jalecos bordado bordar loja lojas empresa suporte setor equipe atendimento atendente vendedor
  vendedora venda vendas cliente clientes conversa titulo gerente dono dona responsavel comprador
  gente pessoal moca moco senhor senhora amigo amiga querido querida nome numero cpf cnpj rg cep
  endereco telefone celular email whatsapp cadastro dado dados completo completa tras frente lado cima
  baixo principal proxima proximo mesma mesmo casa fim final nova novo outra outro virtual assistente
  bairro bairros cidade cidades regiao centro feliz natal ano pascoa parabens infelizmente ainda alo
  alguem conseguiu consegue consigo confere confirma confirmado combinado fechado entendi depende
  pronto pronta prontinho passando conseguem conseguimos estamos urgente reembolso revendedor
  revendedora cupom show joia maravilha legal fechou tranquilo imagina disponivel saiu saindo prazer
  seja sejam vindo vinda aguarde aguardamos fizemos fechar trabalhamos enviamos entregamos atendemos
  recebemos verifiquei existe teriam faria fariam podiam queriam procuro pedindo vendendo precisam
  aproveitando lembrando confirmando segunda terca quarta quinta sexta sabado domingo financeiro
  comercial expedicao producao sistema teste admin recepcao mercadoria pacote encomenda material
  faco tive tentei cheguei voltei busco perdi paguei mudei esqueci encontrei vim moro procurei efetuei
  realizei acabei necessito solicito pretendo desejo peco informo informamos possui possuem existem
  aceitam aceitamos vendem chegaram conseguiram teve houve seria estarei referente conforme devido
  desde previsao retornando exato certeza aprovado autorizado conferido faturado postado separado
  anotado recebido cancelado portaria mei gerencia prezados meninas primeira primeiro rh pessoa
  sai custa fica quantidade quantidades polo polos gola manga tecido tecidos algodao malha brim bordados estampa
  estampas logo logomarca arte sms codigo senha conta agencia banco
`);

/** Never masked as part of a known name: without them no address rule can start. */
const PALAVRAS_DE_RUA = conjunto(
  'rua avenida travessa alameda vila jardim praca rodovia estrada quadra residencial condominio',
);

/**
 * Who somebody is, not what they are called. Skipped, never a stop: "é o porteiro"
 * keeps its words and "é o porteiro Valdir" loses the name.
 */
const PAPEIS = conjunto(`professora professor enfermeira enfermeiro tecnica tecnico medica medico
  dentista porteiro porteira zelador zeladora sindico sindica motorista motoboy uber transportadora
  secretaria secretario nutricionista costureira esposa esposo marido mulher noiva noivo namorada
  namorado mae pai filha filho irma irmao socia socio sogra sogro tia tio prima primo vizinha vizinho
  aluna aluno funcionario funcionaria proprietaria proprietario autonoma autonomo lojista rapaz`);
const PAPEL =
  '(?:espos[oa]|marido|mulher|noiv[oa]|namorad[oa]|m[ãa]e|pai|filh[oa]|irm(?:ão|ã|ao|a)|s[óo]ci[oa]|sogr[oa]|ti[oa]|prim[oa]|vizinh[oa]|porteir[oa]|zelador|funcion[áa]ri[oa]|motorista|motoboy)(?!\\p{L})';

/** Names that are also a colour or an adjective: masked only with a capital. */
const NOMES_AMBIGUOS = conjunto(
  'rosa branca branco clara lima violeta celeste marinho preto pinto',
);

/**
 * What an introduction introduces: up to five words, stopping at the first one
 * that is no name. `capital` asks each for a capital letter, for the
 * introductions that also start other things ("sou a favor").
 */
function nomeDepoisDe(introducao: RegExp, capital: boolean): Detector {
  const palavra = /[\p{L}][\p{L}'’]*/uy;
  return (texto) => {
    const gritado = !/\p{Ll}/u.test(texto);
    const trechos: Trecho[] = [];
    for (const m of texto.matchAll(introducao)) {
      const inicio = m.index + m[0].length;
      let fim = inicio;
      let pos = inicio;
      for (let n = 0; n < 5; ) {
        palavra.lastIndex = pos;
        const p = palavra.exec(texto)?.[0];
        // "Oi R$ 10" introduces a price.
        if (p === undefined || texto[pos + p.length] === '$') break;
        const dobrada = dobrar(p);
        const conectivo = pos > inicio && CONECTIVOS.has(dobrada);
        if (!conectivo && !PAPEIS.has(dobrada)) {
          if (PALAVRAS_COMUNS.has(dobrada) || (capital && !/^\p{Lu}/u.test(p))) break;
          fim = pos + p.length;
          n += 1;
        }
        pos += p.length;
        if (texto[pos] !== ' ') break;
        pos += 1;
      }
      if (fim === inicio) continue;
      // After "Olá!" a capital only starts a sentence, and in a SHOUTED message it
      // says nothing at all: there, only a name standing alone counts.
      const incerto = capital && (gritado || /[!.?]\s*$/.test(m[0]));
      if (incerto && !/^ ?(?:[,.!\n]|$)/.test(texto.slice(fim, fim + 2))) continue;
      trechos.push([inicio, fim]);
    }
    return trechos;
  };
}

const introducao = (frases: readonly string[], fim: string): RegExp =>
  new RegExp(`(?<!\\p{L})(?:${frases.join('|')})${fim}`, 'gimu');

/* --------------------------------- Addresses ------------------------------ */

/** Street words that mean nothing else. */
const LOGRADOURO =
  /(?<!\p{L})(?:(?:(?<!de )rua|avenida|av|avda|ave|avn|travessa|alameda|rodovia|viela|servid[ãa]o|loteamento|ladeira|beco)(?:\/\p{L}{1,3})?(?![\p{L}\p{N}])[ \t.:,*_]{1,4}|(?:r|trav|al|rod|estr?|p[çc]a(?=\. ?d[aeo]))\.[ \t*_]{0,3})/giu;
/** Then: a house number nearby, or a capitalised name — to the end of the line. */
const RESTO_DO_ENDERECO = /(?:(?=[^\n]{1,60}?\d)|(?=\p{Lu}))[^\n]{1,160}/uy;

/** Saints name streets and neighbourhoods; any other "são" is the verb. */
const SANTO =
  '(?:jo[ãa]o|jos[ée]|paulo|pedro|judas|francisco|sebasti[ãa]o|jorge|bento|miguel|crist[óo]v[ãa]o|geraldo|louren[çc]o|carlos|lu[íi][sz]|vicente|marcos|mateus|lucas|roque|caetano|bernardo|domingos|gabriel|rafael|gon[çc]alo|benedito|conrado|dimas)(?!\\p{L})';
/** Neighbourhoods that start with an ordinary word. */
const LINHA_DE_BAIRRO = new RegExp(
  `^ *(?:bairro +)?(?:s[ãa]o ${SANTO}|(?:boa (?:vista|viagem|esperan[çc]a)|bom (?:retiro|jesus|pastor|fim)|casa (?:verde|branca|forte|amarela)|cidade (?:nova|jardim|alta))(?!\\p{L}))`,
  'iu',
);
/** "trabalho na rua, preciso de 10 camisas": the first number is a quantity. */
const SEGUE_QUANTIDADE = new RegExp(`^(?:(?=[\\p{Ll}\\0])[^\\d\\n]{1,60})?\\d+ ?${UNIDADE}`, 'u');

/** One word of a street name. The excluded ones show the number is about something else. */
const PALAVRA_DE_RUA = `(?!(?:tam|tamanhos?|numera[çc][ãa]o|modelos?|polegadas|precis\\p{L}*|quero|quer\\p{L}*|tem|temos|ref|somos|s[ãa]o(?! ${SANTO})|at[ée]|sai|custa|fica|shorts?|cal[çc]as?|camis\\p{L}*|pagamento|prazo|frete|pedido|mesmo|para|pra|com|sim|n[ãa]o|acima|entreg\\p{L}*|troc\\p{L}*|dia|semana)(?!\\p{L}))[\\p{L}'.º°]+`;
/** Street words that ARE something else ("quadra", "vila", "r"): they need name AND number. */
const LOGRADOURO_FRACO = new RegExp(
  `(?<!\\p{L})(?:(?:r|al|trav|tv|rod|estr?|estrada|pra[çc]a|jd|jardim|vl|vila|cond|condom[íi]nio|residencial|ed|edif[íi]cio|ch[áa]cara|s[íi]tio|fazenda|quadra|qd|bairro)|(?:largo|p[çc]a)(?= d[aeo]))(?!\\p{L})[ \\t.:,]{1,3}` +
    `((?=[^\\n\\d]*\\p{L}{3})(?:${PALAVRA_DE_RUA}[ ,]{1,3}){1,6}(?:km )?\\d{1,5}(?!\\d| ?${UNIDADE})[^\\n]{0,120})`,
  'dgiu',
);

/** `moro na rua augusta`, no number: only the words of the name, never the whole line. */
const RUA_SEM_NUMERO =
  /(?<!\p{L})(?:rua|avenida|av|alameda|travessa|bairro)(?:\. ?| +)(?:d[aeo]s? +)?/giu;

const COMPLEMENTO =
  '(?:ap(?:to|artamento)?|bloco|bl|lote|lt|qd|quadra|torre|casa|sala|andar|ql|sq[ns]|km)';
/** `apto 45 bl 2`, `qd 5 lt 12`, `n 123 fundos` — enough on their own. */
const COMPLEMENTOS = porRegex(
  new RegExp(
    `(?<!\\p{L})(?:${COMPLEMENTO}[ .:#nº°]{0,4}(?:\\d{1,5}[a-z]?|(?<=(?:bloco|bl|torre|quadra|qd)[ .:]{1,2})[b-df-np-z])(?![\\p{L}\\p{N}])|n(?:[º°.]|[úu]mero)? ?\\d{1,5}(?=[ ,]+(?:fundos|${COMPLEMENTO})(?!\\p{L}| bem))|q\\.? ?\\d{1,3}[ ,]+l(?:t|ote)?\\.? ?\\d{1,4}(?!\\d))`,
    'dgiu',
  ),
  // "camisa casa 10" is a football shirt.
  (v, c) => naoEhQuantidade(v, c) && !/(?:camisas?|uniforme) $/iu.test(c.antes),
);

const LINHA_DE_COMPLEMENTO = new RegExp(
  `^[^\\p{L}\\p{N}]*(?:(?:n(?:[º°.]|[úu]mero)?|${COMPLEMENTO})[ .:º°]{0,3}[\\da-z]{1,5}(?![\\p{L}\\p{N}])|fundos|\\d{1,5}[ .]*(?:,|$|[ -]+(?:fundos|${COMPLEMENTO})(?!\\p{L})))`,
  'iu',
);
const LINHA_CURTA = /^ *[\p{L}'.]+(?:[ ,/-]+[\p{L}'.]+){0,3} *[.,]? *$/u;
const COMECA_COM_UNIDADE = new RegExp(`^ *${UNIDADE}`, 'iu');

/** Addresses are often typed one piece per line: number, neighbourhood, city. */
function linhasSeguintes(texto: string, inicio: number, fim: number): number {
  let ate = fim;
  for (let n = 0; n < 4 && texto[ate] === '\n'; n += 1) {
    const quebra = texto.indexOf('\n', ate + 1);
    const linha = texto.slice(ate + 1, quebra === -1 ? undefined : quebra);
    const primeira = dobrar(/\p{L}+/u.exec(linha)?.[0] ?? '');
    const continua =
      LINHA_DE_COMPLEMENTO.test(linha) ||
      (/\d/.test(texto.slice(inicio, ate)) &&
        linha.length <= 40 &&
        LINHA_CURTA.test(linha) &&
        (primeira === 'centro' || LINHA_DE_BAIRRO.test(linha) || !PALAVRAS_COMUNS.has(primeira)) &&
        !COMECA_COM_UNIDADE.test(linha));
    if (!continua) break;
    ate += 1 + linha.length;
  }
  return ate;
}

const ENDERECO: Detector = (texto) => {
  const trechos: Trecho[] = [];
  const incluir = (de: number, ate: number): void => {
    trechos.push([de, linhasSeguintes(texto, de, ate)]);
  };
  for (const m of texto.matchAll(LOGRADOURO)) {
    const depois = m.index + m[0].length;
    if (/(?<!\p{L})(?:na|pela) $/iu.test(texto.slice(Math.max(0, m.index - 6), m.index))) {
      if (SEGUE_QUANTIDADE.test(texto.slice(depois, depois + 80))) continue;
    }
    RESTO_DO_ENDERECO.lastIndex = depois;
    const resto = RESTO_DO_ENDERECO.exec(texto);
    if (resto) incluir(resto.index, resto.index + resto[0].length);
  }
  for (const [de, ate] of porRegex(LOGRADOURO_FRACO, undefined, 1)(texto)) incluir(de, ate);
  for (const [de, ate] of nomeDepoisDe(RUA_SEM_NUMERO, false)(texto)) incluir(de, ate);
  return trechos;
};

/* ----------------------------------- Forms -------------------------------- */

/** Labels people fill in when asked for their data ("Nome completo: …"). */
const ROTULOS =
  '(?:(?:seu |meu )?nome|raz[ãa]o social|respons[áa]vel|destinat[áa]rio|recebedor|quem (?:vai )?recebe(?:r)?|endere[çc]o|logradouro|rua(?:\\/av)?|bairro|cidade|munic[íi]pio|compl(?:emento)?|ponto de refer[êe]ncia|cpf|cnpj|rg|cep|e-?mail|telefone|tel|celular|whats(?:app)?|contato|data de nasc\\p{L}*|dt\\.? nasc\\p{L}*|nascimento|ap(?:to|artamento)?|bloco|lote)';
/** Labels that also start ordinary sentences: only with the colon right after them. */
const ROTULOS_ESTRITOS =
  '(?:end|cliente|titular(?: d[ao] (?:conta|cart[ãa]o))?|favorecid[oa]|benefici[áa]ri[oa]|pagador|remetente|solicitante|comprador|portador|empresa|m[ãa]e|recebe)';
/** `Nome da cor: azul`, `Lote mínimo: 50`: a label, but not of a person. */
const NAO_E_DE_PESSOA =
  '(?! (?:m[íi]nimo|com \\d|d[aeo] (?:cor|modelo|produto|arte|estampa|tecido|pe[çc]a)))';
const COMECO_DE_LINHA = '^[^\\p{L}\\n\\0]*';
const ROTULO_NA_LINHA = new RegExp(
  `${COMECO_DE_LINHA}(?:${ROTULOS}(?!\\p{L})${NAO_E_DE_PESSOA}[^:;=\\n\\0]{0,30}[:;=]|(?:${ROTULOS}|${ROTULOS_ESTRITOS})[*_~]*(?: ?:| -(?= )))`,
  'gimu',
);
/** "Oi, segue: Nome: … Bairro: …": several on one line. */
const ROTULO_NO_MEIO = new RegExp(
  `(?<!\\p{L})(?:${ROTULOS}|${ROTULOS_ESTRITOS})[*_~]{0,2} ?:`,
  'giu',
);
/** `NOME CARLOS LIMA`, no separator at all: believed only among other such lines. */
const LINHA_SEM_SEPARADOR =
  /^[^\p{L}\n\0]*(?:nome(?: completo)?|bairro|cidade|endere[çc]o|cliente|empresa|cpf|cnpj|rg|cep|e-?mail|tel(?:efone)?|celular|rua) +(?=[\p{L}\d\0])/gimu;
const PEDE_VALOR = /(?:nome|bairro|cidade|endere[çc]o|cliente|empresa)/iu;

/** What follows a label in a policy, a price or an instruction instead of an answer. */
const NAO_PREENCHE = conjunto(`para pedir confirmar necessario necessaria entregamos atendemos
  precisamos preciso nao so seg favor informar obrigatorio opcional qual quais quem como vou manda
  mande pode sempre somente apenas todos todas conferir perguntar precisa quero queria gostaria bordado bordar`);
/** "o mesmo do cadastro", "depois eu mando": no answer, unless a name or number follows. */
const NAO_RESPONDE =
  conjunto(`mesmo mesma igual ja depois esse horario atendimento levar retirar quer
  isento nenhum obrigatorio obrigatoria`);
const PRECO_OU_QUANTIDADE = new RegExp(`^(?:r\\$|\\d+[.,]\\d{2}(?!\\d)|\\d+ ?${UNIDADE})`, 'iu');

const primeiraPalavra = (v: string): string =>
  (dobrar(v).match(/\p{L}+/gu) ?? []).find((p) => !CONECTIVOS.has(p)) ?? '';

function ehValor(v: string): boolean {
  if (!/[^\s\0*_~]/.test(v) || PRECO_OU_QUANTIDADE.test(v)) return false;
  // "Endereço: qual é o de vocês?" is a question, not an answer.
  if (/\? *$/.test(v) && !/\d/.test(v)) return false;
  // The store's own template: "Endereço: rua, número, bairro".
  if (/^rua *,/iu.test(v)) return false;
  if (NAO_PREENCHE.has(dobrar(/^\p{L}+/u.exec(v)?.[0] ?? ''))) return false;
  return (
    /\d{3}|(?<=.)\p{Lu}\p{L}/u.test(v) ||
    !NAO_RESPONDE.has(dobrar(/^(?:[oaé] +)?(\p{L}+)/iu.exec(v)?.[1] ?? ''))
  );
}

/**
 * The values of a filled-in form. The label stays, so the turn still reads, and a
 * BLANK form — the store asking for the data — is left whole.
 */
const FORMULARIO: Detector = (texto) => {
  /** Where each label starts, and where its value does. */
  const rotulos = new Map<number, number>();
  const naLinha = new Set<number>();
  for (const m of texto.matchAll(ROTULO_NA_LINHA)) {
    rotulos.set(m.index + m[0].length, m.index);
    naLinha.add(m.index + m[0].length);
  }
  for (const m of texto.matchAll(ROTULO_NO_MEIO)) {
    const valor = m.index + m[0].length;
    if (!rotulos.has(valor)) rotulos.set(valor, m.index);
  }
  const ordenados = [...rotulos].sort((a, b) => a[0] - b[0]);
  const trechos: Trecho[] = [];
  const incluir = (de: number, limite: number): boolean => {
    const quebra = texto.indexOf('\n', de);
    const bruto = texto.slice(de, Math.min(limite, quebra === -1 ? texto.length : quebra));
    const inicio = de + (/^[\s*_~]*/.exec(bruto)?.[0].length ?? 0);
    const valor = bruto.slice(inicio - de).replace(/[ ,;*_~-]+$/, '');
    if (valor === '') return false;
    if (ehValor(valor)) trechos.push([inicio, inicio + valor.length]);
    return true;
  };
  for (const [i, [de]] of ordenados.entries()) {
    const proximo = ordenados[i + 1]?.[1] ?? texto.length;
    if (incluir(de, proximo) || !naLinha.has(de)) continue;
    // Nothing on the label's own line: the answer may be on the next one.
    const quebra = texto.indexOf('\n', de);
    const linha = quebra === -1 ? '' : (texto.slice(quebra + 1).split('\n', 1)[0] ?? '');
    if (quebra !== -1 && quebra + 1 < proximo && !/^[^:\n]{2,40}: *$/.test(linha)) {
      incluir(quebra + 1, proximo);
    }
  }

  const soltas = [...texto.matchAll(LINHA_SEM_SEPARADOR)];
  for (const m of soltas) {
    const de = m.index + m[0].length;
    const completo = /nome completo/iu.test(m[0]);
    if (!completo && (soltas.length < 2 || !PEDE_VALOR.test(m[0]))) continue;
    const resto = texto.slice(de).split('\n', 1)[0] ?? '';
    if (/^e /i.test(resto)) continue;
    const primeira = primeiraPalavra(resto);
    if (primeira === 'centro' || (primeira !== '' && !PALAVRAS_COMUNS.has(primeira))) {
      incluir(de, texto.length);
    }
  }
  return trechos;
};

/* ---------------------------------- The list ------------------------------ */

const PROVEDOR = '(?:gmail|hotmail|outlook|yahoo|icloud|live|uol|bol|terra|msn)';

/**
 * `47 98172 1026-ana@…`: the address starts by eating the end of a phone, and the
 * start of the phone would be left for no detector. It goes along.
 */
const comInicioDoNumero =
  (emails: Detector): Detector =>
  (texto) =>
    emails(texto).map(([de, ate]) => {
      const antes = /^\d/.test(texto.slice(de, de + 1))
        ? /(?:\d[ .()-]{0,3}){2,}$/.exec(texto.slice(Math.max(0, de - 24), de))
        : null;
      return [de - (antes?.[0].length ?? 0), ate];
    });

const DOCUMENTO =
  '(?:\\d{3}\\.?\\d{3}\\.?\\d{3}[- ]?\\d{2}|\\d{2}\\.?\\d{3}\\.?\\d{3}/?\\d{4}-?\\d{2}|\\d{1,2}\\.\\d{3}\\.\\d{3}-?[\\dx])(?![\\p{L}\\p{N}])';
const NOME_E_DOCUMENTO = new RegExp(
  `^[ *_]*(\\p{L}[\\p{L}'’]+(?: (?!(?:cpf|cnpj|rg)(?!\\p{L}))\\p{L}[\\p{L}'’]*){1,5})([ ,*_-]*\\n[ *_]*|[ ,-]{1,3})(?:(?:cpf|cnpj|rg)(?!\\p{L})[ :.-]*)?${DOCUMENTO}`,
  'dgimu',
);
const NAO_E_NOME = conjunto(`razao social inscricao estadual municipal solicitado emitir faturar
  faturamento isento chave titular azul marinho cinza verde vermelho vermelha amarelo comprovante anexo
  dados abaixo segue`);
/**
 * `Ana Souza` right above, or beside, a CPF: the usual answer to "me passa nome, CPF
 * e endereço". Nobody introduced the name; the document next to it does.
 */
const NOME_COM_DOCUMENTO: Detector = (texto) =>
  [...texto.matchAll(NOME_E_DOCUMENTO)].flatMap((m) => {
    const palavras = (m[1] ?? '').split(' ').filter((p) => !CONECTIVOS.has(dobrar(p)));
    const comum = palavras
      .map(dobrar)
      .some((p) => PALAVRAS_COMUNS.has(p) || PALAVRAS_DE_RUA.has(p) || NAO_E_NOME.has(p));
    const outraLinha = (m[2] ?? '').includes('\n');
    const trecho = m.indices?.[1];
    if (!trecho || palavras.length < 2 || comum) return [];
    return outraLinha || palavras.every((p) => /^\p{Lu}/u.test(p)) ? [trecho] : [];
  });

/** Lengths of the digit groups: `529.982.247-25` is `3,3,3,2`. */
const partes = (v: string): string =>
  v
    .split(/\D+/)
    .map((g) => g.length)
    .join();
/** `3,8` is the end of a CEP and a phone that happen to pass the check. */
const FORMAS_DE_CPF = new Set(['11', '9,2', '3,3,3,2', '6,3,2', '3,3,5', Array(11).fill(1).join()]);

/** Fixed order: the first detector to claim a character names it. */
const DETECTORES: ReadonlyArray<readonly [CategoriaDadoPessoal, Detector]> = [
  // Text our own importer writes for a shared contact or pin: all of it is data.
  ['campo', porRegex(/^(?:Contato compartilhado|Localização):\n([\s\S]+)/dgu, undefined, 1)],
  // PIX "copia e cola" (EMV payload) carries a name and may be broken in lines.
  ['pix', porRegex(/00020[01]\s?\d{2}[\s\S]{20,600}?6304[0-9A-F]{4}/dgiu)],
  ['pix', porRegex(/00020[01]\s?\d{2}[^\n]{4,}(?:\n[^\n]*\d{4}[^\n]*)*/dgu)],
  [
    'pix',
    porRegex(
      /(?<![\p{L}\p{N}])[0-9a-f]{8}(?:[-\s]{0,2}[0-9a-f]{4}){3}[-\s]{0,2}[0-9a-f]{12}(?![\p{L}\p{N}])/dgiu,
    ),
  ],
  [
    'email',
    comInicioDoNumero(
      porRegex(
        /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/dgu,
      ),
    ),
  ],
  // Phone keyboards add spaces; then only a real ending tells it from "insta @maria.silva".
  [
    'email',
    porRegex(
      /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+ ?@ ?[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:com|net|org|br|shop|app)(?!\p{L})/dgiu,
    ),
  ],
  // Dictated, whatever the domain.
  [
    'email',
    porRegex(
      /(?<![\p{L}\p{N}._-])[\p{L}\p{N}._-]+(?: (?:ponto|underline|tra[çc]o) [\p{L}\p{N}]+){0,3} arroba [\p{L}\p{N}-]+(?:(?: ?ponto |\.)[\p{L}]{2,4}(?!\p{L})){1,3}/dgiu,
    ),
  ],
  // Without the ending: a known provider is proof enough.
  [
    'email',
    porRegex(
      new RegExp(
        `(?<![\\p{L}\\p{N}._%+-])[\\p{L}\\p{N}._%+-]+\\s{0,2}(?:@|[([]?(?:arroba|at)[)\\]]?)\\s{0,2}${PROVEDOR}(?!\\p{L})(?:\\s?(?:[.,]|ponto)?\\s?(?:com?|net|br)(?!\\p{L}))*`,
        'dgiu',
      ),
    ),
  ],
  ['link', porRegex(/(?:https?:\/\/|www\.)\S+/dgiu)],
  // Mistyped (`maria@hotmailcom`, `ana@loja,com,br`): the letter glued before `@`
  // tells it from "insta @maria".
  [
    'email',
    porRegex(
      /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]*[\p{L}\p{N}]@[\p{L}\p{N}](?:[\p{L}\p{N}.,-]*[\p{L}\p{N}])?(?: ?\.(?:com|net|org|br)(?:\.br)?(?!\p{L}))?/dgiu,
    ),
  ],
  [
    'link',
    porRegex(
      /(?<![\p{L}\p{N}@.])(?:[\p{L}\p{N}-]+\.){1,4}(?:com|br|me|gl|ly|net|org|app|link|gle|io|co|store|shop|site|page)\/\S+/dgiu,
    ),
  ],
  ['boleto', porRegex(new RegExp(`${ANTES}${digitos('46,47', '\\s.\\-/')}${DEPOIS}`, 'dgu'))],
  ['nome', NOME_COM_DOCUMENTO],
  // As a bank receipt prints it: `***.982.247-**`.
  ['cpf', porRegex(/[*•x]{3}\.?\d{3}\.\d{3}-?[*•x]{2}/dgiu)],
  [
    'cnpj',
    porRegex(
      new RegExp(
        `${ANTES}[\\dA-Z]{2}[.]?[\\dA-Z]{3}[.]?[\\dA-Z]{3}[/]?[\\dA-Z]{4}-?\\d{2}${DEPOIS}`,
        'dgiu',
      ),
      // Punctuated like one ⇒ masked even with a wrong check digit.
      (v) => /^.{2}\..{3}\..{3}\/.{4}-\d{2}$/.test(v) || validateCNPJ(normalizeDocumento(v)),
    ),
  ],
  [
    'cnpj',
    porRegex(emGrupos('\\d{2}S\\d{3}S\\d{3}S\\d{4}S\\d{2}'), (v) => validateCNPJ(soDigitos(v))),
  ],
  [
    'cpf',
    porRegex(
      emGrupos('\\d{3}S\\d{3}S\\d{3}S\\d{2}|\\d(?:[ .\\-]\\d){10}'),
      (v, { antes, depois }) =>
        /^\d{3}\.\d{3}\.\d{3}[-./ ]\d{2}$/.test(v) ||
        // `58.317-917 - 96001`: glued to more digits, it is a piece of something else.
        (!/\d[.-]$/.test(antes) &&
          !/^[.-]\d/.test(depois) &&
          FORMAS_DE_CPF.has(partes(v)) &&
          validateCPF(soDigitos(v)) &&
          !ehListaDeCompras(v)),
    ),
  ],
  ['rg', porRegex(new RegExp(`${ANTES}\\d{1,2}\\.\\d{3}\\.\\d{3}[\\- ]?[\\dx]${DEPOIS}`, 'dgiu'))],
  ['cartao', porRegex(/(?<![\p{L}\p{N}])\d{14,19}(?![\p{L}\p{N}])/dgu, passaNoLuhn)],
  // Only the shapes a card is printed in. ⚠️ Two phones in a row are 22 digits, and
  // ANY fourteen of them pass this check one time in ten.
  [
    'cartao',
    porRegex(
      /(?<![\p{L}\p{N}]|\d[ .\-/])(?:\d{4}[\s.,_*\-]{1,3}\d{4}[\s.,_*\-]{1,3}\d{4}[\s.,_*\-]{1,3}\d{4}|\d{4}[ .\-]\d{6}[ .\-]\d{4,5})(?![\p{L}\p{N}]|[ .\-]\d{4}(?!\d))/dgu,
      (v) => !ehListaDeCompras(v) && (passaNoLuhn(v) || /^[\d .\-_]+$/.test(v)),
    ),
  ],
  [
    'cartao',
    porRegex(
      /(?<!\p{L})(?:cv[vc](?: do cart[ãa]o)?|c[óo]d(?:igo)?\.? (?:de )?seg(?:uran[çc]a)?)[^\d\n\0]{0,5}(\d{3,4})(?!\d)/dgiu,
      undefined,
      1,
    ),
  ],
  // The code after the expiry: `4111 1111 1111 1111 08/29 123`. The card is NULs by
  // now, and as long as a card: a placeholder of an earlier pass is shorter.
  [
    'cartao',
    porRegex(
      /\0{14}[^\d\n\0]{0,12}(?:0[1-9]|1[0-2])\/?\d{2}[^\d\n\0]{1,12}(\d{3,4})(?!\d)/dgu,
      naoEhQuantidade,
      1,
    ),
  ],
  // Cards of other kinds and fiscal keys, in groups of four. A phone or a CEP rule
  // would take two groups out of the middle and leave the rest.
  [
    'numero',
    porRegex(
      /(?<![\p{L}\p{N}]|\d[ .-])\d{3,4}(?:[ .-]\d{4}){2,11}(?:[ .-]\d{1,4})?(?![\p{L}\p{N}])/dgu,
      (v) => !ehListaDeCompras(v),
    ),
  ],
  [
    'senha',
    porRegex(
      /(?<!\p{L})senha(?: d[aeo] \p{L}+(?: \p{L}+)?)?(?: (?:é|eh|e))?[ :=-]{1,3}(?=\S*\d)(\S+)/dgiu,
      undefined,
      1,
    ),
  ],
  ['senha', porRegex(/(?<!\p{L})(?:senha|password) ?: ?(\S+) *$/dgimu, undefined, 1)],
  [
    'senha',
    porRegex(
      /(?<!\p{L})c[óo]digo(?: \p{L}+){0,4} (?:verifica[çc][ãa]o|sms|acesso)[ :é]{1,4}(\d{4,8})(?!\d)/dgiu,
      undefined,
      1,
    ),
  ],
  [
    'banco',
    porRegex(
      /(?<!\p{L})(?:ag(?:[êe]ncia)?|conta(?: corrente| poupan[çc]a)?|c\/?c|cta|poupan[çc]a)(?!\p{L})(?:[ .:nº°/()-]|é|eh|n[úu]mero|corrente|poupan[çc]a|(?:do )?banco do brasil|ita[úu]|bradesco|santander|caixa|nubank|inter|sicredi|sicoob){1,8}(\d(?:[./-]?\d){2,}(?:-x)?)(?![\p{L}\p{N}]|,\d{2}(?!\d))/dgiu,
      naoEhQuantidade,
      1,
    ),
  ],
  // Further away, only a number with its check digit: "a conta em 10x" is a price.
  [
    'banco',
    porRegex(
      /(?<!\p{L})(?:ag[êe]ncia|conta|cta|poupan[çc]a)(?!\p{L})[^\d\n\0]{0,20}(?:(?<=d[aeo] )\0+ )?(\d[\d.]{2,}-[\dx])(?![\p{L}\p{N}])/dgiu,
      undefined,
      1,
    ),
  ],
  ['data', porRegex(/(?<!\d)\d{1,2}[/.-]\d{1,2}[/.-](?:19|20)\d{2}(?!\d)/dgu)],
  ['data', porRegex(/(?<!\d)(?:19|20)\d{2}-\d{2}-\d{2}(?!\d)/dgu)],
  [
    'data',
    porRegex(
      /(?<!\p{L})(?:nasc\p{L}*|dn)[^\d\n\0]{0,12}(\d{1,2}[/. -]?\d{1,2}[/. -]?(?:\d{4}|\d{2}))(?!\d)/dgiu,
      undefined,
      1,
    ),
  ],
  [
    'data',
    porRegex(
      /(?<!\d)\d{1,2}º? de (?:jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)\p{L}*(?: de)? (?:19|20)\d{2}(?!\d)/dgiu,
    ),
  ],
  // Coordinates: a pin on somebody's door.
  ['endereco', porRegex(/-?\d{1,2}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}/dgu)],
  ['endereco', ENDERECO],
  ['endereco', COMPLEMENTOS],
  [
    'endereco',
    porRegex(
      /(?<!\p{L})(?:pra[çc]a|p[çc]a) (d[aeo]s? [\p{L}'.]+[ ,]{1,3}\d{1,5})(?!\d)/dgiu,
      naoEhQuantidade,
      1,
    ),
  ],
  ['endereco', porRegex(/^[^\p{L}\n]*n(?:[º°]|[úu]mero) ?[:-] ?(\d{3,5}) *$/dgimu, undefined, 1)],
  [
    'endereco',
    porRegex(
      new RegExp(
        `(?<!\\p{L})(?:endere[çc]o(?: (?:d[aeo]|para|completo|novo)(?!\\p{L})(?: (?:entrega|empresa|loja|casa))?)?|end(?=[.: -]))[ *_]*(?:[:.-]|(?:é|eh|e)(?: n[ao])?(?!\\p{L}))?[ \\n*_]*((?=[^\\n\\d]*\\p{L}{3})(?:${PALAVRA_DE_RUA}[ ,]{1,3}){1,7}\\d{2,5}(?!\\d| ?${UNIDADE})[^\\n?]{0,120})(?!\\?)`,
        'dgiu',
      ),
      undefined,
      1,
    ),
  ],
  // Two or more capitalised words and a house number: "é na Getúlio Vargas, 2300",
  // "Marechal Deodoro nº 630, Centro".
  [
    'endereco',
    porRegex(
      /(?<!\p{L})(?:[Ee]ntregar?(?: n[ao]|:)|[Éé] n[ao]|[Mm]oro n[ao]) ((?:\p{Lu}[\p{L}'.]+[ ,]{1,2}(?:d[aeo]s? )?){1,5}(?:n[º°.] ?)?\d{1,5}(?!\d)[^\n?]{0,80})/dgu,
      naoEhQuantidade,
      1,
    ),
  ],
  [
    'endereco',
    porRegex(
      /(?<!\p{L})(?!Pedido|Nota|Tamanho|Modelo|Chamado|Protocolo|Cami|Cal[çc]|Polo|Ref|Item|Lote|Art)(?:\p{Lu}[\p{L}'.]+[ ,]{1,2}(?:d[aeo]s? )?){2,5}(?:n[º°] ?\d{1,5}(?!\d)|\d{1,5}(?=[ ,-]{1,3}(?:[Cc]entro|[Bb]airro|[Jj]ardim|[Vv]ila|[Aa]pto|CEP|cep)))[^\n?]{0,80}/dgu,
    ),
  ],
  ['telefone', porRegex(TELEFONE_INTERNACIONAL)],
  ['cep', porRegex(new RegExp(`${ANTES}\\d{2}\\.?\\d{3}(?:[-_ ]| - )\\d{3}${DEPOIS}`, 'dgu'))],
  ['cep', rotulado('cep', 5)],
  [
    'telefone',
    porRegex(
      TELEFONE,
      (v, c) =>
        naoEhFaixa(v, c) &&
        // `98133-5560 97116-7494`: that 55 ends the first phone, it opens no other.
        !(v.startsWith('55') && /\d[ .\-/]{1,3}$/.test(c.antes)),
    ),
  ],
  ['telefone', porRegex(TELEFONE_LOCAL, naoEhFaixa)],
  ['telefone', rotulado('tel(?:efone)?|fone|zap|whats(?:app)?|cel(?:ular)?|ramal', 6)],
  [
    'telefone',
    porRegex(
      new RegExp(
        `(?<!\\p{L})${NUMERO_FALADO}(?:[ ,.-]{1,2}(?:e )?${NUMERO_FALADO}){6,}(?!\\p{L})`,
        'dgiu',
      ),
      (_v, { antes }) => !MEDIDA_ANTES.test(antes),
    ),
  ],
  [
    'rg',
    rotulado('rg|identidade|cnh|t[íi]tulo de eleitor|passaporte|ie|inscri[çc][ãa]o estadual', 6),
  ],
  ['cpf', rotulado('cpf', 6)],
  ['cnpj', rotulado('cnpj', 8)],
  ['rastreio', porRegex(new RegExp(`${ANTES}[A-Z]{2}\\s?\\d{9}\\s?[A-Z]{2}${DEPOIS}`, 'dgiu'))],
  [
    'pedido',
    porRegex(
      /(?<!\p{L})(?:pedido|nota(?: fiscal)?|nf-?e?|protocolo|rastreio|rastreamento|postagem|chamado)(?: +(?:é|eh|e|foi|n[úu]m(?:ero)?|n))?[\s:#nº°o.-]{0,6}((?:[A-Z]{1,4}-?)?\d{3,}[A-Z\d]*(?:[-./][A-Z\d]+)*)(?![\p{L}\p{N}]|,\d{2}(?!\d))/dgiu,
      (v, c) => naoEhQuantidade(v, c) && !/^ ?(?:pp|p|m|g|gg|xg|eg)(?!\p{L})/iu.test(c.depois),
      1,
    ),
  ],
  [
    'numero',
    porRegex(
      new RegExp(`(?<!\\d|\\d,(?=\\d{2}(?!\\d)))${digitos('7,')}(?!\\d)`, 'dgu'),
      (v, c) =>
        !ehListaDeCompras(v) &&
        !saoMedidas(v, c.antes) &&
        (partir(v).length === 1 || partir(v).some((g) => g > 999) || naoEhQuantidade(v, c)) &&
        (/^\d+$/.test(v) || naoEhFaixa(v, c)),
      0,
      true,
    ),
  ],
  ['usuario', porRegex(/(?<![\p{L}\p{N}])@[\p{L}\p{N}._]{3,}/dgu)],
  [
    'usuario',
    porRegex(
      /(?<!\p{L})(?:insta(?:gram)?|face(?:book)?|tik ?tok)(?!\p{L}) ?(?:(?:[:=@]|é|eh) ?@? ?(?=[\p{L}\p{N}]*[._\d])|[:@] ?)([\p{L}\p{N}._]{3,})/dgiu,
      // The face of a fabric.
      (v, { depois }) =>
        !/^(?:algod|poli|intern|extern|frente|verso|dupla)/iu.test(v) && !depois.startsWith('%'),
      1,
    ),
  ],
  ['campo', FORMULARIO],
  // A landmark, never a product reference ("Referência: ABC1234 azul").
  [
    'campo',
    porRegex(
      /(?<!\p{L})ref(?:er[êe]ncia)? ?: ?((?:ao lado|do lado|em frente|na frente|perto|pr[óo]xim|atr[áa]s|esquina|depois d|antes d)[^\n]*)/dgiu,
      undefined,
      1,
    ),
  ],
  // A PIX key, never "Pix: 5% de desconto".
  [
    'campo',
    porRegex(
      /(?<!\p{L})(?:chave(?: pix)?|pix) ?[:=] ?((?=[^\s%]*[\d@._])[^\s%]+)(?![^\s])/dgiu,
      (v) => !/r\$|^\d{1,3}(?:\.?\d{3})*,\d{2}$/i.test(v),
      1,
    ),
  ],
  // These only ever introduce a name, so its case does not matter.
  [
    'nome',
    nomeDepoisDe(
      introducao(
        [
          'me chamo(?!\\p{L})',
          'meu nome(?: completo)?(?: (?:é|eh|e)(?!\\p{L}))?',
          'nome (?:dele|dela) (?:é|eh|e)(?!\\p{L})',
          '(?:em|no) nome d[aeo](?!\\p{L})(?: (?:(?:minha|meu) \\p{L}+|empresa|firma|loja|cl[íi]nica|escola|igreja)(?!\\p{L}))?',
          // `Nome Ana Souza cpf …`, by now NULs as long as the document. ⚠️ A shorter run
          // may be the placeholder of an earlier pass.
          '(?<=^[^\\p{L}\\n\\0]*)nome(?: completo)?(?! d[aeo]s? )(?=(?: \\p{L}+){1,6}[ ,;-]*\\n?[^\\p{L}\\n\\0]*(?:(?:cpf|cnpj|rg)(?!\\p{L})[^\\p{L}\\n\\0]*)?\\0{11})',
          '(?:aqui )?quem fala (?:é|eh|e) [ao](?!\\p{L})',
          'aqui (?:é|eh) [ao](?!\\p{L})',
          // Without the accent only as an opening: "comprei aqui e a costura soltou".
          '(?<=^[^\\p{L}\\p{N}\\0]*(?:(?:bom dia|boa tarde|boa noite|ol[áa]|oi)[ ,!.]*){0,2})aqui e [ao](?!\\p{L})',
          'quem (?:vai )?(?:receber?|retirar?|buscar?|pegar?) (?:é|eh|e)(?: (?:[ao]|minha|meu))?(?!\\p{L})',
          'aos cuidados d[aeo]',
          'a/c',
          'ass(?:inado)?(?=:)',
        ],
        ' ?:? *',
      ),
      false,
    ),
  ],
  // These also introduce other things ("sou a favor"), so they ask for a capital.
  [
    'nome',
    nomeDepoisDe(
      introducao(
        [
          'sou(?: [ao])?',
          'aqui (?:é|eh)',
          'aqui e [ao]',
          'fal(?:ar|a|e) com(?: [ao])?',
          '(?:bom dia|boa tarde|boa noite|ol[áa]|oi)[ ,!.]+(?:é|eh) [ao](?= \\p{Lu}\\p{Ll}{2})',
          '(?:alun[oa]|paciente|funcion[áa]ri[oa]|retirada|entregar (?:para|pra)):',
          'o nome (?:é|eh)',
          'nome d[aeo] (?:cliente|alun[oa]|funcion[áa]ri[oa]|crian[çc]a|m[ãa]e|pai|filh[oa]|titular|respons[áa]vel)(?: (?:é|eh))?',
          `(?:deixar?|entregar?) (?:com|para|pra)(?: (?:[ao]|minha|meu))?(?= ${PAPEL})`,
          // Without a role it may be a city ("enviar para Curitiba"), unless their data follows.
          '(?:entregar?|enviar?|mandar?|deixar?) (?:com|para|pra)(?: [ao])?(?=(?: \\p{Lu}\\p{L}+){1,5}[ ,-]+(?:cpf|rg|tel\\p{L}*|fone|cel\\p{L}*)?[ :.]*\\0)',
          '(?:bom dia|boa tarde|boa noite|ol[áa]|oi)(?: ?[,!.])?',
          'sr\\.?a?',
          'dr\\.?a?',
          'dona',
          'seu',
          'att[.,]?',
          'atenciosamente[.,]?',
        ],
        '\\s+',
      ),
      true,
    ),
  ],
];

/* -------------------------------------------------------------------------- */
/*                                 Known names                                */
/* -------------------------------------------------------------------------- */

const escapar = (v: string): string => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Every word of a known name, whole-word: a customer signs "Maria", not the full
 * name on file. Words under 3 letters and common ones are skipped, or "de" would
 * disappear from the whole conversation.
 */
function detectorDeNomes({ nomes, literal = false }: NomesConhecidos): Detector | null {
  const palavras = new Set<string>();
  const ambiguas = new Set<string>();
  for (const nome of nomes) {
    const dobrado = dobrar(
      simplificar((nome ?? '').normalize('NFC').replace(INVISIVEIS, '')),
    ).trim();
    if (literal) {
      if (dobrado !== '') palavras.add(dobrado.split(/\s+/).map(escapar).join('\\s+'));
      continue;
    }
    for (const p of dobrado.split(/[^\p{L}]+/u)) {
      if (p.length < 3 || CONECTIVOS.has(p) || PALAVRAS_COMUNS.has(p) || PALAVRAS_DE_RUA.has(p)) {
        continue;
      }
      (NOMES_AMBIGUOS.has(p) ? ambiguas : palavras).add(p);
    }
  }
  // A name may be glued to a number ("Maria11987…"); an exact expression may not,
  // or "apto 45" would be found in "apto 456".
  const vizinho = literal ? '[\\p{L}\\p{N}]' : '\\p{L}';
  const achar = (alternativas: ReadonlySet<string>): Detector =>
    alternativas.size === 0
      ? () => []
      : porRegex(
          new RegExp(
            `(?<!${vizinho})(?:${[...alternativas].sort((a, b) => b.length - a.length).join('|')})(?!${vizinho})`,
            'dgu',
          ),
        );
  if (palavras.size + ambiguas.size === 0) return null;
  const certas = achar(palavras);
  const comCapital = achar(ambiguas);
  return (texto) => {
    const dobrado = dobrar(texto);
    return [
      ...certas(dobrado),
      ...comCapital(dobrado).filter(([de]) => /\p{Lu}/u.test(texto[de] ?? '')),
    ];
  };
}

/* -------------------------------------------------------------------------- */
/*                                   Masking                                  */
/* -------------------------------------------------------------------------- */

/** Invisible characters a pasted number carries; nothing is lost by dropping them. */
const INVISIVEIS = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\ufe0f\u20e3]/g;

/**
 * What detectors read: the same text, SAME LENGTH, with the hyphens, spaces and
 * digits of other alphabets turned into the plain ones. A number copied from a
 * website carries `‑` and NBSP, and every pattern here would miss it.
 */
function simplificar(texto: string): string {
  return texto
    .replace(/[\u00a0\u2000-\u200a\u202f\u3000]/g, ' ')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\uff10-\uff19]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

/** A placeholder this function wrote; a second pass must leave it alone. */
const MARCADOR = /\[[A-Z]+\]/dg;

/**
 * Mask `texto`. Overlapping matches never cancel each other: every character any
 * detector claimed is removed, and the FIRST detector decides what it is called.
 * Running it again changes nothing.
 */
export function mascararDadosPessoais(texto: string, opcoes: OpcoesMascara = {}): TextoMascarado {
  const original = texto.normalize('NFC').replace(INVISIVEIS, '').replaceAll('\0', ' ');
  const dono = new Array<string | undefined>(original.length);
  // What detectors read: claimed characters become NUL, so a later one can neither
  // glue them to its own match nor re-read an existing placeholder.
  let restante = simplificar(original);
  const apagar = (de: number, ate: number): void => {
    restante = restante.slice(0, de) + '\0'.repeat(ate - de) + restante.slice(ate);
  };
  for (const [de, ate] of porRegex(MARCADOR)(original)) apagar(de, ate);

  const pintar = (rotulo: string, detector: Detector): void => {
    for (const [de, ate] of detector(restante)) {
      for (let i = de; i < ate; i += 1) if (restante[i] !== '\0') dono[i] ??= rotulo;
      apagar(de, ate);
    }
  };
  const ativas = new Set<CategoriaDadoPessoal>(opcoes.categorias ?? CATEGORIAS_DADO_PESSOAL);
  const detectar = (): void => {
    for (const [categoria, detector] of DETECTORES) {
      if (ativas.has(categoria)) pintar(categoria.toUpperCase(), detector);
    }
  };

  // Known names go first, so "Nome: Maria" says CLIENTE rather than CAMPO.
  const semNomes = restante;
  for (const grupo of opcoes.nomes ?? []) {
    const detector = detectorDeNomes(grupo);
    if (detector) pintar(grupo.rotulo, detector);
  }
  const comNomes = restante;
  detectar();
  // ⚠️ With "Maria" gone, no detector sees that "me chamo Maria Souza" or "Maria Souza" above
  // a CPF is a name, and "Souza" would stay. So they read the text with the names in it too.
  if (comNomes !== semNomes) {
    restante = semNomes;
    detectar();
  }

  let saida = '';
  for (let i = 0; i < original.length; i += 1) {
    const rotulo = dono[i];
    if (rotulo === undefined) saida += original[i];
    else if (i === 0 || dono[i - 1] !== rotulo) saida += `[${rotulo}]`;
  }
  // "Maria da Silva" is one person, not two placeholders around a connective.
  saida = saida.replace(/\[([A-Z]+)\](?:[ ]+(?:(?:[Dd][AEOaeo][Ss]?|[Ee])[ ]+)?\[\1\])+/g, '[$1]');

  const contagem: Record<string, number> = {};
  for (const [marcador] of saida.matchAll(MARCADOR)) {
    const rotulo = marcador.slice(1, -1);
    contagem[rotulo] = (contagem[rotulo] ?? 0) + 1;
  }
  return { texto: saida, contagem };
}
