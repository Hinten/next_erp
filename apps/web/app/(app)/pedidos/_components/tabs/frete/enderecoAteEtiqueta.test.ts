import { describe, expect, it } from 'vitest';
import {
  ESTADO_FRETE,
  ESTADOS_FRETE_NAO_POSTADO,
  estadoFreteSchema,
  type EstadoFrete,
} from '@delfrance/schemas';
import { etiquetaPendente } from './enderecoAteEtiqueta';

const semEtiqueta = (estado: EstadoFrete | null) => ({
  estado,
  printLabelId: null,
  codRastreio: null,
});

describe('etiquetaPendente', () => {
  it.each([...ESTADOS_FRETE_NAO_POSTADO])('is pending at %s with no label', (estado) => {
    expect(etiquetaPendente(semEtiqueta(estado))).toBe(true);
  });

  it('treats a missing estado as iniciado', () => {
    expect(etiquetaPendente(semEtiqueta(null))).toBe(true);
  });

  it.each([
    ESTADO_FRETE.aguardandoPostagem,
    ESTADO_FRETE.checkFinalizado,
    ESTADO_FRETE.postado,
    ESTADO_FRETE.entregue,
    ESTADO_FRETE.cancelado,
    ESTADO_FRETE.error,
    ESTADO_FRETE.fulfillment,
  ])('is NOT pending at %s', (estado) => {
    expect(etiquetaPendente(semEtiqueta(estado))).toBe(false);
  });

  it('splits the whole estado enum exactly along ESTADOS_FRETE_NAO_POSTADO', () => {
    for (const estado of estadoFreteSchema.options) {
      expect(etiquetaPendente(semEtiqueta(estado)), estado).toBe(
        ESTADOS_FRETE_NAO_POSTADO.has(estado),
      );
    }
  });

  it('closes the window once a label is anchored, even in a pre-label estado', () => {
    const base = semEtiqueta(ESTADO_FRETE.despachoAutorizado);
    expect(etiquetaPendente(base)).toBe(true);
    expect(etiquetaPendente({ ...base, printLabelId: 'me-order-1' })).toBe(false);
    expect(etiquetaPendente({ ...base, codRastreio: 'AA123BR' })).toBe(false);
  });

  it('is not pending without a frete block', () => {
    expect(etiquetaPendente(null)).toBe(false);
    expect(etiquetaPendente(undefined)).toBe(false);
  });
});
