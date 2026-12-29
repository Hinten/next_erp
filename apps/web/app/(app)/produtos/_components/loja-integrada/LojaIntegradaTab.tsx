'use client';

import Link from 'next/link';
import { Alert, Anchor, Group, Loader, Text } from '@mantine/core';
import type { Firestore } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';

import { RetryAlert } from '@/components/feedback/RetryAlert';
import { usePermission } from '@/lib/auth';
import { useIntegracoes } from '@/lib/data/useIntegracoes';
import { useBackendLojaIntegrada } from '@/lib/loja-integrada/client';
import { mensagemBackendIndisponivel } from '@/lib/loja-integrada/erros';
import { AbaDeCanal } from '../marketplace/AbaDeCanal';
import { ContaTabs } from '../marketplace/ContaTabs';
import { CartaoAnuncioLi, type CartaoAnuncioLiProps } from './CartaoAnuncioLi';

export interface LojaIntegradaTabProps {
  readonly produtoId: string;
  readonly db: Firestore;
  /** As stored; `undefined` until the produto has loaded. */
  readonly produto:
    | (CartaoAnuncioLiProps['produto'] & { readonly paiId: string | null })
    | undefined;
  /** Its live variations. */
  readonly filhos: CartaoAnuncioLiProps['filhos'];
}

/**
 * The produto editor's **Loja Integrada** tab (master plan step 11, edit screen only): one listing
 * card per ACTIVE store. Nothing is read until the tab is first opened.
 *
 * Every click acts at once, in the store or on the links, and none waits for the produto's save. So
 * the tab registers no flush and is not a persistent section: hidden, its cards stop polling, and
 * they read again when it shows.
 */
export function LojaIntegradaTab({ produtoId, ...resto }: LojaIntegradaTabProps) {
  return (
    <AbaDeCanal produtoId={produtoId} placeholderTestId="li-tab-placeholder">
      {(id) => <AnunciosDoProdutoLi key={id} produtoId={id} {...resto} />}
    </AbaDeCanal>
  );
}

/** What has to hold before any store is asked. */
function AnunciosDoProdutoLi({ produto, ...resto }: LojaIntegradaTabProps) {
  const leitura = usePermission(PERM.integracao.read);
  const { indisponivel } = useBackendLojaIntegrada();

  if (produto === undefined) return <Carregando rotulo="Carregando o produto" />;
  if (produto.paiId) {
    return (
      <Alert color="blue" variant="light">
        O anúncio da Loja Integrada fica no produto principal.{' '}
        <Anchor component={Link} href={`/produtos/${produto.paiId}/editar`} size="sm">
          Abrir o produto principal
        </Anchor>
      </Alert>
    );
  }
  if (leitura.loading) return <Carregando rotulo="Carregando as permissões" />;
  if (!leitura.allowed) {
    return (
      <Text size="sm" c="dimmed">
        Para ver os anúncios da Loja Integrada, o seu cargo precisa da permissão de leitura de
        Integrações.
      </Text>
    );
  }
  if (indisponivel !== null) {
    return (
      <Alert color="orange" variant="light">
        {mensagemBackendIndisponivel(indisponivel)}
      </Alert>
    );
  }
  return <ContasLi produto={produto} {...resto} />;
}

function ContasLi({
  db,
  produtoId,
  produto,
  filhos,
}: Pick<CartaoAnuncioLiProps, 'produtoId' | 'produto' | 'filhos'> & { db: Firestore }) {
  const { rows, query } = useIntegracoes(db);

  // ⚠️ By the data, not by the status alone: a later read that fails must not take the cards away.
  if (query.data === undefined) {
    return query.isError ? (
      <RetryAlert
        message="Não foi possível ler as contas da Loja Integrada."
        onRetry={() => void query.refetch()}
      />
    ) : (
      <Carregando rotulo="Carregando as contas" />
    );
  }
  const contas = rows.filter(
    ({ data }) => data.tipo === INTEGRACAO_TIPO.lojaIntegrada && data.ativo === true,
  );
  if (contas.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        Nenhuma conta ativa da Loja Integrada.{' '}
        <Anchor component={Link} href="/canais/loja-integrada" size="sm">
          Ver em Canais de venda
        </Anchor>
      </Text>
    );
  }
  return (
    <ContaTabs
      items={contas.map(({ id, data }) => ({ id, label: data.nome }))}
      testIdPrefix="li"
      renderPanel={(contaId) => (
        <CartaoAnuncioLi
          contaId={contaId}
          produtoId={produtoId}
          produto={produto}
          filhos={filhos}
        />
      )}
    />
  );
}

function Carregando({ rotulo }: { rotulo: string }) {
  return (
    <Group justify="center" py="md" role="status" aria-label={rotulo}>
      <Loader size="sm" />
    </Group>
  );
}
