import type { Firestore } from 'firebase/firestore';
import {
  arquivoIdDaRefDeMidia,
  type Foto,
  type FotoReferencia,
  fotoReferenciaSchema,
  nowMicros,
  ORIGEM_FOTO_REFERENCIA,
  remakeFakePath,
} from '@delfrance/schemas';
import { DELETE_MARK, type TransactionWrite, type TransactionWriteContext } from '@delfrance/ui';
import { chaveDeMidia } from '@/components/photo-manager/arquivoRef';
import { fotoReferenciaCollection } from '@/lib/data/fotoReferenciaCollection';

/**
 * Staged "move to the reference photos": the photo stays in the form, marked,
 * until the save. Its own key, not `DELETE_MARK`, because nothing is deleted.
 */
export const ARCHIVE_MARK = '_pendingArchive';

/** Form field with the references the operator staged for permanent deletion. */
export const CAMPO_REFERENCIAS = 'fotosReferencia';
/** Save-only key: what `deriveOnSave` hands to `transactionWrites`. Never in the document. */
export const CAMPO_MUDANCAS_REFERENCIAS = 'fotosReferenciaMudancas';

export type FotoEditavel = Foto & { [ARCHIVE_MARK]?: boolean; [DELETE_MARK]?: boolean };
export interface FotoArquivada {
  arquivoId: string;
  foto: Foto;
}
export interface MudancasReferencias {
  arquivar: FotoArquivada[];
  excluir: string[];
}

export function semMarca<T extends object>(foto: T, marca: string): T {
  if (!(marca in foto)) return foto;
  const copia = { ...foto } as Record<string, unknown>;
  delete copia[marca];
  return copia as T;
}

/**
 * Take the photos marked for the references out of the gallery being saved.
 * A photo another gallery of the produto still shows only leaves this one, as in
 * the MCP's `organizar_fotos`; one that names no arquivo cannot be archived, so
 * it stays in the gallery rather than being lost.
 */
export function separarFotosArquivadas(fotos: FotoEditavel[] | null): {
  fotos: Foto[] | null;
  arquivar: FotoArquivada[];
} {
  if (!fotos?.some((f) => ARCHIVE_MARK in f)) return { fotos, arquivar: [] };
  const saindo: FotoArquivada[] = [];
  const ficam: Foto[] = [];
  for (const marcada of fotos) {
    const foto = semMarca(marcada, ARCHIVE_MARK);
    const arquivoId = marcada[ARCHIVE_MARK] ? arquivoIdDaRefDeMidia(foto.arquivoOuterRef) : null;
    if (arquivoId === null) ficam.push(foto);
    else saindo.push({ arquivoId, foto });
  }
  const vistos = new Set(ficam.map((f) => arquivoIdDaRefDeMidia(f.arquivoOuterRef)));
  const arquivar = saindo.filter(({ arquivoId }) => {
    if (vistos.has(arquivoId)) return false;
    vistos.add(arquivoId);
    return true;
  });
  return { fotos: ficam, arquivar };
}

const opcaoCanonica = (path: string | null | undefined) =>
  path ? (remakeFakePath(path) ?? path) : null;

/** The gallery a reference returns to: its old option while the produto has it, else the main one. */
function destinoDaReferencia(referencia: FotoReferencia, variacoesUid: readonly string[]) {
  const opcao = opcaoCanonica(referencia.variantePath);
  return opcao && variacoesUid.some((uid) => opcaoCanonica(uid) === opcao) ? opcao : null;
}

/** Where the reference already is in its target gallery, or -1. */
function indiceNaGaleria(
  fotos: readonly Foto[],
  referencia: FotoReferencia,
  variacoesUid: readonly string[],
) {
  const destino = destinoDaReferencia(referencia, variacoesUid);
  const chave = chaveDeMidia(referencia.arquivoOuterRef);
  return fotos.findIndex(
    (f) => chaveDeMidia(f.arquivoOuterRef) === chave && opcaoCanonica(f.variantePath) === destino,
  );
}

/** Whether the target gallery shows the photo and will still show it after the save. */
export function estaNaGaleria(
  fotos: readonly FotoEditavel[],
  referencia: FotoReferencia,
  variacoesUid: readonly string[],
): boolean {
  const foto = fotos[indiceNaGaleria(fotos, referencia, variacoesUid)];
  return foto !== undefined && !foto[ARCHIVE_MARK] && !foto[DELETE_MARK];
}

/** Put a reference back in the gallery. The reference itself is kept. */
export function restaurarNaGaleria(
  fotos: FotoEditavel[],
  referencia: FotoReferencia,
  variacoesUid: readonly string[],
): FotoEditavel[] {
  const indice = indiceNaGaleria(fotos, referencia, variacoesUid);
  if (indice >= 0) {
    if (estaNaGaleria(fotos, referencia, variacoesUid)) return fotos;
    return fotos.map((f, i) =>
      i === indice ? semMarca(semMarca(f, ARCHIVE_MARK), DELETE_MARK) : f,
    );
  }
  const { arquivadaEm: _em, origem: _origem, propostaId: _proposta, ...foto } = referencia;
  const destino = destinoDaReferencia(referencia, variacoesUid);
  return [
    ...fotos,
    {
      ...foto,
      grupoDeVariacoesOuterRef: destino ? foto.grupoDeVariacoesOuterRef : null,
      variantePath: destino,
    },
  ];
}

/**
 * The reference writes that ride the produto's save transaction, so a photo is
 * never out of the gallery without being archived.
 *
 * Archiving overwrites (tier 0: the doc id is the arquivo id, and the result is
 * the same whatever was there). Deleting compares against the row the operator
 * saw: one archived again meanwhile may be the photo's only holder, so it
 * raises a conflict. An archive wins over a deletion of the same photo.
 */
export function escritasDeReferencias(
  db: Firestore,
  produtoId: string,
  { arquivar, excluir }: MudancasReferencias,
  context: TransactionWriteContext,
): TransactionWrite[] {
  const ref = (arquivoId: string) =>
    fotoReferenciaCollection.docRef(db, { produtoId }, arquivoId) as Extract<
      TransactionWrite,
      { type: 'delete' }
    >['ref'];
  const guard = (arquivoId: string) => ({
    label: 'Foto de referência',
    formField: CAMPO_REFERENCIAS,
    // The field lists EVERY staged deletion: reloading after a conflict on this
    // photo must not unstage the others.
    toFormValue: (_atual: unknown, valor: unknown) => {
      const resto = ((valor as string[] | null) ?? []).filter((id) => id !== arquivoId);
      return resto.length > 0 ? resto : null;
    },
  });
  const agora = nowMicros();
  const arquivadas = new Set(arquivar.map((a) => a.arquivoId));
  return [
    // One µs apart, so the newest-first order of one save is the gallery's.
    ...arquivar.map(
      ({ arquivoId, foto }, i): TransactionWrite => ({
        type: 'set',
        ref: ref(arquivoId),
        data: fotoReferenciaSchema.parse({
          ...foto,
          arquivadaEm: agora - i,
          origem: ORIGEM_FOTO_REFERENCIA.operador,
          propostaId: null,
        }),
        guard: { ...guard(arquivoId), baseline: undefined, overwrite: true },
      }),
    ),
    ...excluir
      .filter((id) => !arquivadas.has(id))
      .map((id): TransactionWrite => {
        const alvo = ref(id);
        return {
          type: 'delete',
          ref: alvo,
          guard: { ...guard(id), baseline: context.getBaseline(alvo.path) },
        };
      }),
  ];
}
