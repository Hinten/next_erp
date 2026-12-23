'use client';

import type { FieldConfig, FieldRenderProps } from '@delfrance/ui';
import { enderecoNestedFields } from '@/components/inputs/enderecoFields';
import { prepareForSaveTelefone, TelefoneField } from '@/components/inputs/TelefoneInput';
import { filialRefRenderInput } from '@/components/pickers/FilialPicker';
import { stripThenNullIfEmpty } from '@/lib/freight/stripThenNullIfEmpty';
import { AgenciasPadraoEditor } from './AgenciasPadraoEditor';
import { FaixaCepEditor } from './FaixaCepEditor';
import { HorarioCorteEditor } from './HorarioCorteEditor';
import { SECTION } from './slices';

/**
 * Freight origin reuses the shared embedded-endereço field config but
 * **re-exposes** `telefone` + `email`: Melhor Envio requires `from.phone` for
 * some carriers (e.g. Jadlog), so the origin address must let the operator set
 * them (they stay hidden on the cliente + filial `sede` forms).
 *
 * `telefone` gets the same masked input + save-time normalization the cliente
 * form uses, so this — the one operator-editable `endereco.telefone` in the
 * app — is stored in the standardized `55…` wire format like every other phone.
 * This is a NESTED `prepareForSave`, which ObjectView ignored until #870.
 *
 * ⚠️ The stored shape is deliberately independent of what Melhor Envio
 * receives: `melhorEnvioCart.ts` strips the country code at the boundary, so
 * `from.phone` stays in the local 10/11-digit shape documented by ME, whatever
 * is stored here. #868 made that provider-boundary contract explicit.
 */
const enderecoOrigemFields: Record<string, FieldConfig> = {
  ...enderecoNestedFields,
  telefone: {
    label: 'Telefone',
    renderInput: TelefoneField,
    prepareForSave: prepareForSaveTelefone,
  },
  email: { label: 'E-mail' },
};

/**
 * `fields` overrides shared by every `/logistica/*` create + edit ObjectView.
 *
 * - `filialIntegracaoFreteOuterRef` uses the shared optimized `FilialPicker`
 *   emitting the Flutter-ODM doc-path string (`documents/filiais/<id>`) —
 *   the schema types it `z.string()` and the legacy app reads/writes exactly
 *   that format.
 * - `faixaCep` / `horarioDeCorte` use staged-deletion editors (DELETE_MARK →
 *   `stripMarkedForDeletion` at save, CLAUDE.md rule 7), each on its own tab.
 * - `agenciasPadrao` (Melhor Envio only) needs the account's id to read its
 *   carriers and agencies, which `FieldRenderProps` does not carry — hence the
 *   factory. `null` is the create screen, where there is no account yet.
 * - `enderecoDeOrigem` is a nullable embedded Endereco behind a Switch, on
 *   its own tab — rendered by ObjectView's native nullable-object support
 *   (the same schema-driven path as the address modal and filial `sede`),
 *   reusing the shared `enderecoNestedFields` (hidden recebedor/system fields +
 *   the CEP ViaCEP lookup) and seeding Brazil when the Switch is turned on.
 *   Unsectioned fields land on the first tab (`SECTION.geral`).
 */
export function criarIntFreteFields(intFreteId: string | null): Record<string, FieldConfig> {
  return {
    ...camposComuns,
    agenciasPadrao: {
      section: SECTION.agencias,
      renderInput: (props: FieldRenderProps) => (
        <AgenciasPadraoEditor {...props} intFreteId={intFreteId} />
      ),
      prepareForSave: stripThenNullIfEmpty,
    },
  };
}

const camposComuns: Record<string, FieldConfig> = {
  filialIntegracaoFreteOuterRef: {
    label: 'Filial',
    renderInput: filialRefRenderInput(true),
  },
  faixaCep: {
    section: SECTION.faixasCep,
    renderInput: FaixaCepEditor,
    prepareForSave: stripThenNullIfEmpty,
  },
  horarioDeCorte: {
    section: SECTION.horarios,
    renderInput: HorarioCorteEditor,
    prepareForSave: stripThenNullIfEmpty,
  },
  enderecoDeOrigem: {
    section: SECTION.enderecoOrigem,
    label: 'Informar endereço de origem',
    hint: 'Desligado: a origem dos envios é a sede da filial.',
    // NFe origin is domestic: country code 1058 / Brasil. `estado` is a
    // required enum with no schema default — preselect SP so the Switch-on
    // form opens valid (the user can change it).
    defaultValue: { cPais: '1058', pais: 'Brasil', estado: 'SP' },
    fields: enderecoOrigemFields,
  },
};

/** The create screens' fields: no account exists yet. */
export const intFreteFields = criarIntFreteFields(null);
