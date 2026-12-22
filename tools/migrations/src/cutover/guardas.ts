import { createReadStream, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Contexto, Saida, Veredito } from './tipos';

/**
 * Readers of what the migrations print, and the verdicts built on them.
 *
 * ⚠️ A migration's exit code is NOT its verdict: a census that says
 * `GATE … BLOQUEIA`, pedido-pagamento-micros' `STOP`, and a WhatsApp inventory
 * with pending items all exit 0. Every guard here reads the text (or the JSONL)
 * the runbook told a human to read. The patterns are pinned against the
 * scripts' own format strings in `guardas.test.ts`, so a reworded log line
 * fails a test instead of silently passing a guard.
 */

/* -------------------------------------------------------------------------- */
/*                                 Line readers                               */
/* -------------------------------------------------------------------------- */

export interface LinhaDone {
  scanned: number;
  comMudancas: number;
  camposMudados: number;
  pulados: number;
  escritas: number;
}

/** `runMigration`'s closing line (`runner.ts`). `null` when the run did not finish. */
export function lerLinhaDone(texto: string): LinhaDone | null {
  const m =
    /\] done: scanned (\d+) docs, (\d+) with changes \((\d+) field changes, (\d+) skipped, (\d+) writes\)/.exec(
      texto,
    );
  if (m === null) return null;
  return {
    scanned: Number(m[1]),
    comMudancas: Number(m[2]),
    camposMudados: Number(m[3]),
    pulados: Number(m[4]),
    escritas: Number(m[5]),
  };
}

/** The first line of every `runMigration` script: `… mode=X → <log>.jsonl`. */
export function lerCaminhoJsonl(texto: string): string | null {
  const m = /→ (\S.*?\.jsonl)\s*$/m.exec(texto);
  return m === null ? null : m[1]!.trim();
}

export type Gate =
  | { tipo: 'avaliado'; ausente: number; campoInvalido: number; passa: boolean }
  | { tipo: 'nao-avaliado'; motivo: string };

/** `GATE <canal>: …` from the li / shopee / amazon anchor censuses. The LAST one wins. */
export function lerGate(texto: string, canal: 'li' | 'shopee' | 'amazon'): Gate | null {
  const linhas = texto.split(/\r?\n/).filter((l) => l.includes(`GATE ${canal}:`));
  const ultima = linhas.at(-1);
  if (ultima === undefined) return null;
  const naoAvaliado = new RegExp(`GATE ${canal}: NAO-AVALIADO (.*)$`).exec(ultima);
  if (naoAvaliado !== null) return { tipo: 'nao-avaliado', motivo: naoAvaliado[1]!.trim() };
  const m = new RegExp(
    `GATE ${canal}: ausente=(\\d+) campo-invalido=(\\d+).*=> (PASSA|BLOQUEIA)`,
  ).exec(ultima);
  if (m === null) return null;
  return {
    tipo: 'avaliado',
    ausente: Number(m[1]),
    campoInvalido: Number(m[2]),
    passa: m[3] === 'PASSA',
  };
}

/** pedido-pagamento-micros `--report-only` verdict (`shapeReport.ts`). */
export function lerVereditoPagamentoMicros(texto: string): { stop: number } | { ok: true } | null {
  const stop = /STOP: (\d+) value\(s\) in `timestamp-ou-outro` \/ `zona-morta`/.exec(texto);
  if (stop !== null) return { stop: Number(stop[1]) };
  if (texto.includes('OK — every stored value is classifiable')) return { ok: true };
  return null;
}

/** `audit:integracao-nome` gate lines (`predicate.ts`). */
export function lerIntegracaoNome(texto: string): { li: number; amazon: number } | null {
  const li = /\(Loja Integrada\) sem campo nome: (\d+)/.exec(texto);
  const amazon = /\(Amazon\) sem campo nome: (\d+)/.exec(texto);
  if (li === null || amazon === null) return null;
  return { li: Number(li[1]), amazon: Number(amazon[1]) };
}

export interface ResumoWhatsapp {
  pending: number;
  conflicts: number;
  writes: number;
  deletes: number;
}

/** The JSON summary line `migrate:whatsapp-contato-cliente` prints after an inventory. */
export function lerResumoWhatsapp(texto: string): ResumoWhatsapp | null {
  const linhas = texto.split(/\r?\n/).filter((l) => l.trimStart().startsWith('{"scanned"'));
  const ultima = linhas.at(-1);
  if (ultima === undefined) return null;
  const json = JSON.parse(ultima.trim()) as Partial<ResumoWhatsapp>;
  if (typeof json.pending !== 'number' || typeof json.conflicts !== 'number') return null;
  return {
    pending: json.pending,
    conflicts: json.conflicts,
    writes: json.writes ?? 0,
    deletes: json.deletes ?? 0,
  };
}

export function lerManifestoWhatsapp(texto: string): string | null {
  const m = /^Manifesto: (.+)$/m.exec(texto);
  return m === null ? null : m[1]!.trim();
}

export function whatsappVerificado(texto: string): boolean {
  return /\{"verified":true,"finalized":true/.test(texto);
}

/** `backfill:int-frete` (mercado-livre-app) closing line: `action=n` pairs. */
export function lerIntFreteMl(texto: string): Record<string, number> | null {
  const m = /\[backfill:int-frete\] done: (\d+) contas Mercado Livre — (.*?)\. /.exec(texto);
  if (m === null) return null;
  const contagens: Record<string, number> = {};
  for (const par of m[2]!.split(' ')) {
    const [acao, n] = par.split('=');
    if (acao !== undefined && n !== undefined) contagens[acao] = Number(n);
  }
  return contagens;
}

/** `tools/cmun-table` import: `alvo: N doc(s) em CMUN, M fora de cmunDocId`. */
export function lerAlvoCmun(texto: string): { noAlvo: number; estrangeiros: number } | null {
  const m = /alvo: (\d+) doc\(s\) em CMUN, (\d+) fora de cmunDocId/.exec(texto);
  return m === null ? null : { noAlvo: Number(m[1]), estrangeiros: Number(m[2]) };
}

/** Collections `check-key-walks.mjs` reported EMPTY (its exit 2). */
export function lerVaziasDaSonda(texto: string): string[] {
  const vazias: string[] = [];
  for (const m of texto.matchAll(/EMPTY collection(?:Group)?\(([^)]+)\)/g)) vazias.push(m[1]!);
  return vazias;
}

/** Errors a re-run usually clears: the network, a Firestore hiccup, a quota burst. */
export function erroTransitorio(texto: string): boolean {
  return /\b(UNAVAILABLE|DEADLINE_EXCEEDED|RESOURCE_EXHAUSTED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up)\b/.test(
    texto,
  );
}

/** The last non-empty lines, for a failure's report entry. */
export function cauda(texto: string, linhas = 6): string[] {
  return texto
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l !== '')
    .slice(-linhas);
}

/* -------------------------------------------------------------------------- */
/*                                 JSONL reader                               */
/* -------------------------------------------------------------------------- */

export interface ContagemJsonl {
  mudancas: number;
  pulosPorMotivo: Map<string, number>;
  abortado: boolean;
  /** Change lines whose `field` failed `campoAceito` (first 20). */
  camposRecusados: string[];
}

/**
 * Stream a migration's JSONL (it can be millions of lines) and count changes
 * and skip reasons. `campoAceito` checks every change line's `field`.
 */
export async function contarJsonl(
  caminho: string,
  campoAceito?: (campo: string) => boolean,
): Promise<ContagemJsonl> {
  const contagem: ContagemJsonl = {
    mudancas: 0,
    pulosPorMotivo: new Map(),
    abortado: false,
    camposRecusados: [],
  };
  if (!existsSync(caminho)) return contagem;
  const linhas = createInterface({ input: createReadStream(caminho), crlfDelay: Infinity });
  for await (const linha of linhas) {
    if (linha === '') continue;
    const registro = JSON.parse(linha) as { kind?: unknown; reason?: unknown; field?: unknown };
    if (registro.kind === 'change') {
      contagem.mudancas += 1;
      if (campoAceito !== undefined && typeof registro.field === 'string') {
        if (!campoAceito(registro.field) && contagem.camposRecusados.length < 20) {
          contagem.camposRecusados.push(registro.field);
        }
      }
    } else if (registro.kind === 'skip') {
      const motivo = typeof registro.reason === 'string' ? registro.reason : '(sem motivo)';
      contagem.pulosPorMotivo.set(motivo, (contagem.pulosPorMotivo.get(motivo) ?? 0) + 1);
    } else if (registro.kind === 'aborted') {
      contagem.abortado = true;
    }
  }
  return contagem;
}

export function formatarPulos(pulos: Map<string, number>, maximo = 10): string {
  const ordenados = [...pulos.entries()].sort((a, b) => b[1] - a[1]);
  const partes = ordenados.slice(0, maximo).map(([motivo, n]) => `${motivo}=${n}`);
  if (ordenados.length > maximo) partes.push(`… +${ordenados.length - maximo} motivos`);
  return partes.length === 0 ? 'nenhum pulo' : `pulos: ${partes.join(', ')}`;
}

/* -------------------------------------------------------------------------- */
/*                              Standard verdicts                             */
/* -------------------------------------------------------------------------- */

function falhaDoProcesso(saida: Saida, recusas: RegExp[] = []): Veredito | null {
  if (saida.estourouTempo) {
    return {
      estado: 'falhou',
      motivo: 'tempo esgotado (processo encerrado)',
      detalhes: cauda(saida.texto),
    };
  }
  if (saida.codigo === 0) return null;
  const recusa = recusas.find((r) => r.test(saida.texto));
  if (recusa !== undefined) {
    const linha = saida.texto.split(/\r?\n/).find((l) => recusa.test(l)) ?? '';
    return {
      estado: 'retido',
      motivo: 'o script recusou o --apply (precisa de uma pessoa)',
      detalhes: [linha.trim(), ...cauda(saida.texto, 3)],
    };
  }
  return {
    estado: 'falhou',
    motivo: `saiu com código ${String(saida.codigo)}`,
    detalhes: cauda(saida.texto),
  };
}

export interface OpcoesAplicacao {
  /** Skip reasons that put the item on the morning review list (`aviso`). */
  revisar?: string[];
  /** Exit-1 messages that mean "refused, needs a person" (→ `retido`, not `falhou`). */
  recusas?: RegExp[];
}

/** Verdict of an `--apply`: exit 0 + a `done` line; skip reasons summarised. */
export function avaliarAplicacao(opcoes: OpcoesAplicacao = {}) {
  return async (saida: Saida): Promise<Veredito> => {
    const falha = falhaDoProcesso(saida, opcoes.recusas);
    if (falha !== null) return falha;
    const done = lerLinhaDone(saida.texto);
    const contagem = saida.logJsonl === null ? null : await contarJsonl(saida.logJsonl);
    const detalhes: string[] = [];
    if (done !== null) {
      detalhes.push(
        `${done.scanned} lidos, ${done.comMudancas} com mudanças, ${done.escritas} escritas`,
      );
    }
    if (contagem !== null) detalhes.push(formatarPulos(contagem.pulosPorMotivo));
    const paraRevisar = (opcoes.revisar ?? []).filter(
      (m) => (contagem?.pulosPorMotivo.get(m) ?? 0) > 0,
    );
    if (paraRevisar.length > 0) {
      return {
        estado: 'aviso',
        motivo: `aplicado; revisar: ${paraRevisar
          .map((m) => `${m}=${contagem?.pulosPorMotivo.get(m) ?? 0}`)
          .join(', ')}`,
        detalhes,
      };
    }
    return { estado: 'ok', motivo: 'aplicado', detalhes };
  };
}

/** `historico-estoque-v2 --report-only`: rows per verdict, and the reasons per section. */
export interface RelatorioHistoricoV2 {
  linhas: number;
  porVeredito: Map<string, number>;
  /** `motivos de "<veredito>":` sections: reason → rows. */
  motivos: Map<string, Map<string, number>>;
}

export function lerRelatorioHistoricoV2(texto: string): RelatorioHistoricoV2 | null {
  const linhasTexto = texto.split(/\r?\n/);
  const inicio = linhasTexto.findIndex((l) =>
    /\[historico-estoque-v2\] REPORT — \d+ linha\(s\) de historicoEstoque/.test(l),
  );
  if (inicio < 0) return null;
  const relatorio: RelatorioHistoricoV2 = {
    linhas: Number(/REPORT — (\d+)/.exec(linhasTexto[inicio]!)![1]),
    porVeredito: new Map(),
    motivos: new Map(),
  };
  let secao: Map<string, number> | null = null;
  for (const linha of linhasTexto.slice(inicio + 1)) {
    const veredito = /^ {2}([a-z-]+)\s+(\d+)$/.exec(linha);
    const titulo = /^ {2}motivos de "([^"]+)":$/.exec(linha);
    const motivo = /^ {4}\s*(\d+) {2}(.+)$/.exec(linha);
    if (titulo !== null) {
      secao = new Map();
      relatorio.motivos.set(titulo[1]!, secao);
    } else if (motivo !== null && secao !== null) {
      secao.set(motivo[2]!.trim(), Number(motivo[1]));
    } else if (veredito !== null && secao === null) {
      relatorio.porVeredito.set(veredito[1]!, Number(veredito[2]));
    } else {
      break;
    }
  }
  return relatorio;
}

/**
 * Convergence of `historico-estoque-v2`, read from its `--report-only`.
 *
 * Its dry-run can never read zero: a balanço whose signed delta is not
 * recoverable is written WITHOUT `movimento` on purpose (fail-open: the sweep
 * sends rather than skips), so every later run classifies it as
 * `movimento-desconhecido` again and counts its identical patch as a change.
 * The script's own check is `--report-only` with `migrado` at 0 — no row left
 * that the transform knows how to convert. The rows it deliberately leaves
 * (no recoverable delta, no join keys, no recognizable shape) are counted for
 * the morning review, never failed.
 */
export function avaliarHistoricoEstoqueV2() {
  return (saida: Saida): Veredito => {
    const falha = falhaDoProcesso(saida);
    if (falha !== null) return falha;
    const relatorio = lerRelatorioHistoricoV2(saida.texto);
    if (relatorio === null) {
      return {
        estado: 'falhou',
        motivo: 'sem o relatório "[historico-estoque-v2] REPORT"',
        detalhes: cauda(saida.texto),
      };
    }
    const n = (veredito: string): number => relatorio.porVeredito.get(veredito) ?? 0;
    const resumo = [...relatorio.porVeredito.entries()].map(([k, v]) => `${k}=${v}`).join(', ');
    if (n('migrado') > 0) {
      return {
        estado: 'falhou',
        motivo: `não convergiu: ${n('migrado')} linha(s) ainda conversíveis`,
        detalhes: [resumo],
      };
    }
    const deixadas = ['movimento-desconhecido', 'sem-chaves', 'sem-dados'].filter((k) => n(k) > 0);
    if (deixadas.length === 0)
      return { estado: 'ok', motivo: 'convergiu: 0 conversíveis', detalhes: [resumo] };
    const detalhes = [resumo];
    for (const [titulo, motivos] of relatorio.motivos) {
      for (const [motivo, quantas] of motivos) detalhes.push(`${titulo}: ${quantas} × ${motivo}`);
    }
    return {
      estado: 'aviso',
      motivo: `convergiu (0 conversíveis); revisar: ${deixadas.map((k) => `${k}=${n(k)}`).join(', ')}`,
      detalhes,
    };
  };
}

/**
 * Verdict of the dry-run after an apply: it must plan ZERO changes. A non-zero
 * plan is `falhou` — never a blind second apply: something is writing, or the
 * transform does not converge, and both need a person.
 */
export function avaliarConvergencia(opcoes: { revisar?: string[] } = {}) {
  return async (saida: Saida): Promise<Veredito> => {
    const falha = falhaDoProcesso(saida);
    if (falha !== null) return falha;
    const done = lerLinhaDone(saida.texto);
    if (done === null) {
      return {
        estado: 'falhou',
        motivo: 'sem a linha "done:" do runner',
        detalhes: cauda(saida.texto),
      };
    }
    if (done.comMudancas !== 0) {
      return {
        estado: 'falhou',
        motivo: `não convergiu: ${done.comMudancas} doc(s) ainda mudariam`,
        detalhes: [`log: ${saida.logJsonl ?? '?'}`],
      };
    }
    const contagem = saida.logJsonl === null ? null : await contarJsonl(saida.logJsonl);
    const paraRevisar = (opcoes.revisar ?? []).filter(
      (m) => (contagem?.pulosPorMotivo.get(m) ?? 0) > 0,
    );
    const detalhes = contagem === null ? [] : [formatarPulos(contagem.pulosPorMotivo)];
    if (paraRevisar.length > 0) {
      return {
        estado: 'aviso',
        motivo: `convergiu (0 mudanças); revisar: ${paraRevisar.join(', ')}`,
        detalhes,
      };
    }
    return { estado: 'ok', motivo: 'convergiu: 0 mudanças', detalhes };
  };
}

/** Verdict of a read-only audit: it holds nothing; a non-zero exit is listed for the morning. */
export function avaliarLeitura() {
  return (saida: Saida): Veredito => {
    if (saida.codigo === 0 && !saida.estourouTempo) {
      return { estado: 'ok', motivo: 'lido', detalhes: cauda(saida.texto, 4) };
    }
    return {
      estado: 'aviso',
      motivo: saida.estourouTempo
        ? 'auditoria estourou o tempo'
        : `auditoria saiu com código ${String(saida.codigo)} — ler o log`,
      detalhes: cauda(saida.texto),
    };
  };
}

/** Exit 0, nothing more to read (a probe with no exit-2 nuance, a gcloud call). */
export function avaliarSucesso(motivoOk = 'ok') {
  return (saida: Saida): Veredito =>
    falhaDoProcesso(saida) ?? { estado: 'ok', motivo: motivoOk, detalhes: cauda(saida.texto, 2) };
}

/* -------------------------------------------------------------------------- */
/*                          Step-specific verdicts                            */
/* -------------------------------------------------------------------------- */

/**
 * `check-key-walks.mjs` after the import: exit 0 → ok; exit 2 (some walked
 * collection is EMPTY — 0 rows, so unverified) → `aviso` when every empty one is
 * on the config's allow-list, else `retido`; exit 1 → `falhou`, either because a
 * walk does not ride its index (every pass over it would full-scan and bill) or
 * because a page came back with rows and NO plan (`PLAN LOST`: the SDK dropped
 * the explain stats — unproven, not proven bad; the motive says which).
 */
export function avaliarSonda(permitidas: readonly string[]) {
  return (saida: Saida): Veredito => {
    if (saida.estourouTempo) return { estado: 'falhou', motivo: 'sonda estourou o tempo' };
    if (saida.codigo === 0)
      return {
        estado: 'ok',
        motivo: 'toda caminhada de chave usa o seu índice',
        detalhes: cauda(saida.texto, 2),
      };
    if (saida.codigo === 2) {
      const vazias = lerVaziasDaSonda(saida.texto);
      const fora = vazias.filter((v) => !permitidas.includes(v));
      if (vazias.length > 0 && fora.length === 0) {
        return { estado: 'aviso', motivo: `coleções vazias (permitidas): ${vazias.join(', ')}` };
      }
      return {
        estado: 'retido',
        motivo: `coleções vazias fora da lista permitida: ${fora.join(', ') || '(não li a lista)'}`,
        detalhes: cauda(saida.texto),
      };
    }
    const falhas = saida.texto.split(/\r?\n/).filter((l) => l.startsWith('FAIL'));
    const perdidos = falhas.filter((l) => l.includes(': PLAN LOST — '));
    return {
      estado: 'falhou',
      motivo:
        perdidos.length > 0 && perdidos.length === falhas.length
          ? 'a sonda perdeu o plano de página(s) com linhas (PLAN LOST) — caminhada não provada, não é veredito de índice'
          : 'uma caminhada de chave não usa o índice (FAIL) — índices incompletos?',
      detalhes: falhas.slice(0, 10),
    };
  };
}

/** pedido-pagamento-micros `--report-only`: a STOP holds the apply for a person. */
export function avaliarCensoPagamentoMicros(saida: Saida): Veredito {
  const falha = falhaDoProcesso(saida);
  if (falha !== null) return falha;
  const veredito = lerVereditoPagamentoMicros(saida.texto);
  if (veredito === null)
    return {
      estado: 'falhou',
      motivo: 'sem a linha STOP/OK do censo',
      detalhes: cauda(saida.texto),
    };
  if ('stop' in veredito) {
    return {
      estado: 'retido',
      motivo: `STOP: ${veredito.stop} valor(es) em timestamp-ou-outro / zona-morta — decisão humana`,
      detalhes: cauda(saida.texto, 12),
    };
  }
  return { estado: 'ok', motivo: 'todo valor armazenado é classificável' };
}

/** `audit:integracao-nome` (#1957): a non-zero count holds THAT channel's int_frete pass. */
export function avaliarIntegracaoNome(passos: { li: string; amazon: string }) {
  return (saida: Saida): Veredito => {
    const contagens = lerIntegracaoNome(saida.texto);
    if (contagens === null) {
      return {
        estado: 'aviso',
        motivo: 'não li as linhas do gate — os int_frete LI e Amazon ficam retidos por segurança',
        detalhes: cauda(saida.texto),
        reter: [passos.li, passos.amazon],
      };
    }
    const reter: string[] = [];
    if (contagens.li > 0) reter.push(passos.li);
    if (contagens.amazon > 0) reter.push(passos.amazon);
    if (reter.length === 0) return { estado: 'ok', motivo: 'LI 0, Amazon 0 sem nome' };
    return {
      estado: 'aviso',
      motivo: `sem nome: LI ${contagens.li}, Amazon ${contagens.amazon} — retendo ${reter.join(', ')}`,
      reter,
    };
  };
}

/** `[ml-pedido-pago-audit] por kind: never-covered=N, …` — absent means 0. */
export function lerNeverCovered(texto: string): number | null {
  const linha = /por kind: (.*)$/m.exec(texto);
  if (linha === null) return null;
  const m = /never-covered=(\d+)/.exec(linha[1]!);
  return m === null ? 0 : Number(m[1]);
}

export const VAR_NEVER_COVERED = 'ml-pedido-pago.never-covered';

/** Night baseline of `audit:ml-pedido-pago`, remembered for the morning comparison. */
export function avaliarPedidoPagoBase(saida: Saida): Veredito {
  const base = avaliarLeitura()(saida);
  const n = lerNeverCovered(saida.texto);
  if (n === null)
    return { ...base, estado: 'aviso', motivo: `${base.motivo}; sem a linha "por kind"` };
  return {
    ...base,
    motivo: `linha de base: never-covered=${n}`,
    variaveis: { [VAR_NEVER_COVERED]: String(n) },
  };
}

/** Morning re-run: `never-covered` must not have grown since the night. */
export function avaliarPedidoPagoComparado(saida: Saida, ctx: Contexto): Veredito {
  const { variaveis } = ctx;
  const base = avaliarLeitura()(saida);
  const agora = lerNeverCovered(saida.texto);
  const antes = variaveis[VAR_NEVER_COVERED];
  if (agora === null || antes === undefined) {
    return {
      ...base,
      estado: 'aviso',
      motivo: 'sem linha de base ou sem a linha "por kind" — comparar à mão',
    };
  }
  if (agora > Number(antes)) {
    return {
      estado: 'aviso',
      motivo: `never-covered cresceu: ${antes} → ${agora}`,
      detalhes: base.detalhes,
    };
  }
  return { estado: 'ok', motivo: `never-covered ${antes} → ${agora} (não cresceu)` };
}

/**
 * The li / shopee / amazon anchor censuses (`migrate:<canal>-integracoes-com-produto`).
 * `guarda` (dry-run): NAO-AVALIADO or `campo-invalido` > 0 → `retido`; `ausente`
 * 0 → nothing to do. `conferir` (dry-run after the apply): must read 0 and 0.
 */
export function avaliarCenso(
  canal: 'li' | 'shopee' | 'amazon',
  modo: 'guarda' | 'aplicar' | 'conferir',
) {
  return async (saida: Saida): Promise<Veredito> => {
    const gate = lerGate(saida.texto, canal);
    if (gate?.tipo === 'nao-avaliado') {
      return { estado: 'retido', motivo: `GATE ${canal}: NAO-AVALIADO ${gate.motivo}` };
    }
    if (modo === 'aplicar') return avaliarAplicacao()(saida);
    const falha = falhaDoProcesso(saida);
    if (falha !== null) return falha;
    if (gate === null)
      return {
        estado: 'falhou',
        motivo: `sem a linha GATE ${canal}`,
        detalhes: cauda(saida.texto),
      };
    const resumo = `ausente=${gate.ausente} campo-invalido=${gate.campoInvalido}`;
    if (modo === 'conferir') {
      return gate.ausente === 0 && gate.campoInvalido === 0
        ? { estado: 'ok', motivo: `GATE ${canal}: ${resumo} => PASSA` }
        : { estado: 'falhou', motivo: `GATE ${canal} não convergiu: ${resumo}` };
    }
    if (gate.campoInvalido > 0) {
      return {
        estado: 'retido',
        motivo: `GATE ${canal}: ${resumo} — campo inválido precisa de uma pessoa`,
      };
    }
    if (gate.ausente === 0)
      return { estado: 'ok', motivo: `GATE ${canal}: ${resumo} — nada a fazer`, nadaAFazer: true };
    return { estado: 'ok', motivo: `GATE ${canal}: ${resumo} — aplicando` };
  };
}

/** `backfill:int-frete` (Mercado Livre). `conferir` must plan no create/update/deactivate. */
export function avaliarIntFreteMl(modo: 'guarda' | 'aplicar' | 'conferir') {
  return (saida: Saida): Veredito => {
    const falha = falhaDoProcesso(saida, [/STOP — --apply recusado/]);
    if (falha !== null) return falha;
    const c = lerIntFreteMl(saida.texto);
    if (c === null)
      return {
        estado: 'falhou',
        motivo: 'sem a linha "done:" do backfill',
        detalhes: cauda(saida.texto),
      };
    const escrita = (c.criado ?? 0) + (c.atualizado ?? 0) + (c.desativado ?? 0);
    const resumo =
      Object.entries(c)
        .map(([k, n]) => `${k}=${n}`)
        .join(' ') || 'nenhuma conta';
    if (modo === 'conferir') {
      return escrita === 0
        ? { estado: 'ok', motivo: `convergiu: ${resumo}` }
        : { estado: 'falhou', motivo: `não convergiu: ${resumo}` };
    }
    if (modo === 'guarda' && escrita === 0)
      return { estado: 'ok', motivo: `nada a fazer: ${resumo}`, nadaAFazer: true };
    const revisar = (c.incompleto ?? 0) + (c['nao-encontrado'] ?? 0);
    if (modo === 'aplicar' && revisar > 0)
      return { estado: 'aviso', motivo: `aplicado; revisar: ${resumo}` };
    return { estado: 'ok', motivo: resumo };
  };
}

/** `tools/cmun-table` import: a target holding rows under foreign ids needs a person. */
export function avaliarCmun(modo: 'guarda' | 'aplicar' | 'conferir') {
  return (saida: Saida): Veredito => {
    const alvo = lerAlvoCmun(saida.texto);
    if (alvo !== null && alvo.estrangeiros > 0) {
      return {
        estado: 'retido',
        motivo: `CMUN tem ${alvo.estrangeiros} doc(s) fora de cmunDocId — decisão humana`,
      };
    }
    const falha = falhaDoProcesso(saida);
    if (falha !== null) return falha;
    if (modo === 'aplicar')
      return { estado: 'ok', motivo: 'importado', detalhes: cauda(saida.texto, 3) };
    if (alvo === null)
      return {
        estado: 'falhou',
        motivo: 'sem a linha "alvo:" do import',
        detalhes: cauda(saida.texto),
      };
    if (modo === 'conferir' && alvo.noAlvo === 0)
      return { estado: 'falhou', motivo: 'CMUN ainda vazio depois do import' };
    return { estado: 'ok', motivo: `CMUN: ${alvo.noAlvo} doc(s) no alvo` };
  };
}

/** A ghost key is a `precos` key that is a lista PATH (`…listaDePrecos/<id>`). */
export function campoGhostKeyEsperado(campo: string): boolean {
  return /^precos\.(?:[^/]+\/)*listaDePrecos\/[^/]+$/.test(campo);
}

/** ml-precos-ghost-keys dry-run: every planned delete must be a lista path. */
export async function avaliarGhostKeysGuarda(saida: Saida): Promise<Veredito> {
  const falha = falhaDoProcesso(saida);
  if (falha !== null) return falha;
  if (saida.logJsonl === null) return { estado: 'falhou', motivo: 'sem o caminho do JSONL' };
  const contagem = await contarJsonl(saida.logJsonl, campoGhostKeyEsperado);
  if (contagem.camposRecusados.length > 0) {
    return {
      estado: 'retido',
      motivo: `${contagem.camposRecusados.length}+ chave(s) que não são caminho de lista — ler antes de apagar`,
      detalhes: contagem.camposRecusados.slice(0, 10),
    };
  }
  if (contagem.mudancas === 0)
    return { estado: 'ok', motivo: 'nenhuma ghost key', nadaAFazer: true };
  return { estado: 'ok', motivo: `${contagem.mudancas} ghost key(s), todas caminho de lista` };
}

export const VAR_WHATSAPP_MANIFESTO = 'whatsapp.manifesto';

/** WhatsApp inventory (no `--manifest`): pending or conflicts hold the apply. */
export function avaliarWhatsappInventario(saida: Saida): Veredito {
  const falha = falhaDoProcesso(saida);
  if (falha !== null) return falha;
  const resumo = lerResumoWhatsapp(saida.texto);
  if (resumo === null)
    return {
      estado: 'falhou',
      motivo: 'sem o resumo JSON do inventário',
      detalhes: cauda(saida.texto),
    };
  const contas = `pending=${resumo.pending} conflicts=${resumo.conflicts} writes=${resumo.writes} deletes=${resumo.deletes}`;
  if (resumo.pending > 0 || resumo.conflicts > 0) {
    return {
      estado: 'retido',
      motivo: `${contas} — complete o arquivo --decisions e rode --refazer`,
      detalhes: [`log: ${saida.logJsonl ?? '(ver a saída)'}`],
    };
  }
  const manifesto = lerManifestoWhatsapp(saida.texto);
  if (manifesto === null)
    return { estado: 'falhou', motivo: 'sem a linha "Manifesto:"', detalhes: cauda(saida.texto) };
  if (resumo.writes === 0 && resumo.deletes === 0) {
    return { estado: 'ok', motivo: `nada a mover (${contas})`, nadaAFazer: true };
  }
  return { estado: 'ok', motivo: contas, variaveis: { [VAR_WHATSAPP_MANIFESTO]: manifesto } };
}

export function avaliarWhatsappVerificacao(saida: Saida): Veredito {
  const falha = falhaDoProcesso(saida);
  if (falha !== null) return falha;
  return whatsappVerificado(saida.texto)
    ? { estado: 'ok', motivo: 'verificado e finalizado' }
    : {
        estado: 'falhou',
        motivo: 'sem {"verified":true,"finalized":true}',
        detalhes: cauda(saida.texto),
      };
}

/** `gcloud functions list --format=json`: the morning needs the deployed codebases. */
export function avaliarFuncoesImplantadas(saida: Saida): Veredito {
  const falha = falhaDoProcesso(saida);
  if (falha !== null) return falha;
  const inicio = saida.texto.indexOf('[');
  const lista = inicio < 0 ? [] : (JSON.parse(saida.texto.slice(inicio)) as unknown[]);
  if (lista.length === 0) {
    return {
      estado: 'retido',
      motivo: 'nenhuma Cloud Function no projeto novo — faça o deploy antes de --fase manha',
    };
  }
  return { estado: 'ok', motivo: `${lista.length} função(ões) implantada(s)` };
}
