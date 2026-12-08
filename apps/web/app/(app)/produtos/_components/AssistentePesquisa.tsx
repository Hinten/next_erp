'use client';

import { useEffect, useRef, useState } from 'react';
import { Alert, Anchor, Button, List, Paper, Stack, Tabs, Text, TextInput } from '@mantine/core';
import { FirebaseError } from 'firebase/app';
import {
  produtoAssistentePesquisaRequestSchema,
  produtoAssistentePesquisaResponseSchema,
  type ProdutoAssistentePesquisaResponse,
} from '@delfrance/schemas';
import { CollectionSelect } from '@/components/collection-select/CollectionSelect';
import { AdminClientHttpError, AdminClientNetworkError, call } from '@/lib/admin/users';
import { useAuth } from '@/lib/auth';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { sugestoesDoGoogleValidas } from '@/lib/produtos/assistente/sugestoesGoogle';

export function AssistentePesquisa({ produtoId }: { produtoId: string | null }) {
  const { user } = useAuth();
  const [referencia, setReferencia] = useState<{ ref: string; nome: string } | null>(null);
  const [consulta, setConsulta] = useState('');
  const [resultado, setResultado] = useState<ProdutoAssistentePesquisaResponse | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const req = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      const controller = req.current;
      if (!controller) return;
      // Activity can hide this panel while preserving its state.
      req.current = null;
      controller.abort();
      setBusy(false);
    },
    [],
  );

  async function pesquisar() {
    if (!user || req.current) return;
    const body = produtoAssistentePesquisaRequestSchema.safeParse({ consulta });
    if (!body.success) return;
    const controller = new AbortController();
    req.current = controller;
    setBusy(true);
    setResultado(null);
    setErro(null);
    try {
      const token = await user.getIdToken();
      if (controller.signal.aborted) return;
      const result = await call(
        '/api/produtos/assistente/pesquisa',
        produtoAssistentePesquisaResponseSchema,
        { method: 'POST', signal: controller.signal, body: JSON.stringify(body.data) },
        token,
      );
      if (controller.signal.aborted) return;
      if (!sugestoesDoGoogleValidas(result.sugestoesHtml)) {
        setErro('A apresentação da pesquisa não está disponível. Tente outra consulta.');
        return;
      }
      setResultado(result);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (
        err instanceof AdminClientHttpError ||
        err instanceof AdminClientNetworkError ||
        err instanceof FirebaseError
      )
        setErro(err.message);
      else throw err;
    } finally {
      if (req.current === controller) {
        req.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <Tabs defaultValue="catalogo">
      <Tabs.List>
        <Tabs.Tab value="catalogo">Catálogo do ERP</Tabs.Tab>
        <Tabs.Tab value="web">Pesquisa pública</Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="catalogo" pt="sm">
        <Stack gap="xs">
          <CollectionSelect
            collection={produtoCollection}
            labelField="nome"
            searchFields={['nome', 'sku']}
            fieldName="assistente.referencia"
            label="Buscar produto por nome ou SKU"
            value={referencia?.ref}
            excludeIds={produtoId ? [produtoId] : undefined}
            onChange={(ref, info) =>
              setReferencia(typeof ref === 'string' ? { ref, nome: info?.label ?? ref } : null)
            }
          />
          {referencia && (
            <Anchor
              href={`/${referencia.ref.replace(/^documents\//, '')}/editar`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Abrir {referencia.nome}
            </Anchor>
          )}
          <Text size="xs" c="dimmed">
            Use referências para comparar a apresentação dos cadastros.
          </Text>
        </Stack>
      </Tabs.Panel>
      <Tabs.Panel value="web" pt="sm">
        <Stack>
          <TextInput
            label="Consulta pública"
            description="Apenas o texto deste campo é enviado à pesquisa Google."
            value={consulta}
            maxLength={250}
            onChange={(e) => setConsulta(e.currentTarget.value)}
          />
          <Button
            type="button"
            loading={busy}
            disabled={consulta.trim().length < 2}
            onClick={() => void pesquisar()}
          >
            Pesquisar na web
          </Button>
          {erro && (
            <Alert color="orange" role="alert">
              {erro}
            </Alert>
          )}
          {resultado && (
            <Paper withBorder p="md">
              <Stack>
                <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
                  {resultado.resposta}
                </Text>
                <List size="sm">
                  {resultado.fontes.map(({ url, titulo }) => (
                    <List.Item key={url}>
                      <Anchor href={url} target="_blank" rel="noopener noreferrer">
                        {titulo}
                      </Anchor>
                    </List.Item>
                  ))}
                </List>
                <SugestoesGoogle html={resultado.sugestoesHtml} />
              </Stack>
            </Paper>
          )}
        </Stack>
      </Tabs.Panel>
    </Tabs>
  );
}

function SugestoesGoogle({ html }: { html: string }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el || !sugestoesDoGoogleValidas(html)) return;
    const root = el.shadowRoot ?? el.attachShadow({ mode: 'open' });
    root.innerHTML = html;
    return () => root.replaceChildren();
  }, [html]);
  return <div ref={host} aria-label="Sugestões de pesquisa do Google" />;
}
