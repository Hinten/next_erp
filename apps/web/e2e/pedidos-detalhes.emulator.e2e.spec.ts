import { expect, test } from '@playwright/test';
import { db } from '@delfrance/test-fixtures';
import {
  cleanupPedidoImpressaoFixtures,
  cleanupPedidoSubcollection,
  e2ePrefix,
  seedPedidoImpressaoFixtures,
} from './_helpers/seed-data';
import { applyTextFilter, expectRowVisible } from './helpers/table-view';

for (const ehSaida of [true, false]) {
  const route = ehSaida ? '/pedidos' : '/pedidos/entradas';
  test(`${route} shows details only for the sole filtered order and preserves its edit link`, async ({
    page,
  }) => {
    const prefix = e2ePrefix(ehSaida ? 'det-saida' : 'det-entrada');
    const {
      naoImpressoId: first,
      impressoId: second,
      produtoId,
    } = await seedPedidoImpressaoFixtures(prefix);
    const pedidos = db().collection('pedidos');
    try {
      await pedidos.doc(first).update({ ehSaida, observacoesInternas: 'Separar em duas caixas' });
      await pedidos.doc(second).update({ ehSaida, observacoesInternas: 'Retirada na loja' });
      await pedidos.doc(first).collection('incidentes').doc('troca').set({
        tipo: 't',
        origem: 0,
        comentarios: 'Trocar tamanho',
      });

      await page.goto(route);
      await expect(page.getByRole('table')).toBeVisible({ timeout: 60_000 });
      const details = page.getByRole('region', { name: 'Detalhes do pedido' });
      await applyTextFilter(page, 'Número', first, 'Contém');
      await expectRowVisible(page, first);
      await expect(details.getByText('Separar em duas caixas')).toBeVisible();
      await expect(details.getByText('Trocar tamanho')).toBeVisible();
      await expect(details.getByRole('link', { name: produtoId })).toHaveAttribute(
        'href',
        `/produtos/${produtoId}/editar`,
      );
      await expect(details.getByText(/R\$\s*67,00/)).toBeVisible();
      await expect(page.getByRole('link', { name: first, exact: true })).toHaveAttribute(
        'href',
        `${route}/${first}/editar`,
      );

      await applyTextFilter(page, 'Número', second, 'Igual a');
      await expect(details.getByText('Retirada na loja')).toBeVisible();
      await expect(details.getByText('Separar em duas caixas')).toHaveCount(0);
      await expect(details.getByText('Trocar tamanho')).toHaveCount(0);

      await applyTextFilter(page, 'Número', prefix, 'Contém');
      await expectRowVisible(page, first);
      await expectRowVisible(page, second);
      await expect(details).toHaveCount(0);
      await page.getByRole('link', { name: second, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${route}/${second}/editar$`));
    } finally {
      await cleanupPedidoSubcollection(first, 'incidentes');
      await cleanupPedidoImpressaoFixtures(prefix);
    }
  });
}
