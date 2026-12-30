import { MODO_LI, respostaAnuncioLiSchema, type RespostaAnuncioLi } from '@delfrance/schemas';

type VinculoLi = RespostaAnuncioLi['vinculos'][number];

/** The main product of {@link respostaAnuncioLiFalsa}, and its one variation. */
export const PAI_LI = 'prod-pai';
export const FILHO_LI = 'prod-filho-1';

export const vinculadoLi = (produtoId: string, idLi: number, removido = false): VinculoLi => ({
  produtoId,
  tipo: 'vinculado',
  idLi,
  removido,
});

export const semVinculoLi = (produtoId: string): VinculoLi => ({
  produtoId,
  tipo: 'novo',
  idLi: null,
  removido: false,
});

/** A link no job can act on. */
export const vinculoComProblemaLi = (produtoId: string, tipo = 'dois-ids'): VinculoLi => ({
  produtoId,
  tipo,
  idLi: null,
  removido: false,
});

/**
 * A listing card for TESTS: a linked product nothing ran on, with the valve open. Each test says
 * what differs. Parsed by the shared contract, so a misspelt key or value is an error.
 */
export function respostaAnuncioLiFalsa(over: Partial<RespostaAnuncioLi> = {}): RespostaAnuncioLi {
  return respostaAnuncioLiSchema.strict().parse({
    modo: MODO_LI.on,
    chaveCanario: null,
    emAndamento: false,
    estado: null,
    acao: null,
    codigo: null,
    codigoDe: null,
    mensagem: null,
    problemas: [],
    avisos: [],
    progresso: null,
    pausado: false,
    primeiraTerminada: true,
    skuIncerto: null,
    ficha: { categorias: null, marca: null, destaque: null, usado: null, descricao: null },
    fichaEm: null,
    fichaEnviadaEm: null,
    url: null,
    atualizadoEm: null,
    vinculos: [vinculadoLi(PAI_LI, 500), vinculadoLi(FILHO_LI, 501)],
    fotosErp: 0,
    descricaoErp: null,
    tabela: { tipo: 'sem-tabela', texto: null },
    ...over,
  });
}
