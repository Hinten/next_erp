/**
 * The readable text of an inbound WhatsApp message: what the operator sees in the
 * chat bubble and in the pending-contact queue.
 *
 * Only `text`, `system`, media and reactions used to reach the mensagem (legacy
 * parity: `messages.dart` read `text.body` alone). Every other kind was saved with
 * no content at all, acked as `done`, and drawn as an EMPTY bubble. The webhook
 * body is not kept on success, so nobody could tell afterwards what the customer
 * had sent, or even that something was missing.
 *
 * So the rule here is: a customer message is never silent. A kind that carries
 * text gives that text; any other kind gives a notice that says so.
 *
 * ⚠️ Every sub-object is read through tolerant accessors, never a tightened wire
 * schema. A required field on `interactiveSchema` or `locationSchema` would fail
 * the whole message element for one shape Meta changed (see "Wire tolerance" in
 * `apps/whatsapp/CLAUDE.md`).
 */
import type { IncomingMessage } from '@delfrance/integrations-whatsapp-cloud-api';

function campo(valor: unknown, chave: string): unknown {
  return typeof valor === 'object' && valor !== null
    ? (valor as Record<string, unknown>)[chave]
    : undefined;
}

/** `valor[chave]` as trimmed text; null when it is absent or blank. */
function texto(valor: unknown, chave: string): string | null {
  const v = campo(valor, chave);
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

/** A coordinate, sent as a number (or, defensively, as numeric text). */
function coordenada(valor: unknown, chave: string): string | null {
  const v = campo(valor, chave);
  return typeof v === 'number' && Number.isFinite(v) ? String(v) : texto(valor, chave);
}

function lista(valor: unknown): unknown[] {
  return Array.isArray(valor) ? valor : [];
}

function juntar(partes: readonly (string | null)[], separador: string): string | null {
  return partes.filter((parte) => parte != null).join(separador) || null;
}

/** The option the customer picked (reply button, list row) or the product they asked about. */
function textoInterativo(message: IncomingMessage): string | null {
  const botao = campo(message.interactive, 'button_reply');
  const item = campo(message.interactive, 'list_reply');
  return (
    texto(botao, 'title') ??
    juntar([texto(item, 'title'), texto(item, 'description')], '\n') ??
    texto(campo(message.interactive, 'product'), 'title')
  );
}

function textoLocalizacao(message: IncomingMessage): string | null {
  const { location } = message;
  const latitude = coordenada(location, 'latitude');
  const longitude = coordenada(location, 'longitude');
  const partes = juntar(
    [
      texto(location, 'name'),
      texto(location, 'address'),
      latitude != null && longitude != null ? `${latitude}, ${longitude}` : null,
    ],
    '\n',
  );
  return partes == null ? null : `Localização:\n${partes}`;
}

function textoContatos(message: IncomingMessage): string | null {
  // Not modelled in `incomingMessageSchema`, whose `.passthrough()` keeps it.
  const linhas = lista(campo(message, 'contacts'))
    .map((contato) =>
      juntar(
        [
          texto(campo(contato, 'name'), 'formatted_name'),
          ...lista(campo(contato, 'phones')).map((telefone) => texto(telefone, 'phone')),
        ],
        ' · ',
      ),
    )
    .filter((linha) => linha != null);
  return linhas.length === 0 ? null : `Contato compartilhado:\n${linhas.join('\n')}`;
}

function textoPedidoCatalogo(message: IncomingMessage): string | null {
  const itens = lista(campo(message.order, 'product_items')).map((item) => {
    const codigo = texto(item, 'product_retailer_id');
    const quantidade = coordenada(item, 'quantity');
    return codigo == null ? null : `${quantidade ?? '1'}x ${codigo}`;
  });
  const partes = juntar([texto(message.order, 'text'), ...itens], '\n');
  return partes == null ? null : `Pedido pelo catálogo:\n${partes}`;
}

/** Media and reactions have their own place in the bubble; they need no text. */
function temConteudoProprio(message: IncomingMessage): boolean {
  return Boolean(
    message.image ??
    message.video ??
    message.audio ??
    message.document ??
    message.sticker ??
    message.reaction,
  );
}

/**
 * Several photos sent together. Meta does not support the grouping, so it sends one
 * `unsupported` / `album` marker AND each photo as its own message. Nothing is
 * missing: the notice for unreadable kinds would tell the operator to ask for
 * photos that are already in the conversa.
 */
const TIPO_ALBUM = 'album';
const TEXTO_ALBUM =
  '[O cliente enviou um álbum. Cada foto ou vídeo chega aqui em uma mensagem separada. Se faltar algum, peça só o que faltou.]';

/**
 * The `conteudo` to store for an inbound message. Null only when the message shows
 * itself another way (media, a reaction) or is a provider event without a text.
 */
export function conteudoDaMensagem(message: IncomingMessage): string | null {
  const direto = message.text?.body ?? message.system?.body;
  if (direto != null) return direto;
  if (message.type === 'system' || temConteudoProprio(message)) return null;

  const legivel =
    texto(message.button, 'text') ??
    textoInterativo(message) ??
    textoLocalizacao(message) ??
    textoContatos(message) ??
    textoPedidoCatalogo(message);
  if (legivel != null) return legivel;

  // Meta names the real kind in `unsupported.type` (`poll_creation`, `edit`, even
  // `image` for some WhatsApp Web clients); else the message's own type.
  const tipo = texto(campo(message, 'unsupported'), 'type') ?? message.type;
  if (tipo === TIPO_ALBUM) return TEXTO_ALBUM;

  // Meta's type token and error codes, never message content.
  console.warn('[whatsapp] mensagem sem conteúdo legível', {
    mid: message.id,
    type: message.type,
    tipo,
    codigos: (message.errors ?? []).map((erro) => erro.code),
  });
  return `[O cliente enviou uma mensagem que o WhatsApp não entrega ao ERP (tipo: ${tipo}). Peça para enviar de outra forma.]`;
}
