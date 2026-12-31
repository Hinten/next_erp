/**
 * Real openings of old chats, against the real catalogue: what the AI would have said,
 * beside what the person said. There is no right answer to compare with, so nothing is
 * graded: a person reads it.
 */
import { readFileSync } from 'node:fs';
import type { MensagemDeTurnoIa, TestarIaResposta } from '@delfrance/schemas';
import { z } from 'zod';

/** What `exportar:chats` writes in `sessoes-teste.jsonl`, already masked. */
const sessaoSchema = z.object({
  sessao: z.string(),
  turnos: z.array(
    z.object({
      lado: z.enum(['cliente', 'atendente', 'automatica', 'indefinido']),
      texto: z.string(),
    }),
  ),
});
type Sessao = z.infer<typeof sessaoSchema>;

export interface Abertura {
  sessao: string;
  /** Up to the first answer of a person. */
  mensagens: MensagemDeTurnoIa[];
  /** What the person answered, in one go. */
  humano: string;
}

/** The notices of the export, in the words `lib/ia/historico.ts` uses and the prompt explains. */
const AVISOS: Record<string, string> = {
  IMAGEM: '[foto]',
  VIDEO: '[vídeo]',
  FIGURINHA: '[figurinha]',
  ARQUIVO: '[arquivo]',
  ALBUM: '[foto]',
};
const comoAoVivo = (texto: string) =>
  texto
    .replace(/^\[([A-Z]+)\] ?/, (tudo, midia: string) =>
      AVISOS[midia] === undefined ? tudo : `${AVISOS[midia]}\n`,
    )
    .trimEnd();

/** Null when the AI would not have been able to answer: no text, or a person spoke first. */
export function abertura({ sessao, turnos }: Sessao): Abertura | null {
  // The greeting we send by ourselves is not a person's answer.
  const uteis = turnos.filter((t) => t.lado !== 'automatica' && t.texto.trim() !== '');
  const resposta = uteis.findIndex((t) => t.lado !== 'cliente');
  if (resposta <= 0) return null;
  const antes = uteis.slice(0, resposta);
  if (antes.some((t) => /^\[(?:AUDIO|INDISPONIVEL)\]/.test(t.texto))) return null;
  const depois = uteis.slice(resposta);
  const fim = depois.findIndex((t) => t.lado === 'cliente');
  const humanas = fim === -1 ? depois : depois.slice(0, fim);
  if (humanas.some((t) => t.lado === 'indefinido')) return null;
  return {
    sessao,
    mensagens: antes.map((t) => ({ de: 'cliente', texto: comoAoVivo(t.texto) })),
    humano: humanas.map((t) => t.texto).join('\n'),
  };
}

/** `limite` of them, spread over the whole period. */
export function lerAberturas(arquivo: string, limite: number): Abertura[] {
  const todas = readFileSync(arquivo, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .flatMap((l) => abertura(sessaoSchema.parse(JSON.parse(l))) ?? []);
  if (todas.length <= limite) return todas;
  return Array.from({ length: limite }, (_, i) => todas[Math.floor((i * todas.length) / limite)]!);
}

export type Comparada = Abertura & { ia: TestarIaResposta | { erro: string } };

const citar = (texto: string) => texto.replace(/^/gm, '> ');

function respostaDaIa(ia: Comparada['ia']): string {
  if ('erro' in ia) return `Sem resposta: ${ia.erro}`;
  if (ia.transferencia) {
    const { motivo, detalhe } = ia.transferencia;
    return `_Passou para uma pessoa: ${motivo}${detalhe ? ` (${detalhe})` : ''}_`;
  }
  return ia.resposta ?? '';
}

export function relatorioDeConversas(
  comparadas: readonly Comparada[],
  { geradoEm, prompt, previstas }: { geradoEm: string; prompt: string; previstas: number },
): string {
  const lidas = comparadas.flatMap((c) => ('erro' in c.ia ? [] : [c.ia]));
  const transferidas = lidas.filter((ia) => ia.transferencia).length;
  return [
    '# A IA nas conversas antigas',
    '',
    `Gerado em ${geradoEm}. Prompt: ${prompt}. ${comparadas.length} conversas, ` +
      `${comparadas.length - lidas.length} sem resposta do Google, ${transferidas} passadas para uma pessoa.`,
    '',
    ...(comparadas.length < previstas
      ? [`⚠️ Interrompida: ${comparadas.length} de ${previstas} conversas.`, '']
      : []),
    '⚠️ Preço, estoque e políticas são os de hoje: podem diferir do que a pessoa disse na época.',
    ...comparadas.flatMap((c) => [
      '',
      `## ${c.sessao}`,
      '',
      '**Cliente**',
      '',
      citar(c.mensagens.map((m) => m.texto).join('\n')),
      '',
      '**Pessoa**',
      '',
      citar(c.humano),
      '',
      '**IA**',
      '',
      citar(respostaDaIa(c.ia)),
    ]),
    '',
  ].join('\n');
}
