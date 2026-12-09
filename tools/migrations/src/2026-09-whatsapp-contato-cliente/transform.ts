import { createHash } from 'node:crypto';
import { normalizeTelefoneInternacional } from '@delfrance/core/phone';
import {
  ORIGEM_CONVERSA,
  ESTADO_ENVIO,
  TIPO_MENSAGEM,
  INTEGRACAO_TIPO,
  integracaoTipoSchema,
  clienteSchema,
  parseRef,
} from '@delfrance/schemas';
import {
  CONTENT_RULES,
  DELIVERY_FIELDS,
  AUTO_REPLY_FIELDS,
  isAutoReplyField,
  latestAutoReply,
  type AutoReplyField,
  newestConversa,
  pickClaimant,
  REGRA,
  resolveCopies,
  type AppliedRule,
  type Regra,
  type RuleOptions,
} from './regras';
import { equal, ms, stableJson, text, WhatsappMigrationError, type Raw } from './valores';

export { stableJson, WhatsappMigrationError, type Raw };
export interface SourceDocument {
  path: string;
  data: Raw;
}
export interface MigrationConflict {
  path: string;
  reason: string;
}
export interface ClienteDecision {
  /** Explicitly picked existing cliente; never inferred from a display name. */
  clienteId?: string;
  /** Explicit new cliente, shared by every conversa naming this decision. */
  novo?: { decisionId: string; fields: Raw };
}
export interface MigrationDecisions {
  clientes?: Record<string, ClienteDecision>;
  /** canonical chat id -> source chat id for the coherent operator state. */
  estado?: Record<string, string>;
  /** canonical chat id -> source chat id for the CURRENT reply endpoint. */
  destino?: Record<string, string>;
  /** Complete raw override for a conflicted destination doc, human reviewed. */
  documentos?: Record<string, Raw>;
  /** Retirement is explicit; selecting a reply endpoint never retires another. */
  identidades?: Record<string, { ativa: boolean; sucessoraId: string | null }>;
  telefones?: Record<string, { principal?: string; historicos?: string[] }>;
}
/**
 * An inventoried document as the manifest keeps it: its path and the
 * fingerprint of its encoded data (finding #36). Every consumer only ever
 * compared a source through `fingerprint(...)`, so the hash decides exactly
 * what the full data did, without carrying the whole corpus into the manifest.
 */
export interface SourceFingerprint {
  path: string;
  fingerprint: string;
}
export interface PlannedWrite {
  path: string;
  /** Fingerprint of the stored document this write replaces; null = create. */
  before: string | null;
  /** Full data: the only part of the plan that is ever written. */
  after: Raw;
}
/**
 * v2: sources and `before` are fingerprints, and the manifest is JSONL (#36).
 * v3: the manifest names every document a standing rule decided (`rules`).
 */
export const PLAN_VERSION = 3;
export interface WhatsappMigrationPlan {
  version: typeof PLAN_VERSION;
  projectId: string;
  sources: SourceFingerprint[];
  writes: PlannedWrite[];
  deletes: string[];
  conflicts: MigrationConflict[];
  pending: MigrationConflict[];
  paths: Record<string, string>;
  /** What the standing rules decided, one record per document touched. */
  rules: AppliedRule[];
}

export function hash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
export function fingerprint(value: unknown): string {
  return hash(stableJson(value));
}

/**
 * `stableJson(value)` emitted in pieces: containers are split down to `depth`
 * levels, and anything below is one `stableJson` string. Joined, the pieces are
 * byte-identical to `stableJson(value)`; they only split at structural
 * boundaries, never inside a string, so hashing them in sequence equals hashing
 * the whole. A whole-plan `stableJson` is one JS string and caps at V8's
 * 536,870,888 characters; this never builds it (finding #36).
 */
export function* stableJsonParts(value: unknown, depth = 2): Generator<string> {
  if (depth <= 0 || value === null || typeof value !== 'object') {
    yield stableJson(value);
    return;
  }
  if (Array.isArray(value)) {
    yield '[';
    for (let i = 0; i < value.length; i++) {
      if (i) yield ',';
      yield* stableJsonParts(value[i], depth - 1);
    }
    yield ']';
    return;
  }
  const keys = Object.keys(value).sort();
  yield '{';
  for (let i = 0; i < keys.length; i++) {
    if (i) yield ',';
    yield `${JSON.stringify(keys[i])}:`;
    yield* stableJsonParts((value as Raw)[keys[i]!], depth - 1);
  }
  yield '}';
}

/** Equal to `fingerprint(value)`, without ever holding `stableJson(value)` whole. */
export function fingerprintStreamed(value: unknown, depth = 2): string {
  const digest = createHash('sha256');
  for (const part of stableJsonParts(value, depth)) digest.update(part, 'utf8');
  return digest.digest('hex');
}
export const registryId = (integracaoId: string, clienteId: string): string =>
  hash(JSON.stringify([integracaoId, clienteId]));
export const phoneIdentityId = (integracaoId: string, telefone: string): string =>
  hash(JSON.stringify([integracaoId, 'telefone', telefone]));
export const providerMessageId = (integracaoId: string, mid: string): string =>
  hash(`documents/integracao/${integracaoId}-${mid}`);

/**
 * `Math.max(...xs)` spreads one call argument per element and throws RangeError
 * past ~120k on Node 22; a fold has no such ceiling. NaN still propagates, as
 * it did through the spread. Callers guard the empty case.
 */
export const maxOf = (xs: readonly number[]): number => xs.reduce((a, b) => Math.max(a, b));
export const minOf = (xs: readonly number[]): number => xs.reduce((a, b) => Math.min(a, b));

/** `chat/<id>/…` with at least one more segment → `<id>`; anything else → null. */
function chatIdOfDescendant(path: string): string | null {
  if (!path.startsWith('chat/')) return null;
  const end = path.indexOf('/', 5);
  return end > 5 ? path.slice(5, end) : null;
}

/**
 * Longest proper ancestor of `path` that `paths` already maps, walking the
 * path upward one document at a time — the same answer as filtering every key
 * of `paths` by `startsWith(key + '/')` and keeping the longest, without
 * rebuilding that key list once per descendant (finding #38).
 */
function nearestMappedAncestor(path: string, paths: Readonly<Record<string, string>>): string {
  let end = path.lastIndexOf('/');
  while (end > 0) {
    const prefix = path.slice(0, end);
    if (Object.hasOwn(paths, prefix)) return prefix;
    end = path.lastIndexOf('/', end - 1);
  }
  throw new WhatsappMigrationError(`Descendente sem conversa mapeada: ${path}`);
}

export function refId(value: unknown, collections: readonly string[]): string | null {
  if (typeof value !== 'string') return null;
  const parsed = parseRef(value);
  return collections.includes(parsed.collection) && parsed.id !== '' ? parsed.id : null;
}

/** Provider phone is already international. Never apply a BR country-code guess. */
export function phoneFromConversa(data: Raw): string | null {
  const sender = text(data.sender_id);
  if (sender == null) return null;
  const phone = sender.slice(sender.indexOf('_') + 1);
  return sender.includes('_') ? normalizeTelefoneInternacional(phone) : null;
}

const OPERATOR_FIELDS = [
  'estadoConversa',
  'usuarios',
  'atendido',
  'cor_etiqueta',
  'respostaBloqueada',
  'pedidoOuterRef',
  'incidenteOuterRef',
  'produtoOuterRef',
] as const;
const IDENTITY_FIELDS = new Set([
  'clienteOuterRef',
  'usarioOuterRef',
  'sender_id',
  'externalLink',
  'id',
  'integracaoOuterRef',
  'nome',
  'urlAvatar',
  'data_cadastro',
  'ultima_modificacao',
  'ultimaModificacaoIntegracao',
  'prazo_resposta',
  'whatsappDestino',
  'mensagensId',
  'mensagensIdMap',
  ...OPERATOR_FIELDS,
]);

/** No broad normalisation: exact whole-path strings and native DocumentReferences only. */
export function rewriteReferences(
  value: unknown,
  paths: Readonly<Record<string, string>>,
): unknown {
  if (typeof value === 'string') {
    const raw = refPath(value);
    const prefix = raw === value ? '' : 'documents/';
    return paths[raw] ? `${prefix}${paths[raw]}` : value;
  }
  if (Array.isArray(value)) return value.map((v) => rewriteReferences(v, paths));
  if (value !== null && typeof value === 'object') {
    const out: Raw = {};
    for (const [key, v] of Object.entries(value)) out[key] = rewriteReferences(v, paths);
    return out;
  }
  return value;
}

/** Same wamid can merge delivery metadata, never differing message content. */
function mergeMessage(a: Raw, b: Raw, path: string, conflicts: MigrationConflict[]): Raw {
  const out = { ...a };
  for (const [key, value] of Object.entries(b)) {
    if (DELIVERY_FIELDS.has(key)) continue;
    if (out[key] === undefined) out[key] = value;
    else if (!equal(out[key], value))
      conflicts.push({ path, reason: `Mesmo mid, conteúdo divergente: ${key}` });
  }
  const aClock = ms(a.lastExternalUpdateDateTime);
  const bClock = ms(b.lastExternalUpdateDateTime);
  if (!equal(a.estadoEnvio, b.estadoEnvio)) {
    if (aClock === bClock || aClock === null || bClock === null) {
      conflicts.push({
        path,
        reason: 'Mesmo mid, estado de entrega sem relógio que resolva o conflito',
      });
    } else if (bClock > aClock) out.estadoEnvio = b.estadoEnvio;
  }
  for (const field of ['lastExternalUpdateDateTime', 'visualizado']) {
    const values = [ms(a[field]), ms(b[field])].filter((v): v is number => v !== null);
    if (values.length) out[field] = Math.max(...values);
  }
  const errors = [
    ...(Array.isArray(a.errors) ? a.errors : []),
    ...(Array.isArray(b.errors) ? b.errors : []),
  ];
  if (errors.length) out.errors = [...new Map(errors.map((e) => [stableJson(e), e])).values()];
  return out;
}

/** The string itself as a document path: `documents/` stripped, nothing else. */
const refPath = (value: string): string =>
  value.startsWith('documents/') ? value.slice('documents/'.length) : value;

/** Does any string in `value` name exactly one of `paths`? */
function references(value: unknown, paths: ReadonlySet<string>): boolean {
  if (typeof value === 'string') return paths.has(refPath(value));
  if (value === null || typeof value !== 'object') return false;
  return Object.values(value).some((v) => references(v, paths));
}

/**
 * Conversas with no cliente: deleted with their `mensagem` and `resumo` when the
 * operator stated a maximum and the count is within it, `pending` otherwise.
 * Anything else below them, or a reference to them, blocks the plan.
 */
function retireWithoutCliente(
  semCliente: readonly SourceDocument[],
  documents: readonly SourceDocument[],
  descendantsOf: (chat: SourceDocument) => SourceDocument[],
  max: number | undefined,
  plan: Pick<WhatsappMigrationPlan, 'conflicts' | 'pending'>,
  del: Set<string>,
  apply: (rule: Regra, path: string, detail: string) => void,
): void {
  if (!semCliente.length) return;
  if (max === undefined || semCliente.length > max) {
    for (const { path } of semCliente)
      plan.pending.push({
        path,
        reason: 'Sem vínculo comprovado; selecionar cliente ou novo cliente explicitamente',
      });
    if (max !== undefined)
      plan.conflicts.push({
        path: 'chat',
        reason: `${semCliente.length} conversas sem cliente, acima do máximo informado (${max}); conferir a importação de clientes`,
      });
    return;
  }
  const gone = new Set<string>();
  for (const chat of semCliente) {
    gone.add(chat.path);
    apply(REGRA.semCliente, chat.path, chat.path);
    for (const { path } of descendantsOf(chat)) {
      const [, , collection, , deeper] = path.split('/');
      const rule =
        deeper !== undefined
          ? null
          : collection === 'mensagem'
            ? REGRA.semClienteMensagem
            : collection === 'resumo'
              ? REGRA.semClienteResumo
              : null;
      if (rule === null) {
        plan.conflicts.push({ path, reason: 'Subcoleção desconhecida sob conversa sem cliente' });
        continue;
      }
      gone.add(path);
      apply(rule, path, chat.path);
    }
  }
  for (const doc of documents)
    if (!gone.has(doc.path) && references(doc.data, gone))
      plan.conflicts.push({
        path: doc.path,
        reason: 'Documento referencia uma conversa sem cliente que seria excluída',
      });
  for (const path of gone) del.add(path);
}

interface Group {
  integracaoId: string;
  clienteId: string;
  conversas: SourceDocument[];
}

/**
 * The only automatic cliente associations use persisted explicit refs or a unique
 * legacy userCliente link. Phone-only candidates are reported for human linkage.
 * A reviewed decision is the sole way to mint a cliente during this migration.
 * Where the decisions are silent, the standing rules of `regras.ts` answer.
 */
export function planWhatsappMigration(
  projectId: string,
  documents: readonly SourceDocument[],
  decisions: MigrationDecisions = {},
  options: RuleOptions = {},
): WhatsappMigrationPlan {
  const existing = new Map(documents.map((d) => [d.path, d.data]));
  const targets = new Map<string, Raw>();
  const conflicts: MigrationConflict[] = [];
  const pending: MigrationConflict[] = [];
  const paths: Record<string, string> = {};
  const groups = new Map<string, Group>();
  const del = new Set<string>();
  let rules: AppliedRule[] = [];
  const applyRule = (rule: Regra, path: string, detail: string): void => {
    rules.push({ rule, path, detail });
  };
  const semCliente: SourceDocument[] = [];
  const clientes = documents.filter((d) => /^clientes\/[^/]+$/.test(d.path));
  const chats = documents.filter(
    (d) => /^chat\/[^/]+$/.test(d.path) && d.data.origem === ORIGEM_CONVERSA.whatsapp,
  );
  // Built once, in input order: a group's descendants are the union of its
  // conversas' buckets re-sorted by input index, so they keep the exact global
  // order a per-group filter over `documents` produced (finding #38).
  const descendantsByChat = new Map<string, number[]>();
  documents.forEach((d, index) => {
    const chatId = chatIdOfDescendant(d.path);
    if (chatId === null) return;
    const bucket = descendantsByChat.get(chatId);
    if (bucket) bucket.push(index);
    else descendantsByChat.set(chatId, [index]);
  });
  const descendantsOf = (chat: SourceDocument): SourceDocument[] =>
    (descendantsByChat.get(chat.path.split('/')[1]!) ?? []).map((index) => documents[index]!);
  let claimsByUsuario: Map<string, SourceDocument[]> | null = null;
  const claimantsOf = (usuarioId: string): SourceDocument[] => {
    if (!claimsByUsuario) {
      claimsByUsuario = new Map();
      for (const c of clientes) {
        const id = refId(c.data.userCliente, ['usuarios', 'user']);
        if (id === null) continue;
        const list = claimsByUsuario.get(id);
        if (list) list.push(c);
        else claimsByUsuario.set(id, [c]);
      }
    }
    return claimsByUsuario.get(usuarioId) ?? [];
  };
  for (const [clienteId, choice] of Object.entries(decisions.telefones ?? {})) {
    const path = `clientes/${clienteId}`;
    const before = existing.get(path);
    if (!before)
      throw new WhatsappMigrationError(`Decisão de telefone para cliente inexistente: ${path}`);
    const after = { ...before };
    if (choice.principal !== undefined) {
      const principal = normalizeTelefoneInternacional(choice.principal);
      if (!principal) throw new WhatsappMigrationError(`Telefone principal inválido: ${path}`);
      after.telefone = principal;
    }
    if (choice.historicos) {
      const previous = Array.isArray(before.telefonesAdicionais) ? before.telefonesAdicionais : [];
      const historical = choice.historicos.map(normalizeTelefoneInternacional);
      if (historical.includes(null))
        throw new WhatsappMigrationError(`Telefone histórico inválido: ${path}`);
      after.telefonesAdicionais = [...new Set([...previous, ...historical])];
    }
    after.telefoneGerenciado = true;
    targets.set(path, after);
  }
  for (const conversa of chats) {
    const chatId = conversa.path.split('/')[1]!;
    const integration = refId(conversa.data.integracaoOuterRef, ['integracao']);
    if (integration == null || !existing.has(`integracao/${integration}`)) {
      conflicts.push({ path: conversa.path, reason: 'Integração ausente ou inválida' });
      continue;
    }
    const integrationType = integracaoTipoSchema.safeParse(
      existing.get(`integracao/${integration}`)?.tipo,
    );
    if (!integrationType.success || integrationType.data !== INTEGRACAO_TIPO.whatsapp) {
      conflicts.push({
        path: conversa.path,
        reason: 'Integração sem tipo WhatsApp comprovado; revisar a conta e sua referência',
      });
      continue;
    }
    const decision = decisions.clientes?.[chatId];
    let clienteId = decision?.clienteId ?? refId(conversa.data.clienteOuterRef, ['clientes']);
    if (decision?.novo) {
      clienteId = hash(JSON.stringify(['whatsapp-migration-cliente', decision.novo.decisionId]));
      const parsed = clienteSchema.safeParse(decision.novo.fields);
      if (!parsed.success) {
        conflicts.push({
          path: conversa.path,
          reason: 'Campos do novo cliente não satisfazem clienteSchema',
        });
        continue;
      }
      const targetPath = `clientes/${clienteId}`;
      if (targets.has(targetPath) && !equal(targets.get(targetPath), parsed.data)) {
        conflicts.push({ path: targetPath, reason: 'decisionId reutilizado com dados diferentes' });
      }
      targets.set(targetPath, parsed.data);
    }
    if (clienteId == null) {
      const usuarioId = refId(conversa.data.usarioOuterRef, ['usuarios', 'user']);
      const claims = usuarioId == null ? [] : claimantsOf(usuarioId);
      if (!claims.length) {
        semCliente.push(conversa);
        continue;
      }
      const chosen = pickClaimant(claims);
      clienteId = chosen.path.split('/')[1]!;
      if (claims.length > 1) applyRule(REGRA.clienteAmbiguo, conversa.path, chosen.path);
    }
    if (!existing.has(`clientes/${clienteId}`) && !targets.has(`clientes/${clienteId}`)) {
      conflicts.push({ path: conversa.path, reason: `Cliente inexistente: ${clienteId}` });
      continue;
    }
    const key = registryId(integration, clienteId);
    const group = groups.get(key) ?? { integracaoId: integration, clienteId, conversas: [] };
    group.conversas.push(conversa);
    groups.set(key, group);
  }

  retireWithoutCliente(
    semCliente,
    documents,
    descendantsOf,
    options.maxSemCliente,
    { conflicts, pending },
    del,
    applyRule,
  );

  for (const [key, group] of groups) {
    const clientePath = `clientes/${group.clienteId}`;
    targets.set(clientePath, {
      ...(targets.get(clientePath) ?? existing.get(clientePath)!),
      telefoneGerenciado: true,
    });
    group.conversas.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const canonical = group.conversas[0]!;
    const canonicalId = canonical.path.split('/')[1]!;
    const stateSourceId = decisions.estado?.[canonicalId];
    const statesDiverge = group.conversas.some((c) =>
      OPERATOR_FIELDS.some((f) => !equal(c.data[f], canonical.data[f])),
    );
    const newestState = !stateSourceId && statesDiverge ? newestConversa(group.conversas) : null;
    const stateSource =
      newestState ?? group.conversas.find((c) => c.path === `chat/${stateSourceId}`) ?? canonical;
    if (stateSourceId && stateSource.path !== `chat/${stateSourceId}`) {
      conflicts.push({ path: canonical.path, reason: 'Origem do estado não pertence ao grupo' });
    }
    if (newestState) applyRule(REGRA.estado, canonical.path, newestState.path);
    else if (!stateSourceId && statesDiverge) {
      conflicts.push({
        path: canonical.path,
        reason: 'Estados operacionais divergentes; selecionar estado[canonicalId]',
      });
    }
    const destinationSourceId = decisions.destino?.[canonicalId];
    const phoneSet = new Set(group.conversas.map((c) => phoneFromConversa(c.data)));
    const destinationSource =
      group.conversas.find((c) => c.path === `chat/${destinationSourceId}`) ?? canonical;
    if (
      (phoneSet.size > 1 && !destinationSourceId) ||
      (destinationSourceId && destinationSource.path !== `chat/${destinationSourceId}`)
    ) {
      conflicts.push({
        path: canonical.path,
        reason: 'Selecionar explicitamente destino[canonicalId] para números diferentes',
      });
    }
    const phone = phoneFromConversa(destinationSource.data);
    if (phone == null)
      conflicts.push({
        path: canonical.path,
        reason: 'Destino telefônico inválido; não adivinhar BSUID a partir de sender_id',
      });
    const root = { ...canonical.data };
    const autoReplyDiverges = new Set<AutoReplyField>();
    for (const c of group.conversas) {
      paths[c.path] = canonical.path;
      if (c.path !== canonical.path) del.add(c.path);
      for (const [field, value] of Object.entries(c.data)) {
        if (IDENTITY_FIELDS.has(field)) continue;
        if (root[field] === undefined) root[field] = value;
        else if (equal(root[field], value)) continue;
        else if (isAutoReplyField(field) && latestAutoReply(group.conversas, field) !== undefined)
          autoReplyDiverges.add(field);
        else conflicts.push({ path: canonical.path, reason: `Campo não combinável: ${field}` });
      }
    }
    for (const field of autoReplyDiverges) {
      root[field] = latestAutoReply(group.conversas, field);
      applyRule(AUTO_REPLY_FIELDS[field], canonical.path, canonical.path);
    }
    for (const f of OPERATOR_FIELDS) {
      if (stateSource.data[f] !== undefined) root[f] = stateSource.data[f];
      else delete root[f];
    }
    for (const f of [
      'sender_id',
      'externalLink',
      'id',
      'ultimaModificacaoIntegracao',
      'prazo_resposta',
    ]) {
      if (destinationSource.data[f] !== undefined) root[f] = destinationSource.data[f];
      else delete root[f];
    }
    for (const f of ['data_cadastro', 'ultima_modificacao']) {
      const values = group.conversas
        .map((c) => ms(c.data[f]))
        .filter((v): v is number => v !== null);
      if (values.length) root[f] = f === 'data_cadastro' ? minOf(values) : maxOf(values);
    }
    root.clienteOuterRef = `documents/clientes/${group.clienteId}`;
    root.integracaoOuterRef = `documents/integracao/${group.integracaoId}`;

    const groupDocuments = group.conversas
      .flatMap((c) => descendantsByChat.get(c.path.split('/')[1]!) ?? [])
      .sort((a, b) => a - b)
      .map((index) => documents[index]!);
    const messages = groupDocuments.filter((d) => /^chat\/[^/]+\/mensagem\/[^/]+$/.test(d.path));
    const messageSet = new Set(messages);
    const used = new Map<string, SourceDocument>();
    const copiesByTarget = new Map<string, SourceDocument[]>();
    for (const message of messages.sort((a, b) => a.path.localeCompare(b.path, 'en'))) {
      const mid = text(message.data.mid);
      const oldId = message.path.split('/')[3]!;
      let newId = mid ? providerMessageId(group.integracaoId, mid) : oldId;
      let destination = `${canonical.path}/mensagem/${newId}`;
      if (!mid && used.has(destination)) {
        newId = `migrado_${hash(message.path)}`;
        destination = `${canonical.path}/mensagem/${newId}`;
      }
      const prior = used.get(destination);
      if (prior && text(prior.data.mid) !== mid) {
        conflicts.push({ path: destination, reason: 'Colisão de ID entre mensagens distintas' });
      }
      paths[message.path] = destination;
      if (message.path !== destination) del.add(message.path);
      used.set(destination, message);
      const data = { ...message.data };
      const ownerPath = message.path.split('/').slice(0, 2).join('/');
      const ownerPhone = phoneFromConversa(existing.get(ownerPath)!);
      if (ownerPhone && data.whatsappDestino == null)
        data.whatsappDestino = {
          tipo: 'telefone',
          valor: ownerPhone,
          identidadeId: phoneIdentityId(group.integracaoId, ownerPhone),
          revision: 1,
          ultimaMensagemEm: null,
        };
      if (data.estadoEnvio === ESTADO_ENVIO.recebido) {
        data.clienteMensagemOuterRef = `documents/clientes/${group.clienteId}`;
        const snapshot = data.whatsappDestino;
        const snapshotIdentity =
          snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
            ? text((snapshot as Raw).identidadeId)
            : null;
        data.whatsappIdentidadeId =
          text(data.whatsappIdentidadeId) ??
          snapshotIdentity ??
          (ownerPhone ? phoneIdentityId(group.integracaoId, ownerPhone) : null);
      } else {
        data.whatsappIdentidadeId = null;
      }
      // A historical pending send must never go out when the consumers resume.
      if (
        !mid &&
        (data.estadoEnvio === ESTADO_ENVIO.salva || data.estadoEnvio === ESTADO_ENVIO.enviando) &&
        data.tipo !== 'e' &&
        data.tipo !== '!'
      ) {
        // `erro` is terminal: `sendOutbound` and the stale sweep only ever claim
        // `salva`/`enviando`, and a status callback needs a `mid`.
        data.estadoEnvio = ESTADO_ENVIO.erro;
        data.error = text(data.error) ?? 'Mensagem antiga que nunca foi enviada (migração).';
        applyRule(REGRA.envioPendente, destination, message.path);
      }
      if (mid) {
        const copies = copiesByTarget.get(destination);
        if (copies) copies.push({ path: message.path, data });
        else copiesByTarget.set(destination, [{ path: message.path, data }]);
      } else targets.set(destination, data);
      if (mid)
        targets.set(`whatsappMensagens/${providerMessageId(group.integracaoId, mid)}`, {
          integracaoId: group.integracaoId,
          conversaId: canonicalId,
          mensagemId: newId,
        });
    }
    for (const [destination, copies] of copiesByTarget) {
      const verdict = copies.length > 1 ? resolveCopies(copies) : null;
      if (verdict?.kind === 'conflict')
        conflicts.push({ path: destination, reason: verdict.reason });
      if (verdict?.kind === 'resolved') applyRule(verdict.rule, destination, verdict.detail);
      const agreed = verdict?.kind === 'resolved' ? verdict.copies : copies.map((c) => c.data);
      targets.set(
        destination,
        verdict?.kind === 'conflict'
          ? agreed[0]!
          : agreed.reduce((a, b) => mergeMessage(a, b, destination, conflicts)),
      );
    }
    const ids: string[] = [];
    const idMap: Raw = {};
    for (const c of group.conversas) {
      const remapId = (id: string): string =>
        paths[`${c.path}/mensagem/${id}`]?.split('/')[3] ?? id;
      if (Array.isArray(c.data.mensagensId))
        for (const id of c.data.mensagensId) {
          if (typeof id !== 'string')
            conflicts.push({
              path: canonical.path,
              reason: 'mensagensId contém valor não textual',
            });
          else ids.push(remapId(id));
        }
      if (
        c.data.mensagensIdMap !== null &&
        typeof c.data.mensagensIdMap === 'object' &&
        !Array.isArray(c.data.mensagensIdMap)
      ) {
        for (const [id, value] of Object.entries(c.data.mensagensIdMap)) {
          const mapped = remapId(id);
          if (mapped in idMap && !equal(idMap[mapped], value))
            conflicts.push({
              path: canonical.path,
              reason: `mensagensIdMap divergente: ${mapped}`,
            });
          else idMap[mapped] = value;
        }
      }
    }
    if (ids.length) root.mensagensId = [...new Set(ids)];
    if (Object.keys(idMap).length) root.mensagensIdMap = idMap;
    // Copy arbitrary descendants, including subcollections beneath mensagem.
    for (const doc of groupDocuments.filter((d) => !messageSet.has(d))) {
      const ancestor = nearestMappedAncestor(doc.path, paths);
      const dest = `${paths[ancestor]}${doc.path.slice(ancestor.length)}`;
      paths[doc.path] = dest;
      if (doc.path !== dest) del.add(doc.path);
      const previous = targets.get(dest);
      if (previous && !equal(previous, doc.data))
        conflicts.push({
          path: dest,
          reason: 'Subcoleção desconhecida com documentos divergentes',
        });
      else targets.set(dest, doc.data);
    }
    // Seed every phone identity. Historical extra numbers must not resolve automatically.
    for (const c of group.conversas) {
      const cPhone = phoneFromConversa(c.data);
      if (!cPhone) {
        conflicts.push({ path: c.path, reason: 'Telefone legado inválido' });
        continue;
      }
      const identityId = phoneIdentityId(group.integracaoId, cPhone);
      const identityPath = `whatsappIdentidades/${identityId}`;
      const identityDecision = decisions.identidades?.[identityId];
      const manuallyConfirmed =
        Boolean(decisions.clientes?.[c.path.split('/')[1]!] || identityDecision) ||
        existing.get(identityPath)?.confirmadaManualmente === true ||
        targets.get(identityPath)?.confirmadaManualmente === true;
      const cliente =
        targets.get(`clientes/${group.clienteId}`) ?? existing.get(`clientes/${group.clienteId}`)!;
      const clientePhone = text(cliente.telefone);
      const identity = {
        escopo: group.integracaoId,
        tipo: 'telefone',
        valor: cPhone,
        clienteId: group.clienteId,
        confirmadaManualmente: manuallyConfirmed,
        ativa: identityDecision?.ativa ?? true,
        sucessoraId: identityDecision?.sucessoraId ?? null,
        ultimaTransicaoEm: null,
        telefoneClienteNoVinculo: clientePhone
          ? normalizeTelefoneInternacional(clientePhone)
          : null,
      };
      if (cPhone === phone && !identity.ativa)
        conflicts.push({
          path: canonical.path,
          reason: 'Destino escolhido aponta para identidade aposentada',
        });
      const previous = targets.get(identityPath);
      if (previous && !equal(previous.clienteId, identity.clienteId)) {
        conflicts.push({
          path: identityPath,
          reason: 'Telefone reivindicado por clientes diferentes',
        });
      } else targets.set(identityPath, identity);
    }
    if (phone) {
      const endpointMessages = messages.filter((d) => {
        const snapshot = d.data.whatsappDestino;
        const messagePhone =
          snapshot && typeof snapshot === 'object'
            ? text((snapshot as Raw).valor)
            : phoneFromConversa(existing.get(d.path.split('/').slice(0, 2).join('/'))!);
        return messagePhone === phone && d.data.estadoEnvio === ESTADO_ENVIO.recebido;
      });
      const identifiedTimes = endpointMessages
        .map((d) => ms(d.data.timestamp))
        .filter((v): v is number => v !== null);
      const incomingTimes = endpointMessages
        .filter((d) => d.data.tipo !== TIPO_MENSAGEM.evento && d.data.tipo !== TIPO_MENSAGEM.erro)
        .map((d) => ms(d.data.timestamp))
        .filter((v): v is number => v !== null);
      const previousDestination = root.whatsappDestino;
      const previousIdentityClock =
        previousDestination &&
        typeof previousDestination === 'object' &&
        (previousDestination as Raw).valor === phone
          ? ms((previousDestination as Raw).ultimaIdentificacaoEm)
          : null;
      if (previousIdentityClock != null) identifiedTimes.push(previousIdentityClock);
      const revision =
        previousDestination &&
        typeof previousDestination === 'object' &&
        (previousDestination as Raw).valor === phone
          ? (previousDestination as Raw).revision
          : 1;
      root.whatsappDestino = {
        tipo: 'telefone',
        valor: phone,
        identidadeId: phoneIdentityId(group.integracaoId, phone),
        revision,
        ultimaMensagemEm: incomingTimes.length ? maxOf(incomingTimes) : null,
        ultimaIdentificacaoEm: identifiedTimes.length ? maxOf(identifiedTimes) : null,
      };
      root.prazo_resposta = incomingTimes.length ? maxOf(incomingTimes) + 86400000 : null;
    }
    targets.set(canonical.path, root);
    targets.set(`whatsappConversas/${key}`, {
      integracaoId: group.integracaoId,
      clienteId: group.clienteId,
      conversaId: canonicalId,
    });
    const messagesByChat = new Map<string, SourceDocument[]>();
    for (const m of messages) {
      const chatId = m.path.split('/')[1]!;
      const list = messagesByChat.get(chatId);
      if (list) list.push(m);
      else messagesByChat.set(chatId, [m]);
    }
    for (const c of group.conversas) {
      const oldChatId = c.path.split('/')[1]!;
      const movedMessages = (messagesByChat.get(oldChatId) ?? []).filter(
        (m) => paths[m.path] !== m.path,
      );
      if (c.path !== canonical.path || movedMessages.length) {
        targets.set(`whatsappConversaAliases/${oldChatId}`, {
          conversaId: canonicalId,
          integracaoId: group.integracaoId,
          clienteId: group.clienteId,
        });
        for (const message of movedMessages)
          targets.set(
            `whatsappConversaAliases/${oldChatId}/mensagens/${message.path.split('/')[3]!}`,
            {
              conversaId: canonicalId,
              mensagemId: paths[message.path]!.split('/')[3]!,
            },
          );
      }
    }
  }

  // Rewrite refs also in unaffected channels' chat docs, never inspect credentials.
  for (const doc of documents.filter((d) => d.path.startsWith('chat/') && !del.has(d.path))) {
    if (!targets.has(doc.path)) {
      const data = rewriteReferences(doc.data, paths) as Raw;
      if (!equal(data, doc.data)) targets.set(doc.path, data);
    }
  }
  for (const [path, data] of targets) targets.set(path, rewriteReferences(data, paths) as Raw);
  // Explicit whole-document conflict decisions never alter the chosen routing keys.
  for (const [path, data] of Object.entries(decisions.documentos ?? {})) {
    if (!targets.has(path))
      throw new WhatsappMigrationError(`Override sem documento planejado: ${path}`);
    const protectedKeys = [
      'clienteId',
      'integracaoId',
      'conversaId',
      'clienteOuterRef',
      'integracaoOuterRef',
      'mid',
      'whatsappDestino',
      'whatsappIdentidadeId',
      'confirmadaManualmente',
      'sender_id',
    ];
    if (protectedKeys.some((f) => !equal(data[f], targets.get(path)![f]))) {
      throw new WhatsappMigrationError(`Override altera identidade protegida: ${path}`);
    }
    targets.set(path, data);
    for (let i = conflicts.length - 1; i >= 0; i--)
      if (conflicts[i]!.path === path) conflicts.splice(i, 1);
    // The reviewed document won: no rule decided its content.
    rules = rules.filter((r) => r.path !== path || !CONTENT_RULES.has(r.rule));
  }
  const writes = [...targets.entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'en'))
    .flatMap(([path, after]) => {
      const before = existing.get(path) ?? null;
      if (before && equal(before, after)) return [];
      // Registry ownership is not something a migration may silently replace.
      if (before && path.startsWith('whatsapp') && !equal(before, after)) {
        conflicts.push({ path, reason: 'Registro WhatsApp já existe com valor diferente' });
      }
      return [{ path, before: before ? fingerprint(before) : null, after }];
    });
  // A target path can also be a source path after a rename collision. Never delete it.
  for (const path of targets.keys()) del.delete(path);
  return {
    version: PLAN_VERSION,
    projectId,
    sources: documents.map((d) => ({ path: d.path, fingerprint: fingerprint(d.data) })),
    writes,
    deletes: [...del].sort(),
    conflicts,
    pending,
    paths,
    rules,
  };
}
