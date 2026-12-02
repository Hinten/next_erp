import { ESTADO_ENVI_NFE_MSG } from '@delfrance/schemas';

/**
 * Fixtures shaped like what Flutter stored (#1681): `xml_enviado` is the bare
 * signed `<envEvento>`, `xml_retorno` the `<retEnvEvento>` its generated schema
 * re-serialized. Built here, never copied from a real store — the text is
 * invented. The REAL shared parser reads them; nothing is mocked.
 */
const NS = 'http://www.portalfiscal.inf.br/nfe';
export const CHAVE = '35240312345678000190550010000012341000012345';
export const OUTRA_CHAVE = '35240312345678000190550010000099991000099990';
/** What SEFAZ registered: accents stripped by Flutter's sanitizer. */
export const TEXTO = 'Corrige o endereco do destinatario para Rua A, 100';
/** What the operator typed. */
export const DIGITADO = 'Corrige o endereço do destinatário para Rua A, 100';
export const TS = 1709294400000;
export const CRIADO = 1709294399000;

export interface Enviado {
  nSeq?: number | string;
  xCorrecao?: string;
  chNFe?: string;
  tpAmb?: string;
  tpEvento?: string;
}

export function envEvento(o: Enviado = {}): string {
  const nSeq = String(o.nSeq ?? 1);
  const tpEvento = o.tpEvento ?? '110110';
  const chNFe = o.chNFe ?? CHAVE;
  return (
    `<envEvento xmlns="${NS}" versao="1.00"><idLote>${TS}</idLote><evento versao="1.00">` +
    `<infEvento Id="ID${tpEvento}${chNFe}${nSeq.padStart(2, '0')}"><cOrgao>35</cOrgao>` +
    `<tpAmb>${o.tpAmb ?? '1'}</tpAmb><CNPJ>12345678000190</CNPJ><chNFe>${chNFe}</chNFe>` +
    `<dhEvento>2024-03-01T12:00:00+00:00</dhEvento><tpEvento>${tpEvento}</tpEvento>` +
    `<nSeqEvento>${nSeq}</nSeqEvento><verEvento>1.00</verEvento><detEvento versao="1.00">` +
    `<descEvento>Carta de Correcao</descEvento><xCorrecao>${o.xCorrecao ?? TEXTO}</xCorrecao>` +
    '<xCondUso>A Carta de Correcao e disciplinada pelo paragrafo 1o-A</xCondUso></detEvento>' +
    '</infEvento><Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignedInfo/></Signature>' +
    '</evento></envEvento>'
  );
}

export interface Ret {
  cStat?: string;
  xMotivo?: string;
  nSeq?: number | null;
  nProt?: string | null;
  tpAmb?: string;
  chNFe?: string | null;
}

export function retEvento(o: Ret = {}): string {
  const nSeq = o.nSeq === undefined ? 1 : o.nSeq;
  const nProt = o.nProt === undefined ? '135240000012345' : o.nProt;
  const chNFe = o.chNFe === undefined ? CHAVE : o.chNFe;
  return (
    `<retEvento versao="1.00"><infEvento><tpAmb>${o.tpAmb ?? '1'}</tpAmb>` +
    '<verAplic>SP_EVENTOS_PL_100</verAplic><cOrgao>35</cOrgao>' +
    `<cStat>${o.cStat ?? '135'}</cStat>` +
    `<xMotivo>${o.xMotivo ?? 'Evento registrado e vinculado a NF-e'}</xMotivo>` +
    (chNFe === null ? '' : `<chNFe>${chNFe}</chNFe>`) +
    '<tpEvento>110110</tpEvento><xEvento>Carta de Correcao registrada</xEvento>' +
    (nSeq === null ? '' : `<nSeqEvento>${nSeq}</nSeqEvento>`) +
    '<dhRegEvento>2024-03-01T09:00:05-03:00</dhRegEvento>' +
    (nProt === null ? '' : `<nProt>${nProt}</nProt>`) +
    '</infEvento></retEvento>'
  );
}

export function retEnvEvento(
  eventos: string[],
  lote = { cStat: '128', xMotivo: 'Lote de Evento Processado' },
) {
  return (
    `<retEnvEvento xmlns="${NS}" versao="1.00"><idLote>${TS}</idLote><tpAmb>1</tpAmb>` +
    `<verAplic>SP_EVENTOS_PL_100</verAplic><cOrgao>35</cOrgao><cStat>${lote.cStat}</cStat>` +
    `<xMotivo>${lote.xMotivo}</xMotivo>${eventos.join('')}</retEnvEvento>`
  );
}

/** A registered (135) legacy CC-e, as Flutter left it. */
export function legado(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    estado: ESTADO_ENVI_NFE_MSG.concluido,
    justificativa: DIGITADO,
    cStat: '135',
    xMotivo: 'Evento registrado e vinculado a NF-e',
    xml_enviado: envEvento(),
    xml_retorno: retEnvEvento([retEvento()]),
    timestamp: TS,
    ...over,
  };
}
