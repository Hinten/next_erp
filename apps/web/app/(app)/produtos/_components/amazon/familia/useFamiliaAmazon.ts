'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { skipToken, useQueries, useQuery } from '@tanstack/react-query';
import type { Firestore } from 'firebase/firestore';
import { raizDoTitularAmazon, type FormaRaizErp } from '@delfrance/schemas';

import {
  candidatosForaDaListaAmazon,
  destinoDoProdutoAmazon,
  enderecoFamiliaAmazon,
  linhasDaFamiliaAmazon,
  membroProvadoAmazon,
  membroUnicoDaRaizAmazon,
  type LinhaFamiliaAmazon,
  type ProdutoLidoFamiliaAmazon,
} from '@/lib/amazon/familia';
import {
  lerFilhosDaFamiliaAmazon,
  lerParticoesAmazon,
  lerProdutoFamiliaAmazon,
  type ProdutoAbertoFamiliaAmazon,
} from '@/lib/amazon/leituraFamilia';

/** A family the page can show. */
export interface FamiliaAmazonPronta {
  readonly contaId: string;
  readonly raiz: ProdutoLidoFamiliaAmazon;
  readonly linhas: readonly LinhaFamiliaAmazon[];
  readonly forma: FormaRaizErp;
  /** No doc of this conta, no conta-less doc and no unrecognised doc in any partition read. */
  readonly vazia: boolean;
  /** At least one answer came from this browser's cache. */
  readonly doCache: boolean;
  /** The children read found more than the page lists. */
  readonly excedeLimite: boolean;
  /** The opened produto names a parent the server says does not exist: the page stays on it. */
  readonly paiAusente: boolean;
  /**
   * Produtos the page could name as members (`membroUnico`: the root names it) but that the
   * children read did not return and their own read could not confirm: it found no doc, and the
   * server did not say that it is gone. Their docs are not on the page.
   */
  readonly foraDaLista: readonly { readonly id: string; readonly membroUnico: boolean }[];
  /** Produtos the children read did not return, read and proven children of the root: they joined. */
  readonly recuperados: readonly string[];
  /** The sole member the root names, read and NOT a child of the root (or gone); else `null`. */
  readonly ponteiroRefutado: string | null;
}

/** What one read of a produto outside the children read says about it. */
type DesfechoDoCandidato =
  /** Its stored `paiId` is the root: it joins the family. */
  | { readonly tipo: 'junta'; readonly lido: ProdutoLidoFamiliaAmazon }
  /** It names another parent, or the server says it does not exist. */
  | { readonly tipo: 'refutado' }
  /** No doc was found, and the server did not confirm that it is gone: nothing is decided. */
  | { readonly tipo: 'nao-conferido' };

function desfechoDoCandidato(
  raizId: string,
  leitura: ProdutoAbertoFamiliaAmazon,
): DesfechoDoCandidato {
  const lido = leitura.existe && leitura.raw !== null ? { id: leitura.id, raw: leitura.raw } : null;
  if (lido !== null && membroProvadoAmazon(raizId, lido)) return { tipo: 'junta', lido };
  return lido === null && leitura.doCache ? { tipo: 'nao-conferido' } : { tipo: 'refutado' };
}

const mesmaLista = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((valor, i) => valor === b[i]);

export type EstadoFamiliaAmazon =
  | {
      readonly tipo: 'endereco-invalido' | 'carregando' | 'nao-encontrado' | 'familia-ilegivel';
    }
  /**
   * The doc of the opened produto, or of its parent, was not found, and the server did not confirm
   * that it is gone. `cacheDanificado`: the server HAS it, and this browser cannot open it.
   */
  | {
      readonly tipo: 'nao-conferido';
      readonly alvo: 'produto' | 'pai';
      readonly cacheDanificado: boolean;
    }
  | { readonly tipo: 'erro'; readonly erro: Error }
  | { readonly tipo: 'redirecionando'; readonly destino: string }
  | ({ readonly tipo: 'pronta' } & FamiliaAmazonPronta);

const OPCOES = {
  // Re-read on every opening: the stock and price tasks write their outcomes on these docs.
  staleTime: 0,
  // And never start an opening from an earlier one's answer: it would show old counts (or an
  // old "Nenhum anúncio") as current while the new read runs.
  gcTime: 0,
  // Offline, `getDoc(s)` answers from the cache; the default mode would not call it.
  networkMode: 'always',
} as const;

/**
 * The reads of the family page, in order: the opened produto, its parent when it names one, the
 * root's children, each produto the page could name as a member that the children read missed
 * (`candidatosForaDaListaAmazon`: at most two, each read once by id), then the `prodAmazon`
 * partition of every listed child and of every candidate proven a child of the root, 5 at a
 * time. One-shot reads only, never a listener, and nothing is written. A bad address reads
 * nothing.
 *
 * A candidate joins only when `membroProvadoAmazon` says so, and the partitions wait for every
 * candidate's answer, so no partition of an unproven produto is ever read. A joined candidate's
 * own pointer is never followed: no loop. A child whose parent is a readable root moves the page
 * to that root with `router.replace`, keeping `?sku=` and adding `?produto=<child>`; a candidate
 * never moves the page. The rows come from `linhasDaFamiliaAmazon`.
 *
 * `atualizar` reads the produto, its parent, the children and every candidate again at once (a
 * failed read included), and holds the partitions until all of them, and any new candidate, have
 * answered. Then it reads every partition once, under the final list, keeping the rows on screen
 * when that list is unchanged.
 */
export function useFamiliaAmazon(entrada: {
  readonly db: Firestore;
  readonly id: unknown;
  readonly contaId: unknown;
  readonly produtoParam: string | null;
  readonly sku: string | null;
}): { estado: EstadoFamiliaAmazon; atualizar: () => void; atualizando: boolean } {
  const { db, produtoParam, sku } = entrada;
  const router = useRouter();
  const endereco = enderecoFamiliaAmazon(entrada.id, entrada.contaId);
  const id = endereco.ok ? endereco.id : null;

  const aberto = useQuery({
    queryKey: ['amazon-familia', 'produto', id],
    queryFn: id === null ? skipToken : () => lerProdutoFamiliaAmazon(db, id),
    ...OPCOES,
  });
  const raw = aberto.data?.raw ?? null;
  const lido: ProdutoLidoFamiliaAmazon | null =
    aberto.data === undefined || raw === null ? null : { id: aberto.data.id, raw };
  const paiId = lido === null ? null : raizDoTitularAmazon(lido.id, { paiId: lido.raw.paiId });

  const pai = useQuery({
    queryKey: ['amazon-familia', 'produto', paiId],
    queryFn: paiId === null ? skipToken : () => lerProdutoFamiliaAmazon(db, paiId),
    ...OPCOES,
  });
  const paiLido = paiId === null ? null : (pai.data ?? null);

  const destino =
    lido === null || (paiId !== null && paiLido === null)
      ? null
      : destinoDoProdutoAmazon(
          { id: lido.id, paiId: lido.raw.paiId },
          paiLido === null
            ? null
            : { existe: paiLido.existe, doServidor: !paiLido.doCache, paiId: paiLido.raw?.paiId },
        );
  // A family is listed from a root, or from a child whose parent the server says is gone.
  const raiz = destino?.tipo === 'ficar' || destino?.tipo === 'pai-ausente' ? lido : null;

  const filhos = useQuery({
    queryKey: ['amazon-familia', 'filhos', raiz?.id ?? null],
    queryFn: raiz === null ? skipToken : () => lerFilhosDaFamiliaAmazon(db, raiz.id),
    ...OPCOES,
  });

  const filhosIds = filhos.data?.filhos.map((f) => f.id) ?? [];
  const candidatos =
    raiz === null || filhos.data === undefined
      ? []
      : candidatosForaDaListaAmazon(raiz, filhosIds, produtoParam);
  const leiturasDosCandidatos = useQueries({
    queries: candidatos.map((candidato) => ({
      // Its own key: never shared with the opened produto's or the parent's read, whose
      // "Atualizar" would then cancel and restart this one.
      queryKey: ['amazon-familia', 'candidato', candidato],
      queryFn: () => lerProdutoFamiliaAmazon(db, candidato),
      ...OPCOES,
    })),
  });
  const membroDaRaiz = raiz === null ? null : membroUnicoDaRaizAmazon(raiz.id, raiz.raw);
  const respostas = candidatos.map((candidato, i) => {
    const leitura = leiturasDosCandidatos[i]?.data;
    return raiz === null || leitura === undefined
      ? null
      : { id: candidato, leitura, desfecho: desfechoDoCandidato(raiz.id, leitura) };
  });
  const respondidos = respostas.every((r) => r !== null);
  const recuperados = respostas.flatMap((r) =>
    r?.desfecho.tipo === 'junta' ? [r.desfecho.lido] : [],
  );

  // No partition is read before every candidate has answered: a produto joins (and its
  // partition is read) only once its own `paiId` proves it.
  const ids =
    raiz === null || filhos.data === undefined || !respondidos
      ? null
      : [raiz.id, ...filhosIds, ...recuperados.map((r) => r.id)];
  // Each "Atualizar" reads the partitions once, after the produtos and the candidates: while it
  // reads those (`emCurso`), no partition is read, since the list of produtos is not settled;
  // then `rodada` gives the partitions a new key, so they are read again even when the list
  // came out the same.
  const [releitura, setReleitura] = useState({ rodada: 0, emCurso: 0 });
  // A produto read that failed on "Atualizar" keeps its old answer: no partition is read for a
  // list the page cannot confirm.
  const falhou = [aberto, pai, filhos, ...leiturasDosCandidatos].some((c) => c.error !== null);
  const particoes = useQuery({
    queryKey: ['amazon-familia', 'particoes', releitura.rodada, ...(ids ?? [])],
    queryFn:
      ids === null || releitura.emCurso > 0 || falhou
        ? skipToken
        : async () => ({ ids, ...(await lerParticoesAmazon(db, ids)) }),
    // The same produtos read again: their rows stay on screen while the new read runs. Never
    // another list's rows, which would show docs of produtos no longer listed.
    placeholderData: (anterior) =>
      anterior !== undefined && ids !== null && mesmaLista(anterior.ids, ids)
        ? anterior
        : undefined,
    // One failure must not read every partition again: the page offers a retry.
    retry: false,
    ...OPCOES,
  });

  const novoEndereco =
    endereco.ok && lido !== null && destino?.tipo === 'raiz'
      ? enderecoDaRaiz(destino.raizId, endereco.contaId, lido.id, sku)
      : null;
  useEffect(() => {
    if (novoEndereco !== null) router.replace(novoEndereco);
  }, [novoEndereco, router]);

  const ativas = [
    { consulta: aberto, ativa: id !== null },
    { consulta: pai, ativa: paiId !== null },
    { consulta: filhos, ativa: raiz !== null },
    // A candidate read that fails is an error of the page, as any other read.
    ...leiturasDosCandidatos.map((consulta) => ({ consulta, ativa: true })),
    { consulta: particoes, ativa: ids !== null },
  ]
    .filter((c) => c.ativa)
    .map((c) => c.consulta);
  // The produtos and every candidate on the page are read again at once, a failed one included
  // (that is the retry). A candidate the new answers add is read under its own key, by itself:
  // never more than two. The partitions wait for all of them, then are read once, under the
  // final list.
  const atualizar = () => {
    setReleitura((r) => ({ ...r, emCurso: r.emCurso + 1 }));
    void Promise.all([
      id === null ? null : aberto.refetch(),
      paiId === null ? null : pai.refetch(),
      raiz === null ? null : filhos.refetch(),
      ...leiturasDosCandidatos.map((c) => c.refetch()),
    ]).finally(() => {
      setReleitura((r) => ({ rodada: r.rodada + 1, emCurso: r.emCurso - 1 }));
    });
  };

  const estado = ((): EstadoFamiliaAmazon => {
    if (!endereco.ok) return { tipo: 'endereco-invalido' };
    const erro = ativas.map((c) => c.error).find((e) => e !== null);
    if (erro !== undefined) return { tipo: 'erro', erro };
    if (aberto.data === undefined) return { tipo: 'carregando' };
    if (!aberto.data.existe) {
      return aberto.data.doCache
        ? {
            tipo: 'nao-conferido',
            alvo: 'produto',
            cacheDanificado: aberto.data.cacheDanificado,
          }
        : { tipo: 'nao-encontrado' };
    }
    if (novoEndereco !== null) return { tipo: 'redirecionando', destino: novoEndereco };
    if (destino?.tipo === 'ilegivel') return { tipo: 'familia-ilegivel' };
    if (destino?.tipo === 'nao-conferido') {
      return {
        tipo: 'nao-conferido',
        alvo: 'pai',
        cacheDanificado: paiLido?.cacheDanificado === true,
      };
    }
    if (
      raiz === null ||
      filhos.data === undefined ||
      ids === null ||
      particoes.data === undefined
    ) {
      return { tipo: 'carregando' };
    }
    const respondidas = respostas.filter((r) => r !== null);
    return {
      tipo: 'pronta',
      contaId: endereco.contaId,
      raiz,
      ...linhasDaFamiliaAmazon({
        raiz,
        // A proven candidate is a member like any listed child: a sole plain member merges.
        membros: [...filhos.data.filhos, ...recuperados],
        docs: particoes.data.docs,
        contaId: endereco.contaId,
      }),
      doCache:
        aberto.data.doCache ||
        paiLido?.doCache === true ||
        filhos.data.doCache ||
        // A doc the cache held that changed the page: a candidate that joined, or the root's
        // pointer refuted. A cached miss decided nothing, and an ignored `?produto=` shows nothing.
        respondidas.some(
          (r) =>
            r.leitura.doCache &&
            r.leitura.existe &&
            (r.desfecho.tipo === 'junta' || r.id === membroDaRaiz),
        ) ||
        particoes.data.doCache,
      excedeLimite: filhos.data.excedeLimite,
      paiAusente: destino?.tipo === 'pai-ausente',
      foraDaLista: respondidas
        .filter((r) => r.desfecho.tipo === 'nao-conferido')
        .map((r) => ({ id: r.id, membroUnico: r.id === membroDaRaiz })),
      recuperados: recuperados.map((r) => r.id),
      // A `?produto=` that is not a child of the root is ignored: it names no family field.
      ponteiroRefutado:
        respondidas.find((r) => r.desfecho.tipo === 'refutado' && r.id === membroDaRaiz)?.id ??
        null,
    };
  })();

  return {
    estado,
    atualizar,
    atualizando: releitura.emCurso > 0 || ativas.some((c) => c.isFetching),
  };
}

/** The root's page, keeping `?sku=` and naming the child that was opened. */
function enderecoDaRaiz(raizId: string, contaId: string, filhoId: string, sku: string | null) {
  const busca = new URLSearchParams({ produto: filhoId });
  if (sku !== null) busca.set('sku', sku);
  const caminho = `/produtos/${encodeURIComponent(raizId)}/amazon/${encodeURIComponent(contaId)}`;
  return `${caminho}?${busca.toString()}`;
}
