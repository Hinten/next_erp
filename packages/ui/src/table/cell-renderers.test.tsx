import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MantineTestProvider } from '../testing/mantine';
import type { FieldDescriptor } from '../schema/types';
import { renderCell } from './cell-renderers';
import { z } from 'zod';

// Each rendered cell goes inside a `data-testid="cell"` div so we can scope
// queries to it — MantineProvider injects a `<style>` tag into the same
// container which would otherwise pollute `textContent` assertions.
function wrap(node: React.ReactNode) {
  return render(
    <MantineTestProvider>
      <div data-testid="cell">{node}</div>
    </MantineTestProvider>,
  );
}

const stringDesc: FieldDescriptor = {
  key: 's',
  kind: 'string',
  optional: true,
  nullable: true,
  label: 'S',
  zodType: z.string(),
};
const enumDesc: FieldDescriptor = {
  key: 't',
  kind: 'enum',
  optional: false,
  nullable: false,
  label: 'T',
  enumValues: [{ value: '0', label: 'Pessoa Física' }],
  zodType: z.enum(['0']),
};
const currencyDesc: FieldDescriptor = {
  key: 'c',
  kind: 'currency',
  optional: false,
  nullable: false,
  label: 'C',
  zodType: z.number(),
};
const boolDesc: FieldDescriptor = {
  key: 'b',
  kind: 'boolean',
  optional: false,
  nullable: false,
  label: 'B',
  zodType: z.boolean(),
};
const dateDesc: FieldDescriptor = {
  key: 'd',
  kind: 'date',
  optional: false,
  nullable: false,
  label: 'D',
  zodType: z.string().datetime(),
};
const datetimeUsDesc: FieldDescriptor = {
  key: 'du',
  kind: 'datetime',
  optional: false,
  nullable: false,
  label: 'DU',
  dateUnit: 'us',
  zodType: z.number().int(),
};

function cellText() {
  return within(screen.getByTestId('cell')).getByText(/.+/, { selector: ':not(style)' })
    .textContent;
}

describe('renderCell', () => {
  it('renders em-dash for null/undefined/empty string', () => {
    wrap(renderCell(null, stringDesc));
    expect(cellText()).toBe('—');
  });

  it('renders enum as Badge with mapped label', () => {
    wrap(renderCell('0', enumDesc));
    expect(within(screen.getByTestId('cell')).getByText('Pessoa Física')).toBeTruthy();
  });

  it('formats currency as BRL from cents', () => {
    wrap(renderCell(12345, currencyDesc));
    expect(within(screen.getByTestId('cell')).getByText(/R\$\s*123,45/)).toBeTruthy();
  });

  it('renders boolean as ✓ or —', () => {
    wrap(renderCell(true, boolDesc));
    expect(within(screen.getByTestId('cell')).getByText('✓')).toBeTruthy();
  });

  it('formats date strings', () => {
    wrap(renderCell('2026-01-15T10:30:00.000Z', dateDesc));
    // pt-BR short date includes a slash.
    expect(within(screen.getByTestId('cell')).getByText(/\//)).toBeTruthy();
  });

  it('formats a microsecond-epoch datetime as a localized date', () => {
    const us = Date.parse('2026-01-15T10:30:00.000Z') * 1000;
    wrap(renderCell(us, datetimeUsDesc));
    expect(within(screen.getByTestId('cell')).getByText(/\//)).toBeTruthy();
  });

  it('formats a raw legacy microsecond value in a millisecond column', () => {
    const millis = Date.parse('2026-01-15T10:30:00.000Z');
    const formatter = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    wrap(renderCell(millis * 1000, { ...datetimeUsDesc, dateUnit: 'ms' }));
    expect(cellText()).toBe(formatter.format(millis));
  });
});
