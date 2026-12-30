import type { Proposal } from '@/lib/erp-mcp/console';

export const status = {
  review: { label: 'Em revisão', color: 'blue' },
  draft: { label: 'Rascunho', color: 'gray' },
  changes: { label: 'Ajustes solicitados', color: 'orange' },
  rejected: { label: 'Rejeitada', color: 'gray' },
  applied: { label: 'Aplicada', color: 'teal' },
  conflict: { label: 'Em conflito', color: 'red' },
  sending: { label: 'Envio pendente', color: 'orange' },
  validation: { label: 'Revisar validação', color: 'orange' },
  unconfirmed: { label: 'Envio incerto', color: 'red' },
  withdrawn: { label: 'Retirada pelo agente', color: 'gray' },
} satisfies Record<Proposal['status'], { label: string; color: string }>;

const names: Record<string, string> = {
  propor_produto: 'Novo produto',
  propor_alteracao_produto: 'Editar produto',
  propor_edicao_produto: 'Edição completa do produto',
  propor_variacoes: 'Variações',
  propor_alteracao_variacoes: 'Editar variações',
  propor_kit: 'Composição do kit',
  propor_anuncio: 'Anúncio do Mercado Livre',
  propor_anuncio_shopee: 'Anúncio da Shopee',
  preparar_migracao_uptin: 'Migração para User Products (UPtin)',
  propor_precos: 'Aumento de preços',
  propor_tabela_medidas: 'Nova guia de tamanhos',
  propor_alteracao_tabela: 'Editar guia de tamanhos',
  preparar_envio_tabela_ml: 'Enviar guia ao Mercado Livre',
  propor_vinculo_tabela: 'Vincular tabela de medidas',
  enviar_foto: 'Adicionar foto',
  organizar_fotos: 'Organizar fotos',
  organizar_midia: 'Vídeos e anexos',
};
export function label(tool: string) {
  return Object.hasOwn(names, tool) ? names[tool]! : tool.replaceAll('_', ' ');
}
export function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function summary(p: Proposal): string {
  const after = object(p.preview.depois) ? p.preview.depois : {};
  if (
    p.tool === 'preparar_migracao_uptin' &&
    object(p.preview.uptin) &&
    typeof p.preview.uptin.itemId === 'string'
  )
    return 'Anúncio ' + p.preview.uptin.itemId;
  for (const v of [
    p.preview.nomeLista,
    p.preview.nome,
    after.nome,
    after.titulo,
    after.title,
    after.item_name,
    p.input.nome,
    p.input.produtoId,
    p.input.id,
    p.preview.produtoId,
    p.preview.tabMediId,
  ]) {
    if (typeof v === 'string' && v) return v;
  }
  return 'Proposta ' + p.id.slice(0, 8);
}
export function shown(value: unknown): string {
  if (value == null) return '—';
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
  if (Array.isArray(value)) return value.length ? value.map(shown).join(' · ') : '[]';
  if (object(value)) {
    const entries = Object.entries(value);
    return entries.length ? entries.map(([k, v]) => k + ' = ' + shown(v)).join('\n') : '{}';
  }
  return value === '' ? '(vazio)' : String(value);
}
export function internalLink(path: string) {
  return (
    /^\/(?:produtos|medidas|canais\/mercado-livre)\/[A-Za-z0-9._%-]+(?:\/editar)?(?:\?[^\\#]*)?$/.test(
      path,
    ) && !/(?:\.\.|%2e|%5c|%2f)/i.test(path)
  );
}
/** A produto's edit page, or `null` when the id could not make a safe internal path. */
export function productEditHref(id: unknown): string | null {
  if (typeof id !== 'string' || !id) return null;
  const path = `/produtos/${encodeURIComponent(id)}/editar`;
  return internalLink(path) ? path : null;
}
const PRODUCT_PATH = /^\/produtos\/([^/?]+)/;
const text = (...values: unknown[]) => values.find((v) => typeof v === 'string' && v !== '');
/**
 * The edit page of the one produto a proposal is about, or `null`. Derived here
 * rather than sent by the server: approval compares the stored `links`, so
 * changing them there would turn every pending proposal into a conflict.
 */
export function productHref(p: Proposal): string | null {
  // Before approval a new produto does not exist, and after a refusal it never will.
  if (p.tool === 'propor_produto' && p.status !== 'applied') return null;
  for (const path of p.links) {
    // Already encoded by the server: only the `/editar` suffix may be missing.
    const id = internalLink(path) ? PRODUCT_PATH.exec(path)?.[1] : undefined;
    if (id) return `/produtos/${id}/editar`;
  }
  return productEditHref(
    text(
      p.preview.produtoId,
      p.input.produtoId,
      // Photos may belong to a size chart instead (`owner: 'chart'`).
      p.tool === 'organizar_fotos' && p.preview.owner === 'product' ? p.preview.id : null,
    ),
  );
}
/** The proposal's pages as labelled buttons, the produto once and first. */
export function openLinks(p: Proposal): { href: string; label: string }[] {
  const product = productHref(p);
  const others = p.links
    .filter((path) => internalLink(path) && !PRODUCT_PATH.test(path))
    .map((href) => ({
      href,
      label: href.startsWith('/medidas/')
        ? 'Abrir tabela de medidas'
        : 'Abrir conta do Mercado Livre',
    }));
  return [...(product ? [{ href: product, label: 'Abrir produto' }] : []), ...others];
}
export function price(value: unknown) {
  return typeof value === 'number'
    ? value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
    : '—';
}
