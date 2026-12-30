# `medir:chats`, `exportar:chats`, `analisar:chats`: learning from the old chats

Turns the last 24 months of WhatsApp conversations into a draft for the AI
attendant: why customers write, how good answers go, which policies operators
state, and why people return things. Plan:
[`.master_plans/atendimento-ia/`](../../.master_plans/atendimento-ia/atendimento-ia.md),
decision: ADR 0017.

**Read-only.** Nothing here writes to Firestore, and there is no `--apply`. A
person runs it; agents never do, because the source is production.

⛔ **`analisar:chats` sends chat text to Google.** Do not run it with `--enviar`
before the lawyer approved the use of old chats and the privacy policy says so.

## The three steps

| Command          | Reads              | Writes                   | Leaves the machine   |
| ---------------- | ------------------ | ------------------------ | -------------------- |
| `medir:chats`    | Firestore          | nothing                  | no                   |
| `exportar:chats` | Firestore          | masked visits, to `out/` | no                   |
| `analisar:chats` | the checked export | a draft, to `out/`       | yes, with `--enviar` |

### 1. Measure

```bash
pnpm --filter @delfrance/migrations medir:chats --project <id> --service-account <path>
```

`--limite 50` reads only the 50 newest conversas: good to check that the
connection works, useless as an estimate, because those are the test weeks. The
report gives the volume, the audio share, who wrote
what, and the estimated cost of step 3.

⚠️ **Read the authorship lines before going on.** WhatsApp's read receipt marks
OUR message as `recebido`, and the contact migration then stamped the customer on
every `recebido` message. `visualizado` does not help: answering a customer stamps
it on their message too. The rule (`ladoDaMensagem`) uses the author's account,
then `lastExternalUpdateDateTime`, which only a delivery status writes. What it
cannot settle is `indefinido`; above 2% the report tells you to stop, and it warns
when more than 20% look automatic. Open a few conversas and compare: this was
verified on our writers' code and invented data, never on the imported documents.

### 2. Export and check

```bash
pnpm --filter @delfrance/migrations exportar:chats --project <id> --service-account <path>
```

It writes a new folder under `tools/migrations/out/mineracao-chats/` (gitignored,
owner-only files):

| File                     | What it is                                                           |
| ------------------------ | -------------------------------------------------------------------- |
| `sessoes.jsonl`          | the masked visits to learn from                                      |
| `sessoes-teste.jsonl`    | the newest 6 weeks, locked for the evaluation; no step here reads it |
| `amostra-conferencia.md` | 200 visits spread over the period, for a person to read              |
| `indice.jsonl`           | visit → conversa id, to look something up. Never leaves the machine  |

**Read the whole sample.** Masking finds patterns, not meaning: a nickname or "a
dona da padaria" passes, and so does a name nobody introduced ("obrigada Ana"). If
something identifies a person, put it in a text file, one expression per line,
exactly as in the sample but without any `[PLACEHOLDER]`. ⚠️ That file is a list of
personal data: save it as `tools/migrations/out/mineracao-chats/termos.txt`, which is
gitignored, run again with `--termos out/mineracao-chats/termos.txt`, and check the
new sample. The run lists the expressions it found nowhere.
The code on the last line belongs to that exact export.

### 3. Analyse

```bash
pnpm --filter @delfrance/migrations analisar:chats --project <id> --service-account <path> \
  --pasta out/mineracao-chats/<run> --conferido <code>
```

Prints the number of visits and the cost, and sends nothing. Add `--enviar` to
run it; `--limite 100` makes a cheap first try, spread over the period. The
service account needs the Vertex AI User role on that project.

An interrupted run continues: every visit already read is in `facetas-<model>.jsonl`.
After the visits come at most 15 more questions, for groups and playbooks, each
repeated if the answer is unusable or Google is busy. A dropped connection is
retried too. The printed cost is the default model's: with `--modelo`, check that
model's price.

The result is `analise.md`, to read and correct, and `analise.json`, for the
settings page's "Importar análise" (step 5b of the plan).

## What the draft can and cannot contain

- A group or playbook with fewer than **5 different customers** is dropped. The
  code counts them; the model never supplies a number. Only the list of contact
  reasons, which is fixed, shows small counts.
- Prices, discounts and deadlines become `[VALOR]`, `[PERCENTUAL]` and `[PRAZO]`.
  Instalments and dates become `[PARCELAS]` and `[DATA]`. Fill in today's rule, or
  delete the sentence. ⚠️ They are found by their shape, so look for leftovers: a
  number with nothing around it that says price ("fica 25", "para SP 25 e 35 para o
  Rio") stays.
- `pessoasRecentes: 0` means nobody raised it in the last 12 months, among the
  sentences grouped: probably an old habit. If that section was a sample, check
  before deleting. The newest 6 weeks, and the customers in them, are never
  analysed.
- Above 400 sentences on one subject, a sample is grouped, a quarter of it from the
  older months. The draft says so: the order is meaningful, the totals are not.
- "A resposta do modelo não serviu" means that part failed, not that nothing was
  found. Run the same command again: the visits already read are not paid twice.
- A visit ends with "Finalizar" or after 4 days of silence.
- Audio is not transcribed, so it appears only as `[AUDIO]`.

## Afterwards

Delete the whole `out/mineracao-chats` folder, `termos.txt` included, once the
prompt is published: masked is not anonymous. The package's `clean` script deletes
`out/` too. Nothing from it may be committed, because this repository is public.
