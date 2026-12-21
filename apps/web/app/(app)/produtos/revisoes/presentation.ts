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
  propor_edicao_completa: 'Editar produto completo',
  propor_variacoes: 'Variações',
  propor_alteracao_variacoes: 'Editar variações',
  propor_kit: 'Composição do kit',
  propor_anuncio: 'Anúncio do Mercado Livre',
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
export function price(value: unknown) {
  return typeof value === 'number'
    ? value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
    : '—';
}
