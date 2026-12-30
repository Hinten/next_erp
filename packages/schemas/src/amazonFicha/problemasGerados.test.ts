/**
 * The promises of the list of problems, on generated drafts: no error is lost, none is there twice, and
 * every row leads to something on the page.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { type Caso, LIMITE, type Objeto, casos } from './fichasGeradas';
import {
  type AvaliacaoFichaAmazon,
  CONTEXTO_FICHA_AMAZON_BR as BR,
  type CampoFichaAmazon,
  type PecaFichaAmazon,
  type ProblemaFichaAmazon,
  type ProjecaoFichaAmazon,
  REGRA_FICHA_AMAZON as R,
  type SecaoDesenhadaAmazon,
  SITUACAO_CAMPO_AMAZON as S,
  TIPO_PROBLEMA_FICHA_AMAZON as T,
  type ValoresFichaAmazon,
  avaliarFichaAmazon,
  camposDoDesenhoAmazon,
  desenharFichaAmazon,
  idDoCampoAmazon,
  juntarProblemasAmazon,
  ondeCorrigirAmazon,
  pendentesDoEnvioAmazon,
  problemasLocaisAmazon,
  projetarFichaAmazon,
  valoresConferidosAmazon,
} from './index';

/* ---------------------- what the generator does not make by itself --------------------- */

const texto = { type: 'string' };
const lista = (properties: Objeto, required: readonly string[] = []) => ({
  type: 'array',
  items: { type: 'object', properties, required },
});
const CAUDA = {
  item_package_weight: lista({ value: { type: 'number' } }, ['value']),
  purchasable_offer: lista({ our_price: texto }),
  variation_theme: lista({ name: { ...texto, enum: ['A'] } }),
  child_parent_sku_relationship: lista({ parent_sku: { ...texto, maxLength: 5 } }),
  repete: { type: 'array', items: texto, uniqueItems: true },
  exclui: lista({ value: texto }),
  trava: { ...lista({ value: { ...texto, enum: ['nova'] } }), editable: false },
};

interface Aberta {
  readonly nome: string;
  readonly projecao: ProjecaoFichaAmazon;
  readonly ficha: ValoresFichaAmazon;
  readonly avaliacao: AvaliacaoFichaAmazon;
  readonly linhas: readonly ProblemaFichaAmazon[];
  readonly secoes: readonly SecaoDesenhadaAmazon[];
}

/** Each generated draft with one of the rarer cases added, checked and drawn as the page does. */
function* gerar(): Generator<Aberta> {
  const projecoes = new Map<Caso['esquema'], readonly [Objeto, ProjecaoFichaAmazon]>();
  let i = 0;
  for (const caso of casos()) {
    i += 1;
    const { allOf, properties, required } = caso.esquema;
    const esquema = {
      ...caso.esquema,
      properties: { ...(properties as Objeto), ...CAUDA },
      required: [...(required as readonly string[]), 'item_package_weight'],
      not: { required: ['repete', 'exclui'] },
      allOf: [
        ...(allOf as readonly Objeto[]),
        { if: { required: ['repete', 'trava'] }, then: false },
      ],
    };
    const guardada = projecoes.get(caso.esquema);
    const [usado, projecao] = guardada ?? [esquema, projetarFichaAmazon(esquema, [], BR)];
    projecoes.set(caso.esquema, [usado, projecao]);

    const calculados = {
      variation_theme: [{ name: i % 7 === 0 ? 'B' : 'A' }],
      child_parent_sku_relationship: [{ parent_sku: i % 6 === 0 ? 'LONGO1' : 'P1' }],
    };
    // Every fourth one as on the server, where nothing waits.
    const pendentes = i % 4 === 0 ? undefined : pendentesDoEnvioAmazon(calculados);
    const ilegivel = i % 11 === 0 ? 'a1' : i % 13 === 0 ? 'purchasable_offer' : null;
    const guardados = {
      ...caso.valores,
      ...(i % 2 === 1 && { repete: i % 4 === 1 ? ['a', 'a'] : ['a'] }),
      ...(i % 3 === 0 && { exclui: [{ value: 'b' }] }),
      ...(i % 5 === 0 && { trava: [{ value: 'antiga' }] }),
      ...(i % 9 === 0 && { purchasable_offer: 1 }),
    };
    const valores = Object.fromEntries(
      Object.entries(guardados).filter(([atributo]) => atributo !== ilegivel),
    );
    const ilegiveis = ilegivel === null ? [] : [{ atributo: ilegivel, motivo: null, bruto: 1 }];
    const ficha = { valores, ilegiveis };
    const conferidos = valoresConferidosAmazon(projecao, valores, calculados);
    const avaliacao = avaliarFichaAmazon(usado, conferidos, pendentes);
    const secoes = desenharFichaAmazon({
      ...{ projecao, ficha, calculados, avaliacao },
      aoVivo: { trava: [{ value: 'antiga' }] },
      comProblema: new Set<string>(),
    });
    const linhas = problemasLocaisAmazon({ chave: 'f1', projecao, ficha, avaliacao });
    yield { nome: `${caso.nome} #${i}`, projecao, ficha, avaliacao, linhas, secoes };
  }
}

let geradas: readonly Aberta[] = [];
/** The same drafts for every test, made once: the CI machine is slow, and no test changes one. */
beforeAll(() => {
  geradas = [...gerar()];
}, LIMITE.timeout);

/** Every field, those of the extra blank rows too. */
function comExtras(pecas: readonly PecaFichaAmazon[]): readonly CampoFichaAmazon[] {
  return pecas.flatMap((peca) => {
    if (peca.tipo === 'campo') return [peca];
    return peca.tipo === 'grupo'
      ? comExtras(peca.pecas)
      : peca.linhas.flatMap((linha) => comExtras(linha.pecas));
  });
}

const id = idDoCampoAmazon;
const dentroDe = (a: string, b: string): boolean => a === b || a.startsWith(`${b}/`);

/* ------------------------------------- the promises ------------------------------------ */

describe('the list of problems', LIMITE, () => {
  it('every error is in one row, and only a better one replaces it', () => {
    const vezes = { erros: 0, substituidas: 0, mesmoValor: 0 };
    for (const { avaliacao, ficha, linhas, nome, projecao } of geradas) {
      const lista = juntarProblemasAmazon(linhas);
      const ilegiveis = lista.filter(({ tipo }) => tipo === T.ilegivel);
      const comLista = avaliacao.erros.filter(({ regra }) => regra === R.enum || regra === R.const);
      for (const erro of avaliacao.erros) {
        vezes.erros += 1;
        const onde = `${nome} ${erro.regra} ${id(erro.caminho)}`;
        // A wrong value that also has a list to choose from is one thing to do.
        const daLista = comLista.filter((dela) => id(dela.caminho) === id(erro.caminho));
        const melhor = daLista.some((dela) => erro.regra === R.type || dela.porCausaDe.length > 0);
        if (melhor && (erro.regra === R.type || erro.regra === R.enum) && !erro.porCausaDe.length) {
          vezes.mesmoValor += 1;
          continue;
        }
        const [esperada, ...outras] = problemasLocaisAmazon({
          ...{ chave: 'f1', projecao, ficha: { ...ficha, ilegiveis: [] } },
          avaliacao: { ...avaliacao, erros: [erro] },
        }).filter(({ tipo }) => [T.regra, T.semCampo, T.calculoAusente].some((t) => t === tipo));
        expect(outras, onde).toEqual([]);
        const mesma = (dela: ProblemaFichaAmazon): boolean =>
          dela.id.startsWith(esperada?.id ?? '?') && dela.comoCorrigir === esperada?.comoCorrigir;
        expect(linhas.filter(mesma), onde).toHaveLength(1);
        if (lista.some(mesma)) continue;
        vezes.substituidas += 1;
        expect(esperada?.falta, onde).toBe(true);
        expect(ilegiveis.map(({ atributos }) => atributos[0])).toContain(esperada?.atributos[0]);
      }
    }
    expect(vezes.erros).toBeGreaterThan(5_000);
    expect(vezes.substituidas).toBeGreaterThan(20);
    expect(vezes.mesmoValor).toBeGreaterThan(20);
  });

  it('every row leads to an open field, or to something with nothing to type', () => {
    const destinos: Record<string, number> = {};
    const vezes: Record<string, number> = {};
    for (const { nome, linhas, secoes } of geradas) {
      for (const { destino, titulo } of juntarProblemasAmazon(linhas)) {
        destinos[destino.tipo] = (destinos[destino.tipo] ?? 0) + 1;
        if (destino.tipo !== 'campo') continue;
        for (const lugar of destino.lugares) {
          const achado = ondeCorrigirAmazon(secoes, lugar, destino.preencher);
          const onde = `${nome} ${titulo} ${id(lugar)}`;
          expect(achado, onde).not.toBeNull();
          const { atributo, caminho = [], foco = null, parte = '' } = achado ?? {};
          vezes[parte] = (vezes[parte] ?? 0) + 1;
          expect(dentroDe(id(caminho), id(lugar)) || dentroDe(id(lugar), id(caminho)), onde).toBe(
            true,
          );
          const pecas = secoes
            .flatMap((s) => s.atributos)
            .find((a) => a.atributo === atributo)?.pecas;
          const campos = camposDoDesenhoAmazon(pecas ?? []);
          if (foco === null) {
            vezes.semFoco = (vezes.semFoco ?? 0) + 1;
            // A row that is only removed, a live value that is locked, or a value nobody types.
            const digitaveis = campos.filter(
              (campo) => dentroDe(campo.id, id(lugar)) && campo.situacao === S.editavel,
            );
            expect(digitaveis, onde).toEqual([]);
            continue;
          }
          expect(dentroDe(foco, id(lugar)) || dentroDe(id(lugar), foco), onde).toBe(true);
          expect(comExtras(pecas ?? []).find((campo) => campo.id === foco)?.recolhido, onde).toBe(
            false,
          );
        }
      }
    }
    for (const parte of ['campo', 'mantida', 'lista', 'atributo', 'grupo', 'semFoco']) {
      expect(vezes[parte], parte).toBeGreaterThan(20);
    }
    expect(destinos.cabecalho).toBeGreaterThan(100);
    expect(destinos.produto).toBeGreaterThan(100);
  });

  it('a "fill in" leads to what is empty, and a correction to what has a value', () => {
    const vezes = { preencher: 0, corrigir: 0 };
    for (const { nome, linhas, secoes } of geradas) {
      const pecas = secoes.flatMap((secao) => secao.atributos).flatMap((dele) => dele.pecas);
      const campos = new Map(camposDoDesenhoAmazon(pecas).map((campo) => [campo.id, campo]));
      for (const { destino, falta, tipo, titulo } of linhas) {
        if (destino.tipo !== 'campo' || tipo !== T.regra) continue;
        for (const lugar of destino.lugares) {
          const { foco = null } = ondeCorrigirAmazon(secoes, lugar, destino.preencher) ?? {};
          const campo = campos.get(foco ?? '');
          if (!campo) continue;
          const dali = [...campos.values()].filter(
            (dele) => dentroDe(dele.id, id(lugar)) && !dele.recolhido,
          );
          const onde = `${nome} ${titulo} ${id(lugar)}`;
          if (falta && dali.some(({ vazio }) => vazio)) {
            expect(campo.vazio, onde).toBe(true);
            vezes.preencher += 1;
          }
          if (!destino.preencher && dali.some(({ vazio }) => !vazio)) {
            expect(campo.vazio, onde).toBe(false);
            vezes.corrigir += 1;
          }
        }
      }
    }
    expect(vezes.preencher).toBeGreaterThan(2_000);
    expect(vezes.corrigir).toBeGreaterThan(1_000);
  });

  it('every row has its own id, and two that read the same lead to the same place', () => {
    let duas = 0;
    for (const { nome, linhas } of geradas) {
      const lista = juntarProblemasAmazon(linhas);
      expect(new Set(lista.map((dela) => dela.id)).size, nome).toBe(lista.length);
      expect(juntarProblemasAmazon(lista, lista), nome).toEqual(lista);
      const vistas = new Map<string, unknown>();
      for (const { comoCorrigir, destino, titulo } of lista) {
        const lida = `${titulo}: ${comoCorrigir}`;
        if (vistas.has(lida)) {
          expect(destino, `${nome} ${lida}`).toEqual(vistas.get(lida));
          duas += 1;
        }
        vistas.set(lida, destino);
      }
    }
    expect(duas).toBeLessThan(50);
  });
});
