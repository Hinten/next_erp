import { defineCollection } from '@delfrance/data';
import { orderMLMeta, orderMLSchema, pedidoSchema } from '@delfrance/schemas';

export const orderMLCollection = defineCollection({
  path: orderMLMeta.collectionPath,
  schema: orderMLSchema,
});

export const pedidoCollection = defineCollection({
  path: 'pedidos',
  schema: pedidoSchema,
});
