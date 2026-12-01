import { type Cmun, ORIGEM_CMUN, cmunSchema } from '@delfrance/schemas';
import type { CMunFaixa } from './validate';

/**
 * The document the import writes for one validated faixa — pure, so what lands
 * in Firestore is pinned by a test rather than read off `import.ts`.
 *
 * `origem`: a dumped row's own provenance survives the round trip, so a
 * ViaCEP-learned single-CEP faixa stays `viacep`. Legacy rows carry none and are
 * stamped `tabelao`, exactly as before.
 */
export function docDaFaixa(range: CMunFaixa, now: number): Cmun {
  return cmunSchema.parse({
    cepInicial: range.cepInicial,
    cepFinal: range.cepFinal,
    cMun: String(range.cMun).padStart(7, '0'),
    nomeMunicipio: range.nomeMunicipio,
    estado: range.estado,
    origem: range.origem ?? ORIGEM_CMUN.tabelao,
    timestamp: now,
    ultimaModificacao: now,
  });
}
