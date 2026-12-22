export const OPERATOR_OWNED_KEYS = [
  'title',
  'descricao',
  'category_id',
  'listing_type_id',
  'attributes',
] as const;

export type OperatorOwnedKey = (typeof OPERATOR_OWNED_KEYS)[number];
