import { describe, expect, it } from 'vitest';
import { Firestore } from 'firebase-admin/firestore';

import { CaminhoForaDoReparoError, refDoCaminho } from './caminhos';
import { caminhoDoRecibo } from './planejar';

const db = new Firestore({ projectId: 'demo-reparo-uptin', databaseId: 'default' });

describe('refDoCaminho — what the repair may touch', () => {
  it('resolves parent links, variation links and receipts', () => {
    for (const path of [
      'produtos/p1/produtoMercadoLivre/l1',
      'produtos/p1/variacaoMercadoLivre/v1',
      caminhoDoRecibo('conta', 'MLB1'),
    ]) {
      expect(refDoCaminho(db, path).path).toBe(path);
    }
  });

  it.each([
    'produtos/p1',
    'produtos/p1/estoque/e1',
    'pedidos/x',
    'integracao/conta/tokenDuravel/current',
    'produtos//produtoMercadoLivre/l1',
    'produtos/p1/produtoMercadoLivre/l1/extra/x',
    'outra/p1/produtoMercadoLivre/l1',
  ])('refuses %s — no evidence-file edit can reach a produto, estoque or pedido', (path) => {
    expect(() => refDoCaminho(db, path)).toThrow(CaminhoForaDoReparoError);
  });
});
