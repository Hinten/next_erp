import { describe, expect, it } from 'vitest';
import { ESTADO_NFE } from '@delfrance/schemas';

import { ROTULO_ENVIO_SEM_RESPOSTA, rotuloEstadoNfe } from './envioSemResposta';

describe('rotuloEstadoNfe', () => {
  const MARCA = 'A SEFAZ não respondeu ao envio desta NF-e.';

  it.each([ESTADO_NFE.enviando, ESTADO_NFE.aguardandoResposta])(
    'a marked in-flight NF-e (estado %s) reads "Sem resposta da SEFAZ"',
    (estado) => {
      expect(rotuloEstadoNfe({ estado, nRec: null, error: MARCA })).toBe(ROTULO_ENVIO_SEM_RESPOSTA);
    },
  );

  it.each([
    ['unmarked', { estado: ESTADO_NFE.enviando, nRec: null, error: null }, 'Enviando'],
    [
      'on a receipt',
      { estado: ESTADO_NFE.aguardandoResposta, nRec: '351000000000001', error: MARCA },
      'Aguardando resposta',
    ],
    ['out of flight', { estado: ESTADO_NFE.rejeitada, nRec: null, error: MARCA }, 'Rejeitada'],
  ] as const)('near-miss: %s keeps the estado label', (_caso, nota, rotulo) => {
    expect(rotuloEstadoNfe(nota)).toBe(rotulo);
  });
});
