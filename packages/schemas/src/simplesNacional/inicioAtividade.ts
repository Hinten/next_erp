/**
 * Início de atividade → qual regra de RBT12 vale numa competência (#1562).
 *
 * CGSN 140 art. 22 §§ 2º e 4º: nos primeiros meses de atividade a RBT12 não é a
 * soma dos 12 meses (a empresa não os tem). Este módulo decide QUANDO outra
 * regra vale e SOBRE QUAL janela de receita; a conta fica em `aliquota.ts`.
 *
 * **Puro e total**, como o resto de `simplesNacional/`: o runner mensal, o
 * script de migração e qualquer tela que queira explicar uma apuração usam a
 * MESMA decisão em vez de cópias que divergem devagar.
 */
import {
  inicioDaCompetencia,
  janelaDaCompetencia,
  janelaRbt12,
  parseCompetencia,
  valeCgsn190,
  FUSO_FISCAL,
} from './competencia';

/** As regras de RBT12. */
export const REGRA_RBT12 = {
  /** Soma dos 12 meses de `janelaRbt12`. */
  geral: 'geral',
  /** Média × 12 dos meses desde o início (CGSN 140 art. 22 §2º). */
  proporcional: 'proporcional',
  /**
   * From 2027, months 1 and 2: the 1st band's rate, whatever those months bill
   * (§2º I). Revenue BEFORE them means a wrong start date: see `aliquotaDaRegra`.
   */
  primeiraFaixa: 'primeiraFaixa',
} as const;

export type RegraRbt12 = (typeof REGRA_RBT12)[keyof typeof REGRA_RBT12];

/** Uma janela de receita meia-aberta `[inicioMs, fimMs)`, em ms epoch. */
export interface JanelaDeReceita {
  readonly inicioMs: number;
  readonly fimMs: number;
}

/** O que {@link regraDaRbt12} decide para uma competência. */
export type DecisaoRbt12 =
  | { readonly regra: typeof REGRA_RBT12.geral; readonly janela: JanelaDeReceita }
  | {
      readonly regra: typeof REGRA_RBT12.proporcional;
      /** O 1º mês é o mês de `inicioAtividade`, qualquer que seja o dia. */
      readonly mesDeAtividade: number;
      /** Quantos meses a `janela` tem — o divisor da média. */
      readonly mesesDaBase: number;
      readonly janela: JanelaDeReceita;
    }
  | {
      readonly regra: typeof REGRA_RBT12.primeiraFaixa;
      readonly mesDeAtividade: number;
      /** The general rule's window, empty unless the start date is wrong. */
      readonly janela: JanelaDeReceita;
    };

/**
 * A regra de RBT12 de uma competência e a janela de receita que ela lê.
 *
 * | mês de atividade | até 2026-12 | desde 2027-01 (CGSN 190) |
 * |---|---|---|
 * | sem data, ou antes do início | geral | geral |
 * | 1º | proporcional: o PRÓPRIO mês | 1ª faixa |
 * | 2º | proporcional: `[início, competência)` | 1ª faixa |
 * | 3º ao 12º | proporcional: idem, `k − 1` meses | proporcional: `[início, mês anterior)`, `k − 2` meses |
 * | 13º | geral | proporcional, 11 meses |
 * | 14º em diante | geral | geral |
 *
 * ⚠️ The rule follows the COMPETÊNCIA, never the date it is computed on: a
 * recalculated 2026 month keeps the rule it was declared under.
 *
 * ⚠️ **O mês de início é o mês CIVIL da data**, lido do texto `YYYY-MM-DD`: uma
 * empresa aberta em 31/03 está no 1º mês em março. Nada de fuso entra na
 * contagem — só nas fronteiras em ms da janela, que vêm de
 * `inicioDaCompetencia` no fuso fiscal como as da regra geral.
 *
 * ⚠️ **"Competência antes do início" cai na regra GERAL, não numa recusa.** A
 * empresa não existia: a soma de 12 meses que ninguém faturou é zero e a
 * apuração sai `foraDoRegime`, que é o mesmo que acontece hoje. Se houver nota
 * nesse mês, a DATA é que está errada — e a regra geral a conta inteira, em vez
 * de jogá-la fora.
 *
 * `null` para competência malformada, como `janelaRbt12`.
 */
export function regraDaRbt12(args: {
  readonly competencia: string;
  /** `filial.inicioAtividade` — `YYYY-MM-DD`, ou `null` quando ninguém informou. */
  readonly inicioAtividade: string | null;
  readonly fuso?: string;
}): DecisaoRbt12 | null {
  const { competencia, inicioAtividade, fuso = FUSO_FISCAL } = args;
  const atual = parseCompetencia(competencia);
  const geral = janelaRbt12(competencia, fuso);
  if (atual === null || geral === null) return null;
  const regraGeral: DecisaoRbt12 = {
    regra: REGRA_RBT12.geral,
    janela: { inicioMs: geral.inicioMs, fimMs: geral.fimMs },
  };

  if (inicioAtividade === null) return regraGeral;
  const competenciaDeInicio = inicioAtividade.slice(0, 7);
  const inicio = parseCompetencia(competenciaDeInicio);
  // Uma data que não é `YYYY-MM-…` não decide nada — o schema já a recusa na
  // escrita; aqui só não se inventa um mês a partir dela.
  if (inicio === null) return regraGeral;

  const mesDeAtividade = atual.ano * 12 + atual.mes - (inicio.ano * 12 + inicio.mes) + 1;
  // Os meses entre o início e o fim da janela geral, que desde 2027 fecha um mês antes.
  const defasagem = valeCgsn190(competencia) ? 1 : 0;
  const mesesDaBase = mesDeAtividade - 1 - defasagem;
  if (mesDeAtividade < 1 || mesesDaBase > 11) return regraGeral;

  if (mesesDaBase < 1) {
    if (defasagem === 1) {
      return { regra: REGRA_RBT12.primeiraFaixa, mesDeAtividade, janela: regraGeral.janela };
    }
    const doMes = janelaDaCompetencia(competencia, fuso);
    if (doMes === null) return null;
    return { regra: REGRA_RBT12.proporcional, mesDeAtividade, mesesDaBase: 1, janela: doMes };
  }

  const inicioMs = inicioDaCompetencia(competenciaDeInicio, fuso);
  if (inicioMs === null) return null;
  return {
    regra: REGRA_RBT12.proporcional,
    mesDeAtividade,
    mesesDaBase,
    janela: { inicioMs, fimMs: geral.fimMs },
  };
}

/**
 * O início de atividade da EMPRESA a partir das filiais de uma raiz de CNPJ.
 *
 * A RBT12 é da pessoa jurídica, mas o campo mora em cada filial (é onde o
 * humano edita). Todas as filiais de uma raiz devem carregar a MESMA data — a
 * de abertura da matriz — e esta função é o que decide quando não carregam:
 *
 * - `null` não é opinião: é "ninguém informou nesta filial" e é ignorado, para
 *   que uma filial recém-cadastrada sem a data não desligue a regra da raiz;
 * - uma única data distinta é a data da empresa;
 * - **duas ou mais datas distintas** são um cadastro contraditório: não há
 *   como escolher sem chutar, e o chute tem direção (a mais recente pode ligar
 *   a proporcional numa empresa antiga). Volta `null` — a regra geral, que é o
 *   comportamento de antes do #1562 — e `divergente: true`, para o runner
 *   reportar em vez de calar.
 *
 * ⚠️ A igualdade é a do TEXTO canônico `YYYY-MM-DD` que `dataCivilSchema`
 * garante. `2015-03-10` e `2015-03-01` são datas DIFERENTES mesmo no mesmo mês
 * — e são divergência, ainda que dessem o mesmo mês de início: a contradição
 * está no cadastro, e é ele que precisa ser corrigido.
 */
export function resolverInicioAtividade(datas: readonly (string | null)[]): {
  readonly inicio: string | null;
  readonly divergente: boolean;
} {
  const distintas = new Set<string>();
  for (const d of datas) if (d !== null) distintas.add(d);
  if (distintas.size === 0) return { inicio: null, divergente: false };
  if (distintas.size === 1) return { inicio: [...distintas][0]!, divergente: false };
  return { inicio: null, divergente: true };
}
