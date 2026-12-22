/**
 * What the ERP offers the store for the main product's photos (master plan step 11): which files, in
 * which order, at which address, and how a note names each one. Firestore only and never cached: a
 * photo step decides on it. No store call.
 *
 * ⚠️ A file's download address carries a token. It leaves this module in `enderecos` alone, for the
 * photo's own request: never in a line, a note, a fact or a field.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { arquivoCollection } from '@delfrance/data/admin/collections';
import { urlDeImagemAceitaLi } from '@delfrance/integrations-loja-integrada';
import {
  type ArquivoDaFotoLi,
  type FotoNaoOferecidaLi,
  type OfertaDeFotosLi,
  type RegistroFotosLi,
  candidatasDeFotosLi,
  nomeDaFotoLi,
  ofertaDeFotosLi,
  origemDasCandidatasLi,
  rotuloDoProdutoErpLi,
} from '@delfrance/schemas';

import { lerDocDaTabelaLi, lerDocsDosFilhosLi } from './entradaEnviar';
import { lerProdutoBrutoLi } from './entradaStatus';

export interface FotosDoErpLi {
  readonly oferta: OfertaDeFotosLi;
  /** `false`: the produto names a size chart that cannot be found. */
  readonly tabelaEncontrada: boolean;
  /** ⚠️ The download address of each offered file: it carries a token, so never log it. */
  readonly enderecos: ReadonlyMap<string, string>;
  /**
   * How a note names the photo a file id stands for: by the first photo that has it, as the original
   * or as the JPEG copy; one the ERP no longer has, by its place in `lista`, the list a send offered.
   */
  readonly nomeDaFoto: (arquivoId: string, lista: RegistroFotosLi['lista']) => string;
  /** The names of the photos with no usable file, by reason. */
  readonly naoOferecidas: Readonly<Record<FotoNaoOferecidaLi['motivo'], readonly string[]>>;
}

interface ArquivoUsavelLi extends ArquivoDaFotoLi {
  readonly url: string;
}

/** The files the store can download: an address it accepts, and a type that reads (or none). */
async function lerArquivosUsaveisLi(
  db: Firestore,
  ids: ReadonlySet<string>,
): Promise<Map<string, ArquivoUsavelLi>> {
  const usaveis = new Map<string, ArquivoUsavelLi>();
  if (ids.size === 0) return usaveis;
  const snaps = await db.getAll(...[...ids].map((id) => arquivoCollection.docRef(db, {}, id)));
  for (const snap of snaps) {
    const dados: Readonly<Record<string, unknown>> = snap.data() ?? {};
    const { url } = dados;
    const contentType = dados.contentType ?? null;
    if (typeof url !== 'string' || !urlDeImagemAceitaLi(url)) continue;
    if (contentType !== null && typeof contentType !== 'string') continue;
    usaveis.set(snap.id, { url, contentType });
  }
  return usaveis;
}

/** The family's photos as the store is offered them; `null`: the root produto is gone. */
export async function lerFotosDoErpLi(db: Firestore, raizId: string): Promise<FotosDoErpLi | null> {
  const raiz = await lerProdutoBrutoLi(db, raizId);
  if (raiz === null) return null;
  const filhos = await lerDocsDosFilhosLi(db, raizId);
  const tabela = await lerDocDaTabelaLi(db, raiz);
  const familia = {
    filhos: filhos.map(({ dados }) => ({ fotos: dados.fotos, variacoesUid: dados.variacoesUid })),
    fotosDoPai: raiz.fotos,
    fotosDaTabela: tabela.tipo === 'tabela' ? tabela.dados.fotos : null,
  };
  const candidatas = candidatasDeFotosLi(familia);
  const rotulos = filhos.map(rotuloDoProdutoErpLi);
  const nomes = origemDasCandidatasLi(familia).map(({ de, indice }) => {
    if (de === 'pai') return nomeDaFotoLi({ de, indice });
    if (de === 'tabela') return nomeDaFotoLi({ de });
    return nomeDaFotoLi({ de: 'filho', rotulo: rotulos[de] ?? '' });
  });

  const ids = candidatas.flatMap((c) => [c.jpegId, c.arquivoId]).filter((id) => id !== null);
  const arquivos = await lerArquivosUsaveisLi(db, new Set(ids));
  const oferta = ofertaDeFotosLi(candidatas, arquivos);
  // Two photos with the same two ids have the same file, so the same reason.
  const semOferta = (motivo: FotoNaoOferecidaLi['motivo']) =>
    nomes.filter((_, i) =>
      oferta.naoOferecidas.some(
        (n) =>
          n.motivo === motivo &&
          n.arquivoId === candidatas[i]?.arquivoId &&
          n.jpegId === candidatas[i].jpegId,
      ),
    );
  const enderecos = new Map<string, string>();
  for (const { arquivoId } of oferta.lista) {
    const arquivo = arquivos.get(arquivoId);
    if (arquivo !== undefined) enderecos.set(arquivoId, arquivo.url);
  }
  return {
    oferta,
    tabelaEncontrada: tabela.tipo !== 'nao-encontrada',
    enderecos,
    nomeDaFoto: (arquivoId, lista) =>
      nomes[candidatas.findIndex((c) => c.jpegId === arquivoId || c.arquivoId === arquivoId)] ??
      nomeDaFotoLi({
        de: 'enviada',
        indice: lista.findIndex((f) => f.arquivoId === arquivoId),
      }),
    naoOferecidas: {
      'sem-arquivo': semOferta('sem-arquivo'),
      'nao-e-imagem': semOferta('nao-e-imagem'),
    },
  };
}
