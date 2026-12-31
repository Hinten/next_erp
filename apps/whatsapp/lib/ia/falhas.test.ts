import { VertexApiError } from '@delfrance/ai/admin';
import { expect, it } from 'vitest';
import { ConfigIaRecusadaError, IaIndisponivelError } from './config';
import { falhaDoProvedor } from './falhas';

const vivo = new AbortController().signal;
const erro = (status: number) => new VertexApiError({ message: 'x', status });

it.each([400, 401, 403, 404])('%d comes back the same, so nobody waits for it', (status) => {
  expect(falhaDoProvedor(erro(status), vivo)).toBeInstanceOf(ConfigIaRecusadaError);
});
it.each([429, 500, 503])('%d may pass', (status) => {
  expect(falhaDoProvedor(erro(status), vivo)).toBeInstanceOf(IaIndisponivelError);
});
it('says when the access is what is missing', () => {
  expect(falhaDoProvedor(erro(403), vivo)?.message).toContain('negou o acesso');
});
it('knows a dropped connection from a bug of ours', () => {
  const queda = new TypeError('fetch failed', { cause: new Error('ECONNRESET') });
  expect(falhaDoProvedor(queda, vivo)).toBeInstanceOf(IaIndisponivelError);
  expect(falhaDoProvedor(new TypeError('x is undefined'), vivo)).toBeNull();
});
