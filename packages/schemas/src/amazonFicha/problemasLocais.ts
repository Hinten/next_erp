import { PEDEM_MAIS_ITENS, lugaresDoErroAmazon } from './alvos';
import { CALCULO_AMAZON, calculoDoAtributoAmazon } from './calculados';
import { noDoEnvioAmazon } from './escrita';
import { textoComoCorrigirAmazon } from './mensagens';
import type { AvaliacaoFichaAmazon } from './obrigatorios';
import {
  type DestinoProblemaFichaAmazon,
  type PartesDoProblemaAmazon,
  type ProblemaFichaAmazon,
  TIPO_PROBLEMA_FICHA_AMAZON as T,
  marcadorAmazon,
  novoProblemaAmazon,
  unirMarcasAmazon,
} from './problemas';
import { type NoFichaAmazon, type ProjecaoFichaAmazon, idDoCampoAmazon } from './projecao';
import {
  type CaminhoFichaAmazon,
  type ErroFichaAmazon,
  NIVEL_FICHA_AMAZON,
  REGRA_FICHA_AMAZON as R,
  type RegraFichaAmazon,
} from './regras';
import {
  type LugarDescritoAmazon,
  leitorDeLugaresAmazon,
  rotuloDoValorAmazon,
  tituloDoCampoAmazon,
} from './trilha';
import type { ValoresFichaAmazon } from './valoresDaFicha';

/** A blank item in a list of plain texts. */
function emBranco({ parametros, regra }: ErroFichaAmazon): boolean {
  return (regra === R.minLength || regra === R.minUtf8ByteLength) && parametros.atual === 0;
}

/** Is it only not filled in yet? */
function soFalta(erro: ErroFichaAmazon): boolean {
  const { parametros, regra } = erro;
  if (regra === R.required || emBranco(erro)) return true;
  // One of several is enough, and the error names only the missing ones.
  return Boolean(parametros.alternativas) && !parametros.maisDeUma;
}

/** What can be wrong with one value, and right with another in its place. */
const DO_VALOR: ReadonlySet<RegraFichaAmazon> = new Set<RegraFichaAmazon>([
  ...[R.type, R.enum, R.const, R.enumDeprecated, R.pattern, R.format, R.anyOf, R.oneOf, R.not],
  ...[R.minLength, R.maxLength, R.minUtf8ByteLength, R.maxUtf8ByteLength, R.multipleOf],
  ...[R.minimum, R.maximum, R.exclusiveMinimum, R.exclusiveMaximum],
]);

const temLista = ({ regra }: ErroFichaAmazon): boolean => regra === R.enum || regra === R.const;

/** Which of them says best what to do: a list a condition made shorter says more than the whole one. */
const DIZEM_MAIS: readonly ((erro: ErroFichaAmazon) => boolean)[] = [
  // No value at all is right here.
  ({ regra }) => regra === R.falseSchema,
  emBranco,
  (erro) => temLista(erro) && erro.porCausaDe.length > 0,
  temLista,
  ({ regra }) => regra === R.type,
];

/** One wrong value, one thing to do. The whole draft is not one: its rules are about any attribute. */
function semRepetirOValor(erros: readonly ErroFichaAmazon[]): readonly ErroFichaAmazon[] {
  const onde = ({ caminho }: ErroFichaAmazon): string => idDoCampoAmazon(caminho);
  const lugares = DIZEM_MAIS.map((diz) => new Set(erros.filter(diz).map(onde)));
  return erros.filter((erro) => {
    if (erro.caminho.length === 0) return true;
    const melhor = DIZEM_MAIS[lugares.findIndex((deles) => deles.has(onde(erro)))];
    return !melhor || !DO_VALOR.has(erro.regra) || melhor(erro);
  });
}

function semSaida(no: NoFichaAmazon | null): boolean {
  return no?.tipo === 'folha' && no.semSaida;
}

/**
 * The rows of one draft: what `avaliarFichaAmazon` found, one row for each thing to do, each stored
 * value nobody can read, and what is stored and will not be sent. Show them only through
 * `juntarProblemasAmazon`, also when there is no other source: a value nobody can read is an empty
 * field for the validator.
 */
export function problemasLocaisAmazon({
  chave,
  projecao,
  ficha,
  avaliacao,
}: {
  /** The caller's key of this listing. */
  readonly chave: string;
  readonly projecao: ProjecaoFichaAmazon;
  readonly ficha: ValoresFichaAmazon;
  readonly avaliacao: AvaliacaoFichaAmazon;
}): readonly ProblemaFichaAmazon[] {
  const marcar = marcadorAmazon(projecao);
  const { lugar: descrever, tituloDoAtributo } = leitorDeLugaresAmazon(projecao, ficha.valores);

  const textoDoErro = (erro: ErroFichaAmazon, lugar: LugarDescritoAmazon | undefined): string => {
    const { ehUnidade = false, no = null, titulo = '' } = lugar ?? {};
    const { caminho, porCausaDe, regra } = erro;
    if (ehUnidade) {
      // The label is the one control's: "fill in the weight" would send the person to the number.
      if (regra === R.enumDeprecated) {
        return 'A Amazon vai retirar esta unidade da lista. Escolha outra.';
      }
      if (regra === R.required || (regra === R.enum && porCausaDe.length === 0)) {
        return `Escolha a unidade de «${titulo}».`;
      }
    }
    const dono = caminho.length > 0 ? descrever(caminho).no : null;
    // A condition names attributes. Any other rule names the fields of the object it is about.
    const deAtributos = regra === R.enum || caminho.length === 0;
    return textoComoCorrigirAmazon(erro, ehUnidade ? `unidade de ${titulo}` : titulo, {
      exemplo: no?.exemplos[0] ?? null,
      tituloDe: (nome) =>
        deAtributos ? tituloDoAtributo(nome) : (tituloDoCampoAmazon(dono, nome) ?? nome),
      rotuloDe: (valor) => rotuloDoValorAmazon(no, valor),
    });
  };

  const digitado = ([nome]: CaminhoFichaAmazon): boolean =>
    calculoDoAtributoAmazon(String(nome)) === null;
  /** Can a person fill it in? Not what the ERP computes, nor what Amazon does not describe. */
  const respondivel = (lugar: CaminhoFichaAmazon): boolean =>
    digitado(lugar) && !semSaida(descrever(lugar).no);

  /** Of a choice, only the answers a person can give. If there is none, what stops each of them. */
  const soRespondivel = (erro: ErroFichaAmazon): ErroFichaAmazon => {
    const { caminho, parametros } = erro;
    if (!parametros.alternativas || parametros.maisDeUma) return erro;
    const todas = parametros.alternativas as readonly (readonly string[])[];
    const impedem = (nomes: readonly string[]) =>
      nomes.filter((nome) => !respondivel([...caminho, nome]));
    const possiveis = todas.filter((nomes) => impedem(nomes).length === 0);
    const alternativas = possiveis.length > 0 ? possiveis : todas.map(impedem);
    return { ...erro, parametros: { ...parametros, alternativas } };
  };

  /** The attributes that are not there at all. Every other error about one of them says the same. */
  const ausentes = new Set(
    avaliacao.erros
      .filter(soFalta)
      .flatMap(lugaresDoErroAmazon)
      .flatMap(([nome, ...dentro]) => (dentro.length === 0 ? [String(nome)] : [])),
  );

  const doErro = (original: ErroFichaAmazon): ProblemaFichaAmazon => {
    const erro = soRespondivel(original);
    const { nivel, regra } = erro;
    const todos = lugaresDoErroAmazon(erro);
    const doErp = todos.filter((dele) => !digitado(dele));
    const [quais = []] = [todos.filter(respondivel), doErp, todos].filter(
      ({ length }) => length > 0,
    );
    const marca = marcar(quais.map(([nome]) => String(nome)));
    // The attributes in page order, so the section, the title and the click all start at the same
    // one. Inside an attribute, the order of the rule.
    const naPagina = ([nome]: CaminhoFichaAmazon) => marca.atributos.indexOf(String(nome));
    const lugares = [...quais].sort((a, b) => naPagina(a) - naPagina(b));
    const descritos = lugares.map(descrever);
    const [lugar] = lugares;
    const [primeiro] = descritos;
    const texto = textoDoErro(erro, primeiro);

    const linha = (
      destino: DestinoProblemaFichaAmazon,
      mudancas: Partial<PartesDoProblemaAmazon> = {},
    ): ProblemaFichaAmazon =>
      novoProblemaAmazon({
        chaves: [chave],
        tipo: T.regra,
        nivel,
        titulo: [...new Set(descritos.map(({ trilha }) => trilha))].join(', '),
        comoCorrigir: texto,
        destino,
        marca,
        mesma: lugares.map(idDoCampoAmazon),
        ...mudancas,
      });

    if (!lugar || !primeiro) return linha({ tipo: 'anuncio' }, { titulo: 'Anúncio' });

    const atributo = String(lugar[0]);
    const calculo = calculoDoAtributoAmazon(atributo);
    if (calculo === CALCULO_AMAZON.parentesco) {
      // The family has one theme and one parent: one row, not one for each child.
      const daRelacao = atributo === 'child_parent_sku_relationship';
      const doPai = daRelacao && (lugar.length === 1 || lugar.at(-1) === 'parent_sku');
      if (regra === R.required && !daRelacao) {
        return linha(
          { tipo: 'cabecalho', campo: 'tema' },
          {
            tipo: T.temaAusente,
            daFamilia: true,
            titulo: 'Tema da variação',
            comoCorrigir: 'Escolha o tema da variação.',
            mesma: [],
          },
        );
      }
      // The name of the attribute is on no screen.
      const semPai = regra === R.required && doPai;
      const comoCorrigir = semPai ? 'Informe o SKU do anúncio pai.' : texto;
      return linha(
        { tipo: 'cabecalho', campo: doPai ? 'sku-pai' : 'tema' },
        {
          tipo: semPai ? T.calculoAusente : T.regra,
          daFamilia: true,
          titulo: doPai ? 'SKU do anúncio pai' : 'Tema da variação',
          comoCorrigir,
          // Two children can refuse one theme for two reasons.
          mesma: [...lugares.map(idDoCampoAmazon), comoCorrigir],
        },
      );
    }
    if (calculo !== null) {
      // Whatever is wrong in it, and whatever the draft still has under its name.
      return linha(
        { tipo: 'produto', calculo, produtoIds: [] },
        {
          tipo: ausentes.has(atributo) ? T.calculoAusente : T.regra,
          titulo: tituloDoAtributo(atributo),
          comoCorrigir: 'Este valor vem do produto. Corrija no produto.',
          mesma: [atributo],
        },
      );
    }
    const { mantida } = primeiro;
    if (mantida) {
      // Whatever is wrong in it, there is one thing to do.
      return linha(
        { tipo: 'campo', lugares: [mantida], preencher: false },
        {
          comoCorrigir: 'Esta linha é de outro idioma, loja ou moeda. Remova a linha.',
          mesma: [idDoCampoAmazon(mantida)],
        },
      );
    }
    const falta = soFalta(erro);
    if (falta && !respondivel(lugar)) {
      const nomes = descritos.map(({ titulo }) => `«${titulo}»`).join(', ');
      const oQue =
        descritos.length > 1 ? 'campos que ela não descreve' : 'um campo que ela não descreve';
      return linha(
        { tipo: 'campo', lugares, preencher: false },
        {
          tipo: T.semCampo,
          comoCorrigir: `A Amazon pede ${oQue}: ${nomes}. Valide na Amazon e veja a resposta.`,
        },
      );
    }
    const preencher = falta || PEDEM_MAIS_ITENS.has(regra);
    return linha({ tipo: 'campo', lugares, preencher }, { falta });
  };

  /** Will a value stored under this name ever be sent? */
  const vaiNoEnvio = (atributo: string): boolean =>
    calculoDoAtributoAmazon(atributo) === null && noDoEnvioAmazon(projecao, atributo) !== null;
  /** A row about the whole value stored for one attribute. */
  const doGuardado = (atributo: string, oQue: string): ProblemaFichaAmazon => {
    const { erro, aviso } = NIVEL_FICHA_AMAZON;
    const vai = vaiNoEnvio(atributo);
    return novoProblemaAmazon({
      chaves: [chave],
      tipo: vai ? T.ilegivel : T.naoEnviado,
      nivel: vai ? erro : aviso,
      titulo: tituloDoAtributo(atributo),
      comoCorrigir: `O valor guardado ${oQue}. ${vai ? 'Preencha de novo.' : 'Descarte-o.'}`,
      destino: { tipo: 'campo', lugares: [[atributo]], preencher: vai },
      marca: marcar([atributo]),
      mesma: [atributo],
    });
  };

  const linhas = new Map<string, ProblemaFichaAmazon>();
  /**
   * The same thing to do in the same place is one row, which marks what each of them does; the errors
   * come before the warnings, so the first has the highest level. With other words, it is a second row.
   */
  const guardar = (nova: ProblemaFichaAmazon): void => {
    let { id } = nova;
    for (let vez = 2; linhas.has(id); vez += 1) {
      const igual = linhas.get(id);
      if (igual?.comoCorrigir === nova.comoCorrigir) {
        linhas.set(id, { ...igual, ...unirMarcasAmazon(igual, nova) });
        return;
      }
      id = `${nova.id}#${vez}`;
    }
    linhas.set(id, { ...nova, id });
  };
  semRepetirOValor(avaliacao.erros).forEach((erro) => guardar(doErro(erro)));
  for (const { atributo } of ficha.ilegiveis) guardar(doGuardado(atributo, 'não pode ser lido'));
  for (const atributo of Object.keys(ficha.valores)) {
    if (!vaiNoEnvio(atributo)) guardar(doGuardado(atributo, 'não será enviado'));
  }
  return [...linhas.values()];
}
