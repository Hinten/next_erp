import type { Firestore } from 'firebase-admin/firestore';
import {
  CANAL_PROBLEMA_ANUNCIO,
  EFEITO_PROBLEMA_ANUNCIO,
  ESTADO_ANUNCIO_SHOPEE,
  SITUACAO_PROBLEMA_ANUNCIO,
  TIPO_AVISO,
  idProblemaAnuncio,
  type CanalProblemaAnuncio,
} from '@delfrance/schemas';
import { beforeEach, describe, expect, it } from 'vitest';

import type { MigrationContext } from '../runner';
import { run } from './migrate';

type Dados = Record<string, unknown>;

/** Key walks (with `select` APPLIED), one `==` query, and guarded document writes. */
class MundoFake {
  readonly docs = new Map<string, { dados: Dados; versao: number }>();
  escritas = 0;

  seed(caminho: string, dados: Dados): void {
    this.docs.set(caminho, { dados, versao: (this.docs.get(caminho)?.versao ?? 0) + 1 });
  }

  doc = (caminho: string) => ({
    path: caminho,
    id: caminho.split('/').at(-1)!,
    get: async () => {
      const doc = this.docs.get(caminho);
      return { exists: doc !== undefined, data: () => doc?.dados, updateTime: doc?.versao };
    },
    create: async (dados: Dados) => {
      this.escritas += 1;
      this.seed(caminho, dados);
    },
    update: async (patch: Dados, pre?: { lastUpdateTime?: number }) => {
      const doc = this.docs.get(caminho)!;
      if (pre?.lastUpdateTime !== undefined && pre.lastUpdateTime !== doc.versao) {
        throw Object.assign(new Error('FAILED_PRECONDITION'), { code: 9 });
      }
      this.escritas += 1;
      this.seed(caminho, { ...doc.dados, ...patch });
    },
  });

  private consulta(casa: (p: string, d: Dados) => boolean, campos: string[] | null, depois = '') {
    return {
      select: (...c: string[]) => this.consulta(casa, c, depois),
      where: (campo: string, _op: string, valor: unknown) =>
        this.consulta((p, d) => casa(p, d) && d[campo] === valor, campos, depois),
      orderBy: () => this.consulta(casa, campos, depois),
      limit: () => this.consulta(casa, campos, depois),
      startAfter: (c: { ref: { path: string } }) => this.consulta(casa, campos, c.ref.path),
      get: async () => {
        const docs = [...this.docs]
          .filter(([p, { dados }]) => p > depois && casa(p, dados))
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([p, { dados }]) => ({
            id: p.split('/').at(-1)!,
            ref: { path: p },
            get: (k: string) => dados[k],
            data: () =>
              Object.fromEntries(
                Object.entries(dados).filter(([k]) => campos?.includes(k) ?? true),
              ),
          }));
        return { docs };
      },
    };
  }

  collection = (nome: string) => ({
    ...this.consulta((p) => p.split('/').length === 2 && p.startsWith(`${nome}/`), null),
    doc: (id: string) => this.doc(`${nome}/${id}`),
  });
  collectionGroup = (nome: string) => this.consulta((p) => p.split('/').at(-2) === nome, null);
}

const CONTA = 'documents/integracao/c1';
const PAI = 'produtos/p1/produtoMercadoLivre/l1';
const MEMBRO = 'produtos/f1/variacaoMercadoLivre/v1';
const SHOPEE = 'produtos/p2/prodshopee/s1';
const parado = { status: 'under_review', sub_status: ['waiting_for_patch'], moderacoes: null };
const ativo = { status: 'active', sub_status: [], moderacoes: null };

let mundo: MundoFake;
beforeEach(() => {
  mundo = new MundoFake();
});

async function rodar(apply = true) {
  const pulos: string[] = [];
  const mudancas: string[] = [];
  const resumo = await run({
    db: mundo as unknown as Firestore,
    apply,
    reportOnly: false,
    sink: {
      change: (path: string) => mudancas.push(path),
      skip: (path: string, _f: string, _v: unknown, motivo: string) =>
        pulos.push(`${path} ${motivo}`),
    },
    writer: { registrarCommitExterno: () => undefined },
  } as unknown as MigrationContext);
  return { resumo, pulos, mudancas };
}
const linha = (
  anuncioId: string,
  canal: CanalProblemaAnuncio = CANAL_PROBLEMA_ANUNCIO.mercadoLivre,
) =>
  mundo.docs.get(`problemasAnuncio/${idProblemaAnuncio({ canal, contaId: 'c1', anuncioId })}`)
    ?.dados;

describe('problemas-anuncio', () => {
  it('opens one row per stopped listing on both channels, and none for a healthy one', async () => {
    mundo.seed(PAI, { contaOuterRef: CONTA, id: 'MLB1', sku: 'A', ...parado });
    mundo.seed('produtos/p3/produtoMercadoLivre/l3', {
      contaOuterRef: CONTA,
      id: 'MLB3',
      ...ativo,
    });
    mundo.seed(SHOPEE, {
      contaProdutoShopeeOuterRef: CONTA,
      item_id: 77,
      estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.banido,
      violations: [{ kind: 'status', violation_type: 'Spam' }],
    });
    await rodar();

    expect(linha('MLB1')).toMatchObject({
      situacao: SITUACAO_PROBLEMA_ANUNCIO.aberto,
      efeito: EFEITO_PROBLEMA_ANUNCIO.parado,
      motivoLido: false,
      produtoId: 'p1',
      linkDocId: 'l1',
      sku: 'A',
    });
    expect(linha('77', CANAL_PROBLEMA_ANUNCIO.shopee)).toMatchObject({
      codigos: ['Spam'],
      produtoId: 'p2',
    });
    expect(linha('MLB3')).toBeUndefined();
  });

  it('a member link wins over its parent, and takes the parent’s account and screen', async () => {
    mundo.seed(PAI, { contaOuterRef: CONTA, id: 'MLB1', ...parado });
    mundo.seed(MEMBRO, {
      contaOuterRef: null,
      itemId: 'MLB1',
      produtoMercadoLivreOuterRef: `documents/${PAI}`,
      ...ativo,
    });
    await rodar();
    expect(linha('MLB1')).toBeUndefined();

    mundo.seed(MEMBRO, { ...mundo.docs.get(MEMBRO)!.dados, ...parado });
    await rodar();
    expect(linha('MLB1')).toMatchObject({ produtoId: 'p1', linkDocId: 'l1' });
  });

  it('closes the open violation avisos and no other', async () => {
    const aviso = (tipo: string, resolvidoEm: number | null) => ({
      tipo,
      conta: 'c1',
      entidade: 'p1',
      criadoEm: 1,
      atualizadoEm: 1,
      resolvidoEm,
    });
    mundo.seed('avisos/velho', aviso(TIPO_AVISO.anuncioComViolacao, null));
    mundo.seed('avisos/fechado', aviso(TIPO_AVISO.anuncioComViolacao, 5));
    mundo.seed('avisos/outro', aviso(TIPO_AVISO.pedidoPrecisaDecisao, null));
    await rodar();
    expect(mundo.docs.get('avisos/velho')?.dados.resolvidoEm).not.toBeNull();
    expect(mundo.docs.get('avisos/fechado')?.dados.resolvidoEm).toBe(5);
    expect(mundo.docs.get('avisos/outro')?.dados.resolvidoEm).toBeNull();
  });

  it('a dry run writes nothing and announces what an apply would do; a rerun changes nothing', async () => {
    mundo.seed(PAI, { contaOuterRef: CONTA, id: 'MLB1', ...parado });
    const ensaio = await rodar(false);
    expect(mundo.escritas).toBe(0);
    expect(ensaio.mudancas).toHaveLength(1);

    expect((await rodar()).mudancas).toEqual(ensaio.mudancas);
    expect((await rodar()).resumo.docsChanged).toBe(0);
  });

  it('one listing on two produtos gets one row, and the second link is reported', async () => {
    mundo.seed(PAI, { contaOuterRef: CONTA, id: 'MLB1', ...parado });
    const outro = 'produtos/p9/produtoMercadoLivre/l9';
    mundo.seed(outro, { contaOuterRef: CONTA, id: 'MLB1', ...parado });
    const { pulos } = await rodar();
    expect(linha('MLB1')?.produtoId).toBe('p1');
    expect(pulos).toEqual([`${outro} anuncio-em-dois-vinculos`]);
  });
});
