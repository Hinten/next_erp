/**
 * The price valve's parser (the production switch-on, 2026-12-18).
 *
 * The property under test is the DIRECTION of every doubt: anything but the
 * exact `on` writes nothing, and anything in the canary list that is not a
 * well-formed `<integracaoId>:<item_id>` names nothing. Each PAR below has a
 * near-miss that must stay on the safe side.
 */
import { describe, expect, it } from 'vitest';

import {
  CANARIO_PRECO_TODOS,
  MODO_PRECO,
  chaveDoCanario,
  descreverValvulaPreco,
  lerCanarioPreco,
  lerValvulaPreco,
  precoAoVivo,
} from './valvulaPreco';

const CONTA = 'contaTeste_01';
const ITEM = 22_934_567_891;

describe('o modo', () => {
  it('PAR — as três grafias EXATAS são os três estados', () => {
    expect(lerValvulaPreco('off', '').modo).toBe(MODO_PRECO.off);
    expect(lerValvulaPreco('dry-run', '').modo).toBe(MODO_PRECO.dryRun);
    expect(lerValvulaPreco('on', '').modo).toBe(MODO_PRECO.on);
  });

  it('⛔ QUASE-IGUAL — qualquer outra grafia é `off`, e é marcada como NÃO reconhecida', () => {
    for (const bruto of ['ON', ' on', 'on ', 'true', '1', 'yes', 'dryrun', 'dry_run', 'Dry-Run']) {
      const v = lerValvulaPreco(bruto, '*');
      expect(v.modo, bruto).toBe('off');
      expect(v.modoReconhecido, bruto).toBe(false);
    }
  });

  it('ausente e em branco são o PADRÃO documentado (`off`), não um erro de digitação', () => {
    for (const bruto of [undefined, '', '   ']) {
      const v = lerValvulaPreco(bruto, undefined);
      expect(v.modo).toBe('off');
      expect(v.modoReconhecido).toBe(true);
    }
  });
});

describe('o canário', () => {
  it('em branco ⇒ nenhum; exatamente `*` (com espaços em volta) ⇒ todos', () => {
    expect(lerCanarioPreco(undefined)).toEqual({ tipo: 'nenhum' });
    expect(lerCanarioPreco('  ')).toEqual({ tipo: 'nenhum' });
    expect(lerCanarioPreco(CANARIO_PRECO_TODOS)).toEqual({ tipo: 'todos' });
    expect(lerCanarioPreco(' * ')).toEqual({ tipo: 'todos' });
  });

  it('PAR — uma lista com espaços e vírgulas é lida entrada a entrada', () => {
    const c = lerCanarioPreco(` ${CONTA}:${String(ITEM)} , ${CONTA}:7`);
    expect(c).toEqual({
      tipo: 'lista',
      chaves: new Set([`${CONTA}:${String(ITEM)}`, `${CONTA}:7`]),
      entradas: 2,
      malformadas: [],
    });
  });

  it('⛔ QUASE-IGUAL — uma entrada MALFORMADA não nomeia nada (estreita, nunca alarga) e só a POSIÇÃO é guardada', () => {
    const c = lerCanarioPreco(
      [
        `${CONTA}:${String(ITEM)}`,
        `${CONTA}:0${String(ITEM)}`, // leading zero
        `${CONTA}:-1`,
        `${CONTA}:1e5`,
        `${String(ITEM)}`, // no conta
        `${CONTA}:`,
        `:${String(ITEM)}`,
        `con/ta:${String(ITEM)}`,
        '*', // a star INSIDE a list is not "everything"
        '',
      ].join(','),
    );
    expect(c).toEqual({
      tipo: 'lista',
      chaves: new Set([`${CONTA}:${String(ITEM)}`]),
      entradas: 10,
      malformadas: [2, 3, 4, 5, 6, 7, 8, 9, 10],
    });
  });
});

describe('precoAoVivo — quem escreve', () => {
  it('⚠️ só `on` E um canário que nomeia o anúncio (ou `*`)', () => {
    const nomeado = `${CONTA}:${String(ITEM)}`;
    const casos: readonly (readonly [string, string, boolean])[] = [
      ['on', '*', true],
      ['on', nomeado, true],
      ['on', '', false],
      ['on', `${CONTA}:${String(ITEM + 1)}`, false],
      ['on', `outra:${String(ITEM)}`, false],
      ['dry-run', '*', false],
      ['dry-run', nomeado, false],
      ['off', '*', false],
      ['ON', '*', false],
    ];
    for (const [modo, canario, esperado] of casos) {
      expect(precoAoVivo(lerValvulaPreco(modo, canario), CONTA, ITEM), `${modo} | ${canario}`).toBe(
        esperado,
      );
    }
  });

  it('a chave é `<integracaoId>:<item_id>` sem zeros nem separadores', () => {
    expect(chaveDoCanario(CONTA, ITEM)).toBe(`${CONTA}:22934567891`);
  });
});

describe('descreverValvulaPreco — o que vai ao log', () => {
  it('⛔ a FORMA do canário, nunca os ids que ele nomeia', () => {
    const v = lerValvulaPreco('on', `${CONTA}:${String(ITEM)},lixo`);
    const descrito = descreverValvulaPreco(v);
    expect(descrito).toEqual({
      modo: 'on',
      modoReconhecido: true,
      canario: { tipo: 'lista', entradas: 2, validas: 1, malformadas: [2] },
    });
    expect(JSON.stringify(descrito)).not.toContain(String(ITEM));
    expect(JSON.stringify(descrito)).not.toContain(CONTA);
  });
});
