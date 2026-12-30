import { z } from 'zod';
import { PEDEM_MAIS_ITENS, lugaresDoErroAmazon } from './alvos';
import {
  type CalculadosFichaAmazon,
  type CalculoAmazon,
  calculoDoAtributoAmazon,
  valorCalculadoAmazon,
} from './calculados';
import {
  cabeNoControleAmazon,
  chavesDesconhecidasAmazon,
  ehNossoAmazon,
  parteDoCampoAmazon,
  vazioFichaAmazon,
} from './escrita';
import { ehObjetoJson, jsonCanonico, lerPropria } from './jsonCanonico';
import type { AvaliacaoFichaAmazon, ObrigatorioAmazon } from './obrigatorios';
import { ehData } from './palavrasPadrao';
import {
  type ControleFichaAmazon,
  MOTIVO_JSON_FICHA_AMAZON,
  type MotivoJsonFichaAmazon,
  type NoFichaAmazon,
  type NoFolhaAmazon,
  type NoGrupoAmazon,
  type NoListaAmazon,
  type ProjecaoFichaAmazon,
  SECAO_OUTROS,
  idDoCampoAmazon,
} from './projecao';
import { type CaminhoFichaAmazon, type ErroFichaAmazon, REGRA_FICHA_AMAZON } from './regras';
import type { AtributoIlegivelAmazon, ValoresFichaAmazon } from './valoresDaFicha';

/**
 * A draft laid over its form: what the page draws, as plain data. Made again on every change, after
 * `valoresConferidosAmazon` and `avaliarFichaAmazon`.
 *
 * ## Nothing is missing
 *
 * It starts from every attribute of the schema, plus what is required now, what is stored and what an
 * error names. A field Amazon marks as hidden is `recolhido`, a flag, and never while it is required,
 * filled in or wrong. A stored value that does not fit its control is a JSON box with the value as it
 * is (a text that is not a day: a text field); a key or an attribute the schema does not have is
 * `removido`: shown, and it can be discarded. Only a value stored under a computed name is not shown,
 * because it is never sent: `sobra` says it is there.
 *
 * ## Values are shown as stored
 *
 * Never converted: `"1"` in a number field is a JSON box, not a 1. Writing `valor` back at `caminho`
 * changes nothing.
 */

export const situacaoCampoAmazonSchema = z.enum([
  'editavel',
  /** Amazon has this very value and refuses a change of it. */
  'travado',
  /** The ERP computes it when it sends. */
  'calculado',
  /** Stored, and not in this product type. It can only be discarded, by clearing it. */
  'removido',
  /**
   * A rule of Amazon names it and nothing describes it, so no value can be right. Inside an attribute
   * it is drawn also while nothing asks for it: tell the person only when it is `obrigatorio`.
   */
  'indisponivel',
]);
export type SituacaoCampoAmazon = z.infer<typeof situacaoCampoAmazonSchema>;

/** Named members of {@link situacaoCampoAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const SITUACAO_CAMPO_AMAZON = {
  editavel: 'editavel',
  travado: 'travado',
  calculado: 'calculado',
  removido: 'removido',
  indisponivel: 'indisponivel',
} as const satisfies Record<string, SituacaoCampoAmazon>;

const S = SITUACAO_CAMPO_AMAZON;
const M = MOTIVO_JSON_FICHA_AMAZON;

export interface CampoFichaAmazon {
  readonly tipo: 'campo';
  readonly id: string;
  readonly atributo: string;
  /** As in `ErroFichaAmazon.caminho`. Where `comValorDoCampoAmazon` writes. */
  readonly caminho: CaminhoFichaAmazon;
  readonly titulo: string;
  readonly ajuda: string | null;
  readonly exemplos: readonly string[];
  readonly controle: ControleFichaAmazon;
  readonly valor: unknown;
  readonly vazio: boolean;
  /**
   * Required now, by the schema or by a condition. Inside an attribute, a field that only a condition
   * asks for has the mark while it is empty: it is the error that tells.
   */
  readonly obrigatorio: boolean;
  /** Hidden by Amazon, optional, empty and with no problem: the page may fold it. */
  readonly recolhido: boolean;
  readonly travaDepoisDeCriado: boolean;
  readonly situacao: SituacaoCampoAmazon;
}

export interface GrupoDesenhadoAmazon {
  readonly tipo: 'grupo';
  readonly titulo: string;
  readonly caminho: CaminhoFichaAmazon;
  /** Required now. The only mark there is when every field in it is optional. */
  readonly obrigatorio: boolean;
  readonly pecas: readonly PecaFichaAmazon[];
}

export interface LinhaDesenhadaAmazon {
  readonly caminho: CaminhoFichaAmazon;
  /** An EXTRA blank row, after a row that has a value: nothing in it is ever required. */
  readonly nova: boolean;
  readonly pecas: readonly PecaFichaAmazon[];
}

export interface ListaDesenhadaAmazon {
  readonly tipo: 'lista';
  readonly titulo: string;
  readonly caminho: CaminhoFichaAmazon;
  /** As in {@link GrupoDesenhadoAmazon}. */
  readonly obrigatorio: boolean;
  /** `false`: one row of ours at most, so it needs no list around it. `mantidas` may have more. */
  readonly repetida: boolean;
  /** How many rows of ours fit; `null` = no limit. */
  readonly limite: number | null;
  /** Never empty. */
  readonly linhas: readonly LinhaDesenhadaAmazon[];
  /** The rows of another language, store or currency: shown, never edited, removable. */
  readonly mantidas: readonly { readonly caminho: CaminhoFichaAmazon; readonly valor: unknown }[];
}

export type PecaFichaAmazon = CampoFichaAmazon | GrupoDesenhadoAmazon | ListaDesenhadaAmazon;

export interface AtributoDesenhadoAmazon {
  readonly atributo: string;
  readonly titulo: string;
  readonly ajuda: string | null;
  /** What the ERP computes it from; `null` = a person fills it in. */
  readonly calculo: CalculoAmazon | null;
  readonly obrigatorio: ObrigatorioAmazon | null;
  /** The stored text that cannot be read. The field is empty, and a new value replaces the text. */
  readonly ilegivel: AtributoIlegivelAmazon | null;
  /** Something is stored under this computed name. It is not shown nor sent: offer to discard it. */
  readonly sobra: boolean;
  /**
   * Nothing in the value drawn here. A value only in another language is not nothing. Of a computed
   * one: the caller did not give its value, which may still be sent.
   */
  readonly vazio: boolean;
  readonly recolhido: boolean;
  /** Never empty. */
  readonly pecas: readonly PecaFichaAmazon[];
}

export interface SecaoDesenhadaAmazon {
  readonly id: string;
  readonly titulo: string;
  readonly descricao: string | null;
  readonly atributos: readonly AtributoDesenhadoAmazon[];
}

export interface EntradaDesenhoAmazon {
  readonly projecao: ProjecaoFichaAmazon;
  readonly ficha: ValoresFichaAmazon;
  readonly calculados: CalculadosFichaAmazon;
  readonly avaliacao: AvaliacaoFichaAmazon;
  /** The attributes of the live listing; `null` = not on Amazon yet. */
  readonly aoVivo: Readonly<Record<string, unknown>> | null;
  /** Attributes another source complains about (Amazon's own issues): never folded. */
  readonly comProblema: ReadonlySet<string>;
}

/* ------------------------------------- errors -------------------------------------- */

/** What the errors say about places, by id. */
interface Apontados {
  /** The attributes some error names. */
  readonly atributos: ReadonlySet<string>;
  /** Every place an error points at, and everything that holds it. */
  readonly lugares: ReadonlySet<string>;
  /** The keys a `required` misses. */
  readonly faltando: ReadonlySet<string>;
  /** The lists that need one more item. */
  readonly pedemMais: ReadonlySet<string>;
}

function lerErros(erros: readonly ErroFichaAmazon[]): Apontados {
  const atributos = new Set<string>();
  const lugares = new Set<string>();
  const faltando = new Set<string>();
  const pedemMais = new Set<string>();
  for (const erro of erros) {
    if (PEDEM_MAIS_ITENS.has(erro.regra)) pedemMais.add(idDoCampoAmazon(erro.caminho));
    erro.atributos.forEach((atributo) => atributos.add(atributo));
    for (const lugar of lugaresDoErroAmazon(erro)) {
      atributos.add(String(lugar[0]));
      for (let ate = lugar.length; ate > 0; ate -= 1) {
        lugares.add(idDoCampoAmazon(lugar.slice(0, ate)));
      }
      if (erro.regra === REGRA_FICHA_AMAZON.required) faltando.add(idDoCampoAmazon(lugar));
    }
  }
  return { atributos, lugares, faltando, pedemMais };
}

/* ------------------------------------- one field ------------------------------------ */

/** What is the same for every field of one attribute. */
interface Traco {
  readonly situacao: SituacaoCampoAmazon;
  readonly apontados: Apontados;
  readonly recolher: boolean;
  /** Is this value on Amazon already? Each live value answers "yes" once. */
  readonly aoVivo: (caminho: CaminhoFichaAmazon, valor: unknown) => boolean;
}

interface Onde {
  readonly valor: unknown;
  readonly caminho: CaminhoFichaAmazon;
  /** Required now: this node, not something that holds it. */
  readonly exigido: boolean;
}

function ausente(valor: unknown): boolean {
  return valor === undefined || valor === null;
}

function caixa(motivo: MotivoJsonFichaAmazon): ControleFichaAmazon {
  return { tipo: 'json', motivo };
}

/** The control for the value that is stored. One that cannot show it gives way to a JSON box. */
function controleDoValor(controle: ControleFichaAmazon, valor: unknown): ControleFichaAmazon {
  if (ausente(valor)) return controle;
  let cabe = true;
  if (controle.tipo === 'sim-nao') cabe = typeof valor === 'boolean';
  else if (controle.tipo === 'numero') cabe = typeof valor === 'number';
  else if (controle.tipo === 'data' && typeof valor === 'string') {
    // Any other text would show as an empty date.
    if (!ehData(valor)) {
      return { tipo: 'texto', formato: 'date', maxCaracteres: null, maxBytes: null };
    }
  } else if (controle.tipo !== 'lista' && controle.tipo !== 'json') {
    cabe = typeof valor === 'string';
  }
  return cabe ? controle : caixa(M.valorNaoEncaixa);
}

function campo(
  traco: Traco,
  no: NoFichaAmazon,
  controle: ControleFichaAmazon,
  { valor, caminho, exigido: obrigatorio }: Onde,
): CampoFichaAmazon {
  const id = idDoCampoAmazon(caminho);
  const vazio = vazioFichaAmazon(no, valor);
  let { situacao } = traco;
  if (situacao === S.editavel) {
    if (no.tipo === 'folha' && no.semSaida) situacao = vazio ? S.indisponivel : S.removido;
    else if (no.travaDepoisDeCriado && !vazio && traco.aoVivo(caminho, valor)) situacao = S.travado;
  }
  return {
    tipo: 'campo',
    id,
    atributo: String(caminho[0]),
    caminho,
    titulo: no.titulo,
    ajuda: no.ajuda,
    exemplos: no.exemplos,
    controle,
    valor,
    vazio,
    obrigatorio,
    recolhido:
      traco.recolher && no.oculto && vazio && !obrigatorio && !traco.apontados.lugares.has(id),
    travaDepoisDeCriado: no.travaDepoisDeCriado,
    situacao,
  };
}

/** A name with no schema: an attribute that left the product type, or an unknown key. */
function semDescricao(chave: string, motivo: MotivoJsonFichaAmazon): NoFolhaAmazon {
  return {
    tipo: 'folha',
    chave,
    titulo: chave,
    ajuda: null,
    exemplos: [],
    oculto: false,
    travaDepoisDeCriado: false,
    exigidoPeloPai: false,
    controle: caixa(motivo),
    semSaida: false,
  };
}

/** Only some `required` knows this name. */
export function ehSemEsquemaAmazon(no: NoFichaAmazon | undefined): boolean {
  const controle = no?.tipo === 'folha' ? no.controle : null;
  return controle?.tipo === 'json' && controle.motivo === M.semEsquema;
}

/* ---------------------------------- objects and lists -------------------------------- */

function todosRecolhidos(pecas: readonly PecaFichaAmazon[]): boolean {
  return camposDoDesenhoAmazon(pecas).every((dele) => dele.recolhido);
}

/** Is every field that is open one a person cannot type in? */
function semOndeDigitar(pecas: readonly PecaFichaAmazon[]): boolean {
  return camposDoDesenhoAmazon(pecas).every(
    ({ recolhido, situacao }) => recolhido || situacao === S.travado || situacao === S.indisponivel,
  );
}

function desenhar(traco: Traco, no: NoFichaAmazon, onde: Onde): readonly PecaFichaAmazon[] {
  const pecas = desenharComo(traco, no, onde);
  const falta = onde.exigido && vazioFichaAmazon(no, onde.valor);
  const pedido = falta || traco.apontados.lugares.has(idDoCampoAmazon(onde.caminho));
  // Asked for, or wrong, and Amazon hides everything a person can type in: open, or there is nowhere
  // to answer.
  const abrir = traco.recolher && pedido && semOndeDigitar(pecas);
  return abrir ? desenharComo({ ...traco, recolher: false }, no, onde) : pecas;
}

function desenharComo(traco: Traco, no: NoFichaAmazon, onde: Onde): readonly PecaFichaAmazon[] {
  const { valor } = onde;
  if (no.tipo === 'folha') return [campo(traco, no, controleDoValor(no.controle, valor), onde)];
  const cabe = no.tipo === 'lista' ? Array.isArray(valor) : ehObjetoJson(valor);
  // An object with the selector of another language is not ours to edit field by field either.
  if (!ausente(valor) && !(cabe && ehNossoAmazon(no, valor))) {
    return [campo(traco, no, caixa(M.valorNaoEncaixa), onde)];
  }
  return no.tipo === 'lista' ? [desenharLista(traco, no, onde)] : desenharGrupo(traco, no, onde);
}

function desenharGrupo(traco: Traco, no: NoGrupoAmazon, onde: Onde): readonly PecaFichaAmazon[] {
  const { valor, caminho } = onde;
  const temValor = !vazioFichaAmazon(no, valor);
  const descritos = no.campos.filter((filho) => !ehSemEsquemaAmazon(filho));
  const exigido = (filho: NoFichaAmazon): boolean => {
    if (traco.apontados.faltando.has(idDoCampoAmazon([...caminho, filho.chave ?? '']))) return true;
    if (filho.exigidoPeloPai) return temValor || onde.exigido;
    // The one field of a required object is the only way to fill it in.
    return onde.exigido && descritos.length === 1 && descritos[0] === filho;
  };

  const pecas: PecaFichaAmazon[] = [];
  if (no.controle && cabeNoControleAmazon(valor)) {
    const parte = parteDoCampoAmazon(no, valor);
    const algum = onde.exigido || no.campos.some(exigido);
    pecas.push(campo(traco, no, no.controle, { ...onde, valor: parte, exigido: algum }));
  } else {
    for (const filho of no.campos) {
      const chave = filho.chave ?? '';
      const obrigatorio = exigido(filho);
      const aqui = { valor: lerPropria(valor, chave), caminho: [...caminho, chave] };
      const dele = desenhar(traco, filho, { ...aqui, exigido: obrigatorio });
      const [so] = dele;
      // One field with the object's own title needs no frame around it.
      const semMoldura = dele.length === 1 && so?.tipo === 'campo' && so.titulo === filho.titulo;
      if (filho.tipo !== 'grupo' || semMoldura) pecas.push(...dele);
      else {
        const { titulo } = filho;
        pecas.push({ tipo: 'grupo', titulo, caminho: aqui.caminho, obrigatorio, pecas: dele });
      }
    }
  }
  const objeto = ehObjetoJson(valor) ? valor : {};
  for (const chave of chavesDesconhecidasAmazon(no, objeto)) {
    const desconhecida = semDescricao(chave, M.chaveDesconhecida);
    const aqui = { valor: objeto[chave], caminho: [...caminho, chave], exigido: false };
    const situacao = traco.situacao === S.editavel ? S.removido : traco.situacao;
    pecas.push(campo({ ...traco, situacao }, desconhecida, desconhecida.controle, aqui));
  }
  return pecas;
}

function desenharLista(traco: Traco, no: NoListaAmazon, onde: Onde): ListaDesenhadaAmazon {
  const { caminho } = onde;
  const itens: readonly unknown[] = Array.isArray(onde.valor) ? onde.valor : [];
  const mantidas: { readonly caminho: CaminhoFichaAmazon; readonly valor: unknown }[] = [];
  const linhas: LinhaDesenhadaAmazon[] = [];
  const vazia = vazioFichaAmazon(no, onde.valor);
  const pedeMais = traco.apontados.pedemMais.has(idDoCampoAmazon(caminho));
  const comValor = itens.findIndex(
    (item) => ehNossoAmazon(no.item, item) && !vazioFichaAmazon(no.item, item),
  );
  const linha = (indice: number, valor: unknown, nova: boolean): void => {
    const aqui = [...caminho, indice];
    // A required list needs one value: in the row that has it, or in the first when none has.
    const exigido = onde.exigido && (vazia ? linhas.length === 0 : indice === comValor);
    const daLinha = { valor, caminho: aqui, exigido };
    let pecas = desenhar(traco, no.item, daLinha);
    // One more item goes in a blank row, so that row is open too.
    if (pedeMais && vazioFichaAmazon(no.item, valor) && semOndeDigitar(pecas)) {
      pecas = desenhar({ ...traco, recolher: false }, no.item, daLinha);
    }
    linhas.push({ caminho: aqui, nova, pecas });
  };
  let ultima: unknown;
  itens.forEach((item, i) => {
    if (ehNossoAmazon(no.item, item)) {
      linha(i, item, false);
      ultima = item;
    } else mantidas.push({ caminho: [...caminho, i], valor: item });
  });

  const { maxNossos, maxItens } = no;
  const cabem = maxItens === null ? null : Math.max(0, maxItens - mantidas.length);
  const limite = menorLimite(maxNossos, cabem);
  if (linhas.length === 0) {
    // Also when nothing fits: the person types, and then sees what to remove.
    linha(itens.length, undefined, false);
  } else if (
    traco.situacao === S.editavel &&
    !vazioFichaAmazon(no.item, ultima) &&
    (limite === null || linhas.length < limite)
  ) {
    linha(itens.length, undefined, true);
  }
  const repetida = menorLimite(maxNossos, maxItens) !== 1 || linhas.length > 1;
  const { exigido: obrigatorio } = onde;
  const daLista = { titulo: no.titulo, caminho, obrigatorio, repetida, limite };
  return { tipo: 'lista', ...daLista, linhas, mantidas };
}

function menorLimite(a: number | null, b: number | null): number | null {
  return a === null || b === null ? (a ?? b) : Math.min(a, b);
}

/** Every field, in order. The extra blank rows are left out: nobody has to fill them in. */
export function camposDoDesenhoAmazon(
  pecas: readonly PecaFichaAmazon[],
): readonly CampoFichaAmazon[] {
  return pecas.flatMap((peca) => {
    if (peca.tipo === 'campo') return [peca];
    if (peca.tipo === 'grupo') return camposDoDesenhoAmazon(peca.pecas);
    return peca.linhas.flatMap((linha) => (linha.nova ? [] : camposDoDesenhoAmazon(linha.pecas)));
  });
}

/* ------------------------------------ the whole form ---------------------------------- */

/**
 * The live values of one attribute, each to be found once. A field is compared by its own value, in
 * whatever row: removing a row shifts the others. So in a list of rows with several fields, a value
 * another live row has locks too.
 */
function valoresAoVivo(no: NoFichaAmazon, valor: unknown): Traco['aoVivo'] {
  const textoDe = (caminho: CaminhoFichaAmazon, dele: unknown): string => {
    const campos = caminho.filter((passo) => typeof passo === 'string');
    return `${idDoCampoAmazon(campos)} ${jsonCanonico(dele)}`;
  };
  const listar = (): string[] => {
    // Not `editavel`, so this drawing asks nothing about live values.
    const situacao = S.calculado;
    const traco = { situacao, apontados: lerErros([]), recolher: false, aoVivo: () => false };
    const vivos = desenhar(traco, no, { valor, caminho: [no.chave ?? ''], exigido: false });
    return camposDoDesenhoAmazon(vivos).flatMap((vivo) =>
      vivo.vazio ? [] : [textoDe(vivo.caminho, vivo.valor)],
    );
  };
  let restam: string[] | null = null;
  /** A field can be drawn twice, the second time to open what is folded: the answer is the same. */
  const ditas = new Map<string, boolean>();
  return (caminho, dele) => {
    const id = idDoCampoAmazon(caminho);
    const dita = ditas.get(id);
    if (dita !== undefined) return dita;
    // Most attributes never lock, so most never pay for this.
    restam ??= listar();
    const achado = restam.indexOf(textoDe(caminho, dele));
    if (achado >= 0) restam.splice(achado, 1);
    ditas.set(id, achado >= 0);
    return achado >= 0;
  };
}

/** The whole form with the draft in it, in the order of the projection's sections. */
export function desenharFichaAmazon(
  entrada: EntradaDesenhoAmazon,
): readonly SecaoDesenhadaAmazon[] {
  const { projecao, ficha, calculados, avaliacao, aoVivo, comProblema } = entrada;
  const apontados = lerErros(avaliacao.erros);
  const ilegiveis = new Map(ficha.ilegiveis.map((ilegivel) => [ilegivel.atributo, ilegivel]));
  const guardados = new Set([...Object.keys(ficha.valores), ...ilegiveis.keys()]);
  /** Required now, stored, or named by an error. */
  const citados = new Set([...avaliacao.obrigatorios.keys(), ...guardados, ...apontados.atributos]);

  const desenharAtributo = (atributo: string): AtributoDesenhadoAmazon => {
    const conhecido = projecao.atributos.get(atributo);
    const no = conhecido ?? semDescricao(atributo, M.semEsquema);
    const calculo = calculoDoAtributoAmazon(atributo);
    const obrigatorio = avaliacao.obrigatorios.get(atributo) ?? null;
    const ilegivel = ilegiveis.get(atributo) ?? null;
    const valor =
      calculo === null
        ? lerPropria(ficha.valores, atributo)
        : valorCalculadoAmazon(calculados, atributo);
    const guardado = guardados.has(atributo);
    const sobra = calculo !== null && guardado;
    const vazio = vazioFichaAmazon(no, valor);
    const semProblema = !apontados.atributos.has(atributo) && !comProblema.has(atributo);
    const semNo = guardado ? S.removido : S.indisponivel;

    const pecasDele = (recolher: boolean): readonly PecaFichaAmazon[] => {
      const traco: Traco = {
        situacao: calculo !== null ? S.calculado : conhecido ? S.editavel : semNo,
        apontados,
        recolher,
        aoVivo: aoVivo ? valoresAoVivo(no, lerPropria(aoVivo, atributo)) : () => false,
      };
      const exigido = obrigatorio !== null;
      return desenhar(traco, no, { valor, caminho: [atributo], exigido });
    };
    let pecas = pecasDele(!comProblema.has(atributo));
    const fechado = todosRecolhidos(pecas);
    const recolhido =
      (no.oculto || fechado) &&
      semProblema &&
      obrigatorio === null &&
      ilegivel === null &&
      !sobra &&
      vazio;
    // Open, with every field folded, it would be a title with nothing under it.
    if (!recolhido && fechado) pecas = pecasDele(false);
    const { titulo, ajuda } = no;
    return {
      ...{ atributo, titulo, ajuda, calculo, obrigatorio, ilegivel },
      ...{ sobra, vazio, recolhido, pecas },
    };
  };

  /** A name only some `required` knows says nothing while nobody asks for it. */
  const aparece = (atributo: string): boolean => {
    const semEsquema = ehSemEsquemaAmazon(projecao.atributos.get(atributo));
    return !semEsquema || citados.has(atributo) || comProblema.has(atributo);
  };

  const foraDoTipo = [...citados].filter((atributo) => !projecao.atributos.has(atributo));
  const [ultima] = projecao.secoes.slice(-1);
  const outros = ultima?.id === SECAO_OUTROS.id ? ultima : { ...SECAO_OUTROS, atributos: [] };
  const secoes = [
    ...projecao.secoes.filter((secao) => secao !== outros),
    { ...outros, atributos: [...outros.atributos, ...foraDoTipo] },
  ];
  return secoes
    .map((secao) => ({
      ...secao,
      atributos: secao.atributos.filter(aparece).map(desenharAtributo),
    }))
    .filter(({ atributos }) => atributos.length > 0);
}
