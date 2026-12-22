import { expect, type Page } from '@playwright/test';
import { z } from 'zod';
import {
  accessAcceptedSchema,
  type ACCESS_CALLABLE,
  type ComandarAcessoRequest,
  type CriarUsuarioAcessoRequest,
} from '@delfrance/schemas';
import {
  completeAccessTestOperation,
  waitForAccessTestTurn,
  type AccessTestActor,
} from '@delfrance/test-fixtures';

/**
 * One of the two callables that ACCEPT an access operation (`lerAcesso` only
 * observes one), with fields the UI must have sent in its `data`. The HTTP API
 * spelled the command in its path and method (`PATCH /cargos/<id>`); a callable
 * spells it in the body, so `data` is what still pins WHICH command a button
 * issued. Typed against the shared request schemas, so a misspelt key does not
 * compile.
 */
export type AccessSubmission =
  | { callable: typeof ACCESS_CALLABLE.comandar; data: Partial<ComandarAcessoRequest> }
  | { callable: typeof ACCESS_CALLABLE.criarUsuario; data: Partial<CriarUsuarioAcessoRequest> };

// The callable wire protocol: `{ data }` in, `{ result }` or `{ error }` out.
const sentSchema = z.object({ data: z.record(z.string(), z.unknown()) });
const acceptedSchema = z.object({ result: accessAcceptedSchema });
// `details` exists only on what `accessCall` maps; a framework refusal carries
// none and is reported verbatim below, never retried.
const busySchema = z.object({
  error: z.object({ details: z.object({ code: z.literal('ACCESS_BUSY') }) }),
});

/** Observe the real callable receipt before waiting for completion. This reports
 * authorization errors immediately instead of hiding them behind a 120s timeout. */
export async function submitAccessOperation(
  page: Page,
  actor: AccessTestActor,
  button: string | RegExp,
  expected: AccessSubmission,
) {
  for (let attempt = 0; attempt < 5; attempt++) {
    // POST only: the cross-origin call to the Functions emulator is preceded by
    // a CORS `OPTIONS` preflight to the same URL, which carries no receipt.
    const responsePromise = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        new URL(r.url()).pathname.endsWith(`/${expected.callable}`),
    );
    await page.getByRole('button', { name: button }).click();
    const response = await responsePromise;
    const sent = sentSchema.parse(response.request().postDataJSON());
    expect(sent.data, `${expected.callable} was called with another command`).toMatchObject(
      expected.data,
    );
    const body: unknown = await response.json();
    if (busySchema.safeParse(body).success) {
      await waitForAccessTestTurn();
      continue;
    }
    expect(
      response.ok(),
      `${expected.callable} ${response.status()}: ${JSON.stringify(body)}`,
    ).toBe(true);
    const receipt = acceptedSchema.parse(body).result;
    await completeAccessTestOperation(actor, receipt.operationId);
    return receipt;
  }
  throw new Error('Access administration remained busy after five submissions.');
}
