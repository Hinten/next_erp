import { z } from 'zod';
import {
  MICROS_LOWER_BOUND,
  MILLIS_UPPER_BOUND,
  dataCivilNoFuso,
  formatIsoNoFuso,
  microsDeDataHoraNoFuso,
  somarDiasCivis,
} from '@delfrance/core/datetime';
import { integracaoTipoSchema } from '../integracao';
import { FUSO_FISCAL } from '../simplesNacional/competencia';

const dia = z.iso.date();
export function limitesTimestampPedido(startUs: number, endExclusiveUs: number) {
  return {
    inicioUs: Math.max(startUs, MICROS_LOWER_BOUND),
    fimUs: endExclusiveUs,
    inicioMs: Math.ceil(startUs / 1000),
    fimMs: Math.min(Math.ceil(endExclusiveUs / 1000), MILLIS_UPPER_BOUND + 1),
  };
}
const datasVendasSchema = z.strictObject({ inicio: dia, fim: dia });
export type DatasVendas = z.infer<typeof datasVendasSchema>;
export const vendasPeriodoConsultaSchema = datasVendasSchema.extend({
  incluirCores: z.boolean().nullable().optional(),
});
export type ConsultaVendasPeriodo = z.infer<typeof vendasPeriodoConsultaSchema>;

export interface JanelaVendas extends DatasVendas {
  inicioUs: number;
  fimExclusivoUs: number;
}

function anoAnterior(data: string) {
  return String(Number(data.slice(0, 4)) - 1).padStart(4, '0') + data.slice(4);
}

/** Keep the real leap day on either side. A lone Feb 29 has no counterpart. */
export function janelasVendas({ inicio, fim }: DatasVendas, agora: number) {
  const hoje = dataCivilNoFuso(agora, FUSO_FISCAL);
  if (inicio > fim || fim > hoje || !somarDiasCivis(inicio, 0) || !somarDiasCivis(fim, 0))
    return null;
  const parcial = fim === hoje;
  const hora = formatIsoNoFuso(agora, FUSO_FISCAL).slice(11, 23);
  function janela(de: string, ate: string, aberta: boolean): JanelaVendas | null {
    const inicioUs = microsDeDataHoraNoFuso(de + 'T00:00:00', FUSO_FISCAL);
    const fimExclusivoUs = microsDeDataHoraNoFuso(
      aberta ? ate + 'T' + hora : somarDiasCivis(ate, 1) + 'T00:00:00',
      FUSO_FISCAL,
    );
    if (inicioUs === null || fimExclusivoUs === null) return null;
    return { inicio: de, fim: ate, inicioUs, fimExclusivoUs };
  }
  const atual = janela(inicio, fim, parcial);
  if (!atual) return null;
  let de = anoAnterior(inicio);
  let ate = anoAnterior(fim);
  const diaSemPar = !somarDiasCivis(ate, 0);
  if (!somarDiasCivis(de, 0)) de = de.slice(0, 4) + '-03-01';
  if (diaSemPar) ate = ate.slice(0, 4) + '-02-28';
  // Include the previous leap day when comparing complete February months.
  if (
    !parcial &&
    fim.endsWith('-02-28') &&
    inicio <= fim.slice(0, 7) + '-01' &&
    somarDiasCivis(fim, 1)?.endsWith('-03-01') &&
    somarDiasCivis(ate, 1)?.endsWith('-02-29')
  ) {
    ate = somarDiasCivis(ate, 1)!;
  }
  const anterior = de > ate ? null : janela(de, ate, parcial && !diaSemPar);
  if (de <= ate && !anterior) return null;
  return { atual, anterior, horaParcial: parcial ? hora.slice(0, 5) : null };
}

const natural = z.int().nonnegative();
export const vendasPeriodoRespostaSchema = z.strictObject({
  geradoEm: natural,
  contas: z.array(
    z.strictObject({
      id: z.string(),
      nome: z.string(),
      tipo: integracaoTipoSchema,
      ativa: z.boolean(),
      cor: z.int().nullable().optional(),
    }),
  ),
  linhas: z.array(
    z.strictObject({
      anterior: z.boolean(),
      dia,
      conta: z.string().nullable(),
      bruto: z.int(),
      devolucoes: z.int(),
      pedidos: natural,
    }),
  ),
  valoresInvalidos: natural,
  operacoesNaoResolvidas: natural,
});
export type VendasPeriodo = z.infer<typeof vendasPeriodoRespostaSchema>;
export type LinhaVendas = VendasPeriodo['linhas'][number];
