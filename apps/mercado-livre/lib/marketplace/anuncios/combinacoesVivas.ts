/**
 * The LIVE `attribute_combinations` of a legacy `variations[]` listing, on a
 * republish.
 *
 * ---- The problem
 *
 * Mercado Livre refuses a `PUT /items/{id}` that changes the combination (cor,
 * tamanho…) of a variation that already sold: cause
 * `item.variations.attribute_combinations.invalid.has_bids`. Publish used to
 * rebuild every combination from the ERP's `grupoDeVariacoes` and send it, and
 * the ERP's option name is not always the listing's value — the importer links
 * them loosely (`matchVariante`: `Branca` ↔ `Branco`). So a republish that only
 * changed the description could read as an edit of the variation.
 *
 * ---- The rule
 *
 * A variation ML already has keeps ITS combination, whatever the ERP says. The
 * payload builder sends none for it (`buildItemPayload`), and the live values
 * read here take the ERP's place everywhere publish reasons about them: the
 * parent-attribute prune and the checks across variations. Only a variation
 * being ADDED sends a combination, aligned with the live ones by
 * {@link alinharVariacaoNova}.
 *
 * ⚠️ Not sending them, rather than echoing them back, also settles the race
 * between our read and our PUT (root `CLAUDE.md` rule 7, tier 0): a combination
 * edited on ML in that window has nothing of ours to be overwritten by.
 *
 * Pure: no Firestore, no ML call, no clock. `publish.ts` owns the read, and a
 * read that fails or answers something unusable stops the publish. It never
 * falls back to the ERP's combinations.
 */
import type { MlAttribute, MlItem } from '@delfrance/integrations-mercado-livre';

import { matchVariante } from '../importacao/taxonomiaCore';
import { atributoAtual, mesmoValorDeAtributoMl } from './agrupamentoUp';
import type { PublishVariationChild } from './publishCore';
import { idDaVariacao } from './variacoesFantasma';

type VariacaoViva = NonNullable<MlItem['variations']>[number];

/**
 * Attach to each child ML already has its live variation id (in ML's own type)
 * and its live combination. A child with no stored id is NEW and returns as is.
 *
 * The array keeps its length: ML DELETES every live variation the PUT omits
 * (`estoque/variacoesReconciliacao.ts`), so a child that cannot be matched is an
 * issue that stops the publish, never a dropped entry.
 */
export function vincularVariacoesVivas(
  variations: readonly PublishVariationChild[],
  item: MlItem,
  issues: string[],
): PublishVariationChild[] {
  const vivas = new Map<string, VariacaoViva>();
  for (const v of item.variations ?? []) {
    const id = idDaVariacao(v.id);
    if (id != null) vivas.set(id, v);
  }
  // Same discriminator the stock send uses for "no longer a legacy listing".
  const deixouDeSerLegado = item.family_name != null || vivas.size === 0;

  let modeloDivergente = false;
  const out = variations.map((child) => {
    const id = idDaVariacao(child.mlVariationId);
    if (id == null) return child;
    const nome = child.produto.nome;
    const viva = vivas.get(id);
    if (viva == null) {
      if (deixouDeSerLegado) modeloDivergente = true;
      else {
        issues.push(
          `a variação "${nome}" (${id}) não existe mais no anúncio do Mercado Livre. ` +
            `Se ela foi excluída lá de propósito, exclua-a também do produto no ERP; ` +
            `se não, importe o anúncio de novo antes de publicar`,
        );
      }
      return child;
    }
    const combinacoesVivas = lerCombinacoes(viva);
    if (combinacoesVivas == null) {
      issues.push(
        `o Mercado Livre não informou os atributos (cor, tamanho…) atuais da variação ` +
          `"${nome}" (${id}), necessários para republicar sem alterá-los — tente novamente`,
      );
      return child;
    }
    return { ...child, mlVariationId: viva.id ?? child.mlVariationId, combinacoesVivas };
  });
  if (modeloDivergente) {
    // Not named "User Products" on purpose: apps/web files any issue with those
    // words under the conta (`publishIssues.ts`), and the fix is on the anúncio.
    issues.push(
      'o anúncio no Mercado Livre não tem mais as variações que o ERP conhece. O Mercado Livre ' +
        'pode ter mudado o formato dele — importe o anúncio de novo antes de publicar',
    );
  }
  return out;
}

/**
 * One live variation's combination, or null when ML's answer cannot be used: no
 * entry at all, or one naming no attribute. An absent `id` is ML's custom
 * characteristic, identified by `name`.
 */
function lerCombinacoes(viva: VariacaoViva): MlAttribute[] | null {
  const lidas = viva.attribute_combinations ?? [];
  if (lidas.length === 0) return null;
  const out: MlAttribute[] = [];
  for (const a of lidas) {
    const attr: MlAttribute = {};
    if (a.id) attr.id = a.id;
    if (a.name) attr.name = a.name;
    if (attr.id == null && attr.name == null) return null;
    if (a.value_id != null) attr.value_id = a.value_id;
    if (a.value_name != null) attr.value_name = a.value_name;
    out.push(attr);
  }
  return out;
}

/**
 * The issue for a published variation whose live SIZE is not the size of the
 * chart row it binds, or null.
 *
 * ML flags that mismatch (cause 2615). The old answer was to send the row's SIZE
 * over the live one, which is exactly the change ML refuses once the variation
 * sold. So publish stops and names both sizes.
 *
 * Only a PROVEN difference stops it: equal ids, equal names or a side with no
 * name to compare all go to ML, which has the last word.
 */
export function problemaDeTamanhoVivo(
  nome: string,
  vivas: readonly MlAttribute[],
  tamanhoDaGuia: { value_id?: string | null; value_name?: string | null },
): string | null {
  const vivo = vivas.find((a) => a.id === 'SIZE');
  if (vivo?.value_name == null || tamanhoDaGuia.value_name == null) return null;
  if (mesmoValorDeAtributoMl(tamanhoDaGuia, vivo)) return null;
  const soNome = (a: { value_name?: string | null }) => ({ value_name: a.value_name });
  if (mesmoValorDeAtributoMl(soNome(tamanhoDaGuia), soNome(vivo))) return null;
  return (
    `a variação "${nome}" está no Mercado Livre com o tamanho "${vivo.value_name}", mas a linha ` +
    `dela na tabela de medidas é "${tamanhoDaGuia.value_name}". A publicação não muda o tamanho ` +
    `de uma variação já publicada — deixe os dois iguais na tabela de medidas ou no Mercado Livre`
  );
}

/** A variation ML already has: what the ERP would have sent, and what ML holds. */
export interface VariacaoPublicada {
  nome: string;
  /** The ERP's own combination. Only pairs an ERP option with its live value. */
  doErp: readonly MlAttribute[];
  vivas: readonly MlAttribute[];
}

/**
 * The combination of a variation being ADDED beside published ones.
 *
 *  1. **Same attributes.** ML rejects the whole item when variations combine
 *     different sets, and the live set can no longer change. A missing or extra
 *     attribute is an issue.
 *  2. **Same spelling.** A value ML already shows is sent as ML spells it, or a
 *     new size of the same shirt would open a second colour. Either ML holds
 *     that very value, or a published sibling with the SAME ERP value shows
 *     which live value it became.
 *
 * ⚠️ The sibling's live value is taken only when the importer would link the two
 * names (`matchVariante`). Beyond that nothing says whether the option was
 * renamed or the sibling was moved to another option in the ERP, and guessing
 * would publish a blue shirt as black. So it is an issue naming both values.
 *
 * Returns null when it raised an issue.
 */
export function alinharVariacaoNova(
  nova: { nome: string; combos: readonly MlAttribute[] },
  publicadas: readonly VariacaoPublicada[],
  issues: string[],
): MlAttribute[] | null {
  const referencia = publicadas[0]!.vivas;
  const usados = new Set<MlAttribute>();
  const alinhados = nova.combos.map((doErp) => {
    const atributo = atributoVivo(doErp, referencia);
    // Two ERP groups on ONE live attribute: the second is an extra, never a
    // second entry for the same attribute.
    if (atributo == null || usados.has(atributo)) return { doErp, atributo: undefined };
    usados.add(atributo);
    return { doErp, atributo };
  });
  const faltando = referencia.filter((a) => !usados.has(a));
  const sobrando = alinhados.filter((a) => a.atributo == null).map((a) => a.doErp);
  if (faltando.length > 0 || sobrando.length > 0) {
    const partes = [
      ...(faltando.length > 0 ? [`falta ${faltando.map(rotulo).join(', ')}`] : []),
      ...(sobrando.length > 0 ? [`sobra ${sobrando.map(rotulo).join(', ')}`] : []),
    ];
    issues.push(
      `a nova variação "${nova.nome}" precisa combinar os mesmos atributos das já publicadas no ` +
        `Mercado Livre (${referencia.map(rotulo).join(', ')}): ${partes.join('; ')}`,
    );
    return null;
  }

  let recusada = false;
  const out = alinhados.map(({ doErp, atributo }) => {
    const identidade: MlAttribute =
      atributo!.id != null ? { id: atributo!.id } : { name: atributo!.name };
    const enviar = (valor: MlAttribute): MlAttribute => ({
      ...identidade,
      ...(valor.value_id != null ? { value_id: valor.value_id } : {}),
      ...(valor.value_name != null ? { value_name: valor.value_name } : {}),
    });

    const doMesmoAtributo = publicadas.flatMap((p) => {
      const vivo = atributoVivo(doErp, p.vivas);
      return vivo ? [{ publicada: p, vivo }] : [];
    });
    const jaNoAnuncio = doMesmoAtributo.find(({ vivo }) => mesmoValorDeAtributoMl(doErp, vivo));
    if (jaNoAnuncio) return enviar(jaNoAnuncio.vivo);

    const irmas = doMesmoAtributo.filter(({ publicada }) => {
      const valorDaIrma = atributoAtual(doErp, publicada.doErp);
      return valorDaIrma != null && mesmoValorDeAtributoMl(doErp, valorDaIrma);
    });
    if (irmas.length === 0) return enviar(doErp);
    const mesmaGrafia = irmas.find(({ vivo }) => importadorVincularia(doErp, vivo));
    if (mesmaGrafia) return enviar(mesmaGrafia.vivo);

    const { publicada, vivo } = irmas[0]!;
    issues.push(
      `a nova variação "${nova.nome}" usa ${rotulo(atributo!)} "${valorLegivel(doErp)}", mas a ` +
        `variação "${publicada.nome}", com o mesmo valor no ERP, está no Mercado Livre como ` +
        `"${valorLegivel(vivo)}" — deixe os dois iguais antes de incluir a nova variação`,
    );
    recusada = true;
    return doErp;
  });
  return recusada ? null : out;
}

/**
 * The live attribute an ERP combination entry stands for.
 *
 * An ERP group whose doc id is not an ML attribute id sends an id-LESS entry, yet
 * the importer links such a group to ML's own attribute by exact name
 * (`matchGrupo`: a group "Sabor" ↔ `{ id: 'FLAVOR', name: 'Sabor' }`). So an
 * id-less entry with no id-less match falls back to that same rule.
 *
 * ⚠️ Kept out of `atributoAtual`: the User Products pre-flight relies on a custom
 * attribute never matching one of ML's own.
 */
function atributoVivo(doErp: MlAttribute, vivas: readonly MlAttribute[]): MlAttribute | undefined {
  const direto = atributoAtual(doErp, vivas);
  if (direto != null || doErp.id || !doErp.name) return direto;
  return vivas.find((a) => a.id != null && a.name === doErp.name);
}

/** Do two variations combine exactly the same values? ML refuses the repetition. */
export function mesmaCombinacao(a: readonly MlAttribute[], b: readonly MlAttribute[]): boolean {
  return (
    a.length === b.length &&
    a.every((x) => {
      const y = atributoAtual(x, b);
      return y != null && mesmoValorDeAtributoMl(x, y);
    })
  );
}

/** Would the importer have linked this live value to this ERP option? */
function importadorVincularia(doErp: MlAttribute, vivo: MlAttribute): boolean {
  if (doErp.value_name == null || vivo.value_name == null) return false;
  return matchVariante([{ id: '', nome: doErp.value_name }], null, vivo.value_name) != null;
}

function rotulo(a: MlAttribute): string {
  return a.name ?? a.id ?? '(sem nome)';
}

function valorLegivel(a: MlAttribute): string {
  return a.value_name ?? a.value_id ?? '(sem valor)';
}
