/** Invented answers of the "Atualizar preços" status route, for tests: every number is made up. */
import {
  type AndamentoAtualizacaoPrecoLi,
  type EnviosAtualizacaoPrecoLi,
  andamentoAtualizacaoPrecoLiSchema,
} from '@delfrance/schemas';

export const enviosPrecoLiFalsos = (
  over: Partial<EnviosAtualizacaoPrecoLi> = {},
): EnviosAtualizacaoPrecoLi => ({
  total: 0,
  enviados: 0,
  iguais: 0,
  naoBaixados: 0,
  variacaoSuspeita: 0,
  pulados: 0,
  falhas: 0,
  naoEnfileirados: 0,
  pendentes: 0,
  previstoAteMs: null,
  ...over,
});

/** Parsed by the route's own schema, so a test cannot invent a shape the backend never answers. */
export function andamentoPrecoLiFalso({
  leitura,
  ...over
}: Partial<Omit<AndamentoAtualizacaoPrecoLi, 'leitura'>> & {
  readonly leitura?: Partial<AndamentoAtualizacaoPrecoLi['leitura']>;
}): AndamentoAtualizacaoPrecoLi {
  return andamentoAtualizacaoPrecoLiSchema.parse({
    execucaoId: 'estoque-reconcile-preco-falsa',
    permitirBaixar: false,
    modo: 'on',
    situacao: 'aguardando',
    etapa: null,
    causaDescarte: null,
    motivoParada: null,
    interrompida: false,
    pedidoEmMs: 1_700_000_000_000,
    iniciadaEmMs: null,
    atualizadaEmMs: null,
    leitura: {
      vinculosLidos: null,
      variacoes: null,
      lidas: null,
      comparadas: null,
      iguais: null,
      naoBaixadas: null,
      diferentes: null,
      retidas: null,
      ...leitura,
    },
    envios: null,
    ...over,
  });
}
