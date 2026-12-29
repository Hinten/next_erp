/**
 * A aritmética do Simples Nacional: RBT12 → faixa → alíquota efetiva, e a
 * redução de uma NF-e a receita bruta.
 *
 * **Puro e total** — sem relógio, sem rede, sem Firestore. É o que permite que
 * o runner mensal, o backfill e a tela da filial usem a MESMA conta em vez de
 * três cópias que divergem devagar. Ver a regra de extração em
 * `packages/schemas` no CLAUDE.md da raiz.
 */
import { roundReais } from '@delfrance/core/money';

import type { NFeTotais } from '../nfe';
import { REGRA_RBT12, type RegraRbt12 } from './inicioAtividade';
import {
  TETO_SIMPLES_NACIONAL,
  tabelaSimples,
  type AnexoSimples,
  type FaixaSimples,
} from './tabelas';

/** Por que não há alíquota para uma RBT12. */
export const SEM_ALIQUOTA = {
  /** RBT12 zero — empresa sem receita nos 12 meses; não há o que dividir. */
  semReceita: 'semReceita',
  /** Acima de R$ 4.800.000 — fora do Simples; a conta não se aplica. */
  acimaDoTeto: 'acimaDoTeto',
  /** RBT12 negativa (devoluções > vendas no acumulado) — não é uma receita. */
  negativa: 'negativa',
} as const;

export type SemAliquota = (typeof SEM_ALIQUOTA)[keyof typeof SEM_ALIQUOTA];

/** Resultado da apuração de uma alíquota. */
export type ResultadoAliquota =
  | { readonly ok: true; readonly faixa: FaixaSimples; readonly aliquotaEfetiva: number }
  | { readonly ok: false; readonly motivo: SemAliquota };

/**
 * A faixa que cobre uma RBT12, ou `null` acima do teto.
 *
 * ⚠️ O teto de cada faixa é **inclusivo**: R$ 180.000,00 exatos ainda é 1ª
 * faixa; R$ 180.000,01 já é a 2ª. Errar essa borda troca a alíquota inteira, e
 * é a única coisa que os testes de fronteira ao lado existem para travar.
 */
export function faixaDoRbt12(
  anexo: AnexoSimples,
  rbt12: number,
  /** O ano da competência: a 6ª faixa mudou em 2027. */
  ano: number,
): FaixaSimples | null {
  return tabelaSimples(anexo, ano).find((f) => rbt12 <= f.ate) ?? null;
}

/**
 * `[(RBT12 × nominal) − parcelaDeduzir] / RBT12`.
 *
 * ⚠️ **Não arredondada.** A alíquota não é dinheiro; arredondá-la a 2 casas
 * moveria o imposto de cada nota. `roundReais` entra só quando o resultado
 * vira reais, em {@link impostoDaReceita}.
 */
export function aliquotaEfetiva(
  anexo: AnexoSimples,
  rbt12: number,
  ano: number,
): ResultadoAliquota {
  if (rbt12 < 0) return { ok: false, motivo: SEM_ALIQUOTA.negativa };
  if (rbt12 === 0) return { ok: false, motivo: SEM_ALIQUOTA.semReceita };
  if (rbt12 > TETO_SIMPLES_NACIONAL) return { ok: false, motivo: SEM_ALIQUOTA.acimaDoTeto };

  const faixa = faixaDoRbt12(anexo, rbt12, ano);
  // Inalcançável enquanto a última faixa terminar no teto — mas a tabela é
  // dado, e um dado editado não deve virar `undefined` silencioso.
  if (faixa === null) return { ok: false, motivo: SEM_ALIQUOTA.acimaDoTeto };

  return { ok: true, faixa, aliquotaEfetiva: (rbt12 * faixa.nominal - faixa.deduzir) / rbt12 };
}

/**
 * The rate of a competência under the rule `regraDaRbt12` chose for it.
 *
 * ⚠️ `primeiraFaixa` (months 1 and 2 from 2027) states the 1st band's rate only
 * while the window is empty, as it must be for a company that did not exist yet.
 * Revenue in it means the start DATE is wrong — `2027` typed for `2017` — and the
 * general calculation stands: 4 % on an old company would under-declare.
 */
export function aliquotaDaRegra(args: {
  readonly regra: RegraRbt12;
  readonly anexo: AnexoSimples;
  readonly rbt12: number;
  readonly ano: number;
}): ResultadoAliquota {
  const { regra, anexo, rbt12, ano } = args;
  if (regra === REGRA_RBT12.primeiraFaixa && rbt12 === 0) {
    const faixa = tabelaSimples(anexo, ano)[0]!;
    return { ok: true, faixa, aliquotaEfetiva: faixa.nominal };
  }
  return aliquotaEfetiva(anexo, rbt12, ano);
}

/** O imposto atribuído a uma receita, em reais. */
export function impostoDaReceita(receita: number, aliquota: number): number {
  return roundReais(receita * aliquota);
}

/**
 * RBT12 of a company in its first months: the mean of the base's months × 12
 * (CGSN 140 art. 22 §2º). Which months are the base, and how many, is
 * `regraDaRbt12`'s decision (`inicioAtividade.ts`), never the caller's.
 *
 * Recebe a receita JÁ SOMADA da janela-base, não mês a mês, porque é o que o
 * agregado do Firestore devolve (ver `runApuracaoSimples`): a média de `n`
 * meses é a soma deles dividida por `n`, e o resultado é o mesmo.
 *
 * ⚠️ A base começa no MÊS DE INÍCIO, não 12 meses antes: os meses sem atividade
 * não existem para a média. Contá-los como zero inflaria a média por uma receita
 * que a data diz não existir.
 *
 * ⚠️ **Só com a DATA de início, nunca por heurística.** Deduzir "empresa nova"
 * de "meses com receita < 12" é indistinguível de uma empresa antiga que passou
 * meses sem vender, e o erro tem direção — tratar a antiga como nova troca a
 * soma bruta por média × 12 e pode SUBIR a faixa; o contrário desce. Por isso a
 * regra exige `filial.inicioAtividade` (#1562) e, sem ela, a regra geral vale.
 *
 * Arredondada em reais: é dinheiro, como a RBT12 da regra geral.
 */
export function rbt12Proporcional(args: {
  /** 1 a 11 — quantos meses a janela-base tem. */
  readonly mesesDaBase: number;
  /** A receita somada dessa janela. */
  readonly receitaDaBase: number;
}): number {
  const { mesesDaBase, receitaDaBase } = args;
  if (!Number.isInteger(mesesDaBase) || mesesDaBase < 1 || mesesDaBase > 11) {
    throw new RangeError(`rbt12Proporcional: meses da base fora de 1..11: ${mesesDaBase}`);
  }
  return roundReais((receitaDaBase * 12) / mesesDaBase);
}

/**
 * Uma NF-e reduzida a receita bruta, em reais e SEM sinal.
 *
 * Receita bruta é o preço da operação: produtos menos descontos
 * incondicionais, mais o que for cobrado do adquirente a título de frete,
 * seguro e demais despesas acessórias.
 *
 * ⚠️ **ICMS-ST e IPI ficam de fora** (LC 123 art. 3º §1º), e é por isso que a
 * definição é montada a partir das PARTES em vez de partir do `vNF` — `vNF` já
 * carrega ambos. Pelo mesmo motivo IBS/CBS/IS não entram: são "por fora" e
 * vivem em `totais.rtc`, que a soma nunca toca.
 */
export function receitaBrutaDeNota(totais: NFeTotais): number {
  // ⚠️ LÊ o campo, não recalcula. O agregado mensal soma `totais.receitaBruta`
  // direto do índice; se esta função recalculasse a partir dos componentes, ler
  // UMA nota e somar MIL notas passariam a ter fontes diferentes da mesma
  // grandeza — e duas fontes divergem devagar, sem nada falhar. Quem grava é
  // `extrairTotaisNFe`; que ele e a definição abaixo concordem é o que o teste
  // de `receitaBrutaDeComponentes` trava.
  return totais.receitaBruta;
}

/**
 * A DEFINIÇÃO de receita bruta, sobre componentes soltos — o que
 * `extrairTotaisNFe` grava em `totais.receitaBruta`.
 *
 * Separada de {@link receitaBrutaDeNota} de propósito: uma é a definição, a
 * outra é a leitura do que foi gravado. O teste que compara as duas é o que
 * impede o campo gravado de se afastar da fórmula.
 */
export function receitaBrutaDeComponentes(c: {
  readonly vProd: number;
  readonly vDesc: number;
  readonly vFrete: number;
  readonly vSeg: number;
  readonly vOutro: number;
}): number {
  return roundReais(c.vProd - c.vDesc + c.vFrete + c.vSeg + c.vOutro);
}

/**
 * O sinal com que uma nota entra na receita bruta do mês: `+1` soma, `-1`
 * subtrai, `0` não é receita.
 *
 * ⚠️ **`tpNF` sozinho não decide.** Uma devolução pode ser entrada (o cliente
 * nos devolveu — receita negativa) ou saída (nós devolvemos ao fornecedor —
 * não é receita nenhuma), e as duas carregam `finNFe = 4`. A tabela:
 *
 * | tpNF | finNFe | sinal | por quê |
 * |---|---|---|---|
 * | 1 saída | 1 normal | `+1` | a venda |
 * | 1 saída | 2 complementar | `+1` | complementa o valor de uma venda anterior |
 * | 1 saída | 3 ajuste | `0` | corrige informação, não movimenta preço |
 * | 1 saída | 4 devolução | `0` | devolução de COMPRA — nunca foi nossa receita |
 * | 0 entrada | 4 devolução | `-1` | o cliente devolveu: receita negativa no mês |
 * | 0 entrada | 1,2,3 | `0` | compra, não venda |
 * | 0/1 | 5 crédito | `0` | ajuste de IBS/CBS (NT 2025.002) — 03/04: ver abaixo |
 * | 0/1 | 6 débito | `0` | idem — multa, juros, estorno de crédito… |
 *
 * ⚠️ O `0` de "saída + ajuste" é deliberadamente conservador: uma NF-e de
 * ajuste PODE carregar valor, e nesse caso a receita fica subestimada. Preferir
 * subestimar aqui seria errado se fosse silencioso — por isso o runner conta
 * essas notas à parte, para que a contabilidade veja quantas foram ignoradas em
 * vez de descobrir a diferença no PGDAS-D.
 *
 * As notas de crédito e de débito (finNFe 5/6) também são `0` e caem no mesmo
 * `notasNeutras`. Para quase todos os tipos o motivo é o da tabela: movimentam
 * IBS/CBS entre contribuinte e fisco (multa, juros, estorno ou transferência de
 * crédito, pagamento antecipado…), não o preço de uma venda — a receita da
 * operação já entrou pela nota original.
 *
 * ⚠️ Crédito 03 (recusa no recebimento / destinatário não localizado) e crédito
 * 04 (redução de valor) são a exceção: esses DIMINUEM a receita real, porque
 * venda cancelada e desconto saem da receita bruta. Ficam em `0` DE PROPÓSITO
 * (decidido em 2026-09-30, #1687), como o "saída + ajuste" acima: a RBT12 fica
 * um pouco superestimada — o lado seguro, alíquota maior e nunca menor — e a
 * nota aparece em `notasNeutras`. Abatê-las é mudar `sinalDe`, não este
 * comentário.
 */
export function sinalDaReceita(totais: NFeTotais): -1 | 0 | 1 {
  return sinalDe(totais.tpNF, totais.finNFe);
}

/**
 * O mesmo julgamento a partir do PAR de códigos, sem a nota inteira.
 *
 * Existe porque o agregado mensal recebe do Firestore grupos `(tpNF, finNFe)`
 * com as somas já feitas — nunca notas individuais. Sem isto a regra seria
 * reescrita lá, e duas cópias de uma tabela de sinais divergem em silêncio:
 * a soma continua saindo, só sai errada.
 */
export function sinalDe(tpNF: NFeTotais['tpNF'], finNFe: NFeTotais['finNFe']): -1 | 0 | 1 {
  if (tpNF === 1) return finNFe === 1 || finNFe === 2 ? 1 : 0;
  return finNFe === 4 ? -1 : 0;
}

/**
 * O imposto do Simples ATRIBUÍDO a uma nota: a receita bruta dela vezes a
 * alíquota efetiva da competência em que foi emitida.
 *
 * ⚠️ **É um rateio, não o imposto devido.** O DAS é apurado MENSALMENTE sobre a
 * receita segregada do período (PGDAS-D), nunca nota a nota. Este número serve
 * a relatório de margem e custo; quem apura o DAS é a contabilidade.
 *
 * ⚠️ **Derivado, não gravado.** A nota já guarda `totais` e a apuração do mês
 * já guarda a alíquota, então gravar um terceiro campo criaria uma cópia que
 * pode divergir das duas fontes — e exigiria um backfill próprio sobre todo o
 * histórico. Uma competência recalculada corrige o passado por consequência,
 * que é o comportamento certo para uma estimativa.
 */
export function impostoEstimadoDaNota(
  totais: NFeTotais,
  aliquotaEfetivaDaCompetencia: number,
): number {
  return impostoDaReceita(contribuicaoDaNota(totais), aliquotaEfetivaDaCompetencia);
}

/** A contribuição assinada de uma nota para a receita bruta do mês. */
export function contribuicaoDaNota(totais: NFeTotais): number {
  return roundReais(receitaBrutaDeNota(totais) * sinalDaReceita(totais));
}
