import { describe, expect, it } from 'vitest';
import { TIPO_AVISO, TIPO_AVISO_LABELS } from '@delfrance/schemas';
import { MENSAGENS_POR_TIPO } from './mensagens';

/**
 * The wording of the Loja Integrada listing avisos (step 11) — the Enviar's and the Pausar's or
 * Reativar's — rendered with the params their producer writes (`apps/loja-integrada`'s listing
 * dispatch; a copied literal is the only way to hold the writer's params against this reader, since
 * `apps/web` has no edge to that app).
 */

const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaAnuncio];

describe('the Enviar aviso', () => {
  it('is titled like its label and carries no runbook — the fix is on the produto page', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS[TIPO_AVISO.lojaIntegradaAnuncio]);
    expect(mensagem.runbook).toBeUndefined();
  });

  it('names the store and the produto, and carries the job’s own sentence verbatim', () => {
    const corpo = mensagem.corpo({
      loja: 'Loja A',
      produto: 'prod-pai',
      acao: 'enviar',
      codigo: 'loja-nao-respondeu',
      mensagem: 'A Loja Integrada não respondeu.',
    });
    expect(corpo).toContain('Loja A');
    expect(corpo).toContain('prod-pai');
    expect(corpo).toContain('A Loja Integrada não respondeu.');
    // The code is the machine's, never the sentence a person reads.
    expect(corpo).not.toContain('loja-nao-respondeu');
  });

  describe('what closes it', () => {
    const ENVIAR = 'O aviso se encerra quando o produto for enviado de novo com sucesso.';
    const corpo = (acao: string, codigo: string) =>
      mensagem.corpo({
        loja: 'Loja A',
        produto: 'prod-pai',
        acao,
        ...(codigo === '' ? {} : { codigo }),
        mensagem: 'Frase.',
      });

    it.each([
      [
        'NEAR-MISS: an Enviar row whose params name a Pausar',
        'pausar',
        'loja-nao-respondeu',
        ENVIAR,
      ],
      ['NEAR-MISS: an Enviar row whose params name a Reativar', 'reativar', 'credencial', ENVIAR],
      ['an Enviar’s row', 'enviar', 'loja-nao-respondeu', ENVIAR],
      ['NEAR-MISS: a Pausar’s lost value', 'pausar', 'dado-perdido', ENVIAR],
      ['NEAR-MISS: a Pausar’s row with no code', 'pausar', '', ENVIAR],
    ])('%s (`%s`, `%s`) ⇒ %s', (_caso, acao, codigo, frase) => {
      expect(corpo(acao, codigo).endsWith(frase)).toBe(true);
    });

    it('a row with no action read ⇒ the Enviar sentence', () => {
      expect(mensagem.corpo({ loja: 'Loja A', produto: 'prod-pai' }).endsWith(ENVIAR)).toBe(true);
    });
  });

  it('⚠️ NEAR-MISS: a missing sentence shows the placeholder, never "undefined"', () => {
    const corpo = mensagem.corpo({ loja: 'Loja A', produto: 'prod-pai' });
    expect(corpo).toContain('—');
    expect(corpo).not.toContain('undefined');
  });
});

describe('the status aviso', () => {
  const status = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaAnuncioStatus];
  const STATUS =
    'O aviso se encerra quando Pausar, Reativar ou Enviar terminar com sucesso neste produto.';
  const ENVIAR = 'O aviso se encerra quando o produto for enviado de novo com sucesso.';

  it('is titled like its label and carries no runbook — the fix is on the produto page', () => {
    expect(status.titulo).toBe(TIPO_AVISO_LABELS[TIPO_AVISO.lojaIntegradaAnuncioStatus]);
    expect(status.runbook).toBeUndefined();
  });

  it('names the store and the produto, and carries the job’s own sentence verbatim', () => {
    const corpo = status.corpo({
      loja: 'Loja A',
      produto: 'prod-pai',
      acao: 'reativar',
      codigo: 'loja-nao-respondeu',
      mensagem: 'A loja não respondeu. O produto pode continuar pausado.',
    });
    expect(corpo).toBe(
      'Na loja Loja A, o produto prod-pai: A loja não respondeu. O produto pode continuar ' +
        `pausado. ${STATUS}`,
    );
    // The code is the machine's, never the sentence a person reads.
    expect(corpo).not.toContain('loja-nao-respondeu');
  });

  it.each([
    ['a Pausar’s row', STATUS, { acao: 'pausar', codigo: 'loja-nao-respondeu' }],
    ['a Reativar’s row', STATUS, { acao: 'reativar', codigo: 'credencial' }],
    ['NEAR-MISS: a lost value', ENVIAR, { acao: 'pausar', codigo: 'dado-perdido' }],
    ['NEAR-MISS: no code', ENVIAR, { acao: 'pausar' }],
    ['NEAR-MISS: a code that is not text', ENVIAR, { acao: 'pausar', codigo: 1 }],
    ['NEAR-MISS: an Enviar’s action', ENVIAR, { acao: 'enviar', codigo: 'loja-nao-respondeu' }],
    ['NEAR-MISS: no action', ENVIAR, { codigo: 'loja-nao-respondeu' }],
  ] as const)('what closes it: %s ⇒ %s', (_caso, frase, lidos) => {
    const corpo = status.corpo({
      loja: 'Loja A',
      produto: 'prod-pai',
      ...lidos,
      mensagem: 'Frase.',
    });
    expect(corpo.endsWith(`Frase. ${frase}`)).toBe(true);
  });

  it('⚠️ NEAR-MISS: a missing sentence shows the placeholder, never "undefined"', () => {
    const corpo = status.corpo({ loja: 'Loja A', produto: 'prod-pai' });
    expect(corpo).toContain('—');
    expect(corpo).not.toContain('undefined');
  });
});
