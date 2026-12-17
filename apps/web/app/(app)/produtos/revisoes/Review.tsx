'use client';

import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  Paper,
  Stack,
  Text,
  Textarea,
  Title,
  Anchor,
  Divider,
} from '@mantine/core';
import { IconCheck, IconPencil, IconX } from '@tabler/icons-react';
import { consoleApi, formatTime, type Decision, type Proposal } from '@/lib/erp-mcp/console';
import { ConfirmAction } from '@/components/erp-mcp/ConfirmAction';
import { internalLink, label, status, summary } from './presentation';
import { SendChart } from './SendChart';
import { photoOrderSchema } from './Photos';
import { Preview } from './Preview';
import { EditProposal } from './EditProposal';

const decisions = {
  approve: { title: 'Aprovar esta versão?', label: 'Confirmar aprovação' },
  changes: { title: 'Solicitar ajustes?', label: 'Enviar comentário' },
  reject: { title: 'Rejeitar proposta?', label: 'Confirmar rejeição' },
};

export function Review({
  proposal: p,
  onResult,
}: {
  proposal: Proposal;
  onResult: (next: Proposal) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [checks, setChecks] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  const canReview = ['review', 'changes', 'draft'].includes(p.status);
  const confirmingAll = p.confirmations.every((c) => checks.includes(c));
  const invalidPhotos =
    p.tool === 'organizar_fotos' && !photoOrderSchema.safeParse(p.preview).success;
  const canApprove =
    p.status === 'review' && p.blocked.length === 0 && confirmingAll && !invalidPhotos;
  const chartSend = p.tool === 'preparar_envio_tabela_ml';
  const keepLocal = chartSend
    ? 'Depois da aprovação, confirme o envio ao Mercado Livre separadamente.'
    : 'A aprovação aplica a versão revisada no ERP.';
  const links = p.links.filter(internalLink);
  return (
    <Paper p="lg" radius="md" withBorder style={{ overflowWrap: 'anywhere' }}>
      <Stack gap="md">
        <Group justify="space-between">
          <Badge variant="light" color={status[p.status].color}>
            {status[p.status].label}
          </Badge>
          <Text size="xs" c="dimmed">
            Versão {p.revision} · {formatTime(p.updatedAt)}
          </Text>
        </Group>
        <div>
          <Text size="xs" c="dimmed" fw={600} tt="uppercase">
            {label(p.tool)}
          </Text>
          <Title order={3}>{summary(p)}</Title>
          <Text size="xs" c="dimmed">
            Proposta {p.id}
          </Text>
        </div>
        {p.comment && (
          <Alert title="Último comentário" color="gray" style={{ whiteSpace: 'pre-wrap' }}>
            {p.comment}
          </Alert>
        )}
        {p.status === 'conflict' && (
          <Alert color="red">
            Os dados mudaram. Gere outra prévia para revisar o cadastro atualizado.
          </Alert>
        )}
        {p.blocked.length > 0 && (
          <Alert color="red" title="Aprovação bloqueada">
            {p.blocked.map((item, i) => (
              <Text key={i} size="sm">
                {item}
              </Text>
            ))}
          </Alert>
        )}
        {invalidPhotos && (
          <Alert color="red">
            Não foi possível verificar a ordem das fotos. Gere uma nova prévia.
          </Alert>
        )}
        {p.warnings.length > 0 && (
          <Alert color="yellow" title="Antes de aprovar">
            {p.warnings.map((item, i) => (
              <Text key={i} size="sm">
                {item}
              </Text>
            ))}
          </Alert>
        )}
        <Preview proposal={p} />
        {links.length > 0 && (
          <Group>
            {links.map((path) => (
              <Anchor key={path} href={path} target="_blank" rel="noopener noreferrer" size="sm">
                {path}
              </Anchor>
            ))}
          </Group>
        )}
        {chartSend && ['sending', 'validation', 'unconfirmed', 'conflict'].includes(p.status) && (
          <SendChart proposal={p} onResult={onResult} />
        )}
        {(canReview || p.status === 'conflict') && (
          <Group>
            <Button
              variant="default"
              leftSection={<IconPencil size={16} />}
              onClick={() => setEditing(true)}
            >
              Editar proposta
            </Button>
          </Group>
        )}
        {editing && (
          <EditProposal proposal={p} onClose={() => setEditing(false)} onResult={onResult} />
        )}
        {canReview && (
          <>
            <Divider />
            <Title order={4}>Sua decisão</Title>
            <Text size="sm" c="dimmed">
              {p.status === 'review'
                ? keepLocal
                : 'Edite a proposta e gere uma nova prévia antes de aprovar.'}
            </Text>
            <Textarea
              autosize
              minRows={2}
              maxRows={6}
              maxLength={1000}
              label="Comentário"
              placeholder="Explique o que precisa mudar ou registre o motivo da decisão."
              value={comment}
              onChange={(e) => setComment(e.currentTarget.value)}
            />
            {p.confirmations.map((item, i) => (
              <Checkbox
                key={i}
                label={item}
                checked={checks.includes(item)}
                onChange={(e) =>
                  setChecks(
                    e.currentTarget.checked ? [...checks, item] : checks.filter((c) => c !== item),
                  )
                }
              />
            ))}
            <Group justify="space-between">
              <Button
                variant="subtle"
                color="red"
                leftSection={<IconX size={16} />}
                onClick={() => setDecision('reject')}
              >
                Rejeitar
              </Button>
              <Group gap="xs">
                <Button
                  variant="default"
                  onClick={() => setDecision('changes')}
                  disabled={!comment.trim()}
                >
                  Solicitar ajustes
                </Button>
                <Button
                  color="teal"
                  leftSection={<IconCheck size={16} />}
                  disabled={!canApprove}
                  onClick={() => setDecision('approve')}
                >
                  Aprovar versão {p.revision}
                </Button>
              </Group>
            </Group>
            {decision && (
              <ConfirmAction
                recent={decision === 'approve'}
                destructive={decision === 'reject'}
                title={decisions[decision].title}
                confirm={decisions[decision].label}
                onClose={() => setDecision(null)}
                onConfirm={async () => {
                  if (decision === 'approve' && !canApprove) return;
                  const result = await consoleApi.review(
                    p,
                    decision,
                    decision === 'approve' ? p.confirmations : [],
                    comment.trim() || undefined,
                  );
                  onResult(result);
                }}
              >
                <Text fw={600}>
                  {summary(p)} · Versão {p.revision}
                </Text>
                <Text size="sm">
                  {decision === 'approve'
                    ? keepLocal
                    : decision === 'reject'
                      ? 'A proposta será encerrada sem aplicar as alterações.'
                      : 'O comentário ficará disponível para a próxima revisão.'}
                </Text>
                {comment.trim() && (
                  <Text size="sm" c="dimmed">
                    {comment}
                  </Text>
                )}
              </ConfirmAction>
            )}
          </>
        )}
      </Stack>
    </Paper>
  );
}
