'use client';

import { Suspense } from 'react';
import { useParams } from 'next/navigation';

import { FamiliaAmazonView } from '../../../_components/amazon/familia/FamiliaAmazonView';

/**
 * `/produtos/<id>/amazon/<contaId>`: a produto's family and its Amazon docs of one conta, read
 * only (master plan step 11). `produto.read` is enforced by the `/produtos` layout.
 */
export default function FamiliaAmazonPage() {
  const params = useParams<{ id: string; contaId: string }>();
  // The view reads `useSearchParams`, which needs a Suspense boundary in Next 16. `key`: a
  // param-only navigation (a child moved to its root) starts the view afresh.
  return (
    <Suspense fallback={null}>
      <FamiliaAmazonView
        key={`${params.id}/${params.contaId}`}
        id={params.id}
        contaId={params.contaId}
      />
    </Suspense>
  );
}
