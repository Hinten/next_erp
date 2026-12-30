/**
 * The NF-e of a Simples Nacional filial (CRT 1) stating IBS/CBS — NT 2026.005 —
 * against the VENDORED official schema. Each accepted shape has a near-miss the
 * schema refuses, so the test cannot pass because nothing was validated.
 *
 * The generator emits an UNSIGNED `<NFe>` and the schema requires `<Signature>`,
 * so the one error about the missing signature is filtered out. A valid schema
 * does not prove SEFAZ accepts the note: that is `rtc.homologacao.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import {
  C_ATIV_SN,
  FIN_NFE_OPERACAO,
  MODO_GRUPOS_IMPOSTO,
  TP_NF_CREDITO,
  type IbsCbsSimplesItem,
} from '@delfrance/schemas';

import { generateNFe } from '../../src/generator';
import { NFeXsdValidationError, validateXsd } from '../../src/xsd';
import {
  buildHomologacaoFixture,
  simplesDaLinha,
  type HomologacaoFixtureOpts,
} from '../helpers/homologacao-fixture';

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

function trocar(xml: string, de: string, para: string): string {
  expect(xml, `anchor ${de}`).toContain(de);
  return xml.replace(de, para);
}

function xmlDe(over: Partial<HomologacaoFixtureOpts> = {}): string {
  return generateNFe(
    buildHomologacaoFixture({
      numeracao: 1,
      serie: 4,
      cnpj: '99999999000191',
      ie: '111111111',
      ...over,
    }),
  ).nfeXml;
}

const linha = (vUnCom: number, simples?: IbsCbsSimplesItem) => ({
  cProd: 'SKU-A',
  vUnCom,
  ...(simples != null ? { simples } : {}),
});
const VENDA = {
  itens: [linha(100, simplesDaLinha(100)), linha(50, simplesDaLinha(50, C_ATIV_SN.naoTributavel))],
};

describe('Simples Nacional IBS/CBS — the official schema', () => {
  it('a sale with a taxed item and a code-90 item is valid', async () => {
    const xml = xmlDe(VENDA);
    expect(xml).toContain('<indTot>1</indTot><cAtivSN>01</cAtivSN></prod>');
    expect(xml).toContain('<indTot>1</indTot><cAtivSN>90</cAtivSN></prod>');
    expect(xml).toContain('</imposto><vItem>100.00</vItem></det>');
    expect(xml).toContain('<vNFTot>150.00</vNFTot>');
    // Must not be sent by CRT 1 outside the regular regime.
    expect(xml).not.toMatch(/tpRegimeIBSCBS|<gIBSCBS>/);
    expect(await errosXsd(xml)).toEqual([]);
  });

  it('a note without any of it carries none of the tags', async () => {
    const xml = xmlDe({ itens: [linha(100), linha(50)] });
    expect(xml).not.toMatch(/cAtivSN|IBSCBS|gTribSN|vItem|vNFTot/);
    expect(await errosXsd(xml)).toEqual([]);
  });

  it('a devolução keeps vItem before DFeReferenciado', async () => {
    const xml = xmlDe({
      devolucao: true,
      itens: [
        {
          ...linha(100, simplesDaLinha(100)),
          dfeReferenciado: { chaveAcesso: '1'.repeat(44), nItem: 1 },
        },
      ],
    });
    expect(xml).toContain('<vItem>100.00</vItem><DFeReferenciado>');
    expect(await errosXsd(xml)).toEqual([]);
  });

  it('a nota de crédito 03 (refused delivery) carries the group alone', async () => {
    const xml = xmlDe({
      ...VENDA,
      grupos: MODO_GRUPOS_IMPOSTO.somenteIbsCbs,
      operacao: {
        tipo: 0,
        finNFe: FIN_NFE_OPERACAO.credito,
        tpNFCredito: TP_NF_CREDITO.retornoRecusaTotal,
      },
    });
    expect(xml).toContain('<imposto><IBSCBS><CST>000</CST>');
    expect(await errosXsd(xml)).toEqual([]);
  });

  it.each([
    ['an activity code that does not exist', '<cAtivSN>01</cAtivSN>', '<cAtivSN>05</cAtivSN>'],
    [
      'cAtivSN before indTot',
      '<indTot>1</indTot><cAtivSN>01</cAtivSN>',
      '<cAtivSN>01</cAtivSN><indTot>1</indTot>',
    ],
    ['totals without vBCIBSCBS', '<vBCIBSCBS>0.00</vBCIBSCBS>', ''],
    ['a rate with 5 decimals', '<pCBSSN>1.2954</pCBSSN>', '<pCBSSN>1.29538</pCBSSN>'],
    ['gTribSN without gCBSSN', '<gCBSSN><pCBSSN>1.2954</pCBSSN><vCBSSN>1.30</vCBSSN></gCBSSN>', ''],
  ])('refuses %s', async (_, de, para) => {
    expect(await errosXsd(trocar(xmlDe(VENDA), de, para))).not.toEqual([]);
  });
});
