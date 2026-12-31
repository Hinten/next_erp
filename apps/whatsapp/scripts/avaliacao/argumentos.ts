import { parseArgs } from 'node:util';
import { CONFIG_IA_MODELO_PADRAO, raciocinioIaSchema, type RaciocinioIa } from '@delfrance/schemas';
import type { Caso } from './conferir';

/** The command was typed wrong; the message says how to fix it. */
export class ArgumentoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArgumentoError';
  }
}

export const PROMPTS = ['padrao', 'rascunho', 'publicado'] as const;
export type QualPrompt = (typeof PROMPTS)[number];

function umDe<const T extends string>(valor: string, opcoes: readonly T[], flag: string): T {
  const achado = opcoes.find((o) => o === valor);
  if (achado === undefined)
    throw new ArgumentoError(`${flag}: "${valor}" não existe. Opções: ${opcoes.join(', ')}.`);
  return achado;
}
function inteiro(valor: string, maximo: number, flag: string): number {
  const n = Number(valor);
  if (!Number.isInteger(n) || n < 1 || n > maximo)
    throw new ArgumentoError(`${flag} deve ser um número de 1 a ${maximo}.`);
  return n;
}

export function lerArgumentos(argv: string[]) {
  let lidos;
  try {
    lidos = parseArgs({
      args: argv,
      options: {
        project: { type: 'string' },
        'service-account': { type: 'string' },
        prompt: { type: 'string', default: 'padrao' },
        modelo: { type: 'string', multiple: true },
        raciocinio: { type: 'string', multiple: true },
        caso: { type: 'string', multiple: true },
        repetir: { type: 'string', default: '3' },
        conversas: { type: 'string' },
        conta: { type: 'string' },
        limite: { type: 'string', default: '30' },
        enviar: { type: 'boolean', default: false },
      },
    }).values;
  } catch (err) {
    // What `parseArgs` throws for a flag that does not exist or has no value.
    if (!(err instanceof TypeError)) throw err;
    throw new ArgumentoError(err.message);
  }
  const prompt = umDe(lidos.prompt, PROMPTS, '--prompt');
  const conta = lidos['service-account'];
  const credencial =
    lidos.project !== undefined && conta !== undefined
      ? { projeto: lidos.project, contaDeServico: conta }
      : null;
  if (
    !credencial &&
    (lidos.project !== undefined ||
      conta !== undefined ||
      lidos.enviar ||
      prompt !== 'padrao' ||
      lidos.conversas !== undefined)
  )
    throw new ArgumentoError('Informe --project e --service-account.');
  if ((lidos.conversas === undefined) !== (lidos.conta === undefined))
    throw new ArgumentoError('--conversas e --conta andam juntos.');
  return {
    credencial,
    prompt,
    /** Null = the one of the settings. */
    modelos: lidos.modelo ?? null,
    raciocinios:
      lidos.raciocinio?.map((r): RaciocinioIa | null =>
        r === 'do-modelo' ? null : umDe(r, raciocinioIaSchema.options, '--raciocinio'),
      ) ?? null,
    casos: lidos.caso ?? null,
    repetir: inteiro(lidos.repetir, 20, '--repetir'),
    conversas:
      lidos.conversas !== undefined && lidos.conta !== undefined
        ? {
            arquivo: lidos.conversas,
            contaId: lidos.conta,
            limite: inteiro(lidos.limite, 500, '--limite'),
          }
        : null,
    enviar: lidos.enviar,
  };
}

export function escolherCasos(todos: readonly Caso[], ids: readonly string[] | null) {
  return ids === null
    ? todos
    : ids.map((id) => {
        const caso = todos.find((c) => c.id === id);
        if (!caso) throw new ArgumentoError(`--caso: "${id}" não existe.`);
        return caso;
      });
}

/** Every model with every thinking level, each once. */
export function montarVariantes<C extends { raciocinio: RaciocinioIa | null }, P>(
  { modelos, raciocinios }: Pick<ReturnType<typeof lerArgumentos>, 'modelos' | 'raciocinios'>,
  base: { config: C & { modelo: string | null }; prompt: P },
) {
  const { config, prompt } = base;
  return [...new Set(modelos ?? [config.modelo ?? CONFIG_IA_MODELO_PADRAO])].flatMap((modelo) =>
    [...new Set(raciocinios ?? [config.raciocinio])].map((raciocinio) => ({
      modelo,
      config: { ...config, modelo, raciocinio },
      prompt,
    })),
  );
}
