# SEFAZ TLS chains

`apps/nfe` and its Cloud Functions read `sefaz-<uf>-<ambiente>.pem` from here and
refuse to start without the home one (`apps/nfe/lib/nfe/runtime.ts`).

- **homologação**: not in git. Each machine and CI job captures its own.
- **produção**: in git, for the four slots this ERP reaches: `sp` (home), `svc-an`
  and `svc-rs` (contingency), `an` (EPEC). App Hosting builds from a clean clone
  and runs no fetch, so the file has to be there. These are public certificates.
- **Another home UF** (`NFE_UF` other than `SP`) needs its own produção file:
  capture it, verify it as below, commit it, and add its row here.

## What is committed

Captured and verified on 2026-12-11. The leaf is never in the bundle.

| file                        | certificate                                      | valid until | SHA-256                                                            |
| --------------------------- | ------------------------------------------------ | ----------- | ------------------------------------------------------------------ |
| `sefaz-sp-producao.pem`     | AC SOLUTI SSL EV G4                              | 2032-07-01  | `8e30f7f0b678ca1440a94a5be416bed9ae5aff7f0f2e08d4bbe28af2c8eb8660` |
|                             | **Autoridade Certificadora Raiz Brasileira v10** | 2032-07-01  | `6e0bff069a26994c15de2c4888cc54af84882e5495b7fbf66be9ccffec7489f6` |
| `sefaz-svc-rs-producao.pem` | Autoridade Certificadora do SERPRO SSLv1         | 2032-07-01  | `08fc942d5176e568acbef9c595f36a20de6acf9ea30c6f5fcedd48216ed5b070` |
|                             | **Autoridade Certificadora Raiz Brasileira v10** | 2032-07-01  | `6e0bff069a26994c15de2c4888cc54af84882e5495b7fbf66be9ccffec7489f6` |
| `sefaz-svc-an-producao.pem` | AC SERPRO AR46 OV TLS CA 2025                    | 2030-10-15  | `f27095d0b40df765599404011cf8b167da06260e81dda727f163ef08221071e4` |
|                             | **GlobalSign Root R46**                          | 2046-03-20  | `4fa3126d8d3a11d1c4855a4f807cbad6cf919d3a5a88b03bea2c6372d93c40c9` |
| `sefaz-an-producao.pem`     | YR2 (Let's Encrypt)                              | 2028-09-02  | `238b85a0099c65b970477d5724f1a1d475ce5058cffe4efa8733899bdb863c47` |
|                             | Root YR, cross-signed by ISRG Root X1            | 2032-09-02  | `072639d0b140d5bffae16ad9c3f6cc6086040621f51ee61a6d46a8915c07cf76` |
|                             | **ISRG Root X1**                                 | 2035-06-04  | `96bcec06264976f37460779acf28c5a7cfe8a3c0aae11a8ffcee05c0bddf08c6` |

Bold is the trust anchor. `sefaz-chain-fetch-coverage.test.js` (in
`packages/config-eslint/rules`) pins these anchors.

## When SEFAZ renews

- **A new server certificate** (every year; every 90 days on `an`) needs nothing.
  The servers send their own issuing intermediate, so trust rests on the anchor.
  On `an` it rests on `Root YR` as well, which that server does not send.
- **A new authority under the same anchor** needs nothing either.
- **A different anchor** breaks that slot with `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`
  until a new bundle is committed and both the backend and the `nfe` functions
  are deployed. It has happened: SERPRO moved SVC-AN from ICP-Brasil to
  GlobalSign on 2026-06-12. A move to an authority Node already trusts works by
  itself, because `createSefazAgent` adds these files to Node's own roots.

## Verifying a produção bundle before committing it

The fetch script trusts whatever answers, so check the result:

1. `pnpm --filter @delfrance/integrations-nfe fetch:sefaz-ca --uf=SP --ambiente=producao`
   (a TLS handshake only: no client certificate, nothing is sent to the service).
2. The last certificate must be self-signed, and its issuer must be a public CA.
   An antivirus or proxy name there means the connection was intercepted.
3. Compare the anchor's SHA-256 with a source other than SEFAZ's server. For
   ICP-Brasil, ITI serves the root at
   `https://acraiz.icpbrasil.gov.br/credenciadas/RAIZ/ICP-Brasilv10.crt`, and the
   CCADB report of the Microsoft root program lists its fingerprint. GlobalSign
   and ISRG are in Node's own `tls.rootCertificates`.
4. Connect again with `rejectUnauthorized: true` and only the bundle as `ca`.
