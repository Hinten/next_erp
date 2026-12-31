import { localizarDecimal } from '@delfrance/core/decimal';
import { isNaRow } from './mercadoLivreEdicao/attributeForm';
import type { MlAttributeWire } from './produto/collection/mercadoLivreLink';
import { parseFakePath } from './produto/pureLogic/variacoes';
import {
  guiasDeTodasAsContas,
  type MlSizeChart,
  type MlSizeChartRow,
} from './tabelaDeMedidasMercadoLivre';

/**
 * The size table of a product as a customer may read it: only its own sizes, only
 * lengths, and no Mercado Livre account or chart id.
 *
 * The measurements exist only inside the Mercado Livre charts of the ERP's size table,
 * one set per account. The WhatsApp account is none of them, so every account is read.
 */
export interface TabelaParaCliente {
  /** Is "90 cm" the person's chest or the shirt's? Null when the chart does not say. */
  medidasDe: 'corpo' | 'peca' | null;
  /** The chart's gender, such as "Feminino". */
  publico: string | null;
  linhas: { tamanho: string; medidas: { medida: string; valor: string }[] }[];
}

/** `variacoesUid` of one variation. */
type Opcoes = readonly string[];

const COMPRIMENTO: Readonly<Record<string, string>> = { mm: 'mm', cm: 'cm', m: 'm', '"': 'pol.' };
const NUMERO = /^\d+(?:[.,]\d+)?$/;

const TIPO: Readonly<Record<string, string>> = {
  CIRCUMFERENCE: 'Contorno',
  WIDTH: 'Largura',
  LENGTH: 'Comprimento',
  HEIGHT: 'Altura',
};
const PARTE: Readonly<Record<string, string>> = {
  CHEST: 'do peito',
  BUST: 'do busto',
  WAIST: 'da cintura',
  HIP: 'do quadril',
  NECK: 'do pescoço',
  SHOULDER: 'do ombro',
  SLEEVE: 'da manga',
  ARM: 'do braço',
  THIGH: 'da coxa',
  LEG: 'da perna',
  FOOT: 'do pé',
  HEAD: 'da cabeça',
  GARMENT: 'da peça',
};

/**
 * `CHEST_CIRCUMFERENCE` → "Contorno do peito". The rows this app saves have no `name`, so
 * the id has to be read. Null for one that is not known: the customer must never see it.
 */
function nomeDaMedida(id: string, name: string | null | undefined): string | null {
  // `GARMENT_CHEST_WIDTH` is the chest: `medidasDe` already says it is the garment's.
  const [, parte, tipo] = /^(?:GARMENT_(?=.*_))?(?:([A-Z]+)_)?([A-Z]+)$/.exec(id) ?? [];
  if (tipo !== undefined && Object.hasOwn(TIPO, tipo)) {
    if (parte === undefined) return TIPO[tipo]!;
    if (Object.hasOwn(PARTE, parte)) return `${TIPO[tipo]} ${PARTE[parte]}`;
  }
  return name?.trim().replace(/ (?:de|até)$/i, '') || null;
}

/** Some rows keep the unit inside the text instead of in `unit_id`. */
const NUMERO_COM_UNIDADE = /^(\d+(?:[.,]\d+)?)\s*(mm|cm|m|")$/;

/** Anything that is not a length is left out: size names, fit, equivalences. */
function comprimento(a: MlAttributeWire): { numero: string; unidade: string } | null {
  const texto = a.value_name?.trim();
  if (!texto || isNaRow({ value_id: a.value_id ?? null })) return null;
  const junto = NUMERO_COM_UNIDADE.exec(texto);
  const numero = junto?.[1] ?? texto;
  const unidade = COMPRIMENTO[junto?.[2] ?? a.unit_id ?? ''];
  if (unidade === undefined || !NUMERO.test(numero)) return null;
  return { numero: localizarDecimal(numero), unidade };
}

function medidasDaLinha(linha: MlSizeChartRow): { medida: string; valor: string }[] {
  const medidas = new Map<string, { nome: string; de?: string; ate?: string; unidade: string }>();
  for (const a of linha.attributes ?? []) {
    const lido = comprimento(a);
    if (!lido) continue;
    const ponta = /_(FROM|TO)$/.exec(a.id)?.[1];
    const base = a.id.replace(/_(FROM|TO)$/, '');
    // Two units for one range would be two different measures.
    const nome = nomeDaMedida(base, a.name);
    if (nome === null) continue;
    const chave = `${base}|${lido.unidade}`;
    const medida = medidas.get(chave) ?? { nome, unidade: lido.unidade };
    if (ponta === 'TO') medida.ate = lido.numero;
    else medida.de = lido.numero;
    medidas.set(chave, medida);
  }
  return [...medidas.values()].map(({ nome, de, ate, unidade }) => ({
    medida: nome,
    valor:
      de !== undefined && ate !== undefined && de !== ate
        ? `${de} a ${ate} ${unidade}`
        : `${de ?? ate} ${unidade}`,
  }));
}

function tamanhoDaLinha(guia: MlSizeChart, linha: MlSizeChartRow): string | null {
  const texto = (id: string | null | undefined) =>
    linha.attributes?.find((a) => a.id === id)?.value_name?.trim();
  // The main attribute first: it is what the operator typed.
  return (
    texto(guia.main_attribute_id) ||
    linha.sizeCalculado?.value_name?.trim() ||
    texto('SIZE') ||
    null
  );
}

function projetar(guia: MlSizeChart, variacoes: readonly Opcoes[]): TabelaParaCliente {
  const usadas = new Set<MlSizeChartRow>();
  for (const uids of variacoes) {
    const opcoes = new Set(uids.map(parseFakePath).map((p) => p && `${p.grupoId}/${p.varianteId}`));
    const linhas = (guia.rows ?? []).filter((linha) => {
      const p = linha.varianteUid ? parseFakePath(linha.varianteUid) : null;
      return p !== null && opcoes.has(`${p.grupoId}/${p.varianteId}`);
    });
    // Two rows for one variation: nothing says which is right.
    const [linha] = linhas;
    if (linhas.length === 1 && linha) usadas.add(linha);
  }
  const publico = guia.attributes?.find((a) => a.id === 'GENDER')?.value_name?.trim();
  return {
    medidasDe:
      guia.tipo === 'BODY_MEASURE' ? 'corpo' : guia.tipo === 'CLOTHING_MEASURE' ? 'peca' : null,
    publico: publico || null,
    linhas: (guia.rows ?? []).flatMap((linha) => {
      const tamanho = tamanhoDaLinha(guia, linha);
      const medidas = medidasDaLinha(linha);
      return usadas.has(linha) && tamanho && medidas.length > 0 ? [{ tamanho, medidas }] : [];
    }),
  };
}

/**
 * The tables for the variations given, from `tabMedi.tabelasDeMedidasMercadoLivre`.
 *
 * Two accounts, or two charts, can give different numbers for the same kind of measure
 * and the same public. Nothing says which is right, so then none is returned. A chart
 * Mercado Livre already has wins over a draft.
 *
 * Pure, and safe over whatever is stored.
 */
export function medidasParaCliente(
  mapa: unknown,
  variacoes: readonly Opcoes[],
): TabelaParaCliente[] {
  const objeto =
    typeof mapa === 'object' && mapa !== null && !Array.isArray(mapa)
      ? (mapa as Record<string, unknown>)
      : null;
  const emUso = guiasDeTodasAsContas(objeto)
    .contas.flatMap((c) => c.charts)
    .filter((g) => g.exclusaoSolicitadaEm == null);
  const ler = (guias: MlSizeChart[]) =>
    guias.map((g) => projetar(g, variacoes)).filter((t) => t.linhas.length > 0);
  const enviadas = ler(emUso.filter((g) => g.id));
  const lidas = enviadas.length > 0 ? enviadas : ler(emUso.filter((g) => !g.id));

  const tabelas = new Map<string, TabelaParaCliente>();
  for (const { linhas, ...tipo } of lidas) {
    const chave = JSON.stringify([tipo.medidasDe, tipo.publico]);
    const tabela = tabelas.get(chave) ?? { ...tipo, linhas: [] };
    tabelas.set(chave, tabela);
    for (const linha of linhas) if (!juntar(tabela.linhas, linha)) return [];
  }
  return [...tabelas.values()];
}

/**
 * Adds what is missing: one account may have fewer sizes or measures. False when the
 * same measure of the same size has two values.
 */
function juntar(
  linhas: TabelaParaCliente['linhas'],
  nova: TabelaParaCliente['linhas'][number],
): boolean {
  const linha = linhas.find((l) => l.tamanho === nova.tamanho);
  if (!linha) {
    linhas.push({ ...nova, medidas: [...nova.medidas] });
    return true;
  }
  for (const m of nova.medidas) {
    const igual = linha.medidas.find((x) => x.medida === m.medida);
    if (!igual) linha.medidas.push(m);
    else if (igual.valor !== m.valor) return false;
  }
  return true;
}
