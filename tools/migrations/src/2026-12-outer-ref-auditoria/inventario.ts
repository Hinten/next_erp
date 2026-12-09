import { readdirSync, readFileSync } from 'node:fs';
import { DocumentReference } from 'firebase-admin/firestore';

/**
 * The pure half of `audit:outer-ref`: walk EVERY value of a document, whatever
 * its field is called, and count what looks like a document reference.
 *
 * Independent on purpose: it imports nothing from `2026-12-outer-ref-formato`,
 * whose zero it exists to check. No field table and no schema object: the
 * schemas' SOURCE is read only for the words a map key may be printed as.
 *
 * ⚠️ It only ever keeps COUNTS, field names and collection names. A map key
 * that could be an id becomes `{*}` ({@link ehNomeDeCampo}), and a collection
 * name is printed only when it is in {@link COLECOES_CONHECIDAS}.
 */

/** Root collections of the legacy app and of this one: what makes `x/y` a BARE ref. */
const RAIZES = [
  ...['algolia', 'arquivos', 'balanco', 'bandeirasCartao', 'cargo', 'cargos', 'categorias'],
  ...['chat', 'clientes', 'CMUN', 'depositos', 'etiquetas', 'filiais', 'grupoDeVariacoes'],
  ...['grupoeconomico', 'int_frete', 'integracao', 'listaDePrecos', 'localDb', 'metodo_pgto'],
  ...['motivosincidentes', 'notificacoesMercadoLivre', 'notificacoesMercadoPago', 'operacao'],
  ...['pedidos', 'produtos', 'publicacao', 'questionsML', 'tabMedi', 'user', 'usuarios', 'webchat'],
];

const SUBCOLECOES = [
  ...['categorialojaintegrada', 'checkin', 'checkout', 'comentarios', 'enderecos', 'estoques'],
  ...['fotos', 'historicoEstadoPedido', 'historicoEstoque', 'historicoFtIni', 'imposto'],
  ...['incidentes', 'linkPgtoMercadoPago', 'mensagem', 'movimento', 'movimentos', 'nfev4'],
  ...['orderML', 'pagamento', 'pagamentos', 'pagina', 'pedshopee', 'prodAmazon', 'prodshopee'],
  ...['produtoMagalu2', 'produtoMercadoLivre', 'produtolojaintegrada', 'regras', 'variacoes'],
  ...['variacaoMercadoLivre', 'variashopee'],
];

const RAIZES_CONHECIDAS: ReadonlySet<string> = new Set(RAIZES);
const COLECOES_CONHECIDAS: ReadonlySet<string> = new Set([...RAIZES, ...SUBCOLECOES]);

export type Forma =
  /** `documents/<col>/<id>[/…]`. */
  | 'canonica'
  /** `<root collection>/<id>[/…]`. */
  | 'nua'
  /** `/documents/…` or `/<root collection>/…`. */
  | 'barra-inicial'
  /** `projects/<p>/databases/<d>/documents/…`. */
  | 'nome-de-recurso'
  /** A native Firestore reference value. */
  | 'nativa'
  /** Starts like one of the above but is no document path (odd count, `a//b`, an id `null`). */
  | 'malformada'
  /** One of the above with white space around it. */
  | 'com-espacos'
  /** `documents/` somewhere inside a longer text (a JSON string, say). */
  | 'embutida'
  /** A field NAMED like a ref (`…OuterRef`, `…OuterReference`) holding no path. */
  | 'campo-ref-texto-vazio'
  | 'campo-ref-texto'
  | 'campo-ref-mapa'
  | 'campo-ref-outro-tipo'
  /** `x/y` whose first segment is no known collection: a size, a code, or a miss. */
  | 'outro-caminho';

export interface Achado {
  forma: Forma;
  /** The collections the path goes through, `<outra>` for an unknown one. */
  cadeia: string;
}

const URL_OU_MIME =
  /^(?:[a-z][a-z0-9+.-]*:\/\/|data:|\/\/|www\.|(?:application|audio|font|image|message|model|multipart|text|video)\/)/i;
const RECURSO = /^projects\/[^/]*\/databases\/[^/]*\/documents(?:\/|$)/;
const OUTRO_CAMINHO = /^\/?[A-Za-z_][^\s/]*(?:\/[^\s/]+)+$/;
/** Longer than any document path this corpus can hold. */
const TEXTO_LONGO = 1500;

function cadeiaDe(segs: readonly string[]): string {
  return segs
    .filter((_, i) => i % 2 === 0)
    .map((s) => (COLECOES_CONHECIDAS.has(s) ? s : '<outra>'))
    .join('/');
}

function comoCaminho(forma: Forma, resto: string): Achado {
  const segs = resto.split('/');
  const ruim = segs.some((s) => s === '' || s === 'null' || s === 'undefined');
  if (segs.length < 2 || segs.length % 2 === 1 || ruim) {
    return { forma: 'malformada', cadeia: '' };
  }
  return { forma, cadeia: cadeiaDe(segs) };
}

/** What one string is, or `null` when nothing in it looks like a reference. */
export function classificarTexto(texto: string): Achado | null {
  if (!texto.includes('/')) return null;
  if (texto.length <= TEXTO_LONGO) {
    const limpo = texto.trim();
    if (limpo !== texto) {
      const dentro = classificarTexto(limpo);
      if (dentro === null || dentro.forma === 'outro-caminho') return null;
      return dentro.forma === 'embutida' ? dentro : { ...dentro, forma: 'com-espacos' };
    }
    const recurso = RECURSO.exec(texto);
    if (recurso) return comoCaminho('nome-de-recurso', texto.slice(recurso[0].length));
    const semBarra = texto.startsWith('/') ? texto.slice(1) : texto;
    const barra = semBarra !== texto;
    if (semBarra.startsWith('documents/')) {
      return comoCaminho(barra ? 'barra-inicial' : 'canonica', semBarra.slice('documents/'.length));
    }
    // An id may hold a space, so prose like `produtos/serviços` lands here too:
    // a false alarm a human dismisses beats a miss.
    if (RAIZES_CONHECIDAS.has(semBarra.slice(0, semBarra.indexOf('/')))) {
      return comoCaminho(barra ? 'barra-inicial' : 'nua', semBarra);
    }
    if (URL_OU_MIME.test(texto)) return null;
    if (OUTRO_CAMINHO.test(texto) && !texto.includes('documents/')) {
      return { forma: 'outro-caminho', cadeia: '' };
    }
  } else if (URL_OU_MIME.test(texto)) return null;
  return texto.includes('documents/') ? { forma: 'embutida', cadeia: '' } : null;
}

/**
 * Every identifier written as an object key in `packages/schemas/src` (tests
 * excluded): words this repository already publishes, so printing one leaks
 * nothing. Read as TEXT, so no schema object is involved.
 */
function lerVocabulario(): ReadonlySet<string> {
  const dir = new URL('../../../../packages/schemas/src/', import.meta.url);
  const palavras = new Set<string>();
  for (const arquivo of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (!arquivo.endsWith('.ts') || arquivo.endsWith('.test.ts')) continue;
    const texto = readFileSync(new URL(arquivo.replaceAll('\\', '/'), dir), 'utf8');
    // An indented `key:` line, lower-case first: comments (`Maria: R$…`) and
    // inline example ids (`{p1: 12}`) stay out. A digit needs six characters.
    for (const m of texto.matchAll(/^\s+([a-z][A-Za-z0-9_]*)\??:\s/gm)) {
      const palavra = m[1] ?? '';
      if (palavra.length >= 6 || !/[0-9]/.test(palavra)) palavras.add(palavra);
    }
  }
  return palavras;
}

const VOCABULARIO = lerVocabulario();

/** `camelCase` or `snake_case` of TWO words or more, lower-case first. */
const VARIAS_PALAVRAS = /^(?:[a-z][a-z0-9]*(?:[A-Z][a-z0-9]+)+|[a-z][a-z0-9]*(?:_[a-z0-9]+)+)$/;

/**
 * Whether a map key can be printed as a field name. A data-keyed map (pedido
 * `itens`, `precos`) is keyed by ids, and a short id (`p1`) or a name (`Maria`)
 * looks like a field. So a key is printed only when the schemas use it, or when
 * it is a multi-word identifier — the shape of a legacy field the schemas do
 * not know — that is not 20 or 28 long (Firestore auto-ids, Auth uids), has at
 * most three digits and no run of three capitals.
 */
export function ehNomeDeCampo(chave: string): boolean {
  if (VOCABULARIO.has(chave)) return true;
  if (chave.length > 50 || chave.length === 20 || chave.length === 28) return false;
  if (!VARIAS_PALAVRAS.test(chave) || /[A-Z]{3}/.test(chave)) return false;
  return chave.replace(/[^0-9]/g, '').length <= 3;
}

/** A map with more distinct keys than this is keyed by data, not by field names. */
const MAX_CHAVES = 300;
const CORINGA = '{*}';

/** One field position of one collection, e.g. `fotos[].arquivoOuterRef`. */
interface No {
  filhos: Map<string, No>;
  achados: Map<string, number>;
  mapas: number;
  listas: number;
  escalares: number;
}

const novoNo = (): No => ({
  filhos: new Map(),
  achados: new Map(),
  mapas: 0,
  listas: 0,
  escalares: 0,
});

function filho(no: No, chave: string): No {
  const existente = no.filhos.get(chave);
  if (existente) return existente;
  const nome = no.filhos.size < MAX_CHAVES && ehNomeDeCampo(chave) ? chave : CORINGA;
  const achado = no.filhos.get(nome);
  if (achado) return achado;
  const novo = novoNo();
  no.filhos.set(nome, novo);
  return novo;
}

const somar = (m: Map<string, number>, k: string, n = 1): void => {
  m.set(k, (m.get(k) ?? 0) + n);
};

function ehMapa(v: object): v is Record<string, unknown> {
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

const rotuloDe = (a: Achado): string => (a.cadeia === '' ? a.forma : `${a.forma} → ${a.cadeia}`);

export interface Linha {
  campo: string;
  /** `forma → collections`, `chave:` in front when it was a map KEY. */
  rotulo: string;
  n: number;
}

export interface Mistura {
  campo: string;
  mapas: number;
  listas: number;
  escalares: number;
}

/** Everything seen in ONE collection. */
export class Inventario {
  docs = 0;
  private readonly raiz = novoNo();

  somarDocumento(data: Record<string, unknown>): void {
    this.docs += 1;
    this.visitarMapa(data, this.raiz);
  }

  private visitarMapa(mapa: Record<string, unknown>, no: No): void {
    for (const [chave, valor] of Object.entries(mapa)) {
      const daChave = classificarTexto(chave);
      if (daChave) somar(no.achados, `chave:${rotuloDe(daChave)}`);
      this.visitar(valor, filho(no, chave), /Outer_?Ref(?:erence)?$/i.test(chave));
    }
  }

  private visitar(valor: unknown, no: No, nomeDeRef: boolean): void {
    if (valor === null || valor === undefined) return;
    if (typeof valor === 'string') {
      no.escalares += 1;
      const achado = classificarTexto(valor);
      if (achado) somar(no.achados, rotuloDe(achado));
      else if (nomeDeRef) {
        somar(no.achados, valor === '' ? 'campo-ref-texto-vazio' : 'campo-ref-texto');
      }
      return;
    }
    if (Array.isArray(valor)) {
      no.listas += 1;
      let elemento = no.filhos.get('[]');
      if (!elemento) no.filhos.set('[]', (elemento = novoNo()));
      for (const v of valor) this.visitar(v, elemento, nomeDeRef);
      return;
    }
    if (typeof valor === 'object') {
      if (valor instanceof DocumentReference) {
        no.escalares += 1;
        somar(no.achados, rotuloDe(comoCaminho('nativa', valor.path)));
        return;
      }
      if (ehMapa(valor)) {
        no.mapas += 1;
        if (nomeDeRef) somar(no.achados, 'campo-ref-mapa');
        this.visitarMapa(valor, no);
        return;
      }
    }
    no.escalares += 1;
    if (nomeDeRef) somar(no.achados, 'campo-ref-outro-tipo');
  }

  /** The counts, by printable field path. */
  resultado(): { linhas: Linha[]; misturas: Mistura[] } {
    const linhas = new Map<string, Linha>();
    const misturas = new Map<string, Mistura>();
    const descer = (no: No, campo: string): void => {
      for (const [rotulo, n] of no.achados) {
        const id = `${campo}\n${rotulo}`;
        const linha = linhas.get(id) ?? { campo, rotulo, n: 0 };
        linha.n += n;
        linhas.set(id, linha);
      }
      const m = misturas.get(campo) ?? { campo, mapas: 0, listas: 0, escalares: 0 };
      m.mapas += no.mapas;
      m.listas += no.listas;
      m.escalares += no.escalares;
      misturas.set(campo, m);
      const porDado = no.filhos.size >= MAX_CHAVES;
      for (const [chave, f] of no.filhos) {
        if (chave === '[]') descer(f, `${campo}[]`);
        else {
          const nome = porDado ? CORINGA : chave;
          descer(f, campo === '' ? nome : `${campo}.${nome}`);
        }
      }
    };
    descer(this.raiz, '');
    return {
      linhas: [...linhas.values()].map((l) => ({ ...l, campo: l.campo || '(raiz)' })),
      misturas: [...misturas.values()].filter(
        (m) => [m.mapas, m.listas, m.escalares].filter((n) => n > 0).length > 1 && m.campo !== '',
      ),
    };
  }
}
