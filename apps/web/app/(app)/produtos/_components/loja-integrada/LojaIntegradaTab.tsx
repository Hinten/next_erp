'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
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
import { type RascunhoCartaoLi, SEM_RASCUNHO_LI } from '@/lib/loja-integrada/fichaAnuncio';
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
  readonly produtoSujoForaDoFormulario: CartaoAnuncioLiProps['produtoSujoForaDoFormulario'];
  /** Whether some card holds typed text that no Enviar took. Silent until the tab is opened. */
  readonly onDirtyChange: (sujo: boolean) => void;
}

/** What was typed and chosen on each conta's card. */
type RascunhosLi = ReadonlyMap<string, RascunhoCartaoLi>;
const SEM_RASCUNHOS: RascunhosLi = new Map();
const temTextoLi = ({ edicao }: RascunhoCartaoLi) => edicao !== null;

/**
 * The produto editor's **Loja Integrada** tab (master plan step 11, edit screen only): one listing
 * card per ACTIVE store. Nothing is read until the tab is first opened.
 *
 * The produto's save never sends a card, so the tab registers no flush and is not a persistent
 * section: hidden, its cards stop polling, and they read again when it shows. What was typed and not
 * sent is told to the page, which stops who would leave with it.
 */
export function LojaIntegradaTab({ produtoId, ...resto }: LojaIntegradaTabProps) {
  return (
    <AbaDeCanal produtoId={produtoId} placeholderTestId="li-tab-placeholder">
      {(id) => <AnunciosDoProdutoLi key={id} produtoId={id} {...resto} />}
    </AbaDeCanal>
  );
}

/** What has to hold before any store is asked. */
function AnunciosDoProdutoLi({ produto, onDirtyChange, ...resto }: LojaIntegradaTabProps) {
  // ⚠️ Above every early return, here and below: each of them takes the cards away, and what a
  // person typed outlives that (a tab hidden for long reads its contas again).
  const [rascunhos, setRascunhos] = useState(SEM_RASCUNHOS);
  const guardadosRef = useRef(SEM_RASCUNHOS);
  /** The last thing the page was told. */
  const ditoRef = useRef<boolean | null>(null);
  const dizer = useCallback(
    (sujo: boolean) => {
      if (sujo === ditoRef.current) return;
      ditoRef.current = sujo;
      onDirtyChange(sujo);
    },
    [onDirtyChange],
  );
  const mudarRascunho = useCallback<ContasLiProps['onRascunho']>(
    (contaId, atualizar) => {
      const antes = guardadosRef.current;
      const depois = new Map(antes).set(contaId, atualizar(antes.get(contaId) ?? SEM_RASCUNHO_LI));
      guardadosRef.current = depois;
      setRascunhos(depois);
      // ⚠️ Here too: an answer may take the last text while the tab is hidden, and no effect runs then.
      if (![...depois.values()].some(temTextoLi)) dizer(false);
    },
    [dizer],
  );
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
  return (
    <ContasLi
      produto={produto}
      rascunhos={rascunhos}
      onRascunho={mudarRascunho}
      onDirtyChange={dizer}
      {...resto}
    />
  );
}

interface ContasLiProps extends Omit<CartaoAnuncioLiProps, 'contaId' | 'rascunho' | 'onRascunho'> {
  readonly db: Firestore;
  readonly rascunhos: RascunhosLi;
  readonly onRascunho: (
    contaId: string,
    atualizar: (antes: RascunhoCartaoLi) => RascunhoCartaoLi,
  ) => void;
  readonly onDirtyChange: LojaIntegradaTabProps['onDirtyChange'];
}

function ContasLi({ db, rascunhos, onRascunho, onDirtyChange, ...doCartao }: ContasLiProps) {
  const { rows, query } = useIntegracoes(db);
  // ⚠️ By the data, not by the status alone: a later read that fails must not take the cards away.
  const lidas = query.data !== undefined;
  const contas = rows.filter(
    ({ data }) => data.tipo === INTEGRACAO_TIPO.lojaIntegrada && data.ativo === true,
  );
  const digitada = (contaId: string) => temTextoLi(rascunhos.get(contaId) ?? SEM_RASCUNHO_LI);
  // Contas not read yet: any of them may be listed. A conta that is not listed has no card to send
  // or undo the text on, so it holds nobody back.
  const sujo = (lidas ? contas.map(({ id }) => id) : [...rascunhos.keys()]).some(digitada);
  // ⚠️ No cleanup: a hidden tab runs it, and would tell the page that nothing is typed here.
  useEffect(() => {
    onDirtyChange(sujo);
  }, [sujo, onDirtyChange]);

  if (!lidas) {
    return query.isError ? (
      <RetryAlert
        message="Não foi possível ler as contas da Loja Integrada."
        onRetry={() => void query.refetch()}
      />
    ) : (
      <Carregando rotulo="Carregando as contas" />
    );
  }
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
      items={contas.map(({ id, data }) => ({ id, label: data.nome, dirty: digitada(id) }))}
      testIdPrefix="li"
      renderPanel={(contaId) => (
        <CartaoAnuncioLi
          contaId={contaId}
          rascunho={rascunhos.get(contaId) ?? SEM_RASCUNHO_LI}
          onRascunho={(atualizar) => onRascunho(contaId, atualizar)}
          {...doCartao}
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
