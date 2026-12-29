import { describe, expect, it } from 'vitest';
import {
  SHOPEE_ITEM_STATUS_WRITABLE,
  SHOPEE_UNLIST_MAX_ITEMS,
} from '@delfrance/integrations-shopee';
import { ACAO_STATUS_ANUNCIO } from '@delfrance/schemas';

import { MSG_BODY_INVALIDO } from '../produtos/corpoImportacao';
import {
  CODIGO_ACAO_INVALIDA,
  CODIGO_SELECAO_EXCEDE_LIMITE,
  CODIGO_SELECAO_INVALIDA,
  MSG_CATEGORY_ID_INVALIDO,
  MSG_CONFIRMAR_CRIACAO_INCERTA_INVALIDO,
  MSG_CONFIRMAR_SEGUNDO_ANUNCIO_INVALIDO,
  MSG_CONVERTER_INVALIDO,
  MSG_CRIACAO_INCERTA_ADOTA_INVALIDO,
  MSG_CRIACAO_INCERTA_ADOTA_SEM_ATESTACAO,
  MSG_CRIACAO_INCERTA_ADOTA_SEM_LINK,
  MSG_LINK_EXIGE_UM_PRODUTO,
  MSG_BAIXAR_PRECO_INVALIDO,
  MSG_CONFIRMAR_RECRIAR_INVALIDO,
  MSG_CRIAR_KIT_NATIVO_COM_OUTRA_ACAO,
  MSG_CRIAR_KIT_NATIVO_INVALIDO,
  MSG_OPCOES_DE_KIT_EXCLUSIVAS,
  MSG_PRODUTO_ID_INVALIDO,
  MSG_RECRIAR_INVALIDO,
  MSG_RECRIAR_SEM_LINK,
  MSG_SELECAO_INVALIDA,
  MSG_STATUS_PUBLICACAO,
  corpoDeErroAnuncioStatus,
  lerCorpoAnuncioStatus,
  lerCorpoPublicar,
  lerCorpoReverificar,
  naoDocId,
} from './corpoPublicacao';

const INT_A = 'int-1';
const PRODUTO = 'prod-1';
const LINK = 'link-1';

/** Os quatro valores que `.doc(id)` não pode receber de um corpo. */
const IDS_RECUSADOS: readonly unknown[] = ['', 'a/b', 'a/b/c', '.', '..', 7, null, {}, []];

/** Ids estranhos mas LEGÍTIMOS — o near-miss de cada recusa acima. */
const IDS_ACEITOS: readonly string[] = ['-', '0', 'a.b', '...', 'a-b_c', 'A'.repeat(200)];

describe('naoDocId', () => {
  it('recusa o vazio, o separador e os dois nomes relativos', () => {
    for (const v of ['', 'a/b', 'a/b/c', '.', '..']) {
      expect(naoDocId(v), JSON.stringify(v)).toBe(true);
    }
  });

  it('recusa qualquer coisa que não seja string, inclusive as VERDADEIRAS', () => {
    // Um não-string que por acaso é truthy passa por um guarda `!valor` e só
    // estoura lá dentro do `.doc(id)` — um 500 para o que é erro do cliente.
    for (const v of [7, {}, [], true, () => 1]) {
      expect(naoDocId(v), JSON.stringify(v) ?? String(v)).toBe(true);
    }
  });

  it('⚠️ NEAR-MISS: um ponto NO MEIO, três pontos e um hífen sozinho são ids válidos', () => {
    // A recusa é dos nomes relativos EXATOS: alargá-la para `includes('.')`
    // deixaria de aceitar ids que o Firestore aceita perfeitamente.
    for (const v of IDS_ACEITOS) expect(naoDocId(v), v).toBe(false);
  });
});

describe('lerCorpoPublicar', () => {
  it('lê os três campos e aplica os padrões (os três de kit do passo 19 e a confirmação do #1911 incluídos)', () => {
    const lido = lerCorpoPublicar({ integracaoId: INT_A, produtoId: PRODUTO });

    expect(lido.ok).toBe(true);
    if (!lido.ok) return;
    expect(lido.valor).toEqual({
      integracaoId: INT_A,
      produtoId: PRODUTO,
      linkDocId: null,
      status: SHOPEE_ITEM_STATUS_WRITABLE.normal,
      categoryId: null,
      principal: null,
      recriar: false,
      converterEmKit: false,
      // #1912: ABSENT ⇒ false — no first-kit-create intent (the CLI's).
      criarKitNativo: false,
      confirmarSegundoAnuncio: false,
      confirmarCriacaoIncerta: false,
      // #1911 batch-B review (§I1): ABSENT ⇒ null — the bare attestation.
      criacaoIncertaAdota: null,
      confirmarRecriarVariacoes: null,
      baixarPreco: false,
    });
  });

  it('confirmarRecriarVariacoes: a assinatura (sha256 em hex) passa; true, texto qualquer ou maiúsculas é 400', () => {
    const ler = (extra: Record<string, unknown>) =>
      lerCorpoPublicar({ integracaoId: INT_A, produtoId: PRODUTO, ...extra });
    const assinatura = 'a1'.repeat(32);

    const boa = ler({ confirmarRecriarVariacoes: assinatura, baixarPreco: true });
    expect(boa.ok && boa.valor).toMatchObject({
      confirmarRecriarVariacoes: assinatura,
      baixarPreco: true,
    });
    // Um `true` confirmaria um resumo que ninguém leu.
    for (const v of [true, '', 'sim', assinatura.toUpperCase(), `${assinatura}0`, 1]) {
      const lido = ler({ confirmarRecriarVariacoes: v });
      expect(lido.ok, String(v)).toBe(false);
      if (!lido.ok) expect(lido.erro).toBe(MSG_CONFIRMAR_RECRIAR_INVALIDO);
    }
    const texto = ler({ baixarPreco: 'true' });
    expect(texto.ok).toBe(false);
    if (!texto.ok) expect(texto.erro).toBe(MSG_BAIXAR_PRECO_INVALIDO);
  });

  it('(#1912) criarKitNativo: true sozinho vale; junto com linkDocId, recriar ou converterEmKit é 400; não-booleano é 400', () => {
    const so = lerCorpoPublicar({ integracaoId: INT_A, produtoId: PRODUTO, criarKitNativo: true });
    expect(so.ok && so.valor.criarKitNativo).toBe(true);
    for (const extra of [
      { linkDocId: 'L1' },
      { recriar: true, linkDocId: 'L1' },
      { converterEmKit: true },
    ]) {
      const lido = lerCorpoPublicar({
        integracaoId: INT_A,
        produtoId: PRODUTO,
        criarKitNativo: true,
        ...extra,
      });
      expect(lido.ok, JSON.stringify(extra)).toBe(false);
      if (!lido.ok) expect(lido.erro).toBe(MSG_CRIAR_KIT_NATIVO_COM_OUTRA_ACAO);
    }
    // NEAR-MISS: false beside a link is just "no intent".
    expect(
      lerCorpoPublicar({
        integracaoId: INT_A,
        produtoId: PRODUTO,
        criarKitNativo: false,
        linkDocId: 'L1',
      }).ok,
    ).toBe(true);
    const ruim = lerCorpoPublicar({
      integracaoId: INT_A,
      produtoId: PRODUTO,
      criarKitNativo: 'sim',
    });
    expect(ruim.ok).toBe(false);
    if (!ruim.ok) expect(ruim.erro).toBe(MSG_CRIAR_KIT_NATIVO_INVALIDO);
  });

  it('um corpo que não é objeto simples é a MESMA frase do JSON malformado', () => {
    for (const body of [null, [1], 'x', 7]) {
      const lido = lerCorpoPublicar(body);
      expect(lido.ok, JSON.stringify(body) ?? 'null').toBe(false);
      if (lido.ok) continue;
      expect(lido.erro).toBe(MSG_BODY_INVALIDO);
    }
  });

  it('integracaoId e produtoId são obrigatórios', () => {
    for (const nome of ['integracaoId', 'produtoId']) {
      const corpo: Record<string, unknown> = { integracaoId: INT_A, produtoId: PRODUTO };
      delete corpo[nome];
      const lido = lerCorpoPublicar(corpo);
      expect(lido.ok, nome).toBe(false);
      if (lido.ok) continue;
      expect(lido.erro).toBe(`${nome} é obrigatório.`);
    }
  });

  it('⛔ todo id inutilizável é recusado ANTES de qualquer `.doc(id)`', () => {
    for (const v of IDS_RECUSADOS) {
      const lido = lerCorpoPublicar({ integracaoId: INT_A, produtoId: v });
      expect(lido.ok, JSON.stringify(v) ?? 'null').toBe(false);
      if (lido.ok) continue;
      // Um ausente/null cai na frase de obrigatório; os demais na de id.
      expect(v === null ? `produtoId é obrigatório.` : MSG_PRODUTO_ID_INVALIDO).toBe(lido.erro);
    }
  });

  it('a frase de id inválido tem UMA grafia, montada pelo próprio construtor', () => {
    // `MSG_PRODUTO_ID_INVALIDO` é derivada de `msgIdInvalido('produtoId')`; se
    // alguém escrever a segunda cópia à mão, esta igualdade quebra.
    const lido = lerCorpoPublicar({ integracaoId: INT_A, produtoId: 'a/b' });
    expect(lido.ok).toBe(false);
    if (lido.ok) return;
    expect(lido.erro).toBe(MSG_PRODUTO_ID_INVALIDO);
    expect(MSG_PRODUTO_ID_INVALIDO).toContain('produtoId');
  });

  it('linkDocId ausente e linkDocId null são os dois "sem recorte"', () => {
    for (const body of [
      { integracaoId: INT_A, produtoId: PRODUTO },
      { integracaoId: INT_A, produtoId: PRODUTO, linkDocId: null },
    ]) {
      const lido = lerCorpoPublicar(body);
      expect(lido.ok).toBe(true);
      if (!lido.ok) continue;
      expect(lido.valor.linkDocId).toBeNull();
    }
  });

  it('um linkDocId PRESENTE e inutilizável é recusado', () => {
    const lido = lerCorpoPublicar({ integracaoId: INT_A, produtoId: PRODUTO, linkDocId: '' });
    expect(lido.ok).toBe(false);
    if (lido.ok) return;
    expect(lido.erro).toContain('linkDocId');
  });

  it('status aceita os DOIS graváveis e recusa o resto', () => {
    for (const status of [SHOPEE_ITEM_STATUS_WRITABLE.normal, SHOPEE_ITEM_STATUS_WRITABLE.unlist]) {
      const lido = lerCorpoPublicar({ integracaoId: INT_A, produtoId: PRODUTO, status });
      expect(lido.ok, status).toBe(true);
      if (!lido.ok) continue;
      expect(lido.valor.status).toBe(status);
    }
  });

  it('⛔ nenhuma dobra de caixa: `normal` minúsculo é RECUSADO, não convertido', () => {
    // `'normal'` não é `'NORMAL'` neste fio; converter aqui mandaria à Shopee um
    // valor que ela recusa depois de dizer ao operador que o pedido estava bom.
    for (const status of ['normal', 'Unlist', 'DELETED', '', 1, true]) {
      const lido = lerCorpoPublicar({ integracaoId: INT_A, produtoId: PRODUTO, status });
      expect(lido.ok, JSON.stringify(status)).toBe(false);
      if (lido.ok) continue;
      expect(lido.erro).toBe(MSG_STATUS_PUBLICACAO);
    }
  });

  it('status null cai no padrão NORMAL, como o ausente', () => {
    const lido = lerCorpoPublicar({ integracaoId: INT_A, produtoId: PRODUTO, status: null });
    expect(lido.ok).toBe(true);
    if (!lido.ok) return;
    expect(lido.valor.status).toBe(SHOPEE_ITEM_STATUS_WRITABLE.normal);
  });

  it('categoryId opcional: ausente e null viram null, e um inteiro positivo passa', () => {
    expect(lerCorpoPublicar({ integracaoId: INT_A, produtoId: PRODUTO })).toMatchObject({
      valor: { categoryId: null },
    });
    expect(
      lerCorpoPublicar({ integracaoId: INT_A, produtoId: PRODUTO, categoryId: null }),
    ).toMatchObject({ valor: { categoryId: null } });
    expect(
      lerCorpoPublicar({ integracaoId: INT_A, produtoId: PRODUTO, categoryId: 100017 }),
    ).toMatchObject({ valor: { categoryId: 100017 } });
  });

  it('⛔ um categoryId em STRING é recusado, nunca coagido', () => {
    // A mesma regra do `itemId`: um id em string não casa nada no fio nem no
    // índice de categorias, e a coerção é o defeito, não a conveniência.
    for (const v of ['100017', 0, -1, 1.5, Number.NaN, {}]) {
      const lido = lerCorpoPublicar({ integracaoId: INT_A, produtoId: PRODUTO, categoryId: v });
      expect(lido.ok, JSON.stringify(v)).toBe(false);
      if (lido.ok) continue;
      expect(lido.erro).toBe(MSG_CATEGORY_ID_INVALIDO);
    }
  });
});

describe('lerCorpoPublicar — os campos de kit nativo (passo 19, R-a)', () => {
  const base = { integracaoId: INT_A, produtoId: PRODUTO };

  function recusa(body: Record<string, unknown>): string {
    const lido = lerCorpoPublicar(body);
    if (lido.ok) throw new Error(`esperava 400, leu ${JSON.stringify(lido.valor)}`);
    return lido.erro;
  }

  it('principal segue a regra de id de documento: ausente/null ⇒ null, um id passa, um separador é recusado', () => {
    expect(lerCorpoPublicar({ ...base, principal: null })).toMatchObject({
      valor: { principal: null },
    });
    expect(lerCorpoPublicar({ ...base, principal: 'comp-a' })).toMatchObject({
      valor: { principal: 'comp-a' },
    });
    for (const v of IDS_RECUSADOS.filter((x) => x !== null)) {
      expect(recusa({ ...base, principal: v }), JSON.stringify(v)).toContain('principal');
    }
  });

  it('recriar e converterEmKit: ausente e null ⇒ false; true e false passam', () => {
    for (const nome of ['recriar', 'converterEmKit'] as const) {
      expect(lerCorpoPublicar({ ...base, [nome]: null }), nome).toMatchObject({
        valor: { [nome]: false },
      });
      expect(lerCorpoPublicar({ ...base, [nome]: false }), nome).toMatchObject({
        valor: { [nome]: false },
      });
    }
    expect(lerCorpoPublicar({ ...base, converterEmKit: true })).toMatchObject({
      valor: { converterEmKit: true, recriar: false },
    });
    expect(lerCorpoPublicar({ ...base, recriar: true, linkDocId: LINK })).toMatchObject({
      valor: { recriar: true, converterEmKit: false, linkDocId: LINK },
    });
  });

  it("(M138) ⛔ um `'true'` em TEXTO (e 1, 'false', {}) é RECUSADO, nunca coagido", () => {
    for (const v of ['true', 'false', 1, 0, {}, []]) {
      expect(recusa({ ...base, recriar: v, linkDocId: LINK }), JSON.stringify(v)).toBe(
        MSG_RECRIAR_INVALIDO,
      );
      expect(recusa({ ...base, converterEmKit: v }), JSON.stringify(v)).toBe(
        MSG_CONVERTER_INVALIDO,
      );
    }
  });

  it('(M139) recriar E converterEmKit juntos ⇒ 400 MSG_OPCOES_DE_KIT_EXCLUSIVAS — uma ação por pedido', () => {
    expect(recusa({ ...base, recriar: true, converterEmKit: true, linkDocId: LINK })).toBe(
      MSG_OPCOES_DE_KIT_EXCLUSIVAS,
    );
    // ⛔ quase-par: um dos dois FALSE explícito não é "juntos".
    expect(
      lerCorpoPublicar({ ...base, recriar: true, converterEmKit: false, linkDocId: LINK }).ok,
    ).toBe(true);
  });

  it('(M175) recriar SEM linkDocId ⇒ 400 MSG_RECRIAR_SEM_LINK — a recriação sempre nomeia o kit', () => {
    expect(recusa({ ...base, recriar: true })).toBe(MSG_RECRIAR_SEM_LINK);
    expect(recusa({ ...base, recriar: true, linkDocId: null })).toBe(MSG_RECRIAR_SEM_LINK);
    // ⛔ quase-par: o converter NÃO exige o link (o despacho escolhe o comum).
    expect(lerCorpoPublicar({ ...base, converterEmKit: true }).ok).toBe(true);
  });
});

describe('lerCorpoPublicar — confirmarSegundoAnuncio (#1911, D15)', () => {
  const base = { integracaoId: INT_A, produtoId: PRODUTO, linkDocId: LINK };

  it('ausente e null ⇒ false; true e false passam como vieram', () => {
    expect(lerCorpoPublicar(base)).toMatchObject({ valor: { confirmarSegundoAnuncio: false } });
    expect(lerCorpoPublicar({ ...base, confirmarSegundoAnuncio: null })).toMatchObject({
      valor: { confirmarSegundoAnuncio: false },
    });
    expect(lerCorpoPublicar({ ...base, confirmarSegundoAnuncio: false })).toMatchObject({
      valor: { confirmarSegundoAnuncio: false },
    });
    expect(lerCorpoPublicar({ ...base, confirmarSegundoAnuncio: true })).toMatchObject({
      valor: { confirmarSegundoAnuncio: true },
    });
  });

  it("⛔ um `'true'` em TEXTO (e 1, 'false', {}) é RECUSADO com a frase do campo, nunca coagido", () => {
    for (const v of ['true', 'false', 1, 0, {}, []]) {
      expect(lerCorpoPublicar({ ...base, confirmarSegundoAnuncio: v }), JSON.stringify(v)).toEqual({
        ok: false,
        erro: MSG_CONFIRMAR_SEGUNDO_ANUNCIO_INVALIDO,
      });
    }
  });

  it('⛔ quase-par: a confirmação não muda nenhum outro campo e não exige linkDocId', () => {
    const sem = lerCorpoPublicar({ integracaoId: INT_A, produtoId: PRODUTO });
    const com = lerCorpoPublicar({
      integracaoId: INT_A,
      produtoId: PRODUTO,
      confirmarSegundoAnuncio: true,
    });
    if (!sem.ok || !com.ok) throw new Error('esperava os dois corpos válidos');
    expect(com.valor).toEqual({ ...sem.valor, confirmarSegundoAnuncio: true });
  });
});

describe('lerCorpoPublicar — confirmarCriacaoIncerta (#1911, D5)', () => {
  const base = { integracaoId: INT_A, produtoId: PRODUTO, linkDocId: LINK };

  it('ausente e null ⇒ false; true e false passam como vieram', () => {
    expect(lerCorpoPublicar(base)).toMatchObject({ valor: { confirmarCriacaoIncerta: false } });
    for (const [v, esperado] of [
      [null, false],
      [false, false],
      [true, true],
    ] as const) {
      expect(lerCorpoPublicar({ ...base, confirmarCriacaoIncerta: v }), String(v)).toMatchObject({
        valor: { confirmarCriacaoIncerta: esperado },
      });
    }
  });

  it("⛔ um `'true'` em TEXTO (e 1, 'false', {}) é RECUSADO com a frase DO CAMPO, nunca coagido", () => {
    for (const v of ['true', 'false', 1, 0, {}, []]) {
      expect(lerCorpoPublicar({ ...base, confirmarCriacaoIncerta: v }), JSON.stringify(v)).toEqual({
        ok: false,
        erro: MSG_CONFIRMAR_CRIACAO_INCERTA_INVALIDO,
      });
    }
    expect(MSG_CONFIRMAR_CRIACAO_INCERTA_INVALIDO).toContain('confirmarCriacaoIncerta');
  });

  it('⛔ quase-par: as duas confirmações são INDEPENDENTES — uma nunca liga a outra', () => {
    const sem = lerCorpoPublicar(base);
    const incerta = lerCorpoPublicar({ ...base, confirmarCriacaoIncerta: true });
    const segundo = lerCorpoPublicar({ ...base, confirmarSegundoAnuncio: true });
    if (!sem.ok || !incerta.ok || !segundo.ok) throw new Error('esperava os três corpos válidos');
    expect(incerta.valor).toEqual({ ...sem.valor, confirmarCriacaoIncerta: true });
    expect(segundo.valor).toEqual({ ...sem.valor, confirmarSegundoAnuncio: true });
  });
});

describe('lerCorpoPublicar — criacaoIncertaAdota (#1911 batch-B review, Lucas §I1)', () => {
  const atestado = { integracaoId: INT_A, produtoId: PRODUTO, linkDocId: LINK };
  const comFlag = { ...atestado, confirmarCriacaoIncerta: true };

  it('a expectativa passa VERBATIM ao lado da atestação: [] (criar), [L] (adotar L) e uma lista longa', () => {
    for (const v of [[], [2500139861], [2500139861, 2500139862], [1, Number.MAX_SAFE_INTEGER]]) {
      const lido = lerCorpoPublicar({ ...comFlag, criacaoIncertaAdota: v });
      expect(lido, JSON.stringify(v)).toMatchObject({
        ok: true,
        valor: { confirmarCriacaoIncerta: true, criacaoIncertaAdota: v },
      });
    }
  });

  it('⛔ quase-par: AUSENTE ⇒ null — o sentido de hoje (a CLI), com ou sem a atestação', () => {
    expect(lerCorpoPublicar(comFlag)).toMatchObject({
      ok: true,
      valor: { confirmarCriacaoIncerta: true, criacaoIncertaAdota: null },
    });
    expect(lerCorpoPublicar(atestado)).toMatchObject({
      ok: true,
      valor: { confirmarCriacaoIncerta: false, criacaoIncertaAdota: null },
    });
  });

  it('nada é deduplicado nem reordenado: o guarda compara a lista como veio', () => {
    const lido = lerCorpoPublicar({ ...comFlag, criacaoIncertaAdota: [9, 3, 9] });
    expect(lido).toMatchObject({ ok: true, valor: { criacaoIncertaAdota: [9, 3, 9] } });
  });

  it('⛔ não é lista de inteiros positivos ⇒ 400 com a frase do campo — null INCLUÍDO (nunca lido como ausente)', () => {
    for (const v of [
      null,
      2500139861,
      '2500139861',
      ['2500139861'],
      [0],
      [-1],
      [1.5],
      [Number.MAX_SAFE_INTEGER + 1],
      [Number.NaN],
      [1, null],
      {},
      true,
    ]) {
      expect(
        lerCorpoPublicar({ ...comFlag, criacaoIncertaAdota: v }),
        JSON.stringify(v) ?? String(v),
      ).toEqual({ ok: false, erro: MSG_CRIACAO_INCERTA_ADOTA_INVALIDO });
    }
    expect(MSG_CRIACAO_INCERTA_ADOTA_INVALIDO).toContain('criacaoIncertaAdota');
  });

  it('⛔ a expectativa SEM confirmarCriacaoIncerta: true ⇒ 400 — ausente, null e false', () => {
    for (const flag of [undefined, null, false]) {
      const corpo = {
        ...atestado,
        ...(flag === undefined ? {} : { confirmarCriacaoIncerta: flag }),
        criacaoIncertaAdota: [],
      };
      expect(lerCorpoPublicar(corpo), String(flag)).toEqual({
        ok: false,
        erro: MSG_CRIACAO_INCERTA_ADOTA_SEM_ATESTACAO,
      });
    }
    expect(MSG_CRIACAO_INCERTA_ADOTA_SEM_ATESTACAO).toContain('confirmarCriacaoIncerta');
  });

  it('⛔ quase-par: a expectativa não liga a outra confirmação nem muda outro campo', () => {
    const sem = lerCorpoPublicar(comFlag);
    const com = lerCorpoPublicar({ ...comFlag, criacaoIncertaAdota: [7] });
    if (!sem.ok || !com.ok) throw new Error('esperava os dois corpos válidos');
    expect(com.valor).toEqual({ ...sem.valor, criacaoIncertaAdota: [7] });
    expect(com.valor.confirmarSegundoAnuncio).toBe(false);
  });

  describe('(round 3) a expectativa NOMEIA o rascunho que atesta — linkDocId obrigatório', () => {
    // The same attested body with NO link named: absent and `null` alike.
    const semLink = { integracaoId: INT_A, produtoId: PRODUTO, confirmarCriacaoIncerta: true };
    const SEM_VINCULO = [{}, { linkDocId: null }] as const;

    it('⛔ a expectativa SEM linkDocId ⇒ 400 — ausente e null, [] e [L]', () => {
      for (const link of SEM_VINCULO) {
        for (const adota of [[], [2500139861]]) {
          expect(
            lerCorpoPublicar({ ...semLink, ...link, criacaoIncertaAdota: adota }),
            JSON.stringify({ ...link, adota }),
          ).toEqual({ ok: false, erro: MSG_CRIACAO_INCERTA_ADOTA_SEM_LINK });
        }
      }
      // The sentence names the field to send and what it must point at.
      expect(MSG_CRIACAO_INCERTA_ADOTA_SEM_LINK).toContain('linkDocId');
      expect(MSG_CRIACAO_INCERTA_ADOTA_SEM_LINK).toContain('rascunho que ela atesta');
    });

    it('⛔ quase-par: SEM a expectativa, linkDocId ausente/null segue valendo — a atestação NUA da CLI', () => {
      for (const link of SEM_VINCULO) {
        expect(lerCorpoPublicar({ ...semLink, ...link }), JSON.stringify(link)).toMatchObject({
          ok: true,
          valor: { linkDocId: null, confirmarCriacaoIncerta: true, criacaoIncertaAdota: null },
        });
      }
    });

    it('⛔ quase-par: COM linkDocId a mesma expectativa passa — [] e [L]', () => {
      for (const adota of [[], [2500139861]]) {
        expect(
          lerCorpoPublicar({ ...semLink, linkDocId: LINK, criacaoIncertaAdota: adota }),
          JSON.stringify(adota),
        ).toMatchObject({
          ok: true,
          valor: { linkDocId: LINK, confirmarCriacaoIncerta: true, criacaoIncertaAdota: adota },
        });
      }
    });

    it('os sentidos das rodadas 1–2 ficam: null explícito é a frase do campo; sem a atestação, a do par; recriar sem link, a do recriar', () => {
      expect(lerCorpoPublicar({ ...semLink, criacaoIncertaAdota: null })).toEqual({
        ok: false,
        erro: MSG_CRIACAO_INCERTA_ADOTA_INVALIDO,
      });
      expect(
        lerCorpoPublicar({ integracaoId: INT_A, produtoId: PRODUTO, criacaoIncertaAdota: [] }),
      ).toEqual({ ok: false, erro: MSG_CRIACAO_INCERTA_ADOTA_SEM_ATESTACAO });
      expect(lerCorpoPublicar({ ...semLink, recriar: true, criacaoIncertaAdota: [] })).toEqual({
        ok: false,
        erro: MSG_RECRIAR_SEM_LINK,
      });
    });
  });
});

describe('lerCorpoAnuncioStatus', () => {
  function corpo(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      integracaoId: INT_A,
      produtoIds: [PRODUTO],
      acao: ACAO_STATUS_ANUNCIO.pausar,
      ...over,
    };
  }

  it('lê os quatro campos', () => {
    const lido = lerCorpoAnuncioStatus(corpo({ linkDocId: LINK }));
    expect(lido.ok).toBe(true);
    if (!lido.ok) return;
    expect(lido.valor).toEqual({
      integracaoId: INT_A,
      produtoIds: [PRODUTO],
      acao: ACAO_STATUS_ANUNCIO.pausar,
      linkDocId: LINK,
    });
  });

  it('deduplica MANTENDO a ordem do pedido', () => {
    const lido = lerCorpoAnuncioStatus(corpo({ produtoIds: ['c', 'a', 'c', 'b', 'a'] }));
    expect(lido.ok).toBe(true);
    if (!lido.ok) return;
    expect(lido.valor.produtoIds).toEqual(['c', 'a', 'b']);
  });

  it('uma acao fora das duas responde SHOPEE_ACAO_INVALIDA', () => {
    for (const acao of ['pausado', 'PAUSAR', '', 1, null, undefined]) {
      const lido = lerCorpoAnuncioStatus(corpo({ acao }));
      expect(lido.ok, JSON.stringify(acao) ?? 'undefined').toBe(false);
      if (lido.ok) continue;
      expect(lido.codigo).toBe(CODIGO_ACAO_INVALIDA);
    }
    expect(lerCorpoAnuncioStatus(corpo({ acao: ACAO_STATUS_ANUNCIO.reativar })).ok).toBe(true);
  });

  it('uma seleção vazia, não-lista ou com id inutilizável responde SHOPEE_SELECAO_INVALIDA', () => {
    for (const produtoIds of [[], 'p-1', {}, [PRODUTO, ''], [PRODUTO, 7], ['a/b'], [null]]) {
      const lido = lerCorpoAnuncioStatus(corpo({ produtoIds }));
      expect(lido.ok, JSON.stringify(produtoIds)).toBe(false);
      if (lido.ok) continue;
      expect(lido.codigo).toBe(CODIGO_SELECAO_INVALIDA);
      expect(lido.erro).toBe(MSG_SELECAO_INVALIDA);
    }
  });

  it('⛔ acima do limite RECUSA e diz o limite e o pedido — nunca trunca', () => {
    const ids = Array.from({ length: SHOPEE_UNLIST_MAX_ITEMS + 1 }, (_, i) => `p-${String(i)}`);
    const lido = lerCorpoAnuncioStatus(corpo({ produtoIds: ids }));

    expect(lido.ok).toBe(false);
    if (lido.ok) return;
    expect(lido.codigo).toBe(CODIGO_SELECAO_EXCEDE_LIMITE);
    expect(lido.limite).toBe(SHOPEE_UNLIST_MAX_ITEMS);
    expect(lido.solicitados).toBe(SHOPEE_UNLIST_MAX_ITEMS + 1);
  });

  it('⚠️ NEAR-MISS: 51 ids com 50 DISTINTOS é aceito — o limite é sobre o deduplicado', () => {
    const ids = Array.from({ length: SHOPEE_UNLIST_MAX_ITEMS }, (_, i) => `p-${String(i)}`);
    const lido = lerCorpoAnuncioStatus(corpo({ produtoIds: [...ids, ids[0]] }));

    expect(lido.ok).toBe(true);
    if (!lido.ok) return;
    expect(lido.valor.produtoIds).toHaveLength(SHOPEE_UNLIST_MAX_ITEMS);
  });

  it('exatamente o limite passa', () => {
    const ids = Array.from({ length: SHOPEE_UNLIST_MAX_ITEMS }, (_, i) => `p-${String(i)}`);
    expect(lerCorpoAnuncioStatus(corpo({ produtoIds: ids })).ok).toBe(true);
  });

  it('linkDocId com ≠ 1 produto responde SHOPEE_SELECAO_INVALIDA', () => {
    const lido = lerCorpoAnuncioStatus(corpo({ produtoIds: ['p-1', 'p-2'], linkDocId: LINK }));
    expect(lido.ok).toBe(false);
    if (lido.ok) return;
    expect(lido.codigo).toBe(CODIGO_SELECAO_INVALIDA);
    expect(lido.erro).toBe(MSG_LINK_EXIGE_UM_PRODUTO);
  });

  it('⚠️ NEAR-MISS: dois ids IGUAIS com linkDocId passam — um produto depois de deduplicar', () => {
    const lido = lerCorpoAnuncioStatus(corpo({ produtoIds: [PRODUTO, PRODUTO], linkDocId: LINK }));
    expect(lido.ok).toBe(true);
    if (!lido.ok) return;
    expect(lido.valor.produtoIds).toEqual([PRODUTO]);
  });

  it('um linkDocId inutilizável é recusado pela frase de id', () => {
    const lido = lerCorpoAnuncioStatus(corpo({ linkDocId: 'a/b' }));
    expect(lido.ok).toBe(false);
    if (lido.ok) return;
    expect(lido.erro).toContain('linkDocId');
  });
});

describe('corpoDeErroAnuncioStatus', () => {
  it('sem código nem números é só `error`', () => {
    expect(corpoDeErroAnuncioStatus({ erro: 'x' })).toEqual({ error: 'x' });
  });

  it('com código sem números NÃO inventa limite nem solicitados', () => {
    expect(corpoDeErroAnuncioStatus({ erro: 'x', codigo: CODIGO_SELECAO_INVALIDA })).toEqual({
      error: 'x',
      code: CODIGO_SELECAO_INVALIDA,
    });
  });

  it('os dois números só entram JUNTOS', () => {
    expect(
      corpoDeErroAnuncioStatus({ erro: 'x', codigo: CODIGO_SELECAO_EXCEDE_LIMITE, limite: 50 }),
    ).toEqual({ error: 'x', code: CODIGO_SELECAO_EXCEDE_LIMITE });
    expect(
      corpoDeErroAnuncioStatus({
        erro: 'x',
        codigo: CODIGO_SELECAO_EXCEDE_LIMITE,
        limite: 50,
        solicitados: 51,
      }),
    ).toEqual({ error: 'x', code: CODIGO_SELECAO_EXCEDE_LIMITE, limite: 50, solicitados: 51 });
  });
});

describe('lerCorpoReverificar', () => {
  it('lê os três campos, com linkDocId opcional', () => {
    expect(lerCorpoReverificar({ integracaoId: INT_A, produtoId: PRODUTO })).toEqual({
      ok: true,
      valor: { integracaoId: INT_A, produtoId: PRODUTO, linkDocId: null },
    });
    expect(
      lerCorpoReverificar({ integracaoId: INT_A, produtoId: PRODUTO, linkDocId: LINK }),
    ).toMatchObject({ valor: { linkDocId: LINK } });
  });

  it('recusa um produtoId em branco e um linkDocId não-string', () => {
    expect(lerCorpoReverificar({ integracaoId: INT_A, produtoId: '' }).ok).toBe(false);
    expect(lerCorpoReverificar({ integracaoId: INT_A, produtoId: PRODUTO, linkDocId: 7 }).ok).toBe(
      false,
    );
  });
});
