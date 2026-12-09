# Audit: is the zero of `outer-ref-formato` real?

**Read-only.** Script: `src/2026-12-outer-ref-auditoria/`.

`migrate:outer-ref-formato --report-only` found nothing to write on the
production copy (1,530,905 documents, 2026-12-08). The next step removes about
forty two-form readers because of that zero, so a field the migration does not
look at would become data the app silently misses.

This audit does not know which fields are references. It reads **whole**
documents, visits every value and every map key, and counts what looks like a
document path. It shares no code with the migration (a test pins the imports).

It prints counts, field paths and known collection names only. A map key is
printed only when `packages/schemas` uses it as a key, or when it is a
multi-word identifier (`fooBarOuterRef`, `foo_bar`) that is not the length of a
Firestore id. Every other key, such as a produto id in pedido `itens` or a name,
is printed as `{*}`. An unknown collection is printed as `<outra>`. So an
unlisted legacy field whose name is one word shows as `{*}` too. It writes
nothing to Firestore or to disk, and it refuses a service account that names
another project or none.

## Run

From the repo root, in Git Bash:

```bash
pnpm --filter @delfrance/migrations audit:outer-ref --project <id> --service-account <key>
```

- `--target a,b` reads only those collections.
- `--max N` reads at most N documents of each collection. It replaces the
  built-in caps, so `--max 500` is a quick look, and
  `--target checkin --max 200000` reads a sampled collection whole.

**Time: not measured.** The estimate is 7 to 28 minutes for the default run: the
same documents as the migration's walk (3 min 05 s), but downloaded whole.

**Cost.** Enterprise bills data scanned, projected or not, so the main walk costs
about one `--report-only` run, plus the extra collections. A collection with a
declared key index is paged by it once (`key-walks.json`). One without is read by
a single unsorted pipeline with a limit, never paged.

`estoques`, `enderecos`, `historicoEstoque`, `historicoDePrecos` and
`historicoDeCusto` stop at 20,000 documents, and `nfev4` (an XML each) and every
collection without an index at 2,000. The report names the ones it cut.
Token and credential collections are not read.

## Read the report

1. **Fora da forma canônica**: every reference that is not
   `documents/<col>/<id>`, by collection, field and form. `chave:` is a map key.
   `campo-ref-*` is a field named like a reference that holds no path.
2. **Tipos misturados**: a field that is a map in some documents and something
   else in others.
3. **Canônicas**: where the references are. A field here that `campos.ts` does
   not list is a coverage gap, harmless while section 1 does not show it.
4. **Outros textos x/y**: the first segment is no known collection. Mostly sizes
   and codes. A field with a reference-like name here needs a look.

A line in section 1 matters when this app queries or compares that field. These
legacy strings are read by no two-form query, and the legacy code does not force
their form: `produtos.variacoesUid`, `produtos.grupoDeVariacoesUid`,
`fotos[].variantePath`, `mensagem.context.produto_uid`, `*.integracaoUid`,
`arakene_variation_id`, `integracao_path`.
