'use client';

import { useMemo, useState } from 'react';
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
  Divider,
} from '@mantine/core';
import { IconCheck, IconExternalLink, IconPencil, IconX } from '@tabler/icons-react';
import { PERM } from '@delfrance/auth';
import { usePermission } from '@/lib/auth';
import { consoleApi, formatTime, type Decision, type Proposal } from '@/lib/erp-mcp/console';
import { ConfirmAction } from '@/components/erp-mcp/ConfirmAction';
import { label, object, openLinks, productHref, shown, status, summary } from './presentation';
import { SendChart } from './SendChart';
import { eligible, StartUptin, UptinDetails, uptinPlan } from './Uptin';
import { photoOrderSchema } from './Photos';
import { Preview, ProductMedia, ProposalFootnotes } from './Preview';
import { EditProposal } from './EditProposal';
import { completePreview, EDIT_TOOL, EditDetails, EditSummary, MergedFrom } from './EditSummary';
import { ChartCoverage, proposalSizeChart } from './ChartCoverage';
import { LISTING_TOOL, ListingProposal } from './ListingProposal';
import { SHOPEE_LISTING_TOOL, ShopeeListingProposal } from './ShopeeListingProposal';
import { ProductProposalEditor } from './ProductProposalEditor';
import { otherInputKeys, productProposal } from './productProposal';

const decisions = {
  approve: { title: 'Aprovar esta versão?', label: 'Confirmar aprovação' },
  changes: { title: 'Solicitar ajustes?', label: 'Enviar comentário' },
  reject: { title: 'Rejeitar proposta?', label: 'Confirmar rejeição' },
};

/** A new tab, so the review queue and any unsaved edit stay where they are. */
function OpenButton({ href, label }: { href: string; label: string }) {
  return (
    <Button
      component="a"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      size="xs"
      variant="light"
      leftSection={<IconExternalLink size={14} />}
    >
      {label}
    </Button>
  );
}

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
  // Unsaved edits in the product editor: approval is for the STORED revision,
  // so it waits until those edits became a new preview.
  const [dirty, setDirty] = useState(false);
  const product = useMemo(() => productProposal(p), [p]);
  const migration = p.tool === 'preparar_migracao_uptin';
  const consumed = migration && p.send?.consumed === true;
  const canReview = !consumed && ['review', 'changes', 'draft'].includes(p.status);
  const confirmingAll = p.confirmations.every((c) => checks.includes(c));
  const invalidPhotos =
    p.tool === 'organizar_fotos' && !photoOrderSchema.safeParse(p.preview).success;
  const edit = p.tool === EDIT_TOOL;
  const invalidEdit = edit && (!product || !completePreview(p));
  const { allowed, loading } = usePermission(
    PERM.produto.read | PERM.produto.write | PERM.integracao.read | PERM.integracao.write,
  );
  const plan = migration ? uptinPlan.safeParse(p.preview).data : undefined;
  const canApprove =
    canReview &&
    p.status === 'review' &&
    p.blocked.length === 0 &&
    confirmingAll &&
    !invalidPhotos &&
    !invalidEdit &&
    !dirty &&
    (!migration || (allowed && eligible(plan, p)));
  const chartSend = p.tool === 'preparar_envio_tabela_ml';
  const keepLocal = migration
    ? 'A aprovação registra esta versão no ERP. A migração só começa quando você confirmar o envio ao Mercado Livre na próxima etapa.'
    : chartSend
      ? 'Depois da aprovação, confirme o envio ao Mercado Livre separadamente.'
      : 'A aprovação aplica a versão revisada no ERP.';
  const links = openLinks(p);
  const productPage = productHref(p);
  // Same states the server's `edit` accepts (`pending(…, edit = true)`).
  const editable = canReview || (!consumed && p.status === 'conflict');
  const others = product ? otherInputKeys(product, p.input) : [];
  const sizeChart = product ? proposalSizeChart(p) : null;
  return (
    <Paper p="lg" radius="md" withBorder style={{ overflowWrap: 'anywhere' }}>
      <Stack gap="md">
        <Group justify="space-between">
          <Badge variant="light" color={status[p.status].color}>
            {status[p.status].label}
          </Badge>
          <Group gap="sm">
            <Text size="xs" c="dimmed">
              Versão {p.revision} · {formatTime(p.updatedAt)}
            </Text>
            {productPage && <OpenButton href={productPage} label="Abrir produto" />}
          </Group>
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
            {consumed
              ? 'A migração já foi solicitada. Confira os vínculos do anúncio antes de criar outra proposta.'
              : 'Os dados mudaram. Gere outra prévia para revisar o cadastro atualizado.'}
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
        {invalidEdit && (
          <Alert color="red">
            Não foi possível verificar todas as partes desta edição. Gere uma nova prévia.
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
        {migration && !loading && !allowed && (
          <Alert color="red">
            Você precisa de permissão para ler e editar produtos e integrações.
          </Alert>
        )}
        {edit && <EditSummary proposal={p} editable={editable && !dirty} onResult={onResult} />}
        {p.juncao && <MergedFrom juncao={p.juncao} preview={p.preview} />}
        {migration ? (
          plan ? (
            <UptinDetails proposal={p} plan={plan} />
          ) : (
            <Alert color="red">
              Não foi possível verificar a prévia da migração. Gere uma nova proposta.
            </Alert>
          )
        ) : product ? (
          <>
            {others.length > 0 && (
              <Alert color="gray" title="Outros dados da proposta">
                {others.map((key) => {
                  const patch = object(p.input.alteracoes) ? p.input.alteracoes : {};
                  return (
                    <Text key={key} size="sm" style={{ whiteSpace: 'pre-wrap' }}>
                      {key}: {shown(Object.hasOwn(patch, key) ? patch[key] : p.input[key])}
                    </Text>
                  );
                })}
              </Alert>
            )}
            <ProductMedia proposal={p} />
            {sizeChart && <ChartCoverage guides={sizeChart.guides} table={sizeChart.table} />}
            {edit && <EditDetails proposal={p} />}
            <ProductProposalEditor
              proposal={p}
              view={product}
              editable={editable}
              onResult={onResult}
              onDirtyChange={setDirty}
            />
            <ProposalFootnotes proposal={p} />
          </>
        ) : p.tool === LISTING_TOOL && object(p.preview.depois) ? (
          <ListingProposal proposal={p} />
        ) : p.tool === SHOPEE_LISTING_TOOL && object(p.preview.depois) ? (
          <ShopeeListingProposal proposal={p} />
        ) : (
          <Preview proposal={p} />
        )}
        {links.length > 0 && (
          <Group gap="xs">
            {links.map((link) => (
              <OpenButton key={link.href} {...link} />
            ))}
          </Group>
        )}
        {chartSend && ['sending', 'validation', 'unconfirmed', 'conflict'].includes(p.status) && (
          <SendChart proposal={p} onResult={onResult} />
        )}
        {plan && allowed && (p.status === 'sending' || p.status === 'unconfirmed') && (
          <StartUptin proposal={p} plan={plan} onResult={onResult} />
        )}
        {editable && (
          <Group>
            <Button
              variant={product ? 'subtle' : 'default'}
              leftSection={<IconPencil size={16} />}
              onClick={() => setEditing(true)}
              disabled={dirty}
            >
              {product ? 'Editar dados avançados' : 'Editar proposta'}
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
              {dirty
                ? 'Gere uma nova prévia com as suas edições antes de aprovar.'
                : p.status === 'review'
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
                  {migration ? 'Aprovar e migrar para UPtin' : 'Aprovar versão ' + p.revision}
                </Button>
              </Group>
            </Group>
            {decision && (
              <ConfirmAction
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
                {plan && (
                  <Text size="sm">
                    {plan.conta} · Vendedor {plan.uptin.sellerId}
                  </Text>
                )}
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
