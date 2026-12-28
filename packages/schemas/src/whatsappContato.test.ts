import { describe, expect, it } from 'vitest';
import {
  janelaWhatsappAberta,
  mesmoDestinoWhatsapp,
  whatsappDestinoSchema,
  whatsappVinculoDetalheSchema,
} from './whatsappContato';

it('closes the service window exactly 24 hours after the last inbound message', () => {
  expect(janelaWhatsappAberta(100, 86_400_099)).toBe(true);
  expect(janelaWhatsappAberta(100, 86_400_100)).toBe(false);
  expect(janelaWhatsappAberta(null, 100)).toBe(false);
});

describe('WhatsApp destination revision', () => {
  const base = whatsappDestinoSchema.parse({
    tipo: 'telefone',
    valor: '14155552671',
    identidadeId: 'a',
    revision: 1,
    ultimaMensagemEm: 100,
  });
  it('ignores a refreshed service window for the same approved recipient', () => {
    expect(mesmoDestinoWhatsapp(base, { ...base, ultimaMensagemEm: 200 })).toBe(true);
  });
  it.each([
    { valor: '5514155552671' },
    { identidadeId: 'b' },
    { revision: 2 },
    { tipo: 'bsuid' as const },
  ])('rejects a different recipient or revision: %j', (change) => {
    expect(mesmoDestinoWhatsapp(base, { ...base, ...change })).toBe(false);
  });
  it('does not treat a missing destination as authorization', () => {
    expect(mesmoDestinoWhatsapp(base, null)).toBe(false);
    expect(mesmoDestinoWhatsapp(null, base)).toBe(false);
  });
});

describe('pending contact detail: restricted-attachment marker', () => {
  const answer = (message: Record<string, unknown>) => ({
    pendencia: {
      id: 'p1',
      revision: 0,
      integracaoId: 'i1',
      integracaoNome: 'Loja',
      motivo: 'sem_cliente',
      ultimaMensagemEm: 10,
      quantidadeMensagens: 1,
      estado: 'aguardando',
    },
    candidates: [],
    messages: [{ id: 'm1', timestamp: 10, conteudo: null, anexoUrl: null, ...message }],
    nextCursor: null,
  });
  it('defaults an absent marker to false, so an answer from before the field still parses', () => {
    const parsed = whatsappVinculoDetalheSchema.parse(answer({ anexoTipo: 'image' }));
    expect(parsed.messages[0]?.anexoRestrito).toBe(false);
  });
  it('keeps an explicit marker and leaves the attachment kind in place', () => {
    const parsed = whatsappVinculoDetalheSchema.parse(
      answer({ anexoTipo: 'image', anexoRestrito: true }),
    );
    expect(parsed.messages[0]).toMatchObject({
      anexoTipo: 'image',
      anexoUrl: null,
      anexoRestrito: true,
    });
  });
  it.each(['true', 1])('does not coerce %j into a marker', (anexoRestrito) => {
    expect(
      whatsappVinculoDetalheSchema.safeParse(answer({ anexoTipo: 'image', anexoRestrito })).success,
    ).toBe(false);
  });
});
