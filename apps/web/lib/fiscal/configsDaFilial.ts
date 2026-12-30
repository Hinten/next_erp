import { queryOptions } from '@tanstack/react-query';
import type { Firestore } from 'firebase/firestore';

import { lerDocConferido } from '@/lib/data/lerDocConferido';
import { NFE_CONFIG_DOC_ID, nfeConfigCollection } from '@/lib/data/nfeConfigCollection';
import {
  SIMPLES_CONFIG_DOC_ID,
  simplesNacionalConfigCollection,
} from '@/lib/data/simplesNacionalConfigCollection';

/**
 * The two fiscal settings documents of a filial, each read by BOTH the "Configurações NFe" and
 * the "Simples Nacional" tab under one key, so that a save in one refreshes the other.
 *
 * `data: null` means that the server confirmed that the filial has no such document. Anything
 * less is a `RegistroNaoConferidoError`.
 *
 * `networkMode: 'always'`: in the default mode an offline query is PAUSED, neither loading nor
 * failed and with no data, which reads as "there is no document".
 */
export const nfeConfigQuery = (db: Firestore, filialId: string) =>
  queryOptions({
    queryKey: ['nfeconfig', filialId],
    queryFn: () => lerDocConferido(nfeConfigCollection.docRef(db, { filialId }, NFE_CONFIG_DOC_ID)),
    networkMode: 'always',
  });

/** See {@link nfeConfigQuery}. */
export const simplesConfigQuery = (db: Firestore, filialId: string) =>
  queryOptions({
    queryKey: ['simplesnacional', filialId],
    queryFn: () =>
      lerDocConferido(
        simplesNacionalConfigCollection.docRef(db, { filialId }, SIMPLES_CONFIG_DOC_ID),
      ),
    networkMode: 'always',
  });
