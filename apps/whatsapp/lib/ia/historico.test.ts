import { expect, it } from 'vitest';
import { ESTADO_ENVIO, mensagemSchema, type Mensagem } from '@delfrance/schemas';
import { autorDaMensagem, textoDaMensagem } from './historico';

const m = (patch: Record<string, unknown>): Mensagem => mensagemSchema.parse(patch);
const cliente = { clienteMensagemOuterRef: 'documents/clientes/c1' };
const ref = 'documents/arquivos/a1';

it.each([
  ['the customer', cliente, 'cliente'],
  ['a person', { user_id: 'u1' }, 'loja'],
  // A read message of ours carries the state of a received one.
  [
    'a person whose message was read',
    { user_id: 'u1', estadoEnvio: ESTADO_ENVIO.recebido },
    'loja',
  ],
  ['a failed send', { user_id: 'u1', estadoEnvio: ESTADO_ENVIO.erro }, null],
  ['the automatic greeting', { conteudo: 'Olá' }, null],
  ['an event', { ...cliente, tipo: 'e' }, null],
  ['a reaction', { ...cliente, reaction: { emoji: '👍' } }, null],
])('the author of %s', (_, patch, autor) => {
  expect(autorDaMensagem(m(patch))).toBe(autor);
});

it.each([
  [{ conteudo: 'oi' }, 'oi'],
  [{ image: { image: ref, caption: 'essa' } }, '[foto]\nessa'],
  [{ image: { image: ref } }, '[foto]'],
  [{ audio: { audio: ref } }, '[áudio não transcrito]'],
  [{ audio: { audio: ref }, transcription: 'quero uma' }, 'quero uma'],
  [{ genericDocument: { genericDocument: ref, caption: 'nota.pdf' } }, '[arquivo]\nnota.pdf'],
  [{ conteudo: '  ' }, null],
])('the text of %j', (patch, texto) => {
  expect(textoDaMensagem(m(patch))).toBe(texto);
});
