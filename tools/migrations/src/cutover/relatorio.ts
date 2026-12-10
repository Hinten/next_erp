import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { registroDe } from './estado';
import { estadoDoPasso, formatarDuracao, motivoDeBloqueio } from './orquestrador';
import type { ArquivoEstado, Fase, Passo } from './tipos';

/**
 * `RELATORIO.md` — what Lucas reads first in the morning. Regenerated after
 * every sub-run, so after a crash it still says where the night stopped.
 * Pure (`gerarRelatorio`) plus one atomic write.
 */

const SIMBOLO: Record<string, string> = {
  ok: '✅',
  aviso: '⚠️',
  retido: '⛔',
  falhou: '❌',
  pulado: '⏭️',
  rodando: '⏳',
  pendente: '·',
};

const NOME_FASE: Record<Fase, string> = {
  noite: 'Noite (--fase noite)',
  manha: 'Manhã (--fase manha, depois do deploy das functions)',
  depois: 'Depois do go-live (--fase depois)',
};

export interface OpcoesRelatorio {
  /** How to call the orchestrator again, e.g. `pnpm --filter @delfrance/migrations cutover --config X`. */
  comandoBase: string;
  agora: Date;
  /** The step a critical failure stopped the phase at, if any. */
  paradoEm?: string | null;
  /** True while the orchestrator is still running. */
  emAndamento?: boolean;
}

function duracaoDoPasso(estado: ArquivoEstado, passo: Passo): number {
  return passo.subs.reduce(
    (soma, s) => soma + (registroDe(estado, passo.id, s.id).duracaoMs ?? 0),
    0,
  );
}

function motivoDoPasso(estado: ArquivoEstado, passo: Passo): string {
  if (passo.pularPorque !== undefined) return passo.pularPorque;
  for (const sub of [...passo.subs].reverse()) {
    const r = registroDe(estado, passo.id, sub.id);
    if (r.motivo !== undefined && r.estado !== 'pendente') return `${sub.id}: ${r.motivo}`;
  }
  return '';
}

function celula(texto: string): string {
  return texto.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** The single line that says what a person should do next. */
export function proximaAcao(
  estado: ArquivoEstado,
  passos: readonly Passo[],
  opcoes: OpcoesRelatorio,
): string {
  const base = opcoes.comandoBase;
  if (opcoes.emAndamento === true) {
    const rodando = passos.find((p) => estadoDoPasso(estado, p) === 'rodando');
    return rodando === undefined ? 'Rodando.' : `Rodando: **${rodando.id}** — ${rodando.titulo}.`;
  }
  const rodandoOrfao = passos.find((p) => estadoDoPasso(estado, p) === 'rodando');
  if (rodandoOrfao !== undefined) {
    return (
      `O processo parou no meio de **${rodandoOrfao.id}** (queda, reinício?). ` +
      `Rode de novo o mesmo comando (\`${base} --fase ${rodandoOrfao.fase}\`): ele retoma daí.`
    );
  }
  if (opcoes.paradoEm !== null && opcoes.paradoEm !== undefined) {
    const passo = passos.find((p) => p.id === opcoes.paradoEm);
    return (
      `⛔ A fase parou no passo crítico **${opcoes.paradoEm}**. Leia o log dele abaixo, resolva, e rode ` +
      `\`${base} --fase ${passo?.fase ?? 'noite'}\` (um ❌ é refeito sozinho; um ⛔ precisa de \`--refazer ${opcoes.paradoEm}\`).`
    );
  }
  const porFase = (fase: Fase): Passo[] => passos.filter((p) => p.fase === fase);
  const problemas = (fase: Fase): Passo[] =>
    porFase(fase).filter((p) => ['falhou', 'retido'].includes(estadoDoPasso(estado, p)));
  const pendentes = (fase: Fase): Passo[] =>
    porFase(fase).filter((p) => estadoDoPasso(estado, p) === 'pendente');
  for (const fase of ['noite', 'manha', 'depois'] as const) {
    const ruins = problemas(fase);
    if (ruins.length > 0) {
      return (
        `Resolva ${ruins.map((p) => `**${p.id}**`).join(', ')} (seções abaixo). Um ❌ é refeito ao rodar ` +
        `\`${base} --fase ${fase}\` de novo; um ⛔ precisa de \`--refazer <id>\` antes.`
      );
    }
    if (pendentes(fase).length > 0) {
      return `Fase **${fase}** ainda não rodou inteira: \`${base} --fase ${fase}\`.`;
    }
    if (
      fase === 'noite' &&
      porFase('manha').every((p) => estadoDoPasso(estado, p) === 'pendente')
    ) {
      return (
        '✅ Noite concluída. Próximo: deploy das functions (9 codebases), depois ' +
        `\`${base} --fase manha\`.`
      );
    }
    if (
      fase === 'manha' &&
      porFase('depois').every((p) => estadoDoPasso(estado, p) === 'pendente')
    ) {
      return (
        '✅ Manhã concluída. Próximo: rollout do web e dos backends, testes, troca de rotas e ' +
        `os backfills de lacuna (checklist do README). \`--fase depois\` fica para depois do go-live.`
      );
    }
  }
  return '✅ Tudo concluído.';
}

export function gerarRelatorio(
  estado: ArquivoEstado,
  passos: readonly Passo[],
  opcoes: OpcoesRelatorio,
): string {
  const linhas: string[] = [];
  linhas.push(`# Cutover — ${estado.projeto}`);
  linhas.push('');
  linhas.push(
    `Atualizado em ${opcoes.agora.toISOString()} · estado criado em ${estado.criadoEm}` +
      (opcoes.emAndamento === true ? ' · **em andamento**' : ''),
  );
  linhas.push('');
  linhas.push(`**Próxima ação:** ${proximaAcao(estado, passos, opcoes)}`);
  linhas.push('');

  for (const fase of ['noite', 'manha', 'depois'] as const) {
    const daFase = passos.filter((p) => p.fase === fase);
    if (daFase.length === 0) continue;
    const total = daFase.reduce((s, p) => s + duracaoDoPasso(estado, p), 0);
    const estimado = daFase.reduce(
      (s, p) => s + (p.pularPorque === undefined ? p.estimativaMin : 0),
      0,
    );
    linhas.push(`## ${NOME_FASE[fase]} — ${formatarDuracao(total)} (ensaio ≈ ${estimado} min)`);
    linhas.push('');
    linhas.push('| | Passo | Duração | Ensaio | Situação |');
    linhas.push('|---|---|---|---|---|');
    for (const passo of daFase) {
      const situacao = estadoDoPasso(estado, passo);
      const duracao = duracaoDoPasso(estado, passo);
      linhas.push(
        `| ${SIMBOLO[situacao] ?? situacao} | \`${passo.id}\` ${celula(passo.titulo)} | ` +
          `${duracao > 0 ? formatarDuracao(duracao) : ''} | ${passo.estimativaMin} min | ` +
          `${celula(motivoDoPasso(estado, passo))} |`,
      );
    }
    linhas.push('');
  }

  const detalhar = (
    titulo: string,
    filtro: (situacao: string) => boolean,
    comRefazer: boolean,
  ): void => {
    const lista = passos.filter(
      (p) => p.pularPorque === undefined && filtro(estadoDoPasso(estado, p)),
    );
    if (lista.length === 0) return;
    linhas.push(`## ${titulo}`);
    linhas.push('');
    for (const passo of lista) {
      linhas.push(`### \`${passo.id}\` — ${passo.titulo} (${passo.referencia})`);
      linhas.push('');
      for (const sub of passo.subs) {
        const r = registroDe(estado, passo.id, sub.id);
        if (r.estado === 'pendente' || r.estado === 'ok') continue;
        linhas.push(`- **${sub.id}** ${SIMBOLO[r.estado] ?? ''} ${r.estado}: ${r.motivo ?? ''}`);
        for (const d of r.detalhes ?? []) linhas.push(`  - \`${d}\``);
        if (r.saida !== undefined) linhas.push(`  - saída: \`${r.saida}\``);
        if (r.logJsonl !== undefined && r.logJsonl !== null)
          linhas.push(`  - JSONL: \`${r.logJsonl}\``);
      }
      const bloqueio = motivoDeBloqueio(estado, passo, passos);
      if (bloqueio !== null) linhas.push(`- bloqueio: ${bloqueio}`);
      if (comRefazer) {
        linhas.push(
          `- depois de resolver: \`${opcoes.comandoBase} --refazer ${passo.id} --fase ${passo.fase}\``,
        );
      }
      linhas.push('');
    }
  };
  detalhar('⛔ Retidos — precisam de uma pessoa antes de aplicar', (s) => s === 'retido', true);
  detalhar('❌ Falhas', (s) => s === 'falhou', false);
  detalhar(
    '⚠️ Para revisar (aplicado; itens pulados com segurança pelo script)',
    (s) => s === 'aviso',
    false,
  );
  detalhar('⏭️ Pulados por dependência', (s) => s === 'pulado', false);

  const variaveis = Object.entries(estado.variaveis);
  if (variaveis.length > 0) {
    linhas.push('## Variáveis registradas');
    linhas.push('');
    for (const [k, v] of variaveis) linhas.push(`- \`${k}\` = \`${v}\``);
    linhas.push('');
  }
  return linhas.join('\n');
}

/** Atomic, like the state file: a crash mid-write never leaves half a report. */
export function escreverRelatorio(caminho: string, texto: string): void {
  mkdirSync(dirname(caminho), { recursive: true });
  const temporario = `${caminho}.tmp`;
  writeFileSync(temporario, texto, 'utf8');
  renameSync(temporario, caminho);
}
