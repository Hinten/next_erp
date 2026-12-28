/**
 * The Enviar's photo steps (master plan step 11): the main product's photos become the ERP's. They
 * run on the root, after every member's own steps. The rules are the shared pure module's
 * (`fotosLojaIntegrada.ts`); what the ERP offers is `fotosErp.ts`'s. Each task starts from its own
 * GET of the main product (identity, brake, trash, block) and does at most ONE photo write.
 *
 * - `foto`: settle a POST whose answer was lost, decide, then one POST per task until every listed
 *   photo was posted or refused, or until so many were refused that the old set stays. A delete phase
 *   a dead run left open is finished first, one DELETE per task, and the decision is taken again on
 *   the read that found nothing left to delete.
 * - `conferir-fotos`: the look at what the store shows. A posted photo it does not show is looked at
 *   twice more, then counts as refused. More than half accepted: the old set goes. Otherwise the new
 *   photos go and the old set stays; with no old set, what got in stays.
 * - `apagar-foto`: that delete phase, one DELETE per task, then the read that closes it.
 *
 * The root's `corpo` asks the same decision of its own read first ({@link fotosNoCorpoLi}): when no
 * photo is to be sent or deleted, the three steps are skipped and the family costs no photo call.
 *
 * The record `fotos` says which store photos are ours. It is a fact, and every write of it names the
 * record it replaces, so a late dispatch never puts an older one back. It is stored BEFORE a POST
 * (`emEnvio`, with the photos the store showed right before) and before the first DELETE of a phase.
 * So a POST whose answer was lost is found by the next read and never sent twice inside
 * `PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS`, and a Pausar that takes the job over stops the next photo
 * write in its reservation: the next Enviar goes on from the record.
 *
 * A refused photo (a 4xx) is a note: no photo step ends the job over it. While the main product is
 * hidden by this document (`primeira`), only photos this document posted are ever deleted.
 *
 * A dry run makes no photo call and writes no record. It logs the photos a run under `on` would post
 * and delete ({@link planejarFotosLi}): a linked main product's from its `corpo`, a new one's from
 * `foto`, with the ERP's list alone. With no photo to post or delete it logs none and adds no dry-run
 * note. When the valve turns a run into a dry run between two photo steps there is no plan, only the
 * note: the photos are not done.
 *
 * ⚠️ A photo's address carries a token: it goes into the POST and nowhere else.
 */
import {
  LiNotFoundError,
  type ProdutoCompletoDetalheLi,
  lerImagensDaListaLi,
} from '@delfrance/integrations-loja-integrada';
import {
  type AnuncioLojaIntegrada,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  type DecisaoFotosLi,
  ETAPA_ANUNCIO_LI,
  type EtapaAnuncioLi,
  FASE_FOTOS_LI,
  type FotoNaoOferecidaLi,
  type ImagemDoDetalheLi,
  type RegistroFotosLi,
  alvosDaFaseLi,
  conferenciaDasFotosLi,
  decidirFotosLi,
  faseDeApagarSegueLi,
  fecharFaseLi,
  naoAdiantaPostarLi,
  proximaFotoLi,
  recusadasDaListaLi,
  resolverEmEnvioLi,
  resultadoDasRecusadasLi,
  semFotoApagadaLi,
} from '@delfrance/schemas';

import {
  type FotoDoPlanoLi,
  classificarFalhaDeCriacaoLi,
  escreverImagemApagadaLi,
  escreverImagemNovaLi,
  registrarPlanoDeFotosLi,
} from '../core/escrita';
import { MODO_LI } from '../core/valvulas';
import { idLiCriadoLi, simulacaoLi } from './criacaoAnuncio';
import { ETAPAS_FOTOS_LI, pularNoMembroLi } from './decidirPasso';
import { ausenteNoErp, erro, feito, fim, notaAcumuladaLi } from './desfechoEnviar';
import type { DesfechoDoPassoLi, EntradaComMotorLi, EntradaDoPassoLi } from './despachoAnuncio';
import { modoDoEnviarLi } from './entradaEnviar';
import { rotuloDaRaizLi } from './entradaStatus';
import {
  type FatoAnuncioLi,
  LiReservaPerdidaError,
  type NotaAnuncioLi,
  PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS,
} from './estadoAnuncio';
import {
  falhaDaEscritaAnuncioLi,
  linhaDeAvisoAnuncioLi,
  linhaDeErroAnuncioLi,
  nomeDaLojaAnuncioLi,
} from './falhaDaEscritaAnuncio';
import { type FotosDoErpLi, lerFotosDoErpLi } from './fotosErp';
import { type MembroLidoLi, olharLi } from './membroLido';
import { lerPaiNaLojaLi } from './passosStatus';

/**
 * More looks at a store list that lacks the photos a step counts on: before a posted one counts as
 * refused, and before an open delete phase is left as it is.
 */
const MAX_OLHADAS_FOTOS_LI = 2;

/** The record's change. It lands only while the stored record is still `antes`. */
const fatoFotos = (por: RegistroFotosLi, antes: RegistroFotosLi | null): FatoAnuncioLi => ({
  campo: 'fotos',
  por,
  antes,
});

const simuladoLi = (e: EntradaDoPassoLi): boolean =>
  modoDoEnviarLi(e.deps.ambiente, e.doc.contaId, e.doc.produtoId) !== MODO_LI.on;

/** The root with photo steps skipped, by default every one. */
const semEtapasLi = (
  e: EntradaDoPassoLi,
  etapas: readonly EtapaAnuncioLi[] = ETAPAS_FOTOS_LI,
): AnuncioLojaIntegrada['membros'] => pularNoMembroLi(e.doc.membros, e.doc.produtoId, etapas);

/** The step ends and no photo step follows. */
const semMaisFotosLi = (
  e: EntradaDoPassoLi,
  fatos: readonly FatoAnuncioLi[],
  notas: readonly NotaAnuncioLi[],
): DesfechoDoPassoLi => feito(fatos, notas, { membros: semEtapasLi(e) });

/** The end of a photo step the valve turned into a dry run: the photos are not done, and it shows. */
const fimSimuladoLi = async (
  e: EntradaDoPassoLi,
  fatos: readonly FatoAnuncioLi[] = [],
): Promise<DesfechoDoPassoLi> =>
  semMaisFotosLi(e, fatos, [simulacaoLi(e, await rotuloDaRaizLi(e.db, e.doc.produtoId))]);

/** The stored record, when it is about this store product. */
const registroDaLojaLi = (e: EntradaDoPassoLi, idLi: number): RegistroFotosLi | null =>
  e.doc.fotos?.idLi === idLi ? e.doc.fotos : null;

/* -------------------------------------------------------------------------- */
/*                              What a step reads                              */
/* -------------------------------------------------------------------------- */

interface LojaDasFotosLi {
  readonly kind: 'lida';
  readonly pai: MembroLidoLi<'produto-imagens'>;
  /** Every photo the store lists on the main product. */
  readonly imagens: readonly ImagemDoDetalheLi[];
  /** The record of this store product as stored, then with its open POST settled on this read. */
  readonly guardado: RegistroFotosLi | null;
  readonly registro: RegistroFotosLi | null;
  readonly agoraMs: number;
}

/** The main product's GET with its refusals, its photo list and the record's open POST; or the end. */
async function lerLojaLi(e: EntradaComMotorLi): Promise<LojaDasFotosLi | DesfechoDoPassoLi> {
  const pai = await lerPaiNaLojaLi(e, 'produto-imagens');
  if (pai.kind !== 'lido') return pai;
  const { f0, idLi } = pai;
  const lista = lerImagensDaListaLi(pai.base.detalhe.imagens);
  if (lista.leitura !== 'ok') return olharLi(f0);
  const imagens = lista.itens;
  const guardado = registroDaLojaLi(e, idLi);
  const agoraMs = e.deps.agoraMs();
  let registro = guardado;
  if (guardado !== null) {
    const prazoMs = PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS;
    const envio = resolverEmEnvioLi({ registro: guardado, imagens, agoraMs, prazoMs });
    if (envio.kind === 'em-voo') return olharLi(f0);
    if (envio.kind === 'resolvido') registro = envio.registro;
  }
  return { kind: 'lida', pai, imagens, guardado, registro, agoraMs };
}

/** The step's facts, with the record when it is another one than the stored. */
const fatosLi = (
  e: EntradaDoPassoLi,
  loja: LojaDasFotosLi,
  novo: RegistroFotosLi | null,
): FatoAnuncioLi[] =>
  novo === null || novo === loja.guardado
    ? [...loja.pai.f0]
    : [...loja.pai.f0, fatoFotos(novo, e.doc.fotos)];

/** What a send does with the photos, on one read of the ERP and one of the store. */
const decidirLi = (
  e: EntradaComMotorLi,
  erp: FotosDoErpLi,
  x: Pick<LojaDasFotosLi, 'imagens' | 'registro' | 'agoraMs'> & { readonly idLi: number },
): DecisaoFotosLi =>
  decidirFotosLi({
    registro: x.registro,
    idLi: x.idLi,
    oferta: erp.oferta,
    tabelaEncontrada: erp.tabelaEncontrada,
    imagens: x.imagens,
    primeira: e.crencas.raizOculta,
    agoraMs: x.agoraMs,
  });

/** The record a decision goes on with: today's list to post, or the phase whose photos go. */
function registroDaDecisaoLi(
  x: Exclude<DecisaoFotosLi, { readonly acao: 'nada' }>,
  { oferta }: FotosDoErpLi,
  {
    registro: r,
    idLi,
    agoraMs,
  }: Pick<LojaDasFotosLi, 'registro' | 'agoraMs'> & { readonly idLi: number },
): RegistroFotosLi {
  const { totalFotos } = oferta;
  const lista = oferta.lista.map(({ arquivoId, tabela }) => ({ arquivoId, tabela }));
  if (x.acao === 'comecar') {
    return {
      idLi,
      fase: FASE_FOTOS_LI.enviando,
      totalFotos,
      lista,
      novas: [],
      recusadas: [],
      antigas: [...x.antigas],
      emEnvio: null,
      naLoja: [...x.nossas],
      em: agoraMs,
    };
  }
  if (r === null) throw new TypeError('anuncio: decisão sobre fotos sem registro');
  switch (x.acao) {
    case 'continuar':
      return { ...r, lista, totalFotos };
    case 'terminar':
      return r;
    case 'desfazer':
      return { ...r, fase: FASE_FOTOS_LI.desfazendo, em: agoraMs };
    case 'apagar-extras': {
      const fase = FASE_FOTOS_LI.apagandoAntigas;
      // The delete step counts over the record: a kept set was judged over today's list.
      const contada = r.fase === FASE_FOTOS_LI.mantida ? { lista, totalFotos } : {};
      return { ...r, ...contada, fase, antigas: [...x.ids], em: agoraMs };
    }
  }
}

/** The next photo to post and its file; none left, or no use in posting on ⇒ `null`. */
function proximaDaOfertaLi(
  erp: FotosDoErpLi,
  r: RegistroFotosLi,
  imagens: readonly ImagemDoDetalheLi[],
) {
  const foto = naoAdiantaPostarLi(r, imagens) ? null : proximaFotoLi(r);
  if (foto === null) return null;
  const oferecida = erp.oferta.lista.find((f) => f.arquivoId === foto.arquivoId);
  const url = erp.enderecos.get(foto.arquivoId);
  if (oferecida === undefined || url === undefined) {
    throw new TypeError('anuncio: foto da lista sem endereço');
  }
  return { ...foto, mime: oferecida.mime, url };
}

/* -------------------------------------------------------------------------- */
/*                                  The notes                                  */
/* -------------------------------------------------------------------------- */

const N = CODIGO_NOTA_ANUNCIO_LI;

const MOTIVOS_SEM_ARQUIVO_LI: readonly FotoNaoOferecidaLi['motivo'][] = [
  'sem-arquivo',
  'nao-e-imagem',
];

/** The listed photos the store refused, and what stands instead. */
function notaDasRecusadasLi(
  e: EntradaDoPassoLi,
  erp: FotosDoErpLi,
  r: RegistroFotosLi | null,
  imagens: readonly ImagemDoDetalheLi[],
): NotaAnuncioLi[] {
  if (r === null) return [];
  const nomes = recusadasDaListaLi(r, imagens).map((id) => erp.nomeDaFoto(id, r.lista));
  if (nomes.length === 0) return [];
  const resultado = resultadoDasRecusadasLi(r, imagens);
  return [notaAcumuladaLi(e, N.fotosRecusadas, nomes, (t) => ({ nomes: t, resultado }))];
}

/** What a decision tells the card: the photos with no usable file, then why nothing is sent. */
function notasDaDecisaoLi(
  e: EntradaComMotorLi,
  erp: FotosDoErpLi,
  x: Pick<LojaDasFotosLi, 'imagens' | 'registro'>,
  decisao: DecisaoFotosLi,
): NotaAnuncioLi[] {
  const semArquivo = MOTIVOS_SEM_ARQUIVO_LI.flatMap((motivo) => {
    const nomes = erp.naoOferecidas[motivo];
    if (nomes.length === 0) return [];
    return [notaAcumuladaLi(e, N.fotoSemArquivo, nomes, (t) => ({ nomes: t, motivo }), motivo)];
  });
  const comRecusadas = (r: RegistroFotosLi | null): NotaAnuncioLi[] => [
    ...semArquivo,
    ...notaDasRecusadasLi(e, erp, r, x.imagens),
  ];
  // A right set, with or without others to delete: it stays, whatever the record's phase was.
  const certa = x.registro && { ...x.registro, fase: FASE_FOTOS_LI.apagandoAntigas };
  if (decisao.acao === 'apagar-extras') return comRecusadas(certa);
  if (decisao.acao !== 'nada') return semArquivo;
  switch (decisao.motivo) {
    case 'igual':
      return comRecusadas(certa);
    case 'mantida-recente':
      return comRecusadas(x.registro);
    case 'sem-fotos-no-erp': {
      const novo = e.crencas.raizOculta && x.imagens.length === 0;
      // A product shown before, with no photo on either side, has nothing to say.
      if (!novo && x.imagens.length === 0) return semArquivo;
      return [...semArquivo, notaAcumuladaLi(e, N.semFotosNoErp, [], () => ({ novo }))];
    }
    case 'poucos-arquivos':
      return [...semArquivo, notaAcumuladaLi(e, N.poucosArquivos, [], () => ({}))];
    case 'tabela-nao-encontrada':
      return [...semArquivo, notaAcumuladaLi(e, N.tabelaNaoEncontrada, [], () => ({}))];
    case 'muitas-fotos': {
      const n = x.imagens.length;
      return [...semArquivo, notaAcumuladaLi(e, N.muitasFotos, [], () => ({ n }))];
    }
  }
}

/* -------------------------------------------------------------------------- */
/*                                 The writes                                  */
/* -------------------------------------------------------------------------- */

/** A photo write the engine did not send: an invalid target, no safe copy, or a dry run. */
async function naoEnviadaLi(
  e: EntradaComMotorLi,
  loja: LojaDasFotosLi,
  r:
    | { readonly kind: 'nao-enviado'; readonly motivo: string }
    | { readonly kind: 'sem-restauracao' },
): Promise<DesfechoDoPassoLi> {
  const { contaId, produtoId: raiz, acao } = e.doc;
  const { f0 } = loja.pai;
  if (r.kind === 'sem-restauracao') {
    const params = { rotulo: await rotuloDaRaizLi(e.db, raiz), acao };
    return fim(erro({ codigo: CODIGO_ANUNCIO_LI.semCopiaSegura, params }, f0));
  }
  if (r.motivo === 'alvo-invalido') {
    linhaDeErroAnuncioLi(e.deps, 'alvo-invalido', { contaId, produtoId: raiz });
    return fim(erro({ codigo: CODIGO_ANUNCIO_LI.falhaInterna, params: { acao } }, f0));
  }
  return fimSimuladoLi(e, f0);
}

/** The credential refused on a photo write: the job's end. */
function fimDeCredencialLi(
  e: EntradaDoPassoLi,
  aberto: Parameters<typeof nomeDaLojaAnuncioLi>[0],
  fatos: readonly FatoAnuncioLi[],
): DesfechoDoPassoLi {
  const params = { conta: nomeDaLojaAnuncioLi(aberto, e.doc.contaId) };
  return fim(erro({ codigo: CODIGO_ANUNCIO_LI.credencial, params }, fatos));
}

/**
 * The next photo of the record's list, posted under the record that says so; none left, or no use in
 * posting on ⇒ the step ends. `r` has no open POST. A photo the store answered 4xx is recorded as refused.
 */
async function postarProximaLi(
  e: EntradaComMotorLi,
  erp: FotosDoErpLi,
  loja: LojaDasFotosLi,
  r: RegistroFotosLi,
  notas: readonly NotaAnuncioLi[],
): Promise<DesfechoDoPassoLi> {
  const foto = proximaDaOfertaLi(erp, r, loja.imagens);
  if (foto === null) return feito(fatosLi(e, loja, r), notas);
  const { arquivoId, tabela, principal, posicao, mime, url } = foto;
  const { aberto, alvo, base, f0 } = loja.pai;
  const aberta: RegistroFotosLi = {
    ...r,
    emEnvio: { arquivoId, vistas: loja.imagens.map((i) => i.id), em: loja.agoraMs },
  };
  const recusada = () =>
    feito(
      [...f0, fatoFotos({ ...r, recusadas: [...r.recusadas, arquivoId] }, aberta)],
      notas,
      {},
      false,
    );
  let x: Awaited<ReturnType<typeof escreverImagemNovaLi>>;
  try {
    x = await escreverImagemNovaLi(
      aberto.motor,
      {
        familia: e.doc.produtoId,
        alvo,
        arquivoId,
        imagem: { url, mime, principal, posicao },
      },
      base,
      () => e.reservar([fatoFotos(aberta, e.doc.fotos)]),
    );
  } catch (err) {
    if (err instanceof LiReservaPerdidaError) throw err;
    switch (classificarFalhaDeCriacaoLi(aberto.motor, err)) {
      case 'nao-enviada':
      case 'incerta':
        throw err;
      case 'recusada':
        return recusada();
      case 'credencial': {
        const f = await falhaDaEscritaAnuncioLi(e, aberto, { alvo }, err);
        if (f === null) throw err;
        if (f.kind === 'recusado') return recusada();
        return fimDeCredencialLi(e, aberto, [...f0, fatoFotos(r, aberta)]);
      }
    }
  }
  if (x.kind !== 'enviado') return naoEnviadaLi(e, loja, x);
  // It may exist, with no id to name: the open POST stays, and the next read looks for it.
  if (x.resposta.criacao === 'incerta') return olharLi(f0);
  const postada = { arquivoId, idLi: x.resposta.dados.id, tabela };
  return feito(
    [...f0, fatoFotos({ ...r, novas: [...r.novas, postada] }, aberta)],
    notas,
    {},
    false,
  );
}

/**
 * ONE photo of the open delete phase `r` deleted; the same step comes again. A photo that is already
 * gone (404) is deleted. The record drops the photo either way, so no photo is deleted twice.
 */
async function apagarFotoLi(
  e: EntradaComMotorLi,
  loja: LojaDasFotosLi,
  r: RegistroFotosLi,
  imagemId: number,
): Promise<DesfechoDoPassoLi> {
  const { produtoId: raiz } = e.doc;
  const { aberto, alvo, base, f0 } = loja.pai;
  try {
    const x = await escreverImagemApagadaLi(
      aberto.motor,
      { familia: raiz, alvo, imagemId },
      base,
      // A phase this task opens is stored before its first delete; else only the ownership check.
      () => e.reservar(r === loja.guardado ? [] : [fatoFotos(r, e.doc.fotos)]),
    );
    if (x.kind !== 'enviado') return await naoEnviadaLi(e, loja, x);
  } catch (err) {
    if (!(err instanceof LiNotFoundError)) {
      const f = await falhaDaEscritaAnuncioLi(e, aberto, { alvo }, err);
      if (f === null) throw err;
      if (f.kind === 'credencial') return fimDeCredencialLi(e, aberto, f0);
      const foto = r.fase === FASE_FOTOS_LI.desfazendo ? 'nova' : 'antiga';
      const params = { rotulo: await rotuloDaRaizLi(e.db, raiz), status: f.status, foto } as const;
      return fim(erro({ codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja, params }, f0));
    }
  }
  return feito([...f0, fatoFotos(semFotoApagadaLi(r, imagemId), r)], [], {}, false);
}

/* -------------------------------------------------------------------------- */
/*                               The dry run's plan                            */
/* -------------------------------------------------------------------------- */

/**
 * The photo writes a run under `on` would make from this read, in its order and by the same rules,
 * and what the decision tells the card. Every post it lists is taken as accepted and shown. A photo
 * posted earlier counts only when this read shows it, and an open POST is settled on this read,
 * whatever its age. A listed photo has no id yet: a run that would undo it deletes it too, and that
 * delete is not listed. Nothing is sent and nothing is stored.
 */
function planejarFotosLi(
  e: EntradaComMotorLi,
  erp: FotosDoErpLi,
  x: Pick<LojaDasFotosLi, 'guardado' | 'imagens'> & { readonly idLi: number },
): { readonly fotos: readonly FotoDoPlanoLi[]; readonly notas: readonly NotaAnuncioLi[] } {
  const { idLi, guardado } = x;
  const agoraMs = e.deps.agoraMs();
  const fotos: FotoDoPlanoLi[] = [];
  let { imagens } = x;
  /** The photos of the open phase that the store shows go. */
  const apagar = (r: RegistroFotosLi): number[] => {
    const ids = alvosDaFaseLi(r, imagens);
    for (const imagemId of ids) fotos.push({ tipo: 'imagem-apagar', antes: { imagemId } });
    return ids;
  };
  const envio = guardado && resolverEmEnvioLi({ registro: guardado, imagens, agoraMs, prazoMs: 0 });
  let r = envio?.kind === 'resolvido' ? envio.registro : guardado;
  // It ends: an open phase closes once, the extra photos go once, and a decision to post returns.
  for (;;) {
    const d = decidirLi(e, erp, { registro: r, idLi, imagens, agoraMs });
    const notas = notasDaDecisaoLi(e, erp, { registro: r, imagens }, d);
    if (d.acao === 'nada') return { fotos, notas };
    let aberta = registroDaDecisaoLi(d, erp, { registro: r, idLi, agoraMs });
    if (d.acao === 'comecar' || d.acao === 'continuar') {
      for (;;) {
        const foto = proximaDaOfertaLi(erp, aberta, imagens);
        if (foto === null) break;
        const { arquivoId, tabela, mime, principal, posicao } = foto;
        fotos.push({ tipo: 'imagem-criar', depois: { arquivoId, mime, principal, posicao } });
        // Zero: no photo of the store has that id, so it is never one to delete.
        aberta = { ...aberta, novas: [...aberta.novas, { arquivoId, idLi: 0, tabela }] };
      }
      const vistas = [...imagens, { id: 0 }];
      const c = conferenciaDasFotosLi({
        registro: aberta,
        imagens: vistas,
        ultimaOlhada: true,
        agoraMs,
      });
      if (c.kind === 'fechar') apagar(c.registro);
      return { fotos, notas };
    }
    const apagadas = apagar(aberta);
    imagens = imagens.filter((i) => !apagadas.includes(i.id));
    r = fecharFaseLi(aberta, imagens, agoraMs);
  }
}

/**
 * The dry run of the photos: the plan's lines, and its notes, with the dry-run note when there is a
 * line. `recurso`: the main product's store id; `null`: the store does not have it yet.
 */
async function simularFotosLi(
  e: EntradaComMotorLi,
  erp: FotosDoErpLi,
  recurso: number | null,
  loja: Pick<LojaDasFotosLi, 'guardado' | 'imagens'>,
): Promise<readonly NotaAnuncioLi[]> {
  const { fotos, notas } = planejarFotosLi(e, erp, { ...loja, idLi: recurso ?? 0 });
  if (fotos.length === 0) return notas;
  const { produtoId: raiz } = e.doc;
  const { motor } = await e.abrirMotor();
  registrarPlanoDeFotosLi(motor, { familia: raiz, recurso }, fotos);
  return [...notas, simulacaoLi(e, await rotuloDaRaizLi(e.db, raiz))];
}

/** The `foto` step of a dry run over a main product the store does not have: from the ERP alone. */
async function fotoDoNovoSimuladoLi(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  const { produtoId: raiz } = e.doc;
  const erp = await lerFotosDoErpLi(e.db, raiz);
  if (erp === null) return ausenteNoErp(e, raiz);
  // A product a run creates is hidden until its gate.
  const criado = { ...e, crencas: { ...e.crencas, raizOculta: true } };
  return semMaisFotosLi(
    e,
    [],
    await simularFotosLi(criado, erp, null, { guardado: null, imagens: [] }),
  );
}

/* -------------------------------------------------------------------------- */
/*                                  The steps                                  */
/* -------------------------------------------------------------------------- */

/** The `foto` step (module header). */
export async function executarFotoLi(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  const { produtoId: raiz } = e.doc;
  if (simuladoLi(e)) {
    return (await idLiCriadoLi(e, raiz)) === null ? fotoDoNovoSimuladoLi(e) : fimSimuladoLi(e);
  }
  const erp = await lerFotosDoErpLi(e.db, raiz);
  if (erp === null) return ausenteNoErp(e, raiz);
  const loja = await lerLojaLi(e);
  if (loja.kind !== 'lida') return loja;
  const { imagens, agoraMs } = loja;
  const { idLi } = loja.pai;

  let r = loja.registro;
  // Twice at most: a phase it closes is never open for the second decision.
  for (;;) {
    const x = decidirLi(e, erp, { registro: r, idLi, imagens, agoraMs });
    const notas = notasDaDecisaoLi(e, erp, { registro: r, imagens }, x);
    if (x.acao === 'nada') return semMaisFotosLi(e, fatosLi(e, loja, r), notas);
    const aberta = registroDaDecisaoLi(x, erp, { registro: r, idLi, agoraMs });
    if (x.acao === 'comecar' || x.acao === 'continuar') {
      return postarProximaLi(e, erp, loja, aberta, notas);
    }
    if (x.acao === 'apagar-extras') {
      const membros = semEtapasLi(e, [ETAPA_ANUNCIO_LI.conferirFotos]);
      return feito(fatosLi(e, loja, aberta), notas, { membros });
    }
    const imagemId = alvosDaFaseLi(aberta, imagens)[0];
    if (imagemId !== undefined) return apagarFotoLi(e, loja, aberta, imagemId);
    r = fecharFaseLi(aberta, imagens, agoraMs);
  }
}

/** The `conferir-fotos` step (module header). */
export async function executarConferirFotosLi(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  if (simuladoLi(e)) return fimSimuladoLi(e);
  const { produtoId: raiz } = e.doc;
  const erp = await lerFotosDoErpLi(e.db, raiz);
  if (erp === null) return ausenteNoErp(e, raiz);
  const loja = await lerLojaLi(e);
  if (loja.kind !== 'lida') return loja;
  const { imagens, agoraMs, registro } = loja;
  // Closed by an earlier dispatch of this step: the record says what follows.
  if (registro === null || registro.fase !== FASE_FOTOS_LI.enviando) {
    return feito(fatosLi(e, loja, registro), []);
  }
  const ultimaOlhada = e.passo.pausas >= MAX_OLHADAS_FOTOS_LI;
  const c = conferenciaDasFotosLi({ registro, imagens, ultimaOlhada, agoraMs });
  if (c.kind === 'olhar') return olharLi(fatosLi(e, loja, registro));
  const fatos = fatosLi(e, loja, c.registro);
  const notas = notaDasRecusadasLi(e, erp, c.registro, imagens);
  const { fase } = c.registro;
  const fechada = fase === FASE_FOTOS_LI.completa || fase === FASE_FOTOS_LI.mantida;
  return fechada ? semMaisFotosLi(e, fatos, notas) : feito(fatos, notas);
}

/**
 * The `apagar-foto` step (module header). A phase a person emptied meanwhile is not followed: the
 * next Enviar decides it again. One read may only come up short, so it is looked at again first.
 */
export async function executarApagarFotoLi(e: EntradaComMotorLi): Promise<DesfechoDoPassoLi> {
  if (simuladoLi(e)) return fimSimuladoLi(e);
  const loja = await lerLojaLi(e);
  if (loja.kind !== 'lida') return loja;
  const { imagens, agoraMs, registro } = loja;
  if (registro === null || !faseDeApagarSegueLi(registro, imagens)) {
    const fatos = fatosLi(e, loja, registro);
    const aberta =
      registro?.fase === FASE_FOTOS_LI.apagandoAntigas ||
      registro?.fase === FASE_FOTOS_LI.desfazendo;
    return aberta && e.passo.pausas < MAX_OLHADAS_FOTOS_LI ? olharLi(fatos) : feito(fatos, []);
  }
  const imagemId = alvosDaFaseLi(registro, imagens)[0];
  if (imagemId !== undefined) return apagarFotoLi(e, loja, registro, imagemId);
  return feito(fatosLi(e, loja, fecharFaseLi(registro, imagens, agoraMs)), []);
}

/* -------------------------------------------------------------------------- */
/*                              On the root's corpo                            */
/* -------------------------------------------------------------------------- */

/** What the photos add to the end of the root's `corpo`. */
export interface FotosNoCorpoLi {
  readonly notas: readonly NotaAnuncioLi[];
  readonly membros: AnuncioLojaIntegrada['membros'];
}

/**
 * The photo decision on the main product's detail as `corpo` leaves it, with no store call. Nothing
 * to send or delete ⇒ the notes, and the photo steps skipped. `null`: the photo steps run. A dry run
 * always skips them and logs what they would do; a photo list that does not read, or a main product
 * gone from the ERP, is one WARN line and no plan.
 */
export async function fotosNoCorpoLi(
  e: EntradaComMotorLi,
  idLi: number,
  detalhe: ProdutoCompletoDetalheLi,
): Promise<FotosNoCorpoLi | null> {
  const { contaId, produtoId: raiz } = e.doc;
  const lista = lerImagensDaListaLi(detalhe.imagens);
  const registro = registroDaLojaLi(e, idLi);
  if (simuladoLi(e)) {
    const membros = semEtapasLi(e);
    const erp = lista.leitura === 'ok' ? await lerFotosDoErpLi(e.db, raiz) : null;
    if (lista.leitura !== 'ok' || erp === null) {
      linhaDeAvisoAnuncioLi(e.deps, 'fotos-sem-plano', { contaId, produtoId: raiz });
      return { notas: [], membros };
    }
    const loja = { guardado: registro, imagens: lista.itens };
    return { notas: await simularFotosLi(e, erp, idLi, loja), membros };
  }
  // `foto` looks again at a list that did not read, and settles an open POST.
  if (lista.leitura !== 'ok' || (registro !== null && registro.emEnvio !== null)) return null;
  const erp = await lerFotosDoErpLi(e.db, raiz);
  if (erp === null) return null;
  const x = { registro, idLi, imagens: lista.itens, agoraMs: e.deps.agoraMs() };
  const decisao = decidirLi(e, erp, x);
  if (decisao.acao !== 'nada') return null;
  return { notas: notasDaDecisaoLi(e, erp, x, decisao), membros: semEtapasLi(e) };
}
