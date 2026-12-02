/**
 * Pure transform for the pedido `itens` key cleanup: re-key the legacy
 * `produtos/<id>` map keys by the bare produto id, and give every legacy item
 * the `produtoUid` the app writes on it.
 *
 * ---- Why the legacy data looks like this. The Flutter app keyed
 * `pedido.itens` (and the inner maps of `itensDevolvidos`) by whatever its
 * produto picker returned, which on many documents is the produto's document
 * PATH. It tolerated that on read — `.old/packages/pedido/lib/src/models.dart`
 * `itensAsList` does `item.key.split("/").last` — and it never persisted the
 * item's own `produtoUid` (`@JsonKey(ignore: true)`, absent from
 * `models.g.dart`), so the key is the only link from a legacy line to its
 * produto. This app writes bare keys AND a `produtoUid` on every item
 * (`apps/web/.../regroupItens.ts`), and its readers expect that: the pedido
 * editor hands the key to `doc()` and crashes on a path ("odd number of
 * segments", found on the migration rehearsal); the stock sync reads only
 * `item.produtoUid`, so a legacy line moves no stock.
 *
 * ---- Why a migration and not a tolerant reader: `tools/migrations/README.md`.
 * Seven readers bypass `pedidoSchema` and read these keys raw, one of them a
 * server-side Firestore pipeline that no read-side fold can reach.
 *
 * ---- What it writes, per map (`itens`, and each inner map of
 * `itensDevolvidos`):
 *  - every key goes through {@link produtoIdDaChaveDeItens};
 *  - two keys that fold to the same id have their lists CONCATENATED in the
 *    map's own entry order — a line is never dropped;
 *  - an item with no usable `produtoUid` (absent, `null`, `''`) gets the folded
 *    key, unless the key is an unbound sentinel (`'NONE'` / `''`);
 *  - an item `produtoUid` that is itself a produto path is folded the same way.
 *
 * ---- What it never writes (reported as skips instead): a key that contains
 * `/` but is not a produto path, an item whose `produtoUid` names a DIFFERENT
 * produto than its key, a list or item of an unexpected type, and an
 * `itensIds` that disagrees with the folded keys. Each of those is a question
 * for a human, not a shape to normalise.
 */

/** The unbound-line sentinels: a key that names no produto. */
const SEM_PRODUTO = new Set(['', 'NONE']);

/**
 * The produto id a pedido `itens` map KEY names.
 *
 * Equal: `produtos/<id>`, `documents/produtos/<id>` and `<id>` all name produto
 * `<id>`. The `documents/` form is the canonical outer-ref encoding the same
 * corpus uses for every other reference, and no Firestore id can contain `/`,
 * so neither prefix can collide with a real id.
 *
 * Distinct (returned verbatim): a bare id, `'NONE'`, `''`, an id that merely
 * contains `produtos` (`produtosX`, `meus-produtos/x`), another collection's
 * path (`clientes/x`), and anything that is not exactly one segment after the
 * prefix (`produtos/`, `produtos/a/b`). Folding any of those would bind a line
 * to a produto it does not name.
 */
export function produtoIdDaChaveDeItens(chave: string): string {
  const m = /^(?:documents\/)?produtos\/([^/]+)$/.exec(chave);
  return m ? m[1]! : chave;
}

/**
 * The ONLY fields {@link planejarPedido} reads — and therefore the walk's
 * `.select()` projection in `migrate.ts`. A field the plan reads but the
 * projection omits would be silently absent; `transform.test.ts` pins the list.
 */
export const CAMPOS_PLANO = ['itens', 'itensDevolvidos', 'itensIds'] as const;

/** Something the plan saw and deliberately did NOT change. */
export interface Aviso {
  /** Dotted location inside the pedido, for the JSONL (`itens.<key>.0.produtoUid`). */
  campo: string;
  valor: unknown;
  motivo: string;
}

/** Counters for the run summary — what kind of change each document got. */
export interface Contagem {
  chavesNormalizadas: number;
  chavesColapsadas: number;
  produtoUidPreenchidos: number;
  produtoUidNormalizados: number;
}

/** One pedido's plan: the WHOLE replacement value of each field that changes. */
export interface PlanoPedido {
  /** Field → its full new value. Empty when the pedido already has the app's shape. */
  patch: Partial<Record<'itens' | 'itensDevolvidos', Record<string, unknown>>>;
  avisos: Aviso[];
  contagem: Contagem;
}

function ehObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function contagemVazia(): Contagem {
  return {
    chavesNormalizadas: 0,
    chavesColapsadas: 0,
    produtoUidPreenchidos: 0,
    produtoUidNormalizados: 0,
  };
}

/** One item, given the folded key of the list it sits in. */
function planejarItem(
  item: unknown,
  chave: string,
  campo: string,
  avisos: Aviso[],
  contagem: Contagem,
): { valor: unknown; mudou: boolean } {
  if (!ehObjeto(item)) {
    avisos.push({ campo, valor: item, motivo: 'item que não é um objeto — deixado como está' });
    return { valor: item, mudou: false };
  }
  const atual = item.produtoUid;

  if (typeof atual === 'string' && atual !== '') {
    const dobrado = produtoIdDaChaveDeItens(atual);
    if (!SEM_PRODUTO.has(chave) && dobrado !== chave) {
      avisos.push({
        campo: `${campo}.produtoUid`,
        valor: atual,
        motivo: `produtoUid do item difere da chave "${chave}" — nenhum dos dois alterado`,
      });
      // Left exactly as stored, path form included: folding it would hand the
      // stock sync (which reads `produtoUid`) a usable reference to a produto
      // other than the one NF-e resolves from the key — the very disagreement
      // this skip reserves for a human.
      return { valor: item, mudou: false };
    }
    if (dobrado === atual) return { valor: item, mudou: false };
    contagem.produtoUidNormalizados += 1;
    return { valor: { ...item, produtoUid: dobrado }, mudou: true };
  }

  if (atual != null && atual !== '') {
    avisos.push({
      campo: `${campo}.produtoUid`,
      valor: atual,
      motivo: 'produtoUid que não é texto — deixado como está',
    });
    return { valor: item, mudou: false };
  }

  // Absent, null or '': the key is the only link (Flutter never stored it).
  if (SEM_PRODUTO.has(chave) || chave.includes('/')) return { valor: item, mudou: false };
  contagem.produtoUidPreenchidos += 1;
  return { valor: { ...item, produtoUid: chave }, mudou: true };
}

/**
 * Plan one `Record<produto, ItemDoPedido[]>` map. `null` when `raw` is not a
 * map at all (nothing to plan — the field is absent or of a shape this pass
 * does not own).
 */
export function planejarMapa(
  raw: unknown,
  campo: string,
  avisos: Aviso[],
  contagem: Contagem,
): { valor: Record<string, unknown>; mudou: boolean } | null {
  if (!ehObjeto(raw)) return null;
  const valor: Record<string, unknown> = {};
  let mudou = false;

  for (const [chaveBruta, lista] of Object.entries(raw)) {
    const chave = produtoIdDaChaveDeItens(chaveBruta);
    if (chave !== chaveBruta) {
      contagem.chavesNormalizadas += 1;
      mudou = true;
    } else if (chave.includes('/')) {
      avisos.push({
        campo: `${campo}.${chaveBruta}`,
        valor: chaveBruta,
        motivo: 'chave com "/" que não é produtos/<id> — deixada como está',
      });
    }

    let novaLista: unknown = lista;
    if (Array.isArray(lista)) {
      novaLista = lista.map((item, i) => {
        const r = planejarItem(item, chave, `${campo}.${chaveBruta}.${i}`, avisos, contagem);
        if (r.mudou) mudou = true;
        return r.valor;
      });
    } else {
      avisos.push({
        campo: `${campo}.${chaveBruta}`,
        valor: lista,
        motivo: 'lista que não é um array — deixada como está',
      });
    }

    if (!(chave in valor)) {
      valor[chave] = novaLista;
      continue;
    }
    // A path key and its bare id both stored: keep every line, in entry order.
    const anterior = valor[chave];
    if (Array.isArray(anterior) && Array.isArray(novaLista)) {
      valor[chave] = [...(anterior as unknown[]), ...(novaLista as unknown[])];
      contagem.chavesColapsadas += 1;
      mudou = true;
    } else {
      // Cannot merge a non-array: refuse the whole map rather than lose a side.
      avisos.push({
        campo: `${campo}.${chaveBruta}`,
        valor: lista,
        motivo: `colide com "${chave}" e uma das listas não é um array — mapa inteiro deixado como está`,
      });
      return { valor: raw, mudou: false };
    }
  }
  return { valor, mudou };
}

/** The folded, bound keys of a planned `itens` map — what `itensIds` should list. */
function idsEsperados(itens: Record<string, unknown>): string[] {
  return Object.keys(itens).filter((k) => !SEM_PRODUTO.has(k));
}

/** Plan one pedido. Reads only {@link CAMPOS_PLANO}. */
export function planejarPedido(data: Record<string, unknown>): PlanoPedido {
  const avisos: Aviso[] = [];
  const contagem = contagemVazia();
  const patch: PlanoPedido['patch'] = {};

  const itens = planejarMapa(data.itens, 'itens', avisos, contagem);
  if (itens?.mudou) patch.itens = itens.valor;

  if (ehObjeto(data.itensDevolvidos)) {
    // Only the INNER keys are produto keys. The outer key is the origin
    // pedido's bare id (legacy `itensDevolvidosFromPedidoView` splits it off an
    // instance id) or 'NONE', and stays as stored.
    const devolvidos: Record<string, unknown> = {};
    let mudou = false;
    for (const [origem, porProduto] of Object.entries(data.itensDevolvidos)) {
      const r = planejarMapa(porProduto, `itensDevolvidos.${origem}`, avisos, contagem);
      devolvidos[origem] = r ? r.valor : porProduto;
      if (r?.mudou) mudou = true;
    }
    if (mudou) patch.itensDevolvidos = devolvidos;
  }

  // `itensIds` is the queryable projection of the keys. Legacy writes it bare,
  // so after the re-key the two should agree; a disagreement is reported, not
  // "fixed" — which side is right is not this pass's call.
  if (itens && Array.isArray(data.itensIds)) {
    const esperados = new Set(idsEsperados(itens.valor));
    // A sentinel in `itensIds` is noise, not a disagreement about produtos.
    const atuais = new Set(
      (data.itensIds as unknown[]).filter((id) => !(typeof id === 'string' && SEM_PRODUTO.has(id))),
    );
    const iguais = esperados.size === atuais.size && [...esperados].every((id) => atuais.has(id));
    if (!iguais) {
      avisos.push({
        campo: 'itensIds',
        valor: data.itensIds,
        motivo: `itensIds difere das chaves de itens (${[...esperados].join(', ') || 'nenhuma'}) — não alterado`,
      });
    }
  }

  return { patch, avisos, contagem };
}
