/* eslint-disable no-console -- a CLI: stdout is the report the operator reads */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  ORIGEM_CONVERSA,
  conversaMeta,
  idFromRefOrNull,
  clienteMeta,
  usuarioMeta,
} from '@delfrance/schemas';
import { mascararDadosPessoais, type NomesConhecidos } from '@delfrance/schemas/mascara';
import type { DocumentReference, Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { migrationDb } from '../admin';
import { MigrationArgError, emPiscinaOrdenada, isMainModule } from '../runner';
import {
  JANELA_RECENTE_MS,
  amostrar,
  dividirEmSessoes,
  estimarCustoUsd,
  ladoDaMensagem,
  lerMensagem,
  mascararTurnos,
  numerador,
  separarLotes,
  temDialogo,
  transcrever,
  type Lado,
  type SessaoColetada,
  type SessaoExportada,
  type TipoDeAutor,
} from './sessoes';

/**
 * `medir:chats` and `exportar:chats` — READ-ONLY against Firestore (runbook:
 * `mineracao-chats.README.md`). Both walk the WhatsApp conversas of the last
 * `--meses` months and print the same report; `--exportar` also writes the masked
 * visits to the gitignored `out/`. Nothing leaves this machine: that is
 * `analisar:chats`, and only after a person checked the sample written here.
 *
 *   pnpm --filter @delfrance/migrations medir:chats --project <id>
 *        [--meses 24] [--limite <conversas>] [--service-account <path>]
 *   pnpm --filter @delfrance/migrations exportar:chats --project <id>
 *        [--termos <file>]   extra words to mask, one per line
 */

const PAGINA = 200;
const CONVERSAS_EM_VOO = 16;
const AMOSTRA = 200;

export interface OpcoesDaColeta {
  meses: number;
  limite: number;
  termos: readonly string[];
  agora: number;
}

interface Coleta {
  sessoes: SessaoColetada[];
  /** conversaId → the names to mask in it. */
  nomes: Map<string, NomesConhecidos[]>;
  conversas: number;
  porLado: Record<Lado, number>;
  audios: number;
  semHorario: number;
  semCliente: number;
  /** Conversas whose date is not a number, which the walk cannot see. */
  dataIlegivel: number;
}

const MARCAS_DE_EQUIPE = [
  'colaborador',
  'jaFoiColaborador',
  'isSuperUser',
  'jaFoiSuperUser',
] as const;
const CAMPOS_DA_CONVERSA = ['origem', 'nome', 'usarioOuterRef', 'clienteOuterRef'] as const;

/**
 * Every account, as one of us or as a contact the legacy app minted. One that is
 * clearly neither is `semClassificacao`, so its messages
 * count as `indefinido` instead of teaching the agent as if the team had written them.
 */
async function lerAutores(
  db: Firestore,
): Promise<{ autores: Map<string, TipoDeAutor>; equipe: string[] }> {
  const snap = await db
    .collection(usuarioMeta.collectionPath)
    .select('nome', 'externalId', 'email', ...MARCAS_DE_EQUIPE)
    .get();
  const autores = new Map<string, TipoDeAutor>();
  const equipe: string[] = [];
  for (const doc of snap.docs) {
    const preenchido = (campo: string): boolean => {
      const v: unknown = doc.get(campo);
      return typeof v === 'string' && v !== '';
    };
    if (preenchido('externalId')) autores.set(doc.id, 'contato');
    else if (preenchido('email') || MARCAS_DE_EQUIPE.some((m) => doc.get(m) === true)) {
      autores.set(doc.id, 'equipe');
      if (preenchido('nome')) equipe.push(doc.get('nome') as string);
    } else autores.set(doc.id, 'semClassificacao');
  }
  return { autores, equipe };
}

async function lerNomesDosClientes(
  db: Firestore,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const nomes = new Map<string, string>();
  if (ids.length === 0) return nomes;
  const refs: DocumentReference[] = ids.map((id) =>
    db.collection(clienteMeta.collectionPath).doc(id),
  );
  for (const doc of await db.getAll(...refs, { fieldMask: ['nome'] })) {
    const nome: unknown = doc.get('nome');
    if (typeof nome === 'string') nomes.set(doc.id, nome);
  }
  return nomes;
}

/** ⚠️ The exact expressions go first: "padaria da Maria" is gone once "Maria" is masked. */
export const nomesDaConversa = (
  termos: readonly string[],
  cliente: NomesConhecidos['nomes'],
  equipe: readonly string[],
): NomesConhecidos[] => [
  { rotulo: 'TERMO', nomes: termos, literal: true },
  { rotulo: 'CLIENTE', nomes: cliente },
  { rotulo: 'ATENDENTE', nomes: equipe },
];

/** A range on a number skips every other type, null and absent in silence. */
async function contarDatasIlegiveis(db: Firestore): Promise<number> {
  const conversas = db.collection(conversaMeta.collectionPath);
  const [todas, comNumero] = await Promise.all([
    conversas.count().get(),
    conversas.where('ultima_modificacao', '>=', 0).count().get(),
  ]);
  return Math.max(0, todas.data().count - comNumero.data().count);
}

export async function coletar(db: Firestore, opcoes: OpcoesDaColeta): Promise<Coleta> {
  const desde = new Date(opcoes.agora);
  desde.setUTCMonth(desde.getUTCMonth() - opcoes.meses);
  const inicio = desde.getTime();
  const { autores, equipe } = await lerAutores(db);

  const r: Coleta = {
    sessoes: [],
    nomes: new Map(),
    conversas: 0,
    porLado: { cliente: 0, atendente: 0, automatica: 0, indefinido: 0 },
    audios: 0,
    semHorario: 0,
    semCliente: 0,
    dataIlegivel: await contarDatasIlegiveis(db),
  };

  // Rides the declared `chat(ultima_modificacao desc)` index. ⚠️ A conversa that
  // receives a message DURING the walk jumps above the cursor and is missed; it
  // is a handful out of thousands, all of them in the test weeks anyway.
  const base = db
    .collection(conversaMeta.collectionPath)
    .where('ultima_modificacao', '>=', inicio)
    .orderBy('ultima_modificacao', 'desc')
    .select(...CAMPOS_DA_CONVERSA, 'ultima_modificacao');
  let cursor: QueryDocumentSnapshot | null = null;
  while (r.conversas < opcoes.limite) {
    const pagina = await (cursor === null ? base : base.startAfter(cursor)).limit(PAGINA).get();
    cursor = pagina.docs.at(-1) ?? null;
    const conversas = pagina.docs
      .filter((d) => d.get('origem') === ORIGEM_CONVERSA.whatsapp)
      .slice(0, opcoes.limite - r.conversas);
    const clientes = await lerNomesDosClientes(db, [
      ...new Set(conversas.flatMap((d) => idFromRefOrNull(d.get('clienteOuterRef')) ?? [])),
    ]);

    const { resultados, primeiraFalha } = await emPiscinaOrdenada(
      conversas,
      CONVERSAS_EM_VOO,
      // No orderBy: it would drop the messages that have no `timestamp`.
      (conversa) => conversa.ref.collection('mensagem').get(),
    );
    if (primeiraFalha) throw primeiraFalha.reason;

    for (const [i, resultado] of resultados.entries()) {
      const conversa = conversas[i];
      if (conversa === undefined || resultado?.status !== 'fulfilled') continue;
      const clienteId = idFromRefOrNull(conversa.get('clienteOuterRef'));
      const contato = idFromRefOrNull(conversa.get('usarioOuterRef'));
      if (clienteId === null) r.semCliente += 1;
      const mensagens = resultado.value.docs.map((d) =>
        lerMensagem(d.data(), d.createTime.toMillis()),
      );
      r.semHorario += mensagens.filter((m) => m.em === null).length;

      const sessoes = dividirEmSessoes(mensagens, inicio, (m) =>
        ladoDaMensagem(m, autores, contato),
      );
      for (const s of sessoes) {
        for (const t of s.turnos) {
          r.porLado[t.lado] += 1;
          if (t.texto.startsWith('[AUDIO]')) r.audios += 1;
        }
        r.sessoes.push({ ...s, conversaId: conversa.id, pessoa: clienteId ?? conversa.id });
      }
      const nome: unknown = conversa.get('nome');
      r.nomes.set(
        conversa.id,
        nomesDaConversa(
          opcoes.termos,
          [
            typeof nome === 'string' ? nome : null,
            clienteId === null ? null : clientes.get(clienteId),
          ],
          equipe,
        ),
      );
    }
    r.conversas += conversas.length;
    console.log(`  ${r.conversas} conversas, ${r.sessoes.length} sessões`);
    if (pagina.size < PAGINA) break;
  }
  return r;
}

/* --------------------------------- Report --------------------------------- */

const pct = (parte: number, todo: number): string =>
  todo === 0 ? '-' : `${((100 * parte) / todo).toFixed(1)}%`;

export function relatorio(c: Coleta, agora: number): string {
  const lotes = separarLotes(
    c.sessoes.filter((s) => temDialogo(s.turnos)),
    agora,
  );
  const mensagens = Object.values(c.porLado).reduce((a, b) => a + b, 0);
  const caracteres = lotes.mineracao.reduce((n, s) => n + transcrever(s.turnos).length, 0);
  const usaveis = lotes.mineracao.length + lotes.teste.length + lotes.separadas;
  return [
    '',
    `Conversas de WhatsApp        ${c.conversas} (${c.semCliente} sem cliente vinculado)`,
    `Sessões                      ${c.sessoes.length}`,
    `  com cliente e atendente    ${usaveis} (${pct(usaveis, c.sessoes.length)})`,
    `    para aprender            ${lotes.mineracao.length}`,
    `    para testar (6 semanas)  ${lotes.teste.length}`,
    `    fora: cliente no teste   ${lotes.separadas}`,
    ...(c.dataIlegivel > 0
      ? [`Fora, com data ilegível      ${c.dataIlegivel} conversas (de qualquer canal)`]
      : []),
    `Mensagens                    ${mensagens} (${c.semHorario} sem horário, ignoradas)`,
    ...(['cliente', 'atendente', 'automatica', 'indefinido'] as const).map(
      (l) => `  ${l.padEnd(26)} ${c.porLado[l]} (${pct(c.porLado[l], mensagens)})`,
    ),
    `Áudios (não transcritos)     ${c.audios} (${pct(c.audios, mensagens)})`,
    `Custo estimado de analisar   US$ ${estimarCustoUsd(lotes.mineracao.length, caracteres)}`,
    '',
    c.porLado.indefinido > mensagens * 0.02
      ? '⚠️ Mais de 2% das mensagens sem autor certo. Não siga para a análise sem entender por quê.'
      : 'Autoria resolvida em pelo menos 98% das mensagens.',
    // Authorship can be settled AND wrong: customer messages read as ours would
    // show up here, and as visits without a dialogue.
    ...(c.porLado.automatica > mensagens * 0.2
      ? ['⚠️ Mais de 20% de mensagens automáticas: confira algumas antes de seguir.']
      : []),
    ...(lotes.mineracao.length === 0
      ? [
          '⚠️ Nenhuma sessão para aprender. Com --limite, só as conversas mais novas são lidas, e elas são de teste: o custo acima não vale.',
        ]
      : []),
  ].join('\n');
}

/* --------------------------------- Export --------------------------------- */

export interface Exportacao {
  mineracao: SessaoExportada[];
  teste: SessaoExportada[];
  indice: { sessao: string; conversaId: string }[];
  mascaras: Record<string, number>;
}

export function montarExportacao(c: Coleta, agora: number): Exportacao {
  const lotes = separarLotes(
    c.sessoes.filter((s) => temDialogo(s.turnos)),
    agora,
  );
  const idDaPessoa = numerador('p');
  const indice: Exportacao['indice'] = [];
  const mascaras: Record<string, number> = {};
  const exportar = (s: SessaoColetada): SessaoExportada => {
    const sessao = `s${indice.length + 1}`;
    indice.push({ sessao, conversaId: s.conversaId });
    return {
      sessao,
      pessoa: idDaPessoa(s.pessoa),
      mes: new Date(s.inicio).toISOString().slice(0, 7),
      recente: s.inicio >= agora - JANELA_RECENTE_MS,
      turnos: mascararTurnos(s.turnos, c.nomes.get(s.conversaId) ?? [], mascaras),
    };
  };
  return {
    mineracao: lotes.mineracao.map(exportar),
    teste: lotes.teste.map(exportar),
    indice,
    mascaras,
  };
}

export const linhas = (itens: readonly unknown[]): string =>
  itens.map((i) => `${JSON.stringify(i)}\n`).join('');

/** What a person confirms they checked: any change to the export changes it. */
export const codigoDeConferencia = (conteudo: string): string =>
  createHash('sha256').update(conteudo).digest('hex').slice(0, 8);

/** The code sits at the END, so it is found by whoever read the sample. */
export function montarAmostra(sessoes: readonly SessaoExportada[], codigo: string): string {
  return [
    '# Conferência da amostra',
    '',
    'Leia cada conversa e procure nome, telefone, endereço, documento ou qualquer coisa que',
    'identifique alguém. Achou? NÃO siga: ponha a palavra no arquivo de `--termos` e exporte de novo.',
    '',
    ...amostrar(sessoes, AMOSTRA).flatMap((s) => [
      `## ${s.sessao} (${s.mes})`,
      '',
      transcrever(s.turnos),
      '',
    ]),
    '---',
    `Conferi todas as conversas acima. Código: ${codigo}`,
    '',
  ].join('\n');
}

/** One expression per line, as the person saw it in the sample. */
export function lerTermos(conteudo: string): string[] {
  const termos = conteudo
    .split('\n')
    .map((t) => t.trim())
    .filter((t) => t !== '');
  const comMarcador = termos.find((t) => /\[[A-Z]+\]/.test(t));
  if (comMarcador !== undefined) {
    throw new MigrationArgError(
      `--termos: "${comMarcador}" contains a placeholder, which is not in the original text. Write only the words around it.`,
    );
  }
  return termos;
}

/** Expressions found nowhere: a typing error there would look like a fixed leak. */
export function termosSemUso(sessoes: readonly SessaoColetada[], termos: readonly string[]) {
  return termos.filter((termo) => {
    const nomes = [{ rotulo: 'TERMO', nomes: [termo], literal: true }];
    return !sessoes.some((s) =>
      s.turnos.some(
        (t) => (mascararDadosPessoais(t.texto, { nomes, categorias: [] }).contagem.TERMO ?? 0) > 0,
      ),
    );
  });
}

/* ----------------------------------- CLI ---------------------------------- */

function inteiro(valor: string, flag: string): number {
  if (!/^[1-9]\d{0,6}$/.test(valor)) {
    throw new MigrationArgError(`${flag} must be a positive integer, got "${valor}".`);
  }
  return Number(valor);
}

async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      project: { type: 'string' },
      'service-account': { type: 'string' },
      meses: { type: 'string', default: '24' },
      limite: { type: 'string', default: '9999999' },
      termos: { type: 'string' },
      exportar: { type: 'boolean', default: false },
    },
  });
  if (!values.project) throw new MigrationArgError('--project <id> is required.');
  const termos = values.termos ? lerTermos(readFileSync(resolve(values.termos), 'utf8')) : [];
  const agora = Date.now();
  const db = migrationDb(values.project, values['service-account']);
  console.log(
    `Lendo ${values.project}, últimos ${values.meses} meses. Nada é gravado no Firestore.`,
  );
  const coleta = await coletar(db, {
    meses: inteiro(values.meses, '--meses'),
    limite: inteiro(values.limite, '--limite'),
    termos,
    agora,
  });
  console.log(relatorio(coleta, agora));
  if (!values.exportar) return;

  const e = montarExportacao(coleta, agora);
  const pasta = resolve(
    'out',
    'mineracao-chats',
    new Date(agora).toISOString().replace(/[:.]/g, '-'),
  );
  mkdirSync(pasta, { recursive: true });
  const sessoes = linhas(e.mineracao);
  // Owner-only: masked is not anonymous.
  const gravar = (nome: string, conteudo: string): void =>
    writeFileSync(resolve(pasta, nome), conteudo, { mode: 0o600 });
  gravar('sessoes.jsonl', sessoes);
  gravar('sessoes-teste.jsonl', linhas(e.teste));
  gravar('indice.jsonl', linhas(e.indice));
  gravar('amostra-conferencia.md', montarAmostra(e.mineracao, codigoDeConferencia(sessoes)));
  const semUso = termosSemUso(coleta.sessoes, termos);
  if (semUso.length > 0) {
    console.log(`\n⚠️ Termos que não aparecem em nenhuma conversa: ${semUso.join(' | ')}`);
  }
  console.log(`\nMáscaras: ${JSON.stringify(e.mascaras)}`);
  console.log(`Gravado em ${pasta}\nPróximo passo: ler amostra-conferencia.md até o fim.`);
}

if (isMainModule(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof MigrationArgError)) throw err;
    console.error(err.message);
    process.exitCode = 1;
  }
}
