'use client';

import { Alert, Badge, Card, Group, SimpleGrid, Stack, Text } from '@mantine/core';
import { format, money } from '@delfrance/core/money';
import { microsToDate } from '@delfrance/core/datetime';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  CANAL_AUDITORIA_DEVOLUCAO_LABELS,
  ESCOPO_AUDITORIA_DEVOLUCAO,
  PAGADOR_FRETE_DEVOLUCAO,
  SITUACAO_PREVIA_REPUTACAO,
  SITUACAO_PREVIA_TARIFAS,
  STATUS_AUDITORIA_DEVOLUCAO,
  STATUS_AUDITORIA_DEVOLUCAO_LABELS,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_REPUTACAO_DEVOLUCAO_LABELS,
  VEREDITO_TARIFAS_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO_LABELS,
  type AuditoriaDevolucao,
  type CanalAuditoriaDevolucao,
  type PagadorFreteDevolucao,
  type PreviaTarifasAuditoria,
  type ReputacaoAuditoriaDevolucao,
  type StatusAuditoriaDevolucao,
  type TarifasAuditoriaDevolucao,
  type ValorAuditoriaDevolucao,
  type VereditoReputacaoDevolucao,
  type VereditoTarifasDevolucao,
  repeticaoDosValores,
} from '@delfrance/schemas';
import { rotuloMotivoAuditoria } from '@/lib/devolucao/auditoriaMarketplace';
import { rotuloStatusDevolucaoShopee } from '@/lib/shopee/reclamacaoLabels';

/**
 * The verdict of one "Auditar devolução no marketplace" audit, as the dialog
 * (right after the devolução is saved) and the Incidentes panel (on the origin
 * pedido) both show it: a Tarifas card and a Reputação card.
 *
 * ⚠️ Displays only. Every verdict, amount and reason comes from the channel
 * backend; nothing here re-derives one (#1369). `desconhecido` is shown as
 * "não foi possível verificar" with its reason — never as "nenhuma" — and an
 * amount is rendered from integer centavos, never summed here.
 *
 * A half still `pendente` may also carry a `previa`: what the marketplace shows SO
 * FAR. It is worded and coloured as provisional — never green, never "nenhuma".
 */

const COR_TARIFAS: Record<VereditoTarifasDevolucao, string> = {
  cobradas: 'red',
  nenhuma: 'green',
  pendente: 'yellow',
  desconhecido: 'gray',
};

const COR_REPUTACAO: Record<VereditoReputacaoDevolucao, string> = {
  afetada: 'red',
  naoAfetada: 'green',
  emRisco: 'orange',
  pendente: 'yellow',
  desconhecido: 'gray',
};

const COR_STATUS: Record<StatusAuditoriaDevolucao, string> = {
  pendente: 'yellow',
  concluida: 'green',
  indisponivel: 'gray',
  expirada: 'gray',
};

export function formatarCentavos(centavos: number): string {
  return format(money(centavos));
}

export function formatarMicrosAuditoria(us: number | null): string {
  return us === null ? '—' : microsToDate(us).toLocaleString('pt-BR');
}

/**
 * The DAY from which the next automatic check may run. Never the time: the stored
 * instant is only "due from", and the sweep runs once a day, early in the morning.
 */
function diaDaProximaConferencia(us: number): string {
  return microsToDate(us).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

const CANAL_COM_ARTIGO: Record<CanalAuditoriaDevolucao, string> = {
  mercadoLivre: 'O Mercado Livre',
  shopee: 'A Shopee',
};

function rotuloPagadorFrete(
  pagador: PagadorFreteDevolucao,
  canal: CanalAuditoriaDevolucao,
): string {
  if (pagador === PAGADOR_FRETE_DEVOLUCAO.vendedor) return 'vendedor';
  if (pagador === PAGADOR_FRETE_DEVOLUCAO.aDecidir) return 'ainda não decidido';
  return CANAL_AUDITORIA_DEVOLUCAO_LABELS[canal];
}

/** Money of the SALE the marketplace keeps — true with or without a known return. */
export function fraseRetencao(canal: CanalAuditoriaDevolucao, retidoCentavos: number): string {
  return `${CANAL_COM_ARTIGO[canal]} está retendo ${formatarCentavos(retidoCentavos)} desta venda.`;
}

function frasesPreviaTarifas(
  previa: PreviaTarifasAuditoria,
  canal: CanalAuditoriaDevolucao,
): string[] {
  const retendo = fraseRetencao(canal, previa.retidoCentavos);
  switch (previa.situacao) {
    case SITUACAO_PREVIA_TARIFAS.cobrando: {
      const cobrou = `Já cobrou ${formatarCentavos(previa.cobradoCentavos)} pela devolução.`;
      return previa.retidoCentavos > 0 ? [cobrou, retendo] : [cobrou];
    }
    case SITUACAO_PREVIA_TARIFAS.retendo:
      return [retendo];
    case SITUACAO_PREVIA_TARIFAS.aguardandoCobranca:
      return ['O frete da devolução é do vendedor; a cobrança ainda não apareceu.'];
    case SITUACAO_PREVIA_TARIFAS.semCobranca:
      return ['Nenhuma cobrança da devolução lançada.'];
    case SITUACAO_PREVIA_TARIFAS.desconhecido:
      return ['Ainda não dá para saber se haverá cobrança.'];
  }
}

/** What the marketplace shows so far — provisional, with the time it was read. */
function QuadroPrevia({
  lidaEmUs,
  encerrada,
  frases,
  fatos = [],
}: {
  lidaEmUs: number;
  /** The re-checks are over, so this is the last reading and not "so far". */
  encerrada: boolean;
  frases: readonly string[];
  fatos?: readonly (readonly [rotulo: string, valor: string])[];
}) {
  return (
    <Alert color="blue" variant="light" p="xs" title={encerrada ? 'Última leitura' : 'Até agora'}>
      <Stack gap={4}>
        {frases.map((frase) => (
          <Text key={frase} size="sm">
            {frase}
          </Text>
        ))}
        {fatos.map(([rotulo, valor]) => (
          <Text key={rotulo} size="xs">
            {rotulo}: {valor}
          </Text>
        ))}
        <Text size="xs" c="dimmed">
          Lido em {formatarMicrosAuditoria(lidaEmUs)}
        </Text>
      </Stack>
    </Alert>
  );
}

function PreviaTarifas({
  previa,
  canal,
  encerrada,
}: {
  previa: PreviaTarifasAuditoria;
  canal: CanalAuditoriaDevolucao;
  encerrada: boolean;
}) {
  // A `null` fact is one the marketplace did not send: left out, never shown as zero.
  const fatos: [string, string][] = [];
  if (previa.statusDevolucao !== null) {
    fatos.push([
      'Status da devolução',
      canal === CANAL_AUDITORIA_DEVOLUCAO.shopee
        ? rotuloStatusDevolucaoShopee(previa.statusDevolucao)
        : previa.statusDevolucao,
    ]);
  }
  if (previa.pagadorFrete !== null) {
    fatos.push(['Frete da devolução por conta de', rotuloPagadorFrete(previa.pagadorFrete, canal)]);
  }
  if (previa.reembolsoDebitado !== null) {
    fatos.push([
      'Reembolso do comprador',
      previa.reembolsoDebitado ? 'já debitado' : 'ainda não debitado',
    ]);
  }
  if (previa.repasseCentavos !== null) {
    fatos.push(['Repasse atual da venda', formatarCentavos(previa.repasseCentavos)]);
  }
  return (
    <QuadroPrevia
      lidaEmUs={previa.lidaEmUs}
      encerrada={encerrada}
      frases={frasesPreviaTarifas(previa, canal)}
      fatos={fatos}
    />
  );
}

function ListaDeValores({
  titulo,
  itens,
}: {
  titulo: string;
  itens: readonly ValorAuditoriaDevolucao[];
}) {
  if (itens.length === 0) return null;
  return (
    <Stack gap={2}>
      <Text size="xs" fw={600}>
        {titulo}
      </Text>
      {itens.map((item, i) => (
        <Group key={`${item.fonte}-${item.codigo}-${String(i)}`} justify="space-between" gap="xs">
          {/* The provider's own label, verbatim; its token when it sent none. */}
          <Text size="xs">{item.descricao ?? item.codigo}</Text>
          <Text size="xs" fw={500}>
            {formatarCentavos(item.valorCentavos)}
          </Text>
        </Group>
      ))}
    </Stack>
  );
}

/** What both cards need, whether the answer is a stored audit or a one-off consulta. */
interface RespostaDoCanal {
  canal: CanalAuditoriaDevolucao;
  tarifas: TarifasAuditoriaDevolucao;
  reputacao: ReputacaoAuditoriaDevolucao;
  /** The re-checks are over: a prévia is the last reading, not "so far". */
  encerrada: boolean;
  /** Words a reason code — a consulta must not promise the audit's automatic retry. */
  rotuloMotivo: (codigo: string) => string;
}

function CartaoTarifas({ canal, tarifas, encerrada, rotuloMotivo }: RespostaDoCanal) {
  return (
    <Card withBorder padding="sm" data-testid="auditoria-tarifas">
      <Stack gap="xs">
        <Group justify="space-between" gap="xs">
          <Text fw={600} size="sm">
            Tarifas
          </Text>
          <Badge color={COR_TARIFAS[tarifas.veredito]} variant="light">
            {VEREDITO_TARIFAS_DEVOLUCAO_LABELS[tarifas.veredito]}
          </Badge>
        </Group>
        {tarifas.veredito === VEREDITO_TARIFAS_DEVOLUCAO.cobradas && (
          <Text size="sm">
            Total cobrado: <strong>{formatarCentavos(tarifas.totalCentavos)}</strong>
          </Text>
        )}
        {tarifas.veredito === VEREDITO_TARIFAS_DEVOLUCAO.pendente && tarifas.previa && (
          <PreviaTarifas previa={tarifas.previa} canal={canal} encerrada={encerrada} />
        )}
        <ListaDeValores titulo="Cobranças" itens={tarifas.itens} />
        <ListaDeValores titulo="Tarifas estornadas" itens={tarifas.estornadas} />
        {tarifas.veredito === VEREDITO_TARIFAS_DEVOLUCAO.pendente && (
          <Text size="xs" c="dimmed">
            O marketplace ainda não fechou as tarifas desta devolução.
          </Text>
        )}
        {tarifas.veredito === VEREDITO_TARIFAS_DEVOLUCAO.desconhecido && tarifas.motivo && (
          <Text size="xs" c="dimmed">
            {rotuloMotivo(tarifas.motivo)}
          </Text>
        )}
      </Stack>
    </Card>
  );
}

function CartaoReputacao({ reputacao, encerrada, rotuloMotivo }: RespostaDoCanal) {
  const previa =
    reputacao.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.pendente ? reputacao.previa : null;
  return (
    <Card withBorder padding="sm" data-testid="auditoria-reputacao">
      <Stack gap="xs">
        <Group justify="space-between" gap="xs">
          <Text fw={600} size="sm">
            Reputação
          </Text>
          <Badge color={COR_REPUTACAO[reputacao.veredito]} variant="light">
            {VEREDITO_REPUTACAO_DEVOLUCAO_LABELS[reputacao.veredito]}
          </Badge>
        </Group>
        {reputacao.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.emRisco && (
          <Text size="sm">
            {reputacao.prazoUs === null
              ? 'Ainda é possível agir no marketplace para proteger a reputação.'
              : `Prazo para agir no marketplace: ${formatarMicrosAuditoria(reputacao.prazoUs)}.`}
          </Text>
        )}
        {previa && (
          <QuadroPrevia
            lidaEmUs={previa.lidaEmUs}
            encerrada={encerrada}
            frases={[
              previa.situacao === SITUACAO_PREVIA_REPUTACAO.naoListada
                ? 'Este pedido não aparece nas métricas da loja no período atual. Ele ainda pode entrar.'
                : 'Ainda não dá para saber se esta devolução conta nas métricas da loja.',
            ]}
          />
        )}
        {/* The previa already says in words what a pending half's codes say. */}
        {!previa && reputacao.detalhes.length > 0 && (
          <Stack gap={2}>
            {reputacao.detalhes.map((d, i) => (
              <Text key={`${d.codigo}-${String(i)}`} size="xs">
                {d.valorBruto === null ? d.codigo : `${d.codigo}: ${d.valorBruto}`}
              </Text>
            ))}
          </Stack>
        )}
        {reputacao.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.pendente && (
          <Text size="xs" c="dimmed">
            O marketplace ainda não decidiu se esta devolução conta contra a reputação.
          </Text>
        )}
        {reputacao.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido && reputacao.motivo && (
          <Text size="xs" c="dimmed">
            {rotuloMotivo(reputacao.motivo)}
          </Text>
        )}
      </Stack>
    </Card>
  );
}

/**
 * The Tarifas and Reputação cards, side by side. `ocultarPendentes` drops a half that
 * is only waiting: its sentences are about "this return", so they are false while no
 * return was confirmed.
 */
export function CartoesDaAuditoria({
  ocultarPendentes = false,
  ...resposta
}: RespostaDoCanal & { ocultarPendentes?: boolean }) {
  const { tarifas, reputacao } = resposta;
  const mostraTarifas =
    !ocultarPendentes || tarifas.veredito !== VEREDITO_TARIFAS_DEVOLUCAO.pendente;
  const mostraReputacao =
    !ocultarPendentes || reputacao.veredito !== VEREDITO_REPUTACAO_DEVOLUCAO.pendente;
  if (!mostraTarifas && !mostraReputacao) return null;
  return (
    <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
      {mostraTarifas && <CartaoTarifas {...resposta} />}
      {mostraReputacao && <CartaoReputacao {...resposta} />}
    </SimpleGrid>
  );
}

export function AuditoriaDevolucaoResumo({
  auditoria,
  devolucoesDaVenda,
  auditoriasDaVenda = [],
}: {
  auditoria: AuditoriaDevolucao;
  /** How many devoluções the origin sale has — amounts of the whole sale repeat on each. */
  devolucoesDaVenda: number;
  /** The sale's audits the screen holds (this one may be among them), to spot repeats. */
  auditoriasDaVenda?: readonly AuditoriaDevolucao[];
}) {
  const repeticao = repeticaoDosValores(auditoria, {
    devolucoes: devolucoesDaVenda,
    auditorias: auditoriasDaVenda,
  });
  // On a first check that failed there is no earlier answer to point at.
  const temResultadoAnterior =
    auditoria.tarifas.veredito !== VEREDITO_TARIFAS_DEVOLUCAO.desconhecido ||
    auditoria.reputacao.veredito !== VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido;
  return (
    <Stack gap="sm">
      <Group gap="xs">
        <Text size="sm" c="dimmed">
          {CANAL_AUDITORIA_DEVOLUCAO_LABELS[auditoria.canal]}
        </Text>
        <Badge color={COR_STATUS[auditoria.status]} variant="outline">
          {STATUS_AUDITORIA_DEVOLUCAO_LABELS[auditoria.status]}
        </Badge>
      </Group>
      {auditoria.status === STATUS_AUDITORIA_DEVOLUCAO.indisponivel && (
        <Alert color="gray" title="Auditoria indisponível">
          {auditoria.motivoIndisponivel === null
            ? 'O marketplace não pôde ser consultado.'
            : rotuloMotivoAuditoria(auditoria.motivoIndisponivel)}
        </Alert>
      )}
      {repeticao === ESCOPO_AUDITORIA_DEVOLUCAO.pedidos && (
        <Alert color="blue" variant="light" p="xs" title="Valores repetidos">
          Outra devolução desta venda inclui o mesmo pedido do marketplace. Os valores e a reputação
          abaixo se repetem nela, então não some.
        </Alert>
      )}
      {repeticao === ESCOPO_AUDITORIA_DEVOLUCAO.venda && (
        <Alert color="blue" variant="light" p="xs" title="Valores da venda inteira">
          Esta venda tem mais de uma devolução. Os valores e a reputação abaixo são da venda toda,
          então não some com os das outras devoluções.
        </Alert>
      )}
      <CartoesDaAuditoria
        canal={auditoria.canal}
        tarifas={auditoria.tarifas}
        reputacao={auditoria.reputacao}
        encerrada={auditoria.status === STATUS_AUDITORIA_DEVOLUCAO.expirada}
        rotuloMotivo={rotuloMotivoAuditoria}
      />
      {auditoria.status !== STATUS_AUDITORIA_DEVOLUCAO.indisponivel &&
        auditoria.motivoIndisponivel !== null && (
          <Alert color="yellow" title="Última consulta falhou">
            {/* The reason may promise a retry, which an expired audit no longer gets. */}
            {auditoria.status !== STATUS_AUDITORIA_DEVOLUCAO.expirada &&
              `${rotuloMotivoAuditoria(auditoria.motivoIndisponivel)} `}
            {temResultadoAnterior && 'O que não pôde ser lido continua como na consulta anterior.'}
          </Alert>
        )}
      {auditoria.status === STATUS_AUDITORIA_DEVOLUCAO.pendente && (
        <Text size="sm" c="dimmed">
          {auditoria.proximaConferenciaEm === null
            ? 'O sistema vai reconferir automaticamente.'
            : `Próxima conferência automática: a partir de ${diaDaProximaConferencia(auditoria.proximaConferenciaEm)}`}
        </Text>
      )}
      {auditoria.status === STATUS_AUDITORIA_DEVOLUCAO.expirada && (
        <Text size="sm" c="dimmed">
          O prazo de reconferência automática terminou; o último resultado lido fica registrado.
        </Text>
      )}
    </Stack>
  );
}
