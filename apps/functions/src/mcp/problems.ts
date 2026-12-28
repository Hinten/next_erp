import { z } from 'zod';
import { McpError } from './types';

/** Each invalid field with its message, so the agent can fix all of them in one go. */
export function zodMessage(err: z.ZodError) {
  return (
    'Confira os campos: ' +
    err.issues
      .slice(0, 20)
      .map((i) => (i.path.length ? i.path.join('.') + ': ' : '') + i.message)
      .join('; ')
  );
}

/**
 * Collects the operator-facing failures of independent steps, so one refusal
 * names everything there is to fix instead of only the first problem. Anything
 * else (a Firestore abort, a bug) is rethrown at once. A step that needs a
 * failed step's result must be skipped by the caller.
 */
export class Problems {
  private readonly found = new Set<string>();

  add(message: string) {
    this.found.add(message);
  }
  async run<T>(step: () => T | Promise<T>, prefix = ''): Promise<T | undefined> {
    try {
      return await step();
    } catch (err) {
      if (err instanceof McpError) this.add(prefix + err.message);
      else if (err instanceof z.ZodError) this.add(prefix + zodMessage(err));
      else throw err;
      return undefined;
    }
  }
  /** Refuses with everything collected so far. One problem keeps its own message. */
  done() {
    const all = [...this.found];
    if (!all.length) return;
    throw new McpError(
      all.length === 1
        ? all[0]
        : 'Corrija os ' + String(all.length) + ' problemas de uma vez:\n- ' + all.join('\n- '),
    );
  }
}
