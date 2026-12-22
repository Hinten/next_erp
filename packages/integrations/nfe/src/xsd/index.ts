/**
 * XSD validation — the SEFAZ-ban kill switch.
 *
 * SEFAZ rejects schema-invalid requests with `cStat=215`/`225`. **Repeating
 * those rejections trips `cStat=656 Consumo Indevido`**, which leads to
 * throttling and ultimately a CNPJ / certificate ban. Every wire-bound XML
 * must pass through this module first, so the only way to learn about a
 * schema mistake is locally, not from SEFAZ.
 *
 * Uses `xmllint-wasm` (a WebAssembly port of libxml2 — the same validation
 * engine SEFAZ uses, but with zero native deps so the same code runs on
 * Windows, Linux, macOS and CI without a build toolchain).
 *
 * Server-only: ships a ~3MB WASM blob; never include from a client bundle.
 *
 * See `.claude/skills/nfe/references/cstat-rejeicoes.md` for the ban path,
 * and `.claude/skills/nfe/references/webservices.md` for SEFAZ's abuse rules.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateXML, type XMLFileInfo } from 'xmllint-wasm';

import { classifyCStat, type CStatCategory } from '../state';

// MOC version of the XSDs we validate against. Must stay in sync with
// the `src/types/nfe-schema.ts` shim and the `ACTIVE_MOC` constant in
// `src/codegen/generate.mjs`. The XSDs themselves live under
// `generated/moc${ACTIVE_MOC}/schemas/` — keeping them next to the
// types they generated lets old MOC versions coexist when SEFAZ
// ships a new one. See `CLAUDE.md` for the upgrade playbook.
const ACTIVE_MOC = '7.0';

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * The vendored XSD schema directory. Resolved lazily (read at first
 * `validateXsd`, not at import) and **overridable via `NFE_SCHEMA_DIR`** — a
 * consumer that esbuild-bundles this package into a single file (e.g.
 * `apps/nfe/functions`) loses the package's `generated/.../schemas/` dir layout
 * at runtime, so it ships the schemas alongside the bundle and points
 * `NFE_SCHEMA_DIR` at them. Mirrors `runtime.ts`'s `NFE_CA_DIR` for the TLS
 * chains. Unset → the in-repo vendored path.
 */
function schemaDir(): string {
  return (
    process.env.NFE_SCHEMA_DIR ?? join(HERE, '..', '..', 'generated', `moc${ACTIVE_MOC}`, 'schemas')
  );
}

/** Root XML name → XSD file that defines that root. */
const XSD_BY_ROOT = {
  // outbound
  enviNFe: 'enviNFe_v4.00.xsd',
  consReciNFe: 'consReciNFe_v4.00.xsd',
  consSitNFe: 'consSitNFe_v4.00.xsd',
  consStatServ: 'consStatServ_v4.00.xsd',
  inutNFe: 'inutNFe_v4.00.xsd',
  envEvento: 'envEvento_v1.00.xsd',
  // The generic envEvento has `<detEvento>` as xs:any (skip) — so detEvento's
  // inner structure is validated separately against the tpEvento-specific
  // schema before it's embedded + sent. Cancelamento (e110111) and CC-e
  // (e110110) both declare a root `<detEvento>`; they're registered under
  // distinct keys here because the codegen can only own one `detEvento` META
  // (cancelamento's) — see `src/codegen/generate.mjs`.
  detEvento: 'e110111_v1.00.xsd',
  detEventoCCe: 'e110110_v1.00.xsd',
  detEventoEpec: 'e110140_v1.00.xsd',
  NFe: 'nfe_v4.00.xsd',
  // inbound — validate what SEFAZ sends us too (catches captive-portal HTML,
  // proxy junk, parser drift)
  retEnviNFe: 'retEnviNFe_v4.00.xsd',
  retConsReciNFe: 'retConsReciNFe_v4.00.xsd',
  retConsSitNFe: 'retConsSitNFe_v4.00.xsd',
  retConsStatServ: 'retConsStatServ_v4.00.xsd',
  retInutNFe: 'retInutNFe_v4.00.xsd',
  retEnvEvento: 'retEnvEvento_v1.00.xsd',
  // archived bundles
  nfeProc: 'procNFe_v4.00.xsd',
  ProcInutNFe: 'procInutNFe_v4.00.xsd',
  procEventoNFe: 'procEventoNFe_v1.00.xsd',
} as const;

export type XsdRootKey = keyof typeof XSD_BY_ROOT;

export interface XsdError {
  readonly message: string;
  readonly line: number;
}

export class NFeXsdValidationError extends Error {
  constructor(
    public readonly rootKey: XsdRootKey | 'consCad' | 'retConsCad',
    public readonly errors: ReadonlyArray<XsdError>,
  ) {
    const first = errors[0]?.message ?? '(no detail)';
    const more = errors.length > 1 ? ` (+${errors.length - 1} more)` : '';
    super(`XSD validation failed for <${rootKey}>: ${first}${more}`);
    this.name = 'NFeXsdValidationError';
  }
}

/**
 * Lazy-load every XSD in `schemas/` once and cache as xmllint-wasm preload
 * entries. Required because the NF-e XSDs chain `xs:include` and
 * `xs:import` — xmllint needs every referenced file mounted in its
 * in-memory FS, even ones we don't directly target.
 */
let preloadCache: ReadonlyArray<XMLFileInfo> | null = null;
function loadPreload(): ReadonlyArray<XMLFileInfo> {
  if (preloadCache) return preloadCache;
  const dir = schemaDir();
  const files = readdirSync(dir).filter((f) => f.endsWith('.xsd'));
  preloadCache = files.map((fileName) => ({
    fileName,
    contents: readFileSync(join(dir, fileName), 'utf8'),
  }));
  return preloadCache;
}

/**
 * Validate an XML document against the SEFAZ XSD for its root element.
 *
 * Throws `NFeXsdValidationError` with line numbers if invalid. Returns
 * silently on success.
 *
 * @example
 *   await validateXsd('consStatServ', consStatXml);
 *   await validateXsd('NFe', signedNfeXml);
 */
export async function validateXsd(rootKey: XsdRootKey, xml: string): Promise<void> {
  const schemaFile = XSD_BY_ROOT[rootKey];
  const preload = loadPreload();
  const schema = preload.find((f) => f.fileName === schemaFile);
  if (!schema) {
    throw new NFeXsdValidationError(rootKey, [
      { message: `XSD file not found in vendored schemas/: ${schemaFile}`, line: 0 },
    ]);
  }

  const result = await validateXML({
    xml: { fileName: 'doc.xml', contents: xml },
    schema: schema.contents as string,
    preload,
  });

  if (result.valid) return;
  const errors: XsdError[] = result.errors.map((e) => ({
    message: e.message,
    line: e.loc?.lineNumber ?? 0,
  }));
  throw new NFeXsdValidationError(rootKey, errors);
}

/**
 * .NET's `DateTime.MinValue`, as a SEFAZ backend serializes a REQUIRED
 * `xs:dateTime` it never filled. The date-time is fixed; the offset follows the
 * server's zone, so any offset counts. `0001-01-01T00:00:01` does not.
 */
const DOTNET_DATETIME_MIN = /^0001-01-01T00:00:00(?:Z|[+-]\d{2}:\d{2})$/;

/** A value `TDateTimeUTC` accepts — stands in for the sentinel in the re-check copy only. */
const DH_RECBTO_STAND_IN = '2000-01-01T00:00:00+00:00';

/** `cStat` of a homologada inutilização — the one reply that must carry a real `dhRecbto`. */
const CSTAT_INUTILIZACAO_HOMOLOGADA = '102';

/**
 * Validate a `retInutNFe` (inutilização reply): {@link validateXsd} with ONE
 * tolerance, for a rejection whose `dhRecbto` SEFAZ left unfilled.
 *
 * MOC 7.0 §5.3.2 (Tabela 5-10) says of this reply that "os campos de dhRecbto e
 * nProt não serão preenchidos em caso de erro", yet `retInutNFe_v4.00.xsd` keeps
 * `dhRecbto` REQUIRED. Since 2026-10-22 SEFAZ-SP homologação settles that
 * contradiction by sending `DateTime.MinValue` (`0001-01-01T00:00:00+00:00`),
 * which the `TDateTimeUTC` pattern rejects — so the gate threw before anyone
 * read the cStat, and `apps/nfe` never persisted the rejection record it keeps
 * for every inutilização.
 *
 * The tolerance is exactly as wide as that reading: the reply must be a
 * REJECTION (`cStat` ≠ 102 — a homologada inutilização still needs a real
 * `dhRecbto`), the value must be exactly the sentinel, and the reply must pass
 * the XSD in full once a valid stand-in replaces it, so a truncated body, a
 * missing field or any other bad value still throws the ORIGINAL error. The XML
 * itself is never rewritten: the audit copy and the parsed `dhRecbto` both keep
 * the sentinel. Throws `NFeXsdValidationError` (`rootKey: 'retInutNFe'`).
 */
export async function validateRetInutNFe(xml: string): Promise<void> {
  try {
    await validateXsd('retInutNFe', xml);
  } catch (err) {
    if (err instanceof NFeXsdValidationError && (await isRejeicaoSemDhRecbto(xml))) return;
    throw err;
  }
}

/**
 * `<name>text</name>`, with or without a namespace prefix (`<nfe:name>`): the
 * XSD and `parse` both read the local name, so a prefixed reply is the same
 * reply. Group 1 is the qualified name (closing tag must match it), group 2 the text.
 */
function elementoSimples(localName: string): RegExp {
  return new RegExp(`<((?:[A-Za-z_][\\w.-]*:)?${localName})>([^<]*)</\\1>`);
}

async function isRejeicaoSemDhRecbto(xml: string): Promise<boolean> {
  const dhRecbto = elementoSimples('dhRecbto').exec(xml);
  if (!dhRecbto || !DOTNET_DATETIME_MIN.test(dhRecbto[2]!)) return false;
  const cStat = elementoSimples('cStat').exec(xml)?.[2];
  if (cStat === undefined || cStat === CSTAT_INUTILIZACAO_HOMOLOGADA) return false;
  const qName = dhRecbto[1]!;
  const standIn = xml.replace(dhRecbto[0], `<${qName}>${DH_RECBTO_STAND_IN}</${qName}>`);
  try {
    await validateXsd('retInutNFe', standIn);
    return true;
  } catch (err) {
    if (err instanceof NFeXsdValidationError) return false;
    throw err;
  }
}

/**
 * The cStat classes of a protocol under which SEFAZ holds NOTHING for the chave:
 * the NF-e was refused, so the chave names no authorization, denial, cancelamento
 * or duplicidade to recover. Only these may arrive without `chNFe`. A 656 is here
 * on purpose: hiding Consumo Indevido behind an XSD crash invites a resend.
 */
const CLASSES_SEM_CHAVE: ReadonlySet<CStatCategory> = new Set<CStatCategory>([
  'rejeitada',
  'rejeitada-schema',
  'rejeitada-certificado',
  'rejeitada-ambiente',
  'consumo-indevido',
]);

/** A value `TChNFe` accepts — stands in for the missing chave in the re-check copy only. */
const CH_NFE_STAND_IN = '0'.repeat(44);

/** `<infProt>` with its attributes (`Id`) and body, with or without a namespace prefix. */
const INF_PROT = /<((?:[A-Za-z_][\w.-]*:)?infProt)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/;

/**
 * Validate a `retEnviNFe` (synchronous authorization reply): {@link validateXsd}
 * with ONE tolerance, for a REJECTION whose `protNFe/infProt` carries no `chNFe`.
 *
 * `TProtNFe` requires `chNFe`, yet since 2026-12-08 SEFAZ-SP homologação answers
 * the nota de débito 05 (`gTransfCred`) with an `infProt` that goes straight from
 * `verAplic` to `dhRecbto`. The gate threw `Element 'dhRecbto': This element is
 * not expected. Expected is ( chNFe )` before anyone read the cStat — the same
 * failure mode #2029 fixed for inutilização.
 *
 * The tolerance is exactly as wide as that reading: the reply carries ONE
 * `infProt`, it has no `chNFe` at all, its cStat is a refusal
 * ({@link CLASSES_SEM_CHAVE} — an authorization, a denial or a duplicidade
 * without its chave stays an error, since the chave is what the caller keys its
 * recovery on), and the reply passes the XSD in full once a stand-in chave sits
 * after `verAplic`, so any other defect still throws the ORIGINAL error. The XML
 * is never rewritten: the parsed `infProt.chNFe` is ABSENT (undefined at
 * runtime, whatever `TProtNFe` says), so a caller matching it by strict equality
 * — `apps/nfe` does (#1654 §1) — never takes it for any NF-e's protocol.
 *
 * Only the sync reply gets it: a `retEnviNFe` holds at most one `protNFe`, the
 * one NF-e of the lote. In `retConsReciNFe` (up to 50 protocols) or
 * `retConsSitNFe` (consulted BY chave) a missing chave would mean something
 * else, and those keep the strict check. Throws `NFeXsdValidationError`
 * (`rootKey: 'retEnviNFe'`).
 */
export async function validateRetEnviNFe(xml: string): Promise<void> {
  try {
    await validateXsd('retEnviNFe', xml);
  } catch (err) {
    if (err instanceof NFeXsdValidationError && (await isRejeicaoSemChNFe(xml))) return;
    throw err;
  }
}

/**
 * Only the cStat and the anchor are checked here; the re-check does the rest. A
 * `chNFe` already present (empty, self-closing, misplaced), a second `protNFe`
 * or a cStat that is not `TStat`-shaped each leave the stand-in copy invalid, so
 * they keep throwing without a clause of their own.
 */
async function isRejeicaoSemChNFe(xml: string): Promise<boolean> {
  const infProt = INF_PROT.exec(xml);
  if (!infProt) return false;
  const corpo = infProt[2]!;
  const cStat = elementoSimples('cStat').exec(corpo)?.[2];
  if (cStat === undefined || !CLASSES_SEM_CHAVE.has(classifyCStat(cStat))) return false;
  const verAplic = elementoSimples('verAplic').exec(corpo);
  if (!verAplic) return false;
  const prefixo = verAplic[1]!.slice(0, verAplic[1]!.length - 'verAplic'.length);
  const chNFe = `<${prefixo}chNFe>${CH_NFE_STAND_IN}</${prefixo}chNFe>`;
  // Spliced by index (never `String.replace`, whose `$` patterns an xMotivo
  // could trigger): the stand-in goes right after this infProt's own verAplic.
  const posicao = infProt.index + infProt[0].indexOf(verAplic[0]) + verAplic[0].length;
  const standIn = xml.slice(0, posicao) + chNFe + xml.slice(posicao);
  try {
    await validateXsd('retEnviNFe', standIn);
    return true;
  } catch (err) {
    if (err instanceof NFeXsdValidationError) return false;
    throw err;
  }
}

/** Test helper — list the roots wired to an XSD today. */
export function supportedRoots(): ReadonlyArray<XsdRootKey> {
  return Object.keys(XSD_BY_ROOT) as XsdRootKey[];
}

// --- Consulta Cadastro (consCad / retConsCad v2.00) --------------------------
// The Consulta Cadastro schemas are layout v2.00, a separate pack from the v4.00
// MOC. They live in their OWN dir (`generated/conscad/`, NOT `moc7.0/schemas/`),
// which is also its own codegen pack: both leiautes declare a `TEndereco`, so
// they must never share a codegen run (`generated/conscad/README.md`, issue
// #251). Same `NFE_SCHEMA_DIR`-style override for esbuild-bundled consumers.
const CONSCAD_DIR = join(HERE, '..', '..', 'generated', 'conscad');

let consCadPreloadCache: ReadonlyArray<XMLFileInfo> | null = null;
function loadConsCadPreload(): ReadonlyArray<XMLFileInfo> {
  if (consCadPreloadCache) return consCadPreloadCache;
  const dir = process.env.NFE_CONSCAD_SCHEMA_DIR ?? CONSCAD_DIR;
  const files = readdirSync(dir).filter((f) => f.endsWith('.xsd'));
  consCadPreloadCache = files.map((fileName) => ({
    fileName,
    contents: readFileSync(join(dir, fileName), 'utf8'),
  }));
  return consCadPreloadCache;
}

/**
 * Validate a `consCad` (Consulta Cadastro request) against the v2.00 schema
 * **before** sending it to SEFAZ. Consulta Cadastro doesn't go through
 * `postSoapValidated` (layout 2.00 isn't in `XSD_BY_ROOT`), so this is its pre-send
 * gate — **mandatory**: repeated `cStat=215/225` schema rejections trip
 * `cStat=656` (Consumo Indevido) → throttling → CNPJ/certificate ban. Throws
 * `NFeXsdValidationError` (with line numbers) on failure; returns on success.
 */
export async function validateConsCad(xml: string): Promise<void> {
  await validateAgainstConsCadPack('consCad', 'consCad_v2.00.xsd', xml);
}

/**
 * Validate a `retConsCad` (Consulta Cadastro reply) against the v2.00 schema
 * **before** parsing it — the Consulta Cadastro counterpart of the response
 * check `postSoapValidated` runs for every v4.00 operation. It stops what the
 * parser would otherwise read as data: a captive-portal or proxy HTML page, a
 * truncated body, a reply missing a required field. The route answers a failure
 * with a 500, not the degraded 200 (#1602). The check itself is strict:
 * `consultarCadastro` trims each element's surrounding whitespace BEFORE calling
 * it, because SEFAZ-SP's own registry data arrives padded. Throws
 * `NFeXsdValidationError` (`rootKey: 'retConsCad'`) on failure; returns on success.
 */
export async function validateRetConsCad(xml: string): Promise<void> {
  await validateAgainstConsCadPack('retConsCad', 'retConsCad_v2.00.xsd', xml);
}

async function validateAgainstConsCadPack(
  rootKey: 'consCad' | 'retConsCad',
  rootFile: string,
  xml: string,
): Promise<void> {
  const preload = loadConsCadPreload();
  const schema = preload.find((f) => f.fileName === rootFile);
  if (!schema) {
    throw new NFeXsdValidationError(rootKey, [
      { message: `${rootKey} schema not found in vendored conscad/: ${rootFile}`, line: 0 },
    ]);
  }
  const result = await validateXML({
    xml: { fileName: `${rootKey}.xml`, contents: xml },
    schema: schema.contents as string,
    preload,
  });
  if (result.valid) return;
  const errors: XsdError[] = result.errors.map((e) => ({
    message: e.message,
    line: e.loc?.lineNumber ?? 0,
  }));
  throw new NFeXsdValidationError(rootKey, errors);
}
