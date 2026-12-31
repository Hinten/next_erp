'use client';

import { Anchor, Stack, Text, Title } from '@mantine/core';
import Link from 'next/link';
import { AtendenteIa } from './_components/AtendenteIa';

/** `/configuracoes/ia/atendimento` — every setting of the WhatsApp AI attendant. */
export default function AtendimentoIaPage() {
  return (
    <Stack>
      <Anchor component={Link} href="/configuracoes/ia" size="sm">
        Inteligência artificial
      </Anchor>
      <Stack gap={4}>
        <Title order={2}>Atendente de WhatsApp</Title>
        <Text size="sm" c="dimmed">
          Atende os clientes no primeiro contato e passa a conversa para uma pessoa quando precisa.
        </Text>
      </Stack>
      <AtendenteIa />
    </Stack>
  );
}
