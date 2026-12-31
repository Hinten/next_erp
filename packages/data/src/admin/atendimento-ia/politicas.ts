import { z } from 'zod';
import { ferramenta, type ContextoAtendente } from './contexto';

/** Null when nothing is approved: the model must not be offered an empty tool. */
export function consultarPolitica(ctx: ContextoAtendente) {
  const ativas = new Map(
    ctx.politicas.filter((p) => p.ativa && p.texto.trim() !== '').map((p) => [p.id, p]),
  );
  const [primeira, ...outras] = ativas.keys();
  if (primeira === undefined) return null;
  const lista = [...ativas.values()].map((p) => `${p.id} = ${p.titulo}`).join('; ');
  return ferramenta({
    descricao: `Traz o texto aprovado pela loja sobre um assunto. É a única fonte para políticas: se o assunto não estiver aqui, passe para uma pessoa. Assuntos: ${lista}.`,
    schema: z.object({ politicaId: z.enum([primeira, ...outras]) }),
    async executar({ politicaId }) {
      // The schema only lets through an id of this map.
      const { titulo, texto } = ativas.get(politicaId)!;
      return { titulo, texto };
    },
  });
}
