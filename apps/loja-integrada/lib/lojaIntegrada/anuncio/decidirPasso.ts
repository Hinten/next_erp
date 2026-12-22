/**
 * The next step of a listing job (master plan step 11), from the stored document and the step that
 * just ended. Pure: no clock, no I/O, no Firestore, no input mutated.
 *
 * Status actions (Pausar, Reativar) name the ROOT in every step. Enviar walks the members in their
 * stored order, parent first, then the photos (those the root does not skip), then — only when the root is believed hidden AND
 * this click marked "Mostrar" — the same gate rows as Reativar. This module fixes only the ORDER
 * the steps run in: a member not done is never passed over, a step that did
 * not finish its stage is named again, and the parent is shown only on that click's "Mostrar".
 */
import {
  ACAO_ANUNCIO_LI,
  type AnuncioLojaIntegrada,
  ETAPA_ANUNCIO_LI,
  type EtapaAnuncioLi,
  vinculoNomeiaLi,
  vinculoPublicadoLi,
} from '@delfrance/schemas';

export interface PassoTerminadoLi {
  readonly etapa: EtapaAnuncioLi;
  readonly produtoId: string;
  /** `false`: the stage loops inside itself, so the same step comes again. */
  readonly estagioTerminado: boolean;
}

/** What the caller believes from the facts that still name a linked store id. */
export interface CrencasAnuncioLi {
  readonly raizOculta: boolean;
  readonly ocultosCridos: ReadonlySet<string>;
}

/**
 * An `ocultos` entry counts only while it still names the linked store id: the root's through this
 * conta's link documents (`vinculoPublicadoLi`), a child's through the id its member was found with.
 * An unlinked or re-linked product starts clean.
 */
export function crencasDoAnuncioLi(
  contaId: string,
  doc: Pick<AnuncioLojaIntegrada, 'produtoId' | 'membros' | 'ocultos'>,
  linksDaRaiz: readonly unknown[],
): CrencasAnuncioLi {
  const ocultoDaRaiz = Object.hasOwn(doc.ocultos, doc.produtoId)
    ? doc.ocultos[doc.produtoId]
    : undefined;
  const raizOculta =
    ocultoDaRaiz !== undefined &&
    vinculoNomeiaLi(vinculoPublicadoLi(contaId, linksDaRaiz), ocultoDaRaiz);
  const ocultosCridos = new Set<string>();
  for (const m of doc.membros) {
    if (m.produtoId === doc.produtoId || m.idLi === null) continue;
    if (Object.hasOwn(doc.ocultos, m.produtoId) && doc.ocultos[m.produtoId] === m.idLi) {
      ocultosCridos.add(m.produtoId);
    }
  }
  return { raizOculta, ocultosCridos };
}

export interface PassoDoAnuncioLi {
  readonly produtoId: string;
  readonly etapa: EtapaAnuncioLi;
  readonly pausas: 0;
}

/** `concluidos`: the members this step finished, for the caller to mark `feito`. */
export type PassoDecididoLi =
  | { readonly kind: 'passo'; readonly passo: PassoDoAnuncioLi; readonly concluidos: string[] }
  | { readonly kind: 'fim'; readonly concluidos: string[] };

type Doc = Pick<AnuncioLojaIntegrada, 'acao' | 'produtoId' | 'membros' | 'gate' | 'opcoes'>;
type Membro = AnuncioLojaIntegrada['membros'][number];

const E = ETAPA_ANUNCIO_LI;

/** The order of a member's own steps. */
const RANK_DO_MEMBRO: readonly EtapaAnuncioLi[] = [
  E.conferirOrfao,
  E.criar,
  E.corpo,
  E.preco,
  E.estoque,
  E.mostrar,
];

/** The photo steps, in their order: they run on the root, after every member's own steps. */
export const ETAPAS_FOTOS_LI: readonly EtapaAnuncioLi[] = [E.foto, E.conferirFotos, E.apagarFoto];

const PORTAO: readonly EtapaAnuncioLi[] = [E.gate, E.conferirFilho, E.mostrarPai];

function passo(produtoId: string, etapa: EtapaAnuncioLi, concluidos: string[]): PassoDecididoLi {
  return { kind: 'passo', passo: { produtoId, etapa, pausas: 0 }, concluidos };
}

function programacao(): never {
  throw new TypeError('decidirPasso: etapa fora da coluna da ação');
}

/** The gate rows (Reativar, and Enviar's last stage). `terminado` null: the first gate step. */
function portao(
  doc: Doc,
  terminado: PassoTerminadoLi | null,
  concluidos: string[],
): PassoDecididoLi {
  const raiz = doc.produtoId;
  const gate = doc.gate;
  const semPortao = gate === null || gate.ids.length === 0;
  const aposPortao = () =>
    gate !== null && gate.aConferir.length > 0
      ? passo(raiz, E.conferirFilho, concluidos)
      : passo(raiz, E.mostrarPai, concluidos);
  if (terminado === null) return semPortao ? passo(raiz, E.gate, concluidos) : aposPortao();
  if (terminado.etapa === E.gate || terminado.etapa === E.conferirFilho) {
    return terminado.estagioTerminado ? aposPortao() : passo(raiz, terminado.etapa, concluidos);
  }
  if (terminado.etapa !== E.mostrarPai) return programacao();
  if (semPortao) return passo(raiz, E.gate, concluidos);
  return terminado.estagioTerminado
    ? { kind: 'fim', concluidos }
    : passo(raiz, E.mostrarPai, concluidos);
}

/** Every step `pular` may name, in the order the steps run. */
const ETAPAS_PULAVEIS: readonly EtapaAnuncioLi[] = [...RANK_DO_MEMBRO, ...ETAPAS_FOTOS_LI];

/**
 * `membros` with `etapas` added to `produtoId`'s `pular`, in the order the steps run, each once; every
 * other member is the same object. The one writer of a non-empty `pular`. A photo step is skipped
 * only through the ROOT's `pular`.
 */
export function pularNoMembroLi(
  membros: readonly Membro[],
  produtoId: string,
  etapas: readonly EtapaAnuncioLi[],
): Membro[] {
  if (!membros.some((m) => m.produtoId === produtoId)) {
    throw new TypeError('decidirPasso: membro desconhecido');
  }
  return membros.map((m) =>
    m.produtoId !== produtoId
      ? m
      : { ...m, pular: ETAPAS_PULAVEIS.filter((x) => m.pular.includes(x) || etapas.includes(x)) },
  );
}

/** A member's own steps, by its class for the run, minus `pular`. */
function etapasDoMembro(
  membro: Membro,
  ehRaiz: boolean,
  crencas: CrencasAnuncioLi,
): EtapaAnuncioLi[] {
  let etapas: readonly EtapaAnuncioLi[];
  if (ehRaiz) etapas = membro.idLi === null ? [E.criar] : [E.corpo];
  else if (membro.idLi === null) etapas = [E.criar, E.preco, E.estoque, E.mostrar];
  else if (crencas.ocultosCridos.has(membro.produtoId)) {
    etapas = [E.corpo, E.preco, E.estoque, E.mostrar];
  } else etapas = [E.corpo];
  return etapas.filter((e) => !membro.pular.includes(e));
}

function enviar(
  doc: Doc,
  terminado: PassoTerminadoLi | null,
  crencas: CrencasAnuncioLi,
): PassoDecididoLi {
  const raiz = doc.produtoId;
  const concluidos: string[] = [];
  if (terminado === null) return passo(raiz, E.conferirCadastro, concluidos);
  // `mostrar-pai` sent back by a changed variation list goes through the gate rows.
  if (!terminado.estagioTerminado && terminado.etapa !== E.mostrarPai) {
    return passo(terminado.produtoId, terminado.etapa, concluidos);
  }

  const doMembro = RANK_DO_MEMBRO.includes(terminado.etapa);
  if (doMembro && !doc.membros.some((m) => m.produtoId === terminado.produtoId)) programacao();
  const naoFeitos = doc.membros.filter((m) => !m.feito);
  for (const membro of naoFeitos) {
    const etapas = etapasDoMembro(membro, membro.produtoId === raiz, crencas);
    const depois =
      doMembro && membro.produtoId === terminado.produtoId
        ? RANK_DO_MEMBRO.indexOf(terminado.etapa)
        : -1;
    const proxima = etapas.find((e) => RANK_DO_MEMBRO.indexOf(e) > depois);
    if (proxima !== undefined) return passo(membro.produtoId, proxima, concluidos);
    concluidos.push(membro.produtoId);
  }

  const iFoto = ETAPAS_FOTOS_LI.indexOf(terminado.etapa);
  if (terminado.etapa === E.conferirCadastro || doMembro || iFoto !== -1) {
    const puladas = doc.membros.find((m) => m.produtoId === raiz)?.pular ?? [];
    const foto = ETAPAS_FOTOS_LI.find((f, i) => i > iFoto && !puladas.includes(f));
    if (foto !== undefined) return passo(raiz, foto, concluidos);
    return crencas.raizOculta && doc.opcoes.mostrar
      ? portao(doc, null, concluidos)
      : { kind: 'fim', concluidos };
  }
  if (!PORTAO.includes(terminado.etapa)) return programacao();
  // A belief that changed since the gate began ends the run: the parent is not shown.
  if (!crencas.raizOculta || !doc.opcoes.mostrar) return { kind: 'fim', concluidos };
  return portao(doc, terminado, concluidos);
}

export function decidirPassoLi(
  doc: Doc,
  terminado: PassoTerminadoLi | null,
  crencas: CrencasAnuncioLi,
): PassoDecididoLi {
  switch (doc.acao) {
    case ACAO_ANUNCIO_LI.pausar:
      if (terminado === null) return passo(doc.produtoId, E.pausar, []);
      if (terminado.etapa !== E.pausar) return programacao();
      return terminado.estagioTerminado
        ? { kind: 'fim', concluidos: [] }
        : passo(doc.produtoId, E.pausar, []);
    case ACAO_ANUNCIO_LI.reativar:
      return portao(doc, terminado, []);
    case ACAO_ANUNCIO_LI.enviar:
      return enviar(doc, terminado, crencas);
  }
}
