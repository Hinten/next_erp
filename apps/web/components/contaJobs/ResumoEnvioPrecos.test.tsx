import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import type { ComponentProps } from 'react';

import { MantineTestProvider } from '@/lib/testing/mantine';
import { ResumoEnvioPrecos } from './ResumoEnvioPrecos';

type Envio = ComponentProps<typeof ResumoEnvioPrecos>['envio'];

/** Two listings of 20 variations each: 40 prices, on invented numbers. */
const ENVIO: Envio = {
  status: 'completed',
  planejados: 2,
  enviados: 37,
  pulados: 2,
  falhas: 1,
  pausas: 0,
};

/** The two printed lines, exactly. */
function linhas(
  over: Partial<Envio> = {},
  umPrecoPor: ComponentProps<typeof ResumoEnvioPrecos>['umPrecoPor'] = 'variação',
): (string | null)[] {
  const { container } = render(
    <MantineTestProvider>
      <ResumoEnvioPrecos envio={{ ...ENVIO, ...over }} umPrecoPor={umPrecoPor} />
    </MantineTestProvider>,
  );
  return [...container.querySelectorAll('p')].map((p) => p.textContent);
}

describe('ResumoEnvioPrecos', () => {
  it('⭐ listings with many variations: prices and listings are two separate, named counts', () => {
    expect(linhas()).toEqual([
      '37 preços enviados · 2 pulados · 1 falha',
      'Um preço por variação · 2 anúncios planejados',
    ]);
  });

  it.each([
    ['running', '2 anúncios planejados até agora'],
    ['completed', '2 anúncios planejados'],
    ['failed', '2 anúncios planejados até a interrupção'],
    ['cancelled', '2 anúncios planejados até o cancelamento'],
  ] as const)('⭐ a %s run says how far its plan reached', (status, esperado) => {
    expect(linhas({ status })[1]).toBe(`Um preço por variação · ${esperado}`);
  });

  it('names the unit the channel gives it', () => {
    expect(linhas({}, 'anúncio')[1]).toBe('Um preço por anúncio · 2 anúncios planejados');
  });

  it('uses the singular for one, the plural for zero, and hides empty waits', () => {
    expect(linhas({ planejados: 1, enviados: 1, pulados: 0, falhas: 0 })).toEqual([
      '1 preço enviado · 0 pulados · 0 falhas',
      'Um preço por variação · 1 anúncio planejado',
    ]);
    expect(linhas({ pausas: 1, parques: 2 })[0]).toBe(
      '37 preços enviados · 2 pulados · 1 falha · 1 pausa · 2 esperas pela cota diária',
    );
  });
});
