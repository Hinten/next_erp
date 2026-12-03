/**
 * `reparo:uptin` command line (#2094). Lives in `lib/` rather than beside the
 * script so the offline suite — which collects only `{app,lib,functions}` —
 * tests it.
 *
 * The `tools/migrations/README.md` contract: `--project` is REQUIRED and never
 * inferred, nothing writes without `--apply`, and an unknown or misplaced flag
 * refuses the run before any credential is read.
 */
export type FaseReparo = 'censo' | 'reparar' | 'reenviar' | 'restaurar';

export type ArgumentosReparo =
  | { fase: 'censo'; projeto: string; apply: false; contas: string[] | null; catalogo: boolean }
  | { fase: 'reparar'; projeto: string; apply: boolean; contas: string[] | null; plano: string }
  | {
      fase: 'reenviar';
      projeto: string;
      apply: boolean;
      contas: string[] | null;
      alvos: string;
      somenteFalhas: boolean;
    }
  | {
      fase: 'restaurar';
      projeto: string;
      apply: boolean;
      preImagens: string;
      unidade: string | null;
    };

export class ArgumentoInvalidoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArgumentoInvalidoError';
  }
}

const FASES: readonly FaseReparo[] = ['censo', 'reparar', 'reenviar', 'restaurar'];

/** Which flags each phase accepts (besides `--project` and `--fase`). */
const FLAGS_DA_FASE: Record<FaseReparo, readonly string[]> = {
  censo: ['--conta', '--sem-catalogo'],
  reparar: ['--apply', '--conta', '--plano'],
  reenviar: ['--apply', '--conta', '--alvos', '--somente-falhas'],
  restaurar: ['--apply', '--pre-imagens', '--unidade'],
};

const COM_VALOR = new Set([
  '--project',
  '--fase',
  '--conta',
  '--plano',
  '--alvos',
  '--pre-imagens',
  '--unidade',
]);
const SEM_VALOR = new Set(['--apply', '--sem-catalogo', '--somente-falhas']);

export function lerArgumentos(argv: readonly string[]): ArgumentosReparo {
  const valores = new Map<string, string[]>();
  const vistos = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const igual = arg.indexOf('=');
    const flag = arg.startsWith('--') && igual > 0 ? arg.slice(0, igual) : arg;
    if (SEM_VALOR.has(flag)) {
      if (igual > 0) throw new ArgumentoInvalidoError(`${flag} não recebe valor.`);
      vistos.add(flag);
      continue;
    }
    if (!COM_VALOR.has(flag)) throw new ArgumentoInvalidoError(`Argumento desconhecido: ${arg}`);
    let valor: string | undefined;
    if (igual > 0) valor = arg.slice(igual + 1);
    else {
      valor = argv[i + 1];
      i += 1;
    }
    if (valor === undefined || valor.trim() === '' || valor.startsWith('--')) {
      throw new ArgumentoInvalidoError(`${flag} exige um valor.`);
    }
    if (flag !== '--conta' && valores.has(flag)) {
      throw new ArgumentoInvalidoError(`${flag} informado mais de uma vez.`);
    }
    valores.set(flag, [...(valores.get(flag) ?? []), valor.trim()]);
    vistos.add(flag);
  }

  const projeto = valores.get('--project')?.[0];
  if (!projeto) {
    throw new ArgumentoInvalidoError(
      '--project <id> é obrigatório. Este reparo nunca adivinha o projeto de destino.',
    );
  }
  const fase = valores.get('--fase')?.[0];
  if (!fase || !FASES.includes(fase as FaseReparo)) {
    throw new ArgumentoInvalidoError(`--fase exige uma de: ${FASES.join(', ')}.`);
  }
  const permitidas = new Set(['--project', '--fase', ...FLAGS_DA_FASE[fase as FaseReparo]]);
  for (const flag of vistos) {
    if (!permitidas.has(flag)) {
      throw new ArgumentoInvalidoError(
        flag === '--apply'
          ? 'O censo só lê: --apply não se aplica a --fase censo.'
          : `${flag} não se aplica a --fase ${fase}.`,
      );
    }
  }
  const um = (flag: string): string => {
    const v = valores.get(flag)?.[0];
    if (!v) throw new ArgumentoInvalidoError(`--fase ${fase} exige ${flag} <arquivo>.`);
    return v;
  };
  const contas = valores.get('--conta') ?? null;
  const apply = vistos.has('--apply');

  switch (fase as FaseReparo) {
    case 'censo':
      return {
        fase: 'censo',
        projeto,
        apply: false,
        contas,
        catalogo: !vistos.has('--sem-catalogo'),
      };
    case 'reparar':
      return { fase: 'reparar', projeto, apply, contas, plano: um('--plano') };
    case 'reenviar':
      return {
        fase: 'reenviar',
        projeto,
        apply,
        contas,
        alvos: um('--alvos'),
        somenteFalhas: vistos.has('--somente-falhas'),
      };
    case 'restaurar':
      return {
        fase: 'restaurar',
        projeto,
        apply,
        preImagens: um('--pre-imagens'),
        unidade: valores.get('--unidade')?.[0] ?? null,
      };
  }
}
