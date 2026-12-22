# `sanitizar`: the offline capture sanitizer

No code in this repository calls Loja Integrada before the cutover (master plan D17,
"mock only"). When a step needs real responses, the store owner captures read-only
production responses himself, keeps them **outside every repository checkout**, and
this script turns them into committed fixtures under
`lib/lojaIntegrada/fixtures/__wire__/`.

## What it reads and writes

- It reads the capture pairs in the folder given by `--entrada`, plus that folder's
  `nomes-proibidos.txt` and `.chave-fixtures` (the pseudonym key, below). With
  `--verificar`, it reads the text files it is given.
- It writes `lib/lojaIntegrada/fixtures/__wire__/<nome>.json`, one per pair, and
  nothing else, and only when every pair is clean: **any finding refuses the whole
  run and writes nothing**. Every fixture goes to a temporary file first and is
  renamed into place only once all of them are written, so a failed write replaces
  none; a rename that fails part-way is reported, naming the fixtures written. With
  `--gerar-chave` it writes only the new `.chave-fixtures`, in the capture folder.
- It never calls the network, never reads a token or an environment variable, and
  never starts a process. `lib/lojaIntegrada/estrutura.test.ts` walks its import
  closure to prove it. All the logic lives in `lib/lojaIntegrada/sanitizacao/`; the
  script only binds the file system to it.
- It never prints a value from a capture: only request lines after redaction (and
  only when they trip no personal-data pattern and no listed name; otherwise
  `<omitted: it trips <kind>>`), leaf paths with their JSON types and treatments,
  and findings as `<nome> <where> :: <kind>`. It never prints the pseudonym key.
- A leaf's treatment is `mantido` (kept), `falsificado` (a fake of the same JSON
  type), `redigido` (a fake of another type) or `pseudonimizado` (a catalogue id or
  SKU the profile kept and the key then mapped):
  `objects.*.id : number → pseudonimizado (50)`.

## Commands

`pnpm --filter` runs the script from `apps/loja-integrada`, so pass absolute paths.

```bash
# Once per capture folder: create the pseudonym key (refuses when one exists).
pnpm --filter @delfrance/loja-integrada-app sanitizar --entrada "$HOME/li-capturas" --gerar-chave

# What would be written: request lines, classes, leaf tables, findings. Writes nothing.
pnpm --filter @delfrance/loja-integrada-app sanitizar --entrada "$HOME/li-capturas" --dry-run

# Write the fixtures (all pairs, or only some with --so). A raw pair the corpus excludes
# (__wire__/README.md, "Excluded on purpose") is written back by a run without --so:
# delete it from the folder first, or name only the pairs wanted with --so.
pnpm --filter @delfrance/loja-integrada-app sanitizar --entrada "$HOME/li-capturas"
pnpm --filter @delfrance/loja-integrada-app sanitizar --entrada "$HOME/li-capturas" --so c1-pedido-busca

# Before any push: the store names and personal-data patterns over fixtures, docs and the PR body.
pnpm --filter @delfrance/loja-integrada-app sanitizar --entrada "$HOME/li-capturas" --verificar /abs/path/fixture.json /abs/path/pr-body.md
```

- `--verificar` prints `<file>:<line> :: <kind>`, never the term or the value. It also
  reads every window of 2 and 3 consecutive lines joined, so a store name split by a
  hard wrap is reported as `<file>:<first>-<last> :: <kind>`, and a line's string
  escapes decoded (`\n` inside a JSON or `.ts` literal). A file that is not valid UTF-8
  is refused whole as `<file> :: utf8-invalido`.
- `--sobrescrever` replaces an existing fixture whose bytes differ; identical bytes are
  always a no-op.
- `--gerar-chave` takes only `--entrada`.
- Exit codes: 0 done (or a clean dry run or check, or a key created), 1 refused
  (nothing written), 2 usage error, 70 unexpected error (only the error's class and
  code are printed, plus which fixtures were written when it struck while writing).

## Who runs it

An agent may run it on the owner's captures once he says they are in place, and reads
**only its output and the sanitized fixtures**. An agent never opens a raw capture by
any other means: no `cat`, no editor, no file-reading tool. The owner sees the
sanitized fixtures (or their diff) before anything is pushed: this repository is
public, so a pushed branch is published.

## Capturing (the owner)

### The folder

- One folder, `~/li-capturas`, for every branch, worktree and session. It must sit
  **outside every repository checkout and worktree** (the sanitizer refuses a folder
  with a `.git` entry in it or above it) and outside any cloud-synced folder.
- `nomes-proibidos.txt` lives there too: one store name, domain or short name per
  line, `#` for comments, UTF-8. A term needs at least 4 letters or digits. The
  sanitizer refuses to run without it, refuses any fixture where a listed name
  survives, and never prints a term. It never enters the repository.
- The raw captures hold real personal data. They never leave this machine, are never
  pasted into a chat, and are deleted once their fixtures are merged. **The key
  `.chave-fixtures` is not deleted with them** (below): it outlives every capture.

### The pseudonym key

The fixture profile keeps Loja Integrada's own numeric ids on the catalogue class
(categories, brands, grades and their options, products), and those are the stores'
real resource ids. So the sanitizer replaces each one with a keyed pseudonym:

```text
fake = 100000000000 + (first 6 bytes of HMAC-SHA256(key, "li-fixture-id:" + id)) mod 900000000000
```

Twelve digits, a length no real id has (the longest, products and images, have 9) and
neither 11 nor 14, the lengths the check-digit scan reads as a CPF or a CNPJ.

- **What is mapped**, on catalogue pairs only: every kept number (or digit-only
  string) under a key named `id` or ending in `_id` (`imagem_id`), the ids a price
  `set/` answer lists in `not_found` (the ids it did not return; strings stay strings),
  the id segments of every kept resource URI (`/v1/categoria/<id>`, `/api/v1/grades/<id>`,
  `/api/v1/grade/<g>/variacao/<v>`), the id segments of the request path
  (`/v1/grades/<id>/`, `/v1/categoria/set/<id>;<id>/`), the `produto=` query value,
  and the same id positions inside `meta.next`/`meta.previous`. Never
  `meta.limit`/`offset`/`total_count`, nor any other query value (`limit`, `offset`).
  Configuration and order captures are not touched.
- **What is refused instead**, because the mapping cannot reach it: a catalogue error
  body that keeps a number other than its status (`numero-em-erro-do-catalogo`: the
  error walk keeps small integers under any key, which may echo a resource id, and a
  12-digit pseudonym cannot live there), and a catalogue resource on a path the
  catalogue class does not admit, such as a grade's sub-resource
  (`catalogo-fora-da-classe`: it would fall to the strictest class, whose generic table
  keeps `id` and `resource_uri` as they are). Only the paths `ehCatalogo` in
  `core/redacao.ts` admits are pseudonymized.
- **SKUs too**, on catalogue pairs only: every kept `sku` (a product row's or
  detail's) and every `sku=` value of the request query and of `meta.next`/
  `meta.previous`. A storefront prints a product's SKU on its public page, so a real
  one is a web search away from naming the store. The SKU pseudonym is built one
  character at a time, each one keyed on the SKU before it
  (`HMAC-SHA256(key, "li-fixture-sku:" + prefix)`): same length, a digit stays a digit
  and a letter a letter of its case, every digit and letter changes, and a variation
  whose SKU is its parent's plus a suffix
  still starts with its parent's pseudonym. A digit that would end a run the
  check-digit scan reads as a CPF or CNPJ becomes an upper-case letter instead, so a
  pseudonym never looks like a document. Order SKUs (`pedido` pairs) stay as
  captured.
- With no key, a catalogue pair's request line is printed with each id position as
  `<id>` and each `sku=` value as `<sku>`, never a real one.
- **One namespace**: the same real id always gives the same 12-digit pseudonym, in
  every file and both stores, so a category row and every `categoria_pai` naming it,
  or a grade's id, list row and option URIs, still agree. The same key over the same
  capture writes the same bytes, and a `--so` run gives the same ids as a full run.
- **The key** is `.chave-fixtures` in the capture folder: 32 random bytes as 64
  hexadecimal digits, created once with `--gerar-chave`, which refuses to replace an
  existing one. It is never printed, never in a finding and never written anywhere
  else. Never commit it: without it a pseudonym says nothing about the id behind it.
- **The key outlives the captures.** Keep it in the capture folder for as long as any
  catalogue fixture is committed, and back it up beside `nomes-proibidos.txt`: when
  merged raw pairs are deleted, `.chave-fixtures` stays. A later capture (a product
  naming a category, a brand or a grade) must be converted under the SAME key, or its
  ids stop matching the committed fixtures with every check green.
- A catalogue pair with no key is refused (`sem-chave-de-fixtures`), naming
  `--gerar-chave`. Restore the key first if committed catalogue fixtures were made with
  it; `--gerar-chave` is for a corpus with no catalogue fixture yet. A malformed key
  file stops the run (exit 2) without quoting it.
- **A new key changes every catalogue id and SKU**, so every committed catalogue
  fixture must be regenerated under it (`--sobrescrever`) in one change, which needs
  its raw pair: losing the key after the raw pairs are deleted means recapturing every
  catalogue fixture. Never mix keys in the corpus.
- Two different ids that land on one pseudonym, in one pair or across the run's pairs,
  refuse the run (`colisao-de-pseudonimo`, about one in 900 billion per pair of ids):
  move the old key out, create a new one, and re-run every catalogue pair. Two SKUs
  can share a pseudonym only when a letter meets an escaped digit at the same place
  after the same characters, and that refuses the run the same way. A `--so` run
  checks only the pairs it converts, so the authoritative check is a full run.
- A real id that already has 12 digits refuses its pair
  (`id-real-na-faixa-do-pseudonimo`, no value printed): it would read as a pseudonym,
  and the corpus test that every catalogue id lies in the pseudonym range would no
  longer catch one that leaked unmapped. Move the range to a length no real id has, in
  a reviewed change, and regenerate every catalogue fixture under the same key.

### A capture is a pair

`<nome>` is lowercase letters, digits and `-`, at most 40 characters, and describes
the request (`c1-pedido-busca`), never a store or a person.

- Both are regular files in the folder: a link or a folder named like a capture
  refuses the run. Both are UTF-8: UTF-16, with or without a BOM, is refused.
- `<nome>.json`: the response body exactly as received (even when it is HTML or empty).
- `<nome>.txt`: the sidecar, UTF-8, these lines only:

  ```text
  GET https://api.awsli.com.br/v1/pedido/search/?limit=50 200
  credencial: personal-token
  data: 2026-10-07
  ```

  - Line 1 is `METHOD URL STATUS`. The URL is `https://api.awsli.com.br/v1/…` or
    `/v1/…`, exactly as requested (a trailing slash matters).
  - `credencial:` is **mandatory** and names the credential the request really ran
    under: `personal-token`, `personal-token-invalido` (a deliberately invalid token),
    `chave-api-aplicacao` (legacy logs older than 2026-10-07) or `sessao-painel` (a
    request the store's admin panel authenticated in the browser).
  - `data:` is optional; without it the body file's modification date (UTC) is used.
  - **Never a header line.** Any other line refuses the pair, and so does a query key
    that names a credential (`chave`, `token`, `aplicacao`, `api_key`, …): then delete
    both files and capture again.

### With curl (Git Bash)

The helper reads the token without echoing it and hands the header to curl on stdin,
so the token is never in the command line, the shell history or a file. curl writes
the sidecar itself, and the helper prints its first line so a wrong request shows at
once.

```bash
li_capturar() {  # li_capturar <nome> '<path and query>'
  local nome="$1" caminho="$2" token
  read -rsp 'Personal Token: ' token; echo
  printf 'Authorization: Basic %s\n' "$token" \
    | curl -sS -H @- -o "$nome.json" \
        -w 'GET %{url_effective} %{http_code}\ncredencial: personal-token\n' \
        "https://api.awsli.com.br$caminho" > "$nome.txt"
  unset token
  head -n 1 "$nome.txt"
}
cd ~/li-capturas && li_capturar c1-pedido-busca '/v1/pedido/search/?limit=50'
```

Read-only requests only (`GET`). A capture made with an invalid token gets its
`credencial:` line edited to `personal-token-invalido`.

### From the browser or from logs

- **Browser devtools:** save the response body as `<nome>.json` and write
  `<nome>.txt` by hand. **Never "Save all as HAR" and never "Copy as cURL"**: both
  carry the `Authorization` header and cookies. A `*.har` entry in the folder (a
  file, a link or a folder) refuses the whole run.
- **Legacy logs:** copy the body into `<nome>.json`, write the request line, and set
  `credencial: chave-api-aplicacao` and `data:` to the log's date. A write echo (`PUT`)
  is accepted as metadata; nothing is ever sent.

## Other scripts in this folder

- `pedidos-a-despachar.ts` (`pnpm --filter @delfrance/loja-integrada-app pedidos:a-despachar`):
  the one-time import of the orders still waiting to ship, after the cutover. It calls Loja
  Integrada with each conta's saved token, so it is NOT an offline tool like the sanitizer.
  Runbook: [`pedidos-a-despachar.README.md`](pedidos-a-despachar.README.md).
