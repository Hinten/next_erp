'use client';

import Link from 'next/link';
import { Button } from '@mantine/core';
import { PERM } from '@delfrance/auth';
import { INTEGRACAO_TIPO, integracaoMeta, integracaoSchema } from '@delfrance/schemas';
import { TableView } from '@delfrance/ui';
import { usePermission } from '@/lib/auth';
import { integracaoCollection } from '@/lib/data/integracaoCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';

export default function TikTokShopPage() {
  const { allowed: canCreate } = usePermission(PERM.integracao.write);
  return (
    <TableView<typeof integracaoSchema>
      title="TikTok Shop"
      description="Selecione a conta para importar pedidos por CSV."
      schema={integracaoSchema}
      collection={integracaoCollection}
      db={getFirebaseFirestore()}
      meta={integracaoMeta}
      queryParams={{ tipo: INTEGRACAO_TIPO.tiktok }}
      defaultColumns={['nome', 'ativo']}
      rowHref={(id) => '/canais/tiktok/' + id}
      rowLinkColumn="nome"
      renderNewButton={() =>
        canCreate ? (
          <Button component={Link} href="/canais/tiktok/novo">
            Nova conta
          </Button>
        ) : null
      }
    />
  );
}
