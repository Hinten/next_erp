/**
 * A synchronous authorization REJECTION whose `protNFe/infProt` has no `chNFe`.
 *
 * Since 2026-12-08 SEFAZ-SP homologação answers the nota de débito 05
 * (`gTransfCred`, `rtc.homologacao.test.ts`) with an `infProt` that goes from
 * `verAplic` straight to `dhRecbto`. `TProtNFe` requires `chNFe`, so the response
 * gate threw `NFeXsdValidationError` and nobody saw the cStat — #2029's failure
 * mode, in `retEnviNFe` this time. `validateRetEnviNFe` tolerates exactly that
 * shape; every near-miss below must keep throwing.
 *
 * Every reply here is hand-written mock data: a fictitious emitente
 * (99999999000191) and stand-in cStats. The cStat SEFAZ really sends for the
 * débito 05 is what the live lane reports once this gate lets it through.
 *
 * The operation half drives the REAL `postSoapValidated` (request XSD gate,
 * transport guards, response gate) with `soap`'s `HttpClient` replaced, so it
 * pins the wiring as well as the rule — including that the async poll
 * (`retConsReciNFe`) stays strict.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const request = vi.hoisted(() => vi.fn());
vi.mock('soap', () => ({
  HttpClient: class {
    request(...args: unknown[]): unknown {
      return request(...args);
    }
  },
}));

import { getEndpoints } from '../../src/endpoints/index';
import { generateNFe } from '../../src/generator';
import { autorizarLote, consultarLote } from '../../src/operations/index';
import { signNFe } from '../../src/sign';
import type { SefazCall } from '../../src/soap/index';
import { NFeXsdValidationError, validateRetEnviNFe, validateXsd } from '../../src/xsd/index';
import { certificadoDeTeste, NFE_NS } from '../helpers/evento-fixture';
import { buildHomologacaoFixture } from '../helpers/homologacao-fixture';

/** 44 digits in the `TChNFe` shape for a fictitious emitente — never a real note. */
const CHAVE_FICTICIA = '35261299999999000191550040000000011123456780';
const DH_RECBTO = '2026-12-10T13:38:30-03:00';

interface ProtOpts {
  /** `null` = no `<chNFe>` element at all (the shape SEFAZ-SP sends). */
  readonly chNFe?: string | null;
  readonly cStat?: string;
  readonly xMotivo?: string;
  readonly nProt?: string;
  readonly tpAmb?: string;
  readonly idAttr?: boolean;
}

function infProt(o: ProtOpts = {}): string {
  const chNFe = o.chNFe === undefined ? null : o.chNFe;
  return (
    `<infProt${o.idAttr ? ' Id="ID135260000123456"' : ''}>` +
    `<tpAmb>${o.tpAmb ?? '2'}</tpAmb><verAplic>SP_NFE_PL009_V4</verAplic>` +
    (chNFe === null ? '' : `<chNFe>${chNFe}</chNFe>`) +
    `<dhRecbto>${DH_RECBTO}</dhRecbto>` +
    (o.nProt ? `<nProt>${o.nProt}</nProt>` : '') +
    `<cStat>${o.cStat ?? '225'}</cStat>` +
    `<xMotivo>${o.xMotivo ?? 'Rejeicao: Falha no Schema XML da NFe'}</xMotivo>` +
    `</infProt>`
  );
}

/** A sync `retEnviNFe` (lote 104) carrying one protNFe. */
function retEnvi(o: ProtOpts = {}): string {
  return (
    `<retEnviNFe xmlns="${NFE_NS}" versao="4.00">` +
    `<tpAmb>2</tpAmb><verAplic>SP_NFE_PL009_V4</verAplic>` +
    `<cStat>104</cStat><xMotivo>Lote processado</xMotivo>` +
    `<cUF>35</cUF><dhRecbto>${DH_RECBTO}</dhRecbto>` +
    `<protNFe versao="4.00">${infProt(o)}</protNFe>` +
    `</retEnviNFe>`
  );
}

/** The async `retConsReciNFe` (poll by nRec) carrying one protNFe. */
function retConsReci(o: ProtOpts = {}): string {
  return (
    `<retConsReciNFe xmlns="${NFE_NS}" versao="4.00">` +
    `<tpAmb>2</tpAmb><verAplic>SP_NFE_PL009_V4</verAplic><nRec>351000000123456</nRec>` +
    `<cStat>104</cStat><xMotivo>Lote processado</xMotivo>` +
    `<cUF>35</cUF><dhRecbto>${DH_RECBTO}</dhRecbto>` +
    `<protNFe versao="4.00">${infProt(o)}</protNFe>` +
    `</retConsReciNFe>`
  );
}

/** The same reply with every element under an `nfe:` prefix instead of the default namespace. */
function prefixado(xml: string): string {
  return xml
    .replace(`xmlns="${NFE_NS}"`, `xmlns:nfe="${NFE_NS}"`)
    .replace(/<(\/?)([A-Za-z]\w*)/g, '<$1nfe:$2');
}

const AUTORIZADA = {
  cStat: '100',
  xMotivo: 'Autorizado o uso da NF-e',
  nProt: '135260000123456',
} as const;

describe('validateRetEnviNFe — the rejection without chNFe', () => {
  it('accepts a rejection whose infProt has no chNFe', async () => {
    await expect(validateRetEnviNFe(retEnvi({ chNFe: null }))).resolves.toBeUndefined();
  });

  it('accepts a 4-digit RTC rejection the same way', async () => {
    await expect(
      validateRetEnviNFe(retEnvi({ chNFe: null, cStat: '1132', xMotivo: 'Rejeicao: stand-in' })),
    ).resolves.toBeUndefined();
  });

  it('accepts it with an Id on infProt', async () => {
    await expect(
      validateRetEnviNFe(retEnvi({ chNFe: null, idAttr: true })),
    ).resolves.toBeUndefined();
  });

  it('accepts 656 without chNFe — Consumo Indevido must reach the caller, not hide behind a crash', async () => {
    await expect(
      validateRetEnviNFe(
        retEnvi({ chNFe: null, cStat: '656', xMotivo: 'Rejeicao: Consumo Indevido' }),
      ),
    ).resolves.toBeUndefined();
  });

  it('accepts the same rejection with namespace-prefixed elements (<nfe:infProt>)', async () => {
    // Control first: the XSD itself takes the prefixed form, so the case below
    // exercises the tolerance and not a document the schema would refuse anyway.
    await expect(
      validateXsd('retEnviNFe', prefixado(retEnvi({ chNFe: CHAVE_FICTICIA }))),
    ).resolves.toBeUndefined();
    await expect(validateRetEnviNFe(prefixado(retEnvi({ chNFe: null })))).resolves.toBeUndefined();
  });

  it('leaves the plain XSD gate strict — the tolerance lives in validateRetEnviNFe only', async () => {
    await expect(validateXsd('retEnviNFe', retEnvi({ chNFe: null }))).rejects.toBeInstanceOf(
      NFeXsdValidationError,
    );
  });

  it('still accepts a fully valid reply, either outcome', async () => {
    await expect(validateRetEnviNFe(retEnvi({ chNFe: CHAVE_FICTICIA }))).resolves.toBeUndefined();
    await expect(
      validateRetEnviNFe(retEnvi({ chNFe: CHAVE_FICTICIA, ...AUTORIZADA })),
    ).resolves.toBeUndefined();
  });

  // ---- near-misses: each must keep throwing ----

  it.each([
    ['100 (autorizada)', AUTORIZADA],
    ['150 (autorizada fora de prazo)', { ...AUTORIZADA, cStat: '150' }],
    ['110 (denegada)', { cStat: '110', xMotivo: 'Uso Denegado', nProt: '135260000123456' }],
    ['302 (denial / irregular destinatário)', { cStat: '302', xMotivo: 'stand-in' }],
    ['204 (duplicidade)', { cStat: '204', xMotivo: 'Duplicidade de NF-e' }],
    ['539 (duplicidade, chave diferente)', { cStat: '539', xMotivo: 'Duplicidade de NF-e' }],
    ['104 (a LOTE code inside a protocol)', { cStat: '104', xMotivo: 'Lote processado' }],
  ])('rejects a protocol without chNFe whose cStat is %s', async (_rotulo, o) => {
    await expect(validateRetEnviNFe(retEnvi({ chNFe: null, ...o }))).rejects.toBeInstanceOf(
      NFeXsdValidationError,
    );
  });

  it('rejects a prefixed authorized protocol without chNFe too', async () => {
    await expect(
      validateRetEnviNFe(prefixado(retEnvi({ chNFe: null, ...AUTORIZADA }))),
    ).rejects.toBeInstanceOf(NFeXsdValidationError);
  });

  it('rejects a chNFe that is PRESENT but empty — "missing" means no element, not anything', async () => {
    await expect(validateRetEnviNFe(retEnvi({ chNFe: '' }))).rejects.toBeInstanceOf(
      NFeXsdValidationError,
    );
    const autoFechado = retEnvi({ chNFe: null }).replace(
      '</verAplic><dhRecbto>',
      '</verAplic><chNFe/><dhRecbto>',
    );
    expect(autoFechado).toContain('<chNFe/>');
    await expect(validateRetEnviNFe(autoFechado)).rejects.toBeInstanceOf(NFeXsdValidationError);
  });

  it('rejects a missing chNFe when ANOTHER field is invalid too — and reports the original error', async () => {
    const err = await validateRetEnviNFe(retEnvi({ chNFe: null, tpAmb: '3' })).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(NFeXsdValidationError);
    const messages = (err as NFeXsdValidationError).errors.map((e) => e.message).join('\n');
    expect(messages).toContain('tpAmb');
  });

  it('rejects a chNFe that is there but MISPLACED (after dhRecbto) — the same first error, a different reply', async () => {
    const fora = retEnvi({ chNFe: null }).replace(
      `<dhRecbto>${DH_RECBTO}</dhRecbto><cStat>`,
      `<dhRecbto>${DH_RECBTO}</dhRecbto><chNFe>${CHAVE_FICTICIA}</chNFe><cStat>`,
    );
    expect(fora).toContain(CHAVE_FICTICIA);
    await expect(validateRetEnviNFe(fora)).rejects.toBeInstanceOf(NFeXsdValidationError);
  });

  it('rejects a cStat that is not TStat-shaped', async () => {
    await expect(validateRetEnviNFe(retEnvi({ chNFe: null, cStat: '22' }))).rejects.toBeInstanceOf(
      NFeXsdValidationError,
    );
  });

  it('rejects a reply carrying TWO protocols (retEnviNFe holds one: the lote’s only NF-e)', async () => {
    const dois = retEnvi({ chNFe: null }).replace(
      '</protNFe>',
      `</protNFe><protNFe versao="4.00">${infProt({ chNFe: CHAVE_FICTICIA })}</protNFe>`,
    );
    await expect(validateRetEnviNFe(dois)).rejects.toBeInstanceOf(NFeXsdValidationError);
  });

  it('rejects a protocol with no cStat at all', async () => {
    const semCStat = retEnvi({ chNFe: null }).replace(/<cStat>225<\/cStat>/, '');
    expect(semCStat).not.toContain('<cStat>225</cStat>');
    await expect(validateRetEnviNFe(semCStat)).rejects.toBeInstanceOf(NFeXsdValidationError);
  });

  it('rejects a protocol with no verAplic either (nothing to anchor the stand-in on)', async () => {
    const semVerAplic = retEnvi({ chNFe: null }).replace(
      /(<infProt>.*?)<verAplic>[^<]*<\/verAplic>/,
      '$1',
    );
    expect(semVerAplic.match(/<verAplic>/g)).toHaveLength(1);
    await expect(validateRetEnviNFe(semVerAplic)).rejects.toBeInstanceOf(NFeXsdValidationError);
  });

  it('rejects a body cut off mid-protocol', async () => {
    const cortado = retEnvi({ chNFe: null }).replace('</infProt></protNFe></retEnviNFe>', '');
    await expect(validateRetEnviNFe(cortado)).rejects.toBeInstanceOf(NFeXsdValidationError);
  });
});

describe('the SOAP gate wiring', () => {
  const call = (url: string): SefazCall => ({
    url,
    tpAmb: '2',
    cert: certificadoDeTeste(),
    agent: {} as never,
  });
  const endpoints = getEndpoints('SP', 'homologacao');

  /** One signed, XSD-valid NF-e of the fictitious emitente — the request gate needs it. */
  function notaAssinada(): string {
    const out = generateNFe(
      buildHomologacaoFixture({
        numeracao: 1,
        serie: 4,
        cnpj: '99999999000191',
        ie: '111111111',
      }),
    );
    return signNFe(out.nfeXml, certificadoDeTeste());
  }

  function sefazAnswers(wsdl: string, resultXml: string): void {
    const body =
      `<?xml version="1.0" encoding="utf-8"?>` +
      `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body>` +
      `<nfeResultMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/${wsdl}">` +
      resultXml +
      `</nfeResultMsg></soap:Body></soap:Envelope>`;
    request.mockImplementationOnce(
      (_url: string, _body: string, cb: (err: unknown, res: unknown, body: unknown) => void) => {
        cb(null, { status: 200 }, body);
      },
    );
  }

  afterEach(() => {
    request.mockReset();
  });

  it('autorizarLote surfaces the cStat of a chNFe-less rejection instead of an XSD crash', async () => {
    sefazAnswers('NFeAutorizacao4', retEnvi({ chNFe: null, cStat: '1132', xMotivo: 'stand-in' }));
    const ret = await autorizarLote(call(endpoints.NfeAutorizacao), {
      idLote: '1',
      NFe: [notaAssinada()],
      indSinc: '1',
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(ret.cStat).toBe('104');
    expect(ret.protNFe?.infProt.cStat).toBe('1132');
    expect(ret.protNFe?.infProt.xMotivo).toBe('stand-in');
    // Absent, never the stand-in: a caller matching by chave never takes it as its own.
    expect(ret.protNFe?.infProt.chNFe).toBeUndefined();
  });

  it('near-miss: autorizarLote still fails the gate on an AUTHORIZED protocol without chNFe', async () => {
    sefazAnswers('NFeAutorizacao4', retEnvi({ chNFe: null, ...AUTORIZADA }));
    await expect(
      autorizarLote(call(endpoints.NfeAutorizacao), {
        idLote: '1',
        NFe: [notaAssinada()],
        indSinc: '1',
      }),
    ).rejects.toBeInstanceOf(NFeXsdValidationError);
  });

  it('near-miss: the async poll (retConsReciNFe) stays strict — a chNFe-less rejection there still fails', async () => {
    // Control: the same poll WITH a chave passes, so the failure below is the missing chNFe.
    sefazAnswers('NFeRetAutorizacao4', retConsReci({ chNFe: CHAVE_FICTICIA }));
    await expect(
      consultarLote(call(endpoints.NfeRetAutorizacao), { nRec: '351000000123456' }),
    ).resolves.toMatchObject({ cStat: '104' });
    sefazAnswers('NFeRetAutorizacao4', retConsReci({ chNFe: null }));
    await expect(
      consultarLote(call(endpoints.NfeRetAutorizacao), { nRec: '351000000123456' }),
    ).rejects.toBeInstanceOf(NFeXsdValidationError);
  });
});
