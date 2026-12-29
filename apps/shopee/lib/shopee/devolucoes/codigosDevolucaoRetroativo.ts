/**
 * The run behind `scripts/codigos-devolucao.ts`: save the searchable codes of the
 * returns imported before the importer started doing it. The runbook is this
 * folder's `README.md`.
 *
 * Per active conta it lists the returns Shopee UPDATED in the last `dias` days —
 * the list row carries the tracking code, so a hundred returns cost one call and
 * no `get_return_detail` — and, with `apply`, adds the missing codes to incidentes
 * that ALREADY exist. A return the ERP holds no incidente for is reported, never
 * created: the importer stays the only creator.
 *
 * ⚠️ `codigosDevolucao` therefore has two writers, and both only `arrayUnion`
 * (rule 7, tier 0): there is nothing to lose to a live delivery. Nothing else of
 * the incidente is written here, not even a clock.
 */
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import type { EvidenciaJsonl } from '@delfrance/data/admin/cli';
import { incidenteCollection, pedidoCollection } from '@delfrance/data/admin/collections';
import {
  SHOPEE_RETURN_LIST_MAX_PAGE_SIZE,
  ShopeeApiError,
  type ShopeeClient,
  type ShopeeReturnListRow,
} from '@delfrance/integrations-shopee';

import { erroContidoPorConta } from '../core/containment';
import { listarContasShopeeAtivas, type ContaShopeeAtiva } from '../core/contas';
import { loadShopeeContext } from '../core/shopee';
import { makePedidoIdShopee } from '../pedidos/orderIds';
import {
  MOTIVO_CONTA_NAO_ATIVA_DESPACHO,
  MOTIVO_SEM_SHOP_ID_DESPACHO,
  descreverErroShopee,
  textoDoErroShopee,
} from '../pedidos/pedidosADespacharExecucao';
import { codigosDaDevolucaoShopee, codigosDevolucaoFaltantes } from './devolucaoMapping';
import { MAX_PAGINAS_DEVOLUCOES_POR_CONTA, JANELA_DEVOLUCOES_SEGUNDOS } from './devolucoesSweep';
import { idIncidenteDevolucaoShopee } from './idsDevolucao';
import { alvoDoPushDeDevolucao } from './pushDevolucao';

export const USO_CODIGOS_DEVOLUCAO_SHOPEE = `Uso: devolucoes:codigos --project <id> [--conta <id>]... [--dias <1-60>] [--apply]

Salva nos incidentes o código de rastreio e o número (return_sn) das devoluções da
Shopee atualizadas nos últimos --dias dias (padrão 15). Sem --apply nada é gravado
nos incidentes.`;

/** What happened (or, in a dry run, would happen) to one return. */
export type DesfechoCodigosShopee =
  | 'gravado'
  | 'a-gravar'
  | 'sem-mudanca'
  | 'sem-pedido'
  | 'sem-incidente'
  | 'falha';

export type ContagemCodigosShopee = Record<DesfechoCodigosShopee, number>;

const contagemZerada = (): ContagemCodigosShopee => ({
  gravado: 0,
  'a-gravar': 0,
  'sem-mudanca': 0,
  'sem-pedido': 0,
  'sem-incidente': 0,
  falha: 0,
});

type ClienteDeLista = Pick<ShopeeClient, 'getReturnList'>;

interface Saida {
  readonly apply: boolean;
  readonly evidencia: Pick<EvidenciaJsonl, 'escrever'>;
  readonly log: (linha: string) => void;
}

export interface OpcoesCodigosShopee extends Saida {
  /** `null` ⇒ every active Shopee conta. */
  readonly contas: readonly string[] | null;
  readonly dias: number;
  /** ONE clock read for the windows. */
  readonly agoraMs: number;
  /** Seam. Default: `listarContasShopeeAtivas`. */
  readonly listarContas?: (db: Firestore) => Promise<readonly ContaShopeeAtiva[]>;
  /** Seam. Default: the conta's shop client. */
  readonly clientFor?: (db: Firestore, integracaoId: string) => Promise<ClienteDeLista>;
}

export interface ResumoCodigosShopee {
  readonly contas: number;
  readonly contasComErro: number;
  /** Distinct returns read, unreadable rows left out. */
  readonly devolucoes: number;
  /** Of those, how many had no tracking code yet: only the `return_sn` is saved. */
  readonly semRastreio: number;
  readonly linhasIlegiveis: number;
  readonly desfechos: ContagemCodigosShopee;
}

interface Alvo {
  readonly returnSn: string;
  readonly pedidoId: string;
  readonly codigos: readonly string[];
  readonly temRastreio: boolean;
}

/** One row → what to save, or `null` when the importer itself would refuse its ids. */
function alvoDaLinha(integracaoId: string, linha: ShopeeReturnListRow | null): Alvo | null {
  if (linha === null) return null;
  const alvo = alvoDoPushDeDevolucao({ order_sn: linha.order_sn, return_sn: linha.return_sn });
  if (!alvo.ok) return null;
  const codigos = codigosDaDevolucaoShopee(linha);
  return {
    returnSn: alvo.returnSn,
    pedidoId: makePedidoIdShopee(integracaoId, alvo.orderSn),
    codigos,
    temRastreio: codigos.some((codigo) => codigo !== alvo.returnSn),
  };
}

/**
 * The update-time windows covering the last `dias` days, newest first. Neighbours
 * SHARE their boundary second: a return listed twice is deduped, a gap loses one.
 */
export function janelasDeAtualizacao(
  agoraMs: number,
  dias: number,
): { readonly de: number; readonly ate: number }[] {
  const fim = Math.floor(agoraMs / 1000);
  const inicio = fim - dias * 86_400;
  const janelas = [];
  for (let ate = fim; ate > inicio; ate -= JANELA_DEVOLUCOES_SEGUNDOS) {
    janelas.push({ de: Math.max(inicio, ate - JANELA_DEVOLUCOES_SEGUNDOS), ate });
  }
  return janelas;
}

/** Every return of the windows, each once, and why the walk stopped short, if it did. */
async function listar(
  client: ClienteDeLista,
  integracaoId: string,
  janelas: ReturnType<typeof janelasDeAtualizacao>,
): Promise<{ alvos: Alvo[]; ilegiveis: number; incompleta: string | null }> {
  const alvos = new Map<string, Alvo>();
  let ilegiveis = 0;
  for (const { de, ate } of janelas) {
    const naJanela = new Set<string>();
    for (let pageNo = 0; ; pageNo += 1) {
      const { response } = await client.getReturnList({
        pageNo,
        pageSize: SHOPEE_RETURN_LIST_MAX_PAGE_SIZE,
        updateTimeFromS: de,
        updateTimeToS: ate,
      });
      let repetiu = false;
      for (const linha of response.return) {
        const alvo = alvoDaLinha(integracaoId, linha);
        if (alvo === null) {
          ilegiveis += 1;
          continue;
        }
        if (naJanela.has(alvo.returnSn)) repetiu = true;
        naJanela.add(alvo.returnSn);
        alvos.set(alvo.returnSn, alvo);
      }
      if (!response.more) break;
      // The poller's own two stops: what a page number means is register 235.
      const incompleta = repetiu
        ? 'a Shopee repetiu devoluções entre páginas — listagem incompleta'
        : pageNo + 1 >= MAX_PAGINAS_DEVOLUCOES_POR_CONTA
          ? 'páginas demais numa janela — listagem incompleta'
          : null;
      if (incompleta !== null) return { alvos: [...alvos.values()], ilegiveis, incompleta };
    }
  }
  return { alvos: [...alvos.values()], ilegiveis, incompleta: null };
}

async function salvarCodigos(
  db: Firestore,
  alvo: Alvo,
  apply: boolean,
): Promise<DesfechoCodigosShopee> {
  const ref = incidenteCollection.docRef(
    db,
    { pedidoId: alvo.pedidoId },
    idIncidenteDevolucaoShopee(alvo.returnSn),
  );
  const snap = await ref.get();
  if (!snap.exists) {
    const pedido = await pedidoCollection.docRef(db, {}, alvo.pedidoId).get();
    return pedido.exists ? 'sem-incidente' : 'sem-pedido';
  }
  const novos = codigosDevolucaoFaltantes(alvo.codigos, snap.data()?.codigosDevolucao);
  if (novos.length === 0) return 'sem-mudanca';
  if (!apply) return 'a-gravar';
  await ref.update({ codigosDevolucao: FieldValue.arrayUnion(...novos) });
  return 'gravado';
}

async function clientePadrao(db: Firestore, integracaoId: string): Promise<ClienteDeLista> {
  return (await loadShopeeContext(db, integracaoId)).createShopClient();
}

export async function executarCodigosDevolucaoShopee(
  db: Firestore,
  o: OpcoesCodigosShopee,
): Promise<ResumoCodigosShopee> {
  const janelas = janelasDeAtualizacao(o.agoraMs, o.dias);
  const ativas = new Map(
    (await (o.listarContas ?? listarContasShopeeAtivas)(db)).map((c) => [c.integracaoId, c]),
  );
  const ids = o.contas ?? [...ativas.keys()];

  const desfechos = contagemZerada();
  let contasComErro = 0;
  let devolucoes = 0;
  let semRastreio = 0;
  let linhasIlegiveis = 0;
  for (const integracaoId of ids) {
    const erroDaConta = (motivo: string): void => {
      contasComErro += 1;
      o.evidencia.escrever({ kind: 'conta-erro', integracaoId, erro: motivo });
      o.log(`! conta ${integracaoId}: ${motivo}`);
    };
    const conta = ativas.get(integracaoId);
    if (conta === undefined || conta.shopId === null) {
      erroDaConta(conta ? MOTIVO_SEM_SHOP_ID_DESPACHO : MOTIVO_CONTA_NAO_ATIVA_DESPACHO);
      continue;
    }
    o.log(`conta ${integracaoId}:`);

    let listagem: Awaited<ReturnType<typeof listar>>;
    try {
      const client = await (o.clientFor ?? clientePadrao)(db, integracaoId);
      listagem = await listar(client, integracaoId, janelas);
    } catch (err) {
      if (!erroContidoPorConta(err)) throw err;
      const texto = textoDoErroShopee(descreverErroShopee(err));
      erroDaConta(
        err instanceof ShopeeApiError ? `${texto} (IP fora do egress? veja EGRESS.md)` : texto,
      );
      continue;
    }

    devolucoes += listagem.alvos.length;
    linhasIlegiveis += listagem.ilegiveis;
    for (const alvo of listagem.alvos) {
      if (!alvo.temRastreio) semRastreio += 1;
      let desfecho: DesfechoCodigosShopee;
      let erro: string | null = null;
      try {
        desfecho = await salvarCodigos(db, alvo, o.apply);
      } catch (err) {
        if (!erroContidoPorConta(err)) throw err;
        desfecho = 'falha';
        erro = textoDoErroShopee(descreverErroShopee(err));
      }
      desfechos[desfecho] += 1;
      o.evidencia.escrever({ kind: 'devolucao', integracaoId, ...alvo, desfecho, erro });
      o.log(
        `  ${desfecho}: devolução ${alvo.returnSn} · pedido ${alvo.pedidoId} · ` +
          (erro ?? (alvo.temRastreio ? alvo.codigos.join(', ') : 'ainda sem rastreio')),
      );
    }
    if (listagem.incompleta !== null) erroDaConta(listagem.incompleta);
  }
  return { contas: ids.length, contasComErro, devolucoes, semRastreio, linhasIlegiveis, desfechos };
}
