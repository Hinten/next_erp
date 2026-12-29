/**
 * Pure decisions for the `arquivos.acesso` census and stamp. No Firestore here —
 * see `migrate.ts` for the IO and `tools/migrations/arquivo-acesso.README.md`
 * for the runbook.
 *
 * ## What this decides
 *
 * `arquivoDeMensagem` (`@delfrance/schemas`) classifies a file record as the
 * media of a message from its id, its stored folder or the server-only stamp
 * `acesso: 'mensagem'`. Records written by this app are recognised by id or
 * folder. A LEGACY record is keyed by content hash and may sit in a folder that
 * says nothing (`media`, `chat`, none), so the only way to know it belongs to a
 * conversation is that a message points at it. This module turns "who points at
 * this record" into one verdict per document:
 *
 *   1. already stamped                          → `ja-marcado`
 *   2. the classifier recognises it (id/folder)  → `restrito-por-regra`
 *   3. a produto / tabela de medidas names it    → `produto` (`compartilhado`
 *                                                  when a message does too)
 *   4. a product folder this app writes          → `produto-por-forma`
 *   5. a message names it                        → `marcar` (the stamp list)
 *   6. nobody names it                           → `sem-referencia`
 *
 * The order is the policy. A catalogue reference wins over a message reference
 * (step 3 before 5), so the stamp never touches a file a product screen shows.
 * Step 2 comes before step 3 on purpose: a record the classifier already
 * recognises is restricted whatever the census finds, so a product reference to
 * one is not a reason to keep quiet — it is gate **G-a**, reported with its id.
 */
import {
  ARQUIVO_ACESSO,
  ARQUIVO_ACESSO_FIELD,
  arquivoDeMensagem,
  arquivoIdDaRefDeMidia,
  arquivoIdDeMensagem,
  extractMensagemArquivoIds,
  idFromRefOrNull,
  MENSAGEM_ARQUIVO_REF_FIELDS,
  mensagemArquivoRefValues,
  PRODUTO_SUBDIR,
  STORAGE_ROOT,
} from '@delfrance/schemas';
import { parseUrlStorage } from '../2026-12-arquivo-url-bucket/transform';

/* -------------------------------------------------------------------------- */
/*                                 Projections                                */
/* -------------------------------------------------------------------------- */

/**
 * The ONLY fields the arquivo decision and census read — and therefore the
 * `arquivos` walk's `.select()` in `migrate.ts`. `transform.test.ts` fails if
 * either reads anything else.
 */
export const ARQUIVO_CAMPOS = [
  'filepath',
  'filename',
  'url',
  'filetype',
  'uploadState',
  ARQUIVO_ACESSO_FIELD,
] as const;

/** The four refs one `Foto` carries: the original and its three derivatives. */
export const FOTO_REF_CAMPOS = [
  'arquivoOuterRef',
  'arquivo200pxOuterRef',
  'arquivo400pxOuterRef',
  'arquivoJpegOuterRef',
] as const;

/**
 * The media fields of a `produtos` / `tabMedi` document — the owner walks'
 * projection. `fotosArquivosIds` is the legacy denorm of bare arquivo ids.
 */
export const DONO_CAMPOS = ['fotos', 'videos', 'anexos', 'fotosArquivosIds'] as const;

/** The ref field of one `videos[]` / `anexos[]` element. */
const REF_DE_ELEMENTO = 'arquivoOuterRef';

/* -------------------------------------------------------------------------- */
/*                          Reading one stored media ref                      */
/* -------------------------------------------------------------------------- */

export interface LeituraDeRef {
  /** Every arquivo id either reader got from the value (one, in practice). */
  ids: string[];
  /** Only the lenient reader understood it. */
  soTolerante: boolean;
}

/**
 * Read one stored media ref with BOTH readers and keep the union:
 * `arquivoIdDaRefDeMidia` (strict: exactly one document of `arquivos`) and
 * `idFromRefOrNull` (lenient: the last path segment of anything), which is what
 * the web photo ladder resolves a ref with (`apps/web/lib/produtos/fotoRefs.ts`).
 *
 * The union is the safe side here. A ref the strict reader refuses but a screen
 * still resolves is a file that screen shows, so it must count as referenced.
 *
 * `null` for a value that names nothing: `null`, `undefined`, `''`, a non-string.
 *
 * Equal (⇒ `['X']`): `'arquivos/X'` ≡ `'documents/arquivos/X'` ≡ `'/arquivos/X'`,
 * and — lenient only — a naked `'X'` and `'outra/X'`. Distinct: the id is never
 * folded, so `'arquivos/x'` ⇒ `['x']`, and `'arquivos/XY'` ⇒ `['XY']`.
 */
export function lerRefDeArquivo(ref: unknown): LeituraDeRef | null {
  const estrita = arquivoIdDaRefDeMidia(ref);
  const tolerante = idFromRefOrNull(ref);
  if (estrita === null && tolerante === null) return null;
  const ids = [...new Set([estrita, tolerante].filter((id): id is string => id !== null))];
  return { ids, soTolerante: estrita === null };
}

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

/** A stored value that should have been a ref and is not one any reader takes. */
function ehIlegivel(valor: unknown): boolean {
  return valor !== null && valor !== undefined && valor !== '';
}

/* -------------------------------------------------------------------------- */
/*                    What a produto / tabela de medidas names                */
/* -------------------------------------------------------------------------- */

/** A ref only the lenient reader understood, for the `out/` log. */
export interface RefSoTolerante {
  /** Where it sits, e.g. `fotos[2].arquivo200pxOuterRef`. */
  campo: string;
  /** The id the lenient reader got. */
  id: string;
}

export interface RefsDeDono {
  /** Every arquivo id the document names, de-duplicated. */
  ids: string[];
  /** Ref values read (present and non-empty), whoever understood them. */
  refs: number;
  soTolerante: RefSoTolerante[];
  /**
   * Paths holding a value no reader takes: a ref that is a map or a number, a
   * media field that is present but not a list (`fotos`), a list element that
   * is not a map (`fotos[2]`), a bare id that is not a string
   * (`fotosArquivosIds[3]`). Reported, never read.
   */
  ilegiveis: string[];
}

/**
 * Every arquivo a `produtos` / `tabMedi` document names: all FOUR refs of each
 * `fotos[]` element, the ref of each `videos[]` and `anexos[]` element, and the
 * bare ids of `fotosArquivosIds`.
 *
 * ⚠️ All four foto refs, not only `arquivoOuterRef`. A derivative is a document
 * of its own, and a screen that shows the 200 px rung reads THAT record.
 *
 * Total: anything that is not the expected shape contributes no id. A value
 * that is PRESENT in the wrong shape is listed in `ilegiveis`, so the dry-run
 * shows it; `null`, `undefined` and `''` are absent, not malformed.
 *
 * Near-misses: `fotos: []` and `fotos: null` report nothing, `fotos: {}` and
 * `fotos: 'x'` report `fotos`; `fotos: [null]` reports nothing, `fotos: [3]`
 * and `fotos: ['arquivos/X']` report `fotos[0]` — and name no id.
 */
export function refsDeDono(data: unknown): RefsDeDono {
  const ids = new Set<string>();
  const saida: RefsDeDono = { ids: [], refs: 0, soTolerante: [], ilegiveis: [] };
  const somar = (valor: unknown, campo: string): void => {
    const leitura = lerRefDeArquivo(valor);
    if (leitura === null) {
      if (ehIlegivel(valor)) saida.ilegiveis.push(campo);
      return;
    }
    saida.refs += 1;
    for (const id of leitura.ids) ids.add(id);
    if (leitura.soTolerante) saida.soTolerante.push({ campo, id: leitura.ids[0]! });
  };

  if (ehRegistro(data)) {
    const elementos = (campo: string): unknown[] => {
      const lista = data[campo];
      if (Array.isArray(lista)) return lista;
      // Present, but not a list: no reader takes it.
      if (ehIlegivel(lista)) saida.ilegiveis.push(campo);
      return [];
    };
    /** The element as a map, or `null` — reported when present in another shape. */
    const mapa = (el: unknown, campo: string): Record<string, unknown> | null => {
      if (ehRegistro(el)) return el;
      if (ehIlegivel(el)) saida.ilegiveis.push(campo);
      return null;
    };
    elementos('fotos').forEach((el, i) => {
      const foto = mapa(el, `fotos[${i}]`);
      if (foto === null) return;
      for (const ref of FOTO_REF_CAMPOS) somar(foto[ref], `fotos[${i}].${ref}`);
    });
    for (const campo of ['videos', 'anexos'] as const) {
      elementos(campo).forEach((el, i) => {
        const item = mapa(el, `${campo}[${i}]`);
        if (item !== null) somar(item[REF_DE_ELEMENTO], `${campo}[${i}].${REF_DE_ELEMENTO}`);
      });
    }
    // Bare ids, not refs: the legacy denorm stores `<id>`, never a path.
    elementos('fotosArquivosIds').forEach((id, i) => {
      if (typeof id === 'string') {
        if (id !== '') ids.add(id);
      } else if (ehIlegivel(id)) {
        saida.ilegiveis.push(`fotosArquivosIds[${i}]`);
      }
    });
  }
  saida.ids = [...ids];
  return saida;
}

/**
 * Every arquivo a `produtos/{id}/fotosReferencia/{docId}` document names: its
 * own id — the doc id IS the arquivo id of `arquivoOuterRef` — plus the four
 * refs it carries.
 */
export function refsDeFotoReferencia(docId: string, data: unknown): RefsDeDono {
  const saida = refsDeDono({ fotos: [data] });
  // `fotos[0].x` → `x`; a body that is not a map at all → `(documento)`.
  const campo = (c: string) => c.replace(/^fotos\[0\]\.?/, '') || '(documento)';
  return {
    ids: [...new Set([docId, ...saida.ids])],
    refs: saida.refs,
    soTolerante: saida.soTolerante.map((r) => ({ ...r, campo: campo(r.campo) })),
    ilegiveis: saida.ilegiveis.map(campo),
  };
}

/**
 * A `produtos` / `tabMedi` id that makes an owner-scoped arquivo id
 * (`<ownerId>_<hash>`) read like a message-media id — gate **G-b**. Exactly
 * `chat` or `wa`, or anything starting with `wa_`.
 *
 * Near-misses that are NOT: `chats`, `Chat`, `wa1`, `xwa_1`, `chat_1`.
 */
export function donoComIdDeMensagem(id: string): boolean {
  return id === 'chat' || id === 'wa' || id.startsWith('wa_');
}

/* -------------------------------------------------------------------------- */
/*                              What a message names                          */
/* -------------------------------------------------------------------------- */

/** A media ref in neither encoding the orphan sweep matches. */
export interface RefForaDoPadrao {
  /** One of `MENSAGEM_ARQUIVO_REF_FIELDS`. */
  campo: string;
  /** What the lenient reader makes of it; `null` when nothing (a non-string). */
  leituraTolerante: string | null;
}

export interface RefsDeMensagem {
  ids: string[];
  foraDoPadrao: RefForaDoPadrao[];
}

function lerCaminho(valor: unknown, caminho: string): unknown {
  let atual: unknown = valor;
  for (const segmento of caminho.split('.')) {
    if (!ehRegistro(atual)) return undefined;
    atual = atual[segmento];
  }
  return atual;
}

/**
 * Every arquivo a `mensagem` document names, through the six fields of
 * `MENSAGEM_ARQUIVO_REF_FIELDS`.
 *
 * `ids` is `extractMensagemArquivoIds` verbatim — the same extraction the orphan
 * sweep's refcount rests on, so "referenced" means here what it means there:
 * exactly `arquivos/<id>` or `documents/arquivos/<id>`.
 *
 * `foraDoPadrao` lists every field holding a value in NEITHER encoding. It is
 * reported, never acted on: such a ref is invisible to the sweep's query too,
 * so a third form must show up in the dry-run before anything trusts it.
 * `null`, `undefined` and `''` are an absent ref, not a malformed one.
 */
export function refsDeMensagem(data: unknown): RefsDeMensagem {
  const foraDoPadrao: RefForaDoPadrao[] = [];
  for (const campo of MENSAGEM_ARQUIVO_REF_FIELDS) {
    const valor = lerCaminho(data, campo);
    if (!ehIlegivel(valor)) continue;
    const tolerante = idFromRefOrNull(valor);
    const noPadrao =
      tolerante !== null &&
      (mensagemArquivoRefValues(tolerante) as readonly unknown[]).includes(valor);
    if (!noPadrao) foraDoPadrao.push({ campo, leituraTolerante: tolerante });
  }
  return { ids: [...extractMensagemArquivoIds(data)], foraDoPadrao };
}

/* -------------------------------------------------------------------------- */
/*                         The verdict for one arquivo                        */
/* -------------------------------------------------------------------------- */

export const CLASSE = {
  /** Already carries `acesso: 'mensagem'`. Nothing to do. */
  jaMarcado: 'ja-marcado',
  /** The classifier recognises it by id or folder. No stamp needed. */
  restritoPorRegra: 'restrito-por-regra',
  /** A produto / tabela de medidas names it, and no message does. */
  produto: 'produto',
  /** A produto / tabela de medidas AND a message name it. Stays catalogue content. */
  compartilhado: 'compartilhado',
  /** Not named by anyone found, but stored in a product folder this app writes. */
  produtoPorForma: 'produto-por-forma',
  /** A message names it and no product does: the stamp list. */
  marcar: 'marcar',
  /** Nobody names it. Left alone, reported by folder. */
  semReferencia: 'sem-referencia',
} as const satisfies Record<string, string>;

export type Classe = (typeof CLASSE)[keyof typeof CLASSE];

/** Who names which arquivo, as the reference walks found it. */
export interface Referencias {
  /** Named by a produto, a tabela de medidas or a `fotosReferencia` document. */
  readonly produto: ReadonlySet<string>;
  /** Named by a `mensagem` or by a pending-contact message copy. */
  readonly mensagem: ReadonlySet<string>;
}

export interface Decisao {
  readonly classe: Classe;
  readonly porProduto: boolean;
  readonly porMensagem: boolean;
}

/**
 * True when `filepath` is a product folder THIS app writes:
 * `produtos/<id>/originals|videos|anexos|derivatives` or
 * `tabMedi/<id>/originals|derivatives`.
 *
 * Near-misses that are NOT: the legacy flat `produtos`, `produtos/<id>`,
 * `produtos/<id>/outra`, `produtos//originals`, `produtos/<id>/originals/x`,
 * `tabMedi/<id>/videos`, `Produtos/<id>/originals`, and any non-string.
 */
export function pastaDeProdutoDoApp(filepath: unknown): boolean {
  if (typeof filepath !== 'string') return false;
  const partes = filepath.split('/');
  if (partes.length !== 3) return false;
  const [raiz, donoId, sub] = partes;
  if (!donoId) return false;
  const { originals, videos, anexos, derivatives } = PRODUTO_SUBDIR;
  if (raiz === STORAGE_ROOT.produtos) {
    return sub === originals || sub === videos || sub === anexos || sub === derivatives;
  }
  if (raiz === STORAGE_ROOT.tabMedi) return sub === originals || sub === derivatives;
  return false;
}

/**
 * The verdict for one `arquivos` document — see the file header for the order
 * and why it is the policy.
 *
 * **Idempotent by construction**: the only branch that leads to a write is
 * `marcar`, and a stamped document is `ja-marcado` on the next pass.
 */
export function decidirArquivo(
  id: string,
  data: Record<string, unknown>,
  referencias: Referencias,
): Decisao {
  const porProduto = referencias.produto.has(id);
  const porMensagem = referencias.mensagem.has(id);
  const classe = ((): Classe => {
    if (data[ARQUIVO_ACESSO_FIELD] === ARQUIVO_ACESSO.mensagem) return CLASSE.jaMarcado;
    if (arquivoDeMensagem(id, data)) return CLASSE.restritoPorRegra;
    if (porProduto) return porMensagem ? CLASSE.compartilhado : CLASSE.produto;
    if (pastaDeProdutoDoApp(data.filepath)) return CLASSE.produtoPorForma;
    return porMensagem ? CLASSE.marcar : CLASSE.semReferencia;
  })();
  return { classe, porProduto, porMensagem };
}

/** The classes whose record is, or is about to be, restricted. */
export function ficaRestrito(classe: Classe): boolean {
  return (
    classe === CLASSE.jaMarcado || classe === CLASSE.restritoPorRegra || classe === CLASSE.marcar
  );
}

/**
 * True when the id has the SHAPE of a message-media id (`wa_…`,
 * `chat_<128 hex>`) and the classifier still does not recognise the stored
 * record: its folder does not confirm the id, it is not a message folder, and
 * it carries no stamp. The id shape alone decides nothing for a stored record,
 * so the census counts these apart, by verdict.
 *
 * Counted: `wa_x` in `media`, `chat_<128 hex>` in `media`, in `chat/x`, or with
 * no folder. Near-misses that are NOT: `wa_x` in `whatsapp/c` and
 * `chat_<128 hex>` in `chat` (the folder confirms the id), `wa_x` in `media`
 * with the stamp, and `chat_<127 hex>` or `xwa_x` in `media` (not the shape).
 */
export function idDeMensagemNaoReconhecido(id: string, data: Record<string, unknown>): boolean {
  return arquivoIdDeMensagem(id) && !arquivoDeMensagem(id, data);
}

/** The patch `--apply` writes: the stamp and nothing else. */
export function patchDeCarimbo(): Record<string, unknown> {
  return { [ARQUIVO_ACESSO_FIELD]: ARQUIVO_ACESSO.mensagem };
}

/* -------------------------------------------------------------------------- */
/*                                  The census                                */
/* -------------------------------------------------------------------------- */

export const FORMA_ID = {
  wa: 'wa_',
  chat: 'chat_<128hex>',
  hex64: '64hex',
  hex128: '128hex',
  dono: '<dono>_<hash>',
  outro: 'outro',
} as const satisfies Record<string, string>;

export type FormaId = (typeof FORMA_ID)[keyof typeof FORMA_ID];

const HEX_64 = /^[0-9a-f]{64}$/;
const HEX_128 = /^[0-9a-f]{128}$/;
/** `<ownerId>_<128 hex>`, with an optional derivative suffix (`_200`, `_jpeg`). */
const DONO_HASH = /^.+_[0-9a-f]{128}(_[0-9a-z]+)?$/;

/**
 * The shape of a document id — for the census table only, never a decision.
 * Ids are not assumed to be hashes: anything unrecognised is `outro`.
 *
 * ⚠️ `chat_<128 hex>` is ALSO `<dono>_<hash>` for an owner called `chat`; the
 * message-media shapes are tested first, and the folder column of the table is
 * what tells the two apart.
 */
export function formaDoId(id: string): FormaId {
  if (arquivoIdDeMensagem(id)) return id.startsWith('wa_') ? FORMA_ID.wa : FORMA_ID.chat;
  if (HEX_64.test(id)) return FORMA_ID.hex64;
  if (HEX_128.test(id)) return FORMA_ID.hex128;
  if (DONO_HASH.test(id)) return FORMA_ID.dono;
  return FORMA_ID.outro;
}

export const PASTA_AUSENTE = '(ausente)';
export const PASTA_VAZIA = '(vazia)';
export const PASTA_NAO_TEXTO = '(nao-texto)';

/** The first segment of `filepath`, or a label for the values that have none. */
export function primeiraPasta(filepath: unknown): string {
  if (filepath === null || filepath === undefined) return PASTA_AUSENTE;
  if (typeof filepath !== 'string') return PASTA_NAO_TEXTO;
  if (filepath === '') return PASTA_VAZIA;
  return filepath.split('/')[0] || PASTA_VAZIA;
}

export const OBJETO_SEM_URL = '(sem-url)';
export const OBJETO_NAO_STORAGE = '(nao-storage)';
export const OBJETO_NA_RAIZ = '(raiz)';
/** An object sitting directly at `media/<name>` — one segment after `media/`. */
export const OBJETO_MEDIA_DIRETO = 'media/(direto)';

export interface ObjetoDaUrl {
  /** The decoded object name, or `null` when the URL names none. */
  nome: string | null;
  /** The census column: the object's first folder (two levels under `media/`). */
  prefixo: string;
}

/**
 * Where the stored `url` says the object sits. The name is DECODED from the URL
 * (`parseUrlStorage`), never rebuilt from `filepath` + `filename`: legacy object
 * names carry a `media/` prefix those fields do not.
 *
 * The prefix is the first path segment, except under `media/`, where one more
 * level is kept — `media/chat`, `media/produtos` — and an object with exactly
 * one segment after `media/` is {@link OBJETO_MEDIA_DIRETO}.
 */
export function objetoDaUrl(url: unknown): ObjetoDaUrl {
  if (typeof url !== 'string' || url.trim() === '') return { nome: null, prefixo: OBJETO_SEM_URL };
  const lida = parseUrlStorage(url);
  if (lida === null) return { nome: null, prefixo: OBJETO_NAO_STORAGE };
  const partes = lida.objectName.split('/');
  if (partes.length === 1) return { nome: lida.objectName, prefixo: OBJETO_NA_RAIZ };
  if (partes[0] !== STORAGE_ROOT.media) return { nome: lida.objectName, prefixo: partes[0]! };
  return {
    nome: lida.objectName,
    prefixo: partes.length === 2 ? OBJETO_MEDIA_DIRETO : `${STORAGE_ROOT.media}/${partes[1]}`,
  };
}

/** One row of the id shape × folder × object prefix table. */
export interface LinhaDeForma {
  forma: FormaId;
  pasta: string;
  objeto: string;
  n: number;
}

export interface Relatorio {
  arquivos: number;
  porClasse: Record<Classe, number>;
  /** id shape × first `filepath` segment × object prefix, largest first. */
  formas: LinhaDeForma[];
  /** G-a: named by a product AND restricted by the classifier. Must be empty. */
  gateA: string[];
  /** Stamped AND named by a product: candidates for `--revert`. */
  marcadosDeProduto: string[];
  /** L1: the stamp list. */
  l1Marcar: number;
  /** L2: named by a product and by a message; stays catalogue content. */
  l2Compartilhado: number;
  /** L3: `sem-referencia`, by first folder. */
  l3SemReferenciaPorPasta: Record<string, number>;
  /** Restricted (or about to be) with the object directly at `media/<name>`. */
  restritosEmMediaDireto: number;
  /** See {@link idDeMensagemNaoReconhecido}. */
  idsDeMensagemNaoReconhecidos: IdsDeMensagemNaoReconhecidos;
}

/**
 * The records with a message-shaped id that the classifier does not recognise,
 * split by what this run decides for them.
 */
export interface IdsDeMensagemNaoReconhecidos {
  /** Verdict `marcar`: a message names it and no product does — the stamp list. */
  aMarcar: number;
  /** Every other verdict: no stamp, so the classifier keeps not recognising it. */
  semCarimbo: number;
  /** The `semCarimbo` records, by verdict. */
  semCarimboPorClasse: Partial<Record<Classe, number>>;
}

const zeroPorClasse = (): Record<Classe, number> => ({
  [CLASSE.jaMarcado]: 0,
  [CLASSE.restritoPorRegra]: 0,
  [CLASSE.produto]: 0,
  [CLASSE.compartilhado]: 0,
  [CLASSE.produtoPorForma]: 0,
  [CLASSE.marcar]: 0,
  [CLASSE.semReferencia]: 0,
});

/** Accumulates the report over the `arquivos` walk. */
export class Censo {
  private arquivos = 0;
  private readonly porClasse = zeroPorClasse();
  private readonly formas = new Map<string, LinhaDeForma>();
  private readonly gateA: string[] = [];
  private readonly marcadosDeProduto: string[] = [];
  private readonly semReferencia = new Map<string, number>();
  private restritosEmMediaDireto = 0;
  private idsNaoReconhecidosAMarcar = 0;
  private readonly idsNaoReconhecidosSemCarimbo = new Map<Classe, number>();

  somar(id: string, data: Record<string, unknown>, decisao: Decisao): void {
    this.arquivos += 1;
    this.porClasse[decisao.classe] += 1;

    const forma = formaDoId(id);
    const pasta = primeiraPasta(data.filepath);
    const objeto = objetoDaUrl(data.url).prefixo;
    const chave = JSON.stringify([forma, pasta, objeto]);
    const linha = this.formas.get(chave);
    if (linha) linha.n += 1;
    else this.formas.set(chave, { forma, pasta, objeto, n: 1 });

    if (decisao.classe === CLASSE.restritoPorRegra && decisao.porProduto) this.gateA.push(id);
    if (decisao.classe === CLASSE.jaMarcado && decisao.porProduto) this.marcadosDeProduto.push(id);
    if (decisao.classe === CLASSE.semReferencia) {
      this.semReferencia.set(pasta, (this.semReferencia.get(pasta) ?? 0) + 1);
    }
    if (ficaRestrito(decisao.classe) && objeto === OBJETO_MEDIA_DIRETO) {
      this.restritosEmMediaDireto += 1;
    }
    if (idDeMensagemNaoReconhecido(id, data)) {
      if (decisao.classe === CLASSE.marcar) this.idsNaoReconhecidosAMarcar += 1;
      else {
        const semCarimbo = this.idsNaoReconhecidosSemCarimbo;
        semCarimbo.set(decisao.classe, (semCarimbo.get(decisao.classe) ?? 0) + 1);
      }
    }
  }

  relatorio(): Relatorio {
    const ordem = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    return {
      arquivos: this.arquivos,
      porClasse: { ...this.porClasse },
      formas: [...this.formas.values()].sort(
        (a, b) =>
          b.n - a.n ||
          ordem(a.forma, b.forma) ||
          ordem(a.pasta, b.pasta) ||
          ordem(a.objeto, b.objeto),
      ),
      gateA: [...this.gateA],
      marcadosDeProduto: [...this.marcadosDeProduto],
      l1Marcar: this.porClasse[CLASSE.marcar],
      l2Compartilhado: this.porClasse[CLASSE.compartilhado],
      l3SemReferenciaPorPasta: Object.fromEntries(
        [...this.semReferencia].sort((a, b) => b[1] - a[1] || ordem(a[0], b[0])),
      ),
      restritosEmMediaDireto: this.restritosEmMediaDireto,
      idsDeMensagemNaoReconhecidos: {
        aMarcar: this.idsNaoReconhecidosAMarcar,
        semCarimbo: [...this.idsNaoReconhecidosSemCarimbo.values()].reduce((s, q) => s + q, 0),
        semCarimboPorClasse: Object.fromEntries(
          [...this.idsNaoReconhecidosSemCarimbo].sort((a, b) => b[1] - a[1] || ordem(a[0], b[0])),
        ),
      },
    };
  }
}

/* -------------------------------------------------------------------------- */
/*                                   --revert                                 */
/* -------------------------------------------------------------------------- */

/**
 * The first row of a census log: a `skip` whose `value` is the project the run
 * read. `--revert` compares it with its own `--project`, because ids are
 * content hashes and the same id can exist in two projects.
 */
export const LINHA_DE_PROJETO = {
  path: '(execucao)',
  field: 'projeto',
  reason: 'projeto',
} as const;

export interface CarimbosDoLog {
  /** The `arquivos` ids a run logged as stamped, in log order, de-duplicated. */
  ids: string[];
  /** The project(s) the log says it was written for; empty when it names none. */
  projetos: string[];
  /** Lines that are not JSON (a line cut short by a crash). */
  linhasIlegiveis: number;
  /** The run ended with an `aborted` record. Its `change` lines still landed. */
  abortado: boolean;
}

const CAMINHO_DE_ARQUIVO = /^arquivos\/([^/]+)$/;

/**
 * Read a previous `--apply` run's `out/` log and list the documents it logged
 * as stamped: the `change` lines of the field `acesso` whose `to` is `'mensagem'`, on a
 * path `arquivos/<id>`. Every other line — skips, the report, another field,
 * a revert run's own `to: null` lines — names nothing to undo.
 *
 * Near-misses that are NOT a stamp: `kind: 'skip'`, `field: 'url'`,
 * `to: 'Mensagem'`, a path `arquivos/<id>/sub/<x>` or `outra/<id>`.
 *
 * `projetos` lists the value of every {@link LINHA_DE_PROJETO} row, verbatim
 * and de-duplicated. Near-misses that are NOT a project row: the same path
 * with another reason, a `change` row, a value that is not a non-empty string.
 */
export function lerCarimbosDoLog(texto: string): CarimbosDoLog {
  const ids = new Set<string>();
  const projetos = new Set<string>();
  let linhasIlegiveis = 0;
  let abortado = false;
  for (const linha of texto.split('\n')) {
    if (linha.trim() === '') continue;
    let registro: unknown;
    try {
      registro = JSON.parse(linha);
    } catch (err) {
      // Rule 6: the one error `JSON.parse` throws on malformed text.
      if (err instanceof SyntaxError) {
        linhasIlegiveis += 1;
        continue;
      }
      throw err;
    }
    if (!ehRegistro(registro)) continue;
    if (registro.kind === 'aborted') abortado = true;
    if (
      registro.kind === 'skip' &&
      registro.path === LINHA_DE_PROJETO.path &&
      registro.field === LINHA_DE_PROJETO.field &&
      registro.reason === LINHA_DE_PROJETO.reason &&
      typeof registro.value === 'string' &&
      registro.value !== ''
    ) {
      projetos.add(registro.value);
    }
    if (registro.kind !== 'change' || registro.field !== ARQUIVO_ACESSO_FIELD) continue;
    if (registro.to !== ARQUIVO_ACESSO.mensagem || typeof registro.path !== 'string') continue;
    const m = CAMINHO_DE_ARQUIVO.exec(registro.path);
    if (m) ids.add(m[1]!);
  }
  return { ids: [...ids], projetos: [...projetos], linhasIlegiveis, abortado };
}

/**
 * Whether a log may be reverted on `projectId`: `null` when it may, or the
 * project(s) the log names when any of them is another one. A log that names
 * no project (a hand-cut one) is not refused — the caller warns instead.
 *
 * Equal: exactly the same string. Distinct: `projeto-a` vs `projeto-a-staging`,
 * `Projeto-a`, `projeto-a ` — a project id is never folded.
 */
export function projetoDoLogDiverge(
  projetos: readonly string[],
  projectId: string,
): string[] | null {
  return projetos.some((p) => p !== projectId) ? [...projetos] : null;
}

export const REVERSAO = {
  /** Still stamped: remove the field. */
  remover: 'remover',
  /** The document no longer carries the stamp. Nothing to undo. */
  semCarimbo: 'sem-carimbo',
  /** The document is gone. Never recreated. */
  ausente: 'ausente',
} as const satisfies Record<string, string>;

export type Reversao = (typeof REVERSAO)[keyof typeof REVERSAO];

/** What `--revert` does with one listed document; `null` data = it is gone. */
export function decidirReversao(data: Record<string, unknown> | null): Reversao {
  if (data === null) return REVERSAO.ausente;
  return data[ARQUIVO_ACESSO_FIELD] === ARQUIVO_ACESSO.mensagem
    ? REVERSAO.remover
    : REVERSAO.semCarimbo;
}

/* -------------------------------------------------------------------------- */
/*                                Write verdicts                              */
/* -------------------------------------------------------------------------- */

/** What became of one guarded write. Every value but `landed` is a logged skip. */
export const VEREDITO = {
  /** The write landed (or, in a dry-run, would). */
  landed: 'landed',
  /** The document was deleted under the run. Skipped, never recreated. */
  deleted: 'deleted',
  /**
   * The document changed after the walk read it, was re-read, and no longer
   * calls for this write. The reason carries the new verdict.
   */
  reclassificado: 'reclassificado',
  /** It kept changing: the precondition was lost on every attempt. Re-run. */
  changedSinceRead: 'changed-since-read',
} as const satisfies Record<string, string>;

export type Veredito = (typeof VEREDITO)[keyof typeof VEREDITO];

/** Guarded attempts per document before giving up as `changed-since-read`. */
export const TENTATIVAS = 3;
