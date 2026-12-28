import { describe, expect, it } from 'vitest';
import { reconcileProductImages } from '../product-images/reconcileSweep';
import { reconcileArquivoOrphans } from './arquivoOrphanSweep';

describe('storage sweep schedules', () => {
  // An `every 48 hours` interval restarts on every deploy, so frequent deploys
  // keep postponing the run. A cron time does not move.
  it.each([
    ['reconcileProductImages', reconcileProductImages, '20 3 */2 * *'],
    ['reconcileArquivoOrphans', reconcileArquivoOrphans, '40 3 */2 * *'],
  ])('%s runs at a fixed time every second night', (_, sweep, schedule) => {
    expect(sweep.__endpoint.scheduleTrigger).toMatchObject({
      schedule,
      timeZone: 'America/Sao_Paulo',
    });
  });
});
