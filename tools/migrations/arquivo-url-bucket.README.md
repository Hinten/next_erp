# `arquivo-url-bucket` — point every stored download URL at the new bucket, with a token

Rewrites `arquivos/{id}.url` to
`https://firebasestorage.googleapis.com/v0/b/<new bucket>/o/<object>?alt=media&token=<token>`:
the exact shape `firebaseDownloadUrl()` gives every upload this app makes. It is ADR 0013
Phase 2 step 4.

```bash
# dry-run (default): lists the bucket, logs every URL and token it WOULD write
pnpm --filter @delfrance/migrations migrate:arquivo-url-bucket \
  --project <project-id> --bucket <project-id>.firebasestorage.app

# write
pnpm --filter @delfrance/migrations migrate:arquivo-url-bucket \
  --project <project-id> --bucket <project-id>.firebasestorage.app --apply
```

`--bucket` is **required and never derived**. The new project's default bucket is
`<project>.firebasestorage.app`, not `<project>.appspot.com`. Read it from Firebase console →
Storage. The script refuses a bucket that does not exist.

## Why it is needed

This app uses the stored `url` **as** the download URL. That covers 12 browser surfaces (product
gallery, list covers, chat media, print sheets…), the WhatsApp outbound media link handed to Meta,
and the Mercado Livre and Shopee photo uploads. A legacy URL fails for two independent reasons:

1. **It names the legacy bucket.** Storage Transfer copies the objects, but the bucket name is
   baked into every stored URL.
2. **It never had a token.** The Flutter upload helper rebuilt the URL with
   `Uri.replace(queryParameters: {'alt': 'media'})`, which drops `&token=`. Legacy never noticed,
   because it never displayed `Arquivo.url`: it called `getDownloadURL()` at render time instead.
   Without a token a request is checked against Storage rules. A plain `<img>` cannot pass them,
   so it gets a 403, which Chrome reports as `ERR_BLOCKED_BY_ORB`. That looks like CORS, and
   bucket CORS does not fix it.

Measured on the 2026-11 rehearsal copy (62,789 `arquivos`), the stored shapes are:

| Shape                                                           | Share | Token |
| --------------------------------------------------------------- | ----- | ----- |
| `firebasestorage.googleapis.com/v0/b/<legacy>/o/<enc>`          | ~59%  | none  |
| `storage.googleapis.com/download/storage/v1/b/<legacy>/o/<enc>` | ~38%  | none  |
| `www.googleapis.com/storage/v1/b/<legacy>/o/<enc>`              | ~3%   | none  |

The object is looked up by the name **decoded from the URL**, never rebuilt from
`filepath` + `filename`. Legacy object names carry a `media/` prefix those fields do not, and
some imported documents have neither field.

### Tokens: copied when present, minted when not

Storage Transfer keeps custom metadata, so an object's `firebaseStorageDownloadTokens` survives
the copy. About **22%** of the rehearsal objects had none (13,666 of 63,212). Almost all of them
are `resize200px` / `resize400px` derivatives, which legacy wrote server-side through the GCS JSON
API. For those the script **mints** one:

- It sets `setMetadata({ metadata: { firebaseStorageDownloadTokens: <uuid> } })` with
  `ifMetagenerationMatch` = the listed metageneration. This is the scheme
  `apps/functions/src/product-images/processOriginal.ts` uses.
- A page's mints land **before** its `url` writes, so no document ever points at a token its
  object does not honour.
- Two documents naming the same object share **one** mint.
- A metadata patch fires no `onObjectFinalized`, so no resize runs and no `uploadState` flips.
  Nothing in `apps/` listens to `metadataUpdated`.

### Why not drop `url` and build it at read time

The token lives only in Storage metadata, not in Firestore. Building the URL at read time would
cost a rules-checked Storage request per image per view. It would also need a new "upload landed"
flag for the six places where `url != null` plays that role, and a permanent legacy-path branch.
That is exactly the compat-on-read root `CLAUDE.md` rules out when there is a cutover. This
one-time pass costs about 63k reads, about 63k small writes, about 64 bucket list calls and about
14k metadata patches.

## ⚠️ Read this before scheduling the run

**Order inside the window:**

1. Storage Transfer, **final pass** done.
2. **This script.**
3. Publish `storage.rules`.

- **Before the final transfer pass**, any object not yet copied is `objeto-ausente` and keeps its
  legacy URL. A re-run after the pass picks it up.
- **Rules after the rewrite.** The new rules (`canGet`) require claims a plain `<img>` cannot
  send, so only a tokened URL renders once they are live. A token bypasses rules by design.

**Idempotent and re-runnable.** The only write branch produces a URL on the target bucket
carrying one of the object's tokens, which the next run reads as `ja-migrado`. A crash between a
mint and its `url` write leaves a minted token. The re-run lists the bucket afresh and reuses it.
An early run is a rehearsal, and the authoritative run is the one inside the window.

**Agents never run this against real data.** The window runs it as part of #1208.

## What it changes

| Target                                    | Field                                    | Value                                        |
| ----------------------------------------- | ---------------------------------------- | -------------------------------------------- |
| `arquivos/{id}`, full walk                | `url`                                    | `firebaseDownloadUrl(bucket, object, token)` |
| Storage objects with no token (`--apply`) | metadata `firebaseStorageDownloadTokens` | a fresh `randomUUID()`                       |

Nothing else holds a Storage URL in the corpus. ADR 0013 also listed `mensagem.anexo_url` and
`referral.{image,video,thumbnail}_url`:

- `anexo_url` was empty in every rehearsal document, as were `chat.urlAvatar` and
  `mensagem.urlAvatar`.
- The `referral.*` fields are Meta click-to-WhatsApp ad URLs, never ours.

## Outcomes and the log

The `out/` JSONL **never holds a token**: a token is a bearer credential for its object, so it is
written as `token=<token>`.

| Outcome                                    | Log row                                  | Effect                                    |
| ------------------------------------------ | ---------------------------------------- | ----------------------------------------- |
| URL rewritten                              | `change` on `arquivos/{id}`, field `url` | done                                      |
| Token minted                               | `change` on `gs://<bucket>/<object>`     | object now has a token                    |
| Already a tokened URL on the target        | none (counted as `ja-migrado`)           | none                                      |
| `url` absent / null / empty                | `skip`, `sem-url`                        | none                                      |
| Not a recognised Storage URL               | `skip`, `nao-storage`                    | kept verbatim: read these in the dry-run  |
| Object not in the target bucket            | `skip`, `objeto-ausente`                 | kept: transfer pass missing, or long gone |
| Mint lost `ifMetagenerationMatch` (412)    | `skip`, `mint-lost` (object + its docs)  | no URL written; the re-run settles it     |
| Document rewritten after the read (gRPC 9) | `skip`, `changed-since-read`             | the other writer wins                     |
| Document deleted (gRPC 5)                  | `skip`, `deleted`                        | none                                      |
| Any other error                            | none for that item                       | the run stops (exit 1). Re-run it.        |

## Verifying

1. **Dry-run.** The first line reports `<n> objects, <m> without a token`. The summary reports
   `<x> url to rewrite, <y> token(s) to mint` plus the skip counts. Read every `nao-storage` row:
   it is a shape the transform does not know.
2. **`--apply`, then the dry-run again.** A converged run reports `0 url to rewrite, 0 token(s) to
mint`. That second pass is the idempotence check, not a formality.
3. **In the app,** open a product's Fotos tab. The thumbnails load, and the network panel shows
   `200` from `firebasestorage.googleapis.com/v0/b/<new bucket>/…&token=…`.
4. **Publish `storage.rules`, then reload.** The photos still load, because the token bypasses
   rules.
