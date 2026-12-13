/**
 * PL_010i_v1.02 (NT 2025.002 v1.60 + NT 2026.011 v1.00, published 07/12/2026;
 * homologação "até 07/12/2026", produção 14/12/2026) — what the pack changed
 * that this repo relies on, pinned against the VENDORED XSD. Each change has a
 * case the pack accepts and a near-miss it refuses, so a later pack that moves
 * one of them fails here by name. Companion to `pl010f.test.ts`.
 *
 * The change that mattered: `gTransfCred/competApur` (UB106a) became the
 * group's REQUIRED first child. SEFAZ-SP homologação enforced it from
 * 2026-12-08, and the old shape `<gTransfCred><vIBS/><vCBS/></gTransfCred>`
 * came back as cStat 225 with a `protNFe` that had no `chNFe` (#2381).
 *
 * The generator emits an UNSIGNED `<NFe>` and the schema requires `<Signature>`,
 * so the one error about the missing signature is filtered out; every other
 * error counts.
 */
import { describe, expect, it } from 'vitest';
import {
  FIN_NFE_OPERACAO,
  TP_NF_DEBITO,
  cClassTribDoTipo,
  grupoDeAjusteDoTipo,
  modoGruposImposto,
} from '@delfrance/schemas';

import { generateNFe } from '../../src/generator';
import { NFeXsdValidationError, validateXsd } from '../../src/xsd';
import { buildHomologacaoFixture, impostoCsosn102ComRtc } from '../helpers/homologacao-fixture';

/** Every XSD error of one generated XML, except the missing `<Signature>`. */
async function errosXsd(nfeXml: string): Promise<string[]> {
  try {
    await validateXsd('NFe', nfeXml);
    return [];
  } catch (err) {
    if (err instanceof NFeXsdValidationError) {
      return err.errors.map((e) => e.message).filter((m) => !m.includes('Signature'));
    }
    throw err;
  }
}

/** Replace exactly one occurrence, failing loudly when the anchor is absent. */
function trocar(xml: string, de: string, para: string): string {
  expect(xml, `anchor ${de}`).toContain(de);
  return xml.replace(de, para);
}

/** A nota de débito 05 (transferência de crédito na sucessão) — the live suite's shape. */
function debito05(): string {
  const tipo = {
    finNFe: FIN_NFE_OPERACAO.debito,
    tpNFDebito: TP_NF_DEBITO.transferenciaCreditoSucessao,
    tpNFCredito: null,
  };
  return generateNFe(
    buildHomologacaoFixture({
      numeracao: 1,
      serie: 2,
      cnpj: '99999999000191',
      ie: '111111111',
      imposto: impostoCsosn102ComRtc(),
      emitRtc: true,
      grupos: modoGruposImposto(tipo),
      operacao: { finNFe: tipo.finNFe, tpNFDebito: tipo.tpNFDebito },
      ajuste: {
        cClassTrib: cClassTribDoTipo(tipo)!,
        grupo: grupoDeAjusteDoTipo(tipo)!,
        vIBS: 1.5,
        vCBS: 13.5,
        competApur: '2026-11',
      },
    }),
  ).nfeXml;
}

const COMPET = '<competApur>2026-11</competApur>';

describe('PL_010i — the vendored pack', () => {
  it('a débito 05 with gTransfCred/competApur first is valid (only the signature is missing)', async () => {
    const xml = debito05();
    expect(xml).toContain(
      `<gTransfCred>${COMPET}<vIBS>1.50</vIBS><vCBS>13.50</vCBS></gTransfCred>`,
    );
    expect(await errosXsd(xml)).toEqual([]);
  });

  it('UB106a is 1-1: the pre-v1.60 gTransfCred (no competApur) is refused — SEFAZ answered 225', async () => {
    const erros = await errosXsd(trocar(debito05(), COMPET, ''));
    expect(erros).not.toEqual([]);
    expect(erros.join('\n')).toContain('competApur');
  });

  it('UB106a sits BEFORE vIBS — the same element after vCBS is refused', async () => {
    const xml = trocar(debito05(), COMPET, '');
    const movido = trocar(xml, '</vCBS></gTransfCred>', `</vCBS>${COMPET}</gTransfCred>`);
    expect(await errosXsd(movido)).not.toEqual([]);
  });

  it('competApur keeps the AAAA-MM facet — a full date is refused', async () => {
    const xml = trocar(debito05(), COMPET, '<competApur>2026-11-01</competApur>');
    expect(await errosXsd(xml)).not.toEqual([]);
  });
});
