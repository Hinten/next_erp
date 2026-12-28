import type { Agency } from '@delfrance/integrations-freight-br/http-client';

function texto(valor: unknown): string | null {
  if (typeof valor === 'number') return String(valor);
  return typeof valor === 'string' && valor.trim() !== '' ? valor.trim() : null;
}

/**
 * A drop-off agency as the operator must recognise it: its name and where it is
 * ("Jadlog Centro — Rua A, 10, Centro, São Paulo"). The street is what tells two
 * agencies of the same city apart, and posting at the wrong one gets the package
 * refused.
 *
 * Melhor Envio's address shape is not modelled (the schema keeps it passthrough),
 * so every part is read defensively and simply left out when missing. `city`
 * shows up as a string or a `{ city }` object depending on the endpoint version.
 */
export function agencyLabel(agency: Agency): string {
  const name = texto(agency.name) ?? `Agência ${agency.id}`;
  const address = (agency as Record<string, unknown>).address;
  if (address == null || typeof address !== 'object') return name;
  const a = address as Record<string, unknown>;
  const city =
    a.city != null && typeof a.city === 'object'
      ? texto((a.city as Record<string, unknown>).city)
      : texto(a.city);
  const local = [texto(a.address), texto(a.number), texto(a.district), city].filter(
    (parte) => parte !== null,
  );
  return local.length > 0 ? `${name} — ${local.join(', ')}` : name;
}
