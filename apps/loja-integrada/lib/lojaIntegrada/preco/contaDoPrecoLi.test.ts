/**
 * `contaDoPrecoLi.ts` (master plan step 13, PR 13-g): the two price routes' conta gate — each
 * verdict, their order, and the depósito asked for by "Atualizar preços" only. Against
 * `testing/fakeDb.ts`; invented ids.
 */
import { describe, expect, it, vi } from 'vitest';

import { type DocData, FakeDb, asDb } from '../testing/fakeDb';
import { seedContaComDeposito } from '../testing/reconcileEstoqueLi';
import { contaDoPrecoLi } from './contaDoPrecoLi';

const DEPOSITO = 'documents/depositos/dep-1';
const NORMAL = { tabelaNormalOuterRef: 'documents/listaDePrecos/tab-n' };

/** The verdict of a conta seeded with `over`, asked with and without the depósito. */
async function veredito(over: DocData | null, exigeDeposito: boolean, deposito: string | null) {
  const db = new FakeDb();
  if (over !== null) seedContaComDeposito(db, 'C1', deposito, over);
  const r = await contaDoPrecoLi(asDb(db), 'C1', { exigeDeposito });
  expect(db.leituras).toEqual(['integracao/C1']);
  expect(db.escritas).toEqual([]);
  return r;
}

describe('contaDoPrecoLi', () => {
  it.each([[true], [false]])(
    'an active conta with a normal tabela and a depósito ⇒ ok, ONE read (exigeDeposito %s)',
    async (exige) => {
      expect(await veredito(NORMAL, exige, DEPOSITO)).toMatchObject({
        tipo: 'ok',
        conta: { nome: 'Loja C1' },
      });
    },
  );

  it.each<[string, DocData | null, string]>([
    ['a missing conta', null, 'nao-encontrada'],
    ['another channel’s conta', { ...NORMAL, tipo: 99 }, 'nao-encontrada'],
    ['an inactive one', { ...NORMAL, ativo: false }, 'inativa'],
    ['one with no tabela', {}, 'sem-tabela-normal'],
    [
      'one with only a PROMOTIONAL tabela',
      { tabelaPromocionalOuterRef: 'documents/listaDePrecos/tab-p' },
      'sem-tabela-normal',
    ],
  ])('%s ⇒ its verdict, whatever the depósito rule', async (_caso, over, tipo) => {
    expect(await veredito(over, true, DEPOSITO)).toEqual({ tipo });
    expect(await veredito(over, false, DEPOSITO)).toEqual({ tipo });
  });

  it('only an explicit `ativo: false` is inactive: a null one is priced, as the send run reads it', async () => {
    // Off the schema: read raw, with a soft-read line on the console.
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect((await veredito({ ...NORMAL, ativo: null }, false, null)).tipo).toBe('ok');
    aviso.mockRestore();
  });

  it('no depósito: sem-deposito when asked for; ⚠️ NEAR-MISS: ok when not (a price send needs none)', async () => {
    expect(await veredito(NORMAL, true, null)).toEqual({ tipo: 'sem-deposito' });
    expect((await veredito(NORMAL, false, null)).tipo).toBe('ok');
  });

  it('the order: inactive before the tabela, the tabela before the depósito', async () => {
    expect(await veredito({ ativo: false }, true, null)).toEqual({ tipo: 'inativa' });
    expect(await veredito({}, true, null)).toEqual({ tipo: 'sem-tabela-normal' });
  });

  it('either stored form of the ref names the tabela; ⚠️ NEAR-MISS: a bare id, another collection and a reference object do not', async () => {
    // A ref off the schema is read raw, with a soft-read line on the console.
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const tipoDe = async (tabelaNormalOuterRef: unknown) =>
      (await veredito({ tabelaNormalOuterRef }, false, null)).tipo;
    expect(await tipoDe('documents/listaDePrecos/tab-n')).toBe('ok');
    expect(await tipoDe('listaDePrecos/tab-n')).toBe('ok');
    expect(await tipoDe('tab-n')).toBe('sem-tabela-normal');
    expect(await tipoDe('documents/depositos/tab-n')).toBe('sem-tabela-normal');
    expect(await tipoDe({ path: 'listaDePrecos/tab-n', id: 'tab-n' })).toBe('sem-tabela-normal');
    aviso.mockRestore();
  });
});
