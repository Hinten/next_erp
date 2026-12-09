import { contaRefForms } from '@delfrance/data/admin/produtos';
import {
  INTEGRACAO_TIPO,
  contaDoLinkAmazon,
  ponteiroPaiDoVinculoAmazon,
  raizDoTitularAmazon,
  vinculoAmazonConta,
} from '@delfrance/schemas';

/**
 * Pure decisions of the Amazon anchor census (W11): which produtos lack an Amazon conta in
 * `integracoesComProduto`, and which `prodAmazon` links a person has to look at. The I/O is
 * `migrate.ts`. Runbook: `tools/migrations/amazon-integracoes-com-produto.README.md`.
 *
 * A Firestore import fires no trigger, so nothing derives the array for the migrated link docs.
 * The rule is the anchor trigger's: a conta belongs on the produto that holds the link and, one
 * hop up, on its root; a child never inherits its root's. Every reader is shared with the trigger,
 * so a gap reported here is a gap the guarded add confirms.
 *
 * - COUNTING link: a SKU, an existing produto and a conta of the Amazon `tipo`. It decides the
 *   array, whatever form its conta ref has.
 * - REACHED link: a counting link whose stored ref is one of the two forms the backends query.
 *   Only these own a SKU, and only these enter the other classes.
 *
 * SKUs, ASINs and ids compare with `===`: no trim, no case fold. Array membership is exact too, as
 * `array-contains` is: `'integracao/C1'` does not hold `C1`.
 */

/** The three masked reads. `caminho` is the link doc's full path. */
export interface EntradaDoCenso {
  readonly contas: ReadonlyArray<{ readonly id: string; readonly tipo: unknown }>;
  readonly vinculos: ReadonlyArray<{ readonly caminho: string; readonly dados: Dados }>;
  readonly produtos: ReadonlyArray<{ readonly id: string; readonly dados: Dados }>;
}
type Dados = Readonly<Record<string, unknown>>;

/** The slugs of the rows. The first two gate; a person reads the others. */
export const CLASSE = {
  ausente: 'amazon-ausente',
  campoInvalido: 'amazon-campo-invalido',
  igualAoPaiSku: 'amazon-vinculo-igual-ao-pai-sku',
  igualAoPaiAsin: 'amazon-vinculo-igual-ao-pai-asin',
  variosDonos: 'amazon-sku-com-varios-donos',
  variacaoComSkuDoPai: 'amazon-variacao-com-sku-do-pai',
  ponteiroIlegivel: 'amazon-ponteiro-ilegivel',
  ponteiroSumido: 'amazon-ponteiro-sumido',
  skuRepetidoNoErp: 'amazon-sku-repetido-no-erp',
  semProduto: 'amazon-sem-produto',
} as const;
export type Classe = (typeof CLASSE)[keyof typeof CLASSE];

/** One report row. `valor` is flat on purpose: the runbook opens the rows in a grid. */
export interface Achado {
  readonly classe: Classe;
  /** The link doc's path; the produto's for `amazon-campo-invalido`. */
  readonly caminho: string;
  readonly valor: {
    /** `null` only for `amazon-campo-invalido`, which is about a field and not about one conta. */
    readonly conta: string | null;
    readonly sku: string;
    readonly produto: string;
    readonly nome: string;
    readonly skuErp: string;
    /** How many existing produtos hold this conta + SKU: it decides when a person may unlink. */
    readonly donos: number;
    /**
     * The OTHER produtos whose link's parent pointer names a doc of this holder for this conta +
     * SKU: unlinking it breaks them.
     */
    readonly apontado: string;
    readonly detalhe: string;
  };
}

/** One guarded add. `titularId` is the produto whose link proves it: itself, or a root's child. */
export interface Adicao {
  readonly produtoId: string;
  readonly contaId: string;
  readonly titularId: string;
  readonly armazenado: unknown;
}

const contagemVazia = () => ({
  skus: [] as string[],
  vinculos: 0,
  raizesComVariacoes: new Set<string>(),
  semAsin: 0,
  semSituacao: 0,
  refForaDoPar: 0,
  sobrando: 0,
});

export type ResultadoDoCenso = ReturnType<typeof censar>;

/** A link as the classes read it. */
interface Vinculo {
  readonly caminho: string;
  readonly dados: Dados;
  readonly conta: string;
  readonly sku: string;
  readonly titular: string;
}

/** Code unit order, never locale order: the output must not depend on the machine. */
const comparar = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A stored value as one cell of text. */
const comoTexto = (v: unknown): string =>
  typeof v === 'string' ? v : v === null || v === undefined ? '' : JSON.stringify(v);

const somar = (mapa: Map<string, number>, chave: string) =>
  mapa.set(chave, (mapa.get(chave) ?? 0) + 1);

function obter<V>(mapa: Map<string, V>, chave: string, criar: () => V): V {
  let v = mapa.get(chave);
  if (v === undefined) mapa.set(chave, (v = criar()));
  return v;
}

/** The Amazon contas, sorted, an inactive one included. */
export function contasAmazon(contas: EntradaDoCenso['contas']): string[] {
  return contas
    .filter((c) => c.tipo === INTEGRACAO_TIPO.amazon)
    .map((c) => c.id)
    .sort(comparar);
}

/** The census over one corpus. Pure, total, and independent of the order of its inputs. */
export function censar(entrada: EntradaDoCenso) {
  const tipos = new Map(entrada.contas.map((c) => [c.id, c.tipo] as const));
  const porConta = new Map(contasAmazon(entrada.contas).map((c) => [c, contagemVazia()] as const));
  const vinculosLidos = [...entrada.vinculos].sort((a, b) => comparar(a.caminho, b.caminho));
  const linkPorCaminho = new Map(vinculosLidos.map((v) => [v.caminho, v.dados] as const));
  const produtosLidos = [...entrada.produtos].sort((a, b) => comparar(a.id, b.id));
  const produtos = new Map(produtosLidos.map((p) => [p.id, p.dados] as const));

  /* -- The families, and the ERP's own SKUs ---------------------------------- */
  const raizDe = (id: string) => raizDoTitularAmazon(id, { paiId: produtos.get(id)?.paiId });
  const filhosDe = new Map<string, string[]>();
  const produtosPorSku = new Map<string, string[]>();
  for (const { id, dados } of produtosLidos) {
    const raiz = raizDe(id);
    if (raiz !== null) obter(filhosDe, raiz, () => []).push(id);
    if (typeof dados.sku === 'string') obter(produtosPorSku, dados.sku, () => []).push(id);
  }
  /** A root with two or more children sells nothing of its own. */
  const temVariacoes = (id: string) => raizDe(id) === null && (filhosDe.get(id)?.length ?? 0) >= 2;

  /* -- 1. Every link: does it count, and do the backends reach it? ------------ */
  const alcancados: Vinculo[] = [];
  const orfaos: Vinculo[] = [];
  /** produto → conta → the titular whose link proves it. */
  const alcance = new Map<string, Map<string, string>>();
  const alcanceDe = (id: string) => obter(alcance, id, () => new Map<string, string>());
  const contaInvalida = new Map<string, number>();
  let [vinculos, semProduto, semSku] = [0, 0, 0];
  for (const { caminho, dados } of vinculosLidos) {
    if (!vinculoAmazonConta(dados)) {
      semSku += 1;
      continue;
    }
    const sku = dados.sku as string;
    // A doc's path and a parent pointer share one grammar: `produtos/<id>/prodAmazon/<doc>`.
    const doc = ponteiroPaiDoVinculoAmazon(caminho);
    const titular = doc.tipo === 'caminho' ? doc.produtoId : null;
    const conta = contaDoLinkAmazon(dados);
    const contagem = conta === null ? undefined : porConta.get(conta);
    const noPar =
      conta !== null &&
      contagem !== undefined &&
      contaRefForms(conta).some((forma) => forma === dados.contaAmazonOuterRef);

    if (titular === null || !produtos.has(titular)) {
      semProduto += 1;
      if (titular !== null && noPar) orfaos.push({ caminho, dados, conta, sku, titular });
      continue;
    }
    if (conta === null || contagem === undefined) {
      const motivo = conta === null ? 'ilegivel' : tipos.has(conta) ? 'outro-tipo' : 'inexistente';
      somar(contaInvalida, `id=${conta ?? '-'} motivo=${motivo}`);
      continue;
    }

    vinculos += 1;
    contagem.vinculos += 1;
    // The produto's own link wins (`set`) over a child's, and the first child in path order over
    // the next: the pick never depends on the order the links were read in.
    alcanceDe(titular).set(conta, titular);
    const raiz = raizDe(titular);
    if (raiz !== null) obter(alcanceDe(raiz), conta, () => titular);
    if (noPar) alcancados.push({ caminho, dados, conta, sku, titular });
    else contagem.refForaDoPar += 1;
  }

  /* -- 2. The owners of each conta + SKU, and who points at each link ---------- */
  /** A document id holds no `/`, so the first one ends the conta. */
  const chaveDe = (v: { conta: string | null; sku: string }) => `${v.conta}/${v.sku}`;
  /** conta/sku → owner → that owner's links: one entry per PRODUTO, never per doc. */
  const donosDe = new Map<string, Map<string, Vinculo[]>>();
  const apontadores = new Map<string, Set<string>>();
  for (const v of alcancados) {
    const donos = obter(donosDe, chaveDe(v), () => new Map<string, Vinculo[]>());
    obter(donos, v.titular, () => []).push(v);
    const ponteiro = ponteiroPaiDoVinculoAmazon(v.dados.produtoAmazonPaiOuterRef);
    if (ponteiro.tipo === 'caminho') {
      obter(apontadores, ponteiro.caminho, () => new Set<string>()).add(v.titular);
    }
  }

  const achados: Achado[] = [];
  const achar = (
    classe: Classe,
    v: Omit<Vinculo, 'dados' | 'conta'> & { readonly conta: string | null },
    detalhe: string,
    produto = v.titular,
  ): void => {
    // All the holder's docs for this SKU: the screen shows them as equal entries, and a person who
    // frees the SKU unlinks every one.
    const docs = donosDe.get(chaveDe(v))?.get(v.titular) ?? [v];
    const quem = new Set(docs.flatMap((d) => [...(apontadores.get(d.caminho) ?? [])]));
    quem.delete(v.titular);
    achados.push({
      classe,
      caminho: v.caminho,
      valor: {
        conta: v.conta,
        sku: v.sku,
        produto,
        nome: comoTexto(produtos.get(produto)?.nome),
        skuErp: comoTexto(produtos.get(produto)?.sku),
        donos: donosDe.get(chaveDe(v))?.size ?? 0,
        apontado: [...quem].sort(comparar).join(', '),
        detalhe,
      },
    });
  };

  /* -- 3. Each reached link, and the link its parent pointer names -------------- */
  /** Owners with their parent's SKU: they get their own row, so step 4 leaves them out. */
  const copiasDoPai = new Set<string>();
  for (const v of alcancados) {
    const { asin, listingStatus, issues, submitStatus, produtoAmazonPaiOuterRef } = v.dados;
    const contagem = porConta.get(v.conta)!;
    if ((asin ?? '') === '') contagem.semAsin += 1;
    if (Array.isArray(listingStatus) && listingStatus.length === 0) {
      if ((asin ?? issues ?? submitStatus ?? null) === null) contagem.semSituacao += 1;
    }
    const ponteiro = ponteiroPaiDoVinculoAmazon(produtoAmazonPaiOuterRef);
    if (ponteiro.tipo === 'ausente') continue;
    // Any walked doc is a target, a link that does not count included, as in the backends.
    const alvo = ponteiro.tipo === 'caminho' ? linkPorCaminho.get(ponteiro.caminho) : undefined;
    if (ponteiro.tipo === 'ilegivel') {
      achar(CLASSE.ponteiroIlegivel, v, comoTexto(produtoAmazonPaiOuterRef));
    } else if (alvo === undefined) {
      achar(CLASSE.ponteiroSumido, v, comoTexto(produtoAmazonPaiOuterRef));
    } else if (alvo.sku === v.sku) {
      copiasDoPai.add(`${v.titular}/${chaveDe(v)}`);
      achar(CLASSE.igualAoPaiSku, v, ponteiro.caminho);
    } else if (typeof asin === 'string' && asin !== '' && alvo.asin === asin) {
      achar(CLASSE.igualAoPaiAsin, v, ponteiro.caminho);
    }
  }

  /* -- 4. Each conta + SKU against its owners and the ERP's own SKUs ----------- */
  for (const [chave, porDono] of donosDe) {
    const donos = [...porDono.values()].map((docs) => docs[0]!);
    const unico = donos[0]!;
    porConta.get(unico.conta)!.skus.push(unico.sku);

    const emConflito = donos.filter((v) => !copiasDoPai.has(`${v.titular}/${chave}`));
    for (const v of emConflito.length >= 2 ? emConflito : []) {
      const outros = emConflito.filter((o) => o !== v).map((o) => o.titular);
      achar(CLASSE.variosDonos, v, outros.sort(comparar).join(', '));
    }
    for (const v of donos.filter((d) => temVariacoes(d.titular))) {
      porConta.get(v.conta)!.raizesComVariacoes.add(v.titular);
      for (const filho of filhosDe.get(v.titular)!) {
        if (produtos.get(filho)?.sku === v.sku) {
          achar(CLASSE.variacaoComSkuDoPai, v, v.titular, filho);
        }
      }
    }
    if (donos.length > 1 || temVariacoes(unico.titular)) continue;
    const familia = raizDe(unico.titular) ?? unico.titular;
    const repetidos = (produtosPorSku.get(unico.sku) ?? []).filter(
      (id) => (raizDe(id) ?? id) !== familia,
    );
    if (repetidos.length > 0) achar(CLASSE.skuRepetidoNoErp, unico, repetidos.join(', '));
  }
  for (const v of orfaos) if (!donosDe.has(chaveDe(v))) achar(CLASSE.semProduto, v, '');

  /* -- 5. Every produto's array ------------------------------------------------- */
  const plano: Adicao[] = [];
  /** Entries that are no `integracao` id, as JSON text → how many produtos hold each. */
  const ancoraSemConta = new Map<string, number>();
  for (const { id, dados } of produtosLidos) {
    const armazenado = dados.integracoesComProduto ?? null;
    const entradas = new Set<unknown>(Array.isArray(armazenado) ? armazenado : []);
    const devidas = [...(alcance.get(id) ?? [])].sort((a, b) => comparar(a[0], b[0]));
    for (const e of entradas) {
      if (typeof e !== 'string' || !tipos.has(e)) somar(ancoraSemConta, JSON.stringify(e));
      else if (porConta.has(e) && !alcance.get(id)?.has(e)) porConta.get(e)!.sobrando += 1;
    }
    if (armazenado === null || Array.isArray(armazenado)) {
      for (const [contaId, titularId] of devidas) {
        if (!entradas.has(contaId)) plano.push({ produtoId: id, contaId, titularId, armazenado });
      }
    } else if (devidas.length > 0) {
      // A union would overwrite the value, so it is never planned: a person fixes the field.
      const linha = { caminho: `produtos/${id}`, conta: null, sku: '', titular: id };
      achar(CLASSE.campoInvalido, linha, JSON.stringify(armazenado));
    }
  }

  for (const contagem of porConta.values()) contagem.skus.sort(comparar);
  achados.sort(
    (a, b) =>
      comparar(a.caminho, b.caminho) ||
      comparar(a.classe, b.classe) ||
      comparar(a.valor.produto, b.valor.produto),
  );
  return { achados, plano, porConta, contaInvalida, ancoraSemConta, vinculos, semProduto, semSku };
}

/* -------------------------------------------------------------------------- */
/*                                  Summary                                    */
/* -------------------------------------------------------------------------- */

export type MotivoDeRecusa = 'sem-contas-amazon' | 'sem-vinculos';

/** A refusal prints no figure: `0 0` on the wrong project would read as a pass. */
export const linhaDeRecusa = (motivo: MotivoDeRecusa) => `GATE amazon: NAO-AVALIADO ${motivo}`;

/** The one line the runbook decides on. `sem-produto` and `conta-invalida` do not gate. */
export function linhaDoGate(r: ResultadoDoCenso): string {
  if (r.porConta.size === 0) return linhaDeRecusa('sem-contas-amazon');
  if (r.vinculos === 0) return linhaDeRecusa('sem-vinculos');
  const ausente = r.plano.length;
  const campoInvalido = r.achados.filter((a) => a.classe === CLASSE.campoInvalido).length;
  const contaInvalida = [...r.contaInvalida.values()].reduce((a, b) => a + b, 0);
  return (
    `GATE amazon: ausente=${ausente} campo-invalido=${campoInvalido} ` +
    `contas-amazon=${r.porConta.size} vinculos=${r.vinculos} sem-produto=${r.semProduto} ` +
    `conta-invalida=${contaInvalida} => ${ausente + campoInvalido === 0 ? 'PASSA' : 'BLOQUEIA'}`
  );
}

/** Every count line, sorted inside each block. {@link linhaDoGate} comes after them. */
export function linhasDasContagens(r: ResultadoDoCenso): string[] {
  const porClasse = new Map<string, string[]>();
  for (const { contaId } of r.plano) {
    obter(porClasse, `${CLASSE.ausente} conta=${contaId}`, () => []).push('');
  }
  for (const { classe, valor } of r.achados) {
    obter(porClasse, `${classe} conta=${valor.conta ?? '-'}`, () => []).push(valor.sku);
  }
  /** Distinct SKUs; a row about a produto's array has none. */
  const distintos = (skus: readonly string[]) => new Set(skus.filter((s) => s !== '')).size;
  return [
    ...[...porClasse]
      .map(([k, s]) => `${k} linhas=${s.length} skus=${distintos(s)}`)
      .sort(comparar),
    ...[...r.porConta].map(
      ([conta, c]) =>
        `amazon conta=${conta} skus-vinculados=${c.skus.length} vinculos=${c.vinculos} ` +
        `raizes-com-variacoes=${c.raizesComVariacoes.size} sem-asin=${c.semAsin} ` +
        `sem-situacao=${c.semSituacao} ref-fora-do-par=${c.refForaDoPar} sobrando=${c.sobrando}`,
    ),
    ...[...r.contaInvalida]
      .map(([k, n]) => `amazon conta-invalida ${k} vinculos=${n}`)
      .sort(comparar),
    ...[...r.ancoraSemConta]
      .map(([e, n]) => `amazon ancora-sem-conta entrada=${e} produtos=${n}`)
      .sort(comparar),
    `amazon sem-sku=${r.semSku}`,
  ];
}
