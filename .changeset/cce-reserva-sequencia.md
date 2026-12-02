---
"@delfrance/nfe-app": patch
"@delfrance/schemas": minor
"@delfrance/integrations-nfe": minor
---

CC-e: the `nSeqEvento` is reserved before the send, and a SEFAZ 573 is resolved instead of looping (#1676, #1094 F1b-4).

- `@delfrance/nfe-app`: every CC-e send is anchored by an `aguardandoEnvio` record created in a transaction under the deterministic id `cce-NN-k`. The next sequence is the highest one any record may hold at SEFAZ plus one (a max, never the old count), so a 573 no longer repeats forever and gaps in the imported legacy corpus (#1681) cannot cause one. A carta in flight answers 409 `CCE_EM_ANDAMENTO`; the latest carta with the same text answers 200 `reused: true` without a SEFAZ call; a 573 is read back with one consSit — our text → `concluido` with SEFAZ's `nProt` and `procEventoNFe`, another text → 422 `CCE_SEQUENCIA_OCUPADA`. An orphaned reservation is taken over after 10 minutes by a same-text resubmit or the sweep. Every outcome write, the 136 re-check's included, is guarded.
- `@delfrance/schemas`: `cartaCorrecaoSchema` gains `envios`, `nSeqEventoSefazMax` and `xml_proc_evento`, each `.nullable().default(null)`.
- `@delfrance/integrations-nfe`: `./http-provider` maps the two codes to `NFeCartaCorrecaoEmAndamentoError` (409) and `NFeCartaCorrecaoSequenciaOcupadaError` (a 573 `NFeRejectedError` whose message is the route's explanation); `NFeCartaCorrecaoResult.reused` defaults to `false`.
