'use client';

import { Anchor, Divider, Stack, Text, Title } from '@mantine/core';
import Link from 'next/link';
import {
  CONFIG_IA_ML_ATRIBUTOS_DOC_ID,
  CONFIG_IA_ML_MEDIDAS_DOC_ID,
  CONFIG_IA_PRODUTO_DOC_ID,
} from '@delfrance/schemas';
import { useAuth } from '@/lib/auth/useAuth';
import { ContextPanel } from '@/components/erp-mcp/ContextPanel';
import { useErpMcp } from '@/lib/erp-mcp/useErpMcp';
import { modelosProdutoAssistente } from '@/lib/produtos/assistente/client';

import { ConfigIaPanel } from './_components/ConfigIaPanel';
import { McpSessions } from './_components/McpSessions';

/**
 * `/configuracoes/ia` — settings for the AI agents.
 *
 * No `RequirePerm` here: `configuracoes/layout.tsx` already wraps every child in
 * `RequirePerm bit={PERM.configuracoes.read}`, and a second guard would mean two
 * redirects racing. The write gate is inside the panel
 * (`usePermission(PERM.integracao.write)`).
 *
 * One panel per agent, each editing its own `configIa/{agenteId}` document.
 * Stacking the panels lets operators see which agents are enabled together.
 */
export default function ConfiguracoesIaPage() {
  const { user } = useAuth();
  const { allowed: showMcp } = useErpMcp();
  return (
    <Stack>
      <Title order={2}>Inteligência artificial</Title>
      <Stack gap={4}>
        <Anchor component={Link} href="/configuracoes/ia/atendimento" fw={600}>
          Atendente de WhatsApp
        </Anchor>
        <Text size="sm" c="dimmed">
          Instruções, políticas, limites e contas em que a IA atende os clientes.
        </Text>
      </Stack>
      <Divider my="md" />
      {showMcp && (
        <>
          <McpSessions />
          <ContextPanel target={{ scope: 'global' }} />
        </>
      )}

      <ConfigIaPanel
        agenteId={CONFIG_IA_PRODUTO_DOC_ID}
        titulo="Assistente de cadastro de produtos"
        descricao="Revisa o cadastro geral e propõe alterações para conferir antes de salvar. A pesquisa pública usa o modelo padrão do sistema."
        modelosProduto={user == null ? null : modelosProdutoAssistente}
      />

      <Divider my="md" />

      <ConfigIaPanel
        agenteId={CONFIG_IA_ML_ATRIBUTOS_DOC_ID}
        titulo="Sugestão de atributos (Mercado Livre)"
        descricao="Preenche os atributos da categoria a partir do nome, marca, descrição e uma foto do produto. As sugestões sempre passam por revisão — nada é gravado no anúncio automaticamente."
      />

      <Divider my="md" />

      <ConfigIaPanel
        agenteId={CONFIG_IA_ML_MEDIDAS_DOC_ID}
        titulo="Preenchimento da guia de tamanhos (Mercado Livre)"
        descricao="Lê as medidas na foto da tabela do fornecedor e preenche a grade da guia. As sugestões sempre passam por revisão — nenhuma medida é gravada automaticamente."
      />
    </Stack>
  );
}
