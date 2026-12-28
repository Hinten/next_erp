import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { incomingMessageSchema } from '@delfrance/integrations-whatsapp-cloud-api';

import { conteudoDaMensagem } from './conteudo';

/** Through the real wire schema, so a field it strips would fail here too. */
function conteudo(over: Record<string, unknown>): string | null {
  return conteudoDaMensagem(
    incomingMessageSchema.parse({
      from: '5511999990000',
      id: 'wamid.X',
      timestamp: '1700000000',
      ...over,
    }),
  );
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
});

describe('conteudoDaMensagem — kinds that carry text', () => {
  it.each([
    ['text', { type: 'text', text: { body: ' oi\n' } }, ' oi\n'],
    [
      'system event',
      { type: 'system', system: { type: 'user_changed_number', body: 'Trocou de número' } },
      'Trocou de número',
    ],
    [
      'template quick reply',
      { type: 'button', button: { text: 'Quero sim', payload: 'P1' } },
      'Quero sim',
    ],
    [
      'reply button',
      {
        type: 'interactive',
        interactive: { type: 'button_reply', button_reply: { id: 'b1', title: 'Sim' } },
      },
      'Sim',
    ],
    [
      'list row',
      {
        type: 'interactive',
        interactive: {
          type: 'list_reply',
          list_reply: { id: 'l1', title: 'Entrega', description: 'Prazo e frete' },
        },
      },
      'Entrega\nPrazo e frete',
    ],
    [
      'product',
      {
        type: 'interactive',
        interactive: { type: 'product', product: { retailer_id: 'SKU-1', title: 'Vestido' } },
      },
      'Vestido',
    ],
    [
      'location',
      {
        type: 'location',
        location: { latitude: -10.5, longitude: 0, name: 'Loja Teste', address: 'Rua Um, 1' },
      },
      'Localização:\nLoja Teste\nRua Um, 1\n-10.5, 0',
    ],
    [
      'contact card',
      {
        type: 'contacts',
        contacts: [
          { name: { formatted_name: 'Contato Teste' }, phones: [{ phone: '+55 11 90000-0000' }] },
          { name: { formatted_name: 'Sem Telefone' } },
        ],
      },
      'Contato compartilhado:\nContato Teste · +55 11 90000-0000\nSem Telefone',
    ],
    [
      'catalog order',
      {
        type: 'order',
        order: {
          text: 'Pode ser?',
          product_items: [{ product_retailer_id: 'SKU-1', quantity: 2 }],
        },
      },
      'Pedido pelo catálogo:\nPode ser?\n2x SKU-1',
    ],
  ])('%s', (_kind, message, esperado) => {
    expect(conteudo(message)).toBe(esperado);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('conteudoDaMensagem — kinds that must NOT gain text', () => {
  it.each([
    ['image', { type: 'image', image: { id: 'm1', caption: 'foto' } }],
    ['video', { type: 'video', video: { id: 'm1' } }],
    ['audio', { type: 'audio', audio: { id: 'm1' } }],
    ['document', { type: 'document', document: { id: 'm1' } }],
    ['sticker', { type: 'sticker', sticker: { id: 'm1' } }],
    ['reaction', { type: 'reaction', reaction: { message_id: 'wamid.A', emoji: '👍' } }],
    ['removed reaction', { type: 'reaction', reaction: { message_id: 'wamid.A' } }],
    ['system event without a body', { type: 'system', system: { type: 'user_changed_user_id' } }],
  ])('%s → null, no warning', (_kind, message) => {
    expect(conteudo(message)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('conteudoDaMensagem — a customer message is never silent', () => {
  it('names the real kind Meta gives in `unsupported.type`, and logs no content', () => {
    const texto = conteudo({
      type: 'unsupported',
      unsupported: { type: 'poll_creation' },
      errors: [{ code: 131051, title: 'Message type unknown' }],
    });
    expect(texto).toContain('(tipo: poll_creation)');
    expect(warn).toHaveBeenCalledExactlyOnceWith('[whatsapp] mensagem sem conteúdo legível', {
      mid: 'wamid.X',
      type: 'unsupported',
      tipo: 'poll_creation',
      codigos: [131051],
    });
  });

  it('an album marker says the photos come separately, never asks for them again', () => {
    const texto = conteudo({
      type: 'unsupported',
      unsupported: { type: 'album' },
      errors: [{ code: 131051, title: 'Message type unknown' }],
    });
    expect(texto).toContain('álbum');
    expect(texto).toContain('mensagem separada');
    expect(texto).not.toContain('Peça para enviar de outra forma');
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    // A single photo Meta could not deliver IS missing, unlike an album's.
    ['one photo', { type: 'unsupported', unsupported: { type: 'image' } }, 'image'],
    [
      'a kind Meta cannot name',
      { type: 'unsupported', unsupported: { type: 'unknown' } },
      'unknown',
    ],
    ['a kind Meta adds later', { type: 'novidade' }, 'novidade'],
    [
      'an interactive shape we do not know',
      { type: 'interactive', interactive: {} },
      'interactive',
    ],
    ['a blank button', { type: 'button', button: { text: '  ', payload: 'P1' } }, 'button'],
    ['a location without any detail', { type: 'location', location: {} }, 'location'],
    ['an empty contact list', { type: 'contacts', contacts: [{}] }, 'contacts'],
    ['an order without items', { type: 'order', order: { product_items: [] } }, 'order'],
  ])('%s → the notice, with its type', (_kind, message, tipo) => {
    expect(conteudo(message)).toContain(`(tipo: ${tipo})`);
    expect(warn).toHaveBeenCalledOnce();
  });
});
