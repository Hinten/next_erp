/**
 * The User-Products republish pre-flight for ML's **21/12/2026** change: from
 * that date `PUT /items/{id}` answers an error when it edits a grouping attribute
 * ("atributo de agrupamento" — PARENT_PK, CHILD_PK or custom) on a listing
 * created in or migrated to User Products (DevCenter news of 09/12/2026,
 * reference `pt_br/preco-variacao`; the classification lives in
 * `@delfrance/integrations-mercado-livre`'s `userProductGrouping.ts`).
 *
 * Every member republish IS such a PUT, so the fan-out now does two things:
 *
 *  1. **Stops sending them.** `buildUserProductItemPayload` drops every grouping
 *     attribute from an update body, given the classification read here.
 *  2. **Refuses a republish that means to CHANGE one** — before any write. Without
 *     this, step 1 would turn the operator's edit (a renamed cor, a new marca, an
 *     edited parent sku) into a 200 that changed nothing, which is worse than the
 *     loud rejection ML would have answered.
 *
 * ⚠️ Routing the change through the família resources ML names instead
 * (`PUT /user-products-families/{id}` for PARENT_PK, `…/user-products` for
 * CHILD_PK/custom, asynchronous and all-members-or-nothing) is deliberately NOT
 * done here: ML asks for it to be validated against a test user first, and a
 * wrong body there moves members between famílias (`family_id.collision`). The
 * refusal tells the operator what to align instead.
 *
 * Cost: one `GET /items/{id}` per member being UPDATED plus one
 * `GET /user-products-families/{id}` per distinct família — paid only on a
 * republish, which is operator-triggered. `getItem` rather than the multiget
 * because it is the read that sends `include_attributes=all`, the one the
 * importer already relies on to see the custom characteristics echoed back.
 */
import {
  type MercadoLivreApi,
  type MlAttribute,
  type MlItem,
  USER_PRODUCT_GROUPING_FLOOR,
  type UserProductGrouping,
  attributeToMercadoLivre,
  groupingFromFamily,
  isGroupingAttribute,
} from '@delfrance/integrations-mercado-livre';

/** One member the fan-out is about to `PUT`, with what it means to send. */
export interface MembroParaAtualizar {
  /** The variation child produto id. */
  produtoId: string;
  /** Its live ML item id. */
  itemId: string;
  /** The member's FULL attribute list — `userProductMemberAttributes`, i.e. what a create would send. */
  pretendidos: readonly MlAttribute[];
  /** The member's own variation axes — grouping whatever the família record says. */
  eixos: readonly MlAttribute[];
}

/** A grouping attribute whose intended value is not the one ML holds. */
export interface DivergenciaAgrupamento {
  produtoId: string;
  itemId: string;
  /** The attribute as an operator reads it: ML's name when known, else the id / custom name. */
  atributo: string;
  /** ML's current value, as text; null = ML holds none. */
  valorMl: string | null;
  /** The ERP's intended value, as text; null = the ERP sends none. */
  valorErp: string | null;
}

export interface AgrupamentoPreparado {
  /** Per member item id — what to hand `buildUserProductItemPayload` as `grouping`. */
  porItem: Map<string, UserProductGrouping>;
  divergencias: DivergenciaAgrupamento[];
}

type AtributoAtual = NonNullable<MlItem['attributes']>[number];

/**
 * Read each member's live item and its família record, classify, and compare.
 *
 * Sequential, like the fan-out it guards. Any `MercadoLivreError` propagates: the
 * caller is inside publish's `try`, which stamps it on the parent link — a failed
 * read is NOT "no grouping", and publishing on the floor alone after a 5xx would
 * send exactly the attributes ML is about to refuse.
 *
 * ⚠️ The ONLY floor-alone case is a member ML returns with no `family_id` at all
 * (a family of one can arrive that way — see the importer's golden tests). There
 * is no família record to read, so the id-less customs, `ITEM_CONDITION` and the
 * member's own axes are what is stripped and compared.
 *
 * ⚠️ ML's live values are BOTH arrays: a User-Products member carries its
 * variation identity (SIZE/COLOR, a custom grupo) in the ROOT
 * `attribute_combinations` — what `mapUpMemberToImport` reads — and the rest in
 * `attributes`. Comparing `attributes` alone reads an unchanged axis as ABSENT
 * and refuses every republish of an imported família. The combinations go
 * FIRST, so an axis present in both is judged against the variation identity.
 */
export async function prepararAgrupamento(
  api: Pick<MercadoLivreApi, 'getItem' | 'getUserProductFamilyDetail'>,
  membros: readonly MembroParaAtualizar[],
): Promise<AgrupamentoPreparado> {
  const porFamilia = new Map<string, UserProductGrouping>();
  const porItem = new Map<string, UserProductGrouping>();
  const divergencias: DivergenciaAgrupamento[] = [];

  for (const membro of membros) {
    const item = await api.getItem(membro.itemId);
    const familyId = item.family_id != null ? String(item.family_id) : null;
    let grouping: UserProductGrouping;
    if (familyId == null || familyId === '') {
      console.warn(
        '[mercado-livre] publish: membro sem family_id — agrupamento só pelo piso estrutural',
        { produtoId: membro.produtoId, itemId: membro.itemId },
      );
      grouping = USER_PRODUCT_GROUPING_FLOOR;
    } else {
      const cached = porFamilia.get(familyId);
      grouping = cached ?? groupingFromFamily(await api.getUserProductFamilyDetail(familyId));
      porFamilia.set(familyId, grouping);
    }
    porItem.set(membro.itemId, grouping);
    const atuais = [...(item.attribute_combinations ?? []), ...(item.attributes ?? [])];
    divergencias.push(...divergenciasDoMembro(membro, atuais, grouping));
  }

  return { porItem, divergencias };
}

/**
 * The grouping attributes this member means to send whose value ML does not
 * already hold. Pure. Only what the ERP SENDS is compared: a grouping attribute
 * ML holds and the ERP does not send is left alone by the PUT anyway (ML merges
 * `attributes` by id), so it is no edit.
 */
export function divergenciasDoMembro(
  membro: MembroParaAtualizar,
  atuais: readonly AtributoAtual[],
  grouping: UserProductGrouping,
): DivergenciaAgrupamento[] {
  const eixos = new Set(membro.eixos.flatMap((a) => (a.id != null ? [a.id] : [])));
  const out: DivergenciaAgrupamento[] = [];
  for (const pretendido of membro.pretendidos) {
    const agrupa =
      isGroupingAttribute(pretendido, grouping) ||
      (pretendido.id != null && eixos.has(pretendido.id));
    if (!agrupa) continue;
    const enviado = attributeToMercadoLivre(pretendido) as {
      value_id?: string | null;
      value_name?: string | null;
    };
    const atual = atributoAtual(pretendido, atuais);
    if (mesmoValorDeAtributoMl(enviado, atual)) continue;
    out.push({
      produtoId: membro.produtoId,
      itemId: membro.itemId,
      atributo: atual?.name ?? pretendido.name ?? pretendido.id ?? '(sem nome)',
      valorMl: textoDoValor(atual),
      valorErp: textoDoValor(enviado),
    });
  }
  return out;
}

/**
 * ML's live entry for the attribute the ERP means to send: by id, or — for an
 * id-less custom — by NAME among ML's id-less entries, folded exactly like the
 * importer's `skuPaiFromAttributes` (trim + lower-case). ML's own attributes
 * always carry an id, so a custom can never match one of them.
 */
export function atributoAtual<T extends { id?: string | null; name?: string | null }>(
  pretendido: MlAttribute,
  atuais: readonly T[],
): T | undefined {
  if (pretendido.id != null && pretendido.id !== '') {
    return atuais.find((a) => a.id === pretendido.id);
  }
  const alvo = pretendido.name?.trim().toLowerCase();
  if (alvo == null || alvo === '') return undefined;
  return atuais.find(
    (a) => a.id == null && typeof a.name === 'string' && a.name.trim().toLowerCase() === alvo,
  );
}

/**
 * Does ML already hold the value the ERP means to send? The fold that decides
 * whether a grouping attribute is being EDITED — a `false` refuses the republish,
 * a `true` lets the attribute be dropped from the PUT as unchanged.
 *
 * - Both sides carry a `value_id` → equal iff the ids are equal. An id is ML's
 *   own canonical value, so two ids are two values even when their names read
 *   alike (the message shows both ids for exactly that case).
 * - Otherwise the `value_name`s, folded by trim, inner-whitespace collapse and
 *   pt-BR lower-casing — ML canonicalises a typed value's capitalisation when it
 *   matches one of its own (`azul` comes back as `Azul`). Names can only PROVE
 *   equality when BOTH sides carry one: an id on one side with no name on the
 *   other (an id-only value, or the editor's N/A — `attributeToMercadoLivre` sends
 *   `{ value_id: '-1', value_name: null }`) has nothing to compare, so it is NOT
 *   equal — folding both missing names to "equal" let an N/A or id-only edit
 *   against an attribute ML lacks through as "unchanged", and the builder then
 *   dropped it from the PUT in silence.
 * - Nothing on either side (no id, no name) is equal; a value on one side only
 *   is not.
 *
 * ⚠️ NEAR-MISSES that must stay DISTINCT, pinned in `agrupamentoUp.test.ts`:
 * accents (`Pêssego` ≠ `Pessego`), a longer value (`Azul` ≠ `Azul Marinho`),
 * sizes (`P` ≠ `PP`), decimals (`38` ≠ `38,5`) and leading zeros (`01` ≠ `1`).
 * Folding any of those would let a real edit through as "unchanged" — and the
 * builder would then drop it from the PUT in silence (#1372's failure, here).
 */
export function mesmoValorDeAtributoMl(
  enviado: { value_id?: string | null; value_name?: string | null },
  atual: { value_id?: string | null; value_name?: string | null } | undefined,
): boolean {
  const idEnviado = vazioParaNull(enviado.value_id);
  const idAtual = vazioParaNull(atual?.value_id);
  if (idEnviado != null && idAtual != null) return idEnviado === idAtual;
  const nomeEnviado = dobrarNome(enviado.value_name);
  const nomeAtual = dobrarNome(atual?.value_name);
  if (nomeEnviado == null || nomeAtual == null) {
    // No pair of names to establish equivalence: equal only when NEITHER side
    // holds anything at all — an id alone on one side is a value, not a blank.
    return nomeEnviado == null && nomeAtual == null && idEnviado == null && idAtual == null;
  }
  return nomeEnviado === nomeAtual;
}

function vazioParaNull(v: string | null | undefined): string | null {
  if (v == null) return null;
  const t = v.trim();
  return t === '' ? null : t;
}

function dobrarNome(v: string | null | undefined): string | null {
  const t = vazioParaNull(v);
  return t == null ? null : t.replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
}

function textoDoValor(
  v: { value_id?: string | null; value_name?: string | null } | undefined,
): string | null {
  if (v == null) return null;
  const nome = vazioParaNull(v.value_name);
  const id = vazioParaNull(v.value_id);
  // ML's "does not apply" — what the editor's N/A sends as an id with no name.
  if (nome == null && id === '-1') return 'N/A';
  if (nome != null && id != null) return `${nome} (id ${id})`;
  return nome ?? (id != null ? `id ${id}` : null);
}

/** How many item ids one grouped line names before it says "+N". */
const ITENS_POR_LINHA = 5;

/**
 * The operator-facing refusal, for `MercadoLivrePublishError`'s `issues`. One
 * line per distinct (attribute, ML value, ERP value) — a marca changed on a
 * 30-member família is ONE line naming its listings, not 30.
 */
export function mensagensDeDivergencia(divergencias: readonly DivergenciaAgrupamento[]): string[] {
  const linhas = new Map<string, { d: DivergenciaAgrupamento; itens: string[] }>();
  for (const d of divergencias) {
    const chave = JSON.stringify([d.atributo, d.valorMl, d.valorErp]);
    const linha = linhas.get(chave) ?? { d, itens: [] };
    if (!linha.itens.includes(d.itemId)) linha.itens.push(d.itemId);
    linhas.set(chave, linha);
  }
  const detalhes = [...linhas.values()].map(({ d, itens }) => {
    const mostrados = itens.slice(0, ITENS_POR_LINHA).join(', ');
    const resto = itens.length > ITENS_POR_LINHA ? ` e mais ${itens.length - ITENS_POR_LINHA}` : '';
    return (
      `${d.atributo}: no Mercado Livre ${aspas(d.valorMl)}, no ERP ${aspas(d.valorErp)} ` +
      `(${mostrados}${resto})`
    );
  });
  return [
    'A partir de 21/12/2026 o Mercado Livre não aceita mais que a republicação de um anúncio ' +
      'User Products altere os atributos que definem a família (marca, modelo, cor, tamanho e ' +
      'características personalizadas, como o "Código de referência"). Nenhum anúncio foi ' +
      'alterado. Para republicar, deixe estes valores no ERP iguais aos do Mercado Livre; para ' +
      'mudá-los de fato, altere-os no Mercado Livre e depois no ERP:',
    ...detalhes,
  ];
}

function aspas(v: string | null): string {
  return v == null ? '(sem valor)' : `"${v}"`;
}
