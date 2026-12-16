import {
  formatTelefoneInternacional,
  normalizeTelefoneInternacional,
  telefoneCanonicoWhatsapp,
} from '@delfrance/core/phone';
import {
  ORIGEM_CONVERSA,
  buildClienteBuscaPatch,
  nomePlaceholder,
  normalizeNome,
  sanitizeTelefone,
} from '@delfrance/schemas';

/**
 * Lucas, 2026-12-15: "many clientes have a one-character name; replace it with
 * the phone number". The live WhatsApp resolver now applies that rule to every
 * NEW message (`nomeAtualizado` in `apps/whatsapp/lib/whatsapp/contatos.ts`); this
 * pass applies the SAME rule ({@link nomePlaceholder}) once to the names already
 * stored, which would otherwise wait for the contact's next message.
 *
 * Phone-shaped names are left alone: they already show a phone, and reformatting
 * them is churn. The category of every change is logged so the dry run says how
 * many rows each kind is.
 */
export type CategoriaNome = 'vazio' | 'anonimo' | 'um-caractere';

export const CLIENTE_FIELDS = ['nome', 'telefone'] as const;
export const CONVERSA_FIELDS = ['nome', 'origem', 'whatsappDestino', 'clienteOuterRef'] as const;

/** Why a stored name is replaced, or `null` when it is a real (or phone-shaped) name. */
export function categoriaNome(nome: unknown): CategoriaNome | null {
  if (!nomePlaceholder(nome)) return null;
  const normalizado = normalizeNome(nome);
  if (normalizado == null) return 'vazio';
  // Phone-shaped = only phone characters, with at least 8 digits: `.`, `-` or `7`
  // alone is one character.
  if (/^[+\d\s().-]+$/.test(normalizado) && normalizado.replace(/\D/g, '').length >= 8) return null;
  const minusculo = normalizado.toLowerCase();
  return minusculo === 'anônimo' || minusculo === 'anonimo' ? 'anonimo' : 'um-caractere';
}

/**
 * The cadastro phone a placeholder name becomes, in the resolver's canonical form.
 *
 * ⚠️ A CADASTRO phone, read the cadastro's way: a legacy row stores the local
 * 10/11-digit shape (`11987654321`), which `sanitizeTelefone` reads as Brazilian —
 * as `formatTelefone` masks it on screen and `findOrCreateCliente` names a new
 * cliente. The provider normalizer would take its DDD for a country code and
 * write `+11987654321`, a name no later run revisits (it is phone-shaped).
 */
function telefoneCadastroParaNome(telefone: unknown): string | null {
  const digits = sanitizeTelefone(telefone);
  return digits ? telefoneCanonicoWhatsapp(digits) : null;
}

/** A conversa's `whatsappDestino` phone: Meta's wa_id, always international. */
function telefoneDestinoParaNome(telefone: unknown): string | null {
  if (typeof telefone !== 'string') return null;
  const digits = normalizeTelefoneInternacional(telefone);
  return digits ? telefoneCanonicoWhatsapp(digits) : null;
}

export interface PlanoNome {
  categoria: CategoriaNome;
  antes: unknown;
  patch: Record<string, unknown>;
}

/**
 * The patch for a cliente: its formatted main phone as `nome`, together with the
 * search fields derived from it. `null` = nothing to do (a real name, or no
 * usable phone to show instead).
 */
export function planNomeCliente(data: Readonly<Record<string, unknown>>): PlanoNome | null {
  const categoria = categoriaNome(data.nome);
  if (categoria == null) return null;
  const telefone = telefoneCadastroParaNome(data.telefone);
  if (!telefone) return null;
  const nome = formatTelefoneInternacional(telefone);
  if (nome === data.nome) return null;
  return {
    categoria,
    antes: data.nome ?? null,
    patch: { nome, ...buildClienteBuscaPatch({ nome }) },
  };
}

/**
 * The patch for a WhatsApp conversa: the linked cliente's real name if it has
 * one, else the conversa's own phone — the order the live resolver uses.
 * `clienteNome` is the cliente's name as read (a placeholder there falls through
 * to the phone, so the result does not depend on which pass ran first).
 */
export function planNomeConversa(
  data: Readonly<Record<string, unknown>>,
  clienteNome: unknown,
): PlanoNome | null {
  if (data.origem !== ORIGEM_CONVERSA.whatsapp) return null;
  const categoria = categoriaNome(data.nome);
  if (categoria == null) return null;
  const destino = data.whatsappDestino as { tipo?: unknown; valor?: unknown } | null | undefined;
  const telefone = destino?.tipo === 'telefone' ? telefoneDestinoParaNome(destino.valor) : null;
  const real = normalizeNome(clienteNome);
  const nome =
    real != null && !nomePlaceholder(real)
      ? real
      : telefone
        ? formatTelefoneInternacional(telefone)
        : null;
  if (nome == null || nome === data.nome) return null;
  return { categoria, antes: data.nome ?? null, patch: { nome } };
}
