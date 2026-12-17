import type { ComponentesKit, Kit } from '@delfrance/schemas';

import { DELETE_MARK, DRAFT_ROW } from '@delfrance/ui';

export type KitDraft = Kit & { _delete?: boolean; [DELETE_MARK]?: boolean; [DRAFT_ROW]?: boolean };

/** Drop staged removals and the transient `_delete` marker before validation. */
export function stripKitForSave(value: unknown): ComponentesKit | null {
  const map = (value ?? {}) as Record<string, KitDraft>;
  const out: ComponentesKit = {};
  for (const [id, entry] of Object.entries(map)) {
    if (entry?._delete) continue;
    const {
      _delete,
      [DELETE_MARK]: _mark,
      [DRAFT_ROW]: _draft,
      ...rest
    } = entry ?? ({} as KitDraft);
    void _delete;
    out[id] = rest as Kit;
  }
  return Object.keys(out).length > 0 ? out : null;
}
