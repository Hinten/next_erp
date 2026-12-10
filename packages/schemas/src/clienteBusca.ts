const MIN_NOME = 2;
const MIN_TELEFONE = 3;
const MAX_TELEFONE = 15;

export function normalizarNomeBusca(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function normalizarTelefoneBusca(value: unknown): string {
  if (typeof value !== 'string' || !/^\+?[\d\s().-]+$/.test(value.trim())) return '';
  const digits = value.replace(/\D/g, '');
  return digits.length >= MIN_TELEFONE && digits.length <= MAX_TELEFONE ? digits : '';
}

/** Input is an already normalized name. A longer term uses its first trigram. */
export function fragmentoNomeBusca(nome: string): string | undefined {
  const chars = Array.from(nome);
  return chars.length >= MIN_NOME ? chars.slice(0, 3).join('') : undefined;
}

function fragmentosNome(nome: string): string[] {
  const chars = Array.from(nome);
  const fragments = new Set<string>();
  for (let i = 0; i < chars.length - 1; i += 1) {
    fragments.add(chars.slice(i, i + 2).join(''));
    if (i + 2 < chars.length) fragments.add(chars.slice(i, i + 3).join(''));
  }
  return [...fragments];
}

export function termoTelefoneBusca(digits: string, suffix: boolean): string {
  return suffix ? `fim:${digits}` : digits;
}

function termosTelefone(digits: string): string[] {
  const terms = new Set<string>();
  for (let start = 0; start <= digits.length - MIN_TELEFONE; start += 1) {
    for (let end = start + MIN_TELEFONE; end <= digits.length; end += 1) {
      terms.add(digits.slice(start, end));
    }
    terms.add(termoTelefoneBusca(digits.slice(start), true));
  }
  return [...terms];
}

/** Pass the final source fields being written, after any phone lifecycle changes. */
export function buildClienteBuscaPatch(source: Readonly<Record<string, unknown>>) {
  const nome = normalizarNomeBusca(source.nome);
  return {
    ...(Object.hasOwn(source, 'nome') && {
      nomeBusca: nome || null,
      nomeBuscaFragmentos: fragmentosNome(nome),
    }),
    ...(Object.hasOwn(source, 'telefone') && {
      telefoneBuscaTermos: termosTelefone(normalizarTelefoneBusca(source.telefone)),
    }),
  };
}
