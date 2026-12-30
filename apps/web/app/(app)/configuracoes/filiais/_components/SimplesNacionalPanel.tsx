'use client';

/**
 * "Simples Nacional" tab for one Filial — the config doc at
 * `filiais/{filialId}/simplesnacional/default` (#1491).
 *
 * Three parts, and the split of the first two is the point:
 *
 *   1. **What the operator sets** — anexo, the alíquota the accountant
 *      informed (the only one the NF-e states), and whether the monthly runner
 *      may PUBLISH what it computes, which is there to check that one.
 *   2. **What the runner computed** — RBT12, faixa, alíquota efetiva,
 *      competência and the two note counters. Read-only here: the runner is
 *      their single writer, which is what keeps sibling filiais of one CNPJ
 *      from disagreeing on a figure the Receita defines per company.
 *   3. **What the NF-e states of IBS and CBS** (NT 2026.005) — a switch the
 *      operator sets, judged here by the SAME rule the emission refuses with
 *      (`resolverIbsCbsSimples`), so it cannot be saved in a state that would
 *      stop every sale of the filial. `saveSimplesConfig` judges it again on
 *      what its transaction reads, and the "Configurações NFe" tab does not turn
 *      the Reforma Tributária on while this switch is on.
 *
 * ⚠️ The panel's real job is making `estadoApuracao` legible. `incompleta` is
 * not a neutral badge — it means the RBT12 could not be read in full, so the
 * rate shown is still the previous one. Firestore's `sum()` skips a document missing the
 * summed field in SILENCE, so an unreadable note would otherwise shrink revenue,
 * lower the faixa and under-declare the tax with every job reporting success.
 * Saying so on screen is the human half of that guard.
 */
import { useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Code,
  Group,
  Loader,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FirebaseError } from 'firebase/app';
import { getDoc } from 'firebase/firestore';
import { z } from 'zod';

import { PERM } from '@delfrance/auth';
import { nowMillis } from '@delfrance/core/datetime';
import { formatReais } from '@delfrance/core/money';
import {
  ANEXO_SIMPLES_LABELS,
  APURACAO_ESTADO,
  C_ATIV_SN,
  C_ATIV_SN_DA_FILIAL,
  C_ATIV_SN_LABELS,
  RECUSA_IBS_CBS_SIMPLES_LABELS,
  competenciaDe,
  parseCompetencia,
  resolverIbsCbsSimples,
  type AnexoSimplesWire,
  type ApuracaoEstado,
  type CAtivSN,
  type ConfigIbsCbsSimples,
  type SimplesNacionalConfig,
} from '@delfrance/schemas';
import { DecimalInput } from '@delfrance/ui';

import { usePermission } from '@/lib/auth';
import { NFE_CONFIG_DOC_ID, nfeConfigCollection } from '@/lib/data/nfeConfigCollection';
import {
  SIMPLES_CONFIG_DOC_ID,
  simplesNacionalConfigCollection,
} from '@/lib/data/simplesNacionalConfigCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { createSimplesConfigPort } from '@/lib/fiscal/simplesConfigPort';
import {
  SimplesConfigConflictError,
  SimplesConfigJaExisteError,
  SimplesConfigRecusadaError,
  saveSimplesConfig,
  type PainelSimplesKey,
} from '@/lib/fiscal/saveSimplesConfig';

/** A fraction (0.06728) as a pt-BR percentage with three decimals. */
export function formatAliquota(fracao: number | null): string {
  if (fracao === null) return '—';
  return `${(fracao * 100).toLocaleString('pt-BR', {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  })}%`;
}

/**
 * A stored FRACTION → the percentage the input shows, and back.
 *
 * The document holds `0.06728`; the accountant thinks in `6,728 %`. The pair
 * exists as two named functions rather than three inlined `* 100` / `/ 100`
 * because the conversion feeds an EQUALITY — the `dirty` check that enables the
 * Save button — and a `× 100` that does not round is not its own inverse:
 * `0.06728 * 100` is `6.728000000000001`, and `6.728 / 100` is
 * `0.06727999999999999`. Neither is visible at any scale the field renders, so
 * a form nobody edited could re-save a rate one ulp away from the stored one,
 * for ever, with everything on screen identical.
 *
 * ⚠️ The rounding is the input's OWN precision, not an approximation of the
 * rate: `decimalScale={4}` on a percentage IS six decimals of a fraction, so
 * nothing an operator can type is lost. Verified exact in both directions over
 * every value at that precision by the round-trip test.
 */
export function aliquotaParaCampo(fracao: number | null): number | null {
  return fracao === null ? null : Math.round(fracao * 1e6) / 1e4;
}

/** The inverse of {@link aliquotaParaCampo}: the typed percentage → a fraction. */
export function campoParaAliquota(percentual: number | null): number | null {
  return percentual === null ? null : Math.round(percentual * 1e4) / 1e6;
}

/**
 * How each apuração state reads on screen.
 *
 * ⚠️ `incompleta` is a WARNING, not information. It is the one state where the
 * number on screen is known to be untrustworthy, and the operator has to
 * understand that the rate shown is still the previous one.
 *
 * None of these texts may say the calculated rate goes on the NF-e: it does not
 * (`resolverIbsCbsSimples` reads only `aliquotaDeclarada`).
 */
export function descreverEstado(
  estado: ApuracaoEstado | null,
  notasIlegiveis: number | null,
): { cor: string; titulo: string; detalhe: string } | null {
  switch (estado) {
    case APURACAO_ESTADO.vigente:
      return {
        cor: 'green',
        titulo: 'Apuração do mês publicada',
        detalhe: 'Use a alíquota calculada para conferir a informada pela contabilidade.',
      };
    case APURACAO_ESTADO.incompleta:
      return {
        cor: 'red',
        titulo: 'Apuração incompleta — a alíquota NÃO foi atualizada',
        detalhe:
          `${notasIlegiveis ?? 0} nota(s) da janela de 12 meses não puderam ser lidas, então a ` +
          'RBT12 está incompleta e uma receita menor daria uma faixa menor. A alíquota calculada ' +
          'continua sendo a anterior até que essas notas sejam recuperadas.',
      };
    case APURACAO_ESTADO.aguardandoAutorizacao:
      return {
        cor: 'yellow',
        titulo: 'Calculada, aguardando autorização',
        detalhe:
          'A apuração rodou e está registrada, mas o recálculo automático está desligado — ' +
          'ligue-o abaixo para que a alíquota calculada seja atualizada aqui.',
      };
    case APURACAO_ESTADO.foraDoRegime:
      return {
        cor: 'orange',
        titulo: 'RBT12 fora do Simples Nacional',
        detalhe:
          'A receita dos 12 meses está zerada, negativa ou acima do teto de R$ 4.800.000 — ' +
          'a fórmula do Simples não se aplica. Fale com a contabilidade.',
      };
    case null:
      // Never apurada. An invented badge would imply a run that never happened.
      return null;
    default:
      return null;
  }
}

export interface SituacaoIbsCbs {
  /** Why the emission would refuse every sale. Non-empty blocks the save. */
  readonly recusas: readonly string[];
  /** What the operator must look at; the notas still go out. */
  readonly avisos: readonly string[];
  /** The rates the NF-e will state, when it can. */
  readonly percentuais: { readonly pCBSSN: number; readonly pIBSSN: number } | null;
}

/** What the current values mean for the NF-e, or `null` with the switch off. */
export function situacaoIbsCbs(args: {
  config: ConfigIbsCbsSimples & { competenciaAliquotaDeclarada: string | null };
  /** What the monthly runner stored; `null` = no document yet. */
  apuracao: Pick<
    SimplesNacionalConfig,
    'estadoApuracao' | 'competencia' | 'aliquotaEfetiva'
  > | null;
  emitirReformaTributaria: boolean;
  /** `YYYY-MM` of today. */
  mesAtual: string;
}): SituacaoIbsCbs | null {
  const { config, apuracao, emitirReformaTributaria, mesAtual } = args;
  const r = resolverIbsCbsSimples({
    config,
    emitirReformaTributaria,
    ano: Number(mesAtual.slice(0, 4)),
  });
  if (r.tipo === 'desligado') return null;

  const avisos: string[] = [];
  const mes = config.competenciaAliquotaDeclarada;
  if (mes == null) {
    avisos.push('Informe o mês da alíquota: a nota deve levar a alíquota efetiva do mês da venda.');
  } else if (mes !== mesAtual) {
    avisos.push(
      `A alíquota informada é de ${mes} e estamos em ${mesAtual}. As notas continuam saindo com ela até você informar a deste mês.`,
    );
  }
  // Same month against same month: the job computes the current one
  // (`competenciaAApurar`). Only a published apuração has its own rate and month;
  // in the other states the stored rate is still an older one.
  const calculada =
    apuracao?.estadoApuracao === APURACAO_ESTADO.vigente && apuracao.competencia === mes
      ? aliquotaParaCampo(apuracao.aliquotaEfetiva)
      : null;
  const informada = aliquotaParaCampo(config.aliquotaDeclarada);
  if (calculada != null && informada != null && calculada !== informada) {
    avisos.push(
      `A alíquota calculada para ${mes} é ${percentual4(calculada)}, e a informada é ${percentual4(informada)}. A nota leva a informada: confira com a contabilidade.`,
    );
  }
  if (apuracao?.estadoApuracao === APURACAO_ESTADO.incompleta) {
    avisos.push(
      'A receita de 12 meses calculada está incompleta e pode ser maior: confirme com a contabilidade que ela não passou de R$ 3.600.000,00.',
    );
  }
  return {
    recusas: r.tipo === 'recusado' ? r.motivos.map((m) => RECUSA_IBS_CBS_SIMPLES_LABELS[m]) : [],
    avisos,
    percentuais: r.tipo === 'ligado' ? r.nota : null,
  };
}

const percentual4 = (v: number) =>
  `${v.toLocaleString('pt-BR', { minimumFractionDigits: 4, maximumFractionDigits: 4 })}%`;

export function SimplesNacionalPanel({ filialId }: { filialId: string }) {
  const db = getFirebaseFirestore();
  const queryClient = useQueryClient();
  const { allowed: canWrite } = usePermission(PERM.fiscal.write);

  const cfgQuery = useQuery({
    queryKey: ['simplesnacional', filialId],
    queryFn: async () => {
      const snap = await getDoc(
        simplesNacionalConfigCollection.docRef(db, { filialId }, SIMPLES_CONFIG_DOC_ID),
      );
      return snap.exists() ? snap.data() : null;
    },
  });

  // Same key as the "Configurações NFe" tab, so its save refreshes this one.
  // Not read yet, or denied: the switch counts as off, and the emission still
  // refuses the two together.
  const nfeCfgQuery = useQuery({
    queryKey: ['nfeconfig', filialId],
    queryFn: async () => {
      const snap = await getDoc(nfeConfigCollection.docRef(db, { filialId }, NFE_CONFIG_DOC_ID));
      return snap.exists() ? snap.data() : null;
    },
  });

  const [anexo, setAnexo] = useState<AnexoSimplesWire | null>(null);
  // ⚠️ Three-valued: `undefined` is "untouched", `null` is "the operator
  // cleared the field". `DecimalInput` emits `null` on clear, so collapsing the
  // two made a cleared alíquota indistinguishable from an untouched one — the
  // `??` below fell straight back to the stored value, `dirty` stayed false and
  // Save was disabled, so a typed rate could never be withdrawn (#1546 review).
  const [aliquota, setAliquota] = useState<number | null | undefined>(undefined);
  const [recalculo, setRecalculo] = useState<boolean | null>(null);
  // `undefined` = untouched, as for the alíquota; the month can be cleared too.
  const [competencia, setCompetencia] = useState<string | null | undefined>(undefined);
  const [enviarIbsCbs, setEnviarIbsCbs] = useState<boolean | undefined>(undefined);
  const [cAtivSN, setCAtivSN] = useState<CAtivSN | undefined>(undefined);
  const [conflict, setConflict] = useState<{
    current: SimplesNacionalConfig;
    fields: PainelSimplesKey[];
  } | null>(null);

  const cfg = cfgQuery.data ?? null;
  // Once a conflict is known the server's version is the truth the form mirrors
  // — showing the stale doc the operator already lost to would be worse than
  // useless.
  const base = conflict?.current ?? cfg;

  const anexoValue = anexo ?? base?.anexo ?? 'I';
  // Stored as a FRACTION, typed as a percentage — the input shows 6,728 while
  // the document holds 0.06728.
  const aliquotaValue =
    aliquota !== undefined ? aliquota : aliquotaParaCampo(base?.aliquotaDeclarada ?? null);
  const recalculoValue = recalculo ?? base?.recalculoAutomatico ?? false;
  const competenciaValue =
    competencia !== undefined ? competencia : (base?.competenciaAliquotaDeclarada ?? null);
  const enviarIbsCbsValue = enviarIbsCbs ?? base?.enviarIbsCbsNaNfe ?? false;
  const cAtivSNValue = cAtivSN ?? base?.cAtivSN ?? C_ATIV_SN.mercadoriaAnexoI;

  const mesAtual = competenciaDe(nowMillis());
  const mesInvalido = competenciaValue !== null && parseCompetencia(competenciaValue) === null;
  const situacao = situacaoIbsCbs({
    config: {
      enviarIbsCbsNaNfe: enviarIbsCbsValue,
      cAtivSN: cAtivSNValue,
      anexo: anexoValue,
      aliquotaDeclarada: campoParaAliquota(aliquotaValue),
      competenciaAliquotaDeclarada: competenciaValue,
      rbt12: base?.rbt12 ?? null,
    },
    apuracao: base,
    emitirReformaTributaria: nfeCfgQuery.data?.emitirReformaTributaria ?? false,
    mesAtual,
  });
  const bloqueado = mesInvalido || (situacao?.recusas.length ?? 0) > 0;

  const dirty =
    base == null ||
    anexoValue !== base.anexo ||
    recalculoValue !== base.recalculoAutomatico ||
    (aliquotaValue ?? null) !== aliquotaParaCampo(base.aliquotaDeclarada) ||
    // `??` on the stored side: a document from before these fields has none.
    competenciaValue !== (base.competenciaAliquotaDeclarada ?? null) ||
    enviarIbsCbsValue !== (base.enviarIbsCbsNaNfe ?? false) ||
    cAtivSNValue !== (base.cAtivSN ?? C_ATIV_SN.mercadoriaAnexoI);

  const save = useMutation({
    mutationFn: async () => {
      await saveSimplesConfig(createSimplesConfigPort(db, filialId), {
        // The RAW local edits, never the `*Value` bindings — those fold in the
        // render-time doc, and an untouched field must stay unwritten so it
        // cannot lose a race it never entered.
        anexo,
        aliquotaDeclarada: aliquota === undefined ? undefined : campoParaAliquota(aliquota),
        recalculoAutomatico: recalculo,
        competenciaAliquotaDeclarada: competencia,
        enviarIbsCbsNaNfe: enviarIbsCbs,
        cAtivSN,
        baseline: base,
      });
    },
    onSuccess: () => {
      notifications.show({ color: 'green', message: 'Configuração do Simples Nacional salva.' });
      setAnexo(null);
      setAliquota(undefined);
      setRecalculo(null);
      setCompetencia(undefined);
      setEnviarIbsCbs(undefined);
      setCAtivSN(undefined);
      setConflict(null);
      void queryClient.invalidateQueries({ queryKey: ['simplesnacional', filialId] });
    },
    onError: (err) => {
      if (err instanceof SimplesConfigConflictError) {
        setConflict({ current: err.current, fields: err.fields });
        return;
      }
      if (err instanceof SimplesConfigJaExisteError) {
        notifications.show({ color: 'red', title: 'Falha ao salvar', message: err.message });
        void queryClient.invalidateQueries({ queryKey: ['simplesnacional', filialId] });
        return;
      }
      if (err instanceof SimplesConfigRecusadaError) {
        // Somebody else's edit caused it: reload both documents, so the red box
        // below explains it on the values stored now. What was typed stays.
        notifications.show({ color: 'red', title: 'Falha ao salvar', message: err.message });
        void queryClient.invalidateQueries({ queryKey: ['simplesnacional', filialId] });
        void queryClient.invalidateQueries({ queryKey: ['nfeconfig', filialId] });
        return;
      }
      if (err instanceof FirebaseError || err instanceof z.ZodError) {
        notifications.show({ color: 'red', title: 'Falha ao salvar', message: err.message });
        return;
      }
      throw err;
    },
  });

  if (cfgQuery.isLoading) return <Loader size="sm" />;
  if (cfgQuery.isError) {
    return (
      <Alert color="red" title="Falha ao carregar a configuração do Simples Nacional">
        {cfgQuery.error instanceof Error ? cfgQuery.error.message : 'Erro desconhecido'}
      </Alert>
    );
  }

  const estado = descreverEstado(base?.estadoApuracao ?? null, base?.notasIlegiveis ?? null);

  return (
    <Stack gap="lg" maw={720}>
      {cfg == null && (
        <Alert color="blue" title="Simples Nacional ainda não configurado">
          Esta filial não tem o documento <Code>simplesnacional/default</Code>. Preencha abaixo e
          salve para criá-lo — a apuração mensal só considera filiais configuradas.
        </Alert>
      )}

      {conflict != null && (
        <Alert color="orange" title="Alterada por outra pessoa">
          {conflict.fields.join(', ')} mudou desde que esta tela foi aberta. Os valores exibidos já
          são os do servidor; salvar de novo aplica sua edição sobre eles.
        </Alert>
      )}

      {estado != null && (
        <Alert color={estado.cor} title={estado.titulo}>
          {estado.detalhe}
        </Alert>
      )}

      <Stack gap="xs">
        <Title order={5}>Apuração</Title>
        <Text size="xs" c="dimmed">
          Valores calculados pelo sistema, só para conferência. A NF-e leva sempre a alíquota
          informada pela contabilidade, abaixo.
        </Text>
        <Group gap="lg">
          <Text size="sm" c="dimmed">
            RBT12:{' '}
            <Text span fw={500}>
              {base?.rbt12 != null ? formatReais(base.rbt12) : '—'}
            </Text>
          </Text>
          <Text size="sm" c="dimmed">
            Faixa:{' '}
            <Text span fw={500}>
              {base?.faixa ?? '—'}
            </Text>
          </Text>
          <Text size="sm" c="dimmed">
            Alíquota efetiva:{' '}
            <Text span fw={500}>
              {formatAliquota(base?.aliquotaEfetiva ?? null)}
            </Text>
          </Text>
          <Text size="sm" c="dimmed">
            Competência:{' '}
            <Text span fw={500}>
              {base?.competencia ?? '—'}
            </Text>
          </Text>
        </Group>

        {/* ⚠️ A faixa maior NÃO é necessariamente a mais cara: ao cruzar
            R$ 3.600.000 a alíquota efetiva CAI, e no Anexo I ela nunca volta ao
            pico da 5ª faixa. Dizer isso aqui evita que alguém "corrija" um
            número que está certo. */}
        <Text size="xs" c="dimmed">
          A faixa indica o intervalo de RBT12, não a carga: ao passar de R$ 3.600.000,00 a alíquota
          efetiva cai (Anexo I, em 2027 e 2028: 11,875% → 8,400%) por causa da parcela a deduzir da
          6ª faixa.
        </Text>

        {(base?.notasNeutras ?? 0) > 0 && (
          <Text size="xs" c="dimmed">
            {base?.notasNeutras} nota(s) contadas como zero na janela (ajuste, ou devolução de
            compra) — não são receita, mas ficam registradas para conferência.
          </Text>
        )}
        {(base?.filiaisConsolidadas?.length ?? 0) > 1 && (
          <Text size="xs" c="dimmed">
            RBT12 consolidada com {base?.filiaisConsolidadas.length} filiais do mesmo CNPJ — a
            Receita apura o Simples pela empresa inteira, não por estabelecimento.
          </Text>
        )}
      </Stack>

      <Stack gap="sm">
        <Title order={5}>Configuração</Title>
        <Select
          label="Anexo"
          description="Anexo I para revenda, II para industrialização própria."
          data={Object.entries(ANEXO_SIMPLES_LABELS).map(([value, label]) => ({ value, label }))}
          value={anexoValue}
          onChange={(v) => setAnexo((v as AnexoSimplesWire | null) ?? null)}
          disabled={!canWrite}
          allowDeselect={false}
        />
        {/*
          ⚠️ `DecimalInput`, never Mantine's number input directly: an
          alíquota is a DECIMAL an operator types (6,728 %), and Mantine hands
          `onChange` a STRING for every in-progress decimal — so a
          `typeof v === 'number'` coercion answers the keystroke that OPENS the
          decimal with `null`, and the controlled field wipes itself. This
          field shipped with exactly that coercion; see
          `packages/config-eslint/rules/decimal-input-single-reader.test.js`.
        */}
        <DecimalInput
          label="Alíquota informada pela contabilidade (%)"
          description="É a que vai na NF-e quando o envio do IBS/CBS está ligado. A calculada acima serve para conferir esta."
          value={aliquotaValue}
          onChange={setAliquota}
          disabled={!canWrite}
          decimalScale={4}
          min={0}
          max={100}
          suffix="%"
        />
        <TextInput
          label="Mês da alíquota informada (AAAA-MM)"
          description="A alíquota efetiva muda todo mês; esta tela avisa quando a informada é de outro mês."
          placeholder={mesAtual}
          value={competenciaValue ?? ''}
          onChange={(e) => setCompetencia(e.currentTarget.value.trim() || null)}
          error={mesInvalido ? 'Use o formato AAAA-MM.' : undefined}
          disabled={!canWrite}
          maxLength={7}
          maw={320}
        />
        <Switch
          label="Recalcular automaticamente"
          description="Autoriza a apuração mensal a atualizar a alíquota calculada acima. Desligado, ela apura e registra, mas não a atualiza. Não muda a alíquota que vai na NF-e."
          checked={recalculoValue}
          onChange={(e) => setRecalculo(e.currentTarget.checked)}
          disabled={!canWrite}
        />
      </Stack>

      <Stack gap="sm">
        <Title order={5}>IBS/CBS na NF-e</Title>
        <Text size="xs" c="dimmed">
          Obrigatório por lei a partir de 01/03/2027 para uma filial do Simples Nacional que não
          optou pelo regime regular de IBS/CBS (NT 2026.005). A nota só informa a parte do Simples
          que é IBS e CBS: nada é somado ao preço. Vale para receita de até R$ 3.600.000,00 em 12
          meses (faixas 1 a 5 do Anexo I).
        </Text>
        <Switch
          label="Enviar IBS/CBS do Simples na NF-e"
          description="Ligue só em 2027 e confira a primeira nota. Devoluções copiam os valores da nota de venda, mesmo depois de desligar."
          checked={enviarIbsCbsValue}
          onChange={(e) => setEnviarIbsCbs(e.currentTarget.checked)}
          disabled={!canWrite}
        />
        <Select
          label="Código de atividade (cAtivSN)"
          description="Vai em todos os itens. Uma operação não tributável (remessa, brinde, compra) usa o código 90 no cadastro da própria operação."
          data={C_ATIV_SN_DA_FILIAL.map((codigo) => ({
            value: codigo,
            label: `${codigo} — ${C_ATIV_SN_LABELS[codigo]}`,
          }))}
          value={cAtivSNValue}
          onChange={(v) => setCAtivSN((v as CAtivSN | null) ?? undefined)}
          disabled={!canWrite}
          allowDeselect={false}
        />
        {situacao?.percentuais != null && (
          <Text size="sm">
            A NF-e vai informar CBS de {percentual4(situacao.percentuais.pCBSSN)} e IBS de{' '}
            {percentual4(situacao.percentuais.pIBSSN)}.
          </Text>
        )}
        {situacao != null && situacao.recusas.length > 0 && (
          <Alert color="red" title="Com o envio ligado, nenhuma venda desta filial seria emitida">
            {situacao.recusas.map((recusa) => (
              <Text key={recusa} size="sm">
                • {recusa}
              </Text>
            ))}
          </Alert>
        )}
        {situacao != null && situacao.avisos.length > 0 && (
          <Alert color="yellow" title="Confira antes de emitir">
            {situacao.avisos.map((aviso) => (
              <Text key={aviso} size="sm">
                • {aviso}
              </Text>
            ))}
          </Alert>
        )}
        <Group>
          <Button
            onClick={() => save.mutate()}
            loading={save.isPending}
            disabled={!canWrite || !dirty || bloqueado}
          >
            {cfg == null ? 'Criar configuração' : 'Salvar'}
          </Button>
          {base?.calculadoEm != null && (
            <Badge variant="light" color="gray">
              apurado em {new Date(base.calculadoEm).toLocaleString('pt-BR')}
            </Badge>
          )}
        </Group>
      </Stack>
    </Stack>
  );
}
