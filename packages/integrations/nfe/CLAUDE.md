# packages/integrations/nfe — CLAUDE.md

NF-e (Nota Fiscal Eletrônica) library. The orchestrator + HTTP host
live in `apps/nfe`; this package is the typed, version-pinned
library they consume. **Server-mostly**: the kitchen-sink barrel
(`.`) ships PEM keys + a 3 MB WASM blob and is Node-only. A
browser-safe subpaths (`./http-provider` and `./code128`) carry only pure or
web-compatible code.

## Subpath exports

Declared in `package.json`'s `exports` field:

| Subpath | Contents | Consumers |
|---|---|---|
| `.` | Kitchen sink: cert, sign, soap, xsd, safety, xml, generator, operations, tribute, numeracao, recovery, state, http-provider. **Pulls `node:fs`, `node-forge`, `soap`, `xmllint-wasm`.** | `apps/nfe` (Node) |
| `./http-provider` | Typed `NFeHttpClient` + its typed error classes (NFeRejectedError, NFePedidoNotFoundError, NFeTimeoutError, …) and `isRetryableNFeHttpError`, plus `extrairTotaisNFe` (`src/totals/`, the `<ICMSTot>` → modeled-numbers fold shared by the emitter, the backfill and the CSV report — #1491). Every method has a deadline from `NFE_NIVEL_POR_OPERACAO` (#1094): `curto` 90 s where a repeat is harmless, `longo` 360 s (past the platform's own 504) wherever a repeat could overlap a live run; a timeout is never retryable. Imports only `zod`, `@delfrance/schemas`, `@delfrance/core/{money,wire}` + `globalThis.fetch`. **Zero server deps.** | `apps/web` (browser bundle via Turbopack) |
| `./code128` | Pure NF-e-chave → Zebra Code 128 field encoding, including the NT 2026.004 mixed C/B/C path. Imports only `@delfrance/schemas`; **zero server deps**. | DANFE ZPL + `apps/web` generic label |

`apps/web/eslint.config.mjs` carries a `no-restricted-imports` rule
forbidding the root specifier from anywhere under `apps/web/**` —
violators get a friendly redirect to the subpath.

### Adding a new browser-safe module

1. Drop the module under `src/http-provider/` and re-export it there, or give a
   standalone pure concern (such as `./code128`) its own explicit subpath.
2. Add the subpath to `package.json` when it is not part of `./http-provider`.
3. **Verify the transitive graph is clean**: run
   `pnpm --filter @delfrance/web build` (Turbopack will surface
   any `node:fs` / `soap` / `node-forge` it walks into).

### Adding a new server-only module

Re-export from `src/index.ts` as usual. No `exports` change needed
— the root specifier is the kitchen sink by definition.

## MOC version pinning

NF-e is defined by SEFAZ's MOC (Manual de Orientação do Contribuinte).
Currently we target **MOC 7.0** with XSD layout **v4.00**. MOC and
XSD layout are different namespaces — MOC describes how NF-e works;
XSDs encode the wire layout the MOC references. Bumping the MOC may
or may not bump the XSDs.

### Layout

```
packages/integrations/nfe/
  generated/
    moc7.0/
      schemas/     # 28 XSDs (vendored from SEFAZ for MOC 7.0)
                   #   + MANIFEST.json — provenance for THIS MOC's packs
      types/       # codegen output (interfaces + META + Zod mirrors)
    conscad/       # Consulta Cadastro layout 2.00 — its OWN codegen pack:
                   #   *.xsd + README.md (provenance), types/conscad-schema.ts
  src/
    types/
      nfe-schema.ts      # SHIM — re-exports generated/moc7.0/types/nfe-schema
      nfe-schema-zod.ts  # SHIM — re-exports generated/moc7.0/types/nfe-schema-zod
      conscad-schema.ts  # SHIM — re-exports generated/conscad/types/conscad-schema
    codegen/generate.mjs # one pack per run (--pack moc|conscad): its XSDs → its types/
    xsd/index.ts         # reads MOC_DIR/schemas for validateXsd()
```

⚠️ `generated/conscad/` must never move into `moc7.0/schemas/`. Both
leiautes declare a `TEndereco`, and one codegen run resolves a shared type
name by file order, so one pack's address would silently take the other's
shape (#251). `gen:nfe-types` runs both packs, each in its own process;
`test/xml/xml.test.ts` pins that each `META` kept its own.

Internal consumers import `'../types/nfe-schema'` (the shim), never
the versioned path directly. Four places know the active MOC
literal (kept tiny on purpose — search-and-replace one constant per
file to bump):

1. `src/types/nfe-schema.ts` — shim's re-export path
2. `src/types/nfe-schema-zod.ts` — shim's re-export path
3. `src/codegen/generate.mjs` — `ACTIVE_MOC` constant
4. `src/xsd/index.ts` — `ACTIVE_MOC` constant

### Adding a new MOC version (SEFAZ ships MOC 8.0 with v4.10 XSDs)

1. `mkdir -p generated/moc8.0/{schemas,types}` and drop the new XSDs
   into `generated/moc8.0/schemas/`. Write a **new**
   `generated/moc8.0/schemas/MANIFEST.json` recording that pack's
   provenance (pack name, NT, publish date, URL, role) — do not edit
   `moc7.0`'s. Each MOC's manifest describes only its own XSDs; every
   reader filters on `.xsd`, so the JSON is inert in that directory.
2. Bump `ACTIVE_MOC` in `src/codegen/generate.mjs` and
   `src/xsd/index.ts` to `'8.0'`.
3. Re-run `pnpm --filter @delfrance/integrations-nfe gen:nfe-types`
   to emit `generated/moc8.0/types/nfe-schema.ts` +
   `nfe-schema-zod.ts`.
4. Update both shims in `src/types/` to point at `moc8.0`.
5. Re-run `pnpm turbo run typecheck` + `pnpm --filter
   @delfrance/integrations-nfe test`. The codegen-emitted shapes may
   gain or rename fields; fix the consumer call sites the typechecker
   surfaces.
6. **Do not delete `generated/moc7.0/`.** Old MOC stays present so
   any future code that needs to read an old archived NF-e XML
   against its original schema can do so by switching the shim path
   to `moc7.0` in a feature branch. Old MOCs are append-only history.

### Tests

All tests live under `test/` mirroring `src/`. See PR #47 for the
relocation rationale. Vitest's include glob is `test/**/*.test.ts`, minus the
LIVE suffixes: `*.homologacao.test.ts` (transmits at SEFAZ homologação) and
`*.staging.test.ts` (writes to the staging Firestore) are collected only by
`vitest.live.config.ts`, i.e. `pnpm --filter @delfrance/integrations-nfe
test:live <suite>`. `apps/nfe` splits the same way.

### Generated-file hygiene

The two files under `generated/moc7.0/types/` are codegen output —
do NOT hand-edit. Always regenerate via `pnpm gen:nfe-types`. CI
runs the codegen + asserts no diff to catch out-of-sync states.

## Cert + chain

- A1 PFX certificate, loaded once at boot (see `src/cert/index.ts`).
- SEFAZ TLS chain vendored under `ca/sefaz-<uf>-<ambiente>.pem`,
  refreshed by `pnpm fetch:sefaz-ca`. Produção is committed and verified by
  hand, homologação is gitignored (`ca/README.md`). Different concern from
  MOC versions — TLS chains don't need MOC pinning.

### Cert leak prevention (audit surface)

The package has exactly **one public cert loader**:
`loadCertificateFromEnv` (re-exported from `src/index.ts`). The
sibling helpers `loadCertificateFromBase64` / `loadCertificateFromPath`
exist as module-private callees inside `src/cert/index.ts` — they are
not re-exported, so every cert-bearing byte that enters the system
flows through one function in one file. Audit surface = one file.

The `NFE_CERT_BASE64` / `NFE_CERT_PATH` / `NFE_CERT_PASSWORD` /
`NFE_CERT_ENC_KEY` env vars may only be **read** inside `src/cert/index.ts`.
Anywhere else, call `loadCertificateFromEnv()` / `hasNFeCertEnv()` /
`getCertEncryptionKey()`. **Enforced by ESLint** — `eslint.config.mjs` Rule B
is `no-restricted-syntax` on
`MemberExpression[property.name=/^NFE_CERT_(BASE64|PATH|PASSWORD|ENC_KEY)$/]`,
scoped to `src/**` with `src/cert/index.ts` exempt.

**Per-filial certs (multi-CNPJ).** Beyond the env cert, certs enter via the
filial upload: `loadCertificateFromBase64` parses an uploaded PFX, the private
key is AES-256-GCM-encrypted (`encryptSecret`, `src/cert/encrypt.ts`) with the
`NFE_CERT_ENC_KEY` master key, and stored in `filiais/{id}/certificadoSecreto`.
At emission `decryptSecret` + `buildCertFromStored` rebuild the same
`NFeCertificateImpl` (cnpj/notAfter/DER re-derived from the public PEM, sharing
`buildCertFromForgeParts` with `parsePfxBuffer`). So the cert-entry surface is
the `cert/` module's loaders — all return the redaction-wrapped impl. The
encryption primitives take the key as a parameter (pure, env-free) so unit
tests use a throwaway key, never the real env cert.

The loaders return an `NFeCertificateImpl` class instance (an
`NFeCertificate` structurally) whose `[nodejs.util.inspect.custom]()`
and `toJSON()` hooks redact `privateKeyPem` / `certificatePem` /
`pfxBuffer` / `password` before printing. A future stray
`console.log(cert)` or `JSON.stringify(cert)` anywhere in the system
cannot leak the A1 private material. Contract pinned by
`test/cert/redact.test.ts`.

ESLint Rule A (`eslint.config.mjs`) forbids raw `console.*` in
`src/{cert,soap,sign,generator,operations}/**`. Use the helpers in
`apps/nfe/lib/nfe/log.ts` (safeErrorShape / safeLog / redactSensitive)
at error/log boundaries — they strip `responseBody` (the raw SEFAZ
reply on `NFeTransportError`, which can echo signed XML on cStat
rejections) and other sensitive properties.

For one-off CI-credential rotation, see
`scripts/rotate-pfx-password.ts` (`pnpm rotate:pfx-password`). It
re-wraps the PKCS#12 with a fresh 256-bit random password —
non-destructive (the X.509 cert + RSA key are byte-identical; only
the PKCS#12 wrapper changes).

To exercise the per-filial cert UPLOAD flow locally, generate a
throwaway self-signed `.pfx` with `pnpm gen:test-cert --
--cnpj=<filial CNPJ> --senha=<senha> --out=cert-teste.pfx`
(`scripts/gen-test-cert.mjs`; same in-memory generator as
`test/helpers/pfx-fixture.ts`). The CN's CNPJ must match the filial
(the upload route's rejection-213 guard). **Self-signed — validates
the upload/storage path only, never SEFAZ emission.**

## SN-only tribute engine

Phase A is Simples Nacional only (`buildICMS` in `src/tribute/imposto.ts`
throws on CRT=3/4 — `vereditoIcmsSn`'s `naoSimplesNacional`). Regime
Normal (CST 00/10/20/…) is Phase D.

Every XSD-shape rule (sub-group completeness, pair choices) is a
**throw inside `buildImpostoXml`**, never a Zod refine on the shared
schemas: those schemas gate the resolver cascade and collection reads,
so a stored doc that fails to parse silently drops to a lower resolver
tier. The config-level rules the engine applies (the ICMSSN CSOSN →
sub-config → sub-group choice and the PIS/COFINS CST → rate choice) are
decided as verdicts in `@delfrance/schemas` `src/imposto/regrasDeEmissao.ts`
(`vereditoIcmsSn`, `vereditoPisCofins`): the engine only formats a refusal
into its `NFeTributeError`, the web imposto editor can refuse the same
configs before a save, and it is still never a refine (#1655). ⚠️ The
ICMSTot roll-up (`src/tribute/total.ts`) still mirrors two of those
choices with its own checks — which CSOSN slot it sums, and which items
are ISSQN — so a change to `SUBCONFIG_POR_CSOSN` or `usaIssqn` must reach
it too.
`apps/nfe` makes sure such a throw never consumes a número (#506):
the single-pedido transaction generates before its first write, and the
batch dry-runs the per-item projection before its chunk transaction
counts a member that would generate. Throw `NFeTributeError`
(`src/tribute/errors.ts`, dependency-free so `rtc.ts` can use it), never a
plain `Error`: `apps/nfe` converts only the in-repo tribute classes, so a
plain one fails a batch member in prep whatever its nfev4 doc holds.

## Numeração

Per-Filial `nNF` + `idLote` counters via Firestore optimistic
transactions, with our own outer retry loop + jittered backoff to
beat the SDK's default 5-attempt budget at high contention. See
`src/numeracao/firestore-adapter.ts`.
