import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * `cutover.config.json` — everything the overnight run needs to know, read once
 * at start. Kept OUTSIDE the repo (it names accounts and key paths); the
 * committed `cutover.config.example.json` is the template.
 *
 * Validated by hand rather than with zod: this package does not depend on it,
 * and the shape is small enough that a precise error per field is cheaper than
 * a new dependency edge.
 */
export interface CutoverConfig {
  novo: {
    projeto: string;
    /** gcloud/firebase login that owns the new project. */
    conta: string;
    /** Admin SDK key of the new project (the migrations' `--service-account`). */
    serviceAccount: string;
    /** Default Storage bucket, `<projeto>.firebasestorage.app`. */
    bucketStorage: string;
  };
  legado: {
    projeto: string;
    /** gcloud/firebase login that can read the legacy project. */
    conta: string;
    /** The legacy Firestore database id. The rehearsal exported `(default)`. */
    databaseId: string;
  };
  exportacao: {
    /** Bucket the legacy export is written to. */
    bucketExport: string;
    /**
     * Bucket in the new project's region the export is copied to before the
     * import (`gcloud storage rsync`). `null` imports straight from
     * `bucketExport` — then the new project's Firestore service agent needs
     * read access on it.
     */
    bucketImport: string | null;
  };
  auth: {
    /** JSON file with the legacy password-hash parameters (see the README). */
    parametrosHash: string;
  };
  /** Final Storage Transfer pass over the seeded job; `null` skips it. */
  sts: { job: string; apagarNoDestinoSeUnico: boolean } | null;
  entradas: {
    /** Kept `CMUN` dump (`tools/cmun-table`); `null` skips the CMUN import. */
    cmunDump: string | null;
    /** Filled `filial-inicio-atividade` map; `null` skips that pass. */
    filialMapa: string | null;
    /** WhatsApp `--decisions` file; `null` runs without one. */
    whatsappDecisoes: string | null;
  };
  /** `telefone-e164 --target`. */
  telefoneTargets: string;
  /** `whatsapp-contato-cliente --excluir-sem-cliente <n>`. */
  whatsappExcluirSemCliente: number;
  /** Collections the key-walk probe may report EMPTY (exit 2) without stopping the night. */
  sondaVaziasPermitidas: string[];
  /** Step ids to skip (e.g. `whatsapp` while its decisions are pending). */
  pular: string[];
  /** Run the Amazon anchor census (W11); off until decided. */
  censoAmazon: boolean;
  /** `--fase depois`: also `--apply` the legacy price-history purge (#2293). Off by default. */
  purgarHistoricoLegado: boolean;
  /** `--fase depois`: also `--apply` the token-history prune (#2287). Off by default. */
  podarTokenHistorico: boolean;
  /**
   * Step ids whose post-apply convergence dry-run is skipped, to fit the night.
   * Default empty (every apply is checked); trim only passes the rehearsal
   * already proved idempotent on the production copy.
   */
  pularConferencia: string[];
}

export interface ParametrosHash {
  hashAlgo: string;
  hashKey: string;
  saltSeparator: string;
  rounds: number;
  memCost: number;
}

export class ConfigInvalidaError extends Error {
  constructor(public readonly problemas: string[]) {
    super(`cutover.config inválido:\n  - ${problemas.join('\n  - ')}`);
    this.name = 'ConfigInvalidaError';
  }
}

type Obj = Record<string, unknown>;

function ehObjeto(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Pure validation of an already-parsed JSON value. */
export function validarConfig(bruto: unknown): CutoverConfig {
  const problemas: string[] = [];
  const raiz: Obj = ehObjeto(bruto) ? bruto : {};
  if (!ehObjeto(bruto)) problemas.push('a raiz deve ser um objeto');

  const sec = (nome: string): Obj => {
    const v = raiz[nome];
    if (!ehObjeto(v)) {
      problemas.push(`${nome}: deve ser um objeto`);
      return {};
    }
    return v;
  };
  const texto = (o: Obj, caminho: string, campo: string): string => {
    const v = o[campo];
    if (typeof v !== 'string' || v.trim() === '') {
      problemas.push(`${caminho}.${campo}: texto obrigatório`);
      return '';
    }
    return v.trim();
  };
  const textoOuNulo = (o: Obj, caminho: string, campo: string): string | null => {
    const v = o[campo];
    if (v === null || v === undefined) return null;
    if (typeof v !== 'string' || v.trim() === '') {
      problemas.push(`${caminho}.${campo}: texto ou null`);
      return null;
    }
    return v.trim();
  };

  const novoO = sec('novo');
  const legadoO = sec('legado');
  const exportO = sec('exportacao');
  const authO = sec('auth');
  const entradasO = sec('entradas');

  const novo = {
    projeto: texto(novoO, 'novo', 'projeto'),
    conta: texto(novoO, 'novo', 'conta'),
    serviceAccount: texto(novoO, 'novo', 'serviceAccount'),
    bucketStorage: texto(novoO, 'novo', 'bucketStorage'),
  };
  const legado = {
    projeto: texto(legadoO, 'legado', 'projeto'),
    conta: texto(legadoO, 'legado', 'conta'),
    databaseId: texto(legadoO, 'legado', 'databaseId'),
  };
  if (novo.projeto !== '' && novo.projeto === legado.projeto) {
    problemas.push('novo.projeto e legado.projeto são o mesmo projeto');
  }
  if (novo.bucketStorage.startsWith('gs://')) {
    problemas.push('novo.bucketStorage: só o nome do bucket, sem gs://');
  }

  const exportacao = {
    bucketExport: texto(exportO, 'exportacao', 'bucketExport'),
    bucketImport: textoOuNulo(exportO, 'exportacao', 'bucketImport'),
  };
  for (const [campo, valor] of Object.entries(exportacao)) {
    if (typeof valor === 'string' && valor.startsWith('gs://')) {
      problemas.push(`exportacao.${campo}: só o nome do bucket, sem gs://`);
    }
  }

  let sts: CutoverConfig['sts'] = null;
  if (raiz.sts !== null && raiz.sts !== undefined) {
    if (!ehObjeto(raiz.sts)) problemas.push('sts: objeto ou null');
    else {
      const apagar = raiz.sts.apagarNoDestinoSeUnico;
      if (typeof apagar !== 'boolean') problemas.push('sts.apagarNoDestinoSeUnico: booleano');
      sts = { job: texto(raiz.sts, 'sts', 'job'), apagarNoDestinoSeUnico: apagar === true };
    }
  }

  const listaDeTextos = (campo: string): string[] => {
    const v = raiz[campo];
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) {
      problemas.push(`${campo}: lista de textos`);
      return [];
    }
    return v as string[];
  };

  const excluir = raiz.whatsappExcluirSemCliente;
  if (typeof excluir !== 'number' || !Number.isInteger(excluir) || excluir < 0) {
    problemas.push('whatsappExcluirSemCliente: inteiro ≥ 0');
  }
  const telefoneTargets = typeof raiz.telefoneTargets === 'string' ? raiz.telefoneTargets : '';
  if (telefoneTargets.trim() === '') problemas.push('telefoneTargets: texto obrigatório');

  const config: CutoverConfig = {
    novo,
    legado,
    exportacao,
    auth: { parametrosHash: texto(authO, 'auth', 'parametrosHash') },
    sts,
    entradas: {
      cmunDump: textoOuNulo(entradasO, 'entradas', 'cmunDump'),
      filialMapa: textoOuNulo(entradasO, 'entradas', 'filialMapa'),
      whatsappDecisoes: textoOuNulo(entradasO, 'entradas', 'whatsappDecisoes'),
    },
    telefoneTargets: telefoneTargets.trim(),
    whatsappExcluirSemCliente: typeof excluir === 'number' ? excluir : 0,
    sondaVaziasPermitidas: listaDeTextos('sondaVaziasPermitidas'),
    pular: listaDeTextos('pular'),
    censoAmazon: raiz.censoAmazon === true,
    purgarHistoricoLegado: raiz.purgarHistoricoLegado === true,
    podarTokenHistorico: raiz.podarTokenHistorico === true,
    pularConferencia: listaDeTextos('pularConferencia'),
  };
  if (problemas.length > 0) throw new ConfigInvalidaError(problemas);
  return config;
}

/** Pure validation of the hash-parameter file's parsed JSON. */
export function validarParametrosHash(bruto: unknown): ParametrosHash {
  const problemas: string[] = [];
  const o: Obj = ehObjeto(bruto) ? bruto : {};
  const texto = (campo: keyof ParametrosHash): string => {
    const v = o[campo];
    if (typeof v !== 'string' || v === '') problemas.push(`${campo}: texto obrigatório`);
    return typeof v === 'string' ? v : '';
  };
  const inteiro = (campo: keyof ParametrosHash): number => {
    const v = o[campo];
    if (typeof v !== 'number' || !Number.isInteger(v)) problemas.push(`${campo}: inteiro`);
    return typeof v === 'number' ? v : 0;
  };
  const parametros: ParametrosHash = {
    hashAlgo: texto('hashAlgo'),
    hashKey: texto('hashKey'),
    saltSeparator: texto('saltSeparator'),
    rounds: inteiro('rounds'),
    memCost: inteiro('memCost'),
  };
  if (problemas.length > 0) throw new ConfigInvalidaError(problemas.map((p) => `hash: ${p}`));
  return parametros;
}

function lerJson(caminho: string): unknown {
  return JSON.parse(readFileSync(caminho, 'utf8')) as unknown;
}

/**
 * Read and validate the config. Every file path in it is resolved against the
 * CONFIG FILE's folder, because the children run in other folders (the repo
 * root, `tools/migrations`) and must receive absolute paths.
 */
export function carregarConfig(caminho: string): CutoverConfig {
  const absoluto = resolve(caminho);
  if (!existsSync(absoluto)) throw new ConfigInvalidaError([`arquivo não existe: ${absoluto}`]);
  const config = validarConfig(lerJson(absoluto));
  const base = dirname(absoluto);
  const abs = (p: string): string => resolve(base, p);
  const absOuNulo = (p: string | null): string | null => (p === null ? null : abs(p));
  return {
    ...config,
    novo: { ...config.novo, serviceAccount: abs(config.novo.serviceAccount) },
    auth: { parametrosHash: abs(config.auth.parametrosHash) },
    entradas: {
      cmunDump: absOuNulo(config.entradas.cmunDump),
      filialMapa: absOuNulo(config.entradas.filialMapa),
      whatsappDecisoes: absOuNulo(config.entradas.whatsappDecisoes),
    },
  };
}

export function carregarParametrosHash(caminho: string): ParametrosHash {
  return validarParametrosHash(lerJson(resolve(caminho)));
}

/**
 * Every input file the night will open, with the step that needs it. The
 * preflight checks each one exists and parses BEFORE the export starts — a
 * typo found at 3 a.m. costs the rest of the night.
 */
export function arquivosDeEntrada(
  config: CutoverConfig,
): Array<{ passo: string; caminho: string }> {
  const lista: Array<{ passo: string; caminho: string }> = [
    { passo: 'migrations (--service-account)', caminho: config.novo.serviceAccount },
    { passo: 'auth', caminho: config.auth.parametrosHash },
  ];
  if (config.entradas.cmunDump !== null) {
    lista.push({ passo: 'cmun', caminho: config.entradas.cmunDump });
  }
  if (config.entradas.filialMapa !== null) {
    lista.push({ passo: 'filial-inicio-atividade', caminho: config.entradas.filialMapa });
  }
  if (config.entradas.whatsappDecisoes !== null) {
    lista.push({ passo: 'whatsapp', caminho: config.entradas.whatsappDecisoes });
  }
  return lista;
}
