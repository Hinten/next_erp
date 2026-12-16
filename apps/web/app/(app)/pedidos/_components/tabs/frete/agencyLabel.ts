import type { Agency } from '@delfrance/integrations-freight-br/http-client';
/**
 * Picker label: agency name + its city when the passthrough `address` carries
 * one. The ME agency address shape isn't modeled (schema keeps it passthrough),
 * so read it defensively — `city` shows up as a string or a `{ city }` object
 * depending on the endpoint version.
 */
export function agencyLabel(agency: Agency): string {
  const name = agency.name?.trim() ? agency.name : `Agência ${agency.id}`;
  const address = (agency as Record<string, unknown>).address;
  let city: string | null = null;
  if (address != null && typeof address === 'object') {
    const rawCity = (address as Record<string, unknown>).city;
    if (typeof rawCity === 'string') city = rawCity;
    else if (rawCity != null && typeof rawCity === 'object') {
      const nested = (rawCity as Record<string, unknown>).city;
      if (typeof nested === 'string') city = nested;
    }
  }
  return city ? `${name} — ${city}` : name;
}
