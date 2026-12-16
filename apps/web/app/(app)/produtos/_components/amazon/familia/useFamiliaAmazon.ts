'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { skipToken, useQuery } from '@tanstack/react-query';
import type { Firestore } from 'firebase/firestore';
import { raizDoTitularAmazon, type FormaRaizErp } from '@delfrance/schemas';

import {
  candidatosForaDaListaAmazon,
  destinoDoProdutoAmazon,
  enderecoFamiliaAmazon,
  linhasDaFamiliaAmazon,
  membroUnicoDaRaizAmazon,
  type LinhaFamiliaAmazon,
  type ProdutoLidoFamiliaAmazon,
} from '@/lib/amazon/familia';
import {
  lerFilhosDaFamiliaAmazon,
  lerParticoesAmazon,
  lerProdutoFamiliaAmazon,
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
  /** Produtos the page could name as members but did not read (`membroUnico`: the root names it). */
  readonly foraDaLista: readonly { readonly id: string; readonly membroUnico: boolean }[];
}

export type EstadoFamiliaAmazon =
  | {
      readonly tipo: 'endereco-invalido' | 'carregando' | 'nao-encontrado' | 'familia-ilegivel';
    }
  /** Only this browser's cache answered, and it holds no doc: the opened produto's, or its parent's. */
  | { readonly tipo: 'nao-conferido'; readonly alvo: 'produto' | 'pai' }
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
 * root's children, then every listed produto's `prodAmazon` partition, 5 at a time. One-shot
 * reads only, never a listener, and nothing is written. A bad address reads nothing.
 *
 * A child whose parent is a readable root moves the page to that root with `router.replace`,
 * keeping `?sku=` and adding `?produto=<child>`. The rows come from `linhasDaFamiliaAmazon`.
 * `atualizar` reads the produto, its parent and the children again, then the partitions: again
 * when the children list is unchanged, under the new key when it changed.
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

  const ids =
    raiz === null || filhos.data === undefined
      ? null
      : [raiz.id, ...filhos.data.filhos.map((f) => f.id)];
  const particoes = useQuery({
    queryKey: ['amazon-familia', 'particoes', ...(ids ?? [])],
    queryFn: ids === null ? skipToken : () => lerParticoesAmazon(db, ids),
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
    { consulta: particoes, ativa: ids !== null },
  ]
    .filter((c) => c.ativa)
    .map((c) => c.consulta);
  // The produtos first, then the partitions, which are keyed on the children: a changed list
  // gives a new key, whose read starts by itself, so refetching the old one too would read every
  // partition twice, 10 at a time. The same list ⇒ the partitions are read again here.
  const atualizar = () => {
    void (async () => {
      const [, , lidos] = await Promise.all([
        id === null ? null : aberto.refetch(),
        paiId === null ? null : pai.refetch(),
        raiz === null ? null : filhos.refetch(),
      ]);
      if (ids === null || lidos?.status !== 'success' || raiz === null) return;
      const novos = [raiz.id, ...lidos.data.filhos.map((f) => f.id)];
      if (novos.length === ids.length && novos.every((novo, i) => novo === ids[i])) {
        await particoes.refetch();
      }
    })();
  };

  const estado = ((): EstadoFamiliaAmazon => {
    if (!endereco.ok) return { tipo: 'endereco-invalido' };
    const erro = ativas.map((c) => c.error).find((e) => e !== null);
    if (erro !== undefined) return { tipo: 'erro', erro };
    if (aberto.data === undefined) return { tipo: 'carregando' };
    if (!aberto.data.existe) {
      return aberto.data.doCache
        ? { tipo: 'nao-conferido', alvo: 'produto' }
        : { tipo: 'nao-encontrado' };
    }
    if (novoEndereco !== null) return { tipo: 'redirecionando', destino: novoEndereco };
    if (destino?.tipo === 'ilegivel') return { tipo: 'familia-ilegivel' };
    if (destino?.tipo === 'nao-conferido') return { tipo: 'nao-conferido', alvo: 'pai' };
    if (raiz === null || filhos.data === undefined || particoes.data === undefined) {
      return { tipo: 'carregando' };
    }
    const lista = filhos.data.filhos;
    const membro = membroUnicoDaRaizAmazon(raiz.id, raiz.raw);
    return {
      tipo: 'pronta',
      contaId: endereco.contaId,
      raiz,
      ...linhasDaFamiliaAmazon({
        raiz,
        membros: lista,
        docs: particoes.data.docs,
        contaId: endereco.contaId,
      }),
      doCache:
        aberto.data.doCache ||
        paiLido?.doCache === true ||
        filhos.data.doCache ||
        particoes.data.doCache,
      excedeLimite: filhos.data.excedeLimite,
      paiAusente: destino?.tipo === 'pai-ausente',
      foraDaLista: candidatosForaDaListaAmazon(
        raiz,
        lista.map((f) => f.id),
        produtoParam,
      ).map((candidato) => ({ id: candidato, membroUnico: candidato === membro })),
    };
  })();

  return { estado, atualizar, atualizando: ativas.some((c) => c.isFetching) };
}

/** The root's page, keeping `?sku=` and naming the child that was opened. */
function enderecoDaRaiz(raizId: string, contaId: string, filhoId: string, sku: string | null) {
  const busca = new URLSearchParams({ produto: filhoId });
  if (sku !== null) busca.set('sku', sku);
  const caminho = `/produtos/${encodeURIComponent(raizId)}/amazon/${encodeURIComponent(contaId)}`;
  return `${caminho}?${busca.toString()}`;
}
