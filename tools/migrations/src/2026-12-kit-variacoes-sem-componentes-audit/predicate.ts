import {
  ehMembroUnicoImplicito,
  variacoesComComposicao,
  variacoesSemComposicao,
} from '@delfrance/schemas';

/** Everything the census reads of a produto; no price, stock or credential. */
export const CAMPOS_LIDOS = [
  'nome',
  'sku',
  'paiId',
  'ordem',
  'ehKit',
  'componentesKit',
  'filhoUnicoId',
  'variacoesUid',
  'grupoDeVariacoesUid',
] as const;

/** A stored produto, reduced to what the rule reads. Imported rows may hold anything. */
export interface MembroLido {
  id: string;
  nome: string | null;
  sku: string | null;
  paiId: string | null;
  ordem: number | null;
  ehKit: boolean;
  componentesKit: Record<string, unknown> | null;
  filhoUnicoId: string | null;
  variacoesUid: string[] | null;
  grupoDeVariacoesUid: string[] | null;
}

const texto = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
const lista = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;

export function lerMembro(id: string, data: Record<string, unknown>): MembroLido {
  const mapa = data.componentesKit;
  return {
    id,
    nome: texto(data.nome),
    sku: texto(data.sku),
    paiId: texto(data.paiId),
    ordem: typeof data.ordem === 'number' ? data.ordem : null,
    ehKit: data.ehKit === true,
    componentesKit:
      typeof mapa === 'object' && mapa !== null && !Array.isArray(mapa)
        ? (mapa as Record<string, unknown>)
        : null,
    filhoUnicoId: texto(data.filhoUnicoId),
    variacoesUid: lista(data.variacoesUid),
    grupoDeVariacoesUid: lista(data.grupoDeVariacoesUid),
  };
}

export interface AchadoDaFamilia {
  pai: MembroLido;
  /** Real variations only: the hidden sole member mirrors the parent. */
  totalDeVariacoes: number;
  /** The parent itself has no components (an older rule already blocks this save). */
  paiSemComponentes: boolean;
  /** Labels of the variations with no component at all. */
  semComponentes: string[];
  /** Labels of the variations stored with `ehKit` off under a kit parent. */
  semMarcaDeKit: string[];
}

const temMapa = (m: MembroLido) => Object.keys(m.componentesKit ?? {}).length > 0;

/** One entry per kit parent with something to fix. */
export function familiasComProblema(membros: Iterable<MembroLido>): AchadoDaFamilia[] {
  const pais: MembroLido[] = [];
  const filhosPorPai = new Map<string, MembroLido[]>();
  for (const m of membros) {
    if (m.paiId === null) {
      if (m.ehKit) pais.push(m);
      continue;
    }
    const irmaos = filhosPorPai.get(m.paiId);
    if (irmaos) irmaos.push(m);
    else filhosPorPai.set(m.paiId, [m]);
  }
  return pais
    .map((pai): AchadoDaFamilia => {
      const filhos = filhosPorPai.get(pai.id) ?? [];
      const reais = filhos.filter((f) => !ehMembroUnicoImplicito(pai, f, filhos.length));
      const rotulos = (de: MembroLido[]) => variacoesComComposicao(de).map((v) => v.rotulo);
      return {
        pai,
        totalDeVariacoes: reais.length,
        paiSemComponentes: !temMapa(pai),
        semComponentes: variacoesSemComposicao(variacoesComComposicao(reais)).map((v) => v.rotulo),
        semMarcaDeKit: rotulos(reais.filter((f) => !f.ehKit)),
      };
    })
    .filter((a) => a.semComponentes.length > 0 || a.semMarcaDeKit.length > 0);
}

/** The counts the operator reads first. */
export function linhasDoRelatorio(achados: AchadoDaFamilia[], docsScanned: number): string[] {
  const incompletas = achados.filter((a) => a.semComponentes.length > 0);
  // Only these are NEW blocks: a parent without components was refused already.
  const novas = incompletas.filter((a) => !a.paiSemComponentes);
  const soma = (campo: 'semComponentes' | 'semMarcaDeKit') =>
    achados.reduce((n, a) => n + a[campo].length, 0);
  return [
    `produtos lidos: ${docsScanned}`,
    `kits com variações sem componentes: ${incompletas.length} (${soma('semComponentes')} variações)`,
    `  passam a bloquear ao salvar: ${novas.length}`,
    `  já bloqueavam (o pai também não tem componentes): ${incompletas.length - novas.length}`,
    `variações de kit com a marca «É kit» desligada: ${soma('semMarcaDeKit')}`,
  ];
}
