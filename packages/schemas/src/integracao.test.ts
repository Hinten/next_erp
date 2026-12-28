import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { credenciaisLojaIntegradaMeta } from './credenciaisLojaIntegrada';
import {
  brandShopeeMeta,
  brandShopeeSchema,
  credenciaisIntegracaoMeta,
  credenciaisIntegracaoSchema,
  credenciaisWhatsappMeta,
  credenciaisWhatsappSchema,
  decodeHorarioMs,
  encodeHorarioMs,
  integracaoMeta,
  integracaoSchema,
  refMatchesIntegracao,
  MODO_ENVIO_MERCADO_LIVRE,
  MODO_ENVIO_MERCADO_LIVRE_LABELS,
  modoEnvioMercadoLivreSchema,
  periodoWhatsappSchema,
  token6hMeta,
  token6hSchema,
  tokenDuravelMeta,
  tokenDuravelSchema,
  USUARIO_TESTE_ROLE,
  usuarioTesteMercadoLivreMeta,
  usuarioTesteMercadoLivreSchema,
  usuarioTesteRoleSchema,
} from './integracao';
import * as barrel from './index';
import { ALL_DOMAINS } from './registry';

describe('refMatchesIntegracao', () => {
  it('preserves canonical, bare and legacy suffix matching', () => {
    for (const ref of [
      'integracao/account-1',
      'documents/integracao/account-1',
      'unrelated/root/integracao/account-1',
    ]) {
      expect(refMatchesIntegracao(ref, 'account-1'), ref).toBe(true);
    }
  });

  it('keeps different IDs, case, whitespace and missing values distinct', () => {
    for (const ref of [
      null,
      undefined,
      42,
      {},
      '',
      '/',
      'integracao/account-10',
      'integracao/ACCOUNT-1',
      'integracao/account-1 ',
      'integracao/account-1/child',
      'other/account-1',
    ]) {
      expect(refMatchesIntegracao(ref, 'account-1'), String(ref)).toBe(false);
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                          CredenciaisIntegracao                             */
/* -------------------------------------------------------------------------- */

describe('credenciaisIntegracaoSchema', () => {
  it('parses an OAuth credential doc', () => {
    const doc = {
      access_token: 'jwt.abc.def',
      refresh_token: 'r-123',
      expirationDate: 1718003600000,
    };
    expect(credenciaisIntegracaoSchema.parse(doc)).toMatchObject(doc);
  });

  it('preserves channel-specific OAuth extras via passthrough', () => {
    // Fields each channel returns on top of the uniform core — never modeled
    // explicitly, carried verbatim (Mercado Livre token_type/scope/user_id,
    // Amazon revoked, Magalu created_at, Shopee isRefreshing).
    const parsed = credenciaisIntegracaoSchema.parse({
      access_token: 'a',
      refresh_token: 'r',
      expirationDate: 1718003600000,
      token_type: 'Bearer',
      scope: 'read write',
      user_id: 123456,
      revoked: false,
      created_at: 1718000000000,
      isRefreshing: false,
    }) as Record<string, unknown>;
    expect(parsed.token_type).toBe('Bearer');
    expect(parsed.scope).toBe('read write');
    expect(parsed.user_id).toBe(123456);
    expect(parsed.revoked).toBe(false);
    expect(parsed.created_at).toBe(1718000000000);
    expect(parsed.isRefreshing).toBe(false);
  });

  it('requires access_token and refresh_token (non-empty)', () => {
    expect(
      credenciaisIntegracaoSchema.safeParse({ refresh_token: 'r', expirationDate: 1 }).success,
    ).toBe(false);
    expect(
      credenciaisIntegracaoSchema.safeParse({ access_token: 'a', expirationDate: 1 }).success,
    ).toBe(false);
    expect(
      credenciaisIntegracaoSchema.safeParse({
        access_token: '',
        refresh_token: 'r',
        expirationDate: 1,
      }).success,
    ).toBe(false);
  });

  it('requires a parseable expirationDate', () => {
    expect(
      credenciaisIntegracaoSchema.safeParse({ access_token: 'a', refresh_token: 'r' }).success,
    ).toBe(false);
    expect(
      credenciaisIntegracaoSchema.safeParse({
        access_token: 'a',
        refresh_token: 'r',
        expirationDate: 'not-a-date',
      }).success,
    ).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                    integracaoSchema — per-channel account fields           */
/* -------------------------------------------------------------------------- */

describe('integracaoSchema per-channel fields', () => {
  const base = { nome: 'Conta teste' };

  it('parses Shopee shop_id and main_account_id', () => {
    const doc = { ...base, shop_id: 123456, main_account_id: 789 };
    const parsed = integracaoSchema.parse(doc);
    expect(parsed.shop_id).toBe(123456);
    expect(parsed.main_account_id).toBe(789);
  });

  it('defaults shop_id/main_account_id to null when absent', () => {
    const parsed = integracaoSchema.parse(base);
    expect(parsed.shop_id).toBeNull();
    expect(parsed.main_account_id).toBeNull();
  });

  it('parses Shopee tabelasAtacado wholesale tiers', () => {
    const doc = {
      ...base,
      tabelasAtacado: [
        {
          listaDePrecoAtacadoOuterRef: 'documents/listaDePrecos/lp1',
          min_count: 10,
          max_count: 49,
        },
        {
          listaDePrecoAtacadoOuterRef: 'documents/listaDePrecos/lp2',
          min_count: 50,
          max_count: 999,
        },
      ],
    };
    const parsed = integracaoSchema.parse(doc);
    expect(parsed.tabelasAtacado).toHaveLength(2);
    expect(parsed.tabelasAtacado?.[0]).toEqual({
      listaDePrecoAtacadoOuterRef: 'documents/listaDePrecos/lp1',
      min_count: 10,
      max_count: 49,
    });
  });

  it('rejects a tabelasAtacado entry with an invalid inner object', () => {
    expect(
      integracaoSchema.safeParse({
        ...base,
        tabelasAtacado: [
          { listaDePrecoAtacadoOuterRef: 'not-a-ref', min_count: 10, max_count: 49 },
        ],
      }).success,
    ).toBe(false);
    expect(
      integracaoSchema.safeParse({
        ...base,
        // min_count must be an int, not a string
        tabelasAtacado: [
          {
            listaDePrecoAtacadoOuterRef: 'documents/listaDePrecos/lp1',
            min_count: '10',
            max_count: 49,
          },
        ],
      }).success,
    ).toBe(false);
  });

  it('parses Amazon selling_partner_id and Magalu tenant_id', () => {
    const doc = { ...base, selling_partner_id: 'A1B2C3D4E5', tenant_id: 'tenant-xyz' };
    const parsed = integracaoSchema.parse(doc);
    expect(parsed.selling_partner_id).toBe('A1B2C3D4E5');
    expect(parsed.tenant_id).toBe('tenant-xyz');
  });

  it('rejects the discontinued Mercado Shops fields on write', () => {
    const doc = {
      ...base,
      tabelaMercadoShopsOuterRef: 'documents/listaDePrecos/ms1',
      tabelaMercadoShopsPromocionalOuterRef: 'documents/listaDePrecos/ms2',
    };
    expect(integracaoSchema.strict().safeParse(doc).success).toBe(false);
  });

  it('parses modalidadeFreteImportacao as a string enum, including null', () => {
    expect(
      integracaoSchema.parse({ ...base, modalidadeFreteImportacao: '0' }).modalidadeFreteImportacao,
    ).toBe('0');
    expect(
      integracaoSchema.parse({ ...base, modalidadeFreteImportacao: '4' }).modalidadeFreteImportacao,
    ).toBe('4');
    expect(
      integracaoSchema.parse({ ...base, modalidadeFreteImportacao: '9' }).modalidadeFreteImportacao,
    ).toBe('9');
    expect(
      integracaoSchema.parse({ ...base, modalidadeFreteImportacao: null })
        .modalidadeFreteImportacao,
    ).toBeNull();
    expect(integracaoSchema.parse(base).modalidadeFreteImportacao).toBeNull();
  });

  it('rejects a numeric modalidadeFreteImportacao (legacy serializes it as a string)', () => {
    expect(integracaoSchema.safeParse({ ...base, modalidadeFreteImportacao: 3 }).success).toBe(
      false,
    );
  });

  it('parses modoEnvioMercadoLivre, defaulting to null', () => {
    for (const modo of ['me2', 'me1', 'not_specified'] as const) {
      expect(
        integracaoSchema.parse({ ...base, modoEnvioMercadoLivre: modo }).modoEnvioMercadoLivre,
      ).toBe(modo);
    }
    expect(
      integracaoSchema.parse({ ...base, modoEnvioMercadoLivre: null }).modoEnvioMercadoLivre,
    ).toBeNull();
    // ⚠️ The default is what keeps this field inert for every conta nobody has
    // configured: null means publish sends no `shipping` node at all, exactly
    // as it did before the field existed.
    expect(integracaoSchema.parse(base).modoEnvioMercadoLivre).toBeNull();
  });

  it('rejects a modoEnvioMercadoLivre outside the enum', () => {
    // `custom` is a REAL ML mode we deliberately do not offer — it needs a
    // `costs[]` table nothing here models, and publishing it bare would ship a
    // listing with an empty cost table. Pinned so re-adding it is a decision.
    expect(integracaoSchema.safeParse({ ...base, modoEnvioMercadoLivre: 'custom' }).success).toBe(
      false,
    );
    expect(integracaoSchema.safeParse({ ...base, modoEnvioMercadoLivre: 'me3' }).success).toBe(
      false,
    );
  });

  it('MODO_ENVIO_MERCADO_LIVRE names every member of the enum, and only those', () => {
    // ⚠️ Compares against a LITERAL list, not against the enum's own options —
    // iterating the thing under test would still pass if a member were deleted
    // from both sides at once.
    expect([...modoEnvioMercadoLivreSchema.options].sort()).toEqual([
      'me1',
      'me2',
      'not_specified',
    ]);
    expect(Object.values(MODO_ENVIO_MERCADO_LIVRE).sort()).toEqual(['me1', 'me2', 'not_specified']);
    // Every member carries a label, or the ObjectView Select renders raw keys.
    for (const modo of modoEnvioMercadoLivreSchema.options) {
      expect(MODO_ENVIO_MERCADO_LIVRE_LABELS[modo]).toBeTruthy();
    }
  });

  it('rejects token_id from the client-readable integração document', () => {
    const doc = {
      ...base,
      tipo: 3,
      token_id: 'li-static-api-key-abc123',
    };
    expect(integracaoSchema.strict().safeParse(doc).success).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                    integracaoSchema — WhatsApp flat fields                 */
/* -------------------------------------------------------------------------- */

describe('integracaoSchema WhatsApp fields', () => {
  const base = { nome: 'Conta teste' };

  it('parses a marketplace doc with no WhatsApp fields (all default to null)', () => {
    const parsed = integracaoSchema.parse(base);
    expect(parsed.wa_id).toBeNull();
    expect(parsed.waba_id).toBeNull();
    expect(parsed.phoneNumberId).toBeNull();
    expect(parsed.numero).toBeNull();
    expect(parsed.verificado).toBe(false);
    expect(parsed.mensagem_automatica).toBeNull();
    expect(parsed.mensagem_inatividade).toBeNull();
    expect(parsed.horario_funcionamento).toBeNull();
    expect(parsed.recesso).toBeNull();
  });

  it('carries waba_id (the true WABA id, distinct from wa_id) as a flat field', () => {
    const parsed = integracaoSchema.parse({
      ...base,
      tipo: 6,
      wa_id: '109876543210', // phone_number_id, per the legacy quirk
      waba_id: '208877665544', // the actual WhatsApp Business Account id
    });
    expect(parsed.wa_id).toBe('109876543210');
    expect(parsed.waba_id).toBe('208877665544');
  });

  it('parses a WhatsApp account doc with wa_id carrying the phone_number_id', () => {
    const doc = {
      ...base,
      tipo: 6,
      wa_id: '109876543210',
      phoneNumberId: '109876543210',
      numero: '5511999998888',
      verificado: true,
      mensagem_automatica: 'Obrigado por entrar em contato!',
      mensagem_inatividade: 'Estamos fora do horário de atendimento.',
    };
    const parsed = integracaoSchema.parse(doc);
    expect(parsed.wa_id).toBe('109876543210');
    expect(parsed.phoneNumberId).toBe('109876543210');
    expect(parsed.numero).toBe('5511999998888');
    expect(parsed.verificado).toBe(true);
    expect(parsed.mensagem_automatica).toBe('Obrigado por entrar em contato!');
    expect(parsed.mensagem_inatividade).toBe('Estamos fora do horário de atendimento.');
  });

  it('rejects a mensagem_automatica/mensagem_inatividade over 255 chars', () => {
    expect(
      integracaoSchema.safeParse({ ...base, mensagem_automatica: 'a'.repeat(256) }).success,
    ).toBe(false);
    expect(
      integracaoSchema.safeParse({ ...base, mensagem_inatividade: 'a'.repeat(256) }).success,
    ).toBe(false);
  });

  describe('recesso (WhatsApp holiday notice)', () => {
    const recesso = { inicio: '2026-12-24', fim: '2027-01-04', mensagem: 'Voltamos dia 05/01.' };
    const aceita = (over: Record<string, unknown>) =>
      integracaoSchema.safeParse({ ...base, recesso: { ...recesso, ...over } }).success;

    it('accepts a period across the year end, a single day, and a 255-character text', () => {
      expect(integracaoSchema.parse({ ...base, recesso }).recesso).toEqual(recesso);
      expect(aceita({ fim: recesso.inicio })).toBe(true);
      expect(aceita({ mensagem: 'a'.repeat(255) })).toBe(true);
    });

    it.each([
      ['a last day before the first', { fim: '2026-12-23' }],
      ['a day that does not exist', { inicio: '2026-02-30' }],
      ['a missing day', { fim: null }],
      ['a blank text', { mensagem: ' \n ' }],
      ['a text over 255 characters', { mensagem: 'a'.repeat(256) }],
    ])('refuses %s', (_caso, over) => {
      expect(aceita(over)).toBe(false);
    });
  });

  it('parses horario_funcionamento with a legacy-shaped Periodo_Whatsapp fixture', () => {
    // Mirrors `_fromJsonListPeriodo` — an array of Periodo_Whatsapp, each a
    // sparse map of weekday -> Horario_Whatsapp (abertura/fechamento ms epoch).
    const doc = {
      ...base,
      horario_funcionamento: [
        {
          segunda: { abertura: 1718000000000, fechamento: 1718028000000 },
          terca: { abertura: 1718000000000, fechamento: 1718028000000 },
          quarta: null,
        },
      ],
    };
    const parsed = integracaoSchema.parse(doc);
    expect(parsed.horario_funcionamento).toHaveLength(1);
    const periodo = parsed.horario_funcionamento?.[0];
    expect(periodo?.segunda).toEqual({ abertura: 1718000000000, fechamento: 1718028000000 });
    expect(periodo?.terca).toEqual({ abertura: 1718000000000, fechamento: 1718028000000 });
    expect(periodo?.quarta).toBeNull();
    expect(periodo?.domingo).toBeUndefined();
  });

  it('periodoWhatsappSchema exposes all 7 weekday keys, each nullish', () => {
    expect(periodoWhatsappSchema.parse({})).toEqual({});
    const full = periodoWhatsappSchema.parse({
      domingo: { abertura: 1, fechamento: 2 },
      segunda: null,
      terca: null,
      quarta: null,
      quinta: null,
      sexta: null,
      sabado: { abertura: 3, fechamento: 4 },
    });
    expect(full.domingo).toEqual({ abertura: 1, fechamento: 2 });
    expect(full.sabado).toEqual({ abertura: 3, fechamento: 4 });
    expect(full.segunda).toBeNull();
  });

  it('rejects unknown properties in periods and hour entries', () => {
    expect(periodoWhatsappSchema.safeParse({ feriado: null }).success).toBe(false);
    expect(
      periodoWhatsappSchema.safeParse({
        segunda: { abertura: 1, fechamento: 2, timezone: 'America/Sao_Paulo' },
      }).success,
    ).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*          Horario_Whatsapp abertura/fechamento wire codec (golden)          */
/* -------------------------------------------------------------------------- */

describe('encodeHorarioMs / decodeHorarioMs', () => {
  // Round-trip is timezone-INDEPENDENT: encode then decode always yields the
  // same wall clock, whatever the runner's local zone (local → local, the
  // legacy UI contract). See the codec doc comment in `integracao.ts`.
  it('round-trips every wall-clock time back to itself (decode(encode(h,m)) === {h,m})', () => {
    for (const [hour, minute] of [
      [0, 0],
      [8, 0],
      [9, 5],
      [12, 30],
      [18, 30],
      [23, 59],
    ] as const) {
      expect(decodeHorarioMs(encodeHorarioMs(hour, minute))).toEqual({ hour, minute });
    }
  });

  describe('against a hand-computed legacy value (pinned to UTC)', () => {
    // Under a UTC clock the legacy anchor `DateTime(0,1,1,h,m)` collapses to
    // year0-Jan1 with no timezone offset, so we can hand-derive the exact ms and
    // assert byte-compatibility with Dart's `.millisecondsSinceEpoch`.
    //
    //   proleptic-Gregorian days from 0000-01-01 to 1970-01-01
    //     = 1970*365 + leapDays(0..1969)
    //     = 719050 + (493 − 20 + 5) = 719050 + 478 = 719528 days
    //   year0-Jan1 00:00:00 UTC = −719528 * 86_400_000 = −62_167_219_200_000 ms
    const YEAR0_JAN1_UTC_MS = -62_167_219_200_000;
    const HOUR_MS = 60 * 60 * 1000;

    let originalTz: string | undefined;
    beforeAll(() => {
      originalTz = process.env.TZ;
      process.env.TZ = 'UTC';
    });
    afterAll(() => {
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    });

    it('encodes 08:00 to the exact legacy ms Dart would write (year0 + 8h)', () => {
      expect(encodeHorarioMs(8, 0)).toBe(YEAR0_JAN1_UTC_MS + 8 * HOUR_MS);
      expect(encodeHorarioMs(8, 0)).toBe(-62_167_190_400_000);
    });

    it('encodes midnight to the bare year-0 anchor', () => {
      expect(encodeHorarioMs(0, 0)).toBe(YEAR0_JAN1_UTC_MS);
    });

    it('decodes a legacy-written value back to the wall clock it stored', () => {
      // −62_167_190_400_000 is exactly what legacy Dart writes for 08:00 under
      // UTC — decoding it must recover { hour: 8, minute: 0 }.
      expect(decodeHorarioMs(-62_167_190_400_000)).toEqual({ hour: 8, minute: 0 });
    });
  });
});

/* -------------------------------------------------------------------------- */
/*                    CredenciaisWhatsapp (subcollection)                     */
/* -------------------------------------------------------------------------- */

describe('credenciaisWhatsappSchema', () => {
  it('parses a permanent-token doc', () => {
    const doc = {
      permanent_token: 'EAAG...permanent',
      phoneNumberId: '109876543210',
      wa_id: '109876543210',
      createdAt: 1718003600000,
    };
    expect(credenciaisWhatsappSchema.parse(doc)).toMatchObject(doc);
  });

  it('requires a non-empty permanent_token', () => {
    expect(credenciaisWhatsappSchema.safeParse({ phoneNumberId: null, wa_id: null }).success).toBe(
      false,
    );
    expect(
      credenciaisWhatsappSchema.safeParse({
        permanent_token: '',
        phoneNumberId: null,
        wa_id: null,
      }).success,
    ).toBe(false);
  });

  it('defaults phoneNumberId/wa_id/pin/createdAt to null when absent', () => {
    const parsed = credenciaisWhatsappSchema.parse({ permanent_token: 'tok' });
    expect(parsed.phoneNumberId).toBeNull();
    expect(parsed.wa_id).toBeNull();
    expect(parsed.pin).toBeNull();
    expect(parsed.createdAt).toBeNull();
  });

  it('accepts a 6-digit two-step pin and rejects any other shape', () => {
    expect(credenciaisWhatsappSchema.parse({ permanent_token: 'tok', pin: '123456' }).pin).toBe(
      '123456',
    );
    for (const bad of ['12345', '1234567', 'abcdef', '12 45 6', '']) {
      expect(
        credenciaisWhatsappSchema.safeParse({ permanent_token: 'tok', pin: bad }).success,
      ).toBe(false);
    }
  });

  it('rejects unknown secret metadata', () => {
    expect(
      credenciaisWhatsappSchema.safeParse({ permanent_token: 'tok', docId: 'cred-1' }).success,
    ).toBe(false);
  });

  it('targets the credenciaisWhatsapp subcollection path', () => {
    expect(credenciaisWhatsappMeta.collectionPath).toBe(
      'integracao/{integracaoId}/credenciaisWhatsapp',
    );
  });

  it('is admin-only / default-deny: zero perms (mirrors credenciaisIntegracao)', () => {
    expect(credenciaisWhatsappMeta.permissions).toEqual({
      read: 0n,
      write: 0n,
      delete: 0n,
    });
  });

  it('is NOT registered in ALL_DOMAINS (server-only secret store)', () => {
    const paths = ALL_DOMAINS.map((d) => d.meta.collectionPath);
    expect(paths).not.toContain('integracao/{integracaoId}/credenciaisWhatsapp');
  });
});

/* -------------------------------------------------------------------------- */
/*                          BrandShopee (subcollection)                       */
/* -------------------------------------------------------------------------- */

describe('brandShopee', () => {
  it('passes a Shopee brand cache doc through untouched (loose passthrough)', () => {
    const doc = {
      brand_id: 12345,
      original_brand_name: 'Acme',
      display_brand_name: 'Acme Brasil',
    };
    expect(brandShopeeSchema.parse(doc)).toEqual(doc);
  });

  it('targets the brandshopee subcollection path', () => {
    expect(brandShopeeMeta.collectionPath).toBe('integracao/{integracaoId}/brandshopee');
  });

  it('reuses the parent integracao permission bits exactly', () => {
    expect(brandShopeeMeta.permissions).toEqual(integracaoMeta.permissions);
  });

  it('is registered in ALL_DOMAINS', () => {
    const paths = ALL_DOMAINS.map((d) => d.meta.collectionPath);
    expect(paths).toContain('integracao/{integracaoId}/brandshopee');
  });
});

/* -------------------------------------------------------------------------- */
/*                                  Metas                                     */
/* -------------------------------------------------------------------------- */

describe('integracao metas', () => {
  it('integracaoMeta targets integracao and cascades the declared credential subcollections', () => {
    // ⚠️ "Declared", not "every": the Loja Integrada Personal Token store
    // (`credenciaisLojaIntegrada`) is deliberately NOT listed. Nothing at runtime
    // reads `meta.cascade` — the conta delete trigger walks `listCollections()`
    // and reclaims what exists, exactly as it reclaims `brandshopee`, which this
    // list never declared either (`caroGenerico.storage.test.ts` proves the walk
    // deletes an unregistered subcollection). Adding the line would edit
    // `integracao.ts`, which is on the NF-e live lane's path list, so every push
    // would cost a SEFAZ homologação emission for a line nothing reads.
    expect(integracaoMeta.collectionPath).toBe('integracao');
    expect(integracaoMeta.cascade).toEqual([
      { path: 'integracao/{integracaoId}/credenciais', onDelete: 'cascade' },
      { path: 'integracao/{integracaoId}/credenciaisWhatsapp', onDelete: 'cascade' },
      // #821 — holds a live PKCE code_verifier.
      { path: 'integracao/{integracaoId}/oauthState', onDelete: 'cascade' },
      // The Mercado Livre token pair — `tokenDuravel` holds the live credential,
      // so leaving them out would orphan it. The cascade runs server-side and
      // needs no rules block.
      { path: 'integracao/{integracaoId}/token6h', onDelete: 'cascade' },
      { path: 'integracao/{integracaoId}/tokenDuravel', onDelete: 'cascade' },
      // ML test-user store: unrecoverable passwords, freed for hygiene rather
      // than to revoke anything live.
      { path: 'integracao/{integracaoId}/usuariosTeste', onDelete: 'cascade' },
    ]);
  });

  it('makes the account-binding keys server-owned — user_id (#821/T4), selling_partner_id (Amazon) and shop_id (Shopee)', () => {
    // `resolveIntegracaoByUserId` finds an account by `user_id`, Amazon's
    // step-3 routing finds its conta by `selling_partner_id`, and `shop_id`
    // names the Shopee shop a conta is bound to. Their only legitimate writers
    // are the OAuth exchanges, via the Admin SDK.
    expect(integracaoMeta.serverOwnedFields).toEqual(['user_id', 'selling_partner_id', 'shop_id']);
  });

  it('credenciaisIntegracaoMeta targets the subcollection', () => {
    expect(credenciaisIntegracaoMeta.collectionPath).toBe('integracao/{integracaoId}/credenciais');
  });

  it('keeps the integracao parent on its own byte (56–58)', () => {
    expect(integracaoMeta.permissions).toEqual({
      read: 1n << 56n,
      write: 1n << 57n,
      delete: 1n << 58n,
    });
  });

  it('is admin-only / default-deny: zero perms (mirrors certificadoSecreto)', () => {
    // The credential doc holds live refresh tokens. No client domain grants
    // these bits; the domain is left out of ALL_DOMAINS so rules-gen emits no
    // block and Firestore default-denies every client. Only the Admin SDK reaches it.
    expect(credenciaisIntegracaoMeta.permissions).toEqual({
      read: 0n,
      write: 0n,
      delete: 0n,
    });
  });

  it('is NOT registered in ALL_DOMAINS (server-only secret store)', () => {
    const paths = ALL_DOMAINS.map((d) => d.meta.collectionPath);
    expect(paths).not.toContain('integracao/{integracaoId}/credenciais');
  });
});

/* -------------------------------------------------------------------------- */
/*        Token6h / TokenDuravel — Mercado Livre, admin-only stores           */
/* -------------------------------------------------------------------------- */

describe('Mercado Livre token collections', () => {
  it('token6hSchema parses the legacy Flutter wire shape', () => {
    // Flutter parks the raw OAuth AUTHORIZATION CODE in `token`, not an access
    // token (tokenInicial.dart:29-34), and stores `expires_in` as an absolute
    // ms-epoch int (models.g.dart:15) — never a seconds-duration.
    const doc = { token: 'TG-6650abc-123456789', expires_in: 1718003600000 };
    expect(token6hSchema.parse(doc)).toMatchObject(doc);
  });

  it('token6hSchema keeps unknown legacy fields (passthrough)', () => {
    const parsed = token6hSchema.parse({
      token: 'TG-1',
      expires_in: 1718003600000,
      algoDoFlutter: 'x',
    });
    expect(parsed).toMatchObject({ algoDoFlutter: 'x' });
  });

  it('tokenDuravelSchema parses the legacy Flutter wire shape', () => {
    const doc = {
      access_token: 'APP_USR-abc',
      refresh_token: 'TG-refresh',
      token_type: 'bearer',
      scope: 'offline_access read write',
      expires_in: 1718003600000,
      user_id: 123456789,
    };
    // `expired` is written with includeIfNull:false, so it may be absent.
    expect(tokenDuravelSchema.parse(doc)).toMatchObject(doc);
  });

  it.each([
    ['token6h', token6hMeta, 'integracao/{integracaoId}/token6h'],
    ['tokenDuravel', tokenDuravelMeta, 'integracao/{integracaoId}/tokenDuravel'],
  ])('%s is admin-only / default-deny: zero perms, unregistered', (name, meta, path) => {
    // Same posture as `credenciais`: no client domain grants these bits, and
    // the domain is left out of ALL_DOMAINS so rules-gen emits no block and
    // Firestore default-denies every client. Only the Admin SDK reaches it.
    expect(meta.collectionPath).toBe(path);
    expect(meta.permissions).toEqual({ read: 0n, write: 0n, delete: 0n });
    expect(ALL_DOMAINS.map((d) => d.meta.collectionPath)).not.toContain(path);
    // No `{ schema, meta }` pair in the barrel either: `registry.test.ts`
    // would otherwise demand the registration back.
    expect(barrel).not.toHaveProperty(name);
  });

  it('keeps the sibling credential stores deny-all too', () => {
    // `credenciais`, `credenciaisWhatsapp`, `credenciaisLojaIntegrada` and
    // `usuariosTeste` must stay deny-all and unregistered.
    const paths = ALL_DOMAINS.map((d) => d.meta.collectionPath);
    expect(paths).not.toContain('integracao/{integracaoId}/credenciais');
    expect(paths).not.toContain('integracao/{integracaoId}/credenciaisWhatsapp');
    expect(paths).not.toContain('integracao/{integracaoId}/credenciaisLojaIntegrada');
    expect(paths).not.toContain('integracao/{integracaoId}/usuariosTeste');
    expect(credenciaisWhatsappMeta.permissions).toEqual({ read: 0n, write: 0n, delete: 0n });
    expect(credenciaisLojaIntegradaMeta.collectionPath).toBe(
      'integracao/{integracaoId}/credenciaisLojaIntegrada',
    );
    expect(credenciaisLojaIntegradaMeta.permissions).toEqual({
      read: 0n,
      write: 0n,
      delete: 0n,
    });
  });
});

/* -------------------------------------------------------------------------- */
/*             UsuariosTeste — Mercado Livre test-user store                   */
/* -------------------------------------------------------------------------- */

describe('Mercado Livre test-user collection', () => {
  const minted = {
    role: USUARIO_TESTE_ROLE.vendedor,
    id: 120506781,
    nickname: 'TESTUSER1234',
    password: 'qatest328',
    site_id: 'MLB',
  };

  it('parses the shape POST /users/test_user actually returns', () => {
    // The mint response carries exactly id/nickname/password/site_status; the
    // rest is stamped by this repo, so it must parse without them.
    const parsed = usuarioTesteMercadoLivreSchema.parse({ ...minted, site_status: 'active' });
    expect(parsed).toMatchObject({ ...minted, site_status: 'active' });
    expect(parsed.email).toBeNull();
    expect(parsed.createdAt).toBeNull();
    expect(parsed.createdByUserId).toBeNull();
  });

  it('defaults every optional field to null, never undefined', () => {
    // The Firebase SDK rejects `undefined` in a write — a field defaulting to
    // undefined would throw at the one moment an unrecoverable credential is
    // being persisted.
    const parsed = usuarioTesteMercadoLivreSchema.parse(minted);
    for (const key of ['site_status', 'email', 'createdAt', 'createdByUserId'] as const) {
      expect(parsed[key]).toBeNull();
    }
  });

  it('rejects an empty password', () => {
    // A blank password parses as "stored" while being useless, and ML will not
    // reissue it — fail at the write instead.
    expect(() => usuarioTesteMercadoLivreSchema.parse({ ...minted, password: '' })).toThrow();
  });

  it('rejects read-side docId when validating a stored record', () => {
    expect(usuarioTesteMercadoLivreSchema.safeParse({ ...minted, docId: 'seller' }).success).toBe(
      false,
    );
  });

  it('is admin-only / default-deny — it stores a password in the clear', () => {
    expect(usuarioTesteMercadoLivreMeta.collectionPath).toBe(
      'integracao/{integracaoId}/usuariosTeste',
    );
    expect(usuarioTesteMercadoLivreMeta.permissions).toEqual({
      read: 0n,
      write: 0n,
      delete: 0n,
    });
  });

  it('ships the role enum with its companion constant (#699)', () => {
    // `prefer-schema-enum` identifies an enum by its companion constant; without
    // one, a raw 'vendedor' string in app code goes unflagged.
    expect(Object.values(USUARIO_TESTE_ROLE)).toEqual(usuarioTesteRoleSchema.options);
  });
});
