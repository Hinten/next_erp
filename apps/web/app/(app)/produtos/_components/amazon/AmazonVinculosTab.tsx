'use client';

import { useRef, useState } from 'react';
import { Alert, Button, Group, Loader, Modal, Paper, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { skipToken, useQuery } from '@tanstack/react-query';
import { FirebaseError } from 'firebase/app';
import { deleteDoc, getDocs, getDocsFromServer, type Firestore } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';

import { membroUnicoDaRaizAmazon } from '@/lib/amazon/familia';
import {
  LIMITE_FILHOS_DESVINCULO_AMAZON,
  lerVinculoAmazonDoProduto,
  vinculosQueApontamAmazon,
  type DocVinculoAmazon,
  type VinculoAmazonDoProduto,
} from '@/lib/amazon/vinculo';
import { usePermission } from '@/lib/auth';
import { prodAmazonCollection } from '@/lib/data/produtoMarketplaceSubcollections';
import { useIntegracoes, type UseIntegracoesResult } from '@/lib/data/useIntegracoes';
import { AbaDeCanal } from '../marketplace/AbaDeCanal';

/** How many produtos' links an unlink reads at once. */
const LEITURAS_SIMULTANEAS = 5;

/**
 * The page's live children query (`paiId ==` this produto), as `useSnapshot`
 * answers it: the unlink's family check needs to know WHERE the answer came from.
 */
export interface FilhosDoProduto {
  readonly data:
    | readonly { readonly id: string; readonly data: { readonly nome?: string | null } }[]
    | undefined;
  readonly loading: boolean;
  readonly error: FirebaseError | undefined;
  readonly fromCache?: boolean;
}

interface VinculosAmazonProps {
  db: Firestore;
  produtoId: string;
  /**
   * The produto's family fields; `null` until its doc has loaded, and nothing is read before that.
   * Typed as stored: a doc that fails its schema reaches the page raw, so either field may hold
   * any value.
   */
  produto: { readonly paiId?: unknown; readonly filhoUnicoId?: unknown } | null;
  filhos: FilhosDoProduto;
}

/**
 * The produto editor's **Amazon** tab (step 9, edit screen only): the Amazon SKUs
 * linked to this produto, and the unlink. A link is MADE elsewhere (the conta
 * screen, the order line). Nothing is read until the tab is first opened.
 *
 * ⚠️ The unlink deletes at once, behind a confirmation, and is not staged until
 * the produto is saved: a link is a channel record with a document of its own,
 * not part of the produto this form saves (as the Shopee tab's own actions). So
 * the tab registers no flush and is not a persistent section.
 */
export function AmazonVinculosTab({ produtoId, ...resto }: VinculosAmazonProps) {
  return (
    <AbaDeCanal produtoId={produtoId} placeholderTestId="amazon-tab-placeholder">
      {(id) => <VinculosAmazon key={id} produtoId={id} {...resto} />}
    </AbaDeCanal>
  );
}

/** One produto's whole `prodAmazon` subcollection: a handful of docs, so no filter. */
async function lerParticao(
  db: Firestore,
  produtoId: string,
  ler: typeof getDocs,
): Promise<{ docs: DocVinculoAmazon[]; doCache: boolean }> {
  const snap = await ler(prodAmazonCollection.ref(db, { produtoId }));
  return {
    docs: snap.docs.map((d) => ({ produtoId, linkId: d.id, dados: d.data() })),
    doCache: snap.metadata.fromCache,
  };
}

/** The links of every produto in `ids`, from the SERVER: offline it rejects. */
async function lerVinculosDoServidor(
  db: Firestore,
  ids: readonly string[],
): Promise<DocVinculoAmazon[]> {
  const docs: DocVinculoAmazon[] = [];
  for (let i = 0; i < ids.length; i += LEITURAS_SIMULTANEAS) {
    const lote = await Promise.all(
      ids.slice(i, i + LEITURAS_SIMULTANEAS).map((id) => lerParticao(db, id, getDocsFromServer)),
    );
    docs.push(...lote.flatMap((particao) => particao.docs));
  }
  return docs;
}

function VinculosAmazon({ db, produtoId, produto, filhos }: VinculosAmazonProps) {
  // A family of one is ONE produto to the operator, and its links sit on the sole
  // member (whose own page redirects here), so both partitions make one list. A
  // pointer that cannot name another document names no member.
  const membroId = produto === null ? null : membroUnicoDaRaizAmazon(produtoId, produto);
  const donos = membroId === null ? [produtoId] : [produtoId, membroId];

  const consulta = useQuery({
    queryKey: ['produto-vinculos-amazon', ...donos],
    // One-shot, not a listener: the stock sync writes its outcome on these docs,
    // and a listener would bill a read for each.
    queryFn:
      produto === null
        ? skipToken
        : async () => {
            const particoes = await Promise.all(donos.map((id) => lerParticao(db, id, getDocs)));
            return {
              docs: particoes.flatMap((particao) => particao.docs),
              doCache: particoes.some((particao) => particao.doCache),
            };
          },
    // Re-read on every opening: a link may have been made on another screen.
    staleTime: 0,
    // Offline, `getDocs` answers from the cache; the default mode would not call it.
    networkMode: 'always',
  });

  if (consulta.isError) {
    return (
      <Alert color="red" variant="light" title="Não foi possível carregar os vínculos da Amazon">
        <Stack gap="xs" align="flex-start">
          <Text size="sm">Verifique a conexão e tente de novo.</Text>
          <BotaoReler consulta={consulta} />
        </Stack>
      </Alert>
    );
  }
  if (consulta.data === undefined) {
    return (
      <Group justify="center" py="md" role="status" aria-label="Carregando os vínculos da Amazon">
        <Loader size="sm" />
      </Group>
    );
  }

  const { docs, doCache } = consulta.data;
  const vinculos = docs
    .map(lerVinculoAmazonDoProduto)
    .filter((vinculo) => vinculo !== null)
    .sort((a, b) => a.sku.localeCompare(b.sku));

  return (
    <Stack gap="md">
      {doCache && (
        <Alert color="yellow" variant="light" title="Lista não conferida com o servidor">
          <Stack gap="xs" align="flex-start">
            <Text size="sm">
              Esta lista veio do cache deste navegador e pode estar desatualizada. Para desvincular,
              é preciso conferi-la com o servidor.
            </Text>
            <BotaoReler consulta={consulta} />
          </Stack>
        </Alert>
      )}
      {vinculos.length > 0 ? (
        <ListaDeVinculos
          db={db}
          produtoId={produtoId}
          donos={donos}
          doCache={doCache}
          vinculos={vinculos}
          filhos={filhos}
          reler={consulta.refetch}
        />
      ) : (
        !doCache && (
          <Alert color="blue" variant="light" title="Nenhum SKU da Amazon vinculado a este produto">
            <Text size="sm">
              Para vincular um SKU, abra a conta em Canais de venda › Amazon, ou use «Vincular
              anúncio Amazon» no item sem produto de um pedido.
            </Text>
            {membroId === null && (filhos.data?.length ?? 0) > 0 && (
              <Text size="sm">Os SKUs das variações aparecem na aba Amazon de cada variação.</Text>
            )}
          </Alert>
        )
      )}
    </Stack>
  );
}

function BotaoReler({
  consulta,
}: {
  consulta: { readonly isFetching: boolean; readonly refetch: () => Promise<unknown> };
}) {
  return (
    <Button
      type="button"
      size="xs"
      variant="default"
      loading={consulta.isFetching}
      onClick={() => void consulta.refetch()}
    >
      Tentar de novo
    </Button>
  );
}

/** What the page's children query allows an unlink to do. */
type SituacaoDaFamilia =
  | { readonly tipo: 'pronta'; readonly filhos: NonNullable<FilhosDoProduto['data']> }
  | { readonly tipo: 'verificando' | 'erro' | 'demais' };

/** Fail closed: "no children" counts only when the SERVER said so. */
function situacaoDaFamilia(filhos: FilhosDoProduto): SituacaoDaFamilia {
  if (filhos.error !== undefined) return { tipo: 'erro' };
  if (filhos.loading || filhos.fromCache !== false || filhos.data === undefined) {
    return { tipo: 'verificando' };
  }
  if (filhos.data.length > LIMITE_FILHOS_DESVINCULO_AMAZON) return { tipo: 'demais' };
  return { tipo: 'pronta', filhos: filhos.data };
}

function rotuloDaConta(contaId: string | null, integracoes: UseIntegracoesResult): string {
  if (contaId === null) return 'não identificada';
  const conta = integracoes.byId.get(contaId);
  if (conta !== undefined) return conta.nome || contaId;
  if (integracoes.status === 'pending') return '…';
  return integracoes.status === 'success' ? `${contaId} (não encontrada)` : contaId;
}

const citar = (textos: readonly string[]) =>
  [...new Set(textos)].map((texto) => `«${texto}»`).join(', ');

function ListaDeVinculos({
  db,
  produtoId,
  donos,
  doCache,
  vinculos,
  filhos,
  reler,
}: Omit<VinculosAmazonProps, 'produto'> & {
  /** The produtos whose links the tab lists: this one and, in a family of one, its sole member. */
  donos: readonly string[];
  doCache: boolean;
  vinculos: readonly VinculoAmazonDoProduto[];
  reler: () => Promise<unknown>;
}) {
  // The rules' own bit for deleting a link doc.
  const { allowed: podeDesvincular } = usePermission(PERM.produto.delete);
  // Read here, not above, so a produto with no link costs no conta read.
  const integracoes = useIntegracoes(db);
  const [alvo, setAlvo] = useState<VinculoAmazonDoProduto | null>(null);
  const [recusa, setRecusa] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  // The double-click guard: a second click can land before `ocupado` renders.
  const emVoo = useRef(false);

  // Only this page's produto can have children; its sole member has none.
  const familia: SituacaoDaFamilia =
    alvo === null || alvo.produtoId === produtoId
      ? situacaoDaFamilia(filhos)
      : { tipo: 'pronta', filhos: [] };

  function abrir(vinculo: VinculoAmazonDoProduto) {
    setRecusa(null);
    setAlvo(vinculo);
  }

  function fechar() {
    if (!emVoo.current) setAlvo(null);
  }

  /**
   * Deleting a link that another one names as its parent would leave that other
   * one refused by the stock and price syncs, so any such pointer refuses here.
   *
   * ⚠️ The tab's own produtos are read again too, children or not: offline,
   * `deleteDoc` never settles and the queued delete runs hours later, so a
   * server read that rejects is what refuses the unlink while nothing was queued.
   */
  async function desvincular() {
    if (emVoo.current || doCache || alvo === null || familia.tipo !== 'pronta') return;
    emVoo.current = true;
    setOcupado(true);
    setRecusa(null);
    let conferido = false;
    try {
      const ids = new Set([...donos, ...familia.filhos.map((filho) => filho.id)]);
      const apontam = vinculosQueApontamAmazon(alvo, await lerVinculosDoServidor(db, [...ids]));
      const daAba = apontam.filter((doc) => donos.includes(doc.produtoId));
      if (daAba.length > 0) {
        const skus = daAba.map((doc) => lerVinculoAmazonDoProduto(doc)?.sku ?? 'sem SKU');
        setRecusa(
          `Outro vínculo deste produto depende deste: SKU ${citar(skus)}. Desvincule-o antes. ` +
            'Nada foi removido.',
        );
        return;
      }
      if (apontam.length > 0) {
        const nomes = familia.filhos
          .filter((filho) => apontam.some((doc) => doc.produtoId === filho.id))
          .map((filho) => filho.data.nome || filho.id);
        setRecusa(
          `Anúncios de variações dependem deste vínculo: ${citar(nomes)}. Desvincule-os antes, ` +
            'na aba Amazon de cada variação. Nada foi removido.',
        );
        return;
      }
      conferido = true;
      await deleteDoc(prodAmazonCollection.docRef(db, { produtoId: alvo.produtoId }, alvo.linkId));
      notifications.show({ color: 'green', message: `SKU «${alvo.sku}» desvinculado.` });
      setAlvo(null);
      await reler();
    } catch (err) {
      if (!(err instanceof FirebaseError)) throw err;
      setRecusa(mensagemDaFalha(err, conferido));
    } finally {
      emVoo.current = false;
      setOcupado(false);
    }
  }

  return (
    <>
      <Stack gap="xs">
        {vinculos.map((vinculo) => (
          <Paper
            key={`${vinculo.produtoId}/${vinculo.linkId}`}
            withBorder
            p="sm"
            data-testid={`amazon-vinculo-${vinculo.linkId}`}
          >
            <Group justify="space-between" gap="sm">
              <Stack gap={2} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <Text fw={600}>SKU {vinculo.sku}</Text>
                {vinculo.nome !== null && <Text size="sm">{vinculo.nome}</Text>}
                <Text size="sm" c="dimmed">
                  ASIN: {vinculo.asin ?? 'não informado'} · Conta:{' '}
                  {rotuloDaConta(vinculo.contaId, integracoes)}
                </Text>
              </Stack>
              {podeDesvincular && (
                <Button
                  type="button"
                  size="xs"
                  variant="light"
                  color="red"
                  disabled={doCache || ocupado}
                  aria-label={`Desvincular o SKU ${vinculo.sku}`}
                  onClick={() => abrir(vinculo)}
                >
                  Desvincular
                </Button>
              )}
            </Group>
          </Paper>
        ))}
      </Stack>

      <Modal opened={alvo !== null} onClose={fechar} title="Desvincular SKU da Amazon" centered>
        {alvo !== null && (
          // React events cross the portal: without this, a submit in here would
          // reach the produto's <form> and save the produto.
          <div onSubmit={(e) => e.stopPropagation()}>
            <Stack gap="md">
              <Text size="sm">
                O SKU «{alvo.sku}» da conta «{rotuloDaConta(alvo.contaId, integracoes)}» deixa de
                estar vinculado a este produto no ERP.
              </Text>
              <Text size="sm">
                A Amazon não é chamada: o anúncio continua lá. Se este é o único vínculo do SKU
                nesta conta, o anúncio fica com a última quantidade e o último preço, e os novos
                pedidos dele chegam sem produto até ele ser vinculado de novo.
              </Text>
              <EstadoDaFamilia familia={familia} />
              {recusa !== null && (
                <Alert color="red" variant="light" title="Não desvinculado">
                  {recusa}
                </Alert>
              )}
              <Group justify="flex-end" gap="sm">
                <Button type="button" variant="default" disabled={ocupado} onClick={fechar}>
                  Cancelar
                </Button>
                <Button
                  type="button"
                  color="red"
                  loading={ocupado}
                  disabled={doCache || familia.tipo !== 'pronta'}
                  onClick={() => void desvincular()}
                >
                  Desvincular
                </Button>
              </Group>
            </Stack>
          </div>
        )}
      </Modal>
    </>
  );
}

/** Why the confirmation waits or is refused before any click. */
function EstadoDaFamilia({ familia }: { familia: SituacaoDaFamilia }) {
  if (familia.tipo === 'pronta') return null;
  if (familia.tipo === 'verificando') {
    return (
      <Group gap="xs" role="status">
        <Loader size="xs" />
        <Text size="sm" c="dimmed">
          Verificando as variações deste produto no servidor…
        </Text>
      </Group>
    );
  }
  return (
    <Alert color="red" variant="light" title="Não é possível desvincular">
      {familia.tipo === 'demais'
        ? `Este produto tem mais de ${String(LIMITE_FILHOS_DESVINCULO_AMAZON)} variações, e o ERP ` +
          'só confere até esse número antes de remover um vínculo.'
        : 'Não foi possível conferir as variações deste produto. Recarregue a página e tente de novo.'}
    </Alert>
  );
}

/** `conferido`: the pointer check had passed, so it was the delete that failed. */
function mensagemDaFalha(err: FirebaseError, conferido: boolean): string {
  if (!conferido) {
    return (
      'Não foi possível conferir os vínculos no servidor. Nada foi removido: verifique a conexão ' +
      'e tente de novo.'
    );
  }
  if (err.code === 'permission-denied') {
    return 'O servidor recusou: seu usuário não tem permissão para excluir vínculos de produtos.';
  }
  return 'O vínculo não foi removido. Tente de novo.';
}
