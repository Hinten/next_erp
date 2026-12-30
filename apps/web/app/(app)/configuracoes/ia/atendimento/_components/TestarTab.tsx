'use client';

import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Code,
  Group,
  Image,
  Loader,
  Select,
  Spoiler,
  Stack,
  Text,
  Textarea,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation } from '@tanstack/react-query';
import {
  CLIENTE_DE_TESTE_IA,
  INTEGRACAO_TIPO,
  MAX_MENSAGENS_TESTE_IA,
  motivoTransferenciaIaSchema,
  type ClienteDeTesteIa,
  type ConfigAtendimentoIaEditavel,
  type MotivoTransferenciaIa,
  type TestarIaResposta,
} from '@delfrance/schemas';
import { RetryAlert } from '@/components/feedback/RetryAlert';
import { useIntegracoes } from '@/lib/data/useIntegracoes';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { queryRetry } from '@/lib/query/queryRetry';
import { useWhatsappClient } from '@/lib/whatsapp/client';
import { ehErroDoWhatsapp } from './campos';
import { nome, useVersoesPrompt } from './useVersoesPrompt';

const rotuloDoMotivo = (m: MotivoTransferenciaIa) =>
  (motivoTransferenciaIaSchema.meta()?.labels as Record<string, string> | undefined)?.[m] ?? m;

interface Rodada {
  cliente: string;
  saida: TestarIaResposta;
}

/** Everything behind one answer: tools, refused drafts, time and cost. */
function Bastidores({ saida }: { saida: TestarIaResposta }) {
  const { ferramentas, recusadas, uso, custoUsd } = saida;
  return (
    <Spoiler
      maxHeight={0}
      showLabel="Ver como a IA chegou aqui"
      hideLabel="Esconder detalhes"
      fz="xs"
    >
      <Stack gap="xs" mt={4}>
        {ferramentas.length === 0 && (
          <Text size="xs" c="dimmed">
            Nenhuma ferramenta usada.
          </Text>
        )}
        {ferramentas.map((f, i) => (
          <Stack key={i} gap={2}>
            <Group gap="xs">
              <Text size="xs" fw={600}>
                {f.nome}
              </Text>
              <Badge size="xs" variant="light" color={f.ok ? 'green' : 'orange'}>
                {f.ok ? 'ok' : 'recusada'}
              </Badge>
              <Text size="xs" c="dimmed">
                {f.duracaoMs} ms
              </Text>
            </Group>
            <Code block mah={160} style={{ overflow: 'auto', whiteSpace: 'pre-wrap' }}>
              {`${f.argumentos}\n→ ${f.resultado}`}
            </Code>
          </Stack>
        ))}
        {recusadas.map((r, i) => (
          <Alert key={i} color="orange" title="Resposta recusada, o cliente não a veria" p="xs">
            <Text size="xs" style={{ whiteSpace: 'pre-wrap' }}>
              {r.texto}
            </Text>
            {r.problemas.map((p) => (
              <Text key={p} size="xs" c="dimmed">
                • {p}
              </Text>
            ))}
          </Alert>
        ))}
        <Text size="xs" c="dimmed">
          {saida.modelo} · {(saida.duracaoMs / 1000).toLocaleString('pt-BR')} s ·{' '}
          {(uso.tokensEntrada + uso.tokensSaida).toLocaleString('pt-BR')} tokens ·{' '}
          {custoUsd === null
            ? 'custo desconhecido para este modelo'
            : custoUsd.toLocaleString('pt-BR', {
                style: 'currency',
                currency: 'USD',
                minimumFractionDigits: 4,
              })}
        </Text>
      </Stack>
    </Spoiler>
  );
}

function Balao({ children, daLoja = false }: { children: React.ReactNode; daLoja?: boolean }) {
  return (
    <Card
      withBorder
      padding="xs"
      maw="85%"
      style={{ alignSelf: daLoja ? 'flex-end' : 'flex-start' }}
    >
      {children}
    </Card>
  );
}
const TextoDaMensagem = ({ children }: { children: string }) => (
  <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
    {children}
  </Text>
);

/** A chat with the settings of the page. Real products, a made-up customer, nothing kept. */
export function TestarTab({
  form,
  versaoPublicada,
  podeTestar,
}: {
  form: ConfigAtendimentoIaEditavel;
  versaoPublicada: number | null;
  podeTestar: boolean;
}) {
  const client = useWhatsappClient();
  const integracoes = useIntegracoes(getFirebaseFirestore(), { staleTime: 0 });
  const { emUso, query: versoes } = useVersoesPrompt(versaoPublicada);
  const [contaEscolhida, setConta] = useState<string | null>(null);
  const [rodadas, setRodadas] = useState<Rodada[]>([]);
  const [texto, setTexto] = useState('');

  const contas = integracoes.rows.filter((r) => r.data.tipo === INTEGRACAO_TIPO.whatsapp);
  const contaId = contaEscolhida ?? (contas.length === 1 ? contas[0]!.id : null);
  const prompt = form.rascunho ?? emUso?.prompt;
  const ultima = rodadas.at(-1)?.saida;
  const comPessoa = ultima?.transferencia != null;
  const cheia = rodadas.length * 2 >= MAX_MENSAGENS_TESTE_IA;

  const enviar = useMutation({
    mutationFn: async (mensagem: string) => {
      if (client === null || contaId === null || prompt === undefined) return null;
      const cliente: ClienteDeTesteIa | undefined = ultima?.cliente;
      const saida = await client.iaTestar({
        contaId,
        config: form,
        prompt,
        mensagens: [
          ...rodadas.flatMap((r) => [
            { de: 'cliente' as const, texto: r.cliente },
            { de: 'loja' as const, texto: r.saida.resposta ?? '' },
          ]),
          { de: 'cliente' as const, texto: mensagem },
        ],
        cliente,
      });
      return { cliente: mensagem, saida };
    },
    onSuccess: (rodada) => {
      if (rodada === null) return;
      setRodadas((r) => [...r, rodada]);
      // The next message may already be half written.
      setTexto((t) => (t.trim() === rodada.cliente ? '' : t));
    },
    onError: (err) => {
      if (!ehErroDoWhatsapp(err)) throw err;
      notifications.show({ color: 'red', title: 'O teste falhou', message: err.message });
    },
  });
  const recomecar = () => setRodadas([]);
  const pronto =
    podeTestar &&
    contaId !== null &&
    prompt !== undefined &&
    !comPessoa &&
    !cheia &&
    !enviar.isPending;
  const mandar = () => {
    if (pronto && texto.trim() !== '') enviar.mutate(texto.trim());
  };

  return (
    <Stack>
      <Text size="sm" c="dimmed">
        Converse como se fosse um cliente. A IA usa o que está nesta página, mesmo sem salvar, e os
        produtos e preços reais da conta. Nada é gravado nem enviado.
      </Text>
      <Alert color="blue" title="Cliente de teste">
        Para testar a consulta de pedido, use dois destes dados: pedido{' '}
        {CLIENTE_DE_TESTE_IA.numeroPedido}, CEP {CLIENTE_DE_TESTE_IA.cep}, e-mail{' '}
        {CLIENTE_DE_TESTE_IA.email} ou nome {CLIENTE_DE_TESTE_IA.nome}. Pedidos de clientes reais
        não aparecem aqui.
      </Alert>
      <Group align="flex-end" justify="space-between">
        <Select
          label="Conta de WhatsApp"
          description="Define a lista de preços e o depósito."
          placeholder={contas.length === 0 ? 'Nenhuma conta' : 'Escolha a conta'}
          data={contas.map((c) => ({ value: c.id, label: c.data.nome }))}
          value={contaId}
          onChange={(id) => {
            setConta(id);
            recomecar();
          }}
          allowDeselect={false}
          disabled={!podeTestar || enviar.isPending}
          flex={1}
        />
        <Button
          variant="default"
          disabled={rodadas.length === 0 || enviar.isPending}
          onClick={recomecar}
        >
          Nova conversa
        </Button>
      </Group>
      <Text size="xs" c="dimmed">
        {form.rascunho !== null
          ? 'Usando o rascunho das instruções.'
          : emUso && `Usando ${nome(emUso)} das instruções.`}
      </Text>

      {(integracoes.status === 'error' || (prompt === undefined && versoes.isError)) && (
        <RetryAlert
          title="Não foi possível preparar o teste"
          message="As contas ou as instruções em uso não puderam ser lidas."
          onRetry={() => {
            void versoes.refetch();
            queryRetry(integracoes.query).retry();
          }}
        />
      )}

      <Stack gap="xs" aria-live="polite">
        {rodadas.map(({ cliente, saida }, i) => (
          <Stack key={i} gap="xs">
            <Balao>
              <TextoDaMensagem>{cliente}</TextoDaMensagem>
            </Balao>
            <Balao daLoja>
              {saida.imagemUrl && (
                <Image
                  src={saida.imagemUrl}
                  alt="Imagem enviada com a resposta"
                  maw={220}
                  mb="xs"
                />
              )}
              {saida.resposta !== null && <TextoDaMensagem>{saida.resposta}</TextoDaMensagem>}
              {saida.transferencia && (
                <Stack gap={2}>
                  <Text size="sm" fw={600}>
                    A IA passaria esta conversa para uma pessoa
                  </Text>
                  <Text size="sm">Motivo: {rotuloDoMotivo(saida.transferencia.motivo)}</Text>
                  {saida.transferencia.resumo && (
                    <Text size="sm">
                      {[
                        saida.transferencia.resumo.intencao,
                        ...saida.transferencia.resumo.produtos,
                        saida.transferencia.resumo.pendencia,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  )}
                  {saida.transferencia.detalhe && (
                    <Text size="xs" c="dimmed">
                      {saida.transferencia.detalhe}
                    </Text>
                  )}
                </Stack>
              )}
              <Bastidores saida={saida} />
            </Balao>
          </Stack>
        ))}
        {enviar.isPending && (
          <>
            <Balao>
              <TextoDaMensagem>{enviar.variables}</TextoDaMensagem>
            </Balao>
            <Loader size="sm" type="dots" style={{ alignSelf: 'flex-end' }} />
          </>
        )}
      </Stack>

      {(comPessoa || cheia) && (
        <Text size="sm" c="dimmed">
          {comPessoa
            ? 'A partir daqui, uma pessoa responderia. Comece uma nova conversa para continuar testando.'
            : 'Esta conversa chegou ao limite do teste. Comece outra.'}
        </Text>
      )}
      <Group align="flex-end">
        <Textarea
          label="Mensagem do cliente"
          placeholder="Ex.: tem camiseta preta?"
          value={texto}
          onChange={(e) => setTexto(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            mandar();
          }}
          maxLength={4_096}
          autosize
          minRows={1}
          maxRows={6}
          disabled={!podeTestar || comPessoa || cheia}
          flex={1}
        />
        <Button onClick={mandar} loading={enviar.isPending} disabled={!pronto || !texto.trim()}>
          Enviar
        </Button>
      </Group>
    </Stack>
  );
}
