'use client';

/**
 * What the two Amazon link screens share (master plan step 9): the conta
 * screen's `VinculoSkuAmazon` and the order line's `VincularItemAmazon`.
 *
 * - {@link useSugestoesProdutoAmazon}: ONE query for the produtos with the SKU.
 * - {@link useVinculoAmazon}: the choice, the POST and its outcome. It lives in
 *   the part of the screen that outlives a closed modal, so the request is never
 *   aborted and a second one cannot start meanwhile.
 * - {@link PainelVinculoAmazon}: the choice, the buttons and the refusals.
 *
 * The copy of every answer is `lib/amazon`'s.
 */
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Alert, Anchor, Button, Group, Loader, Radio, Stack, Text } from '@mantine/core';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { FirebaseError } from 'firebase/app';
import { getDoc, getDocsFromServer, type Firestore } from 'firebase/firestore';
import { buildQuery, limit, whereOp } from '@delfrance/data';
import { CODIGO_ERRO_VINCULO_AMAZON, type RespostaVinculoAmazon } from '@delfrance/schemas';

import { RetryAlert } from '@/components/feedback/RetryAlert';
import { ProdutoPicker } from '@/components/pickers/ProdutoPicker';
import { useAmazonClient, type AmazonClient } from '@/lib/amazon/client';
import { MENSAGEM_SEM_CLIENTE_AMAZON } from '@/lib/amazon/envioManual';
import {
  AmazonBackendError,
  MENSAGEM_VINCULO_AMAZON_INCERTO,
  MENSAGEM_VINCULO_AMAZON_SESSAO,
  desfechoDaFalhaDoVinculoAmazon,
  produtoJaVinculadoAmazon,
} from '@/lib/amazon/erros';
import { LIMITE_SUGESTOES_VINCULO_AMAZON, sugestoesDeProdutoAmazon } from '@/lib/amazon/vinculo';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { showCopyableNotification } from '@/lib/notifications/showErrorNotification';
import { queryRetry } from '@/lib/query/queryRetry';

/** A produto the operator can link. */
export interface ProdutoVinculoAmazon {
  readonly id: string;
  readonly nome: string;
  readonly sku: string | null;
}

/** The picked produto. */
interface EscolhaVinculoAmazon extends ProdutoVinculoAmazon {
  /** The package warning was accepted for THIS choice, so a repeat keeps the answer. */
  readonly pacoteConfirmado?: boolean;
}

type DesfechoVinculoAmazon =
  | { readonly tipo: 'vinculado' | 'pacote' | 'falha' | 'incerto'; readonly mensagem: string }
  | { readonly tipo: 'ja-vinculado'; readonly mensagem: string; readonly donoId: string };

const COR_DO_DESFECHO: Readonly<Record<DesfechoVinculoAmazon['tipo'], string>> = {
  vinculado: 'blue',
  pacote: 'yellow',
  'ja-vinculado': 'yellow',
  incerto: 'yellow',
  falha: 'red',
};

/** The notification's texts are long; hovering one pauses it. */
const DURACAO_AVISO_MS = 30_000;

/** What accepting a package does, next to the backend code's own explanation. */
const CONSEQUENCIA_DO_PACOTE =
  'Se você confirmar, o estoque unitário do produto passa a ser enviado a este anúncio de pacote.';

const hrefDoProduto = (id: string) => `/produtos/${encodeURIComponent(id)}/editar`;

/**
 * The produtos whose SKU is EXACTLY `sku` (no trim, no case fold), each family
 * of one shown once. One query per mount or per new `vez`: never retried on its
 * own, never served from an earlier answer, and never from the local cache, whose
 * empty answer would read as "no produto has this SKU".
 */
export function useSugestoesProdutoAmazon(
  db: Firestore,
  sku: string | null,
  vez = 0,
): UseQueryResult<ProdutoVinculoAmazon[]> {
  return useQuery({
    queryKey: ['amazon', 'vinculo-sugestoes', sku, vez],
    queryFn: async () => {
      const snap = await getDocsFromServer(
        buildQuery(produtoCollection.ref(db, {}), [
          whereOp('sku', '==', sku),
          limit(LIMITE_SUGESTOES_VINCULO_AMAZON),
        ]),
      );
      return sugestoesDeProdutoAmazon(
        snap.docs.map((d) => {
          const { nome, sku: skuDoProduto, paiId, filhoUnicoId } = d.data();
          return { id: d.id, nome, sku: skuDoProduto, paiId, filhoUnicoId };
        }),
      );
    },
    enabled: sku !== null,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
}

function desfechoDaFalha(err: unknown): DesfechoVinculoAmazon {
  const falha = desfechoDaFalhaDoVinculoAmazon(err);
  if (falha === null) {
    // Not a failure of the call itself: keep the original where it can be read.
    console.error('[amazon] vínculo do anúncio falhou', err);
    return {
      tipo: 'incerto',
      mensagem: `Não foi possível confirmar o vínculo. ${MENSAGEM_VINCULO_AMAZON_INCERTO}`,
    };
  }
  const { mensagem, incerto } = falha;
  if (err instanceof AmazonBackendError) {
    if (err.codigo === CODIGO_ERRO_VINCULO_AMAZON.CONFIRMAR_PACOTE) {
      return { tipo: 'pacote', mensagem: `${mensagem} ${CONSEQUENCIA_DO_PACOTE}` };
    }
    const donoId = produtoJaVinculadoAmazon(err);
    if (donoId !== null) return { tipo: 'ja-vinculado', mensagem, donoId };
  }
  return { tipo: incerto ? 'incerto' : 'falha', mensagem };
}

/** The outcome as a global notification, for an operator who can no longer see the panel. */
function avisar(titulo: string, desfecho: DesfechoVinculoAmazon): void {
  showCopyableNotification({
    title: titulo,
    message: desfecho.mensagem,
    color: COR_DO_DESFECHO[desfecho.tipo],
    autoClose: desfecho.tipo === 'incerto' ? false : DURACAO_AVISO_MS,
    link:
      desfecho.tipo === 'ja-vinculado'
        ? { href: hrefDoProduto(desfecho.donoId), label: 'Abrir o produto vinculado' }
        : null,
  });
}

export interface OpcoesVinculoAmazon {
  /** The notification's title. */
  readonly titulo: string;
  /** Whether the panel is on screen; an outcome that lands while it is not is notified. */
  readonly visivel: boolean;
  /** The ONE request. */
  readonly postar: (
    client: AmazonClient,
    pedido: { readonly produtoId: string; readonly confirmarPacote: boolean },
  ) => Promise<RespostaVinculoAmazon>;
  /** The text of a link that was made. */
  readonly mensagem: (resposta: RespostaVinculoAmazon) => string;
  /** Closes the panel on success; the text then goes to a notification. */
  readonly aoVincular?: () => void;
}

export interface VinculoAmazonEmCurso {
  readonly semCliente: boolean;
  readonly escolha: ProdutoVinculoAmazon | null;
  readonly desfecho: DesfechoVinculoAmazon | null;
  readonly enviando: boolean;
  /** Picks a produto and drops the last outcome, which was about another choice. */
  readonly escolher: (produto: ProdutoVinculoAmazon) => void;
  /** Posts the choice. */
  readonly vincular: () => void;
  /** Posts the same choice again, the package accepted. */
  readonly confirmarPacote: () => void;
  /** Makes `produto` the choice and posts it. */
  readonly vincularA: (produto: ProdutoVinculoAmazon) => void;
  readonly limpar: () => void;
}

export function useVinculoAmazon({
  titulo,
  visivel,
  postar,
  mensagem,
  aoVincular,
}: OpcoesVinculoAmazon): VinculoAmazonEmCurso {
  const client = useAmazonClient();
  const [escolha, setEscolha] = useState<EscolhaVinculoAmazon | null>(null);
  const [desfecho, setDesfecho] = useState<DesfechoVinculoAmazon | null>(null);
  const [enviando, setEnviando] = useState(false);
  // Both are read only in handlers (`react-hooks/refs`).
  const emVoo = useRef(false);
  const naTela = useRef(false);

  useEffect(() => {
    naTela.current = visivel;
    return () => {
      naTela.current = false;
    };
  }, [visivel]);

  async function enviar(alvo: EscolhaVinculoAmazon): Promise<void> {
    // Two clicks in one frame: `enviando` has not re-rendered the button yet.
    if (!client || emVoo.current) return;
    emVoo.current = true;
    setEscolha(alvo);
    setDesfecho(null);
    setEnviando(true);
    let fim: DesfechoVinculoAmazon;
    try {
      const resposta = await postar(client, {
        produtoId: alvo.id,
        confirmarPacote: alvo.pacoteConfirmado === true,
      });
      fim = { tipo: 'vinculado', mensagem: mensagem(resposta) };
    } catch (err) {
      // ⚠️ Nothing may rethrow out of an async click handler: no boundary sees
      // it, and the operator would be told nothing. A FirebaseError is the ID
      // token's: the request never left.
      fim =
        err instanceof FirebaseError
          ? { tipo: 'falha', mensagem: MENSAGEM_VINCULO_AMAZON_SESSAO }
          : desfechoDaFalha(err);
    }
    emVoo.current = false;
    setEnviando(false);
    const fechar = fim.tipo === 'vinculado' && aoVincular !== undefined;
    if (!naTela.current || fechar) avisar(titulo, fim);
    if (fim.tipo === 'vinculado') setEscolha(null);
    if (fechar) aoVincular();
    else setDesfecho(fim);
  }

  return {
    semCliente: client === null,
    escolha,
    desfecho,
    enviando,
    escolher: ({ id, nome, sku }) => {
      setEscolha({ id, nome, sku });
      setDesfecho(null);
    },
    vincular: () => {
      if (escolha !== null) void enviar(escolha);
    },
    confirmarPacote: () => {
      if (escolha !== null) void enviar({ ...escolha, pacoteConfirmado: true });
    },
    vincularA: ({ id, nome, sku }) => void enviar({ id, nome, sku }),
    limpar: () => {
      setEscolha(null);
      setDesfecho(null);
    },
  };
}

/**
 * The produto that already holds the SKU, by name (one `getDoc`, on this rare
 * refusal only; its id while loading or when it cannot be read).
 */
function ProdutoDono({
  db,
  donoId,
  onUsar,
}: {
  readonly db: Firestore;
  readonly donoId: string;
  readonly onUsar?: (dono: ProdutoVinculoAmazon) => void;
}) {
  const dono = useQuery({
    queryKey: ['amazon', 'vinculo-dono', donoId],
    queryFn: async () => {
      const dados = (await getDoc(produtoCollection.docRef(db, {}, donoId))).data();
      return { nome: dados?.nome ?? null, sku: dados?.sku ?? null };
    },
    retry: false,
  });
  const nome = dono.data?.nome || donoId;
  return (
    <Stack gap="xs" align="flex-start">
      <Text size="sm">
        Vinculado a:{' '}
        {/* A new tab: the order line's modal sits over a pedido that may have unsaved edits. */}
        <Anchor
          component={Link}
          href={hrefDoProduto(donoId)}
          target="_blank"
          rel="noopener noreferrer"
          size="sm"
        >
          {nome}
        </Anchor>
      </Text>
      {onUsar && (
        <>
          <Text size="sm">
            Se esse vínculo estiver certo, use o produto vinculado para pedir a reimportação do
            pedido.
          </Text>
          <Button
            type="button"
            size="xs"
            variant="light"
            onClick={() => onUsar({ id: donoId, nome, sku: dono.data?.sku ?? null })}
          >
            Usar o produto vinculado
          </Button>
        </>
      )}
    </Stack>
  );
}

export interface PainelVinculoAmazonProps {
  readonly db: Firestore;
  readonly sku: string;
  readonly sugestoes: UseQueryResult<ProdutoVinculoAmazon[]>;
  readonly vinculo: VinculoAmazonEmCurso;
  /** Offers "Usar o produto vinculado" when another produto already holds the SKU. */
  readonly oferecerDono?: boolean;
  /** Adds a "Fechar" button. */
  readonly onFechar?: () => void;
}

export function PainelVinculoAmazon({
  db,
  sku,
  sugestoes,
  vinculo,
  oferecerDono = false,
  onFechar,
}: PainelVinculoAmazonProps) {
  const { escolha, desfecho, enviando, semCliente } = vinculo;
  const produtos = sugestoes.data;
  const { retry, retrying } = queryRetry(sugestoes);

  return (
    <Stack gap="sm">
      {sugestoes.isLoading && (
        <Group gap="xs">
          <Loader size="xs" />
          <Text size="sm">Buscando produtos com este SKU…</Text>
        </Group>
      )}
      {sugestoes.error !== null && (
        <RetryAlert
          message="Não foi possível buscar os produtos com este SKU. Tente de novo ou escolha o produto na busca abaixo."
          onRetry={retry}
          retrying={retrying}
        />
      )}
      {produtos?.length === 0 && (
        <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
          Nenhum produto do ERP tem exatamente o SKU &quot;{sku}&quot;. Escolha o produto na busca
          abaixo.
        </Text>
      )}
      {produtos !== undefined && produtos.length > 0 && (
        <Radio.Group
          label="Produtos com este SKU"
          value={escolha?.id ?? null}
          onChange={(id) => {
            const produto = produtos.find((p) => p.id === id);
            if (produto) vinculo.escolher(produto);
          }}
        >
          <Stack gap="xs" mt={4}>
            {produtos.map((p) => (
              <Radio
                key={p.id}
                value={p.id}
                label={p.nome}
                description={`SKU: ${p.sku ?? '—'}`}
                disabled={enviando}
              />
            ))}
          </Stack>
        </Radio.Group>
      )}

      <ProdutoPicker
        db={db}
        value={null}
        onChange={(r) => {
          if (r) vinculo.escolher({ id: r.id, nome: r.data.nome, sku: r.data.sku });
        }}
        label="Outro produto"
        placeholder="Buscar por nome ou SKU…"
        disabled={enviando}
      />

      {escolha !== null && (
        <Text size="sm">
          Produto escolhido: <b>{escolha.nome}</b>
          {escolha.sku ? ` (SKU: ${escolha.sku})` : ''}
        </Text>
      )}

      {desfecho !== null && (
        <Alert color={COR_DO_DESFECHO[desfecho.tipo]} variant="light">
          <Stack gap="xs" align="flex-start">
            <Text size="sm">{desfecho.mensagem}</Text>
            {desfecho.tipo === 'ja-vinculado' && (
              <ProdutoDono
                db={db}
                donoId={desfecho.donoId}
                onUsar={oferecerDono ? vinculo.vincularA : undefined}
              />
            )}
            {desfecho.tipo === 'pacote' && (
              <Button type="button" size="xs" color="yellow" onClick={vinculo.confirmarPacote}>
                Vincular mesmo sendo um pacote
              </Button>
            )}
          </Stack>
        </Alert>
      )}
      {semCliente && (
        <Text size="sm" c="red">
          {MENSAGEM_SEM_CLIENTE_AMAZON}
        </Text>
      )}

      <Group justify="flex-end">
        {onFechar && (
          <Button type="button" variant="subtle" onClick={onFechar}>
            Fechar
          </Button>
        )}
        <Button
          type="button"
          onClick={vinculo.vincular}
          loading={enviando}
          // A package is answered by its own button, or by another choice.
          disabled={semCliente || escolha === null || desfecho?.tipo === 'pacote'}
        >
          Vincular
        </Button>
      </Group>
    </Stack>
  );
}
