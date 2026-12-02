import { createHash } from 'node:crypto';
import { PERM } from '@delfrance/auth';
import { encodePermissoes, usuarioSchema, type Cargo, type Usuario } from '@delfrance/schemas';
import { legacyCode, type PermDomain } from './tabelaLegado';

/**
 * Legacy access (`user` + `cargo`, `'<code>__<verb>'` strings) → this repo's
 * `usuarios` + `cargos` (one decimal bitmask per cargo). Pure: no Firestore, no
 * Auth, no clock. `migrate.ts` reads, writes and logs.
 *
 * The legacy minter this replaces is `setCustomClaims` in
 * `.old/functions_python/user/user_management.py`: it unions the user's own
 * `permissoes_base` with every `cargo/<id>` the user lists, skips empty and
 * `fake` strings, sums read/write/update/delete as 1/2/4/8 per code, and the
 * legacy rules then compared that sum with `>=`.
 *
 * Decisions (Lucas, 2026-12-02, #173):
 * - legacy `write` OR `update` → the new `write` bit (it covers create + update);
 * - a code holding any higher verb but no `read` ALSO gets `read`. Legacy's `>=`
 *   let such a cargo read without ever being granted it, and the cutover keeps
 *   what works today. The generated rules' strict bit test stays strict; the
 *   grant is explicit and every one is logged (`leituraImplicita`);
 * - the user's own direct grants become one synthesized cargo per distinct
 *   grant set (`cargoDeGrantsDiretos`).
 */

export const LEGACY_VERBS = ['read', 'write', 'update', 'delete'] as const;
export type LegacyVerb = (typeof LEGACY_VERBS)[number];

export type ParsedPerm =
  | { kind: 'ignorada' }
  | { kind: 'grant'; code: string; verb: LegacyVerb }
  | { kind: 'invalida'; raw: unknown };

/**
 * One `permissoes_base` entry. `''`/whitespace and anything containing `fake`
 * (any case) are ignored, as the legacy minter did. Anything that is not
 * `<code>__<verb>` with one of the four verbs is `invalida` — the legacy minter
 * THREW there, which left that user's claims stale forever; here it is logged
 * and the user's remaining grants still translate.
 *
 * A field-level grant (`p8_tipo_read`, single underscore) belongs in
 * `permissoes_fields`, which nothing translates; one found in
 * `permissoes_base` is `invalida`, not a base grant.
 */
export function parsePermString(raw: unknown): ParsedPerm {
  if (typeof raw !== 'string') return { kind: 'invalida', raw };
  if (raw.trim() === '' || raw.toLowerCase().includes('fake')) return { kind: 'ignorada' };
  const parts = raw.split('__');
  const verb = parts[1];
  if (parts.length < 2 || parts[0] === '' || !LEGACY_VERBS.includes(verb as LegacyVerb)) {
    return { kind: 'invalida', raw };
  }
  return { kind: 'grant', code: parts[0]!, verb: verb as LegacyVerb };
}

/** The new bit a legacy verb lands on, for one domain. */
function bitDoVerbo(domain: PermDomain, verb: LegacyVerb): bigint {
  const bits: { read: bigint; write: bigint; delete?: bigint } = PERM[domain];
  switch (verb) {
    case 'read':
      return bits.read;
    case 'write':
    case 'update':
      return bits.write;
    case 'delete':
      // `configuracoes` has no delete bit: its collections (`cargos`,
      // `usuarios`, `filiais`) gate delete with `write` (see their metas).
      return bits.delete ?? bits.write;
  }
}

export interface Traducao {
  bits: bigint;
  /** Domains that got `read` only because they held a higher verb (the `>=` bleed). */
  leituraImplicita: PermDomain[];
  /** Codes whose collection has no counterpart here (`domain: null`). */
  semDominio: string[];
  /** Codes the legacy ruleset never used — not in `LEGACY_PERM_CODES` at all. */
  desconhecidos: string[];
  invalidas: unknown[];
}

/** Translate a set of legacy grant strings to one bitmask. Order-independent. */
export function traduzirGrants(raws: readonly unknown[]): Traducao {
  const out: Traducao = {
    bits: 0n,
    leituraImplicita: [],
    semDominio: [],
    desconhecidos: [],
    invalidas: [],
  };
  const lido = new Set<PermDomain>();
  const acima = new Set<PermDomain>();
  for (const raw of raws) {
    const parsed = parsePermString(raw);
    if (parsed.kind === 'ignorada') continue;
    if (parsed.kind === 'invalida') {
      out.invalidas.push(parsed.raw);
      continue;
    }
    const row = legacyCode(parsed.code);
    if (!row) {
      if (!out.desconhecidos.includes(parsed.code)) out.desconhecidos.push(parsed.code);
      continue;
    }
    if (row.domain === null) {
      if (!out.semDominio.includes(parsed.code)) out.semDominio.push(parsed.code);
      continue;
    }
    out.bits |= bitDoVerbo(row.domain, parsed.verb);
    (parsed.verb === 'read' ? lido : acima).add(row.domain);
  }
  for (const domain of [...acima].sort()) {
    if (lido.has(domain)) continue;
    out.bits |= PERM[domain].read;
    out.leituraImplicita.push(domain);
  }
  out.desconhecidos.sort();
  out.semDominio.sort();
  return out;
}

function listaDeStrings(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** `cargo/<id>` (how the legacy user lists its cargos) or a bare id → the id. */
export function cargoIdDeReferencia(ref: unknown): string | null {
  if (typeof ref !== 'string') return null;
  const id = ref.split('/').at(-1)!.trim();
  return id === '' ? null : id;
}

export type CargoNovo = Pick<Cargo, 'nome' | 'descricao' | 'permissoes' | 'timestamp'>;

export interface CargoTraduzido {
  doc: CargoNovo;
  traducao: Traducao;
  /** How many `permissoes_fields` entries were dropped (field-level perms are not modeled). */
  camposDescartados: number;
}

/** A legacy `cargo/<id>` document → the `cargos/<same id>` document. */
export function traduzirCargo(legacy: Record<string, unknown>, id: string): CargoTraduzido {
  const traducao = traduzirGrants(listaDeStrings(legacy.permissoes_base));
  const nome = typeof legacy.nome === 'string' && legacy.nome.trim() !== '' ? legacy.nome : id;
  return {
    doc: {
      nome: nome.slice(0, 255),
      descricao: null,
      permissoes: encodePermissoes(traducao.bits),
      timestamp: null,
    },
    traducao,
    camposDescartados: listaDeStrings(legacy.permissoes_fields).length,
  };
}

const PREFIXO_DIRETAS = 'legado-diretas-';

/**
 * The cargo that carries one user's direct grants (`user.permissoes_base`).
 * Its id is a hash of the CANONICAL grant set — the parsed grants, deduped and
 * sorted — so every user with the same direct grants shares one cargo, and a
 * re-run mints the same id. `null` when nothing in the set translates to a bit
 * (an empty, all-fake or all-unmapped list gets no cargo).
 */
export function cargoDeGrantsDiretos(
  raws: readonly unknown[],
): { id: string; doc: CargoNovo; traducao: Traducao } | null {
  const traducao = traduzirGrants(raws);
  if (traducao.bits === 0n) return null;
  const canonico = [
    ...new Set(
      raws
        .map(parsePermString)
        .filter((p): p is Extract<ParsedPerm, { kind: 'grant' }> => p.kind === 'grant')
        .map((p) => `${p.code}__${p.verb}`),
    ),
  ].sort();
  const hash = createHash('sha256').update(canonico.join('\n')).digest('hex');
  return {
    id: `${PREFIXO_DIRETAS}${hash.slice(0, 16)}`,
    doc: {
      nome: `Permissões diretas (legado) · ${hash.slice(0, 8)}`,
      descricao:
        'Gerado na migração (#173) a partir das permissões atribuídas diretamente ao usuário ' +
        'no app legado (user.permissoes_base).',
      permissoes: encodePermissoes(traducao.bits),
      timestamp: null,
    },
    traducao,
  };
}

export interface UsuarioTraduzido {
  doc: Usuario;
  /** Listed cargo ids with no legacy `cargo` document (deleted cargos) — dropped. */
  cargosAusentes: string[];
  diretas: ReturnType<typeof cargoDeGrantsDiretos>;
  /**
   * The translation of the user's direct grants, ALWAYS present — also when
   * nothing in them translated and `diretas` is therefore `null`. A user whose
   * direct grants are all unknown, unmapped or malformed loses every one of
   * them, and these diagnostics are the only record of that.
   */
  traducaoDiretas: Traducao;
  camposDescartados: number;
}

const timestampCodec = usuarioSchema.shape.timestamp.catch(null);
/** An Auth email the schema's `.email()` refuses is stored as `null`, never a parse failure. */
const emailCodec = usuarioSchema.shape.email.catch(null);

/**
 * A legacy `user/<uid>` document → the `usuarios/<uid>` document.
 *
 * `cargosExistentes` is the set of legacy cargo ids: a listed id outside it
 * was a deleted cargo, which the legacy minter read as no grants, so it is
 * dropped (and reported) rather than carried as a dangling id.
 *
 * `ativo` is `true`: legacy had no such flag — an account was switched off by
 * `colaborador: false`, which this repo still honours. `email` comes from the
 * Auth record (the legacy document never stored it). Fields this schema does
 * not model (`apelido`, `urlAvatar`) are not carried.
 */
export function traduzirUsuario(
  legacy: Record<string, unknown>,
  cargosExistentes: ReadonlySet<string>,
  authEmail: string | null,
): UsuarioTraduzido {
  const cargos: string[] = [];
  const cargosAusentes: string[] = [];
  for (const ref of listaDeStrings(legacy.cargo)) {
    const id = cargoIdDeReferencia(ref);
    if (id === null || cargos.includes(id)) continue;
    if (cargosExistentes.has(id)) cargos.push(id);
    else cargosAusentes.push(id);
  }
  const grantsDiretos = listaDeStrings(legacy.permissoes_base);
  const diretas = cargoDeGrantsDiretos(grantsDiretos);
  if (diretas) cargos.push(diretas.id);

  const nome =
    typeof legacy.nome === 'string' && legacy.nome.trim() !== '' ? legacy.nome : 'Anônimo';
  const doc = usuarioSchema.parse({
    nome: nome.slice(0, 255),
    email: emailCodec.parse(authEmail),
    cargos,
    colaborador: legacy.colaborador === true,
    ativo: true,
    isSuperUser: legacy.isSuperUser === true,
    jaFoiColaborador: legacy.jaFoiColaborador === true || legacy.colaborador === true,
    jaFoiSuperUser: legacy.jaFoiSuperUser === true || legacy.isSuperUser === true,
    ultimoAcesso: null,
    timestamp: timestampCodec.parse(legacy.data_cadastro ?? null),
    externalId:
      typeof legacy.externalId === 'string' && legacy.externalId !== '' ? legacy.externalId : null,
  });
  return {
    doc,
    cargosAusentes,
    diretas,
    traducaoDiretas: diretas?.traducao ?? traduzirGrants(grantsDiretos),
    camposDescartados: listaDeStrings(legacy.permissoes_fields).length,
  };
}
