/** What proves who a customer is. Pure: no clock, no network, no Firestore. */
import {
  buscaNumeroPedido,
  identityValue,
  isSameEmail,
  normalizarNomeBusca,
  nomePlaceholder,
  normalizeDocumento,
} from '@delfrance/schemas';

/** What the model passes on. Each one must be something the customer wrote. */
export interface DadosInformados {
  numeroPedido?: string | null;
  cep?: string | null;
  nome?: string | null;
  telefone?: string | null;
}

/** The same, checked, with the e-mail and the document read by code: the model sees a mask. */
export interface DadosConferiveis {
  numeroPedido: string | null;
  cep: string | null;
  nome: string | null;
  telefone: string | null;
  email: string | null;
  documentos: string[];
}

export type FatoDoCliente = 'numeroPedido' | 'cep' | 'email' | 'nome';

/** What is on file about one candidate. */
export interface CadastroDoCandidato {
  nome: unknown;
  email: unknown;
  /** `numero` of this cliente's real orders among those found by number. */
  numerosDePedido: readonly unknown[];
  /** Where this cliente's real orders were delivered. */
  cepsDeEntrega: readonly unknown[];
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/** A CPF or CNPJ, punctuated or not. A phone may pass: it only finds nobody. */
const DOCUMENTO =
  /(?<!\d)(?:\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}|\d{3}\.?\d{3}\.?\d{3}-?\d{2})(?!\d)/g;

/** A phone, written with something before its last four digits. */
const TELEFONE = /(?<!\d)(?:\(?\d{2}\)?[ .-]*9?\d{4}|9\d{4})[ .-]\d{4}(?!\d)/g;
/** "cep 25555 000": with only a space, the word is what tells a CEP from two numbers. */
const CEP_ROTULADO = /(?<!\p{L})cep\P{L}{0,4}\d{2}\.?\d{3}[ .-]{0,3}\d{3}(?!\d)/giu;

const soDigitos = (v: string) => v.replace(/\D/g, '');
const semSimbolos = (v: string) => v.toUpperCase().replace(/[^\p{L}\d]/gu, '');

/** The number on file for what a customer writes: "#23.456", "nº 23456", "ven 42", "VEN42". */
export function numeroDigitado(v: string): string {
  const numero = v
    .trim()
    .replace(/^(?:(?:pedido|n[úu]mero|n[º°]\.?|#|:)\s*|n[o.]?\s*(?=\d))+/iu, '')
    .replace(/[\s.,;!?]+$/, '')
    .replace(/^\d[\d\s.]*$/, soDigitos)
    // Amazon's 3-7-7, without its dashes.
    .replace(/^(\d{3})[\s-]?(\d{7})[\s-]?(\d{7})$/, '$1-$2-$3')
    .replace(/^(\p{L}{1,3})[\s.-]*(\d+)$/u, '$1-$2');
  return numero === '' ? '' : buscaNumeroPedido(numero).value;
}

/**
 * `valor` as a whole, however it is punctuated. ⚠️ Never a piece of something longer: the
 * model may know an order number from an older conversation, and "25555" is also in
 * "25555-000" and in "11 25555-1234".
 */
function comoEscrito(valor: string): RegExp {
  const partes = [...semSimbolos(valor)].join('[ .\\-_/]{0,3}');
  return new RegExp(
    `(?<!\\p{L}|\\d[.\\-/]?)(?:pedido|cep|n[ºo]?|n[uú]mero)?[ .#:°]{0,3}${partes}(?!\\p{L}|[.\\-/]?\\d)`,
    'giu',
  );
}

/** Without "da", "dos", "e", which people leave out of their own name. */
const palavrasDoNome = (v: unknown) =>
  normalizarNomeBusca(v)
    .replace(/[^\p{L}\d]+/gu, ' ')
    .split(' ')
    .filter((p) => p !== '' && !/^(?:d[aeo]s?|e)$/.test(p));

/** Neither a first name alone nor the phone a contact without a name is saved with. */
const nomeCompleto = (v: unknown) => {
  if (nomePlaceholder(v)) return null;
  const palavras = palavrasDoNome(v);
  return palavras.length >= 2 ? palavras.join(' ') : null;
};
export const temNomeCompleto = (v: unknown) => nomeCompleto(v) !== null;

/**
 * How the name may be stored, for an exact lookup: with no connective, or with one in any
 * gap. A name on file with two that the customer left out is not found this way.
 */
export function formasDoNome(nome: string | null): string[] {
  if (nomeCompleto(nome) === null) return [];
  const palavras = palavrasDoNome(nome);
  const comUma = palavras
    .slice(1)
    .flatMap((_, i) =>
      ['da', 'de', 'do', 'dos', 'das', 'e'].map((c) =>
        [...palavras.slice(0, i + 1), c, ...palavras.slice(i + 1)].join(' '),
      ),
    );
  // 30 is the most an `in` takes.
  return [...new Set([normalizarNomeBusca(nome), palavras.join(' '), ...comUma])].slice(0, 30);
}

/**
 * Keeps only what the customer wrote. The model reads the whole conversation, and the
 * store's own messages carry names and order numbers, maybe of the number's old owner.
 */
export function dadosQueOClienteEscreveu(
  informados: DadosInformados,
  textos: readonly string[],
): DadosConferiveis {
  const achados = (re: RegExp) => textos.flatMap((t) => t.match(re) ?? []);
  const cep = soDigitos(informados.cep ?? '');
  const reCep = cep.length === 8 ? comoEscrito(cep) : null;
  // ⚠️ One thing written proves one fact: what is a CEP, a phone or an e-mail is not also an
  // order number, and the name inside an address is not also the name.
  const semEmail = textos.map((t) => t.replace(EMAIL, '\n'));
  const semOutros = semEmail.map((t) =>
    [reCep, CEP_ROTULADO, TELEFONE].reduce((s, re) => (re ? s.replace(re, '\n') : s), t),
  );
  // "ven 42" is VEN-000042 on file, so the text is searched for what was typed.
  const numero = semSimbolos(informados.numeroPedido ?? '').replace(
    /^(?:PEDIDO|N[ºO]?|NUMERO|NÚMERO)(?=\d)/u,
    '',
  );
  const reNumero = numero === '' ? null : comoEscrito(numero);
  const nome = palavrasDoNome(informados.nome).join(' ');
  const telefone = soDigitos(informados.telefone ?? '');
  return {
    numeroPedido:
      reNumero && semOutros.some((t) => t.search(reNumero) !== -1)
        ? informados.numeroPedido!
        : null,
    cep: reCep && semEmail.some((t) => t.search(reCep) !== -1) ? cep : null,
    // People send their name in two messages. Digits of two messages must not join.
    nome:
      nome !== '' && ` ${palavrasDoNome(semEmail.join(' ')).join(' ')} `.includes(` ${nome} `)
        ? informados.nome!
        : null,
    // Not a fact, so a looser match does no harm: it only finds who to ask about.
    telefone:
      telefone !== '' && textos.some((t) => soDigitos(t).includes(telefone))
        ? informados.telefone!
        : null,
    // The last one, so a correction counts and a list of guesses does not.
    email: achados(EMAIL).at(-1) ?? null,
    documentos: [...new Set(achados(DOCUMENTO).slice(-3).map(normalizeDocumento))],
  };
}

/** Which of the facts match what is on file. */
export function fatosQueConferem(
  dados: DadosConferiveis,
  cadastro: CadastroDoCandidato,
): FatoDoCliente[] {
  const numero = numeroDigitado(dados.numeroPedido ?? '');
  const nome = nomeCompleto(dados.nome);
  const fatos: [FatoDoCliente, boolean][] = [
    ['numeroPedido', numero !== '' && cadastro.numerosDePedido.includes(numero)],
    [
      'cep',
      dados.cep !== null &&
        cadastro.cepsDeEntrega.some((c) => soDigitos(identityValue(c) ?? '') === dados.cep),
    ],
    ['email', isSameEmail(cadastro.email, dados.email)],
    ['nome', nome !== null && nome === nomeCompleto(cadastro.nome)],
  ];
  return fatos.filter(([, confere]) => confere).map(([fato]) => fato);
}

/** Two of them, so at least one is not the name. The phone is not a fact: numbers change hands. */
export const FATOS_PARA_CONFIRMAR = 2;

/** How many facts there are to compare. Fewer than two is not an attempt. */
export const quantosFatos = (d: DadosConferiveis) =>
  [d.numeroPedido, d.cep, d.email, nomeCompleto(d.nome)].filter((v) => v !== null).length;
