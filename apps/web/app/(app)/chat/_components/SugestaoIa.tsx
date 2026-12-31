'use client';

import { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Group,
  Image,
  Paper,
  ScrollArea,
  Stack,
  Text,
  Textarea,
} from '@mantine/core';
import { useMutation } from '@tanstack/react-query';
import { IconSparkles, IconUserExclamation } from '@tabler/icons-react';
import { FirebaseError } from 'firebase/app';
import { PERM } from '@delfrance/auth';
import { buildQuery, limit, orderByField, whereEqual } from '@delfrance/data';
import { useSnapshot } from '@delfrance/data/hooks';
import {
  bloqueioSugestao,
  CODIGO_SUGESTAO_MENSAGEM_NOVA,
  ESTADO_TURNO_IA,
  MAX_LEGENDA_WHATSAPP,
  MAX_TEXTO_WHATSAPP,
  MODO_ATENDIMENTO_IA,
  STATUS_SESSAO_IA,
  toOuterRef,
  type AtendimentoIaConversa,
  type Conversa,
  type TurnoIa,
} from '@delfrance/schemas';
import { useAuth, usePermission } from '@/lib/auth';
import { motivoDaEspera } from '@/lib/chat/atendimentoIa';
import { composerGate } from '@/lib/chat/composerGate';
import { resolveActor } from '@/lib/chat/conversaActions';
import { entrarNaConversa } from '@/lib/chat/entrarNaConversa';
import { turnoIaCollection } from '@/lib/data/conversaCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import {
  useWhatsappClient,
  WhatsappClientHttpError,
  WhatsappClientNetworkError,
} from '@/lib/whatsapp/client';
import { useArquivo } from '../_hooks/useArquivo';

interface Props {
  conversaId: string;
  conversa: Conversa;
}

/**
 * What the AI attendant left for a person in this chat, above the message box: the answer
 * it suggests, or why it stopped. Nothing in shadow mode.
 */
export function SugestaoIa({ conversaId, conversa }: Props) {
  const sessao = conversa.atendimentoIa;
  if (!sessao || sessao.modo === MODO_ATENDIMENTO_IA.sombra) return null;
  if (sessao.status === STATUS_SESSAO_IA.ativa)
    // A new session starts with a new listener, never with the last suggestion of the old one.
    return <Sugestao key={sessao.sessaoId} conversaId={conversaId} conversa={conversa} />;
  // Once a person answered, the note is in the way.
  return sessao.aguardandoPessoaDesde === null ? null : (
    <Passagem sessao={sessao} conversa={conversa} />
  );
}

function Passagem({ sessao, conversa }: { sessao: AtendimentoIaConversa; conversa: Conversa }) {
  const { resumo } = sessao;
  const linhas = resumo
    ? [
        resumo.intencao,
        resumo.produtos.length > 0 && `Produtos: ${resumo.produtos.join(', ')}`,
        resumo.pendencia && `Falta: ${resumo.pendencia}`,
      ].filter(Boolean)
    : [];
  return (
    <Alert
      color="orange"
      icon={<IconUserExclamation size={16} />}
      title={`A IA passou esta conversa para uma pessoa: ${motivoDaEspera(conversa)}`}
      styles={{ root: { borderRadius: 0, flexShrink: 0 } }}
    >
      {linhas.map((linha) => (
        <Text key={String(linha)} size="sm">
          {linha}
        </Text>
      ))}
    </Alert>
  );
}

function Sugestao({ conversaId, conversa }: Props) {
  const { allowed } = usePermission(PERM.chat.write | PERM.mensagem.read | PERM.mensagem.write);
  const query = useMemo(
    () =>
      allowed
        ? // Index: turnosIa (estado, criadoEm desc).
          buildQuery(turnoIaCollection.ref(getFirebaseFirestore(), { conversaId }), [
            whereEqual('estado', ESTADO_TURNO_IA.sugerido),
            orderByField('criadoEm', 'desc'),
            limit(1),
          ])
        : null,
    [allowed, conversaId],
  );
  const turno = useSnapshot<TurnoIa>(query).data?.[0];
  if (!turno || bloqueioSugestao(conversa, turno.data) !== null) return null;
  return (
    <Cartao
      key={turno.id}
      conversaId={conversaId}
      conversa={conversa}
      turnoId={turno.id}
      turno={turno.data}
    />
  );
}

const ehRecusa = (err: unknown) =>
  err instanceof WhatsappClientHttpError ||
  err instanceof WhatsappClientNetworkError ||
  err instanceof FirebaseError;

function Cartao({
  conversaId,
  conversa,
  turnoId,
  turno,
}: Props & { turnoId: string; turno: TurnoIa }) {
  const { user } = useAuth();
  const client = useWhatsappClient();
  const [texto, setTexto] = useState(turno.resposta ?? '');
  const [editando, setEditando] = useState(false);
  const [comImagem, setComImagem] = useState(turno.imagemArquivoId !== null);
  const { arquivo } = useArquivo(
    turno.imagemArquivoId ? toOuterRef(`arquivos/${turno.imagemArquivoId}`) : null,
  );
  const foraDaConversa =
    composerGate({
      usuarios: conversa.usuarios,
      estadoConversa: conversa.estadoConversa,
      uid: user?.uid,
      origem: conversa.origem,
      respostaBloqueada: conversa.respostaBloqueada,
    }).kind !== 'compose';

  const responder = useMutation({
    /** `mesmoAssim`: the button the person pressed said that the customer wrote again. */
    mutationFn: async (clique: { acao: 'descartar' } | { acao: 'enviar'; mesmoAssim: boolean }) => {
      if (clique.acao === 'descartar')
        return client!.iaSugestao({ ...clique, conversaId, turnoId });
      const actor = resolveActor(user);
      if (foraDaConversa && actor) await entrarNaConversa(actor, conversaId);
      return client!.iaSugestao({
        ...clique,
        conversaId,
        turnoId,
        texto,
        comImagem,
      });
    },
    // The card stays, with the text the person changed; anything unforeseen goes up.
    throwOnError: (err) => !ehRecusa(err),
  });
  const erro = responder.error;
  // Shown before the click that sends anyway, so that click means the person read it.
  const escreveuDepois =
    (conversa.whatsappDestino?.ultimaMensagemEm ?? 0) > turno.criadoEm ||
    (erro instanceof WhatsappClientHttpError && erro.code === CODIGO_SUGESTAO_MENSAGEM_NOVA);
  const maximo = comImagem ? MAX_LEGENDA_WHATSAPP : MAX_TEXTO_WHATSAPP;
  const tamanho = texto.trim().length;

  // Sent: the listener takes the card away in a moment, and a second click must not find it.
  const ocupado = responder.isPending || responder.isSuccess;
  const enviar = [foraDaConversa ? 'Entrar e enviar' : 'Enviar', escreveuDepois && 'mesmo assim']
    .filter(Boolean)
    .join(' ');

  return (
    <Paper
      withBorder
      radius={0}
      p="sm"
      style={{ flexShrink: 0 }}
      role="region"
      aria-label="Sugestão da IA"
    >
      <Stack gap="xs">
        <Group gap={6}>
          <IconSparkles size={16} aria-hidden />
          <Text size="sm" fw={600}>
            Sugestão da IA
          </Text>
          <Text size="xs" c="dimmed">
            O cliente ainda não recebeu.
          </Text>
        </Group>
        {turno.outroClienteId !== null && (
          <Text size="sm" c="orange">
            O cliente confirmou os dados de outro cadastro. Se for a mesma pessoa, use “Trocar
            cliente” ao lado.
          </Text>
        )}
        {escreveuDepois && (
          <Text size="sm" c="orange">
            O cliente escreveu depois desta sugestão. Leia a mensagem nova, ou espere a próxima
            sugestão.
          </Text>
        )}
        {editando ? (
          <Textarea
            aria-label="Texto da sugestão"
            autosize
            minRows={3}
            maxRows={8}
            value={texto}
            onChange={(e) => setTexto(e.currentTarget.value)}
            disabled={ocupado}
            error={tamanho > maximo ? `Use até ${maximo} caracteres.` : undefined}
          />
        ) : (
          <ScrollArea.Autosize mah={160}>
            <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {texto}
            </Text>
          </ScrollArea.Autosize>
        )}
        {turno.imagemArquivoId !== null && (
          <Group gap="xs">
            {arquivo?.url && (
              <Image src={arquivo.url} alt="Foto da sugestão" w={56} h={56} radius="sm" />
            )}
            <Checkbox
              size="xs"
              label="Enviar a foto junto"
              checked={comImagem}
              onChange={(e) => setComImagem(e.currentTarget.checked)}
              disabled={ocupado}
            />
          </Group>
        )}
        {erro && ehRecusa(erro) && (
          <Text size="sm" c="red" role="alert">
            {erro instanceof FirebaseError
              ? 'Não foi possível entrar na conversa. Tente de novo.'
              : erro.message}
          </Text>
        )}
        {client === null && (
          <Text size="sm" c="red">
            O serviço do WhatsApp não está configurado.
          </Text>
        )}
        <Group gap="xs">
          <Button
            size="xs"
            onClick={() => responder.mutate({ acao: 'enviar', mesmoAssim: escreveuDepois })}
            loading={responder.isPending && responder.variables.acao === 'enviar'}
            disabled={ocupado || client === null || tamanho === 0 || tamanho > maximo}
          >
            {enviar}
          </Button>
          {!editando && (
            <Button
              size="xs"
              variant="default"
              onClick={() => setEditando(true)}
              disabled={ocupado}
            >
              Editar
            </Button>
          )}
          <Button
            size="xs"
            variant="subtle"
            color="gray"
            onClick={() => responder.mutate({ acao: 'descartar' })}
            loading={responder.isPending && responder.variables.acao === 'descartar'}
            disabled={ocupado || client === null}
          >
            Descartar
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}
