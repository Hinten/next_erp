/**
 * The two promises of the form, on generated schemas and drafts: nothing a person typed is lost, and
 * nothing required is hidden.
 */
import { describe, expect, it } from 'vitest';
import { LIMITE, casos, desenhar } from './fichasGeradas';
import {
  type CampoFichaAmazon,
  type ListaDesenhadaAmazon,
  type PecaFichaAmazon,
  SITUACAO_CAMPO_AMAZON as S,
  camposDoDesenhoAmazon,
  comValorDoCampoAmazon,
  idDoCampoAmazon,
  textoJsonAmazon,
  valoresConferidosAmazon,
  valoresDaFichaAmazon,
} from './index';

/** The canonical text; `undefined` has one too, so an empty field can be compared. */
function textoDe(valor: unknown): string {
  const escrita = textoJsonAmazon(valor ?? null);
  if (escrita.tipo === 'recusado') throw new Error(escrita.motivo);
  return escrita.tipo === 'texto' ? escrita.texto : 'null';
}

/** The rows of another language, store or currency, at every depth. */
function mantidasDe(pecas: readonly PecaFichaAmazon[]): ListaDesenhadaAmazon['mantidas'] {
  return pecas.flatMap((peca) => {
    if (peca.tipo === 'campo') return [];
    if (peca.tipo === 'grupo') return mantidasDe(peca.pecas);
    return [...peca.mantidas, ...peca.linhas.flatMap((linha) => mantidasDe(linha.pecas))];
  });
}

/* ----------------------------------- the promises ----------------------------------- */

describe('nothing is lost', LIMITE, () => {
  /** What a person sees with something in it: each filled field and each kept row, without its row
   *  number, which a removed row changes. A unit is left out: with no number it is nothing. */
  function conteudo(pecas: readonly PecaFichaAmazon[]): string[] {
    const semLinha = (caminho: readonly (string | number)[]) =>
      caminho.filter((passo) => typeof passo === 'string').join('/');
    return [
      ...camposDoDesenhoAmazon(pecas)
        .filter(({ vazio, caminho }) => !vazio && caminho.at(-1) !== 'unit')
        .map(({ caminho, valor }) => `${semLinha(caminho)} ${textoDe(valor)}`),
      ...mantidasDe(pecas).map(
        ({ caminho, valor }) => `mantida ${semLinha(caminho)} ${textoDe(valor)}`,
      ),
    ].sort();
  }

  /** Another value the control of this field could give. */
  function outroValor({ controle, valor }: CampoFichaAmazon): unknown {
    const opcoes: Record<string, readonly unknown[]> = {
      'sim-nao': [true, false],
      numero: [41, 42],
      'numero-unidade': [{ value: 41, unit: 'g' }, { value: 42 }],
      data: ['2026-05-01', '2026-05-02'],
      lista: ['a', 'b'],
    };
    const [um, dois] = opcoes[controle.tipo] ?? ['novo', 'outro'];
    return textoDe(um) === textoDe(valor) ? dois : um;
  }

  it('opening a draft and saving it as it is changes nothing', () => {
    let campos = 0;
    for (const caso of casos()) {
      const entradas = Object.entries(caso.valores).map(([atributo, valor]) => {
        const guardado = { valor: textoDe(valor) };
        return { atributo, tipo: 'valida' as const, valor: guardado, bruto: guardado };
      });
      const { valores } = valoresDaFichaAmazon(entradas);
      const { atributos } = desenhar(caso, valores);
      for (const { atributo, valor: guardado } of entradas) {
        for (const campo of camposDoDesenhoAmazon(atributos.get(atributo)?.pecas ?? [])) {
          const depois = comValorDoCampoAmazon(
            caso.projecao,
            valores[atributo],
            campo.caminho,
            campo.valor,
          );
          expect(depois, `${caso.nome} ${campo.id}`).toBe(valores[atributo]);
          campos += 1;
        }
        expect(textoDe(valores[atributo]), caso.nome).toBe(guardado.valor);
      }
    }
    expect(campos).toBeGreaterThan(5_000);
  });

  it('writing or clearing one field leaves every other one as it was', () => {
    const vezes = { escritos: 0, limpos: 0 };
    for (const caso of casos()) {
      const { atributos } = desenhar(caso, caso.valores);
      for (const [atributo, { pecas }] of atributos) {
        const campos = camposDoDesenhoAmazon(pecas);
        const campo = caso.sorteio.um(campos);
        if (!caso.projecao.atributos.has(atributo)) continue;
        const limpar = caso.sorteio.chance(0.5) || campo.situacao !== S.editavel;
        const novo = limpar ? undefined : outroValor(campo);
        const depois = comValorDoCampoAmazon(
          caso.projecao,
          caso.valores[atributo],
          campo.caminho,
          novo,
        );
        // Alone, which is enough: what is in a field does not depend on the other attributes.
        const daqui = desenhar(caso, { [atributo]: depois }).atributos.get(atributo)?.pecas ?? [];

        const chave = campo.caminho.filter((passo) => typeof passo === 'string').join('/');
        const esperado = conteudo(pecas);
        if (!campo.vazio && campo.caminho.at(-1) !== 'unit') {
          esperado.splice(esperado.indexOf(`${chave} ${textoDe(campo.valor)}`), 1);
        }
        if (!limpar && campo.caminho.at(-1) !== 'unit') esperado.push(`${chave} ${textoDe(novo)}`);
        expect(conteudo(daqui), `${caso.nome} ${campo.id} ${textoDe(novo)}`).toEqual(
          esperado.sort(),
        );
        // Clearing a field with nothing in it proves nothing.
        if (depois !== caso.valores[atributo]) vezes[limpar ? 'limpos' : 'escritos'] += 1;
      }
    }
    expect(vezes.escritos).toBeGreaterThan(1_000);
    expect(vezes.limpos).toBeGreaterThan(800);
  });

  it('a value typed and then typed back gives the first text', () => {
    let vezes = 0;
    for (const caso of casos()) {
      // With every selector already there: the first edit of a row adds the missing ones.
      const valores = valoresConferidosAmazon(caso.projecao, caso.valores, {});
      for (const [atributo, { pecas }] of desenhar(caso, valores).atributos) {
        for (const campo of camposDoDesenhoAmazon(pecas)) {
          if (campo.vazio || campo.situacao !== S.editavel) continue;
          if (campo.caminho.at(-1) === 'unit') continue;
          const { projecao } = caso;
          const antes = valores[atributo];
          const meio = comValorDoCampoAmazon(projecao, antes, campo.caminho, outroValor(campo));
          const volta = comValorDoCampoAmazon(projecao, meio, campo.caminho, campo.valor);
          expect(textoDe(volta), `${caso.nome} ${campo.id}`).toBe(textoDe(antes));
          vezes += 1;
        }
      }
    }
    expect(vezes).toBeGreaterThan(2_000);
  });
});

describe('nothing required is hidden', LIMITE, () => {
  /** Every place a person can see: an attribute, a list, a row, a kept row, a field. */
  function lugares(pecas: readonly PecaFichaAmazon[]): string[] {
    return pecas.flatMap((peca) => {
      if (peca.tipo === 'campo') return [peca.id];
      if (peca.tipo === 'grupo') return lugares(peca.pecas);
      return [
        idDoCampoAmazon(peca.caminho),
        ...peca.mantidas.map(({ caminho }) => idDoCampoAmazon(caminho)),
        ...peca.linhas.flatMap(({ caminho, pecas: dela }) => [
          idDoCampoAmazon(caminho),
          ...lugares(dela),
        ]),
      ];
    });
  }

  it('every required name, stored name and error has its open field', () => {
    const vezes = { obrigatorios: 0, erros: 0, faltas: 0, recolhidos: 0 };
    for (const caso of casos()) {
      const { avaliacao, atributos } = desenhar(caso, caso.valores);
      for (const nome of avaliacao.obrigatorios.keys()) {
        expect(atributos.get(nome)?.recolhido, `${caso.nome} ${nome}`).toBe(false);
        vezes.obrigatorios += 1;
      }
      for (const nome of Object.keys(caso.valores)) {
        expect(camposDoDesenhoAmazon(atributos.get(nome)?.pecas ?? []), caso.nome).not.toEqual([]);
      }
      for (const { atributo, recolhido, pecas } of atributos.values()) {
        const campos = camposDoDesenhoAmazon(pecas);
        if (recolhido) vezes.recolhidos += 1;
        else
          expect(
            campos.some((c) => !c.recolhido),
            `${caso.nome} ${atributo}`,
          ).toBe(true);
        for (const campo of campos) {
          if (campo.recolhido) expect(campo).toMatchObject({ vazio: true, obrigatorio: false });
        }
      }
      for (const erro of avaliacao.erros) {
        for (const nome of erro.atributos) {
          expect(atributos.get(nome)?.recolhido, `${caso.nome} ${nome}`).toBe(false);
        }
        if (erro.caminho.length === 0) continue;
        vezes.erros += 1;
        const pecas = atributos.get(String(erro.caminho[0]))?.pecas ?? [];
        const falta =
          typeof erro.parametros.faltando === 'string' ? [erro.parametros.faltando] : [];
        const alvo = [...erro.caminho, ...falta];
        const onde = `${caso.nome} ${idDoCampoAmazon(alvo)}`;
        // The place itself, something inside it, or the one box or kept row that covers it.
        const acima = alvo.map((_, i) => idDoCampoAmazon(alvo.slice(0, i + 1)));
        const aqui = acima.at(-1) ?? '';
        const vistos = lugares(pecas);
        const cobre = vistos.some((id) => id === aqui || id.startsWith(`${aqui}/`));
        const fechados = new Set([
          ...camposDoDesenhoAmazon(pecas).map(({ id }) => id),
          ...mantidasDe(pecas).map(({ caminho }) => idDoCampoAmazon(caminho)),
        ]);
        expect(cobre || acima.some((id) => fechados.has(id)), onde).toBe(true);
        const campos = camposDoDesenhoAmazon(pecas);
        const dentro = campos.filter(({ id }) => acima.includes(id) || id.startsWith(`${aqui}/`));
        if (dentro.length > 0)
          expect(
            dentro.some((c) => !c.recolhido),
            onde,
          ).toBe(true);
        if (falta.length === 0) continue;
        const campo = camposDoDesenhoAmazon(pecas).find(({ id }) => id === aqui);
        if (campo) {
          expect([campo.obrigatorio, campo.recolhido], onde).toEqual([true, false]);
          vezes.faltas += 1;
        }
      }
    }
    expect(vezes.obrigatorios).toBeGreaterThan(1_000);
    expect(vezes.erros).toBeGreaterThan(1_000);
    expect(vezes.faltas).toBeGreaterThan(200);
    expect(vezes.recolhidos).toBeGreaterThan(200);
  });
});
