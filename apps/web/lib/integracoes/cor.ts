/**
 * Rendering an integração's registered `cor` as a badge, or as a whole row.
 *
 * The colour CODEC itself lives in `@delfrance/core` (`./cor`) — it is shared
 * with `apps/mercado-livre` and `apps/whatsapp`, which write the same value
 * into `conversa.cor_etiqueta` and must convert it rather than copy it. Only
 * the presentation half is here, because it depends on the chat module's
 * contrast rule.
 *
 * An opaque badge must decode `cor` with the shared codec: `argbToRgba` sees
 * zero alpha on a 24-bit value, while `etiquetaTint` applies the chat tile's
 * translucency. Its contrast selector is reused against the opaque RGB here.
 */

import { corToRgb } from '@delfrance/core';
import { contrastingTextColor } from '@/lib/chat/etiquetaCores';

/**
 * Inline styles for a badge painted in an integração's registered colour, or
 * `null` when it has none (the caller falls back to a neutral badge).
 *
 * The foreground uses the same contrast selector as chat etiquetas, with the
 * badge's opaque background rather than the chat tile's translucent one.
 */
export function integracaoBadgeStyle(
  cor: number | null | undefined,
): { backgroundColor: string; color: string } | null {
  const rgb = corToRgb(cor);
  if (rgb === null) return null;
  return {
    backgroundColor: `#${rgb.toString(16).padStart(6, '0')}`,
    color: contrastingTextColor(rgb),
  };
}

/** Faint enough that the theme's own text colours stay readable on top. */
const ROW_TINT_ALPHA = 0.1;

/**
 * The two colours of a result row that belongs to an integração: a solid `bar`
 * for its edge and a translucent `tint` for its background. `null` when the
 * integração has no registered colour (the caller renders a neutral row).
 *
 * The tint sets no foreground, unlike the badge: it lets the theme's surface
 * through, so the row keeps the normal text colours in light and dark.
 */
export function integracaoRowStyle(
  cor: number | null | undefined,
): { bar: string; tint: string } | null {
  const rgb = corToRgb(cor);
  if (rgb === null) return null;
  const canais = [(rgb >> 16) & 0xff, (rgb >> 8) & 0xff, rgb & 0xff].join(', ');
  return { bar: `rgb(${canais})`, tint: `rgba(${canais}, ${String(ROW_TINT_ALPHA)})` };
}
