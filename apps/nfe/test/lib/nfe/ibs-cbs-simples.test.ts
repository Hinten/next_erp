import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { roundReais } from '@delfrance/core/money';
import {
  NFeXsdValidationError,
  extrairTotaisNFe,
  generateNFe,
  validateXsd,
} from '@delfrance/integrations-nfe';
import {
  C_ATIV_SN,
  CRT,
  CSOSN,
  FIN_NFE_OPERACAO,
  ESTADO_FRETE,
  IND_INTERMED_OPERACAO,
  MODALIDADE_FRETE,
  TIPO_NFE,
  TP_NF_CREDITO,
  TP_NF_DEBITO,
  dvChaveAcesso,
  enderecoSchema,
  filialSchema,
  freteDoPedidoSchema,
  operacaoSchema,
  simplesNacionalConfigSchema,
  type Operacao,
  type SimplesNacionalConfig,
} from '@delfrance/schemas';

import type { FiscalItem, PedidoBundle } from '../../../lib/nfe/orchestrator/bundle';
import { NFeOrchestratorError } from '../../../lib/nfe/orchestrator/errors';
import {
  assertNotaBuildable,
  buildGeneratorInput,
} from '../../../lib/nfe/orchestrator/generator-input';
import {
  prepararIbsCbsSimples,
  type IbsCbsSimplesDoPedido,
} from '../../../lib/nfe/orchestrator/ibs-cbs-simples';

/**
 * The IBS/CBS of a Simples Nacional filial (NT 2026.005) from the filial's
 * settings to the generated XML. R$ 1.000.000 in 12 months → 8,45 % → CBS
 * 1,2954 %, IBS 0,0144 %.
 */
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2027-03-10T15:00:00Z'), toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

const CNPJ = '99999999000191';
const LIGADO = { enviarIbsCbsNaNfe: true, aliquotaDeclarada: 0.0845 };
const DESLIGADO = { ...LIGADO, enviarIbsCbsNaNfe: false };

const VENDA: Partial<Operacao> = { tipo: TIPO_NFE.saida, finNFe: FIN_NFE_OPERACAO.normal };
const DEVOLUCAO: Partial<Operacao> = {
  tipo: TIPO_NFE.entrada,
  finNFe: FIN_NFE_OPERACAO.devolucao,
};
const CREDITO_03: Partial<Operacao> = {
  tipo: TIPO_NFE.entrada,
  finNFe: FIN_NFE_OPERACAO.credito,
  tpNFCredito: TP_NF_CREDITO.retornoRecusaTotal,
};

const ENDERECO = enderecoSchema.parse({
  logradouro: 'Rua A',
  numero: '1',
  bairro: 'Centro',
  cep: '01001000',
  codigoMunicipio: '3550308',
  cidade: 'Sao Paulo',
  estado: 'SP',
});

function bundle(opts: {
  operacao?: Partial<Operacao>;
  pedido?: Record<string, unknown>;
  frete?: number;
  ibsCbsSimples?: IbsCbsSimplesDoPedido | null;
}): PedidoBundle {
  return {
    pedidoId: 'PED-1',
    filialId: 'F-1',
    pedido: opts.pedido ?? {},
    operacao: operacaoSchema.parse({
      nome: 'Venda',
      naturezaDaOperacao: 'Venda de mercadoria',
      cfop: '5102',
      cfopInterestadual: '6102',
      NCM: '61091000',
      unidade: 'UN',
      ehServico: false,
      ehExterior: false,
      ehConsumidorFinal: true,
      indIntermed: IND_INTERMED_OPERACAO.semIntermediador,
      ...VENDA,
      ...opts.operacao,
    }),
    filial: filialSchema.parse({
      razaoSocial: 'ACME LTDA',
      cnpj: CNPJ,
      ie: '111111111111',
      fantasia: null,
      cnae: null,
      iest: null,
      imun: null,
      sede: ENDERECO,
    }),
    cliente: { tipo: '0', cpf_cnpj: '52998224725', nome: 'Cliente Teste' },
    enderecoDest: ENDERECO,
    entrega: { tipo: 'enderecoFiscal' },
    integracaoPath: 'integracao/I-1',
    integracao: null,
    integracaoTipo: null,
    frete:
      opts.frete != null
        ? freteDoPedidoSchema.parse({
            estado: ESTADO_FRETE.iniciado,
            modalidade: MODALIDADE_FRETE.cif,
            valorCobrado: opts.frete,
          })
        : null,
    pagamentos: [],
    regrasImposto: [],
    ...(opts.ibsCbsSimples ? { ibsCbsSimples: opts.ibsCbsSimples } : {}),
  } as unknown as PedidoBundle;
}

function item(sku: string, preco: number, quantidade = 1, over: Partial<FiscalItem> = {}) {
  return {
    produtoUid: `prod-${sku}`,
    itemIndex: 0,
    sku,
    gtin: null,
    nomeDeVenda: `Produto ${sku}`,
    precoDeVenda: preco,
    descontoUnitario: null,
    quantidade,
    imposto: {
      origem: '0',
      unidade: 'UN',
      NCM: '61091000',
      cfop: '5102',
      configuracaoICMS: { crt: CRT.simplesNacional, csosn: CSOSN.tributadaSemCredito },
    },
    vProd: roundReais(preco * quantidade),
    vProdBruto: roundReais(preco * quantidade),
    dfeReferenciado: null,
    ajusteRtc: null,
    ...over,
  } as unknown as FiscalItem;
}

/** Only what the module reads: the Simples settings and the notas by chave. */
function fakeFs(opts: {
  config?: Partial<SimplesNacionalConfig> | null;
  notas?: ReadonlyArray<{ chave: string; xml: string | null; ultima_modificacao?: number }>;
}) {
  const consultas: string[] = [];
  let leiturasDaConfig = 0;
  const fs = {
    collection: (path: string) => ({
      doc: (id: string) => ({
        path: `${path}/${id}`,
        get: async () => {
          leiturasDaConfig += 1;
          return {
            exists: opts.config != null,
            data: () => (opts.config ? simplesNacionalConfigSchema.parse(opts.config) : undefined),
          };
        },
      }),
    }),
    collectionGroup: (grupo: string) => ({
      where: (campo: string, _op: string, valor: string) => ({
        get: async () => {
          expect([grupo, campo]).toEqual(['nfev4', 'chave']);
          consultas.push(valor);
          return {
            docs: (opts.notas ?? [])
              .filter((n) => n.chave === valor)
              .map((n, i) => ({
                ref: { path: `pedidos/ORIGEM/nfev4/s${i}` },
                data: () => ({
                  numeracao: 1,
                  serie: 1,
                  idLote: null,
                  infNFe: null,
                  xml_epec_proc: null,
                  xml_assinado: null,
                  nRec: null,
                  retries: 0,
                  cStat: null,
                  xMotivo: null,
                  justificativaContingencia: null,
                  error: null,
                  chave: n.chave,
                  xml_nfe_proc: n.xml,
                  ultima_modificacao: n.ultima_modificacao ?? 0,
                }),
              })),
          };
        },
      }),
    }),
  } as unknown as Firestore;
  return { fs, consultas, leituras: () => leiturasDaConfig };
}

const ligado = () => fakeFs({ config: LIGADO });

async function gerar(b: PedidoBundle, items: FiscalItem[], fs: Firestore) {
  const ibsCbsSimples = await prepararIbsCbsSimples(fs, b, items, false);
  const input = buildGeneratorInput(
    ibsCbsSimples ? { ...b, ibsCbsSimples } : b,
    items,
    7,
    1,
    'homologacao',
    1,
    '12345678',
  );
  return generateNFe(input);
}

const falhaDe = async (b: PedidoBundle, items: FiscalItem[], fs: Firestore): Promise<string> => {
  const err = await gerar(b, items, fs).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(NFeOrchestratorError);
  return (err as Error).message;
};

/** Against the vendored official schema; the nota is unsigned, so that one error is expected. */
async function errosXsd(nfeXml: string): Promise<string[]> {
  try {
    await validateXsd('NFe', nfeXml);
    return [];
  } catch (err) {
    if (!(err instanceof NFeXsdValidationError)) throw err;
    return err.errors.map((e) => e.message).filter((m) => !m.includes('Signature'));
  }
}

const tags = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))].map((m) => m[1]);

describe('a sale', () => {
  it('off, or with no Simples document: the XML is byte-identical', async () => {
    const items = [item('A', 100), item('B', 50)];
    const semDoc = await gerar(bundle({}), items, fakeFs({ config: null }).fs);
    const desligado = await gerar(bundle({}), items, fakeFs({ config: DESLIGADO }).fs);
    expect(desligado.nfeXml).toBe(semDoc.nfeXml);
    expect(semDoc.nfeXml).not.toMatch(/cAtivSN|IBSCBS|vItem|vNFTot/);
  });

  it('states code, classification, rates and values on every item, and the totals', async () => {
    const { nfeXml } = await gerar(bundle({}), [item('A', 100), item('B', 1000)], ligado().fs);
    expect(tags(nfeXml, 'cAtivSN')).toEqual(['01', '01']);
    expect(tags(nfeXml, 'cClassTrib')).toEqual(['000001', '000001']);
    expect(tags(nfeXml, 'pCBSSN')).toEqual(['1.2954', '1.2954']);
    // The last of each is the nota's total.
    expect(tags(nfeXml, 'vCBSSN')).toEqual(['1.30', '12.95', '14.25']);
    expect(tags(nfeXml, 'vIBSSN')).toEqual(['0.01', '0.14', '0.15']);
    expect(tags(nfeXml, 'vItem')).toEqual(['100.00', '1000.00']);
    expect(tags(nfeXml, 'vNFTot')).toEqual(['1100.00']);
    expect(tags(nfeXml, 'vNF')).toEqual(['1100.00']);
  });

  it('the base is what the Simples is charged on: − discount + freight, Σ = receita bruta', async () => {
    const items = [
      item('FORA', 40, 1, {
        imposto: { ...item('X', 1).imposto, compoeValorTotalDaNFe: false },
      }),
      item('A', 1000),
      item('B', 3000),
    ];
    const { nfeXml } = await gerar(
      bundle({ pedido: { descontoTotal: 400 }, frete: 500 }),
      items,
      ligado().fs,
    );
    // The discount splits 100/300; the freight goes whole on the first item that composes.
    expect(tags(nfeXml, 'vItem')).toEqual(['0.00', '1400.00', '2700.00']);
    expect(tags(nfeXml, 'vCBSSN')).toEqual(['0.00', '18.14', '34.98', '53.12']);
    expect(tags(nfeXml, 'vNFTot')).toEqual(['4100.00']);
    expect(extrairTotaisNFe(nfeXml)).toMatchObject({ receitaBruta: 4100, vNF: 4100, rtc: null });
  });

  it('the operação’s code wins: 90 goes without rates', async () => {
    const { nfeXml } = await gerar(
      bundle({ operacao: { cAtivSN: C_ATIV_SN.naoTributavel } }),
      [item('A', 100)],
      ligado().fs,
    );
    expect(nfeXml).toContain('<cAtivSN>90</cAtivSN>');
    expect(nfeXml).toContain('<IBSCBS><CST>410</CST><cClassTrib>410999</cClassTrib></IBSCBS>');
    expect(nfeXml).toContain('<IBSCBSTot><vBCIBSCBS>0.00</vBCIBSCBS></IBSCBSTot>');
  });

  it.each([
    ['no rate', { ...LIGADO, aliquotaDeclarada: null }, 'informe a alíquota efetiva'],
    ['a rate outside Anexo I', { ...LIGADO, aliquotaDeclarada: 0.2 }, 'não existe nas faixas'],
    ['Anexo II', { ...LIGADO, anexo: 'II' as const }, 'só o Anexo I'],
  ])('%s is refused before a número is used, by both paths', async (_, config, texto) => {
    const { fs } = fakeFs({ config });
    const items = [item('A', 100)];
    expect(await falhaDe(bundle({}), items, fs)).toContain(texto);
    // The batch path's pre-flight, which runs before the allocation.
    const ibsCbsSimples = (await prepararIbsCbsSimples(fs, bundle({}), items, false))!;
    expect(() => assertNotaBuildable(bundle({ ibsCbsSimples }), items, false)).toThrow(
      NFeOrchestratorError,
    );
  });

  it('an IPI with a fraction of a cent (cStat 1094) stops the pre-flight too, naming the items', async () => {
    const comIpi = (vIPI: number) =>
      item('A', 100, 1, {
        imposto: {
          ...item('X', 1).imposto,
          configuracaoIPI: { CST: '50', cEnq: '999', vBC: 100, pIPI: vIPI, vIPI },
        } as unknown as FiscalItem['imposto'],
      });
    const { fs } = ligado();
    const items = [comIpi(0.335), comIpi(0.335), comIpi(0.335)];
    const ibsCbsSimples = await prepararIbsCbsSimples(fs, bundle({}), items, false);
    // The batch reads this verdict BEFORE its transaction commits a número.
    expect(() => assertNotaBuildable(bundle({ ibsCbsSimples }), items, false)).toThrow(
      NFeOrchestratorError,
    );
    expect(await falhaDe(bundle({}), items, fs)).toMatch(/PED-1.*item\(s\) 1, 2, 3/);
    // Near-misses: whole cents, and the same fractions with the switch off.
    const inteiros = [comIpi(0.34), comIpi(0.33), comIpi(0.34)];
    const comInteiros = await prepararIbsCbsSimples(fs, bundle({}), inteiros, false);
    expect(
      assertNotaBuildable(bundle({ ibsCbsSimples: comInteiros }), inteiros, false),
    ).toBeUndefined();
    expect(assertNotaBuildable(bundle({}), items, false)).toBeUndefined();
  });

  it('refuses it together with the Reforma Tributária switch', async () => {
    const r = await prepararIbsCbsSimples(ligado().fs, bundle({}), [item('A', 100)], true);
    expect(r).toMatchObject({ tipo: 'recusado' });
  });

  it('names the item that is not CRT 1', async () => {
    const crt3 = item('B', 50, 1, {
      imposto: {
        ...item('X', 1).imposto,
        configuracaoICMS: { crt: CRT.regimeNormal, csosn: null },
      } as unknown as FiscalItem['imposto'],
    });
    expect(await falhaDe(bundle({}), [item('A', 100), crt3], ligado().fs)).toContain(
      'item 2: o imposto do item não é CRT 1',
    );
  });

  it('an entrada that is not a return goes out only with code 90', async () => {
    const entrada = { tipo: TIPO_NFE.entrada, finNFe: FIN_NFE_OPERACAO.normal, cfop: '1102' };
    const items = [item('A', 100)];
    for (const cAtivSN of [null, C_ATIV_SN.mercadoriaAnexoI]) {
      expect(
        await falhaDe(bundle({ operacao: { ...entrada, cAtivSN } }), items, ligado().fs),
      ).toContain('código de atividade 90');
    }
    const com90 = { ...entrada, cAtivSN: C_ATIV_SN.naoTributavel };
    const { nfeXml } = await gerar(bundle({ operacao: com90 }), items, ligado().fs);
    expect(nfeXml).toContain('<cAtivSN>90</cAtivSN>');
  });

  it('a nota de ajuste carries none of it (1307)', async () => {
    const ajuste = { finNFe: FIN_NFE_OPERACAO.ajuste };
    const { nfeXml } = await gerar(
      bundle({ operacao: ajuste }),
      [item('A', 100)],
      fakeFs({ config: { ...LIGADO, aliquotaDeclarada: null } }).fs,
    );
    expect(nfeXml).not.toMatch(/cAtivSN|IBSCBS|vNFTot/);
  });

  it('reads the settings once per batch', async () => {
    const f = ligado();
    const ctx = {
      docByPath: new Map(),
      regraByOperacaoPath: new Map(),
      resolverByOperacaoId: new Map(),
    };
    await prepararIbsCbsSimples(f.fs, bundle({}), [item('A', 1)], false, ctx);
    await prepararIbsCbsSimples(f.fs, bundle({}), [item('A', 1)], false, ctx);
    expect(f.leituras()).toBe(1);
  });
});

/** A sale this ERP generated in March at 8,45 %, authorized. */
async function vendaAutorizada(items: FiscalItem[], opts: Parameters<typeof bundle>[0] = {}) {
  const { nfeXml, chave } = await gerar(bundle(opts), items, ligado().fs);
  return { chave, xml: buildProc(nfeXml) };
}
const buildProc = (nfeXml: string) =>
  `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">${nfeXml}</nfeProc>`;

const refDe = (chaveAcesso: string, nItem: number | null) => ({
  dfeReferenciado: { chaveAcesso, nItem },
});

/** A chave with the right check digit, for a nota the test does not have. */
function chaveDe(aamm: string, cnpj = CNPJ): string {
  const sem = `35${aamm}${cnpj}55001000000001100000001`;
  return `${sem}${dvChaveAcesso(sem)}`;
}

describe('against the official schema', () => {
  it('a taxed sale, a code-90 one and a partial return are valid', async () => {
    const venda = await vendaAutorizada([item('A', 100, 3), item('B', 1000)], { frete: 50 });
    const isenta = await gerar(
      bundle({ operacao: { cAtivSN: C_ATIV_SN.naoTributavel } }),
      [item('A', 100)],
      ligado().fs,
    );
    const { fs } = fakeFs({ config: LIGADO, notas: [venda] });
    const parcial = await gerar(
      bundle({ operacao: { ...DEVOLUCAO, cfop: '1202' } }),
      [item('A', 100, 1, refDe(venda.chave, 1))],
      fs,
    );
    const vendaXml = venda.xml.slice(venda.xml.indexOf('<NFe'), venda.xml.indexOf('</nfeProc>'));
    expect(await errosXsd(vendaXml)).toEqual([]);
    expect(await errosXsd(isenta.nfeXml)).toEqual([]);
    expect(await errosXsd(parcial.nfeXml)).toEqual([]);
    // Near-miss: the schema really was read.
    expect(await errosXsd(vendaXml.replace('<cAtivSN>01', '<cAtivSN>05'))).not.toEqual([]);
  });
});

describe('a return mirrors the sale it refers to (NT 2026.005 §2.4)', () => {
  const devolucao = bundle({ operacao: { ...DEVOLUCAO, cfop: '1202' } });

  it('a full return states exactly what the sale did, whatever the rate is now', async () => {
    const venda = await vendaAutorizada([item('A', 100), item('B', 1000)], { frete: 500 });
    // Another month: the filial's rate changed.
    vi.setSystemTime(new Date('2027-05-10T15:00:00Z'));
    const { fs } = fakeFs({ config: { ...LIGADO, aliquotaDeclarada: 0.1 }, notas: [venda] });
    const { nfeXml } = await gerar(
      devolucao,
      [item('B', 1000, 1, refDe(venda.chave, 2)), item('A', 100, 1, refDe(venda.chave, 1))],
      fs,
    );
    expect(tags(nfeXml, 'pCBSSN')).toEqual(['1.2954', '1.2954']);
    // Item 1 carried the freight: 600 × 1.2954 % = 7.77.
    expect(tags(nfeXml, 'vCBSSN')).toEqual(['12.95', '7.77', '20.72']);
    expect(tags(nfeXml, 'vNFTot')).toEqual(['1100.00']);
  });

  it('does not depend on today’s settings: no rate, or a year without a split', async () => {
    const venda = await vendaAutorizada([item('A', 100)]);
    const items = [item('A', 100, 1, refDe(venda.chave, 1))];
    vi.setSystemTime(new Date('2029-01-10T15:00:00Z'));
    const { fs } = fakeFs({ config: { ...LIGADO, aliquotaDeclarada: null }, notas: [venda] });
    const { nfeXml } = await gerar(devolucao, items, fs);
    expect(tags(nfeXml, 'vCBSSN')).toEqual(['1.30', '1.30']);
    // Near-misses: a sale that day is refused, and so is a return with the
    // regular regime's switch on.
    expect(await falhaDe(bundle({}), [item('A', 100)], fs)).toContain('2027 e 2028');
    expect(await prepararIbsCbsSimples(fs, devolucao, items, true)).toMatchObject({
      tipo: 'recusado',
      motivo: expect.stringContaining('desligue "Emitir Reforma Tributária'),
    });
  });

  it('still copies it once the switch is off again, and only what a sale stated', async () => {
    const venda = await vendaAutorizada([item('A', 100)]);
    const { fs, consultas } = fakeFs({ config: DESLIGADO, notas: [venda] });
    const devolve = (chave: string) => [item('A', 100, 1, refDe(chave, 1))];
    const { nfeXml } = await gerar(devolucao, devolve(venda.chave), fs);
    expect(tags(nfeXml, 'vCBSSN')).toEqual(['1.30', '1.30']);
    expect(await errosXsd(nfeXml)).toEqual([]);

    // Near-misses, all today's XML and never a refusal: a sale that stated
    // nothing, one that is not in the ERP, a purchase, and the regular regime.
    const dela = (chave: string, rtc = false) =>
      prepararIbsCbsSimples(fs, devolucao, devolve(chave), rtc);
    const antes = await gerar(bundle({}), [item('A', 100)], fakeFs({ config: null }).fs);
    const semGrupo = fakeFs({
      config: DESLIGADO,
      notas: [{ chave: antes.chave, xml: buildProc(antes.nfeXml) }],
    });
    expect(
      await prepararIbsCbsSimples(semGrupo.fs, devolucao, devolve(antes.chave), false),
    ).toBeNull();
    expect(semGrupo.consultas).toEqual([antes.chave]);
    expect(await dela(chaveDe('2703'))).toBeNull();
    expect(await dela(chaveDe('2703', '14200166000187'))).toBeNull();
    expect(await dela(venda.chave, true)).toBeNull();
    // A sale from 2026 costs no query, nor does a filial that never had the settings.
    consultas.length = 0;
    expect(await dela(chaveDe('2612'))).toBeNull();
    const nunca = fakeFs({ config: null, notas: [venda] });
    expect(
      await prepararIbsCbsSimples(nunca.fs, devolucao, devolve(venda.chave), false),
    ).toBeNull();
    expect([...consultas, ...nunca.consultas]).toEqual([]);
  });

  it('off, an item it cannot copy does not cost the others theirs', async () => {
    const venda = await vendaAutorizada([item('A', 100), item('B', 1000)]);
    const semXml = chaveDe('2703');
    const pares = [
      [item('A', 100, 1, refDe(venda.chave, 1)), item('B', 1000, 1, refDe(semXml, 1))],
      // More than was sold.
      [item('A', 100, 1, refDe(venda.chave, 1)), item('B', 1000, 9, refDe(venda.chave, 2))],
    ];
    for (const items of pares) {
      const { fs } = fakeFs({ config: DESLIGADO, notas: [venda] });
      const { nfeXml } = await gerar(devolucao, items, fs);
      expect(tags(nfeXml, 'vCBSSN')).toEqual(['1.30', '1.30']); // item 1 and the total
      expect(nfeXml.split('<IBSCBS>').length - 1).toBe(1);
      expect(await errosXsd(nfeXml)).toEqual([]);
      // With the switch on, the same return is refused, naming the item.
      const ligada = fakeFs({ config: LIGADO, notas: [venda] });
      expect(await falhaDe(devolucao, items, ligada.fs)).toContain('item 2: ');
    }
  });

  it('a partial return takes its share of the values', async () => {
    const venda = await vendaAutorizada([item('A', 100, 3)]);
    const { fs } = fakeFs({ config: LIGADO, notas: [venda] });
    const { nfeXml } = await gerar(devolucao, [item('A', 100, 1, refDe(venda.chave, 1))], fs);
    expect(tags(nfeXml, 'vCBSSN')).toEqual(['1.30', '1.30']); // 3.89 / 3
  });

  it('more than was sold is refused', async () => {
    const venda = await vendaAutorizada([item('A', 100, 3)]);
    const { fs } = fakeFs({ config: LIGADO, notas: [venda] });
    expect(await falhaDe(devolucao, [item('A', 100, 4, refDe(venda.chave, 1))], fs)).toContain(
      'a quantidade devolvida (4) não cabe na do item de origem (3)',
    );
  });

  it('a sale from 2026 stated nothing: today’s XML, and no query', async () => {
    const chave = chaveDe('2612');
    const items = [item('A', 100, 1, refDe(chave, 1))];
    const f = ligado();
    const com = await gerar(devolucao, items, f.fs);
    const sem = await gerar(devolucao, items, fakeFs({ config: null }).fs);
    expect(com.nfeXml).toBe(sem.nfeXml);
    expect(f.consultas).toEqual([]);
  });

  it('a 2027 sale from before the switch stated nothing either', async () => {
    const { nfeXml, chave } = await gerar(
      bundle({}),
      [item('A', 100)],
      fakeFs({ config: null }).fs,
    );
    const { fs } = fakeFs({ config: LIGADO, notas: [{ chave, xml: buildProc(nfeXml) }] });
    const r = await gerar(devolucao, [item('A', 100, 1, refDe(chave, 1))], fs);
    expect(r.nfeXml).not.toMatch(/cAtivSN|IBSCBS|vNFTot/);
  });

  it('refuses what it cannot copy, saying which: no nota, no XML, no such item, a purchase', async () => {
    const chave = chaveDe('2703');
    const devolve = (ref: ReturnType<typeof refDe>) => [item('A', 100, 1, ref)];
    expect(await falhaDe(devolucao, devolve(refDe(chave, 1)), ligado().fs)).toContain(
      `nota de origem ${chave} não foi encontrado`,
    );
    expect(
      await falhaDe(
        devolucao,
        devolve(refDe(chave, 1)),
        fakeFs({ config: LIGADO, notas: [{ chave, xml: null }] }).fs,
      ),
    ).toContain('não foi encontrado no ERP');

    const venda = await vendaAutorizada([item('A', 100)]);
    const { fs } = fakeFs({ config: LIGADO, notas: [venda] });
    expect(await falhaDe(devolucao, devolve(refDe(venda.chave, 9)), fs)).toContain(
      'o item não foi encontrado na nota de origem',
    );
    // Near-miss: a purchase from 2026 is another company's, not "stated nothing".
    expect(
      await falhaDe(devolucao, devolve(refDe(chaveDe('2612', '14200166000187'), 1)), fs),
    ).toContain('devolução de compra');
  });

  it('reads the most recent of two docs with the same chave', async () => {
    const venda = await vendaAutorizada([item('A', 100)]);
    const { fs } = fakeFs({
      config: LIGADO,
      notas: [
        { chave: venda.chave, xml: '<nfeProc/>', ultima_modificacao: 1 },
        { ...venda, ultima_modificacao: 2 },
      ],
    });
    const { nfeXml } = await gerar(devolucao, [item('A', 100, 1, refDe(venda.chave, 1))], fs);
    expect(tags(nfeXml, 'vCBSSN')).toEqual(['1.30', '1.30']);
  });
});

/**
 * A crédito 03 may reference only the whole nota, so its items are found in the
 * sale by product code.
 */
describe('a refused delivery (nota de crédito 03) mirrors the whole sale', () => {
  const credito = (chNFeReferenciadas: string[]) =>
    bundle({ operacao: CREDITO_03, pedido: { chNFeReferenciadas } });

  it('finds each item by its product code, in any order', async () => {
    const venda = await vendaAutorizada([item('A', 100), item('B', 1000)]);
    const { fs } = fakeFs({ config: LIGADO, notas: [venda] });
    const r = await prepararIbsCbsSimples(
      fs,
      credito([venda.chave]),
      [item('B', 1000), item('A', 100)],
      false,
    );
    expect(r?.tipo === 'espelho' && r.itens.map((i) => i?.gTribSN?.vCBSSN)).toEqual([12.95, 1.3]);
  });

  it('reaches the XML with the Reforma Tributária off: 03 whole, 06 by item, both valid', async () => {
    const venda = await vendaAutorizada([item('A', 100, 3), item('B', 1000)]);
    const { fs } = fakeFs({ config: LIGADO, notas: [venda] });
    const total = await gerar(
      bundle({
        operacao: { ...CREDITO_03, cfop: '1202' },
        pedido: { chNFeReferenciadas: [venda.chave] },
      }),
      [item('A', 100, 3), item('B', 1000)],
      fs,
    );
    expect(tags(total.nfeXml, 'tpNFCredito')).toEqual(['03']);
    expect(tags(total.nfeXml, 'vCBSSN')).toEqual(['3.89', '12.95', '16.84']);
    expect(tags(total.nfeXml, 'vNFTot')).toEqual(['1300.00']);
    expect(total.nfeXml).toContain('<ICMSSN102>');
    const parcial = await gerar(
      bundle({
        operacao: { ...CREDITO_03, tpNFCredito: TP_NF_CREDITO.retornoRecusaParcial, cfop: '1202' },
      }),
      [item('A', 100, 1, refDe(venda.chave, 1))],
      fs,
    );
    expect(tags(parcial.nfeXml, 'vCBSSN')).toEqual(['1.30', '1.30']);
    expect(await errosXsd(total.nfeXml)).toEqual([]);
    expect(await errosXsd(parcial.nfeXml)).toEqual([]);
  });

  it('refuses an item the sale does not have, and a crédito with no nota', async () => {
    const venda = await vendaAutorizada([item('A', 100)]);
    const { fs } = fakeFs({ config: LIGADO, notas: [venda] });
    expect(
      await prepararIbsCbsSimples(fs, credito([venda.chave]), [item('Z', 100)], false),
    ).toMatchObject({ tipo: 'recusado', motivo: expect.stringContaining('item 1: o item não') });
    expect(await prepararIbsCbsSimples(fs, credito([]), [item('A', 100)], false)).toMatchObject({
      motivo: expect.stringContaining('falta a referência'),
    });
  });

  it('a sale from 2026: every item states nothing', async () => {
    const r = await prepararIbsCbsSimples(
      ligado().fs,
      credito([chaveDe('2612')]),
      [item('A', 100)],
      false,
    );
    expect(r).toEqual({ tipo: 'espelho', itens: [null] });
  });

  it('any other nota de crédito/débito is refused', async () => {
    const multa = { ...CREDITO_03, tpNFCredito: TP_NF_CREDITO.multaJuros };
    expect(
      await prepararIbsCbsSimples(ligado().fs, bundle({ operacao: multa }), [item('A', 1)], false),
    ).toMatchObject({ tipo: 'recusado' });
  });

  it('a débito 09 mirrors the supplier’s nota, refused like a purchase return', async () => {
    const debito = bundle({
      operacao: {
        finNFe: FIN_NFE_OPERACAO.debito,
        tpNFDebito: TP_NF_DEBITO.retornoRecusaParcial,
      },
    });
    const items = [item('A', 100, 1, refDe(chaveDe('2703', '14200166000187'), 1))];
    expect(await prepararIbsCbsSimples(ligado().fs, debito, items, false)).toMatchObject({
      motivo: expect.stringContaining('outro emitente'),
    });
    // With the switch off it goes out as it does today.
    const { fs } = fakeFs({ config: DESLIGADO });
    expect(await prepararIbsCbsSimples(fs, debito, items, false)).toBeNull();
  });
});
