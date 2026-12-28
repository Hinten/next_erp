/**
 * `POST /api/marketplace/shopee/publicar` — publish (or re-publish) ONE ERP
 * produto as a Shopee listing. Body:
 * `{ integracaoId, produtoId, linkDocId?, status?, categoryId?, principal?,
 * recriar?, converterEmKit?, confirmarSegundoAnuncio?, confirmarCriacaoIncerta?,
 * criacaoIncertaAdota?, confirmarRecriarVariacoes?, baixarPreco? }`. Requires
 * `PERM.integracao.write`.
 *
 * Since step 19 (#1527) the produto may publish as a NATIVE Shopee kit. The
 * route does not decide that: `publicarShopee` (`anuncios/publicarShopee.ts`)
 * reads the produto and this conta's links once and the dispatcher
 * (`kits/armaDePublicacao.ts`) picks the arm — step 11's item publish, or the
 * kit create / republish / recreate (`recriar`, which always names its
 * `linkDocId`) / conversion of an ordinary listing (`converterEmKit`). The three
 * kit fields are the operator's (L1, L4(4), L8); `principal` names the kit's
 * main component by ERP produto id. `status: 'UNLIST'` is USED by a kit
 * CREATE — criar, recriar and converter send `add_kit_item` with
 * `item_setting.unlisted: true` (OP-9, register 305) — and ignored by a kit
 * republish; a recriar never deletes a kit on sale for a paused one
 * (`kit-novo-inativo`).
 *
 * SYNCHRONOUS by design, exactly as `importar` is: the unit of work is ONE
 * produto, the call budget is bounded by the plan, and the acceptance the
 * operator needs is the listing's own read-back — not a job id to poll.
 *
 * ## ⚠️ This route is the composition root, and it owns four things the
 * `anuncios/` and `kits/` folders deliberately cannot build
 *
 *  - **the clock.** ONE `Date.now()`, handed down as `deps.nowMs`, so every
 *    document written by one publish agrees about when it happened. No module
 *    under `anuncios/` reads a clock at all. Since #1911 a DRAFT's first create
 *    also needs a LIVE reading, so the route hands down `deps.aoVivo.agora`
 *    (the same clock, read again on every call) and the request's deadline
 *    `prazoDaRequisicao = nowMs + TETO_ROTA_SHOPEE_MS` — the `timeoutSeconds`
 *    of `apps/shopee/apphosting.yaml`, so the draft's send gate never STARTS an
 *    `add_item` this request's own ceiling could cut off mid-send. `nowMs` is
 *    read as the handler's FIRST statement, before the caller's token is
 *    verified and the body parsed, so the deadline is late only by the time
 *    before the handler ran (a cold boot), which `MARGEM_ENVIO_SHOPEE_MS`
 *    absorbs. And `deps.aoVivo.aquecerCredencial` — the context's own
 *    `getAccessToken`, awaited before each leg's gate — so a token refresh,
 *    which has no deadline, runs BEFORE the gate reads the clock rather than
 *    between the gate and the request.
 *  - **the wait.** `add_item` needs a settle window before the model leg, and
 *    the folder constructs no timer: the promise is built here and injected.
 *  - **the partner client.** `upload_image` is Public-signed, so the photo unit
 *    receives a bound FUNCTION over a client this route supplies as a factory.
 *  - **the aviso counter.** A kit run re-decides the recipe aviso (L4), which
 *    can RAISE it: `FieldValue.increment`, wired here as `deps.increment`.
 *
 * ## Outcomes
 *
 * **409** `ConflitoDeRascunhoShopeeError` (#1911) — a DRAFT's publish refused by
 * its LOCK, nothing created (every code refuses before any `add_item`, except
 * `PUBLICACAO_EXPIRADA` on the fiscal retry's second leg, where the first
 * `add_item` was sent and refused): `code` is one of
 * `CODIGO_RASCUNHO_SHOPEE`'s six (`EM_ANDAMENTO` with `aguardarMs` and/or
 * `vinculos`, `JA_PUBLICADO`, `PUBLICACAO_EXPIRADA`, `CONTENCAO`,
 * `CRIACAO_INCERTA`, `CONTA_JA_TEM_ANUNCIO` with `vinculos`), plus
 * `linkDocId`. `JA_PUBLICADO` also answers a body carrying
 * `criacaoIncertaAdota` whose named link is no longer a draft (§I4): on the
 * item arm whichever of the reservation's reads finds it refuses it (the
 * first, or a re-read after a lost precondition), and on a KIT arm
 * (a native kit for `kit-atualizar`/`kit-recriar`, a live ordinary listing for
 * `kit-converter`) `publicarShopee` refuses it before the arm runs — the same
 * 409, nothing sent, nothing written. An app class, mapped with `instanceof`
 * BEFORE `isShopeeError` — it is not a Shopee answer and must never read as one ·
 * `RecusaDeRascunhoShopeeError` (#1911, K1-5), with the status it carries — a
 * live create with NO link mints its draft through the draft route's own
 * create first, and that create's refusal (a racing second draft:
 * `CONTA_JA_TEM_ANUNCIO`) is answered exactly as the draft route answers it ·
 * **202** for an ordinary
 * listing's first `add_item` whose outcome nobody can know (#1911, D5):
 * `respostaItemIncertoShopeeSchema` (`arma: 'item'`, `desfecho: 'incerto'`,
 * the draft's `linkDocId`, `aguardarMs`, `reenvioVerificaSku`, Shopee's
 * `recusa`) plus the CLI's `mensagem`, sent and never declared — the draft's
 * lock is KEPT for `aguardarMs` and the attempt recorded, so the next publish
 * looks for the listing by SKU before any new `add_item` ·
 * 200 with the publish summary, built BY NAME — step 11's for the item arm, the
 * kit summary for a kit arm · **202** for a kit create whose outcome Shopee left
 * UNCERTAIN (`desfecho: 'incerto'`): nothing was written but the KEPT create
 * lease (#1912), and the body carries Shopee's refusal (`recusa`), the sentence
 * `mensagemKitIncerto(aguardarMs)`, the exact command to re-run (`comando`, the
 * CLI's) and the wait in MILLISECONDS (`aguardarMs`: the lease's remaining
 * hold) the produto's Shopee tab holds its identical re-send for · **409**
 * `ConflitoDeCriacaoDeKitShopeeError` (#1912) — a kit create the single-flight
 * lease refused, nothing sent: `code` is one of `CODIGO_CRIACAO_KIT_SHOPEE`'s
 * four, plus `aguardarMs` on `EM_ANDAMENTO`; an app class, mapped BEFORE
 * `isShopeeError` · **409** `RecriacaoNaoConfirmadaError` — a republish that
 * would RE-CREATE the listing's variations
 * (`respostaRecriarVariacoesShopeeSchema`): the summary to show, whose
 * `assinatura` comes back in `confirmarRecriarVariacoes` · 400 for a bad body
 * (both kit actions at once, or `recriar` or `criacaoIncertaAdota` with no
 * `linkDocId`, included — refused at parse, before the conta context loads and
 * before any write) · 404
 * `SHOPEE_ANUNCIO_NAO_ENCONTRADO` when the produto does not exist or the named
 * `linkDocId` is not this conta's · everything else goes to
 * `shopeeErrorResponse`, which holds the two per-produto publish arms (a
 * refusal decided BEFORE anything was sent — the dispatcher's own included —
 * and one Shopee itself returned, a kit create Shopee refused at etapa
 * `add_kit_item` included) above its base arm. Re-mapping either of them here
 * would be a second copy of a decision that already has one home, and below
 * that base arm the operator would be told OUR service failed instead of which
 * field was refused.
 */
import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import type { z } from 'zod';
import { createShopeePartnerClient } from '@delfrance/integrations-shopee';
import {
  AGUARDAR_KIT_INCERTO_SHOPEE_MS,
  TETO_ROTA_SHOPEE_MS,
  type respostaItemIncertoShopeeSchema,
  type respostaRecriarVariacoesShopeeSchema,
} from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { lerCorpoPublicar } from '@/lib/shopee/anuncios/corpoPublicacao';
import type { ResultadoItemIncerto } from '@/lib/shopee/anuncios/criacaoIncerta';
import type { ResultadoPublicacao } from '@/lib/shopee/anuncios/publicarAnuncio';
import { publicarShopee } from '@/lib/shopee/anuncios/publicarShopee';
import {
  RecusaDeRascunhoShopeeError,
  corpoDaRecusaDeRascunhoShopee,
} from '@/lib/shopee/anuncios/rascunho';
import { RecriacaoNaoConfirmadaError } from '@/lib/shopee/anuncios/recriarVariacoes';
import { ConflitoDeRascunhoShopeeError } from '@/lib/shopee/anuncios/reservaRascunho';
import { ConflitoDeCriacaoDeKitShopeeError } from '@/lib/shopee/kits/criacaoKitEmCurso';
import { isShopeeError, shopeeErrorResponse } from '@/lib/shopee/core/respond';
import { loadShopeeContext } from '@/lib/shopee/core/shopee';
import {
  mensagemKitIncerto,
  type KitDeps,
  type ResultadoPublicacaoKit,
} from '@/lib/shopee/kits/resultadoKit';
import { limitesDeVariacaoPreco } from '@/lib/shopee/precos/constantesPreco';
import { criarMemoDeCategorias } from '@/lib/shopee/produtos/categoriaShopee';
import { corpoDeErro, lerJsonDoCorpo } from '@/lib/shopee/produtos/corpoImportacao';
import { taxonomiaCtx } from '@/lib/shopee/taxonomia/cache';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** The 404 body: a produto with nothing to publish onto under this conta. */
export const CODIGO_ANUNCIO_NAO_ENCONTRADO = 'SHOPEE_ANUNCIO_NAO_ENCONTRADO';

/**
 * Step 11's summary, built BY NAME, never spread. The result type is ours and
 * carries the whole plan plus every diagnostic the CLI prints; echoing it would
 * put the item body, the description and every stored ref into an HTTP
 * response nobody reviewed — and would keep doing it for each field a later
 * wave adds.
 *
 * `modelos.semFilho` and `fotos.falhas` are COUNTS here: this object is a
 * summary of four numbers beside three, and the per-row detail (which model
 * binds nothing, which picture refused and why) rides the log line and the
 * rehearsal CLI, which is where an operator acts on it.
 */
function corpoDoItem(res: ResultadoPublicacao) {
  return {
    itemId: res.itemId,
    estadoAnuncio: res.estadoAnuncio,
    itemStatus: res.itemStatus,
    modelos: {
      total: res.modelos.total,
      criados: res.modelos.criados,
      atualizados: res.modelos.atualizados,
      semFilho: res.modelos.semFilho.length,
    },
    fotos: {
      reutilizadas: res.fotos.reutilizadas,
      enviadas: res.fotos.enviadas,
      falhas: res.fotos.falhas,
    },
    avisoShopee: res.avisoShopee,
    taxInfoOmitido: res.taxInfoOmitido,
    // Step 18: by NAME as well. The read-back echo (`lidaDeVolta`,
    // `fotoLidaDeVolta`) is a diagnostic for the log and the CLI, not an
    // answer the operator acts on, so it stays out of this body.
    tabelaDeMedidas: {
      sizeChartId: res.tabelaDeMedidas.sizeChartId,
      fonte: res.tabelaDeMedidas.fonte,
      motivo: res.tabelaDeMedidas.motivo,
      fotoOmitida: res.tabelaDeMedidas.fotoOmitida,
      avisoObrigatoria: res.tabelaDeMedidas.avisoObrigatoria,
    },
  };
}

/**
 * The 202 of an ordinary listing's uncertain first create (#1911, D5), BY NAME
 * against the ONE envelope the web parses (`respostaItemIncertoShopeeSchema`,
 * `@delfrance/schemas`). `mensagem` is spread on AFTER the check — sent for
 * the CLI, never declared (the kit's 202 precedent).
 */
function corpoDoItemIncerto(res: ResultadoItemIncerto) {
  const corpo = {
    arma: 'item',
    desfecho: 'incerto',
    linkDocId: res.linkDocId,
    aguardarMs: res.aguardarMs,
    reenvioVerificaSku: res.reenvioVerificaSku,
    recusa:
      res.recusa === null
        ? null
        : { codigo: res.recusa.codigo, fraseShopee: res.recusa.fraseShopee },
  } as const satisfies z.input<typeof respostaItemIncertoShopeeSchema>;
  return { ...corpo, mensagem: res.mensagem };
}

/**
 * The native-kit summary (step 19), BY NAME for the same reason: every field is
 * named, the sub-objects too. A warning travels as its CODE and the produto it
 * is about — the pt-BR sentence is the CLI's and the log's, and a code is what a
 * UI keys on.
 */
function corpoDoKit(res: ResultadoPublicacaoKit) {
  return {
    arma: res.arma,
    desfecho: res.desfecho,
    itemId: res.itemId,
    linkDocId: res.linkDocId,
    estadoAnuncio: res.estadoAnuncio,
    itemStatus: res.itemStatus,
    kitNativo: res.kitNativo,
    modelos: {
      vinculados: res.modelos.vinculados,
      anexados: res.modelos.anexados,
      semFilho: res.modelos.semFilho,
    },
    antecessor:
      res.antecessor === null
        ? null
        : {
            itemId: res.antecessor.itemId,
            linkDocId: res.antecessor.linkDocId,
            excluido: res.antecessor.excluido,
            substituido: res.antecessor.substituido,
          },
    avisos: res.avisos.map((a) => ({ codigo: a.codigo, produtoId: a.produtoId })),
    avisosResolvidos: res.avisosResolvidos,
    recusa:
      res.recusa === null
        ? null
        : {
            codigo: res.recusa.codigo,
            fraseShopee: res.recusa.fraseShopee,
            motivo: res.recusa.motivo,
          },
    comando: res.comando,
  };
}

export async function POST(req: Request): Promise<NextResponse> {
  // ⚠️ ONE clock read for the whole request, handed DOWN — `importar`'s own
  // rule. Two documents written by one publish can never disagree about when it
  // happened, and no module under `anuncios/` can read a second instant.
  // ⚠️ The FIRST statement (#1911): `prazoDaRequisicao` below is measured from
  // here, and the platform's ceiling started before the token check (which may
  // fetch Google's certs on a cold instance) and the body parse — read after
  // them, the deadline would be late by exactly that time.
  const nowMs = Date.now();

  const auth = await verifyCaller(req, PERM.integracao.write);
  if ('error' in auth) return auth.error;

  const json = await lerJsonDoCorpo(req);
  if (!json.ok) return NextResponse.json(corpoDeErro(json), { status: 400 });
  const corpo = lerCorpoPublicar(json.valor);
  if (!corpo.ok) return NextResponse.json(corpoDeErro(corpo), { status: 400 });
  const { integracaoId, produtoId, linkDocId, status, categoryId, principal, recriar } =
    corpo.valor;
  const { converterEmKit, criarKitNativo, confirmarSegundoAnuncio, confirmarCriacaoIncerta } =
    corpo.valor;
  const { criacaoIncertaAdota, confirmarRecriarVariacoes, baixarPreco } = corpo.valor;

  try {
    const db = getAdminFirestore();
    const ctx = await loadShopeeContext(db, integracaoId);
    // ONE shop-signed client per request: `taxonomiaCtx` builds it and the
    // publisher reuses THAT one, so the taxonomy reads and the write calls
    // cannot end up signed by two different clients.
    const taxonomia = taxonomiaCtx(ctx);
    const client = taxonomia.client;

    const deps: KitDeps = {
      db,
      client,
      // C8: the PARTNER client as a factory, and the only thing it is used for
      // is binding the Public-signed `upload_image`. It is lazy, so a publish
      // that refuses before any picture never constructs one.
      partnerClient: () =>
        createShopeePartnerClient({
          partnerId: ctx.config.partnerId,
          partnerKey: ctx.config.partnerKey,
          hosts: ctx.config.hosts,
          fetch: ctx.config.fetch,
        }),
      integracaoId: ctx.integracaoId,
      tabelaNormalOuterRef: ctx.conta.tabelaNormalOuterRef,
      depositoOuterRef: ctx.conta.depositoOuterRef,
      operacaoOuterRef: ctx.conta.operacaoOuterRef,
      nowMs,
      // The folder's ONE wait, supplied here: `anuncios/` constructs no timer,
      // which is what keeps every module in it drivable without a fake clock.
      esperar: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      taxonomia,
      categorias: criarMemoDeCategorias(client, ctx.integracaoId),
      // Step 19: the aviso counter a kit run's recipe-aviso decision raises
      // through (L4); `kits/` builds no Firestore sentinel of its own.
      increment: (n: number) => FieldValue.increment(n),
      // #1911: a DRAFT's first create runs under a lock whose send gate reads a
      // LIVE clock (never the constant `nowMs`) against the lock's expiry AND
      // this request's own ceiling. `nowMs` is the handler's first instant, so
      // the deadline is the platform's cut-off, late only by what ran before
      // the handler (a cold boot) — inside `MARGEM_ENVIO_SHOPEE_MS`.
      aoVivo: {
        agora: () => Date.now(),
        prazoDaRequisicao: nowMs + TETO_ROTA_SHOPEE_MS,
        // The SAME token function the client signs with: a refresh happens
        // here, before the gate, never between the gate and `add_item`. The
        // token itself stays here — `anuncios/` never sees it.
        aquecerCredencial: async () => {
          await ctx.getAccessToken();
        },
        confirmarSegundoAnuncio,
        confirmarCriacaoIncerta,
        // #1911 batch-B review (§I1): what the attestation expects — ENSURE
        // decides on its own fresh scan; `null` (absent) keeps the bare flag.
        criacaoIncertaAdota,
      },
      // The price cap is the price send's own env, read here: `anuncios/`
      // reads none.
      recriacao: {
        assinatura: confirmarRecriarVariacoes,
        baixarPreco,
        limites: limitesDeVariacaoPreco(),
      },
    };
    // ⚠️ `hostEmulador` is deliberately OMITTED rather than passed as null:
    // nothing in this app writes an emulator-hosted `arquivo.url`, so there is
    // no value to read, and an explicit key would imply a source that does not
    // exist.

    const res = await publicarShopee(deps, {
      produtoId,
      linkDocId,
      // C36: the operator's explicit choice. The publisher uses it ONLY when the
      // resolved link has no `category_id`; it never overrides a stored one.
      categoryId,
      statusPedido: status,
      principal,
      recriar,
      converterEmKit,
      criarKitNativo,
    });

    if (res === null) {
      return NextResponse.json(
        {
          error:
            `Nenhum anúncio desta conta para o produto ${produtoId}` +
            (linkDocId === null ? '.' : ` sob o vínculo ${linkDocId}.`),
          code: CODIGO_ANUNCIO_NAO_ENCONTRADO,
        },
        { status: 404 },
      );
    }

    if (res.tipo === 'item') return NextResponse.json(corpoDoItem(res.resultado));
    if (res.tipo === 'item-incerto') {
      // Accepted, not done (#1911, D5): Shopee may or may not have created the
      // listing; the draft's lock stays live for `aguardarMs` and the attempt
      // is on record, so the next publish of the draft LOOKS before it sends.
      return NextResponse.json(corpoDoItemIncerto(res.resultado), { status: 202 });
    }

    const kit = corpoDoKit(res.resultado);
    if (res.resultado.desfecho === 'incerto') {
      // Accepted, not done: Shopee may or may not have created the kit, and
      // nothing was written but the KEPT create lease (#1912). The operator
      // waits and re-runs EXACTLY `comando` (S1F-03) — a plain publish would be
      // a different arm after a recriar or a converter. `aguardarMs` is the
      // lease's remaining hold (a re-send before it ends is refused with
      // nothing sent); the web waits it out and re-sends the identical body,
      // and it is the ONE value the sentence interpolates (#1369).
      const aguardarMs = res.resultado.aguardarMs ?? AGUARDAR_KIT_INCERTO_SHOPEE_MS;
      return NextResponse.json(
        { ...kit, mensagem: mensagemKitIncerto(aguardarMs), aguardarMs },
        { status: 202 },
      );
    }
    return NextResponse.json(kit);
  } catch (err) {
    // ⚠️ BEFORE `isShopeeError`: the draft lock's refusal is OUR answer, never
    // Shopee's, and nothing was created (on the fiscal retry's second leg a
    // `PUBLICACAO_EXPIRADA` follows a first `add_item` that was sent and refused).
    if (err instanceof ConflitoDeRascunhoShopeeError) {
      return NextResponse.json(corpoDoConflito(err), { status: 409 });
    }
    // A native kit create the single-flight LEASE refused (#1912): OUR answer,
    // never Shopee's, and every code means this request sent nothing.
    if (err instanceof ConflitoDeCriacaoDeKitShopeeError) {
      return NextResponse.json(corpoDoConflitoDeCriacaoDeKit(err), { status: 409 });
    }
    // The republish would re-create the listing's variations and is waiting for
    // the operator. OUR answer too, and no variation was changed.
    if (err instanceof RecriacaoNaoConfirmadaError) {
      return NextResponse.json(corpoDaRecriacao(err), { status: 409 });
    }
    // The no-link create's MINT is the draft route's own create (#1911, K1-5):
    // its refusal is answered exactly as that route answers it. Also OURS,
    // never Shopee's — so before `isShopeeError` too.
    if (err instanceof RecusaDeRascunhoShopeeError) {
      return NextResponse.json(corpoDaRecusaDeRascunhoShopee(err), { status: err.status });
    }
    if (isShopeeError(err)) return shopeeErrorResponse(err);
    throw err;
  }
}

/** The 409 body of an unconfirmed re-creation, BY NAME against the ONE envelope the web parses. */
function corpoDaRecriacao(err: RecriacaoNaoConfirmadaError) {
  const { resumo } = err;
  const corpo = {
    code: err.code,
    motivo: err.motivo,
    assinatura: resumo.assinatura,
    tiersAntes: resumo.tiersAntes,
    tiersDepois: resumo.tiersDepois,
    pausaDuranteATroca: resumo.pausaDuranteATroca,
    maxQuedaPct: resumo.maxQuedaPct,
    variacoes: resumo.variacoes.map((v) => ({
      produtoId: v.produtoId,
      antes: v.antes,
      depois: v.depois,
      preco: v.preco,
    })),
  } satisfies z.input<typeof respostaRecriarVariacoesShopeeSchema>;
  return { error: err.message, ...corpo };
}

/**
 * The 409 body of a kit create lease refusal (#1912), built BY NAME.
 * `aguardarMs` rides only on `SHOPEE_KIT_CRIACAO_EM_ANDAMENTO` — ABSENT is "not
 * applicable", never a `0` wait.
 */
function corpoDoConflitoDeCriacaoDeKit(err: ConflitoDeCriacaoDeKitShopeeError): {
  error: string;
  code: string;
  aguardarMs?: number;
} {
  return {
    error: err.message,
    code: err.code,
    ...(err.aguardarMs === null ? {} : { aguardarMs: err.aguardarMs }),
  };
}

/**
 * The 409 body of a draft's lock refusal (#1911), built BY NAME. `aguardarMs`
 * and `vinculos` ride only when the refusal carries them — an ABSENT key is
 * "not applicable", which the web reads differently from a `0` wait.
 */
function corpoDoConflito(err: ConflitoDeRascunhoShopeeError): {
  error: string;
  code: string;
  linkDocId: string;
  aguardarMs?: number;
  vinculos?: { linkDocId: string; itemId: number | null; rascunho: boolean }[];
} {
  return {
    error: err.message,
    code: err.code,
    linkDocId: err.linkDocId,
    ...(err.aguardarMs === null ? {} : { aguardarMs: err.aguardarMs }),
    ...(err.vinculos === null
      ? {}
      : {
          vinculos: err.vinculos.map((v) => ({
            linkDocId: v.linkDocId,
            itemId: v.itemId,
            rascunho: v.rascunho,
          })),
        }),
  };
}
