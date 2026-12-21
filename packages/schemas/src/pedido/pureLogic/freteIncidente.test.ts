import { describe, expect, it } from 'vitest';
import {
  incidenteSchema,
  ORIGEM_INCIDENTE,
  TIPO_INCIDENTE,
  TIPO_RESOLUCAO,
} from '../collection/incidente';
import { freteIncidenteBloqueado, operacoesFreteIncidente } from './freteIncidente';
const reenvio = { tipo: TIPO_RESOLUCAO.enviadoOutroItem };
const devolucao = { tipo: TIPO_RESOLUCAO.etiquetaDeDevolucao };
describe('incident shipping', () => {
  it.each([
    [{}, []],
    [{ resolucao: devolucao }, ['devolucao', 'codigo']],
    [{ resolucao: reenvio }, []],
    [{ tipo: TIPO_INCIDENTE.troca, resolucao: reenvio }, ['reenvio']],
    [{ tipo: TIPO_INCIDENTE.troca, origem: ORIGEM_INCIDENTE.devolucao, resolucao: reenvio }, []],
    [{ tipo: TIPO_INCIDENTE.troca, resolucao: { tipo: TIPO_RESOLUCAO.outro } }, []],
    [{ origem: ORIGEM_INCIDENTE.pedidoMercadoLivre, resolucao: devolucao }, []],
    [{ origem: ORIGEM_INCIDENTE.pedidoShopee, resolucao: devolucao }, []],
  ] as const)('restricts actions for %o', (input, expected) =>
    expect(operacoesFreteIncidente(incidenteSchema.parse(input))).toEqual(expected),
  );
  it('preserves legacy data and locks the payment window before posting', () => {
    const inc = incidenteSchema.parse({
      resolucao: { ...devolucao, frete: { estado: 'iniciado', ehReverso: true, legacy: true } },
    });
    expect(inc.resolucao!.frete!.legacy).toBe(true);
    expect(freteIncidenteBloqueado(inc)).toBe(false);
    inc.resolucao!.frete!.printLabelId = 'x';
    expect(freteIncidenteBloqueado(inc)).toBe(true);
  });
});
