'use client';

import { PedidosListView } from './_components/PedidosListView';
import { useDevolucaoIntegralAction } from './_components/useDevolucaoIntegralAction';
import { useNovaTrocaAction } from './_components/useNovaTrocaAction';

export default function PedidosPage() {
  const novaTrocaAction = useNovaTrocaAction();
  const devolucaoIntegralAction = useDevolucaoIntegralAction();
  return (
    <PedidosListView direcao="saida" extraActions={[novaTrocaAction, devolucaoIntegralAction]} />
  );
}
