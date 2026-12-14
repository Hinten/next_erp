/**
 * The ONE write of a seller's authorization (`gravarAutorizacao.ts`), offline
 * against the fake db: the guard's commit point, the full credential set, the
 * undo, the avisos and the cache — and that BOTH flows (the OAuth callback and
 * the self-authorization) end in it, with no second copy of any step.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';

import {
  avisarReautorizacao,
  avisarReconexaoPendente,
  avisarSegredoLwaRecusado,
  chaveReautorizacao,
  chaveReconexao,
  chaveSegredoRecusado,
} from '../avisos/avisos';
import { lerContaEmCache } from '../core/contaCache';
import { fingerprintDoRefreshToken } from '../core/refCredencial';
import { FakeDb, asDb, grpc, increment } from '../testing/fakeDb';
import {
  ACCESS_TOKEN_B,
  AGORA_MS,
  DIA_MS,
  REFRESH_TOKEN_B,
  SEGREDOS,
  SPID_A,
  SPID_B,
  caminhoAviso,
  caminhoConta,
  caminhoCredencial,
  loggerEspiao,
  refDe,
  seedConta,
  seedCredencial,
  textoDe,
} from '../testing/fixtures';
import {
  type AutorizacaoAmazon,
  type OrigemAutorizacaoAmazon,
  consentimentoDaAutorizacao,
  gravarAutorizacaoAmazon,
} from './gravarAutorizacao';

const ID = 'conta-1';
const OUTRA = 'conta-2';
const CONTA = caminhoConta(ID);
const CRED = caminhoCredencial(ID);

let db: FakeDb;

beforeEach(() => {
  __resetAllReadCaches();
  db = new FakeDb();
});

const AUTORIZACAO: AutorizacaoAmazon = {
  sellingPartnerId: SPID_A,
  refreshToken: REFRESH_TOKEN_B,
  accessToken: ACCESS_TOKEN_B,
  obtidoEmMs: AGORA_MS,
  expiraEmS: 3600,
};

function gravar(origem: OrigemAutorizacaoAmazon = 'autorizacao-manual', a = AUTORIZACAO) {
  const log = loggerEspiao();
  const promessa = gravarAutorizacaoAmazon(asDb(db), ID, a, {
    agora: () => AGORA_MS,
    logger: log.logger,
    origem,
  });
  return { promessa, linhas: log.linhas };
}

describe('consentimentoDaAutorizacao', () => {
  it('builds the five fields from the grant: expiry, the 365-day clock and THIS grant ref', () => {
    expect(consentimentoDaAutorizacao(AUTORIZACAO)).toEqual({
      access_token: ACCESS_TOKEN_B,
      refresh_token: REFRESH_TOKEN_B,
      expirationDate: AGORA_MS + 3_600_000,
      autorizadoEmMs: AGORA_MS,
      acessoRef: refDe(REFRESH_TOKEN_B, AGORA_MS),
    });
  });
});

describe('the write', () => {
  it('a conta with no seller → the seller written FIRST, then the full credential', async () => {
    seedConta(db, ID);
    const { promessa } = gravar();
    expect(await promessa).toEqual({ tipo: 'gravada', vinculo: 'gravado' });
    expect(db.ler(CONTA)?.selling_partner_id).toBe(SPID_A);
    expect(db.ler(CRED)).toEqual({
      ...consentimentoDaAutorizacao(AUTORIZACAO),
      reconexaoPendente: null,
    });
    const ordem = db.escritas.map((e) => e.caminho).filter((c) => c === CONTA || c === CRED);
    expect(ordem).toEqual([CONTA, CRED]);
    expect(db.escritasEm(CRED).map((e) => e.verbo)).toEqual(['set']);
  });

  it('the SAME seller already on the conta → no conta write, the credential replaced whole (park cleared)', async () => {
    seedConta(db, ID, { selling_partner_id: SPID_A });
    seedCredencial(db, ID, {
      reconexaoPendente: {
        desdeMs: AGORA_MS - DIA_MS,
        status: 400,
        codigoLwa: 'invalid_grant',
        refCredencial: 'r',
      },
    });
    expect(await gravar().promessa).toEqual({ tipo: 'gravada', vinculo: 'mesmo-vendedor' });
    expect(db.escritasEm(CONTA)).toHaveLength(0);
    expect(db.ler(CRED)).toMatchObject({ refresh_token: REFRESH_TOKEN_B, reconexaoPendente: null });
  });

  it('invalidates this process cached conta, so the next context load sees the seller', async () => {
    seedConta(db, ID);
    expect(await lerContaEmCache(asDb(db), ID)).toMatchObject({ selling_partner_id: null });
    await gravar().promessa;
    expect(await lerContaEmCache(asDb(db), ID)).toMatchObject({ selling_partner_id: SPID_A });
  });
});

describe('the guard at its commit point — a refusal writes NOTHING', () => {
  it('another seller on the conta → vendedor-diferente, one WARNING with the decision only', async () => {
    seedConta(db, ID, { selling_partner_id: SPID_B });
    const { promessa, linhas } = gravar();
    expect(await promessa).toEqual({ tipo: 'vinculo-recusado', decisao: 'vendedor-diferente' });
    expect(db.escritas).toHaveLength(0);
    expect(linhas).toEqual([
      {
        nivel: 'warn',
        mensagem: '[amazon/autorizacao-manual] vínculo de vendedor recusado na gravação',
        meta: { integracaoId: ID, decisao: 'vendedor-diferente' },
      },
    ]);
  });

  it('near-miss: the same id in another CASE is a different seller (exact compare)', async () => {
    seedConta(db, ID, { selling_partner_id: SPID_A.toLowerCase() });
    expect(await gravar().promessa).toEqual({
      tipo: 'vinculo-recusado',
      decisao: 'vendedor-diferente',
    });
  });

  it('another ACTIVE Amazon conta holds the seller → vendedor-em-outra-conta', async () => {
    seedConta(db, ID);
    seedConta(db, OUTRA, { selling_partner_id: SPID_A });
    expect(await gravar().promessa).toEqual({
      tipo: 'vinculo-recusado',
      decisao: 'vendedor-em-outra-conta',
    });
    expect(db.escritas).toHaveLength(0);
  });

  it('no Amazon conta → conta-ausente', async () => {
    seedConta(db, ID, { tipo: INTEGRACAO_TIPO.shopee });
    expect(await gravar().promessa).toEqual({ tipo: 'vinculo-recusado', decisao: 'conta-ausente' });
    expect(db.ler(CRED)).toBeUndefined();
  });

  it('3 lost preconditions on the seller write → conflito, no credential', async () => {
    seedConta(db, ID);
    let restantes = 3;
    const editar = (): void => {
      restantes -= 1;
      seedConta(db, ID, { nome: `Edição ${String(restantes)}` });
      if (restantes > 0) db.antesDaProximaEscrita(CONTA, editar);
    };
    db.antesDaProximaEscrita(CONTA, editar);
    expect(await gravar().promessa).toEqual({ tipo: 'vinculo-recusado', decisao: 'conflito' });
    expect(db.ler(CRED)).toBeUndefined();
  });

  it('the log prefix names the flow: the callback keeps its own', async () => {
    seedConta(db, ID, { selling_partner_id: SPID_B });
    const { promessa, linhas } = gravar('oauth-callback');
    await promessa;
    expect(linhas[0]?.mensagem).toBe(
      '[amazon/oauth-callback] vínculo de vendedor recusado na gravação',
    );
  });
});

describe('the undo', () => {
  it('the conta deleted while the credential lands → the credential REMOVED, conta-removida', async () => {
    seedConta(db, ID);
    db.antesDaProximaEscrita(CRED, () => {
      db.apagar(CONTA);
    });
    const { promessa, linhas } = gravar();
    expect(await promessa).toEqual({ tipo: 'conta-removida' });
    expect(db.ler(CRED)).toBeUndefined();
    expect(db.escritasEm(CRED).map((e) => e.verbo)).toEqual(['set', 'delete']);
    expect(linhas.at(-1)?.mensagem).toBe(
      '[amazon/autorizacao-manual] conta removida durante a conexão; credencial desfeita',
    );
  });
});

describe('avisos — best effort', () => {
  it('resolves the reconexão (clocked by the credential write), the reauthorization and the secret refusal', async () => {
    seedConta(db, ID, { nome: 'Conta Um' });
    await avisarReconexaoPendente(
      asDb(db),
      {
        integracaoId: ID,
        lojaNome: 'Conta Um',
        status: 400,
        codigoLwa: 'invalid_grant',
        relogioUs: 1,
      },
      { increment, nowMs: AGORA_MS },
    );
    await avisarReautorizacao(
      asDb(db),
      { integracaoId: ID, lojaNome: 'Conta Um', autorizadoEmMs: AGORA_MS - 360 * DIA_MS },
      { increment, nowMs: AGORA_MS },
    );
    await avisarSegredoLwaRecusado(
      asDb(db),
      { codigoLwa: 'invalid_client' },
      { increment, nowMs: AGORA_MS },
    );

    expect(await gravar().promessa).toEqual({ tipo: 'gravada', vinculo: 'gravado' });
    const credEscrita = db.escritasEm(CRED)[0];
    const reconexao = db.ler(caminhoAviso(chaveReconexao(ID)));
    expect(reconexao?.resolucaoMotivo).toBe('consentimento');
    expect(reconexao?.relogioEvento).toBe(
      (credEscrita?.writeTime.seconds ?? 0) * 1_000_000 +
        Math.floor((credEscrita?.writeTime.nanoseconds ?? 0) / 1000),
    );
    expect(db.ler(caminhoAviso(chaveReautorizacao(ID)))?.resolucaoMotivo).toBe('consentimento');
    expect(db.ler(caminhoAviso(chaveSegredoRecusado()))?.resolucaoMotivo).toBe('troca-aceita');
  });

  it('a TRANSIENT failure is logged (step and code) and the write still counts', async () => {
    seedConta(db, ID);
    db.falharLeitura(caminhoAviso(chaveReconexao(ID)), grpc(14, 'UNAVAILABLE'));
    const { promessa, linhas } = gravar();
    expect(await promessa).toEqual({ tipo: 'gravada', vinculo: 'gravado' });
    expect(linhas.some((l) => l.meta?.passo === 'reconexao' && l.meta.code === 14)).toBe(true);
  });

  it('a NON-transient failure rethrows (loud)', async () => {
    seedConta(db, ID);
    db.falharLeitura(caminhoAviso(chaveReconexao(ID)), grpc(7, 'PERMISSION_DENIED'));
    await expect(gravar().promessa).rejects.toMatchObject({ code: 7 });
  });
});

describe('hygiene', () => {
  it('no token, seller id, ref or fingerprint in any line or result, across every outcome', async () => {
    const linhas: unknown[] = [];
    const resultados: unknown[] = [];
    const cenarios: (() => void)[] = [
      () => seedConta(db, ID),
      () => seedConta(db, ID, { selling_partner_id: SPID_B }),
      () => {
        seedConta(db, ID);
        seedConta(db, OUTRA, { selling_partner_id: SPID_A });
      },
      () => {
        seedConta(db, ID);
        db.antesDaProximaEscrita(CRED, () => {
          db.apagar(CONTA);
        });
      },
    ];
    for (const preparar of cenarios) {
      db = new FakeDb();
      __resetAllReadCaches();
      preparar();
      const { promessa, linhas: l } = gravar();
      resultados.push(await promessa);
      linhas.push(...l);
    }
    const texto = textoDe([linhas, resultados]);
    for (const p of [
      ...SEGREDOS,
      SPID_A,
      SPID_B,
      refDe(REFRESH_TOKEN_B, AGORA_MS),
      fingerprintDoRefreshToken(REFRESH_TOKEN_B),
    ]) {
      expect(texto, p).not.toContain(p);
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                       ONE writer, used by both flows                       */
/* -------------------------------------------------------------------------- */

const RAIZ_LIB = fileURLToPath(new URL('..', import.meta.url));

function arquivosDeProducao(dir: string): string[] {
  const saida: string[] = [];
  for (const nome of readdirSync(dir)) {
    const caminho = join(dir, nome);
    if (statSync(caminho).isDirectory()) {
      if (nome !== 'testing' && nome !== 'fixtures') saida.push(...arquivosDeProducao(caminho));
    } else if (nome.endsWith('.ts') && !nome.endsWith('.test.ts')) {
      saida.push(caminho);
    }
  }
  return saida;
}

function quemChama(simbolo: string): string[] {
  const chamada = new RegExp(`\\b${simbolo}\\(`);
  return arquivosDeProducao(RAIZ_LIB)
    .filter((f) => chamada.test(readFileSync(f, 'utf8')))
    .map((f) => relative(RAIZ_LIB, f).replaceAll('\\', '/'))
    .sort();
}

describe('one writer, two callers', () => {
  it('gravarAutorizacaoAmazon is called by EXACTLY the OAuth callback and the self-authorization', () => {
    expect(quemChama('gravarAutorizacaoAmazon')).toEqual([
      'conta/autorizacaoManual.ts',
      'conta/conectar.ts',
      'conta/gravarAutorizacao.ts',
    ]);
  });

  it('a consent and a seller binding are written ONLY through it (no second copy of a step)', () => {
    expect(quemChama('salvarConsentimento')).toEqual([
      'conta/gravarAutorizacao.ts',
      'core/credentialStore.ts',
    ]);
    expect(quemChama('gravarVendedor')).toEqual([
      'conta/gravarAutorizacao.ts',
      'conta/vinculoVendedor.ts',
    ]);
  });
});
