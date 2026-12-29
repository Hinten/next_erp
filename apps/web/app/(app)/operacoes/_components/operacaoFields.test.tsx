import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { FormProvider, useForm } from 'react-hook-form';
import { CRT, CSOSN, ORIGEM } from '@delfrance/schemas';
import type { FieldRenderProps } from '@delfrance/ui';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { operacaoStaticFields } from './operacaoFields';

/**
 * The operação's "Impostos (padrão)" tab edits only the `configuracao*` keys,
 * but the engine's tier gate reads the WHOLE operação doc (`origem` lives on
 * the Dados gerais tab). The tab must feed the editor's problems from the whole
 * form, or it would warn about — or stay silent on — the wrong doc (#1655).
 */
/** Called on every render of the whole form (ObjectView's stand-in). */
const renderizouOForm = vi.fn();

/**
 * The form ROOT, as ObjectView holds it (`mode: 'onBlur'`), with two plain
 * inputs standing in for the Dados gerais tab's fields.
 */
function Host({ values, children }: { values: Record<string, unknown>; children: ReactNode }) {
  renderizouOForm();
  const form = useForm({ defaultValues: values, mode: 'onBlur' });
  return (
    <MantineTestProvider>
      <FormProvider {...form}>
        <input aria-label="Nome (Dados gerais)" {...form.register('nome')} />
        <select
          aria-label="Origem padrão (Dados gerais)"
          {...form.register('origem', { setValueAs: (v: string) => (v === '' ? null : v) })}
        >
          <option value="">—</option>
          <option value={ORIGEM.nacional}>Nacional</option>
        </select>
        {children}
      </FormProvider>
    </MantineTestProvider>
  );
}

function renderImpostoTab(values: Record<string, unknown>) {
  const renderInput = operacaoStaticFields.configuracaoICMS?.renderInput;
  if (!renderInput) throw new Error('configuracaoICMS has no renderInput');
  render(<Host values={values}>{renderInput({} as FieldRenderProps)}</Host>);
}

const PARCIAL_500 = {
  crt: CRT.simplesNacional,
  csosn: CSOSN.icmsCobradoAnteriormente,
  csosn500: { pST: 20 },
};
const TITULO = 'A NF-e recusaria esta configuração';

describe('operação Impostos (padrão) tab — the editor problems (#1655)', () => {
  it('shows the Alert when the operação (origem included) is a tier the engine would refuse', () => {
    renderImpostoTab({ nome: 'Venda', origem: ORIGEM.nacional, configuracaoICMS: PARCIAL_500 });
    expect(screen.getByText(TITULO)).toBeTruthy();
    expect(screen.getByLabelText('vBCSTRet (R$)').getAttribute('aria-invalid')).toBe('true');
  });

  it('stays silent when the operação has no Origem padrão (the engine never reads it)', () => {
    renderImpostoTab({ nome: 'Venda', origem: null, configuracaoICMS: PARCIAL_500 });
    expect(screen.queryByText(TITULO)).toBeNull();
  });

  it('follows an Origem padrão edit made on the Dados gerais tab, both ways', () => {
    renderImpostoTab({ nome: 'Venda', origem: null, configuracaoICMS: PARCIAL_500 });
    const origem = screen.getByLabelText('Origem padrão (Dados gerais)');

    fireEvent.change(origem, { target: { value: ORIGEM.nacional } });
    expect(screen.getByText(TITULO)).toBeTruthy();

    fireEvent.change(origem, { target: { value: '' } });
    expect(screen.queryByText(TITULO)).toBeNull();
  });

  it('typing in another operação field re-renders the editor, never the whole form', () => {
    // The editor needs the WHOLE operação, but a bare `watch()` would get it by
    // flipping RHF's form-wide `watchAll`: every keystroke in ANY field would
    // then re-render the form root (ObjectView), not just this editor.
    renderImpostoTab({ nome: 'Venda', origem: ORIGEM.nacional, configuracaoICMS: PARCIAL_500 });
    const nome = screen.getByLabelText('Nome (Dados gerais)');
    fireEvent.change(nome, { target: { value: 'Venda 1' } });
    const antes = renderizouOForm.mock.calls.length;

    fireEvent.change(nome, { target: { value: 'Venda 12' } });
    fireEvent.change(nome, { target: { value: 'Venda 123' } });
    fireEvent.change(nome, { target: { value: 'Venda 1234' } });

    expect(renderizouOForm).toHaveBeenCalledTimes(antes);
    expect(screen.getByText(TITULO)).toBeTruthy();
  });
});

/** The tipo-de-débito picker, rendered the way ObjectView hands it its props. */
function renderTipoDebito(value: string | null, onChange = vi.fn()) {
  const renderInput = operacaoStaticFields.tpNFDebito?.renderInput;
  if (!renderInput) throw new Error('tpNFDebito has no renderInput');
  const p = {
    name: 'tpNFDebito',
    label: 'Tipo de nota de débito',
    value,
    onChange,
    onBlur: vi.fn(),
  } as unknown as FieldRenderProps;
  render(<Host values={{ finNFe: 6, tpNFDebito: value }}>{renderInput(p)}</Host>);
  return onChange;
}

describe('operação tipo de débito picker — 03/08 blocked by SEFAZ (1289)', () => {
  const disabled = (o: HTMLElement) => o.hasAttribute('data-combobox-disabled');

  it('lists 03 and 08 disabled with the reason; every other tipo stays selectable', () => {
    const onChange = renderTipoDebito(null);
    fireEvent.click(screen.getByRole('combobox', { name: 'Tipo de nota de débito' }));
    const opcoes = within(screen.getByRole('listbox')).getAllByRole('option');
    expect(opcoes.filter(disabled).map((o) => o.textContent)).toEqual([
      '03 — Débitos de notas fiscais não processadas na apuração — bloqueado pela SEFAZ (1289)',
      '08 — Desenquadramento do Simples Nacional — bloqueado pela SEFAZ (1289)',
    ]);
    // Near-miss: the other seven are offered, 09 (recusa parcial) included.
    expect(opcoes.filter((o) => !disabled(o)).map((o) => o.textContent?.slice(0, 2))).toEqual([
      '01',
      '02',
      '04',
      '05',
      '06',
      '07',
      '09',
    ]);
    fireEvent.click(screen.getByRole('option', { name: /^07 — / }));
    expect(onChange).toHaveBeenCalledWith('07');
  });

  it('an operação already holding 08 still shows it, so the 1289 error has a visible value', () => {
    renderTipoDebito('08');
    expect(
      (screen.getByRole('combobox', { name: 'Tipo de nota de débito' }) as HTMLInputElement).value,
    ).toBe('08 — Desenquadramento do Simples Nacional — bloqueado pela SEFAZ (1289)');
  });
});

function renderAuditoria(values: { tipo: number; auditar: boolean }, onChange = vi.fn()) {
  const renderInput = operacaoStaticFields.auditarDevolucaoMarketplace?.renderInput;
  if (!renderInput) throw new Error('auditarDevolucaoMarketplace has no renderInput');
  const p = {
    name: 'auditarDevolucaoMarketplace',
    label: 'Auditar devolução no marketplace',
    value: values.auditar,
    onChange,
    onBlur: vi.fn(),
  } as unknown as FieldRenderProps;
  render(
    <Host values={{ tipo: values.tipo, auditarDevolucaoMarketplace: values.auditar }}>
      {renderInput(p)}
    </Host>,
  );
  return onChange;
}

describe('operação "Auditar devolução no marketplace" switch', () => {
  const NOME = 'Auditar devolução no marketplace';

  it('is offered on an entrada operação and toggles the value', () => {
    const onChange = renderAuditoria({ tipo: 0, auditar: false });
    fireEvent.click(screen.getByRole('switch', { name: NOME }));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('is hidden on a saída operação that does not hold it', () => {
    renderAuditoria({ tipo: 1, auditar: false });
    expect(screen.queryByRole('switch', { name: NOME })).toBeNull();
  });

  it('stays visible on a saída that still holds it, so it can be turned off next to the error', () => {
    renderAuditoria({ tipo: 1, auditar: true });
    expect((screen.getByRole('switch', { name: NOME }) as HTMLInputElement).checked).toBe(true);
  });
});

describe('operação código de atividade do Simples Nacional (NT 2026.005)', () => {
  it('offers the codes the ERP calculates, never the Zona Franca de Manaus ones', () => {
    const campo = operacaoStaticFields.cAtivSN;
    expect(campo?.section).toBe('Dados gerais');
    expect(campo?.options?.map((o) => o.value)).toEqual(['01', '02', '90']);
  });
});
