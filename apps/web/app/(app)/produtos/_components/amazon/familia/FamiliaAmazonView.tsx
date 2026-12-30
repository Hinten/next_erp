'use client';

import type { ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { Alert, Button, Group, Loader, Stack, Text, Title } from '@mantine/core';
import { FirebaseError } from 'firebase/app';
import { FORMA_RAIZ_ERP } from '@delfrance/schemas';
import { RecordAbsenceAlert } from '@delfrance/ui';

import { LIMITE_FILHOS_FAMILIA_AMAZON } from '@/lib/amazon/familia';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { LinhaFamiliaAmazon } from './LinhaFamiliaAmazon';
import { useFamiliaAmazon, type FamiliaAmazonPronta } from './useFamiliaAmazon';

/**
 * The read-only Amazon family page (master plan step 11, PRs 11-c2 and 11-c3): the root, every
 * child it lists or proves and, per row, the Amazon docs of one conta with their stored outcomes
 * and an issue count. It makes no Amazon call and writes nothing. It reads `useSearchParams`, so
 * its page wraps it in a Suspense boundary.
 */
export function FamiliaAmazonView({ id, contaId }: { id: string; contaId: string }) {
  const busca = useSearchParams();
  const { estado, atualizar, atualizando } = useFamiliaAmazon({
    db: getFirebaseFirestore(),
    id,
    contaId,
    produtoParam: busca.get('produto'),
    sku: busca.get('sku'),
  });
  const tentar = (rotulo: string) => (
    <Button type="button" size="xs" variant="default" loading={atualizando} onClick={atualizar}>
      {rotulo}
    </Button>
  );

  switch (estado.tipo) {
    case 'carregando':
    case 'redirecionando':
      return (
        <Group
          justify="center"
          py="xl"
          role="status"
          aria-label="Carregando os anúncios guardados da família"
        >
          <Loader size="sm" />
        </Group>
      );
    case 'endereco-invalido':
      return <Aviso cor="red">Endereço inválido.</Aviso>;
    case 'nao-encontrado':
      return <RecordAbsenceAlert presence="missing" missing="Produto não encontrado." />;
    case 'familia-ilegivel':
      return <Aviso cor="red">Família ilegível: o pai também tem pai.</Aviso>;
    case 'nao-conferido':
      if (estado.cacheDanificado) {
        return (
          <Stack gap="xs">
            {estado.alvo === 'pai' && (
              <Text size="sm">Não foi possível abrir o pai deste produto.</Text>
            )}
            <RecordAbsenceAlert presence="outdated" />
          </Stack>
        );
      }
      return (
        <Aviso cor="yellow" acao={tentar('Tentar de novo')}>
          {estado.alvo === 'pai'
            ? 'Sem conexão: não foi possível conferir o pai deste produto.'
            : 'Sem conexão: não foi possível conferir o produto.'}
        </Aviso>
      );
    case 'erro':
      return (
        <Aviso cor="red" acao={tentar('Tentar de novo')}>
          {estado.erro instanceof FirebaseError && estado.erro.code === 'permission-denied'
            ? 'O servidor recusou a leitura: seu usuário não tem permissão para ler estes dados.'
            : 'Não foi possível ler os anúncios guardados desta família. Verifique a conexão e tente de novo.'}
        </Aviso>
      );
    case 'pronta':
      return <Familia familia={estado} acao={tentar('Atualizar')} />;
  }
}

function Aviso({ cor, acao, children }: { cor: string; acao?: ReactNode; children: ReactNode }) {
  return (
    <Alert color={cor} variant="light">
      <Stack gap="xs" align="flex-start">
        <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
          {children}
        </Text>
        {acao}
      </Stack>
    </Alert>
  );
}

function Familia({ familia, acao }: { familia: FamiliaAmazonPronta; acao: ReactNode }) {
  const { linhas, forma, paiAusente, excedeLimite } = familia;
  const produtoSimples = paiAusente || forma === FORMA_RAIZ_ERP.raizSimples;
  return (
    <Stack gap="md">
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <Stack gap={2} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          <Title order={2}>{linhas[0]?.nome ?? familia.raiz.id}</Title>
          <Text c="dimmed">Anúncios na Amazon · Conta {familia.contaId}</Text>
        </Stack>
        {acao}
      </Group>

      {familia.doCache && (
        <Aviso cor="yellow">
          Lista não conferida com o servidor: ela veio do cache deste navegador e pode estar
          desatualizada.
        </Aviso>
      )}
      {paiAusente && <Aviso cor="yellow">O pai deste produto não foi encontrado.</Aviso>}
      {excedeLimite && (
        <Aviso cor="yellow">
          {`A família tem mais de ${String(LIMITE_FILHOS_FAMILIA_AMAZON)} filhos; só os ${String(LIMITE_FILHOS_FAMILIA_AMAZON)} primeiros estão aqui.`}
        </Aviso>
      )}
      {forma === FORMA_RAIZ_ERP.formaIlegivel && !paiAusente && (
        <Aviso cor="yellow">
          Forma ilegível: os campos de família destes produtos não seguem nenhuma forma conhecida.
          Cada produto aparece em sua própria linha.
        </Aviso>
      )}
      {familia.ponteiroRefutado !== null && (
        <Aviso cor="yellow">
          {`Forma ilegível: filhoUnicoId aponta para outro produto. (produto ${familia.ponteiroRefutado})`}
        </Aviso>
      )}
      {/* A child stored with no nome is missed by the read by nome; the banner above already
          says the list is cut. */}
      {familia.recuperados.length > 0 && !excedeLimite && (
        <Aviso cor="yellow">
          A família pode estar incompleta: um filho não veio na leitura por nome.
        </Aviso>
      )}
      {/* Only a produto whose read the server did not confirm: its docs are not here. */}
      {familia.foraDaLista.map((candidato) => (
        <Aviso key={candidato.id} cor="yellow">
          {candidato.membroUnico
            ? 'O membro único indicado não veio na lista de filhos; seus anúncios não estão aqui.'
            : 'O produto aberto não veio na lista de filhos.'}{' '}
          (produto {candidato.id})
        </Aviso>
      ))}
      {familia.vazia && !familia.doCache && (
        <Aviso cor="blue">
          {/* A produto the page did not read may hold this conta's docs: a child past the
              limit, a candidate only the cache answered, with no doc, or another child stored
              with no nome, which a proven child shows the read by nome can miss. */}
          {excedeLimite || familia.foraDaLista.length > 0 || familia.recuperados.length > 0
            ? 'Nenhum anúncio desta conta nesta família entre os produtos lidos.'
            : 'Nenhum anúncio desta conta nesta família.'}
        </Aviso>
      )}

      {linhas.map((linha) => (
        <LinhaFamiliaAmazon
          key={linha.produtoIds.join('+')}
          linha={linha}
          produtoSimples={produtoSimples && linha.papel === 'raiz'}
        />
      ))}
    </Stack>
  );
}
