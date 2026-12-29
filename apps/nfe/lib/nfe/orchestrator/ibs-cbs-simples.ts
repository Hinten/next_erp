/**
 * What a Simples Nacional filial (CRT 1) states about IBS and CBS on ONE nota
 * (NT 2026.005) — the Firestore half. The rule is `@delfrance/schemas`'
 * (`resolverIbsCbsSimples`, `modoIbsCbsSimples`, `espelharIbsCbsSimples`); the
 * XML is the library's. Here: read the filial's settings and, for a return or a
 * refused delivery, the sale it refers to.
 *
 * Runs in `prepareEmission`, which never fails a nota for this: prep comes
 * before the nfev4 doc is classified, so a refusal is CARRIED on the bundle and
 * raised only where the nota is generated (`projetarNota`) — before a número is
 * used, and never for an already authorized or in-flight one.
 */
import type { Firestore } from 'firebase-admin/firestore';

import {
  nfev4Collection,
  simplesNacionalConfigCollection,
} from '@delfrance/data/admin/collections';
import { referenciarItensDaDevolucao } from '@delfrance/data/pedido';
import { datePartsInOffset, offsetForUF } from '@delfrance/integrations-nfe';
import {
  C_ATIV_SN,
  FIN_NFE_OPERACAO,
  MODO_IBS_CBS_SIMPLES,
  RECUSA_IBS_CBS_SIMPLES,
  RECUSA_IBS_CBS_SIMPLES_LABELS,
  SIMPLES_NACIONAL_CONFIG_DOC_ID,
  decomporChaveAcesso,
  espelharIbsCbsSimples,
  lerIbsCbsSimplesDoProc,
  lerItensDoProc,
  modoIbsCbsSimples,
  normalizeDocumento,
  resolverIbsCbsSimples,
  type DfeReferenciadoEntrada,
  type IbsCbsSimplesDaNota,
  type IbsCbsSimplesItem,
  type IbsCbsSimplesNoDet,
  type SimplesNacionalConfig,
} from '@delfrance/schemas';

import { safeLog } from '../log';
import type { BatchReadContext, FiscalItem, PedidoBundle } from './bundle';
import { chNFeReferenciadasDe } from './generator-input';

export type IbsCbsSimplesDoPedido =
  | { readonly tipo: 'recusado'; readonly motivo: string }
  /** A sale: each item is calculated at projection, once its discount and freight are known. */
  | { readonly tipo: 'calculado'; readonly nota: IbsCbsSimplesDaNota }
  /** A return: aligned with the pedido's items. `null` = that sale item stated nothing. */
  | { readonly tipo: 'espelho'; readonly itens: ReadonlyArray<IbsCbsSimplesItem | null> };

/** `null` = the nota says nothing about it, and its XML is what it always was. */
export async function prepararIbsCbsSimples(
  fs: Firestore,
  bundle: PedidoBundle,
  items: ReadonlyArray<FiscalItem>,
  emitirReformaTributaria: boolean,
  ctx?: BatchReadContext,
): Promise<IbsCbsSimplesDoPedido | null> {
  const { operacao, filial } = bundle;
  const config = await lerConfig(fs, bundle.filialId, ctx);
  if (config == null) return null;
  const modo = modoIbsCbsSimples({
    tpNF: operacao.tipo,
    finNFe: operacao.finNFe ?? FIN_NFE_OPERACAO.normal,
    tpNFCredito: operacao.tpNFCredito,
    tpNFDebito: operacao.tpNFDebito,
  });
  if (modo === MODO_IBS_CBS_SIMPLES.ausente) return null;
  // A return copies the sale's group, so TODAY's settings do not decide it: not
  // the rate, not the year (in January 2029 the returns of 2028 sales still go
  // out), and not the switch — above band 5 the refusal itself says to turn it
  // off, while the sales already made still have returns to come. Only the
  // regular regime's switch does: its groups never go with these.
  if (modo === MODO_IBS_CBS_SIMPLES.espelho) {
    const ligado = config.enviarIbsCbsNaNfe;
    if (emitirReformaTributaria) {
      return ligado
        ? recusa(RECUSA_IBS_CBS_SIMPLES_LABELS[RECUSA_IBS_CBS_SIMPLES.reformaTributariaLigada])
        : null;
    }
    const espelhos = await espelharOrigem(fs, bundle, items);
    const motivos = espelhos.flatMap((e, i) =>
      'motivo' in e ? [`item ${i + 1}: ${e.motivo}`] : [],
    );
    if (ligado && motivos[0] !== undefined) return recusa(motivos[0]);
    // Off, an item that cannot be copied does not stop the nota, nor the copy of
    // the others; with nothing copied, the XML is what it always was.
    if (motivos.length > 0) {
      safeLog(
        'info',
        `[nfe/orchestrator] IBS/CBS do Simples desligado: itens sem cópia da nota de origem (pedido '${bundle.pedidoId}')`,
        { motivos },
      );
    }
    const itens = espelhos.map((e) => ('item' in e ? e.item : null));
    return ligado || itens.some((it) => it != null) ? { tipo: 'espelho', itens } : null;
  }

  const resolvido = resolverIbsCbsSimples({
    config,
    emitirReformaTributaria,
    ano: datePartsInOffset(new Date(), offsetForUF(filial.sede.estado)).year,
  });
  if (resolvido.tipo === 'desligado') return null;
  if (resolvido.tipo === 'recusado') {
    return recusa(resolvido.motivos.map((m) => RECUSA_IBS_CBS_SIMPLES_LABELS[m]).join('; '));
  }
  if (modo === MODO_IBS_CBS_SIMPLES.naoSuportado) {
    return recusa(
      'este tipo de nota de crédito/débito não é emitido por uma filial do Simples Nacional que envia IBS/CBS',
    );
  }
  // The filial's own code is a taxed one: here it would state a tax nobody owes.
  if (modo === MODO_IBS_CBS_SIMPLES.soComCodigo90 && operacao.cAtivSN !== C_ATIV_SN.naoTributavel) {
    return recusa(
      'esta entrada não é uma venda da filial: informe na operação o código de atividade 90 (não tributável)',
    );
  }
  return { tipo: 'calculado', nota: resolvido.nota };
}

const recusa = (motivo: string) => ({ tipo: 'recusado', motivo }) as const;

async function lerConfig(
  fs: Firestore,
  filialId: string,
  ctx?: BatchReadContext,
): Promise<SimplesNacionalConfig | null> {
  const ref = simplesNacionalConfigCollection.docRef(
    fs,
    { filialId },
    SIMPLES_NACIONAL_CONFIG_DOC_ID,
  );
  let lendo = ctx?.docByPath.get(ref.path);
  if (!lendo) {
    lendo = ref.get();
    ctx?.docByPath.set(ref.path, lendo);
  }
  const snap = await lendo;
  return snap.exists ? simplesNacionalConfigCollection.parseRead(snap.data(), ref.path) : null;
}

type EspelhoDoItem = { readonly item: IbsCbsSimplesItem | null } | { readonly motivo: string };

/** For each item, the group it takes from the sale it returns, or why it cannot. */
async function espelharOrigem(
  fs: Firestore,
  bundle: PedidoBundle,
  items: ReadonlyArray<FiscalItem>,
): Promise<EspelhoDoItem[]> {
  // A crédito 03 may reference only the whole nota (cStat 1042); a devolução
  // and a crédito 06 reference each item.
  const daNota = chNFeReferenciadasDe(bundle);
  const chaves = new Set([
    ...daNota,
    ...items.flatMap((it) => (it.dfeReferenciado ? [it.dfeReferenciado.chaveAcesso] : [])),
  ]);
  const origens = new Map(
    await Promise.all(
      [...chaves].map(async (chave) => [chave, await lerOrigem(fs, bundle, chave)] as const),
    ),
  );
  const refs = items.every((it) => it.dfeReferenciado == null)
    ? referenciasPelaNota(items, daNota, origens)
    : items.map((it) => it.dfeReferenciado);

  return items.map((it, i) => espelhoDoItem(it, refs[i] ?? null, origens));
}

/**
 * - `semGrupo`: the sale is from before 2027, when no NF-e of this ERP could
 *   carry the group ({@link PRIMEIRO_AAMM}) — known from the chave, no read;
 * - `lida`: its authorized XML.
 */
type Origem =
  | { readonly tipo: 'semGrupo' }
  | { readonly tipo: 'recusada'; readonly motivo: string }
  | {
      readonly tipo: 'lida';
      readonly xml: string;
      readonly dets: ReadonlyMap<number, IbsCbsSimplesNoDet>;
    };

/** `partilhaIbsCbsAnexoI` has no split before 2027, so the group cannot be older. */
const PRIMEIRO_AAMM = '2701';

async function lerOrigem(fs: Firestore, bundle: PedidoBundle, chave: string): Promise<Origem> {
  const partes = decomporChaveAcesso(chave);
  if (partes == null) return { tipo: 'recusada', motivo: 'a chave da nota de origem é inválida' };
  // The company, not the filial: a sale of a sister filial is in this ERP too.
  const empresa = normalizeDocumento(bundle.filial.cnpj).slice(0, 8);
  if (partes.cnpjCpfEmitente.slice(0, 8) !== empresa) {
    return {
      tipo: 'recusada',
      motivo:
        'a nota de origem é de outro emitente (devolução de compra ou recusa de entrega), e o IBS/CBS dela não é copiado por este ERP — consulte a contabilidade',
    };
  }
  if (partes.aamm < PRIMEIRO_AAMM) return { tipo: 'semGrupo' };

  // `nfev4(chave)` COLLECTION_GROUP index. More than one doc only via legacy
  // duplicates: the most recently modified wins, as in `verificar.ts`.
  const snap = await nfev4Collection.groupQuery(fs).where('chave', '==', chave).get();
  const xml = snap.docs
    .map((d) => nfev4Collection.parseRead(d.data(), d.ref.path))
    .sort((a, b) => (b.ultima_modificacao ?? 0) - (a.ultima_modificacao ?? 0))
    .find((nota) => nota.xml_nfe_proc)?.xml_nfe_proc;
  const dets = lerIbsCbsSimplesDoProc(xml);
  if (!xml || dets == null) {
    return {
      tipo: 'recusada',
      motivo: `o XML autorizado da nota de origem ${chave} não foi encontrado no ERP`,
    };
  }
  return { tipo: 'lida', xml, dets };
}

/** A nota that references only the whole sale: its items are found there by product code. */
function referenciasPelaNota(
  items: ReadonlyArray<FiscalItem>,
  daNota: readonly string[],
  origens: ReadonlyMap<string, Origem>,
): ReadonlyArray<DfeReferenciadoEntrada | null> {
  const [chave] = daNota;
  if (chave === undefined || daNota.length > 1) return items.map(() => null);
  const origem = origens.get(chave);
  return origem?.tipo === 'lida'
    ? referenciarItensDaDevolucao(items, [{ chave, itens: lerItensDoProc(origem.xml) }])
    : items.map(() => ({ chaveAcesso: chave, nItem: null }));
}

function espelhoDoItem(
  it: FiscalItem,
  ref: DfeReferenciadoEntrada | null,
  origens: ReadonlyMap<string, Origem>,
): EspelhoDoItem {
  const origem = ref == null ? undefined : origens.get(ref.chaveAcesso);
  if (ref == null || origem === undefined) {
    return { motivo: 'falta a referência à nota de origem, de onde o IBS/CBS é copiado' };
  }
  if (origem.tipo === 'semGrupo') return { item: null };
  if (origem.tipo === 'recusada') return { motivo: origem.motivo };

  const det = ref.nItem == null ? undefined : origem.dets.get(ref.nItem);
  if (det === undefined) {
    return { motivo: `o item não foi encontrado na nota de origem ${ref.chaveAcesso}` };
  }
  if (det.tipo === 'semGrupo') return { item: null };
  if (det.tipo === 'outro') {
    return { motivo: 'o IBS/CBS do item na nota de origem não é o do Simples Nacional' };
  }
  const item = espelharIbsCbsSimples(det.item, det.quantidade, it.quantidade);
  return item != null
    ? { item }
    : {
        motivo: `a quantidade devolvida (${it.quantidade}) não cabe na do item de origem (${det.quantidade})`,
      };
}
