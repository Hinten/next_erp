# XSD → TypeScript codegen — re-run procedure

SEFAZ publishes new XSD packs (Notas Técnicas) regularly, so the generated
types must be regenerated periodically. This file is the procedure; the
SEFAZ update-watch routine automates it.

- **Generator**: `packages/integrations/nfe/src/codegen/generate.mjs` —
  zero-dependency (built-in minimal XML parser). See ADR 0004.
- **Script**: `pnpm --filter @delfrance/integrations-nfe gen:nfe-types`.
- **Input**: `packages/integrations/nfe/generated/moc7.0/schemas/*.xsd`
  (vendored — `moc<ACTIVE_MOC>`, see the package CLAUDE.md for the pinning).
- **Output**: `packages/integrations/nfe/generated/moc7.0/types/` — **two**
  committed files, `nfe-schema.ts` and `nfe-schema-zod.ts`.
  `src/types/nfe-schema*.ts` are re-export **shims** the generator never
  writes to; mistaking them for the output is what made the `ci-nfe.yml`
  drift check a no-op (#611).
- **Provenance**: `packages/integrations/nfe/generated/moc7.0/schemas/MANIFEST.json`
  — beside the XSDs it describes, and **scoped to one MOC**: a future MOC 8.0
  pack gets its own `generated/moc8.0/schemas/MANIFEST.json`.

## When to re-run

When SEFAZ publishes a new **Pacote de Liberação** or NT that changes the
schemas. The schema list page:
`https://www.nfe.fazenda.gov.br/portal/listaConteudo.aspx?tipoConteudo=BMPFMBoln3w=`

## Procedure

1. **Reach the portal.** It redirects in a loop for non-browser clients —
   break it by accepting cookies (`curl -b jar -c jar`; the
   `AspxAutoDetectCookieSupport` cookie resolves it). Download links are
   `exibirArquivo.aspx?conteudo=<base64>`; the base64 `conteudo` uses `+`,
   which may render as a space — re-encode space → `+` (`%2B`).
2. **Identify the pack.** A "Pacote de Liberação" may be a **full pack**
   (all web-service envelope schemas + leiaute) or a **leiaute delta** (only
   `leiauteNFe`/`nfe`/`tiposBasico`/`DFeTiposBasicos`). Check the file count
   after unzipping.
3. **Re-vendor `generated/moc7.0/schemas/`.** A full pack replaces the base
   set; a leiaute delta overlays its files on top of the current base (newer
   leiaute wins). The current set = `PL_009i` base + the leiaute overlays
   `MANIFEST.json` lists, newest `PL_010i_v1.02`, 28 `.xsd` files on disk (the generator reads 27 —
   `xmldsig-core-schema` is excluded, see below). `MANIFEST.json` shares the
   directory; every reader filters on `.xsd`, so it is inert.
4. **Verify imports resolve** — every `xs:include`/`xs:import`
   `schemaLocation` must point at a file present in
   `generated/moc7.0/schemas/`.
5. **Update `generated/moc7.0/schemas/MANIFEST.json`** — pack name, NT,
   publish date, URL, role. Vendoring a **new MOC** means a new manifest in
   that MOC's own `schemas/` dir, never an edit to the old one.
6. **Run** `gen:nfe-types`.
7. **Typecheck and review** the `generated/moc7.0/types/` diff — a new NT
   usually adds/renames fields; check nothing the generator can't express
   slipped in (see below).
8. Commit; the change rides through `ci-nfe.yml`, whose "Codegen sanity" step
   re-runs the generator and fails on any diff under `generated/` — so
   forgetting to commit the regenerated output is caught, not silent.

## Generator design & gotchas

- **`xmldsig-core-schema` is excluded** — the `<Signature>` element is
  injected by the signing library, so it is a `#raw` opaque-XML field, not a
  generated type. **Any `xs:any`-content complexType is likewise opaque**: the
  generator emits an empty field list, then a post-pass remaps every field
  that references it to `#raw` (a pre-built XML string the caller supplies, in
  sequence order) and drops the empty type. That is how the generic event
  leiaute's `<detEvento>` works — its real shape is the tpEvento-specific
  schema (`e110111`), serialized on its own and fed into the `#raw` slot.
- **All leaf values are typed `string`** — NF-e needs exact decimal control
  on the wire; never `number`. Enumerations become string-literal unions.
- **A `maxOccurs` on an `xs:sequence` does NOT reach its children.** A child
  is `list: true` only when the ELEMENT carries `maxOccurs`. PL_010f made
  `infProt`'s `cMsg`+`xMsg` pair a `<xs:sequence maxOccurs="5">`; the META
  still types each as a single value, and `parse` keeps the first occurrence.
  Harmless while nothing reads them — model it before anything does.
- **`xs:choice` members are flattened**, marked optional, and tagged with a
  `choiceGroup` id (members of a group are mutually exclusive).
- **Same-named elements are deduped.** `xs:choice` branches can declare the
  same element name twice (e.g. `IPI` in the `imposto` choice). The generator
  keeps the **first occurrence's position** — which yields the correct NF-e
  element order — and unions differing types.
- **Inline anonymous `complexType`s** are synthesised into named interfaces
  (`<ownerType>_<elementName>`). A **top-level** element with an inline
  `complexType` (no `type=` ref — e.g. the event-payload schemas like
  `e110111`'s `<detEvento>`) is synthesised under the element's own name and
  registered as a serializable root.
- **Constructs handled**: `complexType`, `simpleType`, `element`, `sequence`,
  `choice`, `attribute`. **Not handled** (the NF-e XSDs do not use them):
  `extension`, `group`, `union`, `list`, `complexContent`, `simpleContent`.
  **If a future NT introduces any of these, the generator must be extended** —
  it will silently fall back to `string`/empty rather than erroring, so watch
  the output diff.
- Output is committed and regenerated only on demand — never wired into
  `turbo build`.
