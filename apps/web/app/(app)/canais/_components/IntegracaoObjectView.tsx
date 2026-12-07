'use client';

import type { ZodObject, ZodRawShape } from 'zod';
import type { integracaoSchema } from '@delfrance/schemas';
import { ObjectView, type ObjectViewProps } from '@delfrance/ui';
import { integracaoCollection } from '@/lib/data/integracaoCollection';
import { validarIntermediador } from './integracaoFieldOverrides';

export function IntegracaoObjectView<S extends ZodObject<ZodRawShape>>({
  validate,
  ...props
}: Omit<ObjectViewProps<S, typeof integracaoSchema>, 'collection'>) {
  return (
    <ObjectView
      {...props}
      collection={integracaoCollection}
      validate={
        validate
          ? (values, context) => [...validarIntermediador(values), ...validate(values, context)]
          : validarIntermediador
      }
    />
  );
}
