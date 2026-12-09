/**
 * The pure decisions of the product type definitions service (master plan step 10): how old a
 * stored schema is, what a failure means, and Amazon's property groups as an ordered list.
 *
 * PURE: no Firestore, no clock (the caller passes `agora`), no network, no logger.
 *
 * ## The age of a stored copy
 *
 * `idade = agora - verificadoEmMs`, where `verificadoEmMs` is the clock BEFORE the definition
 * request that last confirmed the copy's checksum.
 *
 * | idade | estado | the service |
 * | --- | --- | --- |
 * | `0 <= idade < 24 h` | `fresca` | answers it, with no context and no call |
 * | `24 h <= idade <= 30 days` | `velha` | asks Amazon; answers it (`desatualizada`) only when Amazon cannot be asked |
 * | over 30 days | `vencida` | asks Amazon; never answers it |
 * | negative (a stamp in the future) | `vencida` | the same |
 *
 * A stamp in the future is neither fresh nor old enough to serve. Its age cannot be read, and
 * reading it as fresh would let one clock that ran ahead keep a copy unchecked for as long as
 * it ran ahead. So the next request asks Amazon, and its confirmation writes a true stamp.
 *
 * ## What a failure means
 *
 * {@link classificarFalhaDefinicao}, most-derived class first (root `CLAUDE.md` rule 6):
 *
 * | Class | Falha |
 * | --- | --- |
 * | `AmazonDocumentoDefinicaoError` (the schema download) | `amazon`, `esquema-<motivo>` |
 * | `AmazonThrottleError` | `amazon`, `limite` |
 * | `AmazonAuthError` | `conta`, `auth-lwa` or `auth-sp-api` (a 403 after the one forced refresh) |
 * | `AmazonNotFoundError` of `getDefinitionsProductType` | `tipo-desconhecido` |
 * | `AmazonHttpError`, 5xx | `amazon`, `transitorio` |
 * | `AmazonHttpError`, any other status (an LWA 404 included) | `amazon-definitiva`, `http` |
 * | `AmazonSchemaError` | `amazon`, `resposta-ilegivel` |
 * | `AmazonNetworkError` (a deadline included) | `amazon`, `transitorio` |
 * | `ChamadasAmazonDesligadasError` | `chamadas-desligadas` |
 * | `ContaAmazonInativaError` | `conta`, `conta-inativa` |
 * | the conta absent, not connected or parked, or no usable credential | `conta`, `conta-indisponivel` |
 * | anything else | `relancar` |
 *
 * The download error comes FIRST, and this ladder is the service's own: the shared read
 * ladder (`pedidos/falhaLeituraAmazon.ts`) does not know that class and would rethrow it.
 *
 * Only `amazon` and `chamadas-desligadas` may be answered with an older copy: they say
 * nothing about the product type or the conta, and they heal alone or when the switch is set.
 * Every schema download error is `amazon`, the deterministic ones included: the definition
 * request itself was answered, so the type and the conta are fine, and a copy Amazon served
 * within 30 days is still a schema of this type. `tipo-desconhecido` and `conta` never are:
 * a person must see them. `amazon-definitiva` is not either: another refusal of a valid
 * request does not heal alone.
 */
import {
  AmazonAuthError,
  AmazonDocumentoDefinicaoError,
  AmazonHttpError,
  AmazonNetworkError,
  AmazonNotFoundError,
  AmazonSchemaError,
  AmazonThrottleError,
  type GrupoPropriedadesAmazon,
  OPERACAO_LER_DEFINICAO_PRODUTO,
} from '@delfrance/integrations-amazon-sp-api';
import {
  type GrupoDefinicaoAmazon,
  MOTIVO_ERRO_DEFINICAO_AMAZON as MOTIVO,
  type MotivoErroDefinicaoAmazon,
} from '@delfrance/schemas';

import {
  ChamadasAmazonDesligadasError,
  ContaAmazonInativaError,
  ContaAmazonNaoConectadaError,
  ContaAmazonNaoEncontradaError,
  ContaAmazonParadaError,
  CredencialAmazonAusenteError,
  CredencialAmazonInvalidaError,
} from '../core/erros';

const HORA_MS = 60 * 60 * 1000;

/** Below this age a stored copy is answered with no call. */
export const FRESCOR_DEFINICAO_MS = 24 * HORA_MS;

/** Up to this age a stored copy may answer when Amazon cannot be asked. */
export const LIMITE_DEFINICAO_VELHA_MS = 30 * 24 * HORA_MS;

/** How old a stored copy is (module header). */
export const ESTADO_COPIA_DEFINICAO = {
  fresca: 'fresca',
  velha: 'velha',
  vencida: 'vencida',
} as const satisfies Record<string, string>;
export type EstadoCopiaDefinicao =
  (typeof ESTADO_COPIA_DEFINICAO)[keyof typeof ESTADO_COPIA_DEFINICAO];

/** The age class of a copy confirmed at `verificadoEmMs`, read at `agora` (module header). */
export function estadoDaCopiaDefinicao(
  verificadoEmMs: number,
  agora: number,
): EstadoCopiaDefinicao {
  const idade = agora - verificadoEmMs;
  if (!Number.isFinite(idade) || idade < 0) return ESTADO_COPIA_DEFINICAO.vencida;
  if (idade < FRESCOR_DEFINICAO_MS) return ESTADO_COPIA_DEFINICAO.fresca;
  if (idade <= LIMITE_DEFINICAO_VELHA_MS) return ESTADO_COPIA_DEFINICAO.velha;
  return ESTADO_COPIA_DEFINICAO.vencida;
}

/** What a failure means for the answer (module header). */
export type FalhaDefinicao =
  | { readonly tipo: 'amazon'; readonly motivo: MotivoErroDefinicaoAmazon }
  | { readonly tipo: 'amazon-definitiva'; readonly motivo: MotivoErroDefinicaoAmazon }
  | { readonly tipo: 'conta'; readonly motivo: MotivoErroDefinicaoAmazon }
  | { readonly tipo: 'tipo-desconhecido' }
  | { readonly tipo: 'chamadas-desligadas' }
  | { readonly tipo: 'relancar' };

/** `esquema-<motivo>` of a download error, one to one. */
const MOTIVO_DO_DOWNLOAD: Readonly<
  Record<AmazonDocumentoDefinicaoError['motivo'], MotivoErroDefinicaoAmazon>
> = {
  'url-invalida': MOTIVO.esquemaUrlInvalida,
  expirado: MOTIVO.esquemaExpirado,
  http: MOTIVO.esquemaHttp,
  'grande-demais': MOTIVO.esquemaGrandeDemais,
  rede: MOTIVO.esquemaRede,
  prazo: MOTIVO.esquemaPrazo,
  'json-invalido': MOTIVO.esquemaJsonInvalido,
};

const amazon = (motivo: MotivoErroDefinicaoAmazon): FalhaDefinicao => ({ tipo: 'amazon', motivo });
const conta = (motivo: MotivoErroDefinicaoAmazon): FalhaDefinicao => ({ tipo: 'conta', motivo });

/** The service's class ladder (module header). */
export function classificarFalhaDefinicao(err: unknown): FalhaDefinicao {
  if (err instanceof AmazonDocumentoDefinicaoError) return amazon(MOTIVO_DO_DOWNLOAD[err.motivo]);
  if (err instanceof AmazonThrottleError) return amazon(MOTIVO.limite);
  if (err instanceof AmazonAuthError) {
    return conta(err.destino === 'lwa' ? MOTIVO.authLwa : MOTIVO.authSpApi);
  }
  if (err instanceof AmazonNotFoundError && err.operacao === OPERACAO_LER_DEFINICAO_PRODUTO) {
    return { tipo: 'tipo-desconhecido' };
  }
  if (err instanceof AmazonHttpError) {
    return err.transitorio
      ? amazon(MOTIVO.transitorio)
      : { tipo: 'amazon-definitiva', motivo: MOTIVO.http };
  }
  if (err instanceof AmazonSchemaError) return amazon(MOTIVO.respostaIlegivel);
  if (err instanceof AmazonNetworkError) return amazon(MOTIVO.transitorio);
  if (err instanceof ChamadasAmazonDesligadasError) return { tipo: 'chamadas-desligadas' };
  if (err instanceof ContaAmazonInativaError) return conta(MOTIVO.contaInativa);
  if (
    err instanceof ContaAmazonNaoEncontradaError ||
    err instanceof ContaAmazonNaoConectadaError ||
    err instanceof ContaAmazonParadaError ||
    err instanceof CredencialAmazonAusenteError ||
    err instanceof CredencialAmazonInvalidaError
  ) {
    return conta(MOTIVO.contaIndisponivel);
  }
  return { tipo: 'relancar' };
}

/** Amazon's property groups as an ARRAY, in the answer's order. */
export function gruposDaDefinicao(
  grupos: Readonly<Record<string, GrupoPropriedadesAmazon>>,
): GrupoDefinicaoAmazon[] {
  return Object.entries(grupos).map(([id, g]) => ({
    id,
    titulo: g.title,
    descricao: g.description,
    atributos: [...g.propertyNames],
  }));
}

/**
 * Whether two group lists are the same, key order included: both are built by
 * {@link gruposDaDefinicao} or read back from its JSON, so equal content is equal text. A
 * difference only costs one rewrite of the stored copy.
 */
export function mesmosGrupos(
  a: readonly GrupoDefinicaoAmazon[],
  b: readonly GrupoDefinicaoAmazon[],
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
