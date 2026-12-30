/**
 * The IBS/CBS a Simples Nacional filial (CRT 1, outside the regular regime)
 * states on the NF-e — NT 2026.005: `IBSCBS` = `CST` + `cClassTrib` + `gTribSN`.
 *
 * This file only formats. Whether a note carries the group, the classification,
 * the rates and the values are decided by the shared rule
 * (`ibsCbsSimplesDoItem`, `@delfrance/schemas`), or copied from the sale item a
 * return refers to.
 *
 * It is NOT the group of `./rtc` (`gIBSCBS`, the regular regime): a CRT 1 filial
 * must not send that one, and the two never go on the same note.
 */
import type { GTribSNItem } from '@delfrance/schemas';

import type { TTribNFe } from '../types/nfe-schema';
import { fmtMoney, fmtRate } from './format';

/** One item's `<IBSCBS>` under the Simples Nacional. */
export interface IbsCbsSimplesImposto {
  readonly CST: string;
  readonly cClassTrib: string;
  /** `null` = a CST that is not taxed: the classification goes alone. */
  readonly gTribSN: GTribSNItem | null;
}

/** Build the item-level `<IBSCBS>` of a Simples note. */
export function buildIBSCBSSimples(v: IbsCbsSimplesImposto): TTribNFe {
  const classificacao = { CST: v.CST, cClassTrib: v.cClassTrib };
  if (v.gTribSN == null) return classificacao;
  return {
    ...classificacao,
    gTribSN: {
      gIBSSN: {
        pIBSSN: fmtRate('pIBSSN', v.gTribSN.pIBSSN),
        vIBSSN: fmtMoney('vIBSSN', v.gTribSN.vIBSSN),
      },
      gCBSSN: {
        pCBSSN: fmtRate('pCBSSN', v.gTribSN.pCBSSN),
        vCBSSN: fmtMoney('vCBSSN', v.gTribSN.vCBSSN),
      },
    },
  };
}
