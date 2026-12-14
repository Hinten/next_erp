import { describe, expect, it } from 'vitest';

import { motivoParaRecusarProjeto } from './projeto';

describe('motivoParaRecusarProjeto', () => {
  it('accepts a service account of exactly the requested project', () => {
    expect(motivoParaRecusarProjeto('proj-a', { project_id: 'proj-a' }, null)).toBeNull();
    expect(motivoParaRecusarProjeto('proj-a', { project_id: 'proj-a' }, 'proj-a')).toBeNull();
  });

  it('refuses application default credentials (no service account)', () => {
    expect(motivoParaRecusarProjeto('proj-a', null, null)).toMatch(/FIREBASE_SERVICE_ACCOUNT/);
  });

  it('near miss: a service account of ANOTHER project is refused', () => {
    expect(motivoParaRecusarProjeto('proj-a', { project_id: 'proj-a-staging' }, null)).toMatch(
      /proj-a-staging/,
    );
    expect(motivoParaRecusarProjeto('proj-a', {}, null)).not.toBeNull();
  });

  it('refuses when the admin app was already initialised for another project', () => {
    expect(motivoParaRecusarProjeto('proj-a', { project_id: 'proj-a' }, 'proj-b')).toMatch(
      /proj-b/,
    );
  });
});
