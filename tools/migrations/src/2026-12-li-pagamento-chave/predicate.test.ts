import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ESTADO_PEDIDO, INTEGRACAO_TIPO } from '@delfrance/schemas';
import {
  CAMPOS_DO_PAGAMENTO,
  CAMPOS_DO_PEDIDO,
  CLASSE_PAGAMENTO_LI,
  VEREDITO_PEDIDO_LI,
  avaliarPedidoLi,
  classificarPagamentoLi,
  ehContaLi,
  identidadePedidoLi,
  montarLinhaPedidoLi,
  pedidoDoPagamentoLi,
  pedidoEncerrado,
  resumirPagamentoLi,
  type ClassePagamentoLi,
  type ResumoPagamentoLi,
} from './predicate';

/** An independent sha256, so a key is never checked against the helper it pins. */
const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

const CONTA = 'C1';
const CONTAS_LI: ReadonlySet<string> = new Set([CONTA]);
/** The corpus id of order 165 of conta C1: `sha256("lojaIntegradaC1-165")`. */
const PEDIDO_ID = sha256('lojaIntegradaC1-165');
const CHAVE_NULA = sha256('integracao/C1-null');
const chave = (id: string) => sha256(`integracao/C1-${id}`);
/** A legacy auto id: 64 lowercase hex, indistinguishable in shape from a digest. */
const AUTO_ID = sha256('1733140000000000-random20chars-xxxxxx');

describe('ehContaLi', () => {
  it('is the exact stored tipo', () => {
    expect(ehContaLi({ tipo: INTEGRACAO_TIPO.lojaIntegrada })).toBe(true);
    expect(ehContaLi({ tipo: INTEGRACAO_TIPO.mercadoLivre })).toBe(false);
    expect(ehContaLi({ tipo: String(INTEGRACAO_TIPO.lojaIntegrada) })).toBe(false);
    expect(ehContaLi({})).toBe(false);
  });
});

describe('identidadePedidoLi — is the importer’s pedido', () => {
  it('EQUAL pair: both stored ref spellings and a numeric or decimal numero name the same pedido', () => {
    for (const ref of ['documents/integracao/C1', 'integracao/C1']) {
      for (const numero of ['165', 165]) {
        expect(
          identidadePedidoLi(PEDIDO_ID, { integracaoPedidoOuterRef: ref, numero }, CONTAS_LI),
          `${ref} ${String(numero)}`,
        ).toEqual({ tipo: 'importado', contaId: CONTA });
      }
    }
  });

  it('⚠️ NEAR-MISS: a pedido of the conta whose id is not the digest is `fora-do-importador`', () => {
    const ref = 'documents/integracao/C1';
    for (const [pedidoId, numero] of [
      [sha256('lojaIntegradaC1-166'), '165'], // another order's id
      [AUTO_ID, '165'], // a manual pedido
      [PEDIDO_ID, '0165'], // never folded into 165
      [PEDIDO_ID, null],
    ] as const) {
      expect(
        identidadePedidoLi(pedidoId, { integracaoPedidoOuterRef: ref, numero }, CONTAS_LI),
        `${pedidoId} ${String(numero)}`,
      ).toEqual({ tipo: 'fora-do-importador', contaId: CONTA });
    }
  });

  it('a pedido of another channel, another collection or a conta that is not Loja Integrada is out', () => {
    for (const ref of [
      'documents/integracao/C2', // not in the Loja Integrada set (a Mercado Livre conta)
      'documents/int_frete/C1',
      null,
      undefined,
      '',
    ]) {
      expect(
        identidadePedidoLi(PEDIDO_ID, { integracaoPedidoOuterRef: ref, numero: '165' }, CONTAS_LI),
        String(ref),
      ).toBeNull();
    }
  });
});

describe('classificarPagamentoLi — can the importer reach it?', () => {
  it("`canonico`: at the key of its own stored id — the master plan's vector included", () => {
    expect(sha256('integracao/CONTA1-69291176')).toBe(
      '39d4d6a7a8bbe3ec98fa3c0564f3c2974228ee2cc306a03ad6e6ef091b115178',
    );
    expect(
      classificarPagamentoLi(
        '39d4d6a7a8bbe3ec98fa3c0564f3c2974228ee2cc306a03ad6e6ef091b115178',
        { id: '69291176' },
        'CONTA1',
      ),
    ).toBe(CLASSE_PAGAMENTO_LI.canonico);
  });

  it('EQUAL pair: a numeric stored id at its key is as reachable as its decimal string', () => {
    expect(classificarPagamentoLi(chave('123'), { id: '123' }, CONTA)).toBe(
      CLASSE_PAGAMENTO_LI.canonico,
    );
    expect(classificarPagamentoLi(chave('123'), { id: 123 }, CONTA)).toBe(
      CLASSE_PAGAMENTO_LI.canonico,
    );
  });

  it('`chave-nula-legada`: no stored id, at the legacy `integracao/<conta>-null` key', () => {
    for (const dados of [{ id: null }, {}, { id: '' }]) {
      expect(classificarPagamentoLi(CHAVE_NULA, dados, CONTA), JSON.stringify(dados)).toBe(
        CLASSE_PAGAMENTO_LI.chaveNulaLegada,
      );
    }
  });

  it('⚠️ NEAR-MISS: another conta’s null key, its other spellings and an auto id are `sem-id`', () => {
    for (const docId of [
      AUTO_ID,
      sha256('integracao/C2-null'),
      sha256('documents/integracao/C1-null'),
      sha256('/documents/integracao/C1-null'),
      sha256('integracao/C1-'),
    ]) {
      expect(classificarPagamentoLi(docId, { id: null }, CONTA), docId).toBe(
        CLASSE_PAGAMENTO_LI.semId,
      );
    }
  });

  it('`id-fora-da-chave`: a usable id at any other key — another conta, the Mercado Livre spelling, an auto id', () => {
    for (const docId of [
      AUTO_ID,
      sha256('integracao/C2-5'),
      sha256('/documents/integracao/C1-5'),
      chave('6'),
    ]) {
      expect(classificarPagamentoLi(docId, { id: '5' }, CONTA), docId).toBe(
        CLASSE_PAGAMENTO_LI.idForaDaChave,
      );
    }
  });

  it("⚠️ NEAR-MISS: `'0123'` beside the key of 123 is `id-invalido` — never folded into 123", () => {
    expect(classificarPagamentoLi(chave('123'), { id: '0123' }, CONTA)).toBe(
      CLASSE_PAGAMENTO_LI.idInvalido,
    );
  });

  it("an id no imported payment carries is `id-invalido` — the STRING `'null'` at the null key too", () => {
    for (const id of ['0', 0, ' 5', '  ', '5.0', 'null', true, { id: 5 }]) {
      expect(classificarPagamentoLi(CHAVE_NULA, { id }, CONTA), JSON.stringify(id)).toBe(
        CLASSE_PAGAMENTO_LI.idInvalido,
      );
    }
  });
});

function resumo(
  classe: ClassePagamentoLi,
  over: Partial<ResumoPagamentoLi> = {},
): ResumoPagamentoLi {
  return {
    docId: `${classe}-doc`,
    classe,
    chaveDoId: null,
    idArmazenado: null,
    valor: 100,
    status_pagamento: null,
    forma_de_pagamento: null,
    temMetodoPagamento: false,
    ...over,
  };
}

describe('avaliarPedidoLi — what the first re-import would do', () => {
  const { canonico, chaveNulaLegada, semId, idForaDaChave, idInvalido } = CLASSE_PAGAMENTO_LI;

  it('`ok`: no pagamento, or only canonical ones', () => {
    expect(avaliarPedidoLi([])).toBe(VEREDITO_PEDIDO_LI.ok);
    expect(avaliarPedidoLi([resumo(canonico)])).toBe(VEREDITO_PEDIDO_LI.ok);
    expect(avaliarPedidoLi([resumo(canonico), resumo(canonico)])).toBe(VEREDITO_PEDIDO_LI.ok);
  });

  it('`risco-duplicacao`: the legacy null key, even beside a canonical document', () => {
    expect(avaliarPedidoLi([resumo(chaveNulaLegada)])).toBe(VEREDITO_PEDIDO_LI.riscoDuplicacao);
    expect(avaliarPedidoLi([resumo(canonico), resumo(chaveNulaLegada)])).toBe(
      VEREDITO_PEDIDO_LI.riscoDuplicacao,
    );
  });

  it('`risco-duplicacao`: non-canonical documents with NO canonical one beside them', () => {
    for (const classe of [semId, idForaDaChave, idInvalido]) {
      expect(avaliarPedidoLi([resumo(classe)]), classe).toBe(VEREDITO_PEDIDO_LI.riscoDuplicacao);
    }
  });

  it('⚠️ NEAR-MISS: a `sem-id` or `id-invalido` document beside a canonical one is `ja-coexistem`, not a risk', () => {
    for (const classe of [semId, idInvalido]) {
      expect(avaliarPedidoLi([resumo(canonico), resumo(classe)]), classe).toBe(
        VEREDITO_PEDIDO_LI.jaCoexistem,
      );
    }
  });

  it("`risco-duplicacao`: an off-key id beside a canonical document of ANOTHER id — the importer reads that id's own key", () => {
    const a = resumirPagamentoLi(chave('1'), { id: '1' }, CONTA);
    const b = resumirPagamentoLi(AUTO_ID, { id: '2' }, CONTA);
    expect([a.classe, b.classe]).toEqual([canonico, idForaDaChave]);
    expect(avaliarPedidoLi([a, b])).toBe(VEREDITO_PEDIDO_LI.riscoDuplicacao);
  });

  it('⚠️ NEAR-MISS: the same off-key id beside the canonical document of ITS OWN id is `ja-coexistem`', () => {
    const a = resumirPagamentoLi(chave('2'), { id: '2' }, CONTA);
    const b = resumirPagamentoLi(AUTO_ID, { id: '2' }, CONTA);
    expect([a.classe, b.classe]).toEqual([canonico, idForaDaChave]);
    expect(avaliarPedidoLi([a, b])).toBe(VEREDITO_PEDIDO_LI.jaCoexistem);
    // One covered and one not is still a risk.
    const c = resumirPagamentoLi(sha256('outro-auto-id'), { id: '3' }, CONTA);
    expect(avaliarPedidoLi([a, b, c])).toBe(VEREDITO_PEDIDO_LI.riscoDuplicacao);
  });
});

describe('resumirPagamentoLi — the key the importer reads for the stored id', () => {
  it('is the document id for a canonical document, and that id’s key for an off-key one', () => {
    expect(resumirPagamentoLi(chave('7'), { id: 7 }, CONTA).chaveDoId).toBe(chave('7'));
    expect(resumirPagamentoLi(AUTO_ID, { id: '7' }, CONTA).chaveDoId).toBe(chave('7'));
  });

  it('⚠️ NEAR-MISS: an empty or unusable id has NO key — never the key of a folded id', () => {
    for (const id of [null, undefined, '', '0', '07', 'null']) {
      expect(resumirPagamentoLi(CHAVE_NULA, { id }, CONTA).chaveDoId, String(id)).toBeNull();
    }
  });
});

describe('pedidoEncerrado', () => {
  it('is `finalizado` or `cancelado`, exactly', () => {
    expect(pedidoEncerrado(ESTADO_PEDIDO.finalizado)).toBe(true);
    expect(pedidoEncerrado(ESTADO_PEDIDO.cancelado)).toBe(true);
    for (const estado of [ESTADO_PEDIDO.pago, 'Finalizado', null, undefined]) {
      expect(pedidoEncerrado(estado), String(estado)).toBe(false);
    }
  });
});

describe('pedidoDoPagamentoLi — the group walk’s scope', () => {
  it('only a root `pedidos/{id}/pagamentos/{pagId}`', () => {
    expect(pedidoDoPagamentoLi('pedidos/p1/pagamentos/x')).toBe('p1');
    for (const path of [
      'pedidos/p1/pagamento/x', // the legacy singular: the importer never reads it
      'outros/p1/pagamentos/x',
      'a/b/pedidos/p1/pagamentos/x',
      'pedidos/p1/pagamentos',
    ]) {
      expect(pedidoDoPagamentoLi(path), path).toBeNull();
    }
  });
});

describe('montarLinhaPedidoLi', () => {
  it('carries the pedido, its verdict and every pagamento', () => {
    const pagamentos = [resumo(CLASSE_PAGAMENTO_LI.semId)];
    expect(
      montarLinhaPedidoLi(
        `pedidos/${PEDIDO_ID}`,
        CONTA,
        { numero: '165', estado: ESTADO_PEDIDO.finalizado, valorCobrado: 100 },
        pagamentos,
      ),
    ).toEqual({
      pedidoPath: `pedidos/${PEDIDO_ID}`,
      contaId: CONTA,
      numero: '165',
      estado: ESTADO_PEDIDO.finalizado,
      encerrado: true,
      valorCobrado: 100,
      veredito: VEREDITO_PEDIDO_LI.riscoDuplicacao,
      pagamentos,
    });
  });
});

/** Every key a function reads from `dados`, recorded through a Proxy. */
function camposLidos(dados: Record<string, unknown>, ler: (d: Record<string, unknown>) => void) {
  const lidos = new Set<string>();
  ler(
    new Proxy(dados, {
      get(alvo, chaveLida, receptor) {
        if (typeof chaveLida === 'string') lidos.add(chaveLida);
        return Reflect.get(alvo, chaveLida, receptor) as unknown;
      },
    }),
  );
  return lidos;
}

describe('CAMPOS_DO_PEDIDO / CAMPOS_DO_PAGAMENTO — the projections of the two walks', () => {
  /** A whole stored pedido, with the heavy maps the projection must drop. */
  const pedidoCompleto: Record<string, unknown> = {
    integracaoPedidoOuterRef: 'documents/integracao/C1',
    numero: '165',
    estado: ESTADO_PEDIDO.pago,
    valorCobrado: 100,
    itens: { P1: [{ quantidade: 2 }] },
    freteInicial: { valor: 10 },
    clientePedidoOuterRef: 'documents/clientes/x',
  };
  const pagamentoCompleto: Record<string, unknown> = {
    id: '5',
    valor: 100,
    status_pagamento: 1,
    forma_de_pagamento: '17',
    metodoPagamentoOuterRef: 'documents/metodo_pgto/m1',
    cartao: { cAut: 'x' },
    ultimaModificacao: 1,
  };

  function lerPedido(d: Record<string, unknown>): void {
    expect(identidadePedidoLi(PEDIDO_ID, d, CONTAS_LI)).not.toBeNull();
    montarLinhaPedidoLi('p', CONTA, d, []);
  }

  it('lists exactly the fields the decision and the report read — none missing, none dead', () => {
    expect([...camposLidos(pedidoCompleto, lerPedido)].sort()).toEqual(
      [...CAMPOS_DO_PEDIDO].sort(),
    );
    expect(
      [...camposLidos(pagamentoCompleto, (d) => resumirPagamentoLi(AUTO_ID, d, CONTA))].sort(),
    ).toEqual([...CAMPOS_DO_PAGAMENTO].sort());
  });

  it('EQUAL: the projected documents give the same identity, line and resumo as the whole ones', () => {
    const projetar = (d: Record<string, unknown>, campos: readonly string[]) =>
      Object.fromEntries(campos.filter((c) => c in d).map((c) => [c, d[c]]));
    const pedido = projetar(pedidoCompleto, CAMPOS_DO_PEDIDO);
    const pagamento = projetar(pagamentoCompleto, CAMPOS_DO_PAGAMENTO);
    expect(identidadePedidoLi(PEDIDO_ID, pedido, CONTAS_LI)).toEqual(
      identidadePedidoLi(PEDIDO_ID, pedidoCompleto, CONTAS_LI),
    );
    expect(montarLinhaPedidoLi('p', CONTA, pedido, [])).toEqual(
      montarLinhaPedidoLi('p', CONTA, pedidoCompleto, []),
    );
    expect(resumirPagamentoLi(AUTO_ID, pagamento, CONTA)).toEqual(
      resumirPagamentoLi(AUTO_ID, pagamentoCompleto, CONTA),
    );
  });

  it('⚠️ NEAR-MISS: a projection one field short silently changes the answer', () => {
    // Drop `numero` and every imported pedido reads as `fora-do-importador`, with nothing failing.
    const semNumero = { ...pedidoCompleto, numero: undefined };
    expect(identidadePedidoLi(PEDIDO_ID, pedidoCompleto, CONTAS_LI)?.tipo).toBe('importado');
    expect(identidadePedidoLi(PEDIDO_ID, semNumero, CONTAS_LI)?.tipo).toBe('fora-do-importador');
  });
});
