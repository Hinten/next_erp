import { ConfigInvalidaError, type CutoverConfig, type ParametrosHash } from './config';
import { subCopia, subsAuth, subsExportacao, subsImportacao, subsSts } from './gcloud';
import {
  avaliarAplicacao,
  avaliarCensoPagamentoMicros,
  avaliarCenso,
  avaliarCmun,
  avaliarConvergencia,
  avaliarFuncoesImplantadas,
  avaliarHistoricoEstoqueV2,
  avaliarGhostKeysGuarda,
  avaliarIntFreteMl,
  avaliarIntegracaoNome,
  avaliarLeitura,
  avaliarPedidoPagoBase,
  avaliarPedidoPagoComparado,
  avaliarSonda,
  avaliarSucesso,
  avaliarWhatsappInventario,
  avaliarWhatsappVerificacao,
  VAR_WHATSAPP_MANIFESTO,
} from './guardas';
import {
  FalhaDoPassoError,
  type Argumento,
  type Comando,
  type Contexto,
  type Fase,
  type Passo,
  type Saida,
  type SubComando,
  type SubExecucao,
  type Veredito,
} from './tipos';

/**
 * THE RUNBOOK, as data: every step of the cutover in the order it runs.
 *
 * Source: the rehearsal guide (artifact v113, "Guia do teste de migração") and
 * the #1208 tracker, re-ordered for an unattended night. Read this file top to
 * bottom and you have read the night. Rules the order encodes (each pinned by a
 * test in `plano.test.ts`):
 *
 *  - ONE sub-run at a time. That alone keeps every "never two produtos/pedidos
 *    writers together" rule of the per-script READMEs.
 *  - The data move is critical: export → copy → import → index probe. Nothing
 *    after it runs on a half-imported or unindexed database.
 *  - The estoque audit reads its baseline BEFORE historico-estoque-v2 rewrites
 *    the history; telefone-e164 runs before WhatsApp matches phones to clientes;
 *    acesso-legado writes usuarios/cargos before claims-remint mints from them;
 *    outer-ref-formato is the LAST Phase 2b write (grupo-variacoes-uid and the
 *    repeated-uid pass must land first, #2360).
 *
 * ## What moved from "after the functions deploy" to the night
 *
 * The runbook ran ml-integracoes-com-produto, the shopee/li/amazon anchor
 * censuses, kit-dimensoes, ml-lastmarketplaceupdate, check:deposito-source and
 * the two freight audits AFTER the functions deploy. For each, the only reason
 * was the same: a write landing between the script and the deploy reopens the
 * gap the script closes, and nothing would re-derive it. Overnight the new
 * project has NO writer at all — operators are frozen, no function is deployed,
 * the receivers still point at legacy — so that window is empty, and the passes
 * run at night. The morning keeps only the convergence re-checks that prove it.
 */

export const PACOTE_MIGRACOES = '@delfrance/migrations';
export const PACOTE_ML = '@delfrance/mercado-livre-app';
export const PACOTE_CMUN = '@delfrance/cmun-table';

export interface OpcoesPlano {
  config: CutoverConfig;
  /** Where Auth's `users.json` is written (deleted once the count matches). */
  arquivoUsuarios: string;
  /** Read lazily: the hash file is only opened when the Auth import runs. */
  parametrosHash: () => ParametrosHash;
}

/* -------------------------------------------------------------------------- */
/*                               Command builders                             */
/* -------------------------------------------------------------------------- */

/** `pnpm --filter <pacote> <script> --project <novo> …` — never a `--` separator. */
export function pnpmScript(
  pacote: string,
  script: string,
  projeto: string,
  args: Argumento[] = [],
  env?: Record<string, string>,
): Comando {
  const comando: Comando = {
    programa: 'pnpm',
    cwd: 'repo',
    args: [
      '--filter',
      pacote,
      ...(pacote === PACOTE_CMUN ? ['run'] : []),
      script,
      '--project',
      projeto,
      ...args,
    ],
  };
  if (env !== undefined) comando.env = env;
  return comando;
}

interface DefinicaoMigracao {
  id: string;
  fase?: Fase;
  titulo: string;
  referencia: string;
  /** Rehearsal minutes of the apply. */
  aplicarMin: number;
  /** Rehearsal minutes of the convergence dry-run (≈ the same walk, no writes). */
  conferirMin?: number;
  script: string;
  pacote?: string;
  /** Flags shared by the apply and its check (`--target …`, `--mapa …`). */
  args?: Argumento[];
  /** Flags for the apply only (`--escritas …`). */
  argsAplicar?: Argumento[];
  /** Skip reasons that put the step on the morning review list. */
  revisar?: string[];
  /** Exit-1 messages meaning "refused, needs a person". */
  recusas?: RegExp[];
  dependeDe?: string[];
  /** A read or census that runs before the apply and may hold it. */
  guarda?: SubExecucao;
  /** Extra checks after the convergence run (an audit that reads the result). */
  depois?: SubExecucao[];
  /**
   * A convergence check other than "the dry-run plans 0 changes", for a
   * script whose dry-run never reads 0 by design.
   */
  conferencia?: {
    args: Argumento[];
    rotulo: string;
    avaliar: (saida: Saida, ctx: Contexto) => Veredito | Promise<Veredito>;
  };
  env?: Record<string, string>;
  pularPorque?: string;
}

function limite(minutos: number): number {
  return Math.max(20, Math.ceil(minutos * 4));
}

function leitura(
  id: string,
  rotulo: string,
  comando: Comando,
  minutos: number,
  avaliar: (saida: Saida, ctx: Contexto) => Veredito | Promise<Veredito> = avaliarLeitura(),
): SubComando {
  return {
    tipo: 'comando',
    id,
    rotulo,
    comando: () => comando,
    avaliar,
    limiteMin: limite(minutos),
  };
}

/* -------------------------------------------------------------------------- */
/*                                 The plan                                   */
/* -------------------------------------------------------------------------- */

export function montarPlano(opcoes: OpcoesPlano): Passo[] {
  const { config } = opcoes;
  const P = config.novo.projeto;
  const mig = (script: string, args: Argumento[] = [], env?: Record<string, string>): Comando =>
    pnpmScript(PACOTE_MIGRACOES, script, P, args, env);
  const ml = (script: string, args: Argumento[] = []): Comando =>
    pnpmScript(PACOTE_ML, script, P, args);

  /**
   * For a step that rewrites documents the WhatsApp manifest fingerprints
   * (`clientes`, `integracao`, `chat`). A WhatsApp apply that stopped halfway
   * resumes only while those still match its inventory, so this step must wait
   * until WhatsApp FINISHED, not merely come after it. Once WhatsApp is fixed
   * in the morning, the next run picks the held step up by itself. With
   * `whatsapp` in `config.pular` there is no manifest to protect.
   */
  const aposWhatsapp = config.pular.includes('whatsapp') ? [] : ['whatsapp'];

  /** Ids whose convergence dry-run `pularConferencia` may drop. */
  const comConferencia = new Set<string>();
  /** apply → convergence dry-run (the dry-run is dropped by `pularConferencia`). */
  const migracao = (d: DefinicaoMigracao): Passo => {
    comConferencia.add(d.id);
    const pacote = d.pacote ?? PACOTE_MIGRACOES;
    const args = d.args ?? [];
    const conferir = !config.pularConferencia.includes(d.id);
    const conferirMin = d.conferirMin ?? Math.ceil(d.aplicarMin * 0.6);
    const subs: SubExecucao[] = [];
    if (d.guarda !== undefined) subs.push(d.guarda);
    subs.push({
      tipo: 'comando',
      id: 'aplicar',
      rotulo: `${d.script} --apply`,
      comando: () =>
        pnpmScript(pacote, d.script, P, [...args, '--apply', ...(d.argsAplicar ?? [])], d.env),
      avaliar: avaliarAplicacao({ revisar: d.revisar, recusas: d.recusas }),
      limiteMin: limite(d.aplicarMin),
    });
    if (conferir) {
      const propria = d.conferencia;
      subs.push({
        tipo: 'comando',
        id: 'conferir',
        rotulo: propria?.rotulo ?? `${d.script} (dry-run: deve planejar 0 mudanças)`,
        comando: () => pnpmScript(pacote, d.script, P, [...args, ...(propria?.args ?? [])], d.env),
        avaliar: propria?.avaliar ?? avaliarConvergencia({ revisar: d.revisar }),
        limiteMin: limite(conferirMin),
      });
    }
    subs.push(...(d.depois ?? []));
    const passo: Passo = {
      id: d.id,
      fase: d.fase ?? 'noite',
      titulo: d.titulo,
      referencia: d.referencia,
      estimativaMin: d.aplicarMin + (conferir ? conferirMin : 0),
      subs,
    };
    if (conferir) passo.estimativaConferenciaMin = conferirMin;
    if (d.dependeDe !== undefined) passo.dependeDe = d.dependeDe;
    if (d.pularPorque !== undefined) passo.pularPorque = d.pularPorque;
    return passo;
  };

  const auditoria = (
    id: string,
    titulo: string,
    referencia: string,
    comando: Comando,
    minutos: number,
    avaliar?: (saida: Saida, ctx: Contexto) => Veredito | Promise<Veredito>,
  ): Passo => ({
    id,
    fase: 'noite',
    titulo,
    referencia,
    estimativaMin: minutos,
    subs: [leitura('ler', titulo, comando, minutos, avaliar)],
  });

  const censoAncora = (canal: 'li' | 'shopee' | 'amazon', fase: Fase = 'noite'): Passo => {
    const script = `migrate:${canal}-integracoes-com-produto`;
    const id = fase === 'noite' ? `censo-${canal}` : `reconferir-censo-${canal}`;
    if (fase !== 'noite') {
      return {
        id,
        fase,
        titulo: `Reconferir a âncora ${canal} (deve continuar 0)`,
        referencia: '#1208 Phase 3',
        estimativaMin: 2,
        dependeDe: [`censo-${canal}`],
        subs: [
          leitura(
            'conferir',
            `${script} (dry-run)`,
            mig(script),
            2,
            avaliarCenso(canal, 'conferir'),
          ),
        ],
      };
    }
    return {
      id,
      fase,
      titulo: `Censo + correção da âncora integracoesComProduto (${canal})`,
      referencia: canal === 'amazon' ? 'W11 #2339' : canal === 'li' ? '#1824' : '#1910',
      estimativaMin: 4,
      subs: [
        leitura(
          'guarda',
          `${script} (dry-run: GATE)`,
          mig(script),
          2,
          avaliarCenso(canal, 'guarda'),
        ),
        leitura(
          'aplicar',
          `${script} --apply`,
          mig(script, ['--apply']),
          2,
          avaliarCenso(canal, 'aplicar'),
        ),
        leitura(
          'conferir',
          `${script} (dry-run: GATE deve passar)`,
          mig(script),
          2,
          avaliarCenso(canal, 'conferir'),
        ),
      ],
    };
  };

  const exportacao = subsExportacao(config);
  const importacao = subsImportacao(config);
  const sts = subsSts(config);
  const auth = subsAuth(config, opcoes.arquivoUsuarios, opcoes.parametrosHash);
  const semSts = sts === null ? 'sts: null na config' : undefined;
  const whatsappEnv = { NODE_OPTIONS: '--max-old-space-size=8192' };

  const passos: Passo[] = [
    /* ------------------------------ data move ------------------------------ */
    {
      id: 'exportar',
      fase: 'noite',
      titulo: 'Export do Firestore legado',
      referencia: 'ADR 0013 Phase 2 · guia §5',
      estimativaMin: 10,
      critico: true,
      subs: [exportacao.iniciar, exportacao.esperar],
    },
    {
      id: 'copiar-export',
      fase: 'noite',
      titulo: 'Copiar o export para o bucket de import',
      referencia: 'guia §5',
      estimativaMin: 6,
      critico: true,
      ...(config.exportacao.bucketImport === null
        ? { pularPorque: 'exportacao.bucketImport: null' }
        : {}),
      subs: [subCopia(config)],
    },
    {
      id: 'iniciar-importacao',
      fase: 'noite',
      titulo: 'Iniciar o import no projeto novo (assíncrono)',
      referencia: 'guia §5',
      estimativaMin: 1,
      critico: true,
      subs: [importacao.iniciar],
    },
    {
      id: 'auth',
      fase: 'noite',
      titulo: 'Auth: export legado → import novo (mesmos UIDs) → contagem',
      referencia: 'ADR 0013 Phase 2 · guia §6',
      estimativaMin: 10,
      subs: auth,
    },
    {
      id: 'sts-iniciar',
      fase: 'noite',
      titulo: 'Storage Transfer: iniciar a passada final',
      referencia: 'guia §7',
      estimativaMin: 1,
      ...(semSts !== undefined ? { pularPorque: semSts } : {}),
      subs: sts === null ? [] : [sts.iniciar],
    },
    {
      id: 'aguardar-importacao',
      fase: 'noite',
      titulo: 'Aguardar o import terminar',
      referencia: 'guia §5 (ensaio: ~40 min, 3,74 M docs)',
      estimativaMin: 30,
      critico: true,
      subs: [importacao.esperar],
    },
    {
      id: 'sondar-indices',
      fase: 'noite',
      titulo: 'Sonda: toda caminhada de chave usa o seu índice',
      referencia: '#2304 · check-key-walks',
      estimativaMin: 5,
      critico: true,
      subs: [
        leitura(
          'sondar',
          'check-key-walks.mjs (todas as caminhadas)',
          {
            programa: 'node',
            cwd: 'repo',
            args: ['tools/migrations/scripts/check-key-walks.mjs', '--project', P],
          },
          5,
          avaliarSonda(config.sondaVaziasPermitidas),
        ),
      ],
    },

    /* ------------------------------ access ------------------------------ */
    migracao({
      id: 'acesso-legado',
      titulo: 'Acesso legado → usuarios/cargos',
      referencia: '#173 · #2282',
      aplicarMin: 3,
      script: 'migrate:acesso-legado',
      // It reads each user's email from the NEW project's Auth and stores null
      // for one not found there, and never overwrites a usuarios doc it made:
      // run before the Auth import lands, it would keep those nulls for good.
      dependeDe: ['auth'],
      revisar: [
        'codigo-desconhecido',
        'perm-invalida',
        'leitura-implicita-concedida',
        'cargo-ausente',
      ],
    }),
    migracao({
      id: 'claims-remint',
      titulo: 'Re-mint das custom claims',
      referencia: '#173 · #2282',
      aplicarMin: 3,
      script: 'migrate:claims-remint',
      dependeDe: ['auth', 'acesso-legado'],
      revisar: ['usuario-invalido', 'claims-recusadas'],
    }),
    migracao({
      id: 'pedido-itens-chaves',
      titulo: 'Chaves dos itens de pedido',
      referencia: '#2270 · #2303',
      aplicarMin: 20,
      script: 'migrate:pedido-itens-chaves',
    }),

    /* --------------------------- baseline audits --------------------------- */
    auditoria(
      'auditoria-estoque-reservada',
      'Auditoria: estoque reservado negativo (linha de base)',
      '#1208',
      mig('audit:estoque-reservada-negativa'),
      3,
    ),
    auditoria(
      'auditoria-ml-pedido-pago',
      'Auditoria: ML pedidos pagos (linha de base)',
      '#791',
      mig('audit:ml-pedido-pago'),
      4,
      avaliarPedidoPagoBase,
    ),
    auditoria(
      'censo-pagamento-micros',
      'Censo: pedido-pagamento-micros (STOP segura o apply)',
      '#1208',
      mig('migrate:pedido-pagamento-micros', ['--report-only']),
      15,
      avaliarCensoPagamentoMicros,
    ),
    auditoria(
      'auditoria-ml-cliente-fork',
      'Auditoria: clientes ML bifurcados',
      '#768',
      mig('audit:ml-cliente-fork'),
      3,
    ),
    auditoria(
      'auditoria-produto-sem-variacoes',
      'Auditoria: produto-sem-variacoes (pedidos, residuais)',
      '#2324',
      mig('audit:produto-sem-variacoes', ['--target', 'pedidos,residuais']),
      3,
    ),
    auditoria(
      'auditoria-kit-virtual',
      'Auditoria: contagem de kits virtuais',
      '#1399',
      mig('audit:kit-virtual-contagem'),
      2,
    ),
    auditoria(
      'censo-up-single',
      'Censo: anúncios UP de membro único',
      '#1087',
      ml('census:up-single'),
      3,
    ),
    auditoria(
      'censo-integracao-nome',
      'Censo #1957: integracao.nome (LI / Amazon)',
      '#1957 · #2288',
      mig('audit:integracao-nome', ['--report-only']),
      1,
      avaliarIntegracaoNome({ li: 'int-frete-li', amazon: 'int-frete-amazon' }),
    ),
    auditoria(
      'auditoria-li-pagamento-chave',
      'Auditoria: chave de pagamento LI',
      '#1996 · #2290',
      mig('audit:li-pagamento-chave'),
      2,
    ),

    /* ------------------------------ Phase 2b ------------------------------ */
    migracao({
      id: 'historico-estoque-v2',
      titulo: 'Histórico de estoque v2',
      referencia: '#1208 Phase 2b',
      aplicarMin: 31,
      script: 'migrate:historico-estoque-v2',
      dependeDe: ['auditoria-estoque-reservada'],
      // Its dry-run never reads 0: rows with no recoverable delta stay
      // without `movimento` on purpose and re-plan on every run.
      conferencia: {
        args: ['--report-only'],
        rotulo: 'migrate:historico-estoque-v2 --report-only (migrado deve ser 0)',
        avaliar: avaliarHistoricoEstoqueV2(),
      },
    }),
    migracao({
      id: 'deposito-outer-ref',
      titulo: 'outerRef dos depósitos',
      referencia: '#1208 Phase 2b',
      aplicarMin: 3,
      script: 'migrate:deposito-outer-ref',
      revisar: ['desconhecido'],
    }),
    migracao({
      id: 'telefone-e164',
      titulo: 'Telefones em E.164',
      referencia: '#1208 Phase 2b',
      aplicarMin: 10,
      script: 'migrate:telefone-e164',
      args: ['--target', config.telefoneTargets],
      revisar: ['invalid', 'ambiguous-international', 'numeracao-br-invalida', 'masked'],
    }),
    migracao({
      id: 'conversa-cliente-outer-ref',
      titulo: 'outerRef de cliente nas conversas',
      referencia: '#1208 Phase 2b',
      aplicarMin: 4,
      script: 'migrate:conversa-cliente-outer-ref',
      revisar: ['ambiguo', 'ref-invalida'],
    }),
    migracao({
      id: 'produto-ultima-modificacao',
      titulo: 'ultimaModificacao dos produtos',
      referencia: '#1208 Phase 2b',
      aplicarMin: 6,
      script: 'migrate:produto-ultima-modificacao',
    }),
    migracao({
      id: 'cliente-ultima-modificacao',
      titulo: 'ultimaModificacao dos clientes',
      referencia: '#1208 Phase 2b',
      aplicarMin: 8,
      script: 'migrate:cliente-ultima-modificacao',
    }),
    migracao({
      id: 'drop-embeddings',
      titulo: 'Apagar embeddings legados',
      referencia: '#1559 · #2286',
      aplicarMin: 15,
      script: 'migrate:drop-embeddings',
    }),
    migracao({
      id: 'produto-sem-variacoes',
      titulo: 'Produtos sem variações → família',
      referencia: '#2324',
      aplicarMin: 10,
      script: 'migrate:produto-sem-variacoes',
      args: ['--concorrencia', '8'],
      depois: [
        leitura(
          'familia-de-muitos',
          'audit:produto-sem-variacoes --target familia-de-muitos',
          mig('audit:produto-sem-variacoes', ['--target', 'familia-de-muitos']),
          3,
        ),
      ],
    }),
    migracao({
      id: 'nfe-totais',
      titulo: 'Totais + filialId das NF-e',
      referencia: '#2328',
      aplicarMin: 16,
      script: 'migrate:nfe-totais',
    }),
    migracao({
      id: 'cce-cartacorrecao',
      titulo: 'CC-e legado cce → cartacorrecao',
      referencia: '#1681 · #2283',
      aplicarMin: 3,
      script: 'migrate:cce-cartacorrecao',
    }),
    migracao({
      id: 'filial-inicio-atividade',
      titulo: 'Data de início de atividade das filiais',
      referencia: '#1562 · #2289',
      aplicarMin: 1,
      script: 'migrate:filial-inicio-atividade',
      args: config.entradas.filialMapa === null ? [] : ['--mapa', config.entradas.filialMapa],
      revisar: ['divergente', 'sem-raiz', 'raiz-sem-filial'],
      ...(config.entradas.filialMapa === null ? { pularPorque: 'entradas.filialMapa: null' } : {}),
    }),
    {
      id: 'cmun',
      fase: 'noite',
      titulo: 'Importar a tabela CMUN',
      referencia: '#785 · #2299',
      estimativaMin: 3,
      ...(config.entradas.cmunDump === null ? { pularPorque: 'entradas.cmunDump: null' } : {}),
      subs:
        config.entradas.cmunDump === null
          ? []
          : [
              leitura(
                'guarda',
                'cmun-table import (dry-run)',
                pnpmScript(PACOTE_CMUN, 'import', P, ['--in', config.entradas.cmunDump]),
                1,
                avaliarCmun('guarda'),
              ),
              leitura(
                'aplicar',
                'cmun-table import --apply',
                pnpmScript(PACOTE_CMUN, 'import', P, ['--in', config.entradas.cmunDump, '--apply']),
                2,
                avaliarCmun('aplicar'),
              ),
              leitura(
                'conferir',
                'cmun-table import (dry-run)',
                pnpmScript(PACOTE_CMUN, 'import', P, ['--in', config.entradas.cmunDump]),
                1,
                avaliarCmun('conferir'),
              ),
            ],
    },
    migracao({
      id: 'ml-precos-ghost-keys',
      titulo: 'Apagar ghost keys de precos',
      referencia: '#803',
      aplicarMin: 4,
      script: 'migrate:ml-precos-ghost-keys',
      guarda: leitura(
        'guarda',
        'migrate:ml-precos-ghost-keys (dry-run: só caminhos de lista)',
        mig('migrate:ml-precos-ghost-keys'),
        4,
        avaliarGhostKeysGuarda,
      ),
    }),
    migracao({
      id: 'pedido-pagamento-micros',
      titulo: 'Pagamentos de pedido em µs',
      referencia: '#1208',
      aplicarMin: 38,
      script: 'migrate:pedido-pagamento-micros',
      dependeDe: ['censo-pagamento-micros'],
    }),

    /* ---------------------------- int_frete + tokens ---------------------------- */
    {
      id: 'int-frete-ml',
      fase: 'noite',
      titulo: 'int_frete ⇆ contas Mercado Livre',
      referencia: '#1208',
      estimativaMin: 3,
      subs: [
        leitura(
          'guarda',
          'backfill:int-frete (dry-run)',
          ml('backfill:int-frete'),
          1,
          avaliarIntFreteMl('guarda'),
        ),
        leitura(
          'aplicar',
          'backfill:int-frete --apply',
          ml('backfill:int-frete', ['--apply']),
          1,
          avaliarIntFreteMl('aplicar'),
        ),
        leitura(
          'conferir',
          'backfill:int-frete (dry-run)',
          ml('backfill:int-frete'),
          1,
          avaliarIntFreteMl('conferir'),
        ),
      ],
    },
    ...(['shopee', 'li', 'amazon'] as const).map((canal) =>
      migracao({
        id: `int-frete-${canal}`,
        titulo: `int_frete ⇆ contas ${canal}`,
        referencia: '#1208',
        aplicarMin: 1,
        script: `migrate:${canal}-int-frete`,
        recusas: [/STOP — --apply recusado/],
      }),
    ),
    migracao({
      id: 'li-token-legado',
      titulo: 'Token legado da Loja Integrada',
      referencia: '#1208',
      aplicarMin: 1,
      script: 'migrate:li-token-legado',
    }),
    migracao({
      id: 'amazon-tokenoaut-legado',
      titulo: 'tokenoaut legado da Amazon',
      referencia: '#1208',
      aplicarMin: 1,
      script: 'migrate:amazon-tokenoaut-legado',
    }),

    /* ------------------------------ WhatsApp ------------------------------ */
    {
      id: 'whatsapp',
      fase: 'noite',
      titulo: 'WhatsApp: contato → cliente (inventário, cópia, verificação)',
      referencia: '#2349 · #2357',
      estimativaMin: 50,
      dependeDe: ['telefone-e164'],
      naoRefazerAntesDe: 'aplicar',
      subs: [
        leitura(
          'inventario',
          'whatsapp-contato-cliente (inventário + manifesto)',
          mig(
            'migrate:whatsapp-contato-cliente',
            [
              '--excluir-sem-cliente',
              String(config.whatsappExcluirSemCliente),
              ...(config.entradas.whatsappDecisoes === null
                ? []
                : ['--decisions', config.entradas.whatsappDecisoes]),
            ],
            whatsappEnv,
          ),
          10,
          avaliarWhatsappInventario,
        ),
        {
          tipo: 'comando',
          id: 'aplicar',
          rotulo: 'whatsapp-contato-cliente --manifest --apply --writers-stopped --finalize',
          comando: (ctx) =>
            mig(
              'migrate:whatsapp-contato-cliente',
              ['--manifest', manifestoDe(ctx), '--apply', '--writers-stopped', '--finalize'],
              whatsappEnv,
            ),
          avaliar: avaliarSucesso('copiado e finalizado'),
          limiteMin: 180,
        },
        {
          tipo: 'comando',
          id: 'verificar',
          rotulo: 'whatsapp-contato-cliente --manifest --verify --finalize',
          comando: (ctx) =>
            mig(
              'migrate:whatsapp-contato-cliente',
              ['--manifest', manifestoDe(ctx), '--verify', '--finalize'],
              whatsappEnv,
            ),
          avaliar: avaliarWhatsappVerificacao,
          limiteMin: 60,
        },
      ],
    },

    migracao({
      id: 'cliente-busca',
      titulo: 'Campos de busca dos clientes (nome e telefone)',
      referencia: '#2373',
      aplicarMin: 15,
      conferirMin: 5,
      script: 'migrate:cliente-busca',
      // The fields derive from the client's final `nome` and `telefone`.
      // telefone-e164 rewrites the phone, and WhatsApp decisions may replace
      // the main phone or create clients, so it runs after both.
      dependeDe: ['telefone-e164', ...aposWhatsapp],
    }),

    /* --------------------------- Storage + URLs --------------------------- */
    {
      id: 'sts-aguardar',
      fase: 'noite',
      titulo: 'Aguardar a passada final do Storage',
      referencia: 'guia §7',
      estimativaMin: 1,
      dependeDe: ['sts-iniciar'],
      ...(semSts !== undefined ? { pularPorque: semSts } : {}),
      subs: sts === null ? [] : [sts.esperar],
    },
    migracao({
      id: 'arquivo-url-bucket',
      titulo: 'URLs de arquivos → bucket novo',
      referencia: '#1208',
      aplicarMin: 30,
      script: 'migrate:arquivo-url-bucket',
      args: ['--bucket', config.novo.bucketStorage],
      revisar: ['nao-storage', 'objeto-ausente'],
      ...(sts === null ? {} : { dependeDe: ['sts-aguardar'] }),
    }),

    /* ------------------------- outerRef, last writes ------------------------- */
    migracao({
      id: 'grupo-variacoes-uid',
      titulo: 'grupoDeVariacoesUid: caminhos legados',
      referencia: '#2360 · #2363',
      aplicarMin: 3,
      script: 'migrate:grupo-variacoes-uid',
      revisar: ['nao-texto', 'sem-id', 'outra-colecao', 'subcolecao'],
    }),
    migracao({
      id: 'variacoes-uid-repetidas',
      titulo: 'variacoesUid repetidas',
      referencia: '#2360',
      aplicarMin: 3,
      script: 'migrate:variacoes-uid-repetidas',
      revisar: ['repeticao-divergente', 'variante-em-dois-grupos'],
    }),
    migracao({
      id: 'outer-ref-formato',
      titulo: 'Um formato de outerRef (última escrita da Phase 2b)',
      referencia: '#2307 · #2309',
      aplicarMin: 10,
      script: 'migrate:outer-ref-formato',
      dependeDe: aposWhatsapp,
      depois: [leitura('auditar', 'audit:outer-ref (deve dar zero)', mig('audit:outer-ref'), 3)],
    }),

    /* ------------------ moved from "after the functions deploy" ------------------ */
    migracao({
      id: 'ml-integracoes-com-produto',
      titulo: 'Âncora integracoesComProduto (Mercado Livre)',
      referencia: '#1208 Phase 3',
      aplicarMin: 4,
      script: 'migrate:ml-integracoes-com-produto',
      revisar: ['link-pai-ausente'],
    }),
    censoAncora('shopee'),
    censoAncora('li'),
    {
      ...censoAncora('amazon'),
      ...(config.censoAmazon ? {} : { pularPorque: 'censoAmazon: false (W11 em aberto)' }),
    },
    migracao({
      id: 'kit-dimensoes',
      titulo: 'Peso/caixa dos kits',
      referencia: '#2358',
      aplicarMin: 30,
      script: 'migrate:kit-dimensoes',
      revisar: ['sem-caixa-derivavel', 'kit-sem-componentes', 'componentes-nao-carregados'],
    }),
    migracao({
      id: 'ml-lastmarketplaceupdate',
      titulo: 'lastMarketplaceUpdate dos pedidos ML',
      referencia: '#1208 Phase 3',
      aplicarMin: 36,
      script: 'migrate:ml-lastmarketplaceupdate',
    }),
    auditoria(
      'checar-deposito-source',
      'check:deposito-source --delta',
      '#1208 Phase 3',
      ml('check:deposito-source', ['--delta']),
      5,
    ),
    auditoria(
      'auditoria-frete-modalidade',
      'Auditoria: modalidade de frete',
      '#1208',
      mig('audit:frete-modalidade'),
      4,
    ),
    auditoria(
      'auditoria-integracao-modalidade-frete',
      'Auditoria: modalidade de frete das integrações',
      '#1208',
      mig('audit:integracao-modalidade-frete'),
      4,
    ),

    /* ================================ morning ================================ */
    {
      id: 'funcoes-implantadas',
      fase: 'manha',
      titulo: 'As Cloud Functions estão no projeto novo?',
      referencia: 'ADR 0013 Phase 3',
      estimativaMin: 1,
      critico: true,
      subs: [
        leitura(
          'listar',
          'gcloud functions list',
          {
            programa: 'gcloud',
            cwd: 'repo',
            args: [
              'functions',
              'list',
              `--project=${P}`,
              `--account=${config.novo.conta}`,
              '--format=json(name)',
            ],
          },
          2,
          avaliarFuncoesImplantadas,
        ),
      ],
    },
    {
      id: 'reconferir-ml-integracoes',
      fase: 'manha',
      titulo: 'Reconferir a âncora Mercado Livre (deve continuar 0)',
      referencia: '#1208 Phase 3',
      estimativaMin: 3,
      dependeDe: ['ml-integracoes-com-produto'],
      subs: [
        leitura(
          'conferir',
          'migrate:ml-integracoes-com-produto (dry-run)',
          mig('migrate:ml-integracoes-com-produto'),
          3,
          avaliarConvergencia({ revisar: ['link-pai-ausente'] }),
        ),
      ],
    },
    censoAncora('shopee', 'manha'),
    censoAncora('li', 'manha'),
    {
      ...censoAncora('amazon', 'manha'),
      ...(config.censoAmazon ? {} : { pularPorque: 'censoAmazon: false (W11 em aberto)' }),
    },
    {
      id: 'auditoria-ml-pedido-pago-manha',
      fase: 'manha',
      titulo: 'Auditoria ML pedidos pagos (compara com a noite)',
      referencia: '#791',
      estimativaMin: 4,
      subs: [
        leitura(
          'ler',
          'audit:ml-pedido-pago',
          mig('audit:ml-pedido-pago'),
          4,
          avaliarPedidoPagoComparado,
        ),
      ],
    },
    migracao({
      id: 'claims-remint-manha',
      fase: 'manha',
      titulo: 'Re-mint das claims (depois da concessão de cargos #1234)',
      referencia: '#1234 · #2282',
      aplicarMin: 3,
      script: 'migrate:claims-remint',
      dependeDe: ['claims-remint'],
      revisar: ['usuario-invalido', 'claims-recusadas'],
    }),

    /* ============================= after go-live ============================= */
    migracao({
      id: 'historico-preco-custo-legado',
      fase: 'depois',
      titulo: 'Converter o histórico legado de preço/custo',
      referencia: '#649 · #2292 · #2293 (Phase 4)',
      aplicarMin: 10,
      script: 'migrate:historico-preco-custo-legado',
      depois: [
        leitura(
          'censo-purga',
          'historico-preco-custo-legado --target purgar --report-only',
          mig('migrate:historico-preco-custo-legado', ['--target', 'purgar', '--report-only']),
          5,
        ),
      ],
    }),
    migracao({
      id: 'purgar-historico-preco-custo',
      fase: 'depois',
      titulo: 'Purgar o histórico legado já convertido',
      referencia: '#2293 (Phase 4)',
      aplicarMin: 10,
      script: 'migrate:historico-preco-custo-legado',
      args: ['--target', 'purgar'],
      dependeDe: ['historico-preco-custo-legado'],
      ...(config.purgarHistoricoLegado ? {} : { pularPorque: 'purgarHistoricoLegado: false' }),
    }),
    migracao({
      id: 'token-historico-legado',
      fase: 'depois',
      titulo: 'Podar o histórico de tokens',
      referencia: '#2248 · #2287',
      aplicarMin: 3,
      script: 'migrate:token-historico-legado',
      ...(config.podarTokenHistorico ? {} : { pularPorque: 'podarTokenHistorico: false' }),
    }),
  ];

  // A misspelt id would silently do nothing — and a step meant to be skipped
  // would then RUN. Refuse the config instead.
  const problemas = [
    ...config.pular
      .filter((id) => !passos.some((p) => p.id === id))
      .map((id) => `pular: não há passo "${id}"`),
    ...config.pularConferencia
      .filter((id) => !comConferencia.has(id))
      .map((id) => `pularConferencia: "${id}" não é um passo com aplicar → conferir`),
  ];
  if (problemas.length > 0) throw new ConfigInvalidaError(problemas);

  return passos.map((passo) =>
    config.pular.includes(passo.id) && passo.pularPorque === undefined
      ? { ...passo, pularPorque: 'listado em config.pular' }
      : passo,
  );
}

function manifestoDe(ctx: Contexto): string {
  const manifesto = ctx.variaveis[VAR_WHATSAPP_MANIFESTO];
  if (manifesto === undefined || manifesto === '') {
    throw new FalhaDoPassoError(
      'sem manifesto do WhatsApp no estado — o inventário não terminou ok',
    );
  }
  return manifesto;
}

export function passosDaFase(passos: readonly Passo[], fase: Fase): Passo[] {
  return passos.filter((p) => p.fase === fase);
}
