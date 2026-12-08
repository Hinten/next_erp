'use client';

import { Divider, Stack, Title } from '@mantine/core';
import {
  CONFIG_IA_ML_ATRIBUTOS_DOC_ID,
  CONFIG_IA_ML_MEDIDAS_DOC_ID,
  CONFIG_IA_PRODUTO_DOC_ID,
} from '@delfrance/schemas';
import { useAuth } from '@/lib/auth/useAuth';
import { call } from '@/lib/admin/users';
import { iaModelosSchema } from '@/lib/mercado-livre/wire';

import { ConfigIaPanel } from './_components/ConfigIaPanel';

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
  return (
    <Stack>
      <Title order={2}>Inteligência artificial</Title>

      <ConfigIaPanel
        agenteId={CONFIG_IA_PRODUTO_DOC_ID}
        titulo="Assistente de cadastro de produtos"
        descricao="Revisa o cadastro geral e propõe alterações para conferir antes de salvar. A pesquisa pública usa o modelo padrão do sistema."
        modelosProduto={
          user == null
            ? null
            : async () =>
                call(
                  '/api/produtos/assistente/modelos',
                  iaModelosSchema,
                  { method: 'GET' },
                  await user.getIdToken(),
                )
        }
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
