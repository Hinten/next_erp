import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { URL_BASE_LI } from '@delfrance/integrations-loja-integrada';
import { z } from 'zod';

import {
  type ExemploEspecificacaoLi,
  PII_FALSA,
  exemplosDaEspecificacao,
  gerarCnpj,
  gerarCpf,
} from '../testing/especificacaoPii';
import { serializarValorLi } from './log';
import {
  CHAVES_FALSAS_CATALOGO_LI,
  CHAVES_NEGADAS_LI,
  CHAVES_TEXTO_ERRO_LI,
  FALSO_LI,
  LIMITE_ANALISE_BYTES,
  ORIGEM_LI,
  PLACEHOLDERS_FIXTURE_LI,
  PREFIXOS_FALSOS_CATALOGO_LI,
  PREFIXOS_NEGADOS_LI,
  PROFUNDIDADE_MAXIMA_PERCURSO,
  REDIGIDO,
  SUBARVORES_NEGADAS_LI,
  TABELAS_LI,
  type TabelaRedacaoLi,
  bytesUtf8,
  classificarCaminho,
  corpoDeRestauracaoLi,
  corpoDeRestauracaoProdutoLi,
  cortarUtf8,
  fimDeTrechoDaCamadaDeDigitosLi,
  mascararTexto,
  mascararTokensDeUrlLi,
  passaPredicadoLi,
  profundidadeJson,
  recursoDoCaminho,
  redigirCaminhoEQuery,
  redigirCorpo,
  regrasDaFolhaLi,
  tabelaDoCaminho,
  textoDoCaminho,
} from './redacao';

/* -------------------------------------------------------------------------- */
/*                                  Helpers                                   */
/* -------------------------------------------------------------------------- */

/** Generated at run time: valid check digits, never committed (`especificacaoPii.ts`). */
const CPF = gerarCpf('123456789');
const CPF_INVALIDO = `${CPF.slice(0, 10)}${String((Number(CPF[10]) + 1) % 10)}`;
const CNPJ = gerarCnpj('112223330001');
const CNPJ_LETRA = gerarCnpj('12ABC34501DE');
const CNPJ_LETRA_INVALIDO = `${CNPJ_LETRA.slice(0, 13)}${String((Number(CNPJ_LETRA[13]) + 1) % 10)}`;
const PII = { cpf: CPF };

function log(caminho: string, status: number | null, corpo: string | null) {
  return redigirCorpo({ caminho, status, corpo }, 'log');
}

/** The `log` excerpt of a JSON body, parsed back (the walk emits JSON). */
function logJson(caminho: string, status: number, corpo: unknown): unknown {
  const r = log(caminho, status, JSON.stringify(corpo));
  expect(r.forma).toBe('json');
  return JSON.parse(r.trecho ?? 'null') as unknown;
}

function fixture(caminho: string, status: number | null, corpo: string | null) {
  return redigirCorpo({ caminho, status, corpo }, 'fixture');
}

/** The `fixture` body of a JSON body; fails the test on a refusal. */
function fixtureJson(caminho: string, status: number, corpo: unknown): unknown {
  const r = fixture(caminho, status, JSON.stringify(corpo));
  if (!r.ok) throw new Error(`fixture refused: ${r.motivo}`);
  return r.corpo;
}

/** The value at a dotted path (`itens.0.sku`). */
function em(v: unknown, caminho: string): unknown {
  let atual = v;
  for (const k of caminho.split('.')) {
    if (atual === null || typeof atual !== 'object') return undefined;
    atual = Object.entries(atual).find(([chave]) => chave === k)?.[1];
  }
  return atual;
}

/** Every primitive replaced by its JSON type, keys and lengths kept. */
function forma(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(forma);
  if (v !== null && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, f]) => [k, forma(f)]));
  }
  return v === null ? 'null' : typeof v;
}

/* -------------------------------------------------------------------------- */
/*                       The committed leaf inventory                          */
/* -------------------------------------------------------------------------- */

const inventarioSchema = z.object({
  gerador: z.literal('li-doc.mjs folhas'),
  especificacao: z.object({
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    ultimaModificacao: z.string().min(1),
  }),
  operacoes: z.array(
    z.object({
      // A PUT's leaves are those of its 2xx ECHO, walked by the same tables.
      metodo: z.enum(['GET', 'PUT']),
      caminho: z.string().startsWith('/v1/'),
      folhas: z.array(
        z.tuple([
          z.string(),
          z.array(z.enum(['string', 'integer', 'number', 'boolean', 'null', 'array', 'object'])),
          z.array(z.enum(['schema', 'exemplo'])),
        ]),
      ),
    }),
  ),
});

const INVENTARIO = inventarioSchema.parse(
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL('../testing/especificacaoFolhas.json', import.meta.url)),
      'utf8',
    ),
  ),
);

const PRIMITIVOS = new Set(['string', 'integer', 'number', 'boolean', 'null']);

/** A concrete request path for a documented one: `{x_id}` → `1`, `/v1/{produto_preco}` → its name. */
function concreto(caminhoDoc: string): string {
  return caminhoDoc.replace('{produto_preco}', 'produto_preco').replace(/\{[a-z_]+\}/g, '1');
}

const OPERACOES_DO_PLANO = [
  'GET /v1/pedido/{pedido_id}',
  'GET /v1/pedido/search',
  'GET /v1/situacao_historico/search',
  'GET /v1/situacao',
  'GET /v1/pagamento',
  'GET /v1/pagamento/{pagamento_id}',
  'GET /v1/envio',
  'GET /v1/envio/{envio_id}',
  'GET /v1/produto/{produto_id}',
  'GET /v1/produto_estoque/{produto_id}',
  'GET /v1/produto_preco/{produto_id}',
  // The status write-back's two writes (master plan step 7): their ECHOES.
  'PUT /v1/pedido_envio/{pedido_envio_id}',
  'PUT /v1/situacao/pedido/{pedido_id}',
];

describe('spec coverage — against the committed leaf inventory', () => {
  const ops = INVENTARIO.operacoes;

  it('reads the inventory (anti-vacuity): every planned operation, hundreds of leaves', () => {
    const nomes = ops.map((o) => `${o.metodo} ${o.caminho}`);
    expect(nomes).toEqual(expect.arrayContaining(OPERACOES_DO_PLANO));
    expect(ops.flatMap((o) => o.folhas).length).toBeGreaterThan(400);
  });

  it('the two write echoes are walked by their own estrutural tables, and each has leaves', () => {
    const tabelaDe = (metodo: string, caminho: string) => {
      const op = ops.find((o) => o.metodo === metodo && o.caminho === caminho);
      expect(op?.folhas.length ?? 0, caminho).toBeGreaterThan(0);
      return tabelaDoCaminho(concreto(caminho));
    };
    expect(tabelaDe('PUT', '/v1/pedido_envio/{pedido_envio_id}')).toBe(TABELAS_LI.pedidoEnvio);
    expect(tabelaDe('PUT', '/v1/situacao/pedido/{pedido_id}')).toBe(TABELAS_LI.situacaoPedido);
    expect(classificarCaminho(concreto('/v1/pedido_envio/{pedido_envio_id}'))).toBe('estrutural');
    expect(classificarCaminho(concreto('/v1/situacao/pedido/{pedido_id}'))).toBe('estrutural');
  });

  it('every terminal leaf is classified EXACTLY once: allowed, denied or redacted on purpose', () => {
    const problemas: string[] = [];
    for (const op of ops) {
      const caminhos = op.folhas.map(([c]) => c);
      for (const [folha] of op.folhas) {
        if (caminhos.some((c) => c.startsWith(`${folha}.`))) continue; // a container
        const regras = regrasDaFolhaLi(concreto(op.caminho), folha);
        if (regras.length !== 1) {
          problemas.push(`${op.caminho} ${folha}: ${regras.map((r) => r.tipo).join('+') || '∅'}`);
        }
      }
    }
    expect(problemas).toEqual([]);
  });

  const MANUTENCAO: readonly TabelaRedacaoLi[] = [
    TABELAS_LI.situacao,
    TABELAS_LI.envio,
    TABELAS_LI.pagamento,
    TABELAS_LI.produto,
    TABELAS_LI.produtoImagem,
    TABELAS_LI.produtoEstoque,
    TABELAS_LI.produtoPreco,
    TABELAS_LI.categoria,
    TABELAS_LI.marca,
    TABELAS_LI.grade,
  ];

  /**
   * Keep-list entries of these tables allow-listed on purpose although the public
   * document does not show them, by `<table> <entry>`. Each needs its reason; any
   * other entry that resolves to no leaf is stale or mistyped.
   */
  const FORA_DA_ESPECIFICACAO_CATALOGO: Readonly<Record<string, string>> = {
    'produto-preco not_found.*':
      "a set/ answer's ids it did not return: measured by the owner's read-only price " +
      'capture, absent from the document; kept at the root only, to be pseudonymized',
  };

  /**
   * Each table's keep-list entries that resolve to no primitive leaf of the operations
   * it walks (found by the table's NAME, so an edited copy reads its original's), minus
   * the named exceptions; which exceptions were used; and the tables with no leaf at all.
   */
  function entradasSemFolha(
    tabelas: readonly TabelaRedacaoLi[],
    foraDaEspecificacao: Readonly<Record<string, string>>,
  ): { naoResolvidas: string[]; usadas: string[]; semFolhas: string[] } {
    const naoResolvidas: string[] = [];
    const usadas = new Set<string>();
    const semFolhas: string[] = [];
    for (const t of tabelas) {
      const folhas = ops
        .filter((o) => tabelaDoCaminho(concreto(o.caminho))?.nome === t.nome)
        .flatMap((o) => o.folhas)
        .filter(([, tipos]) => tipos.some((tipo) => PRIMITIVOS.has(tipo)))
        .map(([c]) => c);
      if (folhas.length === 0) semFolhas.push(t.nome);
      for (const entrada of t.permitidas.keys()) {
        const relativa = entrada.startsWith('objects.*.') ? entrada.slice(10) : entrada;
        if (folhas.includes(relativa) || folhas.includes(`objects.*.${relativa}`)) continue;
        const nome = `${t.nome} ${entrada}`;
        if (Object.hasOwn(foraDaEspecificacao, nome)) usadas.add(nome);
        else naoResolvidas.push(nome);
      }
    }
    return { naoResolvidas, usadas: [...usadas].sort(), semFolhas };
  }

  // "Has a predicate" is the compiler's half: every table row is typed
  // `[path, NomePredicadoLi]`, and the predicate map is a total `Record` over
  // that union. What only a test can check is that the PATH exists.
  it('every keep-list entry resolves to a primitive leaf (schema or example), or is named as off-spec', () => {
    const { naoResolvidas, usadas, semFolhas } = entradasSemFolha(
      MANUTENCAO,
      FORA_DA_ESPECIFICACAO_CATALOGO,
    );
    expect(semFolhas).toEqual([]);
    expect(naoResolvidas).toEqual([]);
    // A named exception no table uses any more is stale too.
    expect(usadas).toEqual(Object.keys(FORA_DA_ESPECIFICACAO_CATALOGO).sort());
  });

  it('NEAR-MISS: an off-spec entry is admitted only by its exact name — not under objects.*, not another key', () => {
    const preco = TABELAS_LI.produtoPreco;
    const comMais = (...entradas: string[]): TabelaRedacaoLi => ({
      ...preco,
      permitidas: new Map([...preco.permitidas, ...entradas.map((e) => [e, 'inteiro'] as const)]),
    });
    expect(
      entradasSemFolha([comMais('objects.*.not_found.*', 'nao_documentado')], {
        ...FORA_DA_ESPECIFICACAO_CATALOGO,
      }),
    ).toEqual({
      naoResolvidas: ['produto-preco objects.*.not_found.*', 'produto-preco nao_documentado'],
      usadas: ['produto-preco not_found.*'],
      semFolhas: [],
    });
    // Without its named exception, the measured entry itself is reported.
    expect(entradasSemFolha([preco], {}).naoResolvidas).toEqual(['produto-preco not_found.*']);
  });

  /**
   * Allow-listed on purpose although the public document does not show them.
   * Each one needs its reason here; anything else that resolves to no leaf is a
   * stale or mistyped entry.
   */
  const FORA_DA_ESPECIFICACAO: Readonly<Record<string, string>> = {
    // The document shows `forma_envio.code`; `codigo` is the key the /v1/envio
    // resource itself uses (plan §3.5 lists both).
    'envios.*.forma_envio.codigo': 'the /v1/envio key, kept beside the documented `code`',
  };

  it('every estrutural allow-list entry resolves to a primitive leaf of its operation, or is named as off-spec', () => {
    /** The table, its own operation, and the operations whose leaves it reads (with a prefix). */
    const casos: readonly [TabelaRedacaoLi, readonly (readonly [string, string])[]][] = [
      [TABELAS_LI.pedido, [['/v1/pedido/{pedido_id}', '']]],
      // Plan §3.5: a search page's objects are read with the detail's paths.
      [
        TABELAS_LI.pedidoBusca,
        [
          ['/v1/pedido/search', ''],
          ['/v1/pedido/{pedido_id}', 'objects.*.'],
        ],
      ],
      [TABELAS_LI.historico, [['/v1/situacao_historico/search', '']]],
      [TABELAS_LI.situacaoPedido, [['/v1/situacao/pedido/{pedido_id}', '']]],
    ];
    const naoResolvidas: string[] = [];
    const usadas = new Set<string>();
    for (const [t, fontes] of casos) {
      const folhas = new Set<string>();
      for (const [caminhoDoc, prefixo] of fontes) {
        const op = ops.find((o) => o.caminho === caminhoDoc);
        expect(op, caminhoDoc).toBeDefined();
        for (const [c, tipos] of op?.folhas ?? []) {
          if (tipos.some((tipo) => PRIMITIVOS.has(tipo))) folhas.add(`${prefixo}${c}`);
        }
      }
      expect(tabelaDoCaminho(concreto(fontes[0]?.[0] ?? '')), t.nome).toBe(t);
      for (const entrada of t.permitidas.keys()) {
        if (folhas.has(entrada)) continue;
        const relativa = entrada.startsWith('objects.*.') ? entrada.slice(10) : entrada;
        if (Object.hasOwn(FORA_DA_ESPECIFICACAO, relativa)) {
          usadas.add(relativa);
          continue;
        }
        naoResolvidas.push(`${t.nome} ${entrada}`);
      }
    }
    expect(naoResolvidas).toEqual([]);
    // A named exception no table uses any more is stale too.
    expect([...usadas].sort()).toEqual(Object.keys(FORA_DA_ESPECIFICACAO).sort());
  });

  it('every valor*, preco* and quantidade* leaf of an estrutural operation is allow-listed', () => {
    const fora: string[] = [];
    let vistos = 0;
    for (const op of ops) {
      const caminho = concreto(op.caminho);
      if (classificarCaminho(caminho) !== 'estrutural') continue;
      for (const [folha] of op.folhas) {
        const ultima = folha.split('.').pop() ?? '';
        if (!/^(valor|preco|quantidade)/.test(ultima)) continue;
        vistos += 1;
        if (tabelaDoCaminho(caminho)?.permitidas.get(folha) === undefined) {
          fora.push(`${op.caminho} ${folha}`);
        }
      }
    }
    expect(vistos).toBeGreaterThan(15);
    expect(fora).toEqual([]);
  });

  it('no always-denied key sits on an allow-listed path of an estrutural table', () => {
    const negada = (k: string) =>
      SUBARVORES_NEGADAS_LI.has(k) ||
      CHAVES_NEGADAS_LI.has(k) ||
      PREFIXOS_NEGADOS_LI.some((p) => k.startsWith(p));
    const estruturais = [
      TABELAS_LI.pedido,
      TABELAS_LI.pedidoBusca,
      TABELAS_LI.historico,
      TABELAS_LI.situacaoPedido,
      TABELAS_LI.pedidoEnvio,
      TABELAS_LI.generica,
    ];
    const conflitos = estruturais.flatMap((t) =>
      [...t.permitidas.keys()].filter((p) => p.split('.').some(negada)),
    );
    expect(conflitos).toEqual([]);
  });

  it("every transcribed example's leaves are leaves of the inventory", () => {
    const folhasDe = (v: unknown, caminho: string, saida: string[]) => {
      const juntar = (k: string) => (caminho === '' ? k : `${caminho}.${k}`);
      if (Array.isArray(v)) {
        if (v.length === 0) saida.push(caminho);
        for (const item of v) folhasDe(item, juntar('*'), saida);
      } else if (v !== null && typeof v === 'object') {
        for (const [k, f] of Object.entries(v)) folhasDe(f, juntar(k), saida);
      } else saida.push(caminho);
      return saida;
    };
    const fora: string[] = [];
    for (const ex of exemplosDaEspecificacao(PII)) {
      const op = ops.find((o) => `${o.metodo} ${o.caminho}` === ex.operacao);
      expect(op, ex.operacao).toBeDefined();
      const doInventario = new Set(op?.folhas.map(([c]) => c));
      for (const f of folhasDe(ex.corpo, '', [])) {
        if (!doInventario.has(f)) fora.push(`${ex.operacao} ${f}`);
      }
    }
    expect(fora).toEqual([]);
  });

  it('the security lists are exactly these (a change is a reviewed edit of this test)', () => {
    expect([...SUBARVORES_NEGADAS_LI].sort()).toEqual(['cliente', 'endereco_entrega', 'enderecos']);
    expect([...CHAVES_NEGADAS_LI].sort()).toEqual(
      [
        'access_key',
        'authorization_code',
        'bairro',
        'banco',
        'bandeira',
        'cidade',
        'cliente_obs',
        'cnpj',
        'codigo_retorno_gateway',
        'complemento',
        'cpf',
        'cupom_desconto',
        'data_nascimento',
        'destinatario',
        'email',
        'identificador_id',
        'ie',
        'mensagem_gateway',
        'nome',
        'notifyUrl',
        'obs',
        'observacao',
        'razao_social',
        'referencia',
        'rg',
        'sexo',
        'token',
        'transacao_id',
        'utm_campaign',
      ].sort(),
    );
    expect([...PREFIXOS_NEGADOS_LI].sort()).toEqual([
      'alterado_por',
      'celular',
      'cep',
      'endereco',
      'telefone',
      'url',
    ]);
    expect([...CHAVES_FALSAS_CATALOGO_LI].sort()).toEqual(
      [
        'apelido',
        'caminho',
        'custo',
        'grande',
        'gtin',
        'icone',
        'id_anymarket',
        'id_externo',
        'imagem',
        'imagem_variacao',
        'media',
        'mpn',
        'nome',
        'nome_visivel',
        'pequena',
        'preco_custo',
        'tags',
      ].sort(),
    );
    expect([...PREFIXOS_FALSOS_CATALOGO_LI].sort()).toEqual(['descricao', 'seo', 'url']);
    expect([...CHAVES_TEXTO_ERRO_LI].sort()).toEqual(
      ['campo', 'code', 'codigo', 'erro', 'error', 'tipo'].sort(),
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                        The public document's examples                       */
/* -------------------------------------------------------------------------- */

const exemplos = new Map<string, ExemploEspecificacaoLi>(
  exemplosDaEspecificacao(PII).map((e) => [e.operacao, e]),
);
function exemplo(operacao: string): ExemploEspecificacaoLi {
  const e = exemplos.get(operacao);
  if (e === undefined) throw new Error(`no example for ${operacao}`);
  return e;
}

/** Every fake personal value the examples carry, plus the generated CPF. */
const PII_DOS_EXEMPLOS = [...Object.values(PII_FALSA), CPF];

describe('the examples — no personal value survives, and the structure does', () => {
  it.each(exemplosDaEspecificacao(PII).map((e) => [e.operacao, e] as const))(
    '%s: no fake personal value in either profile',
    (_op, ex) => {
      const corpo = JSON.stringify(ex.corpo);
      const noLog = log(ex.caminho, 200, corpo).trecho ?? '';
      const r = fixture(ex.caminho, 200, corpo);
      expect(r.ok).toBe(true);
      const noFixture = JSON.stringify(r.ok ? r.corpo : null);
      for (const pii of PII_DOS_EXEMPLOS) {
        expect(noLog).not.toContain(pii);
        // `00000-000` is also the fixture's own CEP placeholder.
        if (!PLACEHOLDERS_FIXTURE_LI.has(pii)) expect(noFixture).not.toContain(pii);
      }
    },
  );

  it('GET /v1/pedido/{pedido_id} — log', () => {
    const ex = exemplo('GET /v1/pedido/{pedido_id}');
    const saida = logJson(ex.caminho, 200, ex.corpo);
    // Non-vacuity: these allow-listed values come out unchanged.
    for (const [caminho, valor] of [
      ['numero', 165],
      ['valor_total', '32.48'],
      ['data_criacao', '2022-10-31T12:28:05.704751'],
      ['situacao.codigo', 'pedido_cancelado'],
      ['itens.0.sku', 'casaco-azul-tam-m666'],
      ['itens.0.quantidade', '1.00'],
      ['envios.0.forma_envio.code', 'PAC'],
      ['pagamentos.0.forma_pagamento.codigo', 'pagsegurov2'],
      ['pagamentos.0.parcelamento.valor_parcela', 32.48],
    ] as const) {
      expect(em(saida, caminho), caminho).toBe(valor);
    }
    expect(saida).toMatchInlineSnapshot(`
      {
        "cliente": {
          "cnpj": null,
          "cpf": "<redacted>",
          "data_nascimento": null,
          "email": "<redacted>",
          "id": "<redacted>",
          "nome": "<redacted>",
          "razao_social": null,
          "resource_uri": "<redacted>",
          "sexo": "",
          "telefone_celular": "<redacted>",
          "telefone_principal": null,
        },
        "cliente_obs": null,
        "cupom_desconto": null,
        "data_criacao": "2022-10-31T12:28:05.704751",
        "data_expiracao": "2022-11-06T12:28:05.782308",
        "data_modificacao": "2022-10-31T12:28:12.653648",
        "endereco_entrega": {
          "bairro": "<redacted>",
          "cep": "<redacted>",
          "cidade": "<redacted>",
          "cnpj": null,
          "complemento": null,
          "cpf": "<redacted>",
          "endereco": "<redacted>",
          "estado": "<redacted>",
          "id": "<redacted>",
          "ie": "<redacted>",
          "nome": "<redacted>",
          "numero": "<redacted>",
          "pais": "<redacted>",
          "razao_social": null,
          "referencia": null,
          "rg": null,
          "tipo": "<redacted>",
        },
        "envios": [
          {
            "data_criacao": "2022-10-31T12:28:05.722569",
            "data_modificacao": "2022-10-31T12:28:05.722584",
            "forma_envio": {
              "code": "PAC",
              "id": 141909,
              "nome": "<redacted>",
              "tipo": "<redacted>",
            },
            "id": 69291055,
            "objeto": null,
            "prazo": 7,
            "valor": "21.38",
          },
        ],
        "id_anymarket": null,
        "id_externo": null,
        "itens": [
          {
            "altura": 2,
            "disponibilidade": 0,
            "id": 156487061,
            "largura": 12,
            "linha": 1,
            "nome": "<redacted>",
            "pedido": "/api/v1/pedido/165",
            "peso": "0.450",
            "preco_cheio": "12.00",
            "preco_custo": null,
            "preco_promocional": "11.10",
            "preco_subtotal": "11.10",
            "preco_venda": "11.10",
            "produto": {
              "id_externo": 88568855,
              "resource_uri": "<redacted>",
            },
            "produto_pai": "/api/v1/produto/182904918",
            "profundidade": 6,
            "quantidade": "1.00",
            "sku": "casaco-azul-tam-m666",
            "tipo": "atributo_opcao",
          },
        ],
        "numero": 165,
        "pagamentos": [
          {
            "authorization_code": null,
            "banco": null,
            "bandeira": "<redacted>",
            "codigo_retorno_gateway": null,
            "forma_pagamento": {
              "codigo": "pagsegurov2",
              "configuracoes": {
                "ativo": "<redacted>",
                "disponivel": "<redacted>",
              },
              "id": 24,
              "imagem": "<redacted>",
              "nome": "<redacted>",
              "resource_uri": "<redacted>",
            },
            "id": 69291176,
            "identificador_id": null,
            "mensagem_gateway": null,
            "pagamento_tipo": "creditCard",
            "parcelamento": {
              "numero_parcelas": 1,
              "valor_parcela": 32.48,
            },
            "transacao_id": null,
            "valor": "32.48",
            "valor_pago": "32.48",
          },
        ],
        "peso_real": "0.450",
        "resource_uri": "/api/v1/pedido/165",
        "situacao": {
          "aprovado": false,
          "cancelado": true,
          "codigo": "pedido_cancelado",
          "final": true,
          "id": 8,
          "nome": "<redacted>",
          "notificar_comprador": true,
          "padrao": false,
          "resource_uri": "/api/v1/situacao/8",
        },
        "utm_campaign": null,
        "valor_desconto": "0.00",
        "valor_envio": "21.38",
        "valor_subtotal": "11.10",
        "valor_total": "32.48",
      }
    `);
  });

  it('GET /v1/pedido/search — log', () => {
    const ex = exemplo('GET /v1/pedido/search');
    const saida = logJson(ex.caminho, 200, ex.corpo);
    expect(em(saida, 'objects.0.numero')).toBe(164);
    expect(em(saida, 'objects.0.valor_total')).toBe('106.38');
    expect(em(saida, 'meta.total_count')).toBe(2);
    expect(em(saida, 'objects.0.cliente')).toBe(REDIGIDO);
    expect(saida).toMatchInlineSnapshot(`
      {
        "meta": {
          "limit": 15,
          "next": null,
          "offset": 0,
          "previous": null,
          "total_count": 2,
        },
        "objects": [
          {
            "cliente": "<redacted>",
            "data_criacao": "2022-10-31T12:17:51.633657",
            "data_expiracao": "2022-11-06T12:17:51.733114",
            "data_modificacao": "2022-10-31T12:17:58.949670",
            "id_anymarket": null,
            "id_externo": null,
            "numero": 164,
            "peso_real": "0.170",
            "resource_uri": "/api/v1/pedido/164",
            "situacao": {
              "aprovado": false,
              "cancelado": true,
              "codigo": "pedido_cancelado",
              "final": true,
              "id": 8,
              "nome": "<redacted>",
              "notificar_comprador": true,
              "padrao": false,
              "resource_uri": "/api/v1/situacao/8",
            },
            "utm_campaign": null,
            "valor_desconto": "0.00",
            "valor_envio": "21.38",
            "valor_subtotal": "85.00",
            "valor_total": "106.38",
          },
        ],
      }
    `);
  });

  it('GET /v1/situacao_historico/search — log', () => {
    const ex = exemplo('GET /v1/situacao_historico/search');
    const saida = logJson(ex.caminho, 200, ex.corpo);
    expect(em(saida, 'objects.0.situacao_anterior.codigo')).toBe('pedido_efetuado');
    expect(em(saida, 'objects.0.data')).toBe('2022-10-31T12:28:12.673363');
    expect(saida).toMatchInlineSnapshot(`
      {
        "meta": {
          "limit": 20,
          "next": null,
          "offset": 0,
          "previous": null,
          "total_count": 2,
        },
        "objects": [
          {
            "alterado_por": "<redacted>",
            "alterado_por_nome": "<redacted>",
            "data": "2022-10-31T12:28:12.673363",
            "id": 207232816,
            "numero": 165,
            "obs": null,
            "resource_uri": "/api/v1/situacao_historico/207232816",
            "situacao": {
              "aprovado": false,
              "cancelado": true,
              "codigo": "pedido_cancelado",
              "final": true,
              "id": 8,
              "nome": "<redacted>",
              "notificar_comprador": true,
              "padrao": false,
              "resource_uri": "/api/v1/situacao/8",
            },
            "situacao_anterior": {
              "aprovado": false,
              "cancelado": false,
              "codigo": "pedido_efetuado",
              "final": false,
              "id": 9,
              "nome": "<redacted>",
              "notificar_comprador": false,
              "padrao": true,
              "resource_uri": "/api/v1/situacao/9",
            },
          },
        ],
      }
    `);
  });

  it.each([
    'GET /v1/situacao',
    'GET /v1/pagamento',
    'GET /v1/pagamento/{pagamento_id}',
    'GET /v1/envio',
    'GET /v1/envio/{envio_id}',
  ])('%s — log keeps codes, flags and labels; drops the image', (op) => {
    const ex = exemplo(op);
    const saida = logJson(ex.caminho, 200, ex.corpo);
    const linha = em(saida, 'objects.0') ?? saida;
    expect(em(linha, 'codigo')).toEqual(expect.any(String));
    expect(em(linha, 'nome')).not.toBe(REDIGIDO);
    expect(em(linha, 'id')).toEqual(expect.any(Number));
    // `/v1/situacao` rows have no image; the others answer null or a URL.
    expect([undefined, null, REDIGIDO]).toContain(em(linha, 'imagem'));
  });

  it('GET /v1/pagamento/{pagamento_id}, GET /v1/envio — log snapshots', () => {
    const saidas = ['GET /v1/pagamento/{pagamento_id}', 'GET /v1/envio'].map((op) =>
      logJson(exemplo(op).caminho, 200, exemplo(op).corpo),
    );
    expect(saidas).toMatchInlineSnapshot(`
      [
        {
          "codigo": "boleto",
          "configuracoes": {
            "ativo": false,
            "disponivel": false,
          },
          "id": 8,
          "imagem": "<redacted>",
          "nome": "Boleto Bancário",
          "resource_uri": "/api/v1/pagamento/8",
        },
        {
          "meta": {
            "limit": 20,
            "next": null,
            "offset": 0,
            "previous": null,
            "total_count": 12,
          },
          "objects": [
            {
              "codigo": "enviali",
              "configuracoes": {
                "ativo": true,
                "disponivel": true,
              },
              "id": 141909,
              "imagem": null,
              "nome": "Enviali",
              "resource_uri": "/api/v1/envio/141909",
              "tipo": "enviali",
            },
            {
              "codigo": "sedex",
              "configuracoes": {
                "ativo": true,
                "disponivel": true,
              },
              "id": 1,
              "imagem": "<redacted>",
              "nome": "SEDEX",
              "resource_uri": "/api/v1/envio/1",
              "tipo": "correios_api",
            },
          ],
        },
      ]
    `);
  });

  it('GET /v1/situacao, GET /v1/pagamento, GET /v1/envio/{envio_id} — log snapshots', () => {
    const saidas = ['GET /v1/situacao', 'GET /v1/pagamento', 'GET /v1/envio/{envio_id}'].map((op) =>
      logJson(exemplo(op).caminho, 200, exemplo(op).corpo),
    );
    expect(saidas).toMatchInlineSnapshot(`
      [
        {
          "meta": {
            "limit": 20,
            "next": null,
            "offset": 0,
            "previous": null,
            "total_count": 15,
          },
          "objects": [
            {
              "aprovado": false,
              "cancelado": false,
              "codigo": "aguardando_pagamento",
              "final": false,
              "id": 2,
              "nome": "Aguardando pagamento",
              "notificar_comprador": true,
              "padrao": false,
              "resource_uri": "/api/v1/situacao/2",
            },
            {
              "aprovado": true,
              "cancelado": false,
              "codigo": "em_producao",
              "final": false,
              "id": 17,
              "nome": "Em produção",
              "notificar_comprador": true,
              "padrao": false,
              "resource_uri": "/api/v1/situacao/17",
            },
          ],
        },
        {
          "meta": {
            "limit": 20,
            "next": "/api/v1/pagamento?limit=20&offset=20",
            "offset": 0,
            "previous": null,
            "total_count": 27,
          },
          "objects": [
            {
              "codigo": "wcboleto",
              "configuracoes": {
                "ativo": false,
                "disponivel": true,
              },
              "id": 30,
              "imagem": "<redacted>",
              "nome": "Boleto Bancário",
              "resource_uri": "/api/v1/pagamento/30",
            },
            {
              "codigo": "deposito",
              "configuracoes": {
                "ativo": false,
                "disponivel": false,
              },
              "id": 7,
              "imagem": "<redacted>",
              "nome": "Depósito Bancário",
              "resource_uri": "/api/v1/pagamento/7",
            },
          ],
        },
        {
          "codigo": "mercadoenvios_normal",
          "configuracoes": {
            "ativo": false,
            "disponivel": false,
          },
          "id": 30133,
          "imagem": null,
          "nome": "MercadoEnvios Normal",
          "resource_uri": "/api/v1/envio/30133",
          "tipo": "mercadoenvios_api",
        },
      ]
    `);
  });

  it.each([
    'GET /v1/produto/{produto_id}',
    'GET /v1/produto_estoque/{produto_id}',
    'GET /v1/produto_preco/{produto_id}',
  ])('%s — the log keeps a catalogue body whole, behind the regex layer', (op) => {
    const ex = exemplo(op);
    const r = log(ex.caminho, 200, JSON.stringify(ex.corpo));
    expect(r.politica).toBe('catalogo');
    expect(r.trecho).toBe(JSON.stringify(ex.corpo));
    expect(r.mascarados).toBe(0);
  });

  it('GET /v1/produto/{produto_id} — fixture keep-list', () => {
    const ex = exemplo('GET /v1/produto/{produto_id}');
    const saida = fixtureJson(ex.caminho, 200, ex.corpo);
    for (const [caminho, valor] of [
      ['id', 238281213],
      ['sku', '16167'],
      ['peso', '0.500'],
      ['preco_cheio', 100],
      ['estoque_situacao_sem_estoque', -1],
      ['imagens.0.imagem_id', 154961348],
      ['imagem_principal.mime', 'image/jpeg'],
      ['marca', '/api/v1/marca/20507618'],
    ] as const) {
      expect(em(saida, caminho), caminho).toBe(valor);
    }
    for (const caminho of ['nome', 'apelido', 'imagens.0.caminho', 'imagens.0.grande', 'seo']) {
      expect(em(saida, caminho), caminho).toBe(FALSO_LI.texto);
    }
    expect(em(saida, 'url')).toBe(FALSO_LI.url);
    expect(saida).toMatchInlineSnapshot(`
      {
        "altura": 15,
        "apelido": "REDACTED",
        "ativo": true,
        "bloqueado": false,
        "categorias": [
          "/api/v1/categoria/23171713",
        ],
        "data_criacao": "2023-10-23T16:06:03.257071",
        "data_modificacao": "2025-03-17T10:27:10.571236",
        "descricao_completa": "",
        "destaque": false,
        "estoque_gerenciado": true,
        "estoque_quantidade": 15,
        "estoque_situacao_em_estoque": 0,
        "estoque_situacao_sem_estoque": -1,
        "grades": [],
        "gtin": "",
        "id": 238281213,
        "id_externo": null,
        "imagem_principal": {
          "caminho": "REDACTED",
          "grande": "REDACTED",
          "icone": "REDACTED",
          "id": 143127013,
          "id_anymarket": null,
          "imagem_id": 154961348,
          "media": "REDACTED",
          "mime": "image/jpeg",
          "pequena": "REDACTED",
          "posicao": "0",
          "principal": true,
          "produto": "/api/v1/produto/238281213",
          "resource_uri": "/api/v1/produto_imagem/143127013",
        },
        "imagens": [
          {
            "caminho": "REDACTED",
            "grande": "REDACTED",
            "icone": "REDACTED",
            "id": 143127013,
            "id_anymarket": null,
            "imagem_id": 154961348,
            "media": "REDACTED",
            "mime": "image/jpeg",
            "pequena": "REDACTED",
            "posicao": "0",
            "principal": true,
            "produto": "/api/v1/produto/238281213",
            "resource_uri": "/api/v1/produto_imagem/143127013",
          },
          {
            "caminho": "REDACTED",
            "grande": "REDACTED",
            "icone": "REDACTED",
            "id": 138518698,
            "id_anymarket": null,
            "imagem_id": 150044515,
            "media": "REDACTED",
            "mime": null,
            "pequena": "REDACTED",
            "posicao": null,
            "principal": false,
            "produto": "/api/v1/produto/238281213",
            "resource_uri": "/api/v1/produto_imagem/138518698",
          },
        ],
        "largura": 15,
        "marca": "/api/v1/marca/20507618",
        "mpn": "",
        "ncm": "",
        "nome": "REDACTED",
        "pai": null,
        "peso": "0.500",
        "preco_cheio": 100,
        "preco_custo": null,
        "preco_promocional": null,
        "preco_sob_consulta": false,
        "profundidade": 15,
        "removido": false,
        "resource_uri": "/api/v1/produto/238281213",
        "seo": "REDACTED",
        "sku": "16167",
        "tags": [],
        "tipo": "normal",
        "url": "https://redacted.invalid/",
        "url_video_youtube": "",
        "usado": false,
        "variacoes": [],
      }
    `);
  });

  it('GET /v1/produto_estoque/{produto_id} and GET /v1/produto_preco/{produto_id} — fixture', () => {
    const estoque = exemplo('GET /v1/produto_estoque/{produto_id}');
    const preco = exemplo('GET /v1/produto_preco/{produto_id}');
    const saidas = [
      fixtureJson(estoque.caminho, 200, estoque.corpo),
      fixtureJson(preco.caminho, 200, preco.corpo),
    ];
    expect(em(saidas[0], 'quantidade_reservada')).toBe(0);
    expect(em(saidas[1], 'promocional')).toBe('22.83');
    expect(em(saidas[1], 'custo')).toBe(FALSO_LI.texto);
    expect(saidas).toMatchInlineSnapshot(`
      [
        {
          "gerenciado": true,
          "id": 109877209,
          "produto": "/api/v1/produto/174389010",
          "quantidade": 10,
          "quantidade_disponivel": 10,
          "quantidade_reservada": 0,
          "resource_uri": "/api/v1/produto_estoque/174389010",
          "situacao_em_estoque": 0,
          "situacao_sem_estoque": -1,
        },
        {
          "cheio": "32.83",
          "custo": "REDACTED",
          "id": 109870055,
          "produto": "/api/v1/produto/174389010",
          "promocional": "22.83",
          "resource_uri": "/api/v1/produto_preco/174389010",
          "sob_consulta": false,
        },
      ]
    `);
  });
});

/* -------------------------------------------------------------------------- */
/*                         Unknown personal data                               */
/* -------------------------------------------------------------------------- */

const CORPO_PII_DESCONHECIDA = {
  numero: 165,
  destinatario: {
    nome: PII_FALSA.nome,
    cpf: CPF,
    endereco: { logradouro: PII_FALSA.logradouro, cep: PII_FALSA.cep },
  },
  obs: `ligar ${PII_FALSA.telefone}`,
  itens: [{ sku: 'sku-1', personalizacao: { endereco: PII_FALSA.logradouro } }],
  [PII_FALSA.email]: 'x',
  campo_novo: PII_FALSA.nome,
};

describe('a body carrying personal data in places no table knows', () => {
  it('log: every value is <redacted>; the denied subtree keeps its keys; the e-mail KEY is masked', () => {
    const saida = logJson('/v1/pedido/165', 200, CORPO_PII_DESCONHECIDA);
    expect(saida).toEqual({
      numero: 165,
      destinatario: {
        nome: REDIGIDO,
        cpf: REDIGIDO,
        endereco: { logradouro: REDIGIDO, cep: REDIGIDO },
      },
      obs: REDIGIDO,
      itens: [{ sku: 'sku-1', personalizacao: { endereco: REDIGIDO } }],
      '<redacted:email>': REDIGIDO,
      campo_novo: REDIGIDO,
    });
  });

  it('fixture: every value is a fake of its type; the e-mail key is renamed', () => {
    const saida = fixtureJson('/v1/pedido/165', 200, CORPO_PII_DESCONHECIDA);
    expect(saida).toEqual({
      numero: 165,
      destinatario: {
        nome: FALSO_LI.texto,
        cpf: FALSO_LI.cpf,
        endereco: { logradouro: FALSO_LI.texto, cep: FALSO_LI.cep },
      },
      obs: FALSO_LI.texto,
      itens: [{ sku: 'sku-1', personalizacao: { endereco: FALSO_LI.texto } }],
      chave_redigida_5: FALSO_LI.texto,
      campo_novo: FALSO_LI.texto,
    });
  });

  it('the same text on a CATALOGUE path is span-masked in the log, counted', () => {
    const r = log('/v1/produto/1', 200, JSON.stringify(CORPO_PII_DESCONHECIDA));
    expect(r.mascarados).toBeGreaterThanOrEqual(4);
    for (const pii of [CPF, PII_FALSA.cep, PII_FALSA.telefone, PII_FALSA.email]) {
      expect(r.trecho).not.toContain(pii);
    }
    expect(r.trecho).toContain('<redacted:cpf>');
    expect(r.trecho).toContain('<redacted:email>');
  });
});

/* -------------------------------------------------------------------------- */
/*                               Error bodies                                  */
/* -------------------------------------------------------------------------- */

describe('error bodies', () => {
  it('a 400 on /v1/pedido/1 echoing a name, an address and CPFs logs none of them', () => {
    const corpo = {
      erro: `cliente ${PII_FALSA.nome} invalido`,
      nome: PII_FALSA.nome,
      endereco: PII_FALSA.logradouro,
      documento: Number(CPF),
      x_doc: CPF,
      codigo: 'campo_invalido',
      pedido: 123456,
    };
    const r = log('/v1/pedido/1', 400, JSON.stringify(corpo));
    for (const pii of [PII_FALSA.nome, PII_FALSA.logradouro, CPF, 'Fulano']) {
      expect(r.trecho).not.toContain(pii);
    }
    expect(JSON.parse(r.trecho ?? '')).toEqual({
      erro: REDIGIDO,
      nome: REDIGIDO,
      endereco: REDIGIDO,
      documento: REDIGIDO,
      x_doc: REDIGIDO,
      // A code WORD is refused too: only 1 to 7 digits survive (review on #1877, round 3).
      codigo: REDIGIDO,
      pedido: 123456,
    });
  });

  it('near-miss: a code-shaped string with a 10-digit run, a punctuated CPF, and a long number are dropped', () => {
    const r = log(
      '/v1/pedido/1',
      422,
      JSON.stringify({
        a: 'ref_1234567890',
        b: `${CPF.slice(0, 3)}.${CPF.slice(3, 6)}.${CPF.slice(6, 9)}-${CPF.slice(9)}`,
        c: 1e7,
        d: 9_999_999,
        e: true,
        f: null,
      }),
    );
    expect(JSON.parse(r.trecho ?? '')).toEqual({
      a: REDIGIDO,
      b: REDIGIDO,
      c: REDIGIDO,
      d: 9_999_999,
      e: true,
      f: null,
    });
  });

  it('near-miss: an 8- or 9-digit run (a bare CEP, a mobile without its area code, a CPF with leading zeros) is dropped; a short code is kept', () => {
    // A valid-check CPF whose first two digits are zeros, written as a NUMBER: 9 digits.
    const cpfComZeros = Number(gerarCpf('001000000'));
    expect(String(cpfComZeros)).toHaveLength(9);
    const corpo = {
      codigo: 'E123',
      code: '123',
      pedido: 1_234_567,
      valor: '12345678',
      contato: '987654321',
      doc: cpfComZeros,
      ref: 'cep_12345678',
    };
    expect(logJson('/v1/pedido/1', 400, corpo)).toEqual({
      codigo: REDIGIDO,
      code: '123',
      pedido: 1_234_567,
      valor: REDIGIDO,
      contato: REDIGIDO,
      doc: REDIGIDO,
      ref: REDIGIDO,
    });
    expect(fixtureJson('/v1/pedido/1', 400, { ...corpo, code: '1234567', n: '1234567' })).toEqual({
      codigo: FALSO_LI.texto,
      pedido: 1_234_567,
      valor: FALSO_LI.texto,
      contato: FALSO_LI.texto,
      doc: 0,
      ref: FALSO_LI.texto,
      code: '1234567',
      // Short digits too survive only under an allow-listed key.
      n: FALSO_LI.texto,
    });
  });

  it('in an error body a denied key is denied in any case, and celular* and cep* by prefix', () => {
    // Strings already need an allow-listed key; the deny list is what still drops
    // a NUMBER or a boolean (and a whole subtree) under a personal key.
    const corpo = {
      CEP: 'abc',
      Nome: 'Fulano',
      cep_destino: 1,
      celular_comercial: true,
      Email: 'y',
    };
    expect(logJson('/v1/pedido/1', 400, corpo)).toEqual({
      CEP: REDIGIDO,
      Nome: REDIGIDO,
      cep_destino: REDIGIDO,
      celular_comercial: REDIGIDO,
      Email: REDIGIDO,
    });
    // Near-miss: a short digit code under an allow-listed key, in any case, survives.
    expect(logJson('/v1/pedido/1', 400, { Codigo: '12' })).toEqual({ Codigo: '12' });
    // Near-miss: a number and a boolean under an ordinary key (the prefix at the
    // END, not the start) survive.
    expect(logJson('/v1/pedido/1', 400, { x_cep: 1, x_celular: true })).toEqual({
      x_cep: 1,
      x_celular: true,
    });
    expect(fixtureJson('/v1/pedido/1', 400, { CPF: '12', Celular: 3 })).toEqual({
      CPF: FALSO_LI.texto,
      Celular: 0,
    });
    expect(fixtureJson('/v1/pedido/1', 400, { codigo: '12' })).toEqual({ codigo: '12' });
  });

  it('a 2xx estrutural body that is not JSON (it could be a cut pedido): no excerpt', () => {
    for (const corpo of [
      `<html>${PII_FALSA.nome}</html>`,
      `{"cliente": {"nome": "${PII_FALSA.nome}"`,
    ]) {
      const r = log('/v1/pedido/1', 200, corpo);
      expect(r).toMatchObject({ politica: 'estrutural', forma: 'texto', trecho: null });
    }
  });

  it('a 2xx configuracao body that is not JSON (a BOM, a cut list): no excerpt — its keep-list exists because the body is not trusted whole', () => {
    for (const corpo of [
      '﻿{"objects":[{"configuracoes":{"token":"SEGREDO-gateway"}}]}',
      '{"objects":[{"configuracoes":{"chave":"SEGREDO-gateway"',
      '<html>SEGREDO-gateway</html>',
    ]) {
      for (const caminho of ['/v1/pagamento/', '/v1/envio/3', '/v1/situacao']) {
        const r = log(caminho, 200, corpo);
        expect(r, caminho).toMatchObject({
          politica: 'configuracao',
          forma: 'texto',
          trecho: null,
        });
        expect(r.bytes).toBe(bytesUtf8(corpo));
      }
    }
    // Near-miss: a 2xx catalogue body that is not JSON keeps its masked text.
    expect(log('/v1/produto/1', 200, `<html>${PII_FALSA.email}</html>`)).toMatchObject({
      politica: 'catalogo',
      forma: 'texto',
      trecho: '<html><redacted:email></html>',
    });
  });

  it('an estrutural non-JSON error body: byte count and form only', () => {
    const r = log('/v1/pedido/1', 500, `<html>${PII_FALSA.nome}</html>`);
    expect(r).toMatchObject({ politica: 'estrutural', forma: 'texto', trecho: null });
    expect(r.bytes).toBeGreaterThan(0);
  });

  it('a 4xx on /webhooks/v1/pedido echoing a secret gets no excerpt, ever', () => {
    const segredo = 'SEGREDO-SENTINELA-webhook';
    for (const status of [200, 400, 401, 500]) {
      const r = log('/webhooks/v1/pedido', status, JSON.stringify({ token: segredo }));
      expect(r).toMatchObject({ politica: 'webhook', trecho: null, forma: 'nao-analisado' });
      expect(JSON.stringify(r)).not.toContain(segredo);
    }
  });

  it('a 401 or 403 keeps NO excerpt on any path: a token echoed in another form never reaches the log', () => {
    // The package scrubs only the token AS SENT. A token may be any visible
    // ASCII, so an echo can be JSON-escaped, HTML-escaped, or partial.
    const token = 'abc"DEF\\ghi&jkl<mno>pqrstu1234567890XYZ';
    const html = token
      .replaceAll('&', '&amp;')
      .replaceAll('"', '&quot;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;');
    const ecos = [
      JSON.stringify({ detalhe: `chave ${token} invalida` }),
      `<html><body>chave ${html} invalida</body></html>`,
      JSON.stringify({ detail: `token ${token.slice(0, 22)} invalido` }),
      JSON.stringify({ chave: 'pqrstu1234567890XYZ' }),
    ];
    for (const caminho of ['/v1/categoria/', '/v1/situacao/', '/v1/pedido/1']) {
      for (const status of [401, 403]) {
        for (const corpo of ecos) {
          const r = log(caminho, status, corpo);
          expect(r, `${caminho} ${String(status)}`).toMatchObject({ trecho: null, mascarados: 0 });
          expect(r.bytes).toBe(bytesUtf8(corpo));
          expect(['json', 'texto']).toContain(r.forma);
        }
      }
    }
  });

  it('near-miss: a catalogue 400 that is TEXT keeps it in the log, masked; a JSON object goes through the error walk', () => {
    const texto = log('/v1/categoria/', 400, `Filtro inválido para ${PII_FALSA.email}`);
    expect(texto).toMatchObject({ politica: 'catalogo', forma: 'texto', mascarados: 1 });
    expect(texto.trecho).toBe('Filtro inválido para <redacted:email>');
    const json = log(
      '/v1/categoria/',
      400,
      JSON.stringify({ detail: `Filtro inválido para ${PII_FALSA.email}`, codigo: '533' }),
    );
    expect(json).toMatchObject({ politica: 'catalogo', forma: 'json', mascarados: 0 });
    expect(json.trecho).toBe('{"detail":"<redacted>","codigo":"533"}');
  });

  it('fixture: a catalogue 400 echoing a product name keeps no string but "codigo": "533"', () => {
    const corpo = {
      codigo: '533',
      mensagem: 'Produto Exemplo Azul já existe',
      nome: 'Produto Exemplo Azul',
      detalhes: [{ campo: 'sku', valor: 'Produto Exemplo Azul' }],
      limite: 100,
    };
    const saida = fixtureJson('/v1/produto/1', 400, corpo);
    expect(saida).toEqual({
      codigo: '533',
      mensagem: FALSO_LI.texto,
      nome: FALSO_LI.texto,
      detalhes: [{ campo: FALSO_LI.texto, valor: FALSO_LI.texto }],
      limite: 100,
    });
    expect(JSON.stringify(saida)).not.toContain('Produto');
  });

  it('fixture: error digits — short kept, long faked', () => {
    expect(fixtureJson('/v1/pedido/1', 400, { pedido: 123456 })).toEqual({ pedido: 123456 });
    expect(fixtureJson('/v1/pedido/1', 400, { x: Number(CPF) })).toEqual({ x: 0 });
    expect(fixtureJson('/v1/pedido/1', 400, { x: CPF })).toEqual({ x: FALSO_LI.texto });
  });

  it('fixture: a non-2xx body that is not JSON (or is empty) keeps no body', () => {
    for (const [caminho, corpo] of [
      ['/v1/categoria/', '<html>401</html>'],
      ['/v1/pedido/1', '<html>400</html>'],
      ['/v1/pedido/1', ''],
    ] as const) {
      const r = fixture(caminho, 400, corpo);
      expect(r).toMatchObject({ ok: true, corpo: null });
    }
  });
});

/* -------------------------------------------------------------------------- */
/*       The error walk: a string survives only under an allow-listed key      */
/* -------------------------------------------------------------------------- */

/** The probe's CPF, punctuated: generated at run time, never committed. */
const CPF_PONTUADO = `${CPF.slice(0, 3)}.${CPF.slice(3, 6)}.${CPF.slice(6, 9)}-${CPF.slice(9)}`;
/** A partial token echo: code-shaped, so a key deny-list plus a shape filter kept it. */
const TOKEN_PARCIAL = 'abcDEF_ghiJKLmno-pqrs';

describe('the error walk keeps a string only under an allow-listed key (review on #1877)', () => {
  it('the probe: a 500 on the pedido search keeps neither the partial token under detalhe nor the name under nomeCliente', () => {
    const corpo = { detalhe: TOKEN_PARCIAL, nomeCliente: 'Joao', cpfx: CPF_PONTUADO };
    const r = log('/v1/pedido/search/', 500, JSON.stringify(corpo));
    expect(r).toMatchObject({ politica: 'estrutural', forma: 'json' });
    expect(r.trecho).toBe(
      '{"detalhe":"<redacted>","nomeCliente":"<redacted>","cpfx":"<redacted>"}',
    );
  });

  it.each([
    'nome_cliente',
    'cliente_nome',
    'sobrenome',
    'Nome',
    'nomeCliente',
    'usuario',
    'login',
    'x',
    'detail',
    'detalhe',
    'mensagem',
    'message',
    'id',
    'title',
    'status',
    'type',
    'field',
    'errors',
    'error_message',
    'codigo_erro',
    'errorCode',
    'xcodigo',
    'tipos',
  ])(
    'near-miss: a name-, username-, token- or code-shaped string under %j is redacted (log) and faked (fixture)',
    (chave) => {
      for (const valor of ['Joao', 'fulano.exemplo', 'fulano_exemplo', TOKEN_PARCIAL, 'E123']) {
        expect(logJson('/v1/pedido/1', 400, { [chave]: valor }), valor).toEqual({
          [chave]: REDIGIDO,
        });
      }
      expect(fixtureJson('/v1/pedido/1', 400, { [chave]: '12' })).toEqual({
        [chave]: FALSO_LI.texto,
      });
    },
  );

  it.each(['codigo', 'code', 'erro', 'error', 'tipo', 'campo', 'Codigo', 'CODE', 'Erro', 'eRRoR'])(
    'keep: short digits under %j survive (log and fixture); a code WORD does not',
    (chave) => {
      expect(logJson('/v1/pedido/1', 400, { [chave]: '533' })).toEqual({ [chave]: '533' });
      expect(fixtureJson('/v1/pedido/1', 400, { [chave]: '533' })).toEqual({ [chave]: '533' });
      for (const valor of ['campo_invalido', 'not-found.E1', 'Unauthorized']) {
        expect(logJson('/v1/pedido/1', 400, { [chave]: valor }), valor).toEqual({
          [chave]: REDIGIDO,
        });
      }
    },
  );

  it('under an allow-listed key anything but 1 to 7 digits is redacted', () => {
    expect(
      logJson('/v1/pedido/1', 422, {
        codigo: 'ref_1234567890',
        code: CPF_PONTUADO,
        erro: 'cliente invalido',
        error: '12345678',
        tipo: CNPJ_LETRA,
        campo: 'x'.repeat(65),
      }),
    ).toEqual({
      codigo: REDIGIDO,
      code: REDIGIDO,
      erro: REDIGIDO,
      error: REDIGIDO,
      tipo: REDIGIDO,
      campo: REDIGIDO,
    });
    expect(
      fixtureJson('/v1/pedido/1', 422, { codigo: 'E123', code: '12345678', erro: '1234567' }),
    ).toEqual({ codigo: FALSO_LI.texto, code: FALSO_LI.texto, erro: '1234567' });
  });

  it('keys, numbers, booleans and null keep their own rules under ANY key; an array inherits its key, an object does not', () => {
    expect(
      logJson('/v1/pedido/1', 400, {
        qualquer: 1_234_567,
        longo: 12_345_678,
        ok: false,
        nada: null,
        codigo: ['533', 'Nome do Cliente'],
        tipo: [['7']],
        detalhes: ['533'],
        error: { code: '1', message: 'texto livre', usuario: 'fulano_exemplo' },
        campo: { nome: '2', x: '2' },
      }),
    ).toEqual({
      qualquer: 1_234_567,
      longo: REDIGIDO,
      ok: false,
      nada: null,
      codigo: ['533', REDIGIDO],
      tipo: [['7']],
      detalhes: [REDIGIDO],
      error: { code: '1', message: REDIGIDO, usuario: REDIGIDO },
      campo: { nome: REDIGIDO, x: REDIGIDO },
    });
  });

  it('a root string has no key: redacted on an estrutural path (log), faked in a fixture; a root number keeps the number rule', () => {
    expect(log('/v1/pedido/1', 409, '"E123"').trecho).toBe('"<redacted>"');
    expect(log('/v1/pedido/1', 409, '533').trecho).toBe('533');
    expect(fixtureJson('/v1/pedido/1', 409, '533')).toBe(FALSO_LI.texto);
    expect(fixtureJson('/v1/pedido/1', 409, 533)).toBe(533);
  });

  it('catalogo and configuracao: a JSON object or array error goes through the same walk, any non-2xx status', () => {
    const corpo = { detalhe: TOKEN_PARCIAL, nomeCliente: 'Joao', codigo: 633 };
    for (const caminho of [
      '/v1/produto/1',
      '/v1/categoria/',
      '/v1/produto_estoque/1',
      '/v1/situacao/',
      '/v1/pagamento/3',
      '/v1/envio/',
    ]) {
      for (const status of [400, 404, 409, 422, 429, 500, 503]) {
        const r = log(caminho, status, JSON.stringify(corpo));
        expect(r.forma, `${caminho} ${String(status)}`).toBe('json');
        expect(JSON.parse(r.trecho ?? ''), `${caminho} ${String(status)}`).toEqual({
          detalhe: REDIGIDO,
          nomeCliente: REDIGIDO,
          codigo: 633,
        });
      }
      const lista = log(caminho, 400, JSON.stringify([{ erro: '533', valor: 'abc' }]));
      expect(JSON.parse(lista.trecho ?? ''), caminho).toEqual([{ erro: '533', valor: REDIGIDO }]);
    }
    // A JSON 429 keeps its code; the message text is the price (`codigoLimite` carries the code anyway).
    expect(
      log(
        '/v1/produto/1',
        429,
        '{"codigo": 633, "mensagem": "Limite de requisições da loja atingido."}',
      ).trecho,
    ).toBe('{"codigo":633,"mensagem":"<redacted>"}');
  });

  it('catalogo and configuracao: an error that is TEXT keeps its masked text — a plain or HTML 429, or a JSON scalar like the spec 409', () => {
    for (const caminho of ['/v1/produto/1/alias', '/v1/situacao/']) {
      for (const corpo of [
        'erro 133. Limite por IP atingido.',
        '<html><body><h1>429 Too Many Requests</h1></body></html>',
        '"Slug already in use."',
      ]) {
        expect(log(caminho, 429, corpo).trecho, `${caminho} ${corpo}`).toBe(corpo);
      }
      const r = log(caminho, 409, `"Filtro para ${PII_FALSA.email}"`);
      expect(r).toMatchObject({ forma: 'json', mascarados: 1 });
      expect(r.trecho).toBe('"Filtro para <redacted:email>"');
    }
    // Near-miss: the same JSON scalar on an estrutural path is redacted.
    expect(log('/v1/pedido/1', 409, '"Slug already in use."').trecho).toBe('"<redacted>"');
  });

  it('fixture: the same allow-list — short digits survive only under an allow-listed key, on every class', () => {
    for (const caminho of ['/v1/pedido/1', '/v1/produto/1', '/v1/situacao/']) {
      const corpo = { codigo: '533', Campo: '7', detalhe: '123', nomeCliente: '1', n: 5 };
      expect(fixtureJson(caminho, 400, corpo), caminho).toEqual({
        codigo: '533',
        Campo: '7',
        detalhe: FALSO_LI.texto,
        nomeCliente: FALSO_LI.texto,
        n: 5,
      });
    }
  });
});

/* -------------------------------------------------------------------------- */
/*   Under an allow-listed key, a credential never survives (#1877, round 2)   */
/* -------------------------------------------------------------------------- */

const CHAVES_DE_TEXTO = ['codigo', 'code', 'erro', 'error', 'tipo', 'campo'] as const;

/**
 * Credential-shaped values, 20 to 40 characters: each passed the old shape
 * filter (`[A-Za-z0-9_.-]{1,64}`, no 8-digit run, no regex hit), so under an
 * allow-listed key it reached the log verbatim.
 */
const TOKENS_ALEATORIOS = [
  'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7d', // base62, 40
  'Zq7Xk2Lm9Pw4Rt8Vn3Ys', // base62, 20
  '3f9a1c7e5b2d8f4a6c0e9b1d', // hex, 24
  'A1B2C3D4E5F6A7B8C9D0E1F2', // hex, upper, 24
  '9b2f6c1e-4d7a-4e3b-8c5f-2a1d9e7b6c4f', // a UUID, 36
  TOKEN_PARCIAL, // letters only, case interleaved within a word, 21
] as const;

/** What survives under an allow-listed key: a numeric code as text, 1 to 7 digits. */
const CODIGOS_NUMERICOS = ['633', '0', '0633', '1234567'] as const;

describe('under an allow-listed error key a credential-shaped value never survives (review on #1877, round 2)', () => {
  it('the probe values are what the old filter let through: token-shaped, 20 to 40 chars, no 8-digit run', () => {
    for (const t of TOKENS_ALEATORIOS) {
      expect(t, t).toMatch(/^[A-Za-z0-9_.-]{20,40}$/);
      expect(t, t).not.toMatch(/\d{8}/);
      expect(mascararTexto(t, { digitos: true }).mascarados, t).toBe(0);
    }
  });

  it.each(CHAVES_DE_TEXTO)(
    'a credential-shaped value under %j is redacted, alone, in an array and in an array of arrays',
    (chave) => {
      for (const t of TOKENS_ALEATORIOS) {
        const r = log('/v1/pedido/1', 400, JSON.stringify({ [chave]: t, x: [t], y: [[t]] }));
        expect(r.trecho, t).not.toContain(t);
        expect(logJson('/v1/pedido/1', 400, { [chave]: t }), t).toEqual({ [chave]: REDIGIDO });
        expect(logJson('/v1/pedido/1', 400, { [chave]: [t] }), t).toEqual({
          [chave]: [REDIGIDO],
        });
        expect(logJson('/v1/pedido/1', 400, { [chave]: [[t]] }), t).toEqual({
          [chave]: [[REDIGIDO]],
        });
        // Same on the catalogue and configuration classes, which take the walk for JSON errors.
        expect(logJson('/v1/produto/1', 429, { [chave]: [t] }), t).toEqual({
          [chave]: [REDIGIDO],
        });
        expect(logJson('/v1/situacao/', 500, { [chave]: t }), t).toEqual({ [chave]: REDIGIDO });
      }
    },
  );

  it.each(CHAVES_DE_TEXTO)(
    'keep: a numeric code under %j survives, as a number and as 1 to 7 digits, alone, in an array and in an array of arrays',
    (chave) => {
      expect(logJson('/v1/pedido/1', 400, { [chave]: 633 })).toEqual({ [chave]: 633 });
      for (const c of CODIGOS_NUMERICOS) {
        expect(logJson('/v1/pedido/1', 400, { [chave]: c }), c).toEqual({ [chave]: c });
        expect(logJson('/v1/pedido/1', 400, { [chave]: [c] }), c).toEqual({ [chave]: [c] });
        expect(logJson('/v1/pedido/1', 400, { [chave]: [[c]] }), c).toEqual({ [chave]: [[c]] });
      }
    },
  );

  it.each([
    // [kept, refused]: each pair differs at one boundary of `^\d{1,7}$`.
    ['1234567', '12345678'], // at most 7 digits
    ['633', '633a'], // digits only
    ['633', ' 633'], // nothing around them
    ['633', '633\n'], // not even a trailing newline
    ['633', '-633'], // no sign
    ['633', '633.0'], // no fraction
    ['1', ''], // at least one
  ])('near-miss: %j survives, %j does not', (mantido, recusado) => {
    expect(logJson('/v1/pedido/1', 400, { codigo: mantido })).toEqual({ codigo: mantido });
    expect(logJson('/v1/pedido/1', 400, { codigo: recusado })).toEqual({ codigo: REDIGIDO });
  });

  it('no letter survives under an allowed key: a valid alphanumeric CNPJ and an invalid one alike', () => {
    const cnpj = gerarCnpj('ABCDEFGHIJKL');
    const invalido = `${cnpj.slice(0, 13)}${String((Number(cnpj[13]) + 1) % 10)}`;
    expect(logJson('/v1/pedido/1', 400, { codigo: cnpj, erro: [invalido] })).toEqual({
      codigo: REDIGIDO,
      erro: [REDIGIDO],
    });
  });

  it('fixture: never loosened — under an allow-listed key only 1 to 7 digits survive', () => {
    expect(
      fixtureJson('/v1/pedido/1', 400, {
        codigo: 'x1',
        error: ['Unauthorized'],
        tipo: [['633']],
        campo: TOKENS_ALEATORIOS[0],
      }),
    ).toEqual({
      codigo: FALSO_LI.texto,
      error: [FALSO_LI.texto],
      tipo: [['633']],
      campo: FALSO_LI.texto,
    });
  });
});

/* -------------------------------------------------------------------------- */
/*  The error walk keeps structure and numeric codes, nothing else (#1877, r3) */
/* -------------------------------------------------------------------------- */

const BASE62_40 = TOKENS_ALEATORIOS[0];
const HEX_24 = TOKENS_ALEATORIOS[2];

/**
 * Words the round-2 code grammar let through under an allowed key: a first
 * name, a full name, an e-mail local part, a domain, the error NAMES it was
 * built to keep, and a letters-only token with 4 trailing digits.
 */
const PALAVRAS = [
  'Joao',
  'JOAO_DA_SILVA',
  'joao.silva',
  'example.invalid',
  'Unauthorized',
  'invalid_request',
  'SLUG_IN_USE',
  'E1',
  'zqxkvbnmwrtplsdfghjk1234',
] as const;

describe('the error walk keeps only structure and numeric codes (review on #1877, round 3)', () => {
  it('a token echoed as a KEY becomes a positional placeholder, at the root and nested, in both profiles', () => {
    for (const token of [BASE62_40, HEX_24]) {
      const corpo = {
        [token]: 1,
        erro: { codigo: 633, [token]: true },
        detalhes: [{ [token]: null }],
        cliente: { [token]: 'x' },
      };
      for (const caminho of ['/v1/pedido/1', '/v1/produto/1', '/v1/situacao/']) {
        for (const status of [400, 429, 500]) {
          const contexto = `${token} ${caminho} ${String(status)}`;
          const r = log(caminho, status, JSON.stringify(corpo));
          expect(r.trecho, contexto).not.toContain(token);
          expect(JSON.parse(r.trecho ?? ''), contexto).toEqual({
            chave_redigida_1: 1,
            erro: { codigo: 633, chave_redigida_2: true },
            detalhes: [{ chave_redigida_1: null }],
            cliente: { chave_redigida_1: REDIGIDO },
          });
          const f = fixtureJson(caminho, status, corpo);
          expect(JSON.stringify(f), contexto).not.toContain(token);
          expect(f, contexto).toEqual({
            chave_redigida_1: 1,
            erro: { codigo: 633, chave_redigida_2: true },
            detalhes: [{ chave_redigida_1: null }],
            cliente: { chave_redigida_1: FALSO_LI.texto },
          });
          // The placeholders are deterministic, so a fixture re-run changes nothing.
          expect(fixtureJson(caminho, status, f), contexto).toEqual(f);
        }
      }
    }
  });

  it('a key NAME survives only as 1 to 32 letters or `_`: nomeCliente keeps its name, its value is redacted', () => {
    expect(logJson('/v1/pedido/1', 400, { nomeCliente: 'Joao' })).toEqual({
      nomeCliente: REDIGIDO,
    });
    for (const [mantida, renomeada] of [
      ['nomeCliente', 'nomeCliente1'], // no digit
      ['a'.repeat(32), 'a'.repeat(33)], // at most 32
      ['nome_cliente', 'nome-cliente'], // `_` only
      ['_', 'nome cliente'], // no space
      ['Acao', 'Ação'], // ASCII letters only
      ['x', ''], // at least one
    ] as const) {
      expect(logJson('/v1/pedido/1', 400, { [mantida]: 633 }), mantida).toEqual({
        [mantida]: 633,
      });
      expect(logJson('/v1/pedido/1', 400, { [renomeada]: 633 }), renomeada).toEqual({
        chave_redigida_1: 633,
      });
      expect(fixtureJson('/v1/pedido/1', 400, { [mantida]: 633 }), mantida).toEqual({
        [mantida]: 633,
      });
      expect(fixtureJson('/v1/pedido/1', 400, { [renomeada]: 633 }), renomeada).toEqual({
        chave_redigida_1: 633,
      });
    }
  });

  it('the 2xx walk is untouched: a digit-bearing key keeps its name there (log)', () => {
    expect(logJson('/v1/pedido/165', 200, { campo1: 'x', numero: 165 })).toEqual({
      campo1: REDIGIDO,
      numero: 165,
    });
  });

  it.each([...CHAVES_DE_TEXTO, 'Codigo', 'CODE', 'eRRoR'])(
    'a word under %j is redacted, alone, in an array and in an array of arrays, on every class',
    (chave) => {
      for (const p of PALAVRAS) {
        expect(logJson('/v1/pedido/1', 400, { [chave]: p }), p).toEqual({ [chave]: REDIGIDO });
        expect(logJson('/v1/pedido/1', 400, { [chave]: [p] }), p).toEqual({
          [chave]: [REDIGIDO],
        });
        expect(logJson('/v1/pedido/1', 400, { [chave]: [[p]] }), p).toEqual({
          [chave]: [[REDIGIDO]],
        });
        expect(logJson('/v1/produto/1', 429, { [chave]: p }), p).toEqual({ [chave]: REDIGIDO });
        expect(logJson('/v1/situacao/', 500, { [chave]: [p] }), p).toEqual({
          [chave]: [REDIGIDO],
        });
      }
    },
  );

  it.each(['codigo', 'code'])('keep: "633" and 633 under %j', (chave) => {
    expect(logJson('/v1/pedido/1', 400, { [chave]: '633' })).toEqual({ [chave]: '633' });
    expect(logJson('/v1/pedido/1', 400, { [chave]: 633 })).toEqual({ [chave]: 633 });
    expect(fixtureJson('/v1/pedido/1', 400, { [chave]: '633' })).toEqual({ [chave]: '633' });
    expect(fixtureJson('/v1/pedido/1', 400, { [chave]: 633 })).toEqual({ [chave]: 633 });
  });

  it('a number survives only as a safe integer below 1e7 in magnitude, under any key', () => {
    for (const chave of ['codigo', 'code', 'limite', 'qualquer']) {
      for (const n of [12.5, 1234567.891, 12_345_678, -12.5, 0.1, 1e7, -1e7, 2 ** 53]) {
        expect(logJson('/v1/pedido/1', 400, { [chave]: n }), `${chave} ${String(n)}`).toEqual({
          [chave]: REDIGIDO,
        });
        expect(fixtureJson('/v1/pedido/1', 400, { [chave]: n }), `${chave} ${String(n)}`).toEqual({
          [chave]: 0,
        });
      }
      for (const n of [0, 633, 9_999_999, -9_999_999]) {
        expect(logJson('/v1/pedido/1', 400, { [chave]: n }), `${chave} ${String(n)}`).toEqual({
          [chave]: n,
        });
        expect(fixtureJson('/v1/pedido/1', 400, { [chave]: n }), `${chave} ${String(n)}`).toEqual({
          [chave]: n,
        });
      }
    }
    // A root number takes the same rule (an estrutural error has no text exception).
    expect(log('/v1/pedido/1', 409, '12.5').trecho).toBe('"<redacted>"');
    expect(log('/v1/pedido/1', 409, '633').trecho).toBe('633');
  });

  it('the round-3 probes together, through one estrutural 500', () => {
    const corpo = {
      [BASE62_40]: 1,
      erro: 'Joao',
      code: 'JOAO_DA_SILVA',
      tipo: ['joao.silva'],
      campo: 'example.invalid',
      error: 'zqxkvbnmwrtplsdfghjk1234',
      codigo: '633',
      valor: 1234567.891,
      nomeCliente: 'Joao',
    };
    const r = log('/v1/pedido/search/', 500, JSON.stringify(corpo));
    expect(r.trecho).toBe(
      '{"chave_redigida_1":1,"erro":"<redacted>","code":"<redacted>","tipo":["<redacted>"],"campo":"<redacted>","error":"<redacted>","codigo":"633","valor":"<redacted>","nomeCliente":"<redacted>"}',
    );
    // And the round-1 probe still reads exactly as it did.
    expect(
      log(
        '/v1/pedido/search/',
        500,
        JSON.stringify({ detalhe: TOKEN_PARCIAL, nomeCliente: 'Joao', cpfx: CPF_PONTUADO }),
      ).trecho,
    ).toBe('{"detalhe":"<redacted>","nomeCliente":"<redacted>","cpfx":"<redacted>"}');
  });

  it('near-miss: the catalogue and configuration TEXT exception is unchanged — a bare JSON string keeps its masked text', () => {
    for (const caminho of ['/v1/produto/1', '/v1/situacao/']) {
      expect(log(caminho, 409, '"Slug already in use."').trecho, caminho).toBe(
        '"Slug already in use."',
      );
      expect(log(caminho, 429, 'SLUG_IN_USE Joao').trecho, caminho).toBe('SLUG_IN_USE Joao');
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                           Path → policy, path → line                        */
/* -------------------------------------------------------------------------- */

describe('classificarCaminho', () => {
  it.each([
    ['/v1/situacao', 'configuracao'],
    ['/v1/situacao/', 'configuracao'],
    ['/v1/pagamento/3', 'configuracao'],
    ['/v1/envio/', 'configuracao'],
    ['/v1/envio/141909', 'configuracao'],
    ['/v1/produto/1', 'catalogo'],
    ['/v1/produto/', 'catalogo'],
    ['/v1/produto/1/alias', 'catalogo'],
    ['/v1/produto_estoque/1', 'catalogo'],
    ['/v1/produto_preco/set/1;2;3', 'catalogo'],
    ['/v1/produto_preco/', 'catalogo'],
    ['/v1/produto_imagem/1/grade_variacao/2', 'catalogo'],
    ['/v1/categoria/', 'catalogo'],
    ['/v1/marca/7', 'catalogo'],
    ['/v1/grades/8945', 'catalogo'],
    ['/v1/grade/8945/variacao', 'catalogo'],
    ['/webhooks/v1/pedido', 'webhook'],
    ['/v1/situacao/pedido/1', 'estrutural'],
    ['/v1/situacao/1', 'estrutural'],
    ['/v1/produtox/1', 'estrutural'],
    ['/v1/produto/abc', 'estrutural'],
    ['/v1/pagamento/3/x', 'estrutural'],
    ['/v1/pedido/165', 'estrutural'],
    ['/v1/pedido/search/', 'estrutural'],
    ['/v1/cliente/1', 'estrutural'],
    ['/api/v1/produto/1', 'estrutural'],
    ['', 'estrutural'],
  ])('%s → %s', (caminho, politica) => {
    expect(classificarCaminho(caminho)).toBe(politica);
  });

  it('picks the estrutural table by shape; an unknown path falls back to the generic one', () => {
    expect(tabelaDoCaminho('/v1/pedido/165')).toBe(TABELAS_LI.pedido);
    expect(tabelaDoCaminho('/v1/pedido/search/')).toBe(TABELAS_LI.pedidoBusca);
    expect(tabelaDoCaminho('/v1/situacao_historico/search')).toBe(TABELAS_LI.historico);
    expect(tabelaDoCaminho('/v1/situacao/pedido/1')).toBe(TABELAS_LI.situacaoPedido);
    expect(tabelaDoCaminho('/v1/pedido_envio/9')).toBe(TABELAS_LI.pedidoEnvio);
    expect(tabelaDoCaminho('/v1/pedido_nf/9')).toBe(TABELAS_LI.generica);
    expect(tabelaDoCaminho('/webhooks/v1/pedido')).toBeNull();
  });

  it('recursoDoCaminho names the resource, never an id or a value', () => {
    expect(recursoDoCaminho('/v1/produto_estoque/1')).toBe('produto_estoque');
    expect(recursoDoCaminho('/webhooks/v1/pedido')).toBe('pedido');
    expect(recursoDoCaminho('/v1/Fulano/1')).toBeNull();
    expect(recursoDoCaminho('/x')).toBeNull();
  });
});

describe('redigirCaminhoEQuery', () => {
  const t = (entrada: Parameters<typeof redigirCaminhoEQuery>[0]) =>
    textoDoCaminho(redigirCaminhoEQuery(entrada));

  it.each([
    [
      '/api/v1/pedido/search/?limit=20&offset=20&since_atualizado=2026-09-25T00%3A00%3A00',
      '/api/v1/pedido/search/?limit=20&offset=20&since_atualizado=2026-09-25T00%3A00%3A00',
    ],
    [
      '/api/v1/pedido/search/?since_atualizado=2026-09-25T00:00:00',
      '/api/v1/pedido/search/?since_atualizado=2026-09-25T00:00:00',
    ],
    ['/v1/pedido/search?limit=abc', '/v1/pedido/search?limit=<redacted>'],
    [
      '/v1/cliente/search?cliente_email=fulano%40exemplo.invalid',
      '/v1/cliente/search?cliente_email=<redacted>',
    ],
    ['/v1/x?email=a', '/v1/x?email=<redacted>'],
    ['/v1/x?chave%20api=1', '/v1/x?<chave>=<redacted>'],
    ['/v1/x?1x=1', '/v1/x?<chave>=<redacted>'],
    ['/v1/pedido/fulano@exemplo.invalid', '/v1/pedido/<redacted>'],
    ['/v1/produto_preco/set/1;2;3', '/v1/produto_preco/set/1;2;3'],
    ['/v1/x/', '/v1/x/'],
    ['/v1/x', '/v1/x'],
    ['/v1/produto?limit=1&limit=2&ativo=true', '/v1/produto?limit=1&limit=2&ativo=true'],
    ['/v1/produto?ativo=sim&removido=0', '/v1/produto?ativo=<redacted>&removido=0'],
    ['/v1/produto?sku=abc-1', '/v1/produto?sku=abc-1'],
    ['/v1/produto?sku=a+b', '/v1/produto?sku=<redacted>'],
    ['/v1/produto?id_externo=123', '/v1/produto?id_externo=123'],
    ['https://api.awsli.com.br/v1/x/?limit=1', 'https://api.awsli.com.br/v1/x/?limit=1'],
    ['https://outro.example/v1/x', '<origem>/v1/x'],
    ['/v1/x#fragmento', '/v1/x'],
    ['/v1/x?', '/v1/x'],
    ['/v1/x?&&limit=1&', '/v1/x?limit=1'],
    ['/v1/x?limit', '/v1/x?limit=<redacted>'],
  ])('%s → %s', (entrada, saida) => {
    expect(t(entrada)).toBe(saida);
  });

  it('a CPF-shaped sku is refused and counted', () => {
    const r = redigirCaminhoEQuery(`/v1/produto?sku=${CPF}`);
    expect(textoDoCaminho(r)).toBe('/v1/produto?sku=<redacted>');
    expect(r.mascarados).toBe(1);
  });

  it("the client's DECODED pairs: tested and emitted as given", () => {
    expect(
      t({
        caminho: '/v1/pedido/search/',
        query: [
          ['since_atualizado', '2026-09-25T00:00:00'],
          ['limit', '50'],
          ['email', PII_FALSA.email],
        ],
      }),
    ).toBe('/v1/pedido/search/?since_atualizado=2026-09-25T00:00:00&limit=50&email=<redacted>');
  });

  it('re-redaction changes nothing (fixtures re-run it)', () => {
    for (const bruto of [
      '/v1/pedido/fulano@exemplo.invalid?email=x&chave%20api=1&limit=abc&limit=2',
      'https://outro.example/v1/x?sku=a+b',
    ]) {
      const uma = t(bruto);
      expect(t(uma)).toBe(uma);
    }
  });

  it('the local origin is the package origin', () => {
    expect(ORIGEM_LI).toBe(URL_BASE_LI);
  });
});

/* -------------------------------------------------------------------------- */
/*                              The regex layer                                */
/* -------------------------------------------------------------------------- */

describe('mascararTexto', () => {
  const m = (texto: string, digitos = true) => mascararTexto(texto, { digitos });
  const cpfPontuado = `${CPF.slice(0, 3)}.${CPF.slice(3, 6)}.${CPF.slice(6, 9)}-${CPF.slice(9)}`;
  const cnpjPontuado = `${CNPJ.slice(0, 2)}.${CNPJ.slice(2, 5)}.${CNPJ.slice(5, 8)}/${CNPJ.slice(8, 12)}-${CNPJ.slice(12)}`;

  it.each([
    [`escreva para ${PII_FALSA.email}.`, 'escreva para <redacted:email>.'],
    [`cpf ${cpfPontuado}`, 'cpf <redacted:cpf>'],
    [`cnpj ${cnpjPontuado}`, 'cnpj <redacted:cnpj>'],
    ['tel (11) 91234-5678', 'tel <redacted:telefone>'],
    ['tel +55 (11) 91234-5678', 'tel <redacted:telefone>'],
    ['tel 1234-5678', 'tel <redacted:telefone>'],
    ['cep 12345-678', 'cep <redacted:cep>'],
    ['cep 12.345-678', 'cep <redacted:cep>'],
    [`doc ${CPF}`, 'doc <redacted:cpf>'],
    [`doc ${CNPJ}`, 'doc <redacted:cnpj>'],
    [`doc ${CNPJ_LETRA}`, 'doc <redacted:cnpj>'],
  ])('%s → %s', (entrada, saida) => {
    expect(m(entrada).texto).toBe(saida);
    expect(m(entrada).mascarados).toBe(1);
  });

  it.each([
    ['an 8-digit id', 'id 12345678'],
    ['a bare 8-digit CEP (looks like an id)', 'cep 01001000'],
    ['a bare 10-digit phone (looks like an id)', 'tel 1191234567'],
    ['an 11-digit run with invalid check digits', `n ${CPF_INVALIDO}`],
    ['a letter-bearing 14-char run with invalid check digits', `n ${CNPJ_LETRA_INVALIDO}`],
    ['a 12-digit run', 'n 123456789012'],
    ['a resource uri', '/api/v1/pedido/165'],
    ['a date', '2022-10-31T12:28:05.704751'],
    ['an @ that is no e-mail', 'a @ b, x@y, @fulano'],
  ])('near-miss: %s is not masked', (_caso, texto) => {
    expect(m(texto)).toEqual({ texto, mascarados: 0 });
  });

  it('without the digit check, a bare CPF stays (the 2xx walk exempts LI ids)', () => {
    expect(m(`doc ${CPF}`, false).texto).toBe(`doc ${CPF}`);
  });

  it('is linear: a 1 MB run with no @ and no digits is fast', () => {
    const inicio = performance.now();
    m(`${'a.'.repeat(500_000)}@`);
    m('1'.repeat(1_000_000));
    expect(performance.now() - inicio).toBeLessThan(2000);
  });
});

/* -------------------------------------------------------------------------- */
/*                        The 2xx walk, near-miss pairs                         */
/* -------------------------------------------------------------------------- */

describe('the estrutural 2xx walk — near-miss pairs', () => {
  const pedido = (extra: Record<string, unknown>) => logJson('/v1/pedido/165', 200, extra);

  it('path policy: root numero kept, endereco_entrega.numero redacted with its key kept', () => {
    expect(pedido({ numero: 165, endereco_entrega: { numero: '12' } })).toEqual({
      numero: 165,
      endereco_entrega: { numero: REDIGIDO },
    });
  });

  it('dates: data_criacao kept, data_nascimento redacted', () => {
    expect(pedido({ data_criacao: '2022-10-31T12:28:05', data_nascimento: '1990-01-01' })).toEqual({
      data_criacao: '2022-10-31T12:28:05',
      data_nascimento: REDIGIDO,
    });
  });

  it('predicate: a code-shaped situacao.codigo kept, an e-mail there redacted', () => {
    expect(pedido({ situacao: { codigo: 'pedido_pago' } })).toEqual({
      situacao: { codigo: 'pedido_pago' },
    });
    expect(pedido({ situacao: { codigo: PII_FALSA.email } })).toEqual({
      situacao: { codigo: REDIGIDO },
    });
  });

  it('second layer: a kept 8-digit id and uri stay; a CEP-shaped token is masked', () => {
    expect(
      pedido({
        numero: 12345678,
        resource_uri: '/api/v1/pedido/165',
        situacao: { codigo: '12345-678' },
      }),
    ).toEqual({
      numero: 12345678,
      resource_uri: '/api/v1/pedido/165',
      situacao: { codigo: '<redacted:cep>' },
    });
  });

  it('bare digits: a valid-check 11-digit inteiro is KEPT; in free text or an objeto it is masked', () => {
    expect(pedido({ numero: CPF, situacao: { id: Number(CPF) } })).toEqual({
      numero: CPF,
      situacao: { id: Number(CPF) },
    });
    expect(pedido({ envios: [{ objeto: CPF }] })).toEqual({
      envios: [{ objeto: '<redacted:cpf>' }],
    });
    expect(pedido({ itens: [{ sku: `x-${CPF}` }] })).toEqual({
      itens: [{ sku: 'x-<redacted:cpf>' }],
    });
    expect(pedido({ itens: [{ sku: `x-${CPF_INVALIDO}` }] })).toEqual({
      itens: [{ sku: `x-${CPF_INVALIDO}` }],
    });
  });

  it('rastreio: a Correios-shaped objeto is kept in the log, an e-mail there redacted', () => {
    expect(pedido({ envios: [{ objeto: 'BR123456789BR' }] })).toEqual({
      envios: [{ objeto: 'BR123456789BR' }],
    });
    expect(pedido({ envios: [{ objeto: PII_FALSA.email }] })).toEqual({
      envios: [{ objeto: REDIGIDO }],
    });
  });

  it('a denied subtree is walked leaf by leaf, never collapsed', () => {
    expect(
      pedido({ cliente: { id: 1, enderecos: [{ cep: '1' }, { cep: '2' }], ativo: true } }),
    ).toEqual({
      cliente: { id: REDIGIDO, enderecos: [{ cep: REDIGIDO }, { cep: REDIGIDO }], ativo: REDIGIDO },
    });
  });

  it('an object or array where a primitive is listed is redacted, keys kept', () => {
    expect(pedido({ numero: { a: 1 }, valor_total: ['1.00'] })).toEqual({
      numero: { a: REDIGIDO },
      valor_total: [REDIGIDO],
    });
  });

  it('a key spelled like a path never matches a table path', () => {
    expect(pedido({ 'situacao.codigo': 'pedido_pago' })).toEqual({ 'situacao.codigo': REDIGIDO });
  });

  it('null and an empty string are kept as they are', () => {
    expect(pedido({ obs: null, campo: '', cliente: { nome: '' } })).toEqual({
      obs: null,
      campo: '',
      cliente: { nome: '' },
    });
  });

  it('meta.next goes through the path and query redactor, keeping %3A', () => {
    const saida = logJson('/v1/pedido/search/', 200, {
      meta: {
        next: '/api/v1/pedido/search/?limit=20&offset=20&since_atualizado=2026-09-25T00%3A00%3A00&email=x',
        previous: null,
      },
      objects: [],
    });
    expect(saida).toEqual({
      meta: {
        next: '/api/v1/pedido/search/?limit=20&offset=20&since_atualizado=2026-09-25T00%3A00%3A00&email=<redacted>',
        previous: null,
      },
      objects: [],
    });
  });

  it('configuracao: nome kept as a label (log), a non-label redacted, an unknown key redacted', () => {
    expect(
      logJson('/v1/situacao/', 200, {
        objects: [{ codigo: 'pedido_pago', nome: 'Pedido Pago', extra: 'x' }, { nome: { a: 1 } }],
      }),
    ).toEqual({
      objects: [
        { codigo: 'pedido_pago', nome: 'Pedido Pago', extra: REDIGIDO },
        { nome: { a: REDIGIDO } },
      ],
    });
  });

  it('the walker caps depth at 32: deeper structure collapses into one refused leaf', () => {
    let fundo: unknown = 'x';
    for (let i = 0; i < 40; i++) fundo = { a: fundo };
    expect(profundidadeJson(JSON.stringify(fundo))).toBe(40);
    // Literal, not derived from the constant: raising the cap must turn this red.
    expect(PROFUNDIDADE_MAXIMA_PERCURSO).toBe(32);
    for (const saida of [
      logJson('/v1/pedido/165', 200, fundo),
      fixtureJson('/v1/pedido/165', 200, fundo),
      logJson('/v1/pedido/165', 400, fundo),
      fixtureJson('/v1/produto/1', 200, fundo),
    ]) {
      // Levels 0..32 are walked (33 objects); level 33 collapses into one leaf.
      expect(profundidadeJson(JSON.stringify(saida))).toBe(33);
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                              The fixture profile                            */
/* -------------------------------------------------------------------------- */

describe('the fixture profile', () => {
  it('is idempotent and preserves every JSON type, over every example and synthetic body', () => {
    const casos: [string, number, unknown][] = [
      ...exemplosDaEspecificacao(PII).map(
        (e) => [e.caminho, 200, e.corpo] as [string, number, unknown],
      ),
      ['/v1/pedido/165', 200, CORPO_PII_DESCONHECIDA],
      ['/v1/pedido/1', 400, { erro: 'x', codigo: '533', n: 12345678901, '1x': [true, null, ''] }],
      ['/v1/produto/1', 200, { sku: { a: 'x' }, 'João Silva': 1, filhos: ['/api/v1/produto/2'] }],
    ];
    for (const [caminho, status, corpo] of casos) {
      const uma = fixtureJson(caminho, status, corpo);
      expect(fixtureJson(caminho, status, uma), caminho).toEqual(uma);
    }
    for (const ex of exemplosDaEspecificacao(PII)) {
      expect(forma(fixtureJson(ex.caminho, 200, ex.corpo)), ex.operacao).toEqual(forma(ex.corpo));
    }
  });

  it('objeto → the tracking placeholder; the log keeps a Correios-shaped one', () => {
    const corpo = { envios: [{ objeto: 'BR123456789BR' }] };
    expect(fixtureJson('/v1/pedido/165', 200, corpo)).toEqual({
      envios: [{ objeto: FALSO_LI.rastreio }],
    });
    expect(fixtureJson('/v1/pedido_envio/9', 200, { objeto: 'BR123456789BR' })).toEqual({
      objeto: FALSO_LI.rastreio,
    });
    expect(logJson('/v1/pedido/165', 200, corpo)).toEqual(corpo);
  });

  it("cost (Q3): the pedido's itens.*.preco_custo is faked; the log keeps it", () => {
    const corpo = { itens: [{ preco_custo: 7.5, preco_venda: '11.10' }] };
    expect(fixtureJson('/v1/pedido/165', 200, corpo)).toEqual({
      itens: [{ preco_custo: 0, preco_venda: '11.10' }],
    });
    expect(logJson('/v1/pedido/165', 200, corpo)).toEqual(corpo);
  });

  it("the pedido's external ids and a configuration label are faked", () => {
    expect(
      fixtureJson('/v1/pedido/165', 200, { id_externo: 'EXT-1', id_anymarket: 99, numero: 165 }),
    ).toEqual({ id_externo: FALSO_LI.texto, id_anymarket: 0, numero: 165 });
    expect(
      fixtureJson('/v1/situacao/', 200, {
        objects: [{ codigo: 'pedido_pago', nome: 'Pedido Pago' }],
      }),
    ).toEqual({ objects: [{ codigo: 'pedido_pago', nome: FALSO_LI.texto }] });
  });

  it('key rule: a conforming key stays; a non-conforming one becomes chave_redigida_<position>', () => {
    expect(
      fixtureJson('/v1/pedido/165', 200, { 'João Silva': 1, nome_cliente: 'x', numero: 1 }),
    ).toEqual({ chave_redigida_1: 0, nome_cliente: FALSO_LI.texto, numero: 1 });
    expect(fixtureJson('/v1/pedido/165', 200, { chave_redigida_2: 1, 'x y': 2 })).toEqual({
      chave_redigida_2: 0,
      chave_redigida_4: 0,
    });
  });

  it('never laxer than the log: a kept string the regex layer would mask is faked', () => {
    const corpo = {
      itens: [
        { sku: PII_FALSA.email },
        { sku: `${CPF.slice(0, 3)}.${CPF.slice(3, 6)}.${CPF.slice(6, 9)}-${CPF.slice(9)}` },
        { sku: CPF },
        { sku: 'ABC-123' },
      ],
    };
    expect(fixtureJson('/v1/pedido/165', 200, corpo)).toEqual({
      itens: [
        { sku: FALSO_LI.texto },
        { sku: FALSO_LI.texto },
        { sku: FALSO_LI.texto },
        { sku: 'ABC-123' },
      ],
    });
    expect(fixtureJson('/v1/produto/1', 200, { sku: PII_FALSA.email, ncm: '61091000' })).toEqual({
      sku: FALSO_LI.texto,
      ncm: '61091000',
    });
    // Near-miss: an exempt predicate keeps bare digits, as the log does.
    expect(fixtureJson('/v1/pedido/165', 200, { numero: CPF })).toEqual({ numero: CPF });
  });

  it("meta.next never shows a value the body itself fakes (the pedido's external id)", () => {
    const externo = 'MLB-2000001234567';
    const corpo = {
      meta: {
        next: `/api/v1/pedido/search/?id_externo=${externo}&limit=20`,
        previous: `/api/v1/pedido/search/?id_externo=${externo}&limit=20&offset=0`,
      },
      objects: [{ numero: 165, id_externo: externo }],
    };
    const saida = fixtureJson('/v1/pedido/search/', 200, corpo);
    expect(JSON.stringify(saida)).not.toContain(externo);
    expect(saida).toEqual({
      meta: {
        next: '/api/v1/pedido/search/?id_externo=<redacted>&limit=20',
        previous: '/api/v1/pedido/search/?id_externo=<redacted>&limit=20&offset=0',
      },
      objects: [{ numero: 165, id_externo: FALSO_LI.texto }],
    });
    expect(fixtureJson('/v1/pedido/search/', 200, saida)).toEqual(saida);
    // Near-miss: the log keeps the external id, in the body and in meta.next.
    expect(logJson('/v1/pedido/search/', 200, corpo)).toEqual(corpo);
    // And a fixture keeps the query values it may keep.
    expect(
      fixtureJson('/v1/produto/', 200, {
        meta: { next: '/api/v1/produto/?sku=abc-1&limit=20&offset=20' },
      }),
    ).toEqual({ meta: { next: '/api/v1/produto/?sku=abc-1&limit=20&offset=20' } });
  });

  it('keep-list: a string sku kept, an object in sku faked leaf by leaf', () => {
    expect(fixtureJson('/v1/produto/1', 200, { sku: 'abc-1' })).toEqual({ sku: 'abc-1' });
    expect(fixtureJson('/v1/produto/1', 200, { sku: { a: 'x', b: 2 } })).toEqual({
      sku: { a: FALSO_LI.texto, b: 0 },
    });
  });

  it('a 2xx estrutural body that is not JSON is refused; a webhook is refused', () => {
    expect(fixture('/v1/pedido/1', 200, '<html>')).toMatchObject({
      ok: false,
      motivo: 'estrutural-nao-json',
    });
    expect(fixture('/v1/pedido/1', 200, '')).toMatchObject({
      ok: false,
      motivo: 'estrutural-nao-json',
    });
    expect(fixture('/webhooks/v1/pedido', 200, '{}')).toMatchObject({
      ok: false,
      motivo: 'webhook',
    });
    expect(fixture('/v1/pedido/1', null, null)).toMatchObject({
      ok: false,
      motivo: 'sem-resposta',
    });
  });

  it('every placeholder is in the exported set', () => {
    expect([...PLACEHOLDERS_FIXTURE_LI].sort()).toEqual(Object.values(FALSO_LI).sort());
    expect(PLACEHOLDERS_FIXTURE_LI.size).toBe(8);
  });
});

/* Synthetic ids only. The pseudonym mapping that follows the profile is `pseudonimo.test.ts`'s. */
describe("the fixture profile — a price set/ answer's not_found (step 13)", () => {
  const SET_PRECO = '/v1/produto_preco/set/1;2;3';
  const linha = {
    id: 9001,
    produto: '/api/v1/produto/1',
    resource_uri: '/api/v1/produto_preco/1',
    cheio: '10.0000',
    promocional: null,
    custo: '5.0000',
    sob_consulta: false,
  };
  const naoEncontrados = (caminho: string, corpo: unknown) =>
    em(fixtureJson(caminho, 200, corpo), 'not_found');

  it('EQUAL: the price table keeps the root not_found as id strings, kept only at the root', () => {
    expect(fixtureJson(SET_PRECO, 200, { objects: [linha], not_found: ['2', '3'] })).toEqual({
      objects: [{ ...linha, custo: FALSO_LI.texto }],
      not_found: ['2', '3'],
    });
    // Up to 12 digits, a leading zero and a JSON number kept as they are (the mapping
    // makes them canonical); the type is never changed.
    expect(
      naoEncontrados(SET_PRECO, { objects: [], not_found: ['123456789012', '007', 7] }),
    ).toEqual(['123456789012', '007', 7]);
    expect(TABELAS_LI.produtoPreco.permitidas.get('not_found.*')).toBe('inteiro');
  });

  it('NEAR-MISS: an element that is not 1 to 12 digits is faked', () => {
    expect(
      naoEncontrados(SET_PRECO, {
        objects: [],
        not_found: ['abc', '2;3', '-2', '1234567890123', '2 ', 'x2'],
      }),
    ).toEqual(Array.from({ length: 6 }, () => FALSO_LI.texto));
  });

  it('NEAR-MISS: not_found under objects.*, or a subtree under the root key, is faked', () => {
    expect(
      em(
        fixtureJson(SET_PRECO, 200, { objects: [{ ...linha, not_found: ['2'] }] }),
        'objects.0.not_found',
      ),
    ).toEqual([FALSO_LI.texto]);
    expect(TABELAS_LI.produtoPreco.permitidas.has('objects.*.not_found.*')).toBe(false);
    expect(naoEncontrados(SET_PRECO, { objects: [], not_found: [{ id: '2' }] })).toEqual([
      { id: FALSO_LI.texto },
    ]);
  });

  it('NEAR-MISS: not_found on the stock or the category set path stays faked (another table)', () => {
    for (const caminho of ['/v1/produto_estoque/set/1;2;3', '/v1/categoria/set/1;2;3/']) {
      expect(naoEncontrados(caminho, { objects: [], not_found: ['2', '3'] }), caminho).toEqual([
        FALSO_LI.texto,
        FALSO_LI.texto,
      ]);
    }
    for (const t of Object.values(TABELAS_LI)) {
      if (t === TABELAS_LI.produtoPreco) continue;
      expect(
        [...t.permitidas.keys()].some((k) => k.includes('not_found')),
        t.nome,
      ).toBe(false);
    }
  });

  it('the log profile is unchanged: a catalogue body is logged whole, not_found included', () => {
    const corpo = { objects: [linha], not_found: ['2', '3'] };
    expect(logJson(SET_PRECO, 200, corpo)).toEqual(corpo);
  });
});

/* -------------------------------------------------------------------------- */
/*                  Bytes, the cut, the caps, and totality                     */
/* -------------------------------------------------------------------------- */

describe('cortarUtf8', () => {
  it('ç straddling the 2048-byte edge: valid UTF-8, at most 2048 bytes', () => {
    const r = cortarUtf8(`${'a'.repeat(2047)}ç`, 2048);
    expect(r).toEqual({ texto: 'a'.repeat(2047), truncado: true });
    expect(cortarUtf8(`${'a'.repeat(2046)}ç`, 2048)).toEqual({
      texto: `${'a'.repeat(2046)}ç`,
      truncado: false,
    });
  });

  it('a 4-byte character is never split, and a lone surrogate counts 3 bytes', () => {
    const r = cortarUtf8(`${'a'.repeat(2046)}😀`, 2048);
    expect(r.texto).toBe('a'.repeat(2046));
    expect(bytesUtf8('😀')).toBe(4);
    expect(bytesUtf8('\ud800')).toBe(3);
    expect(bytesUtf8('aç€')).toBe(1 + 2 + 3);
  });

  it('mask first, cut second: an e-mail straddling the edge leaves no fragment', () => {
    // Byte 2048 falls inside `exemplo`: cut first, `fulano@exe` would survive.
    const corpo = `${'x'.repeat(2037)} ${PII_FALSA.email} fim`;
    expect(cortarUtf8(corpo, 2048).texto.endsWith('fulano@exe')).toBe(true);
    expect(mascararTexto(cortarUtf8(corpo, 2048).texto, { digitos: true }).texto).toContain(
      'fulano@exe',
    );
    const r = log('/v1/categoria/', 401, corpo);
    const corte = cortarUtf8(r.trecho ?? '', 2048);
    expect(corte.texto).not.toContain('fulano');
    expect(corte.texto).not.toContain('@');
    expect(bytesUtf8(corte.texto)).toBeLessThanOrEqual(2048);
  });
});

describe('caps', () => {
  const pagina = (bytes: number) => {
    const linha = JSON.stringify({ id: 1, sku: 'sku-0001', nome: 'Produto Exemplo', ativo: true });
    const n = Math.ceil(bytes / (linha.length + 1));
    return `{"meta":{"limit":${String(n)}},"objects":[${Array(n).fill(linha).join(',')}]}`;
  };

  it('parse cap by profile: a 1.5 MB page is nao-analisado in log, parsed in fixture', () => {
    const corpo = pagina(1.5 * 1024 * 1024);
    expect(bytesUtf8(corpo)).toBeGreaterThan(LIMITE_ANALISE_BYTES.log);
    expect(log('/v1/produto/', 200, corpo)).toMatchObject({ forma: 'nao-analisado', trecho: null });
    const r = fixture('/v1/produto/', 200, corpo);
    expect(r).toMatchObject({ ok: true, forma: 'json' });
    expect(em(r.ok ? r.corpo : null, 'objects.0.sku')).toBe('sku-0001');
  });

  // Builds and scans a 32 MB string: seconds on a loaded CI runner. One CI run
  // (the whole graph testing in parallel) stretched the sibling totality test
  // from about 3 s alone to 31 s, so neither the default timeout nor 30 s is a
  // safe bound under that load.
  it('a body over 32 MB is refused by the fixture profile', { timeout: 60_000 }, () => {
    expect(LIMITE_ANALISE_BYTES.fixture).toBe(32 * 1024 * 1024);
    const corpo = `"${'x'.repeat(LIMITE_ANALISE_BYTES.fixture)}"`;
    expect(fixture('/v1/produto/1', 200, corpo)).toMatchObject({
      ok: false,
      motivo: 'nao-analisado',
    });
  });

  it('depth pre-scan: counts outside strings only, and stops past the limit', () => {
    expect(profundidadeJson('{"a":[1,{"b":"[[[{{{"}]}')).toBe(3);
    expect(profundidadeJson('"\\"[["')).toBe(0);
    expect(profundidadeJson('['.repeat(10_000), 256)).toBe(257);
    const fundo = `${'['.repeat(300)}${']'.repeat(300)}`;
    expect(log('/v1/produto/1', 200, fundo)).toMatchObject({ forma: 'nao-analisado' });
    expect(fixture('/v1/produto/1', 200, fundo)).toMatchObject({
      ok: false,
      motivo: 'nao-analisado',
    });
  });
});

describe('totality — never throws', () => {
  // One labelled row per body, one test per row (below). The label is a short
  // description and is the ONLY thing a test title carries: a title that printed
  // the body would print up to 2 MB of it.
  const corpos: Array<[etiqueta: string, corpo: string | null]> = [
    ['no body at all (null)', null],
    ['an empty string', ''],
    ['the JSON literal null', 'null'],
    ['a short JSON string', '"x"'],
    ['an empty JSON array', '[]'],
    ['an HTML error page', '<html><body>Erro</body></html>'],
    ['a truncated JSON object', '{"a": '],
    ['an array nested 10,000 deep', `${'['.repeat(10_000)}${']'.repeat(10_000)}`],
    ['an array of 500,000 numbers', `[${Array(500_000).fill('1').join(',')}]`],
    ['a JSON string of 2 MB', `"${'x'.repeat(2 * 1024 * 1024)}"`],
  ];
  const caminhos = ['/v1/pedido/1', '/v1/situacao/', '/v1/produto/1', '/webhooks/v1/pedido'];
  const statuses = [200, 401, 429, 503, null];

  // The table is the coverage: a row dropped by mistake would silently shrink
  // the suite, so its size and the uniqueness of its labels are asserted. Only
  // numbers are compared, so a failure never prints a body.
  it('the table still has all 10 bodies, each under its own label', () => {
    expect(corpos.length).toBe(10);
    expect(new Set(corpos.map(([etiqueta]) => etiqueta)).size).toBe(corpos.length);
  });

  // Each body is its own test with its own budget. Alone, the whole set took
  // about 3 s (the 2 MB, 500,000-item and 10,000-deep bodies carry nearly all of
  // it); in one CI run, with the whole graph testing in parallel, the single
  // 400-call test took 31.1 s and tripped its 30 s timeout. Split per body, a
  // slow body fails alone and by name, and 60 s each is a budget no other body
  // can spend.
  it.each(corpos)(
    'never throws for %s, over every path × status in both profiles',
    { timeout: 60_000 },
    (_etiqueta, corpo) => {
      let n = 0;
      for (const caminho of caminhos) {
        for (const status of statuses) {
          expect(() => log(caminho, status, corpo)).not.toThrow();
          expect(() => fixture(caminho, status, corpo)).not.toThrow();
          n += 1;
        }
      }
      expect(n).toBe(caminhos.length * statuses.length);
    },
  );
});

/* -------------------------------------------------------------------------- */
/*          Near-miss pairs added by the 2b-a mutation run (survivors)         */
/* -------------------------------------------------------------------------- */

describe('near-miss pairs the mutation run found missing', () => {
  it('configuracao keep-list (log): a value that passes its predicate is kept, one that fails it is redacted', () => {
    const corpo = {
      objects: [
        { id: 7, codigo: 'sedex_1', configuracoes: { ativo: true } },
        { id: 'sete', codigo: 'sedex 1', configuracoes: { ativo: 'sim' } },
      ],
    };
    expect(logJson('/v1/envio/', 200, corpo)).toEqual({
      objects: [
        { id: 7, codigo: 'sedex_1', configuracoes: { ativo: true } },
        { id: REDIGIDO, codigo: REDIGIDO, configuracoes: { ativo: REDIGIDO } },
      ],
    });
  });

  it('configuracao keep-list (fixture): the same pair, the failing values faked', () => {
    const corpo = {
      objects: [
        { id: 7, codigo: 'pix_1', configuracoes: { disponivel: false } },
        { id: 'sete', codigo: 'pix 1', configuracoes: { disponivel: 'nao' } },
      ],
    };
    expect(fixtureJson('/v1/pagamento/', 200, corpo)).toEqual({
      objects: [
        { id: 7, codigo: 'pix_1', configuracoes: { disponivel: false } },
        {
          id: FALSO_LI.texto,
          codigo: FALSO_LI.texto,
          configuracoes: { disponivel: FALSO_LI.texto },
        },
      ],
    });
  });

  it('catalogue keep-list (fixture): an 8-digit ncm, a spaceless sku and an integer stock kept; the near-misses faked', () => {
    expect(
      fixtureJson('/v1/produto/1', 200, { ncm: '61091000', sku: 'abc-1', estoque_quantidade: 5 }),
    ).toEqual({ ncm: '61091000', sku: 'abc-1', estoque_quantidade: 5 });
    expect(
      fixtureJson('/v1/produto/1', 200, { ncm: '6109', sku: 'abc 1', estoque_quantidade: '5x' }),
    ).toEqual({ ncm: FALSO_LI.texto, sku: FALSO_LI.texto, estoque_quantidade: FALSO_LI.texto });
  });

  it('catalogue (fixture): a GTIN, a part number and an external id are faked at any depth; null and empty stay', () => {
    const produto = {
      gtin: '7891234567895',
      mpn: 'ABC-123',
      id_externo: 88_568_855,
      sku: 'abc-1',
      ncm: '61091000',
    };
    expect(fixtureJson('/v1/produto/1', 200, produto)).toEqual({
      gtin: FALSO_LI.texto,
      mpn: FALSO_LI.texto,
      id_externo: 0,
      sku: 'abc-1',
      ncm: '61091000',
    });
    expect(fixtureJson('/v1/produto/', 200, { objects: [produto] })).toEqual({
      objects: [
        { gtin: FALSO_LI.texto, mpn: FALSO_LI.texto, id_externo: 0, sku: 'abc-1', ncm: '61091000' },
      ],
    });
    for (const caminho of ['/v1/categoria/', '/v1/marca/']) {
      expect(
        fixtureJson(caminho, 200, { objects: [{ id: 7, id_externo: 'EXT-9' }] }),
        caminho,
      ).toEqual({ objects: [{ id: 7, id_externo: FALSO_LI.texto }] });
    }
    expect(
      fixtureJson('/v1/grades/6062/', 200, {
        id: 6062,
        id_externo: 'EXT-1',
        variacoes: [{ id: 31, id_externo: 'EXT-2' }],
      }),
    ).toEqual({
      id: 6062,
      id_externo: FALSO_LI.texto,
      variacoes: [{ id: 31, id_externo: FALSO_LI.texto }],
    });
    // NEAR-MISS: what carries nothing stays as captured, so a corpus whose values are all
    // empty is unchanged by the rule.
    expect(
      fixtureJson('/v1/produto/1', 200, { gtin: '', mpn: null, id_externo: null, sku: 'abc-1' }),
    ).toEqual({ gtin: '', mpn: null, id_externo: null, sku: 'abc-1' });
    // NEAR-MISS: the log keeps a catalogue body whole (behind the regex layer), as before.
    expect(logJson('/v1/produto/1', 200, produto)).toEqual(produto);
  });

  it('fimDeTrechoDaCamadaDeDigitosLi: where the digit layer strikes first, and only there', () => {
    // EQUAL: each kind the layer masks, at its own end.
    expect(fimDeTrechoDaCamadaDeDigitosLi(CPF)).toBe(11);
    expect(fimDeTrechoDaCamadaDeDigitosLi(`ab-${CPF}-x`)).toBe(14);
    expect(fimDeTrechoDaCamadaDeDigitosLi(CNPJ)).toBe(14);
    expect(fimDeTrechoDaCamadaDeDigitosLi(`/${CNPJ_LETRA}`)).toBe(15);
    expect(fimDeTrechoDaCamadaDeDigitosLi(`${CNPJ}-${CPF}`)).toBe(14);
    expect(fimDeTrechoDaCamadaDeDigitosLi(`${CPF}-${CNPJ}`)).toBe(11);
    // NEAR-MISS: bad check digits, a longer digit run, a shape-only hit, nothing at all.
    for (const t of [
      CPF_INVALIDO,
      CNPJ_LETRA_INVALIDO,
      `${CPF}0`,
      `0${CNPJ}`,
      `${CPF.slice(0, 3)}.${CPF.slice(3, 6)}.${CPF.slice(6, 9)}-${CPF.slice(9)}`,
      'abc-1',
      '',
    ]) {
      expect(fimDeTrechoDaCamadaDeDigitosLi(t), t).toBeNull();
    }
    // It answers exactly when the layer itself masks a bare run.
    for (const t of [CPF, CNPJ, CNPJ_LETRA, CPF_INVALIDO, `${CPF}0`, 'abc-1']) {
      const soDigitos = mascararTexto(t, { digitos: true }).mascarados;
      const semDigitos = mascararTexto(t, { digitos: false }).mascarados;
      expect(fimDeTrechoDaCamadaDeDigitosLi(t) !== null, t).toBe(soDigitos > semDigitos);
    }
  });

  it('every configuration label is faked in a fixture (situacao, envio, pagamento; list and detail) and kept in the log', () => {
    for (const caminho of ['/v1/situacao/', '/v1/envio/', '/v1/pagamento/']) {
      const corpo = { objects: [{ codigo: 'x_1', nome: 'Rotulo Exemplo' }] };
      expect(fixtureJson(caminho, 200, corpo), caminho).toEqual({
        objects: [{ codigo: 'x_1', nome: FALSO_LI.texto }],
      });
      expect(logJson(caminho, 200, corpo), caminho).toEqual(corpo);
    }
    for (const caminho of ['/v1/envio/3', '/v1/pagamento/3']) {
      expect(fixtureJson(caminho, 200, { nome: 'Rotulo Exemplo' }), caminho).toEqual({
        nome: FALSO_LI.texto,
      });
    }
  });

  it('the depth cap holds inside a denied subtree too, in a 2xx walk and in an error walk', () => {
    let fundo: unknown = 'x';
    for (let i = 0; i < 40; i++) fundo = { a: fundo };
    for (const saida of [
      logJson('/v1/pedido/165', 200, { cliente: fundo }),
      fixtureJson('/v1/pedido/165', 200, { cliente: fundo }),
      logJson('/v1/pedido/165', 400, { cliente: fundo }),
      fixtureJson('/v1/pedido/165', 400, { cliente: fundo }),
    ]) {
      // The root plus levels 1..32 of the denied subtree; level 33 is one refused leaf.
      expect(profundidadeJson(JSON.stringify(saida))).toBe(33);
    }
  });

  it('digit-layer exemptions: a valid-check 11-digit run is KEPT under token, decimal and uriRecurso, masked under sku', () => {
    const uri = `/api/v1/pedido/${CPF}`;
    expect(
      logJson('/v1/pedido/165', 200, {
        id_externo: CPF,
        valor_total: CPF,
        resource_uri: uri,
        itens: [{ sku: CPF }],
      }),
    ).toEqual({
      id_externo: CPF,
      valor_total: CPF,
      resource_uri: uri,
      itens: [{ sku: '<redacted:cpf>' }],
    });
  });

  it('error walk: a NEGATIVE number with 8 or more integer digits is dropped like a positive one', () => {
    const corpo = { a: -12_345_678, b: -1_234_567 };
    expect(logJson('/v1/pedido/1', 400, corpo)).toEqual({ a: REDIGIDO, b: -1_234_567 });
    expect(fixtureJson('/v1/pedido/1', 400, corpo)).toEqual({ a: 0, b: -1_234_567 });
  });

  it('error walk: a denied credential key drops even a numeric code; the same value under codigo stays', () => {
    const valor = '123';
    const corpo = {
      token: valor,
      Token: valor,
      access_key: valor,
      authorization_code: valor,
      transacao_id: valor,
      codigo: valor,
    };
    expect(logJson('/v1/pedido/1', 400, corpo)).toEqual({
      token: REDIGIDO,
      Token: REDIGIDO,
      access_key: REDIGIDO,
      authorization_code: REDIGIDO,
      transacao_id: REDIGIDO,
      codigo: valor,
    });
  });
});

/* -------------------------------------------------------------------------- */
/*        uriRecurso: the /v1/ form and the grade option form (step 10)        */
/* -------------------------------------------------------------------------- */

describe('uriRecurso — the /v1/ form and the grade option form (step 10)', () => {
  const uri = (v: string) => passaPredicadoLi('uriRecurso', v);
  const CPF_PONTUADO = `${CPF.slice(0, 3)}.${CPF.slice(3, 6)}.${CPF.slice(6, 9)}-${CPF.slice(9)}`;
  const CNPJ_PONTUADO = `${CNPJ.slice(0, 2)}.${CNPJ.slice(2, 5)}.${CNPJ.slice(5, 8)}/${CNPJ.slice(8, 12)}-${CNPJ.slice(12)}`;

  const recusadas = (valores: readonly string[]) => {
    for (const v of valores) expect(uri(v), JSON.stringify(v)).toBe(false);
  };

  it('kept: /api/v1/ and /v1/, each with or without one trailing slash, and the option form under both', () => {
    for (const v of [
      '/api/v1/categoria/7645875',
      '/api/v1/categoria/7645875/',
      '/v1/categoria/7645875',
      '/v1/categoria/7645875/',
      '/api/v1/grades/6062',
      '/v1/grades/6062/',
      '/api/v1/situacao/pedido/165',
      '/v1/situacao/pedido/165',
      '/api/v1/grade/6062/variacao/37097',
      '/api/v1/grade/6062/variacao/37097/',
      '/v1/grade/6062/variacao/37097',
      '/v1/grade/6062/variacao/37097/',
    ]) {
      expect(uri(v), v).toBe(true);
    }
  });

  it('refused: a letter, a sign, a space or nothing where an id goes', () => {
    recusadas([
      '/v1/categoria/abc',
      '/v1/categoria/12a',
      '/v1/categoria/None',
      '/v1/categoria/-1',
      '/v1/categoria/1.5',
      '/v1/categoria/ 1',
      '/v1/categoria/1 ',
      '/v1/categoria/',
      '/v1/categoria',
      '/v1/grade/6062/variacao/3709x',
      '/v1/grade/x/variacao/37097',
      '/v1/grade/6062/variacao/',
      '/v1/grade//variacao/37097',
      '/api/v1/grade/6062/variacao/None',
    ]);
  });

  it('refused: an e-mail or a name anywhere in the path', () => {
    recusadas([
      `/v1/categoria/${PII_FALSA.email}`,
      `/v1/${PII_FALSA.email}/1`,
      `/api/v1/categoria/1/${PII_FALSA.email}`,
      `/v1/grade/1/variacao/${PII_FALSA.email}`,
      `/v1/categoria/${PII_FALSA.nome}`,
      `/v1/${PII_FALSA.nome}/1`,
      `/v1/categoria/${encodeURIComponent(PII_FALSA.nome)}`,
      `/v1/grade/1/${encodeURIComponent(PII_FALSA.nome)}/2`,
      '/v1/Fulano/1',
      '/v1/joão/1',
      '/v1/fulano-de-tal/1',
      '/v1/fulano.tal/1',
    ]);
  });

  it('refused: a CPF or a CNPJ written with its punctuation, and a letter-bearing CNPJ', () => {
    recusadas([
      `/v1/categoria/${CPF_PONTUADO}`,
      `/v1/categoria/${CNPJ_PONTUADO}`,
      `/v1/categoria/${CNPJ_LETRA}`,
      `/v1/grade/1/variacao/${CPF_PONTUADO}`,
      `/v1/grade/${CNPJ_PONTUADO}/variacao/1`,
      `/api/v1/grade/1/variacao/${CNPJ_LETRA}`,
    ]);
  });

  it('refused: a query string or a fragment, on either prefix and on the option form', () => {
    recusadas([
      '/v1/categoria/1?id_externo=1',
      `/v1/categoria/1/?email=${PII_FALSA.email}`,
      '/api/v1/categoria/1?limit=1',
      '/v1/categoria/1?',
      '/v1/categoria/1#x',
      '/v1/grade/1/variacao/2?x=1',
      '/api/v1/grade/1/variacao/2/?id_externo=1',
    ]);
  });

  it('refused: a host, a scheme or a protocol-relative URL, even the Loja Integrada origin', () => {
    recusadas([
      `${ORIGEM_LI}/v1/categoria/1`,
      `${ORIGEM_LI}/api/v1/categoria/1`,
      `${ORIGEM_LI}/api/v1/grade/1/variacao/2`,
      'https://loja.invalid/v1/categoria/1',
      '//loja.invalid/v1/categoria/1',
      'loja.invalid/v1/categoria/1',
      'http://loja.invalid/v1/grade/1/variacao/2',
    ]);
  });

  it('refused: the shape near-misses (version, prefix, doubled or extra segments, the option form spelled otherwise)', () => {
    recusadas([
      '/v2/categoria/1',
      '/api/v2/categoria/1',
      '/api/categoria/1',
      'v1/categoria/1',
      'api/v1/categoria/1',
      '/api/api/v1/categoria/1',
      '/api/v1/categoria//1',
      '/v1//categoria/1',
      '/v1/categoria/1//',
      '/v1/categoria/1/2',
      '/v1/../categoria/1',
      '/V1/categoria/1',
      '/v1/Categoria/1',
      '/v1/categoria/1\n',
      '/v1/grades/1/variacao/2',
      '/v1/grade/1/variacoes/2',
      '/v1/categoria/1/variacao/2',
      '/v1/variacao/2/grade/1',
      '/v1/grade/1/variacao/2/3',
      '/v1/grade/1/2',
    ]);
  });

  it('refused: another word before /v1/, and the option form with either word misspelled', () => {
    recusadas([
      '/apix/v1/categoria/1',
      '/loja/v1/categoria/1',
      '/fulano/v1/categoria/1',
      '/x/v1/grade/1/variacao/2',
      '/v1/grade/1/variacaoes/2',
      '/v1/grade/1/variacaox/2',
      '/v1/grade/1/variaca/2',
      '/api/v1/grade/1/opcao/2',
      '/v1/gradex/1/variacao/2',
      '/v1/grad/1/variacao/2',
    ]);
  });

  it('the fixture profile keeps the /v1/ and option URIs of a catalogue body, and fakes each near-miss', () => {
    expect(
      fixtureJson('/v1/categoria/', 200, {
        objects: [
          { id: 7, resource_uri: '/v1/categoria/7', categoria_pai: '/v1/categoria/3/' },
          {
            id: 8,
            resource_uri: '/v1/categoria/8?id_externo=1',
            categoria_pai: `/v1/categoria/${PII_FALSA.email}`,
          },
        ],
      }),
    ).toEqual({
      objects: [
        { id: 7, resource_uri: '/v1/categoria/7', categoria_pai: '/v1/categoria/3/' },
        { id: 8, resource_uri: FALSO_LI.texto, categoria_pai: FALSO_LI.texto },
      ],
    });
    expect(
      fixtureJson('/v1/grades/6062/', 200, {
        id: 6062,
        resource_uri: '/api/v1/grades/6062',
        variacoes: [
          { id: 1, grade: '/api/v1/grades/6062', resource_uri: '/api/v1/grade/6062/variacao/1' },
          { id: 2, grade: '/v1/grades/6062/', resource_uri: '/v1/grade/6062/variacao/2/' },
          { id: 3, grade: '/api/v1/grades/89x6', resource_uri: '/api/v1/grade/6062/variacao/3x' },
        ],
      }),
    ).toEqual({
      id: 6062,
      resource_uri: '/api/v1/grades/6062',
      variacoes: [
        { id: 1, grade: '/api/v1/grades/6062', resource_uri: '/api/v1/grade/6062/variacao/1' },
        { id: 2, grade: '/v1/grades/6062/', resource_uri: '/v1/grade/6062/variacao/2/' },
        { id: 3, grade: FALSO_LI.texto, resource_uri: FALSO_LI.texto },
      ],
    });
  });

  it('the log profile keeps an estrutural /v1/ resource_uri and redacts its query-string near-miss', () => {
    expect(logJson('/v1/pedido/165', 200, { resource_uri: '/v1/pedido/165' })).toEqual({
      resource_uri: '/v1/pedido/165',
    });
    expect(
      logJson('/v1/pedido/165', 200, { resource_uri: `/v1/pedido/165?email=${PII_FALSA.email}` }),
    ).toEqual({ resource_uri: REDIGIDO });
  });
});

/* -------------------------------------------------------------------------- */
/*            The restore snapshot body (the write engine, step 7)            */
/* -------------------------------------------------------------------------- */

describe('corpoDeRestauracaoLi — the estrutural walk, whole; null wherever it cannot be faithful', () => {
  const EMAIL_ALVO = 'comprador@exemplo.invalid';
  const PEDIDO_165 = {
    numero: 165,
    situacao: { codigo: 'pedido_pago', id: 4, nome: 'Pedido pago' },
    data_modificacao: '2026-10-13T16:30:32.706',
    cliente: { nome: 'Comprador de Teste', email: EMAIL_ALVO, cpf: CPF },
    endereco_entrega: { endereco: 'Rua de Teste', cep: '01310-100' },
    envios: [{ id: 801, objeto: 'PJ258408772BR', prazo: 5 }],
  };
  const restauracao = (corpo: unknown, caminho = '/v1/pedido/165/', status = 200) =>
    corpoDeRestauracaoLi({ caminho, status, texto: JSON.stringify(corpo) });

  it('a pedido: situação, envio ids and tracking codes survive; the buyer does not', () => {
    const corpo = restauracao(PEDIDO_165);
    expect(corpo).toMatchObject({
      numero: 165,
      situacao: { codigo: 'pedido_pago', id: 4, nome: REDIGIDO },
      envios: [{ id: 801, objeto: 'PJ258408772BR', prazo: 5 }],
      cliente: { nome: REDIGIDO, email: REDIGIDO, cpf: REDIGIDO },
      endereco_entrega: { endereco: REDIGIDO, cep: REDIGIDO },
    });
    expect(JSON.stringify(corpo)).not.toContain('Comprador');
    expect(JSON.stringify(corpo)).not.toContain(CPF);
  });

  it('EQUAL pair: it is the log walk itself — the same JSON the call line would show, before any cut', () => {
    const texto = JSON.stringify(PEDIDO_165);
    const linha = redigirCorpo({ caminho: '/v1/pedido/165/', status: 200, corpo: texto }, 'log');
    expect(JSON.stringify(restauracao(PEDIDO_165))).toBe(linha.trecho);
  });

  it('⚠️ NEAR-MISS: never cut at 2 KB — a body the call line truncates comes back WHOLE', () => {
    const envios = Array.from({ length: 200 }, (_, i) => ({
      id: 1000 + i,
      objeto: `PJ${String(i)}BR`,
    }));
    const corpo = restauracao({ ...PEDIDO_165, envios });
    expect(bytesUtf8(JSON.stringify(corpo))).toBeGreaterThan(2048);
    expect((corpo as { envios: unknown[] }).envios).toHaveLength(200);
  });

  it.each([
    ['a catalogue path other than the stock detail', '/v1/produto/1', 200],
    ['a configuration path', '/v1/situacao', 200],
    ['a webhook path', '/webhooks/v1/pedido', 200],
    ['a non-2xx answer', '/v1/pedido/165/', 404],
  ])('⚠️ NEAR-MISS: %s ⇒ null', (_caso, caminho, status) => {
    expect(restauracao(PEDIDO_165, caminho, status)).toBeNull();
  });

  it('⚠️ NEAR-MISS: nesting deeper than 256, a body over the log cap, an empty or non-JSON body ⇒ null', () => {
    let fundo: unknown = 1;
    for (let i = 0; i < 257; i++) fundo = [fundo];
    expect(restauracao({ ...PEDIDO_165, x: fundo })).toBeNull();
    // 256 deep still parses (the walk itself redacts below its own cap).
    let raso: unknown = 1;
    for (let i = 0; i < 255; i++) raso = [raso];
    expect(restauracao({ x: raso })).not.toBeNull();
    const grande = { ...PEDIDO_165, x: 'a'.repeat(LIMITE_ANALISE_BYTES.log) };
    expect(restauracao(grande)).toBeNull();
    expect(corpoDeRestauracaoLi({ caminho: '/v1/pedido/165/', status: 200, texto: '' })).toBeNull();
    expect(
      corpoDeRestauracaoLi({ caminho: '/v1/pedido/165/', status: 200, texto: '<html>x</html>' }),
    ).toBeNull();
  });

  it('is total: odd JSON never throws', () => {
    for (const texto of ['null', '"x"', '[]', '{}', '1', 'true', `"${'x'.repeat(10_000)}"`]) {
      expect(() =>
        corpoDeRestauracaoLi({ caminho: '/v1/pedido/165/', status: 200, texto }),
      ).not.toThrow();
    }
  });
});

describe('corpoDeRestauracaoLi — the stock detail (step 12): byte-faithful, or null', () => {
  const CAMINHO_ESTOQUE = '/v1/produto_estoque/7001';
  /** A row no default could produce: negative, unmanaged, other situações, row id ≠ product id. */
  const DETALHE = {
    gerenciado: false,
    id: 97001,
    produto: '/api/v1/produto/7001',
    quantidade: -4,
    quantidade_disponivel: -6,
    quantidade_reservada: 2,
    resource_uri: '/api/v1/produto_estoque/7001',
    situacao_em_estoque: 3,
    situacao_sem_estoque: 0,
  };
  const restaurar = (corpo: unknown, caminho = CAMINHO_ESTOQUE, status = 200) =>
    corpoDeRestauracaoLi({ caminho, status, texto: JSON.stringify(corpo) });
  const folha = (corpo: unknown, chave: string) =>
    (corpo as Record<string, unknown> | null)?.[chave];

  it('EQUAL pair: the public document’s stock example comes back byte for byte, key order included', () => {
    const ex = exemplo('GET /v1/produto_estoque/{produto_id}');
    const texto = JSON.stringify(ex.corpo);
    expect(JSON.stringify(corpoDeRestauracaoLi({ caminho: ex.caminho, status: 200, texto }))).toBe(
      texto,
    );
  });

  it('EQUAL pair: a negative, unmanaged row comes back byte for byte — the quantity and the reservation verbatim', () => {
    const corpo = restaurar(DETALHE);
    expect(JSON.stringify(corpo)).toBe(JSON.stringify(DETALHE));
    expect(folha(corpo, 'quantidade')).toBe(-4);
    expect(folha(corpo, 'quantidade_reservada')).toBe(2);
    expect(folha(corpo, 'quantidade_disponivel')).toBe(-6);
    expect(folha(corpo, 'id')).toBe(97001);
  });

  it('⚠️ NEAR-MISS: the values are the row’s own — a reservation of 2 is not read as 0, nor 0 as 2', () => {
    expect(folha(restaurar(DETALHE), 'quantidade_reservada')).not.toBe(0);
    expect(folha(restaurar({ ...DETALHE, quantidade_reservada: 0 }), 'quantidade_reservada')).toBe(
      0,
    );
    expect(folha(restaurar({ ...DETALHE, quantidade: 5 }), 'quantidade')).toBe(5);
  });

  it('EQUAL pair: a value the walk keeps unchanged rides as sent — a quoted quantity stays text, `null` stays `null`', () => {
    const quoted = restaurar({ ...DETALHE, quantidade: '5' });
    expect(folha(quoted, 'quantidade')).toBe('5');
    const nulo = restaurar({ ...DETALHE, quantidade_disponivel: null });
    expect(nulo).not.toBeNull();
    expect(folha(nulo, 'quantidade_disponivel')).toBeNull();
    // Whitespace in the text is not part of the value: the parsed body, serialised.
    const texto = JSON.stringify(DETALHE, null, 2);
    expect(
      JSON.stringify(corpoDeRestauracaoLi({ caminho: CAMINHO_ESTOQUE, status: 200, texto })),
    ).toBe(JSON.stringify(DETALHE));
  });

  it.each([
    ['a situação as text (`"-1"`)', { situacao_sem_estoque: '-1' }],
    ['a quantity as an object', { quantidade: { valor: 3 } }],
    ['a quantity as an array', { quantidade: [3] }],
    ['a product URI with a host', { produto: 'https://api.awsli.com.br/api/v1/produto/7001' }],
    ['`gerenciado` as text', { gerenciado: 'true' }],
  ])(
    '⚠️ NEAR-MISS: a keep-list leaf the walk would ALTER — %s ⇒ null, never a `<redacted>` leaf',
    (_c, over) => {
      expect(restaurar({ ...DETALHE, ...over })).toBeNull();
    },
  );

  it.each(['quantidade_reservada', 'id', 'quantidade', 'situacao_sem_estoque'])(
    '⚠️ NEAR-MISS: a keep-list leaf MISSING (`%s`) ⇒ null',
    (ausente) => {
      const corpo: Record<string, unknown> = { ...DETALHE };
      delete corpo[ausente];
      expect(restaurar(corpo)).toBeNull();
    },
  );

  it('an UNKNOWN extra leaf keeps its KEY with a `<redacted>` value (nested ones too); the nine stay verbatim', () => {
    const corpo = restaurar({
      ...DETALHE,
      prazo_novo: 4,
      contato: { email: 'contato@exemplo.invalid', nome: 'Contato de Teste' },
    });
    expect(corpo).not.toBeNull();
    expect(folha(corpo, 'prazo_novo')).toBe(REDIGIDO);
    expect(folha(corpo, 'contato')).toEqual({ email: REDIGIDO, nome: REDIGIDO });
    expect(JSON.stringify(corpo)).not.toContain('exemplo.invalid');
    for (const [chave, valor] of Object.entries(DETALHE)) expect(folha(corpo, chave)).toBe(valor);
  });

  it.each([
    ['a product detail', '/v1/produto/7001'],
    ['the stock LIST', '/v1/produto_estoque'],
    [
      'the slash form (the store answers it alike; the engine never asks it)',
      '/v1/produto_estoque/7001/',
    ],
    ['a leading zero', '/v1/produto_estoque/07001'],
    ['`;`-joined ids', '/v1/produto_estoque/1;2'],
    ['a `/set/` subset', '/v1/produto_estoque/set/1'],
    ['a query', '/v1/produto_estoque/7001?x=1'],
    ['a price detail', '/v1/produto_preco/7001'],
    ['a category', '/v1/categoria/1'],
    ['a brand', '/v1/marca/1'],
    ['a grade', '/v1/grades/1'],
    ['an image', '/v1/produto_imagem/1'],
  ])('⚠️ NEAR-MISS: %s (`%s`) with a valid stock body ⇒ null', (_c, caminho) => {
    expect(restaurar(DETALHE, caminho)).toBeNull();
  });

  it.each([404, 401, 500, 302])('⚠️ NEAR-MISS: a %s on the detail path ⇒ null', (status) => {
    expect(restaurar(DETALHE, CAMINHO_ESTOQUE, status)).toBeNull();
  });

  it('⚠️ NEAR-MISS: a root that is not an object, or a LIST page on the detail path ⇒ null', () => {
    for (const texto of ['[]', 'null', '1', '"x"', 'true', '', '<html>x</html>']) {
      expect(
        corpoDeRestauracaoLi({ caminho: CAMINHO_ESTOQUE, status: 200, texto }),
        texto,
      ).toBeNull();
    }
    const pagina = {
      meta: { limit: 20, offset: 0, next: null, previous: null, total_count: 1 },
      objects: [DETALHE],
    };
    expect(restaurar(pagina)).toBeNull();
    expect(restaurar([DETALHE])).toBeNull();
  });
});

describe('corpoDeRestauracaoLi — the produto detail (step 13): a byte-faithful projection of nine leaves, or null', () => {
  // Invented values only (`testing/precoLi.ts`'s ranges): no real store data.
  const CAMINHO_PRODUTO = '/v1/produto/1103/';
  /** The nine leaves, in a body order that is NOT the table's, interleaved with extras. */
  const DETALHE = {
    sku: 'SKU-INVENTADO-1103',
    preco_custo: 12.34,
    pai: '/api/v1/produto/1000',
    id: 1103,
    imagens: [{ id: 5, caminho: 'inventada.jpg', principal: true }],
    tipo: 'atributo_opcao',
    ativo: true,
    resource_uri: '/api/v1/produto/1103',
    bloqueado: false,
    removido: false,
    preco_sob_consulta: false,
    preco_cheio: 55.55,
    nome: 'Produto Inventado',
    preco_promocional: 22.22,
  };
  /** What the snapshot must be: the nine, in the body's order, every value verbatim. */
  const PROJECAO = {
    preco_custo: 12.34,
    id: 1103,
    tipo: 'atributo_opcao',
    ativo: true,
    bloqueado: false,
    removido: false,
    preco_sob_consulta: false,
    preco_cheio: 55.55,
    preco_promocional: 22.22,
  };
  const NOVE = [
    'id',
    'tipo',
    'ativo',
    'bloqueado',
    'removido',
    'preco_cheio',
    'preco_promocional',
    'preco_custo',
    'preco_sob_consulta',
  ] as const;
  const restaurar = (corpo: unknown, caminho = CAMINHO_PRODUTO, status = 200) =>
    corpoDeRestauracaoLi({ caminho, status, texto: JSON.stringify(corpo) });
  const folha = (corpo: unknown, chave: string) =>
    (corpo as Record<string, unknown> | null)?.[chave];

  it('EQUAL pair: exactly the nine leaves come back, in the body’s order, byte for byte — every extra key dropped', () => {
    const corpo = restaurar(DETALHE);
    expect(JSON.stringify(corpo)).toBe(JSON.stringify(PROJECAO));
    expect(Object.keys(corpo as object)).toEqual(Object.keys(PROJECAO));
    // The store's own custo rides the line verbatim under the log profile.
    expect(folha(corpo, 'preco_custo')).toBe(12.34);
    for (const extra of ['sku', 'pai', 'imagens', 'resource_uri', 'nome']) {
      expect(Object.hasOwn(corpo as object, extra), extra).toBe(false);
    }
    expect(JSON.stringify(corpo)).not.toContain('Inventad');
    expect(JSON.stringify(corpo)).not.toContain(REDIGIDO);
  });

  it.each([
    ['a null custo', { preco_custo: null }],
    ['a zero promotion', { preco_promocional: 0 }],
    ['a null promotion', { preco_promocional: null }],
    ['a four-decimal custo', { preco_custo: 12.3456 }],
    ['a full price as text', { preco_cheio: '11.00' }],
    ['a four-decimal text promotion', { preco_promocional: '22.2200' }],
    ['the id as text', { id: '1103' }],
    ['a removed, blocked, inactive product', { removido: true, bloqueado: true, ativo: false }],
    ['another tipo', { tipo: 'normal' }],
    ['a price shown on request', { preco_sob_consulta: true }],
  ])('EQUAL pair: %s rides verbatim', (_c, over) => {
    const corpo = restaurar({ ...DETALHE, ...over });
    expect(corpo).not.toBeNull();
    for (const [chave, valor] of Object.entries(over)) expect(folha(corpo, chave)).toBe(valor);
    expect(JSON.stringify(corpo)).toBe(JSON.stringify({ ...PROJECAO, ...over }));
  });

  it('EQUAL pair: whitespace in the text is not part of a value — the parsed body’s projection', () => {
    const texto = JSON.stringify(DETALHE, null, 2);
    expect(
      JSON.stringify(corpoDeRestauracaoLi({ caminho: CAMINHO_PRODUTO, status: 200, texto })),
    ).toBe(JSON.stringify(PROJECAO));
  });

  it.each(NOVE)(
    '⚠️ NEAR-MISS: the leaf `%s` MISSING ⇒ null, never a partial snapshot',
    (ausente) => {
      const corpo: Record<string, unknown> = { ...DETALHE };
      delete corpo[ausente];
      expect(restaurar(corpo)).toBeNull();
    },
  );

  it.each([
    ['a full price as an object', { preco_cheio: {} }],
    ['a full price as an array', { preco_cheio: [1] }],
    ['a full price as a word', { preco_cheio: 'abc' }],
    ['a full price with a comma', { preco_cheio: '1,50' }],
    ['a custo as an object', { preco_custo: { valor: 12.34 } }],
    ['`preco_sob_consulta` as text', { preco_sob_consulta: 'false' }],
    ['`ativo` as a number', { ativo: 0 }],
    ['`ativo` as text', { ativo: 'true' }],
    ['`removido` as text', { removido: 'false' }],
    ['an id with a letter', { id: '1103x' }],
    ['a fractional id', { id: 1103.5 }],
    ['a tipo with a space', { tipo: 'atributo opcao' }],
  ])('⚠️ NEAR-MISS: a leaf the walk would ALTER — %s ⇒ null', (_c, over) => {
    expect(restaurar({ ...DETALHE, ...over })).toBeNull();
  });

  it.each([
    ['the no-slash form', '/v1/produto/1103'],
    ['a leading zero', '/v1/produto/01103/'],
    ['the alias sub-resource', '/v1/produto/1103/alias'],
    ['the produto LIST', '/v1/produto/'],
    ['a query', '/v1/produto/1103/?x=1'],
    ['the price resource', '/v1/produto_preco/1103'],
    ['a price `set/`', '/v1/produto_preco/set/1103'],
    ['the stock detail', '/v1/produto_estoque/1103'],
  ])('⚠️ NEAR-MISS: %s (`%s`) with a valid produto detail ⇒ null', (_c, caminho) => {
    expect(restaurar(DETALHE, caminho)).toBeNull();
  });

  it('⚠️ NEAR-MISS: a stock row on the produto path, and a produto detail on the stock path ⇒ null', () => {
    const linhaEstoque = {
      gerenciado: true,
      id: 91103,
      produto: '/api/v1/produto/1103',
      quantidade: 3,
      quantidade_disponivel: 1,
      quantidade_reservada: 2,
      resource_uri: '/api/v1/produto_estoque/1103',
      situacao_em_estoque: 0,
      situacao_sem_estoque: -1,
    };
    expect(restaurar(linhaEstoque, CAMINHO_PRODUTO)).toBeNull();
    expect(restaurar(DETALHE, '/v1/produto_estoque/1103')).toBeNull();
    // Anti-vacuity: each body on its own path is a snapshot.
    expect(restaurar(linhaEstoque, '/v1/produto_estoque/1103')).not.toBeNull();
    expect(restaurar(DETALHE, CAMINHO_PRODUTO)).not.toBeNull();
  });

  it.each([404, 401, 500, 302])('⚠️ NEAR-MISS: a %s on the produto path ⇒ null', (status) => {
    expect(restaurar(DETALHE, CAMINHO_PRODUTO, status)).toBeNull();
  });

  it('⚠️ NEAR-MISS: a root that is not an object, or a LIST page on the produto path ⇒ null', () => {
    for (const texto of ['[]', 'null', '1', '"x"', 'true', '', '<html>x</html>']) {
      expect(
        corpoDeRestauracaoLi({ caminho: CAMINHO_PRODUTO, status: 200, texto }),
        texto,
      ).toBeNull();
    }
    const pagina = {
      meta: { limit: 20, offset: 0, next: null, previous: null, total_count: 1 },
      objects: [DETALHE],
    };
    expect(restaurar(pagina)).toBeNull();
    expect(restaurar([DETALHE])).toBeNull();
  });

  it('the profile pair: the fixture profile FAKES the custo; the log excerpt and the restore line keep it', () => {
    const texto = JSON.stringify(DETALHE);
    const fixture = redigirCorpo(
      { caminho: CAMINHO_PRODUTO, status: 200, corpo: texto },
      'fixture',
    );
    if (!fixture.ok) throw new TypeError(`fixture recusada: ${fixture.motivo}`);
    expect(fixture.politica).toBe('catalogo');
    // FAKED, not dropped and not redacted: a number of the same type, the fixture fake's 0.
    expect(folha(fixture.corpo, 'preco_custo')).toBe(0);
    expect(CHAVES_FALSAS_CATALOGO_LI.has('preco_custo')).toBe(true);
    const log = redigirCorpo({ caminho: CAMINHO_PRODUTO, status: 200, corpo: texto }, 'log');
    expect(log.politica).toBe('catalogo');
    expect(folha(JSON.parse(String(log.trecho)), 'preco_custo')).toBe(12.34);
    expect(folha(restaurar(DETALHE), 'preco_custo')).toBe(12.34);
  });

  it('is total: odd JSON never throws', () => {
    for (const texto of ['null', '"x"', '[]', '{}', '1', 'true', `"${'x'.repeat(10_000)}"`]) {
      expect(() =>
        corpoDeRestauracaoLi({ caminho: CAMINHO_PRODUTO, status: 200, texto }),
      ).not.toThrow();
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                     The listing writes (master plan step 11)                */
/* -------------------------------------------------------------------------- */

describe('mascararTokensDeUrlLi — the token of a signed URL', () => {
  it.each([
    ['a plain query', 'https://f.invalid/a?alt=media&token=SEGREDO-1&x=2', '&x=2'],
    ['the first parameter', 'https://f.invalid/a?token=SEGREDO-1', 'token=<redacted>'],
    ['a JSON-escaped ampersand', 'a?alt=media\\u0026token=SEGREDO-1"', '\\u0026token=<redacted>"'],
    ['a JSON-escaped equals sign', 'a?token\\u003dSEGREDO-1', 'token\\u003d<redacted>'],
    ['an HTML ampersand', 'a?alt=media&amp;token=SEGREDO-1&amp;x', '&amp;token=<redacted>&amp;x'],
    ['a percent-encoded URL', 'x%3Falt%3Dmedia%26token%3DSEGREDO-1', '%26token%3D<redacted>'],
    ['an encoded value, whole', 'a?token=SEG%2DREDO-1 b', 'token=<redacted> b'],
    ['another case, kept as written', 'a?Token=SEGREDO-1', 'a?Token=<redacted>'],
    ['a longer name, kept as written', 'a?pageToken%3dSEGREDO-1', 'a?pageToken%3d<redacted>'],
  ])('%s', (_caso, texto, fica) => {
    const m = mascararTokensDeUrlLi(texto);
    expect(m.texto).toContain(fica);
    expect(m.texto).not.toMatch(/SEG|REDO/);
    expect(m.mascarados).toBe(1);
  });

  it.each(['o token da sorte', 'tokens: 3', 'a?alt=media&x=1'])('near-miss: %j stays', (texto) => {
    expect(mascararTokensDeUrlLi(texto)).toEqual({ texto, mascarados: 0 });
  });

  it('a catalogue answer’s excerpt masks it, and counts it', () => {
    const corpo = JSON.stringify({ id: 1, descricao_completa: 'x?token=SEGREDO-1&y' });
    const saida = log('/v1/produto/1/', 200, corpo);
    expect(saida.trecho).toBe('{"id":1,"descricao_completa":"x?token=<redacted>&y"}');
    expect(saida.mascarados).toBe(1);
  });

  it.each([
    ['a single quote', "<img src='a?token=SEGREDO-1'>texto", "<img src='a?token=<redacted>'>texto"],
    ['a tag', 'a?token=SEGREDO-1<br>texto', 'a?token=<redacted><br>texto'],
    ['a backslash', 'a?token=SEGREDO-1\\nmais', 'a?token=<redacted>\\nmais'],
  ])('the token ends at %s: what follows it stays', (_caso, texto, fica) => {
    expect(mascararTokensDeUrlLi(texto)).toEqual({ texto: fica, mascarados: 1 });
  });

  it('a token holding a run the digit layer masks is masked whole, before that layer', () => {
    const corpo = JSON.stringify({ id: 1, descricao_completa: 'x?token=AB12345-678CD&y' });
    const saida = log('/v1/produto/1/', 200, corpo);
    expect(saida.trecho).toBe('{"id":1,"descricao_completa":"x?token=<redacted>&y"}');
    expect(saida.mascarados).toBe(1);
  });

  it('near-miss: the same run outside a token is still masked by the digit layer', () => {
    const corpo = JSON.stringify({ id: 1, descricao_completa: 'cep 12345-678 x?token=AB&y' });
    const saida = log('/v1/produto/1/', 200, corpo);
    expect(saida.trecho).toBe(
      '{"id":1,"descricao_completa":"cep <redacted:cep> x?token=<redacted>&y"}',
    );
    expect(saida.mascarados).toBe(2);
  });
});

describe('corpoDeRestauracaoProdutoLi — a listing write’s snapshot of the product detail', () => {
  const CAMINHO = '/v1/produto/1001/';
  /** Invented. Every leaf of the full projection, between two that it drops. */
  const DETALHE = {
    data_criacao: '2026-01-01T00:00:00',
    id: 1001,
    tipo: 'atributo',
    sku: 'SKU-A',
    nome: 'Camiseta inventada',
    apelido: 'camiseta-inventada',
    url: 'https://loja.invalid/camiseta-inventada',
    mpn: null,
    ncm: 61091000,
    gtin: '',
    url_video_youtube: null,
    ativo: false,
    removido: false,
    bloqueado: false,
    peso: '0.200',
    altura: 5,
    largura: 10,
    profundidade: 10,
    marca: '/api/v1/marca/5',
    pai: null,
    grades: ['/api/v1/grades/7'],
    variacoes: [],
    filhos: ['/api/v1/produto/1002'],
    categorias: ['/api/v1/categoria/3'],
    destaque: false,
    usado: false,
    id_externo: 'ext-1',
    produto_id_anymarket: null,
    produto_id_sku_anymarket: 'am-1',
    tags: ['verão', { nome: 'estranha', filhos: [1, null] }],
    seo: '/api/v1/seo/None',
    seo_title: 'Título só da loja',
    seo_description: 'Descrição só da loja',
    production_type: 'own',
    icms_origin_code: 0,
    preco_cheio: '55.5500',
    preco_promocional: null,
    preco_custo: 'abc',
    preco_sob_consulta: false,
    estoque_gerenciado: true,
    estoque_quantidade: 3,
    estoque_situacao_em_estoque: 0,
    estoque_situacao_sem_estoque: -1,
    descricao_completa: `<p>fone ${PII_FALSA.telefone}, "aspas" e https://f.invalid/a?token=publico</p>`,
    imagens: [
      { id: 5101, caminho: 'a.jpg?alt=media&token=x', posicao: '0', principal: true, grande: 'g' },
      { id: 5102, caminho: null },
    ],
    resource_uri: '/api/v1/produto/1001',
  };
  const foto = (
    over: Record<string, unknown>,
    projecao: 'completo' | 'imagens' = 'completo',
    caminho = CAMINHO,
    status = 200,
  ) =>
    corpoDeRestauracaoProdutoLi(
      { caminho, status, texto: JSON.stringify({ ...DETALHE, ...over }) },
      projecao,
    );
  const FOTOS = [
    { id: 5101, caminho: 'a.jpg', posicao: '0', principal: true },
    { id: 5102, caminho: null },
  ];
  /** `completo` of `{ ...DETALHE, ...over }`, serialised, as if nothing in it were masked. */
  const comoLido = (over: Record<string, unknown>) => {
    const { data_criacao: _d, resource_uri: _u, imagens: _i, ...folhas } = { ...DETALHE, ...over };
    return JSON.stringify({ ...folhas, imagens: FOTOS });
  };

  it('`completo`: every listed leaf as the store holds it but its URL token, in the table’s order, and the photos projected', () => {
    const descricao = DETALHE.descricao_completa.replace('token=publico', 'token=<redacted>');
    expect(descricao).not.toBe(DETALHE.descricao_completa);
    expect(JSON.stringify(foto({}))).toBe(comoLido({ descricao_completa: descricao }));
  });

  it('`imagens`: the id and the photos, nothing else', () => {
    expect(foto({}, 'imagens')).toEqual({ id: 1001, imagens: FOTOS });
  });

  it('`imagens` is the same whatever token the leaves it drops carry', () => {
    const over = {
      descricao_completa: 'x?token=SEGREDO-1',
      tags: [{ 'a?token=SEGREDO-2': 1, 'a?token=SEGREDO-3': 2 }],
    };
    expect(JSON.stringify(foto(over, 'imagens'))).toBe(
      JSON.stringify({ id: 1001, imagens: FOTOS }),
    );
  });

  it('a URL token in the description is masked in each encoding, and nothing else of it moves', () => {
    const descricao = [
      '<p><img src="https://f.invalid/a?alt=media&token=SEGREDO-1"></p>',
      'https://f.invalid/b%3Falt%3Dmedia%26token%3DSEGREDO-2',
      'https://f.invalid/c?token\\u003DSEGREDO-3 fim',
    ].join(' ');
    const saida = foto({ descricao_completa: descricao });
    const mascarada = [
      '<p><img src="https://f.invalid/a?alt=media&token=<redacted>"></p>',
      'https://f.invalid/b%3Falt%3Dmedia%26token%3D<redacted>',
      'https://f.invalid/c?token\\u003D<redacted> fim',
    ].join(' ');
    expect(JSON.stringify(saida)).toBe(comoLido({ descricao_completa: mascarada }));
    expect(JSON.stringify(saida)).not.toContain('SEGREDO');
  });

  it('a token nested in a list or an object, or in another text leaf, is masked too', () => {
    const saida = foto({
      tags: ['verão', { nome: 'x?token=SEGREDO-4', filhos: [1, null, 'y&token=SEGREDO-5'] }],
      seo_description: 'veja https://f.invalid/d?token=SEGREDO-6',
      url: 'https://loja.invalid/p?token=SEGREDO-7&ref=1',
    });
    expect(saida).toHaveProperty('tags', [
      'verão',
      { nome: 'x?token=<redacted>', filhos: [1, null, 'y&token=<redacted>'] },
    ]);
    expect(saida).toHaveProperty('seo_description', 'veja https://f.invalid/d?token=<redacted>');
    expect(saida).toHaveProperty('url', 'https://loja.invalid/p?token=<redacted>&ref=1');
    expect(JSON.stringify(saida)).not.toContain('SEGREDO');
  });

  it('a token named in another case is masked and its name keeps its spelling; near-miss: the lowercase one', () => {
    const over = (t: (segredo: string) => string) => ({
      descricao_completa: `c Token=${t('1')} e token=${t('2')}`,
      seo_description: `https://f.invalid/x?X-Security-Token=${t('3')}&X-Date=1`,
      url: `https://loja.invalid/p?pageToken=${t('4')}`,
    });
    const saida = JSON.stringify(foto(over((n) => `SEGREDO-${n}`)));
    expect(saida).toBe(comoLido(over(() => '<redacted>')));
    expect(saida).toContain('"c Token=<redacted> e token=<redacted>"');
    expect(saida).not.toContain('SEGREDO');
  });

  it('the product id is masked under both projections; near-miss: a number or a plain text id stays', () => {
    for (const projecao of ['completo', 'imagens'] as const) {
      expect(foto({ id: 'x?token=SEGREDO-1' }, projecao)).toHaveProperty(
        'id',
        'x?token=<redacted>',
      );
      expect(foto({ id: 1001 }, projecao)).toHaveProperty('id', 1001);
      expect(foto({ id: 'meutoken-1001' }, projecao)).toHaveProperty('id', 'meutoken-1001');
    }
    expect(JSON.stringify(foto({ id: 'x?token=SEGREDO-1' }, 'imagens'))).toBe(
      JSON.stringify({ id: 'x?token=<redacted>', imagens: FOTOS }),
    );
  });

  it('every string of a photo has its URL token masked, under both projections; near-miss: plain ones stay', () => {
    const comToken = {
      id: 'f?token=SEGREDO-1',
      caminho: 'a.jpg?x=1&token=SEGREDO-2',
      posicao: 'https://f.invalid/a?token=SEGREDO-3',
      principal: 'g&Token=SEGREDO-4',
    };
    const mascarada = {
      id: 'f?token=<redacted>',
      caminho: 'a.jpg',
      posicao: 'https://f.invalid/a?token=<redacted>',
      principal: 'g&Token=<redacted>',
    };
    const simples = { id: 7, caminho: 'p/token-a.jpg', posicao: '3', principal: true };
    const palavras = { id: 'meutoken', caminho: 'tokens.jpg', posicao: 'tokens', principal: 'x' };
    for (const projecao of ['completo', 'imagens'] as const) {
      const saida = JSON.stringify(foto({ imagens: [comToken, simples, palavras] }, projecao));
      expect(saida).toContain(`"imagens":${JSON.stringify([mascarada, simples, palavras])}}`);
      expect(saida).not.toContain('SEGREDO');
    }
  });

  it('a token in a KEY is masked where the key stood; an own `__proto__` key stays one', () => {
    const tags = [
      { antes: 0, 'a?token=SEGREDO-8': 1, depois: 2 },
      JSON.parse('{"__proto__": "x?token=SEGREDO-9"}') as unknown,
    ];
    const saida = JSON.stringify(foto({ tags }));
    expect(saida).toContain(
      '"tags":[{"antes":0,"a?token=<redacted>":1,"depois":2},{"__proto__":"x?token=<redacted>"}]',
    );
    expect(saida).not.toContain('SEGREDO');
  });

  it.each([
    ['two keys with different tokens', { 'a?token=SEGREDO-1': 1, 'a?token=SEGREDO-2': 2 }],
    ['a key and its own masked text', { 'a?token=SEGREDO-1': 1, 'a?token=<redacted>': 2 }],
  ])('%s in ONE object mask alike: no snapshot', (_caso, objeto) => {
    expect(foto({ tags: [objeto] })).toBeNull();
    expect(foto({ grades: [{ nivel: objeto }] })).toBeNull();
  });

  it('near-miss: the same keys in two objects, or masking apart, still make one', () => {
    const separadas = foto({ tags: [{ 'a?token=SEGREDO-1': 1 }, { 'a?token=SEGREDO-2': 2 }] });
    expect(separadas).toHaveProperty('tags', [
      { 'a?token=<redacted>': 1 },
      { 'a?token=<redacted>': 2 },
    ]);
    const distintas = foto({ tags: [{ 'a?token=SEGREDO-1': 1, 'b?token=SEGREDO-2': 2 }] });
    expect(distintas).toHaveProperty('tags', [
      { 'a?token=<redacted>': 1, 'b?token=<redacted>': 2 },
    ]);
    const outraCaixa = foto({ tags: [{ 'a?Token=SEGREDO-1': 1, 'a?token=SEGREDO-2': 2 }] });
    expect(outraCaixa).toHaveProperty('tags', [
      { 'a?Token=<redacted>': 1, 'a?token=<redacted>': 2 },
    ]);
  });

  it.each([
    [
      'a file name',
      'fotos/a.jpg?token=SEGREDO-1',
      'fotos/a.jpg?token=<redacted>',
      'fotos/token-a.jpg',
    ],
    ['a plural', 'token=SEGREDO-1 e 3', 'token=<redacted> e 3', 'tokens: 3'],
    ['a longer word', 'meutoken=SEGREDO-1', 'meutoken=<redacted>', 'meutoken de sorte'],
    [
      'a plain description',
      '<p>a?token=SEGREDO-1</p>',
      '<p>a?token=<redacted></p>',
      '<p>Camiseta de algodão, "aspas" & mais</p>',
    ],
  ])(
    '%s: a token is masked in every leaf and key, the near-miss stays byte-identical',
    (_caso, comToken, mascarado, quase) => {
      const folhas = (t: string) => ({ descricao_completa: t, seo_title: t, tags: [{ [t]: t }] });
      expect(JSON.stringify(foto(folhas(comToken)))).toBe(comoLido(folhas(mascarado)));
      expect(JSON.stringify(foto(folhas(quase)))).toBe(comoLido(folhas(quase)));
    },
  );

  it('an absent key stays absent; `imagens` null stays null, and an empty list empty', () => {
    const { nome: _nome, imagens: _imagens, ...semDuas } = DETALHE;
    const saida = corpoDeRestauracaoProdutoLi(
      { caminho: CAMINHO, status: 200, texto: JSON.stringify(semDuas) },
      'completo',
    );
    expect(saida).not.toHaveProperty('nome');
    expect(saida).not.toHaveProperty('imagens');
    expect(foto({ imagens: null }, 'imagens')).toEqual({ id: 1001, imagens: null });
    expect(foto({ imagens: [] }, 'imagens')).toEqual({ id: 1001, imagens: [] });
  });

  it.each([
    ['the photos are not a list', { imagens: 'x' }],
    ['a photo is not an object', { imagens: [5101] }],
    ['a photo’s leaf is an object', { imagens: [{ id: 5101, caminho: {} }] }],
  ])('%s: null, under both projections', (_caso, over) => {
    expect(foto(over)).toBeNull();
    expect(foto(over, 'imagens')).toBeNull();
  });

  it.each([
    [
      'a percent-encoded query',
      'fotos/a.jpg%3Falt%3Dmedia%26token%3DSEGREDO-1',
      'fotos/a.jpg%3Falt%3Dmedia%26token%3D<redacted>',
    ],
    ['a bare parameter', 'fotos/a.jpg&token=SEGREDO-1', 'fotos/a.jpg&token=<redacted>'],
    ['near-miss: an ordinary name', 'fotos/token-a.jpg', 'fotos/token-a.jpg'],
  ])('a photo path with %s keeps everything but a token', (_caso, caminho, fica) => {
    for (const projecao of ['completo', 'imagens'] as const) {
      expect(foto({ imagens: [{ id: 5101, caminho }] }, projecao)).toMatchObject({
        imagens: [{ id: 5101, caminho: fica }],
      });
    }
  });

  it('a 300 KB description: the photos alone still make a snapshot, and the whole product too', () => {
    const grande = { descricao_completa: 'a'.repeat(300_000) };
    expect(foto(grande, 'imagens')).toEqual({ id: 1001, imagens: FOTOS });
    expect(foto(grande)).not.toBeNull();
  });

  it('near-miss: a body over the analysis limit makes none', () => {
    expect(foto({ descricao_completa: 'a'.repeat(1_100_000) }, 'imagens')).toBeNull();
  });

  it.each([
    ['a non-2xx', CAMINHO, 404],
    ['the no-slash form', '/v1/produto/1001', 200],
    ['the list', '/v1/produto/', 200],
    ['the stock detail', '/v1/produto_estoque/1001', 200],
  ])('%s: null', (_caso, caminho, status) => {
    expect(foto({}, 'completo', caminho, status)).toBeNull();
  });

  it('nested as deep as the serialiser writes: kept; one level deeper: null', () => {
    const aninhado = (n: number) => JSON.parse('['.repeat(n) + ']'.repeat(n)) as unknown;
    expect(serializarValorLi(foto({ tags: aninhado(31) }))).not.toContain('<fundo>');
    expect(foto({ tags: aninhado(31) })).not.toBeNull();
    expect(foto({ tags: aninhado(32) })).toBeNull();
  });

  it.each(['', '<html>x</html>', '[]', '"x"', '{"id": '])('%j is no product: null', (texto) => {
    const e = { caminho: CAMINHO, status: 200, texto };
    expect(corpoDeRestauracaoProdutoLi(e, 'completo')).toBeNull();
  });
});
