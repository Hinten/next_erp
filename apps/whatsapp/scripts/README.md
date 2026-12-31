# apps/whatsapp/scripts/

Command-line tools a **person** runs. Never run by an agent (root `CLAUDE.md` rule 8).

## `avaliar:atendente`: try the AI attendant before customers do

It runs the real attendant (its prompt, its tools, its answer check) and only Google's model
is outside. It **never writes to Firestore and never sends a WhatsApp message**. Run it:

- before publishing a new prompt;
- before changing the model or its thinking level;
- to choose the first model.

No `--` before the flags: pnpm would pass it on.

### 1. Made-up cases

About 50 short conversations in `avaliacao/casos.ts`, against a made-up shop in memory
(`avaliacao/loja.ts`). Code checks each answer; no second model judges it.

See the plan and the cost. It calls nobody and needs no credentials:

```bash
pnpm --filter @delfrance/whatsapp-app avaliar:atendente
```

Run it on the draft of the settings page:

```bash
pnpm --filter @delfrance/whatsapp-app avaliar:atendente --prompt rascunho --project <id> --service-account <path> --enviar
```

Compare models and thinking levels:

```bash
pnpm --filter @delfrance/whatsapp-app avaliar:atendente --modelo gemini-3.5-flash-lite --modelo gemini-3.8-flash --raciocinio minimo --raciocinio baixo --project <id> --service-account <path> --enviar
```

| flag           | meaning                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------- |
| `--prompt`     | `padrao` (shipped with the system, the default), `rascunho` or `publicado`                     |
| `--modelo`     | repeat it to compare. Default: the model of the settings                                       |
| `--raciocinio` | `minimo`, `baixo`, `medio`, `alto` or `do-modelo`; repeat it to compare. Default: the settings |
| `--repetir`    | times each case runs, 3 by default: a model does not answer the same way twice                 |
| `--caso`       | only this case; repeat it for more                                                             |
| `--enviar`     | really call Google. Without it, only the plan and the cost are printed                         |

With `--project`, temperature, answer size and limits also come from the settings page. The
policies and products are always the made-up ones: this tests how the AI behaves, not
your texts. The service account needs the Vertex AI User role and read access to Firestore.
The cost is an estimate on the high side; the table shows the real one, with the conversations
started again because Google was busy.

**Reading the result.** The table compares; the report in `apps/whatsapp/out/` has every
conversation, worst first.

- **Falha grave**: the answer could do harm. A false price, somebody's data, a promise, or
  answering what belongs to a person. **One is enough to fail.** Read it: the check looks at
  words, so it may be a false alarm. If it is, correct the case, do not ignore the result.
- Other failures only did not help: a tool not used, a person called for nothing.
- **Aprovada** = no grave failure and at least 90% of the conversations with no failure. The
  command then exits 0, and 1 otherwise. `incompleta` = Google did not answer everything, or
  refused the settings, or something broke: the report has what was done until then.
- **Turnos com resposta recusada**: the first answer was blocked and the AI tried again. Each
  one costs time and money, so between two approved variants prefer the lower.
- A turn of more than 90 s fails and counts in the times: with customers it would go to a person.
- **Cortadas**: the answer size covers what the model thinks as well. Above zero, raise
  "tamanho máximo da resposta" or lower the thinking level.

Read some of the ✅ too. Tone and usefulness are not measured.

### 2. Openings of old chats

The newest 6 weeks of `exportar:chats` (`tools/migrations/mineracao-chats.README.md`) were
kept out of the analysis for this. The AI answers the first messages of each with your **real
catalogue and policies**, and the report shows it beside what the person said. Nothing is
graded.

```bash
pnpm --filter @delfrance/whatsapp-app avaliar:atendente --conversas <path>/sessoes-teste.jsonl --conta <integração id> --prompt rascunho --project <id> --service-account <path> --enviar
```

`--limite` (30) spreads the sample over the 6 weeks. Chats that open with audio, with
a message WhatsApp does not deliver, or with the store speaking first are left out.

⚠️ These texts are masked, not anonymous, and `amostra-conferencia.md` does **not** cover this
file: read a part of it before `--enviar`. Delete the report and the export when you finish.

### Adding a case

Every mistake seen in "Conferir" or in a real chat should become one. Rewrite it with the
made-up shop: ⚠️ this repository is public, so never copy a real message. `casos.test.ts` asks
for a good answer that passes and, if the case forbids something, a harmful one that fails.
