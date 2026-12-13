/**
 * Pure decision for the NF-e numbering copy. No Firestore here: `migrate.ts`
 * does the IO, and `tools/migrations/nfe-config-default.README.md` is the runbook.
 *
 * The legacy app saved each filial's counters in an AUTO-ID document under
 * `filiais/{id}/nfe` and read them back with `documents.first()`. ⚠️ Its Dart
 * accessor is NAMED `nfeconfig`, but the collection it reads and writes is `nfe`
 * (`NFE_CONFIG_COLLECTION` in `.old/packages/nfe_client/lib/src/models.dart`
 * names the filial collection, a wildcard and `nfe`). This script first read
 * `nfeconfig` and found nothing on the real import. The new services read exactly
 * one path, `nfeconfig/default`. So after the import every filial looks
 * unconfigured, although its numbering is right there.
 *
 * It is a MOVE, not a copy (Lucas, 2026-12-13): the legacy document is deleted in
 * the same atomic write that creates `default`, so no one can later read an older
 * number from it by mistake. Its values stay in the run's JSONL log and in the
 * legacy project, which the cutover never changes.
 *
 * ⚠️ **This module never chooses a fiscal number.** It copies the one stored
 * value or it refuses. Two candidates, a field that does not validate, another
 * ambiente, an invoice numbered above the counter: each of those is a person's
 * decision, so each is a verdict that writes nothing.
 */
import { AMBIENTE_NFE, nfeConfigSchema, type NFeConfig } from '@delfrance/schemas';

/** The script's name: the `out/` file prefix and the `migrate:` script suffix. */
export const NOME = 'nfe-config-default';

/**
 * The one doc id the services read. `migrate.test.ts` pins it against
 * `DEFAULT_NFE_CONFIG_DOC_ID` of the NF-e package.
 */
export const DOC_ID = 'default';

/** Where `default` lives: the one collection the new services read. */
export const COLECAO_DEFAULT = 'nfeconfig';

/** Where the legacy app stored its counters (auto-id documents). */
export const COLECAO_LEGADA = 'nfe';

/** The four fields that decide what the next invoice looks like, in print order. */
export const CAMPOS_FISCAIS = ['serie', 'numeracao_atual', 'idLote', 'ambiente'] as const;

type Dados = Record<string, unknown>;

/**
 * One stored numbering document. Only `nfeconfig/default` is the one the services
 * read; every other document, in either collection, is a legacy candidate.
 */
export interface DocLido {
  /** The subcollection under the filial: `COLECAO_DEFAULT` or `COLECAO_LEGADA`. */
  readonly colecao: string;
  readonly id: string;
  readonly dados: Dados;
}

/** What the plan, the cross-check or the write concluded for one filial. */
export const VEREDITO = {
  /** No `default`, exactly one valid produção config: copy it. */
  copiar: 'copiar',
  /** `default` is there and holds the same four values. */
  jaIgual: 'ja-igual',
  /** `default` is there and differs. Normal once the app has issued invoices. */
  divergeDoLegado: 'diverge-do-legado',
  /** `default` is there and no legacy document is left: the move is complete. */
  migrado: 'migrado',
  /** `default` is there, and there are several legacy documents to compare it with. */
  semComparacao: 'sem-comparacao',
  /** `default` is there, but the services would refuse to read it. */
  defaultInvalido: 'default-invalido',
  /** Neither `default` nor a legacy document: this filial has no numbering. */
  semConfig: 'sem-config',
  /** More than one legacy document. Which one counted is a person's call. */
  variosLegados: 'varios-legados',
  /** The one legacy document is missing a field, or holds an invalid one. */
  legadoInvalido: 'legado-invalido',
  /** The one legacy document is not produção. */
  ambienteNaoProducao: 'ambiente-nao-producao',
  /** An invoice of the same série is numbered ABOVE the counter. */
  contadorAtrasado: 'contador-atrasado',
  /** Someone created `default` between the read and the write. */
  criadoPorOutro: 'criado-por-outro',
  /** The legacy document changed or vanished between the read and the write. */
  legadoAlterado: 'legado-alterado',
} as const;
export type Veredito = (typeof VEREDITO)[keyof typeof VEREDITO];

/** The write, or the reason there is none. */
export type Plano =
  | {
      readonly acao: 'copiar';
      readonly veredito: typeof VEREDITO.copiar;
      /** The document the services will read: what the cross-check must test. */
      readonly emVigor: NFeConfig;
      /** Exactly what goes into `nfeconfig/default`. */
      readonly conteudo: Dados;
      /** Stored keys the model does not know, left behind. */
      readonly naoCopiados: readonly string[];
      /** The legacy document copied: deleted in the SAME write that creates `default`. */
      readonly origem: DocLido;
    }
  | {
      /** `default` already holds the same four values: only the legacy copy is left. */
      readonly acao: 'remover-legado';
      readonly veredito: typeof VEREDITO.jaIgual;
      readonly emVigor: NFeConfig;
      readonly origem: DocLido;
    }
  | {
      readonly acao: 'nada';
      readonly veredito: Exclude<Veredito, typeof VEREDITO.copiar>;
      /** The stored `default`, when it is valid: the cross-check still tests it. */
      readonly emVigor: NFeConfig | null;
      /** One line for the person reading the report. */
      readonly detalhe: string;
    };

/** Every problem of a document that does not validate, without its values. */
function problemas(dados: Dados): string | null {
  const lido = nfeConfigSchema.safeParse(dados);
  if (lido.success) return null;
  return lido.error.issues
    .map((i) => `${i.path.join('.') || '(document)'}: ${i.message}`)
    .join('; ');
}

/** `serie=1 numeracao_atual=120 …`, straight from the stored values. */
export function resumo(dados: Dados): string {
  return CAMPOS_FISCAIS.map((c) => `${c}=${JSON.stringify(dados[c]) ?? '(missing)'}`).join(' ');
}

/**
 * The fields to write: the ones the MODEL knows and the document STORES.
 *
 * A key the document lacks is not written, so `nfeConfigSchema`'s own defaults
 * keep deciding it at read time; a key the model lacks (the legacy ODM stored
 * its own `docId`, `createTime` …) is named, never copied.
 */
function conteudoDe(dados: Dados, config: NFeConfig): { conteudo: Dados; naoCopiados: string[] } {
  const conteudo: Dados = {};
  const naoCopiados: string[] = [];
  for (const chave of Object.keys(dados)) {
    if (chave in nfeConfigSchema.shape) conteudo[chave] = config[chave as keyof NFeConfig];
    else naoCopiados.push(chave);
  }
  return { conteudo, naoCopiados: naoCopiados.sort() };
}

/**
 * Decide one filial from every document stored under its `nfeconfig` and its
 * legacy `nfe`. A document other than `nfeconfig/default` is a candidate wherever
 * it sits: a stray one in `nfeconfig` was written by nobody this repo knows, so it
 * makes the choice a person's (`varios-legados`) rather than being ignored.
 */
export function planejar(docs: readonly DocLido[]): Plano {
  const ehDefault = (d: DocLido) => d.colecao === COLECAO_DEFAULT && d.id === DOC_ID;
  const atual = docs.find(ehDefault);
  const legados = docs.filter((d) => !ehDefault(d));
  const legado = legados.length === 1 ? legados[0]! : null;

  if (atual !== undefined) return compararComDefault(atual, legado, legados.length);

  const nada = (veredito: Exclude<Veredito, typeof VEREDITO.copiar>, detalhe: string): Plano => ({
    acao: 'nada',
    veredito,
    emVigor: null,
    detalhe,
  });

  if (legados.length === 0) return nada(VEREDITO.semConfig, 'no numbering document at all');
  if (legado === null) {
    return nada(
      VEREDITO.variosLegados,
      `${legados.length} legacy documents; a person must say which one counted`,
    );
  }
  const erro = problemas(legado.dados);
  if (erro !== null) return nada(VEREDITO.legadoInvalido, erro);

  const config = nfeConfigSchema.parse(legado.dados);
  if (config.ambiente !== AMBIENTE_NFE.producao) {
    return nada(
      VEREDITO.ambienteNaoProducao,
      'the stored ambiente is homologação, so this counter never numbered a real invoice',
    );
  }
  return {
    acao: 'copiar',
    veredito: VEREDITO.copiar,
    emVigor: config,
    ...conteudoDe(legado.dados, config),
    origem: legado,
  };
}

/** `default` exists: nothing is ever written, only compared. */
function compararComDefault(atual: DocLido, legado: DocLido | null, quantos: number): Plano {
  const erro = problemas(atual.dados);
  if (erro !== null) {
    return {
      acao: 'nada',
      veredito: VEREDITO.defaultInvalido,
      emVigor: null,
      detalhe: `the services cannot read it: ${erro}`,
    };
  }
  const emVigor = nfeConfigSchema.parse(atual.dados);
  if (quantos === 0) {
    return {
      acao: 'nada',
      veredito: VEREDITO.migrado,
      emVigor,
      detalhe: 'no legacy document left',
    };
  }
  if (legado === null) {
    return {
      acao: 'nada',
      veredito: VEREDITO.semComparacao,
      emVigor,
      detalhe: `${quantos} legacy documents to compare it with`,
    };
  }
  const diferentes = CAMPOS_FISCAIS.filter((c) => atual.dados[c] !== legado.dados[c]);
  // A legacy copy that DIFFERS stays: which number is right is a person's call.
  return diferentes.length === 0
    ? { acao: 'remover-legado', veredito: VEREDITO.jaIgual, emVigor, origem: legado }
    : {
        acao: 'nada',
        veredito: VEREDITO.divergeDoLegado,
        emVigor,
        detalhe: `differs from the legacy document in ${diferentes.join(', ')}`,
      };
}

/* -------------------------------------------------------------------------- */
/*                        Cross-check against the invoices                    */
/* -------------------------------------------------------------------------- */

/** How far BELOW the counter the check looks, to see the last issued invoice. */
export const JANELA_ABAIXO = 50;

/** The most invoices the check reads per filial. */
export const LIMITE_NOTAS = 200;

/** The two fields of an `nfev4` document the check reads. */
export interface NotaLida {
  readonly numeracao: unknown;
  readonly serie: unknown;
}

/** What the filial's own imported invoices say about a counter. */
export const CONFERENCIA = {
  /** The highest invoice of the série carries exactly the counter's number. */
  confere: 'confere',
  /** The highest one is below it: nothing contradicts the counter. */
  semNotaAcima: 'sem-nota-acima',
  /** At least one is above it: the counter would repeat a used number. */
  atrasado: 'atrasado',
  /** The invoices read cannot answer. ⚠️ NOT an "ok". */
  naoVerificado: 'nao-verificado',
} as const;

export interface ResultadoDaConferencia {
  readonly resultado: (typeof CONFERENCIA)[keyof typeof CONFERENCIA];
  /** The highest number seen in the série, `null` when none was. */
  readonly maior: number | null;
}

/**
 * Judge a counter by the invoices numbered above `numeracao_atual - JANELA_ABAIXO`,
 * in ascending order, at most {@link LIMITE_NOTAS} of them.
 *
 * ⚠️ The série is compared here and not in the query: `(filialId, numeracao)` is
 * the index that exists. So a série with bigger numbers can fill the limit before
 * this one's are reached, and a full page without a contradiction proves nothing.
 * A contradiction found in a full page is still a contradiction.
 */
export function conferir(
  config: Pick<NFeConfig, 'serie' | 'numeracao_atual'>,
  notas: readonly NotaLida[],
): ResultadoDaConferencia {
  let maior: number | null = null;
  for (const { serie, numeracao } of notas) {
    if (serie !== config.serie || typeof numeracao !== 'number') continue;
    if (maior === null || numeracao > maior) maior = numeracao;
  }
  if (maior !== null && maior > config.numeracao_atual) {
    return { resultado: CONFERENCIA.atrasado, maior };
  }
  if (maior === null || notas.length >= LIMITE_NOTAS) {
    return { resultado: CONFERENCIA.naoVerificado, maior };
  }
  return {
    resultado: maior === config.numeracao_atual ? CONFERENCIA.confere : CONFERENCIA.semNotaAcima,
    maior,
  };
}
