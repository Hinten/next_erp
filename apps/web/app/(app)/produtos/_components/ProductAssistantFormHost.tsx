'use client';

import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFormContext } from 'react-hook-form';
import { FirebaseError } from 'firebase/app';
import { getDocFromServer, type Firestore } from 'firebase/firestore';
import { PRODUTO_EXTRA_DATA_DOC_ID, produtoExtraDataSchema } from '@delfrance/schemas';
import { useObjectViewSections, useObjectViewTransactionDocuments } from '@delfrance/ui';
import { produtoExtraDataCollection } from '@/lib/data/produtoExtraDataCollection';
import { ProductAssistant } from './ProductAssistant';
import type { ListaComId } from './PrecoCustoManager';
import type { ProductAssistantFormBridge } from './productAssistantFormBridge';

interface ProductAssistantFormHostProps {
  produtoId: string | null;
  db: Firestore;
  canWrite: boolean;
  listas: readonly ListaComId[];
  bridge: Omit<ProductAssistantFormBridge, 'ensureDescriptionReady'>;
  onMarksChange: (marks: ReadonlySet<string>) => void;
}

export function ProductAssistantFormHost({
  produtoId,
  db,
  canWrite,
  listas,
  bridge,
  onMarksChange,
}: ProductAssistantFormHostProps) {
  const { getValues, resetField } = useFormContext();
  const sections = useObjectViewSections();
  const currentSections = useRef(sections);
  useLayoutEffect(() => {
    currentSections.current = sections;
  }, [sections]);
  const documents = useObjectViewTransactionDocuments();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const completeBridge = useMemo<ProductAssistantFormBridge>(
    () => ({
      ...bridge,
      async ensureDescriptionReady() {
        if (!produtoId) return true;
        if (!documents) return false;
        const ref = produtoExtraDataCollection.docRef(db, { produtoId }, PRODUTO_EXTRA_DATA_DOC_ID);
        if (documents.getBaseline(ref.path) !== undefined) return true;
        const initial = await getDocFromServer(ref).then(
          (snapshot) =>
            snapshot.metadata.hasPendingWrites
              ? { ok: false as const }
              : { ok: true as const, data: snapshot.data() ?? null },
          (error: unknown) => {
            if (error instanceof FirebaseError) return { ok: false as const };
            throw error;
          },
        );
        if (!active.current || !initial.ok) return false;
        if (documents.getBaseline(ref.path) !== undefined) return true;

        const tabs = currentSections.current;
        if (!tabs) return false;
        const section = tabs.sectionOfField('extraData');
        if (!section) return false;
        const previousSection = tabs.activeSection;
        tabs.goToSection(section);
        // The normal tab may have seeded while the request or tab switch ran.
        if (documents.getBaseline(ref.path) === undefined) {
          const data = initial.data ? produtoExtraDataSchema.parse(initial.data) : null;
          documents.seedBaseline(ref.path, initial.data);
          documents.seedFormField('extraData', data);
          if (getValues('extraData') == null) resetField('extraData', { defaultValue: data });
        }
        if (previousSection && previousSection !== section) tabs.goToSection(previousSection);
        return true;
      },
    }),
    [bridge, db, documents, getValues, produtoId, resetField],
  );

  return (
    <ProductAssistant
      produtoId={produtoId}
      db={db}
      canWrite={canWrite}
      listas={listas}
      bridge={completeBridge}
      onMarksChange={onMarksChange}
    />
  );
}
