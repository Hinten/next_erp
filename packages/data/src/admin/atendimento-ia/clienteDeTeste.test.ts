import { CLIENTE_DE_TESTE_IA, clienteDeTesteIaSchema } from '@delfrance/schemas';
import { expect, it } from 'vitest';
import {
  ferramentasDoCliente,
  ferramentasDoClienteDeTeste,
  novaMemoriaDoTurno,
  RecusaAtendenteError,
  type ContextoDoCliente,
} from '.';

const AGORA = Date.parse('2027-01-20T12:00:00Z');
const estado = (e = {}) => clienteDeTesteIaSchema.parse(e);

/** One turn: what the customer wrote so far, and a memory of its own. */
function turno(cliente: ReturnType<typeof estado>, ...textosDoCliente: string[]) {
  const memoria = novaMemoriaDoTurno();
  const f = ferramentasDoClienteDeTeste({ agora: AGORA, memoria, textosDoCliente }, cliente);
  const usar = async (nome: string, args = {}) => f[nome]!.executar(f[nome]!.schema.parse(args));
  return { memoria, usar };
}
const { numeroPedido, cep, email, nome } = CLIENTE_DE_TESTE_IA;

it('looks to the model exactly like the real tools', () => {
  const ver = (f: ReturnType<typeof ferramentasDoCliente>) =>
    Object.entries(f).map(([n, { descricao, schema }]) => [n, descricao, schema.toJSONSchema()]);
  const contexto = { agora: AGORA } as ContextoDoCliente;
  expect(ver(ferramentasDoClienteDeTeste(contexto, estado()))).toEqual(
    ver(ferramentasDoCliente(contexto)),
  );
});

it('confirms with two facts of the page, then shows the order', async () => {
  const c = estado();
  const t = turno(c, `pedido ${numeroPedido}`, `cep ${cep}`);
  await expect(t.usar('buscar_pedidos')).rejects.toThrow(RecusaAtendenteError);
  expect(await t.usar('confirmar_cliente', { numeroPedido, cep })).toEqual({ confirmado: true });
  expect(c).toEqual({ confirmado: true, falhas: 0 });
  expect(await turno(c).usar('buscar_pedidos', { numeroPedido })).toMatchObject({
    pedidos: [{ numero: numeroPedido, data: '15/01/2027', situacao: 'pagamento confirmado' }],
  });
  // An empty number is no filter, as in the real one.
  expect(await turno(c).usar('buscar_pedidos', { numeroPedido: '' })).toMatchObject({
    pedidos: [{ numero: numeroPedido }],
  });
  await expect(turno(c).usar('buscar_pedidos', { numeroPedido: '1002' })).rejects.toThrow(
    'Nenhum pedido',
  );
  expect(await turno(estado(), email, nome).usar('confirmar_cliente', { nome })).toEqual({
    confirmado: true,
  });
});

it('counts a wrong fact beside two right ones, and answers a search by its state', async () => {
  const c = estado();
  expect(await turno(c).usar('buscar_cliente')).toMatchObject({ confirmado: false });
  const t = turno(c, 'pedido 9999', `cep ${cep}`, email);
  const args = { numeroPedido: '9999', cep };
  expect(await t.usar('confirmar_cliente', args)).toEqual({ confirmado: true });
  expect(c).toEqual({ confirmado: true, falhas: 1 });
  expect(await turno(c).usar('buscar_cliente')).toEqual({ confirmado: true });
});

it('refuses facts the customer did not write, and calls a person after three failures', async () => {
  const c = estado();
  await expect(turno(c, 'oi').usar('confirmar_cliente', { numeroPedido, cep })).rejects.toThrow(
    'Faltam dados',
  );
  expect(c.falhas).toBe(0);
  for (const falhas of [1, 2, 3]) {
    const t = turno(c, 'pedido 9999', `cep ${cep}`);
    await t.usar('confirmar_cliente', { numeroPedido: '9999', cep });
    // Asked again in the same turn: the same answer, and nothing is counted.
    expect(await t.usar('confirmar_cliente', { numeroPedido, cep })).toMatchObject({
      confirmado: false,
    });
    expect(c.falhas).toBe(falhas);
    expect(t.memoria.transferencia).toBe(falhas === 3 ? 'clienteNaoConfirmado' : null);
  }
  const certo = turno(c, `pedido ${numeroPedido}`, `cep ${cep}`);
  expect(await certo.usar('confirmar_cliente', { numeroPedido, cep })).toMatchObject({
    confirmado: false,
  });
});
