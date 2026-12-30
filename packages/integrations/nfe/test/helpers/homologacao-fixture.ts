/**
 * Shared `GeneratorInput` fixture for the live homologação suites
 * (`emission.homologacao.test.ts`, `svc.homologacao.test.ts`).
 *
 * Single-item CSOSN 102 NF-e by default; `itens` adds lines and `devolucao`
 * turns it into the entrada a devolução pedido emits (#1683). **Stress-tested
 * free-text fields**:
 * marketplaces frequently ship fiscally-dirty data into address / razão
 * social / complemento fields (accents, `@#%$[]{}` etc.) — the fixture
 * intentionally seeds those shapes so every live round-trip proves the
 * sanitizer cleans them well enough for SEFAZ to accept the XML.
 *
 * Callers pass their own `serie` lane (see `homologacao-seed.ts` for the
 * lane registry) and a fresh `numeracao` per emission. `contingencia`
 * stamps tpEmis 6/7 + the B28/B29 pair for the SVC suite; omitting it
 * produces a normal tpEmis=1 NF-e.
 */
import {
  buildImpostoXml,
  buildPagXml,
  buildTotalXml,
  buildTranspXml,
  aggregateTotals,
  fmtMoney,
  type AjusteIbsCbsItem,
  type Imposto,
} from '../../src/tribute';
import {
  CRT,
  C_ATIV_SN,
  FIN_NFE_OPERACAO,
  IND_INTERMED_OPERACAO,
  IND_PRES_OPERACAO,
  MODO_GRUPOS_IMPOSTO,
  ORIGEM,
  TIPO_CLIENTE,
  UF_SIGLA,
  ibsCbsSimplesDoItem,
  type CAtivSN,
  type IbsCbsSimplesItem,
  type ModoGruposImposto,
} from '@delfrance/schemas';

import type { GeneratorInput } from '../../src/generator';

/**
 * Hand-built CSOSN 102 fixture — the minimum SN posture the tribute engine
 * builds. Default `PIS NT` + `COFINS NT` (CST 07) are stamped by the engine
 * itself when `configuracaoPIS` / `configuracaoCOFINS` are absent.
 */
export function impostoCsosn102(): Imposto {
  return {
    origem: ORIGEM.nacional,
    cfop: '5102',
    cfopInterestadual: '6102',
    NCM: '61099000',
    unidade: 'UN',
    configuracaoICMS: {
      crt: '1',
      csosn: '102',
    },
    configuracaoPIS: null,
    configuracaoCOFINS: null,
  };
}

/**
 * CSOSN 102 + a **Reforma Tributária (IBS/CBS/IS)** "tributação integral"
 * config (NT 2025.002) for the live RTC homologação test.
 *
 * **CST `000` + cClassTrib `000001` = "tributação integral"** (IBS/CBS apply
 * normally, no benefit; the first 3 digits of cClassTrib mirror the CST). This
 * is the generic full-taxation code — Simples Nacional has no specific code yet
 * (the fields are facultativos for CRT=1 until 2027-01-04). An earlier run with
 * the non-existent `000000` returned cStat=1023 ("Classificação Tributária do
 * IBS/CBS inexistente"); `000001` is the real Anexo III code. The alíquotas are
 * the documented 2025–2026 test rates (IBS 0,1% / CBS 0,9%). If SEFAZ still
 * rejects (1024 incompatible / 1026 alíquota), refine from the `xMotivo`.
 */
export function impostoCsosn102ComRtc(): Imposto {
  return {
    ...impostoCsosn102(),
    configuracaoIBSCBS: {
      CST: '000',
      cClassTrib: '000001',
      pIBSUF: 0.1,
      pIBSMun: 0,
      pCBS: 0.9,
    },
  };
}

/** `YYYY-MM-DD` for now + `days` — keeps date-bearing fixture fields evergreen. */
function isoDatePlusDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

export interface HomologacaoFixtureOpts {
  /** Fresh `nNF` per emission — draw from `seedNNF()` and increment. */
  readonly numeracao: number;
  /** The caller's serie lane — see the registry in `homologacao-seed.ts`. */
  readonly serie: number;
  /**
   * Emit CNPJ — MUST come from the loaded A1 cert. SEFAZ enforces "first 8
   * digits of emit CNPJ must match cert CNPJ-base" (rejection 213).
   */
  readonly cnpj: string;
  /**
   * IE registered at the state SEFAZ for the cert's CNPJ (`NFE_TEST_IE`) —
   * rejection 209 fires otherwise.
   */
  readonly ie: string;
  /**
   * SVC contingency stamp: tpEmis 6/7 + the B28/B29 pair. The generator
   * enforces dhCont presence and xJust 15–255 chars post-sanitization.
   */
  readonly contingencia?: {
    readonly tpEmis: 6 | 7;
    readonly dhCont: Date;
    readonly xJust: string;
  };
  /** Override the default CSOSN-102 imposto (e.g. the RTC variant). */
  readonly imposto?: Imposto;
  /** Emit the Reforma Tributária (IBS/CBS/IS) item + total groups. */
  readonly emitRtc?: boolean;
  /** Which `<imposto>` groups the item carries (`modoGruposImposto`); default `completo`. */
  readonly grupos?: ModoGruposImposto;
  /** Fields merged over the default saída/venda operação (e.g. a nota de débito, #330). */
  readonly operacao?: Partial<GeneratorInput['operacao']>;
  /**
   * The item's IBS/CBS adjustment (a nota de débito whose tipo binds a fixed
   * cClassTrib, #330) — handed to BOTH builders, as apps/nfe does.
   */
  readonly ajuste?: AjusteIbsCbsItem;
  /**
   * The det lines, one quantity each (#1683). Default: ONE line, `SKU-A` at
   * R$ 1.500,00 — byte-identical to the fixture before this option existed.
   */
  readonly itens?: ReadonlyArray<HomologacaoItem>;
  /** `ide/NFref/refNFe` — a note-level reference (#1683's NFref-only probes). */
  readonly chNFeReferenciadas?: readonly string[];
  /**
   * A devolução de venda (#1683): an ENTRADA (`tipo 0`, finNFe 4) the seller
   * issues for goods its own customer sent back — the shape `apps/nfe` emits
   * for a devolução pedido. tPag 90 / vPag 0 (a devolução carries no payment —
   * `apps/nfe` defaults an empty pagamento list to exactly this), no `<cobr>`,
   * no intermediador.
   *
   * ⚠️ The destinatário moves to RJ, so idDest=2 and the item CFOP defaults to
   * the interstate **2202** — never 1202: 1.202 sits on the old MOC B25-70
   * exemption list (NT 2013.005), so a devolução carrying it says nothing about
   * whether SEFAZ demands a reference at all, and a probe would read
   * "accepted" for the wrong reason.
   */
  readonly devolucao?: boolean;
}

/** One det line of the fixture (#1683). */
export interface HomologacaoItem {
  readonly cProd: string;
  readonly xProd?: string;
  /** Unit price; the line is always quantity 1, so it is also `vProd`. */
  readonly vUnCom: number;
  /** Default `5102`, or `2202` on a {@link HomologacaoFixtureOpts.devolucao}. */
  readonly cfop?: string;
  /** `det/DFeReferenciado` — the origin item this line refers to. */
  readonly dfeReferenciado?: { readonly chaveAcesso: string; readonly nItem?: number };
  /** The Simples Nacional's IBS/CBS of this line (NT 2026.005) — {@link simplesDaLinha}. */
  readonly simples?: IbsCbsSimplesItem;
}

/**
 * What a CRT 1 filial states on a line of `vProd` reais, by the shared rule, at
 * an effective rate of 8,45 % (R$ 1.000.000 in 12 months): CBS 1,2954 %, IBS
 * 0,0144 %.
 */
export function simplesDaLinha(
  vProd: number,
  cAtivSN: CAtivSN = C_ATIV_SN.mercadoriaAnexoI,
): IbsCbsSimplesItem {
  const r = ibsCbsSimplesDoItem({
    nota: { cAtivSNPadrao: cAtivSN, pIBSSN: 0.0144, pCBSSN: 1.2954 },
    cAtivSNOperacao: null,
    crt: CRT.simplesNacional,
    classificacao: null,
    componentes: { vProd, vDesc: 0, vFrete: 0, vSeg: 0, vOutro: 0 },
  });
  if (!r.ok) throw new Error(`simplesDaLinha: ${r.motivo}`);
  return r.item;
}

/** The fiscal address the devolução preset moves the destinatário to (idDest=2). */
const ENDERECO_DEST_RJ = {
  logradouro: 'Rua do Ouvidor',
  numero: '50',
  bairro: 'Centro',
  complemento: null,
  cep: '20040030',
  codigoMunicipio: '3304557',
  cidade: 'Rio de Janeiro',
  estado: UF_SIGLA.RJ,
} as const;

/** Build a complete `GeneratorInput` against homologação (one line unless `itens` says otherwise). */
export function buildHomologacaoFixture(opts: HomologacaoFixtureOpts): GeneratorInput {
  const imposto = opts.imposto ?? impostoCsosn102();
  const emitRtc = opts.emitRtc === true;
  const grupos = opts.grupos ?? MODO_GRUPOS_IMPOSTO.completo;
  const ajuste = opts.ajuste;
  const devolucao = opts.devolucao === true;
  const linhas: ReadonlyArray<HomologacaoItem> = opts.itens ?? [
    // xProd flows through sanitizeNFeText — accents + restricted chars
    // here exercise the per-item sanitization path.
    { cProd: 'SKU-A', xProd: 'Mercadoria com acentuação — ÁÉÍÓÚ@#$%', vUnCom: 1500 },
  ];
  const itensSemVItem = linhas.map((linha, i) => ({
    nItem: i + 1,
    cProd: linha.cProd,
    cEAN: 'SEM GTIN',
    xProd: linha.xProd ?? `Mercadoria ${linha.cProd}`,
    NCM: '61099000',
    CFOP: linha.cfop ?? (devolucao ? '2202' : '5102'),
    uCom: 'UN',
    qCom: 1,
    vUnCom: linha.vUnCom,
    vProd: linha.vUnCom,
    cEANTrib: 'SEM GTIN',
    uTrib: 'UN',
    qTrib: 1,
    vUnTrib: linha.vUnCom,
    // qTrib matches the det's qCom/qTrib above: it is the per-unit PIS/COFINS
    // qBCProd, so the default (null PIS/COFINS) fixture's XML is unchanged.
    impostoXml: buildImpostoXml(
      imposto,
      { vProd: linha.vUnCom, qTrib: 1 },
      {
        emitRtc,
        grupos,
        ...(ajuste != null ? { ajuste } : {}),
        ...(linha.simples != null ? { simples: linha.simples } : {}),
      },
    ),
    ...(linha.simples != null ? { cAtivSN: linha.simples.cAtivSN } : {}),
    ...(linha.dfeReferenciado != null ? { dfeReferenciado: linha.dfeReferenciado } : {}),
  }));
  // Every line is quantity 1 with no discount, freight or ST, so the note's
  // vNF — the amount the payment and the duplicata must match — is Σ vUnCom.
  const vTotal = linhas.reduce((soma, linha) => soma + linha.vUnCom, 0);

  const totals = aggregateTotals(
    linhas.map((linha) => ({
      item: { vProd: linha.vUnCom, qTrib: 1 },
      imposto,
      ...(ajuste != null ? { ajuste } : {}),
      ...(linha.simples != null ? { simples: linha.simples } : {}),
    })),
    {},
    { emitRtc, grupos },
  );
  const vItens = totals.simples?.vItens;
  const itens =
    vItens == null ? itensSemVItem : itensSemVItem.map((it, i) => ({ ...it, vItem: vItens[i]! }));

  const fixture: GeneratorInput = {
    ambiente: 'homologacao',
    numeracao: opts.numeracao,
    serie: opts.serie,
    dhEmi: new Date(),
    ...(opts.contingencia
      ? {
          tpEmis: opts.contingencia.tpEmis,
          dhCont: opts.contingencia.dhCont,
          xJust: opts.contingencia.xJust,
        }
      : {}),
    filial: {
      cnpj: opts.cnpj,
      // razão social often arrives from cadastro with stray symbols + accents.
      razaoSocial: 'EMPRESA HOMOLOGAÇÃO & CIA. LTDA — ME [@#$%]',
      fantasia: null,
      cnae: null,
      ie: opts.ie,
      iest: null,
      isuf: null,
      inicioAtividade: null,
      imun: null,
      ultimaModificacao: null,
      sede: {
        idExterno: null,
        // Endereço fields go through sanitizeNFeText (acentos stripped,
        // restricted chars dropped). Real marketplace data routinely
        // contains `Nº`, `°`, accentuated bairros, and stray symbols.
        logradouro: 'Rua das Açucenas Nº 1234 — Bloco A',
        numero: '1',
        bairro: 'Vila São João',
        complemento: 'Sala 12 — Andar 3º [@] $%',
        cep: '01001000',
        codigoMunicipio: '3550308',
        cidade: 'São Paulo',
        estado: UF_SIGLA.SP,
        cPais: '1058',
        pais: 'BRASIL',
        nome: null,
        cpf_cnpj: null,
        rg: null,
        ie: null,
        imun: null,
        email: null,
        telefone: null,
        timestamp: null,
        ultimaModificacao: null,
      },
    },
    operacao: {
      nome: 'Venda',
      naturezaDaOperacao: 'Venda de mercadoria',
      tipo: 1,
      ehServico: false,
      ehExterior: false,
      // The destinatário is a PESSOA FÍSICA with no IE, so `buildDest` stamps
      // indIEDest='9' (não contribuinte). SEFAZ rule 696 then demands
      // indFinal='1' — the operation must be marked as final-consumer. This
      // satisfies that cross-field check and matches what the fixture MEANS: a
      // marketplace-style sale to an end consumer without state inscription.
      ehConsumidorFinal: true,
      padrao: false,
      ativo: true,
      movimentaEstoque: true,
      movimentaIndisponivelEstoque: true,
      ehFiscal: true,
      auditarDevolucaoMarketplace: false,
      finNFe: 1,
      tpNFDebito: null,
      tpNFCredito: null,
      cAtivSN: null,
      indPres: IND_PRES_OPERACAO.naoPresencialInternet,
      // indIntermed='1' means the sale was brokered by a marketplace.
      // Pairs with the `infIntermed` block below (CNPJ + seller's
      // store ID on the marketplace). SEFAZ NT 2020.006.
      indIntermed: IND_INTERMED_OPERACAO.plataformaTerceiros,
      cfop: '5102',
      cfopInterestadual: '6102',
      NCM: '61099000',
      CEST: '2803800',
      unidade: 'UN',
      infCpl: null,
      ultimaModificacao: null,
      ...opts.operacao,
    },
    cliente: {
      tipo: TIPO_CLIENTE.pessoaFisica,
      // dest.xNome is replaced by the homologação literal — cliente.nome
      // here exists only for completeness; sanitization is exercised by
      // the address fields above.
      nome: 'CLIENTE HOMOLOGACAO',
      // ⚠️ A CPF destinatário (tag E03), and the reason is MEASURED, not a
      // preference. NT 2026.007's RV 12E02-10 reads *"se informado CNPJ do
      // Destinatário (tag: E02)"*, so a pessoa física is outside the rule
      // entirely — which is why `apps/nfe`'s `orchestrator.homologacao` and
      // `epec.homologacao`, which always built a PF destinatário, kept emitting
      // through the whole 181 outage. This is their exact document.
      //
      // ⚠️ THE OFFICIAL CNPJ ROUTE WAS TRIED FIRST AND SEFAZ REFUSED IT. Run
      // 35605049930 emitted with `PC3D315K000193` — a real row from SEFAZ's own
      // published "CNPJs alfa cadastrados no CCC de homologação" table — and got
      // cStat **181** again. That settles the open question in #1612: the table
      // is the **CCC**, the states' shared register, while 12E02-10 queries the
      // **LCC-RFB**, the federal one, and a CCC row does NOT imply an LCC-RFB
      // row. Do not re-try a CNPJ here: every attempt spends quota at a
      // rate-limited endpoint and feeds the 656 ban path.
      cpf_cnpj: '12345678909',
      idEstrangeiro: null,
      // ⚠️ `null`, not `IE_SENTINELA.naoContribuinte`, because the destinatário
      // is a pessoa física: `buildDest`'s ladder answers indIEDest='9' from
      // `tipo` alone (`!ehPJ`), so the sentinel would be inert here rather than
      // load-bearing, and a stray IE on a PF is one of the shapes
      // `parties.test.ts` exists to refuse.
      //
      // ⚠️ WHAT THIS COSTS, so nobody has to rediscover it: the live lane no
      // longer exercises `buildDest`'s pessoaJuridica branch — `<CNPJ>` instead
      // of `<CPF>` — nor the `IE_SENTINELA` round-trip that proved the sentinel
      // never reaches the signed XML. Both moved OFFLINE rather than
      // disappearing: `test/generator/parties.test.ts` pins the tag selection and
      // the whole indIEDest ladder including the sentinel, and
      // `test/xsd/cnpj-alfanumerico.test.ts` overrides `tipo` back to PJ so the
      // alfa `<CNPJ>` still meets the real XSD facet. The live emission is what
      // could not be kept: SEFAZ refuses every CNPJ we are allowed to use.
      ie: null,
      imun: null,
      isUF: null,
      email: null,
      telefone: null,
      telefonesAdicionais: [],
      telefoneGerenciado: false,
      observacoesInternas: null,
      timestamp: null,
      userCliente: null,
      idMercadoLivre: null,
      ultimaModificacao: null,
    },
    enderecoDest: {
      idExterno: null,
      logradouro: 'Avenida Brigadeiro Faria Lima — Nº 500',
      numero: '100',
      bairro: 'Jardim Paulistano (zona oeste)',
      complemento: 'Apto 101 — Bloco B [acentos: éáí] @$%',
      cep: '01001000',
      codigoMunicipio: '3550308',
      cidade: 'São Paulo',
      estado: UF_SIGLA.SP,
      cPais: '1058',
      pais: 'BRASIL',
      nome: null,
      cpf_cnpj: null,
      rg: null,
      ie: null,
      imun: null,
      email: null,
      telefone: null,
      timestamp: null,
      ultimaModificacao: null,
    },
    itens,
    totalXml: buildTotalXml(totals),
    // Exercise the optional <transporta> block (carrier disclosure).
    // modFrete='0' = CIF (frete contratado pelo Remetente) — the
    // sender contracts a third-party carrier. modes 3/4 ("transporte
    // próprio") would force the transporta CNPJ-base to match the
    // emit/dest CNPJ-base (rejection 846), which doesn't make sense
    // when a marketplace order uses a third-party carrier.
    transpXml: buildTranspXml({
      modFrete: '0',
      transporta: {
        CNPJ: '99999999000191',
        xNome: 'TRANSPORTADORA HOMOLOGACAO LTDA',
        IE: 'ISENTO',
        xEnder: 'Avenida das Cargas 100',
        xMun: 'Sao Paulo',
        UF: 'SP',
      },
    }),
    pagXml: buildPagXml([
      {
        tPag: '17',
        vPag: vTotal,
        // SEFAZ rejects PIX with cStat=391 when the <card> block is
        // absent; tpIntegra='2' (standalone — the marketplace / PSP
        // is the acquirer, not an integrated POS) plus the PSP CNPJ
        // satisfies the rule. Real production callers would pass
        // the actual acquirer CNPJ; the placeholder works in HOM.
        card: { tpIntegra: '2', CNPJ: '99999999000191' },
      },
    ]),
    // <infIntermed> — required when indIntermed='1'. CNPJ is the
    // marketplace's, idCadIntTran is the seller's store id on that
    // marketplace. Both fake here for HOM smoke; production reads
    // these from Pedido.intermediador (Phase D wiring).
    infIntermed: {
      CNPJ: '99999999000191',
      idCadIntTran: 'SELLER-HOMOLOGACAO-001',
    },
    // <cobr> — billing structure (fatura + duplicatas). Even though
    // this fixture pays via PIX (single tPag='17' of R$1500), shipping
    // a <cobr> alongside is structurally legal and exercises the typed
    // cobr builder end-to-end against live SEFAZ. vLiq + sum of
    // dup.vDup must match the pag.vPag total or SEFAZ rejects with a
    // cross-field cStat — here we use a single duplicata of 1500.00
    // to keep the math trivial. dVenc is derived (emission + 30 days):
    // SEFAZ rejects a duplicata that falls due before dhEmi, so a
    // hard-coded date would turn into a time bomb for the live suites.
    cobr: {
      fat: {
        nFat: 'FAT-HOMOLOG-001',
        vOrig: fmtMoney('vOrig', vTotal),
        vDesc: '0.00',
        vLiq: fmtMoney('vLiq', vTotal),
      },
      dup: [{ nDup: '001', dVenc: isoDatePlusDays(30), vDup: fmtMoney('vDup', vTotal) }],
    },
    // <infAdic.infCpl> — fiscal complementary text shown on the
    // DANFE. Marketplaces typically inject order ID + buyer name
    // here. Free-text, sanitized by the generator (≤5000 chars).
    infAdic: {
      infCpl:
        'Pedido marketplace #ML-HOMOLOG-001 — comprador: CLIENTE HOMOLOGACAO. ' +
        'Mercadoria sem valor fiscal — emitida em ambiente de homologacao.',
    },
    ...(opts.chNFeReferenciadas != null ? { chNFeReferenciadas: opts.chNFeReferenciadas } : {}),
  };
  if (!devolucao) return fixture;

  // The devolução preset — see {@link HomologacaoFixtureOpts.devolucao}.
  // `infIntermed` and `cobr` are dropped by destructuring, never set to
  // undefined: the generator reads presence.
  const { infIntermed: _infIntermed, cobr: _cobr, ...semPagamento } = fixture;
  return {
    ...semPagamento,
    operacao: {
      ...fixture.operacao,
      nome: 'Devolucao',
      naturezaDaOperacao: 'Devolucao de venda',
      tipo: 0,
      finNFe: FIN_NFE_OPERACAO.devolucao,
      indIntermed: IND_INTERMED_OPERACAO.semIntermediador,
      cfop: '1202',
      cfopInterestadual: '2202',
      ...opts.operacao,
    },
    enderecoDest: { ...fixture.enderecoDest, ...ENDERECO_DEST_RJ },
    pagXml: buildPagXml([{ tPag: '90', vPag: 0 }]),
  };
}
