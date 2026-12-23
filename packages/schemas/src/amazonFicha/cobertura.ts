import { calculoDoAtributoAmazon } from './calculados';
import { ehSemEsquemaAmazon } from './desenho';
import type { MotivoJsonFichaAmazon, NoFichaAmazon, ProjecaoFichaAmazon } from './projecao';
import type { CaminhoFichaAmazon } from './regras';

/** One field a person can only fill in as JSON, or cannot at all. */
export interface CaixaJsonAmazon {
  readonly caminho: CaminhoFichaAmazon;
  readonly motivo: MotivoJsonFichaAmazon;
  /** Every listing of this product type must fill it in. */
  readonly sempreObrigatorio: boolean;
}

/**
 * How much of a product type the form can draw: its fields, and the ones that are only a JSON box. It
 * reads the schema and no draft, so the answer is the same for every listing of the type. A number
 * with its unit is one field. A selector the ERP fills in is none, and neither is anything in an
 * attribute the ERP computes: nobody types those.
 *
 * `sempreObrigatorio` is the drawing's rule with no condition in it: what holds the field is always
 * required, and so is the field there, or it is the only one there is to fill in.
 */
export function coberturaDaFichaAmazon(projecao: ProjecaoFichaAmazon): {
  readonly campos: number;
  readonly caixas: readonly CaixaJsonAmazon[];
} {
  let campos = 0;
  const caixas: CaixaJsonAmazon[] = [];
  const andar = (no: NoFichaAmazon, caminho: CaminhoFichaAmazon, exigido: boolean): void => {
    if (no.tipo === 'lista') {
      // The item has no mark of its own: a required list needs one.
      andar(no.item, [...caminho, 0], exigido);
      return;
    }
    if (no.tipo === 'grupo' && !no.controle) {
      const descritos = no.campos.filter((campo) => !ehSemEsquemaAmazon(campo));
      for (const campo of no.campos) {
        const so = descritos.length === 1 && descritos[0] === campo;
        andar(campo, [...caminho, campo.chave ?? ''], exigido && (campo.exigidoPeloPai || so));
      }
      return;
    }
    campos += 1;
    if (no.tipo !== 'folha' || no.controle.tipo !== 'json') return;
    caixas.push({ caminho, motivo: no.controle.motivo, sempreObrigatorio: exigido });
  };
  for (const [atributo, no] of projecao.atributos) {
    if (calculoDoAtributoAmazon(atributo) === null) andar(no, [atributo], no.exigidoPeloPai);
  }
  return { campos, caixas };
}
