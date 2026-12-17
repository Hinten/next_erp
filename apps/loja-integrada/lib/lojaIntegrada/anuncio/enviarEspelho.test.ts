/**
 * An Enviar mirrors what the store shows onto the members' link documents: through the start write
 * and the REAL dispatch over the fake Firestore and the fake listing store. Invented values only;
 * the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { produtoLojaIntegradaLinkCollection } from '@delfrance/data/admin/collections';
import { CODIGO_ANUNCIO_LI, ESTADO_ANUNCIO_LI } from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { MODO_LI } from '../core/valvulas';
import { asDb, grpc } from '../testing/fakeDb';
import { AGORA_MS } from '../testing/fixtures';
import { seedLinkFilho } from '../testing/reconcileEstoqueLi';
import {
  CONTA_ENVIAR_LI,
  FILHO_ENVIAR_LI,
  PASSOS_COM_FOTOS_LI,
  type OpcoesRigEnviarLi,
  type RigEnviarLi,
  montarEnviarLi,
} from '../testing/rigEnviarLi';
import { desfechoStatusLi } from '../testing/rigStatusLi';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('enviarEspelho.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const E = ESTADO_ANUNCIO_LI;
const LINK_PAI = 'produtos/prod-pai/produtolojaintegrada/link-500';
const LINK_FILHO = `produtos/${FILHO_ENVIAR_LI}/produtolojaintegrada/link-501`;
const CAMPOS_DO_PAI = ['categorias', 'marca', 'destaque', 'usado'];

const montar = (o: OpcoesRigEnviarLi = {}): RigEnviarLi =>
  montarEnviarLi({ passos: PASSOS_COM_FOTOS_LI, ...o });

async function enviarTudo(rig: RigEnviarLi) {
  await rig.iniciarEnviar();
  const rodadas = await rig.rodarTudo();
  expect(rig.invariantesEnviar()).toEqual([]);
  return rodadas;
}

const avisos = (rig: RigEnviarLi, evento: string) =>
  rig.logger.warn.mock.calls.filter(([linha]) => linha.endsWith(` ${evento}`));

describe('o espelho do vínculo', () => {
  it('família intocada: o vínculo da variação ganha sku e nome; o do principal, os campos da ficha', async () => {
    const rig = montar();
    await enviarTudo(rig);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.puts()).toHaveLength(0);
    expect(rig.db.ler(LINK_FILHO)).toMatchObject({ sku: 'SKU-A-1', nome: 'Produto 501' });
    expect(rig.db.ler(LINK_PAI)).toMatchObject({
      sku: 'SKU-A',
      nome: 'Produto 500',
      categorias: ['/api/v1/categoria/1'],
      marca: '/api/v1/marca/1',
      destaque: false,
      usado: false,
    });
    for (const campo of CAMPOS_DO_PAI) expect(rig.db.ler(LINK_FILHO)).not.toHaveProperty(campo);
    expect(rig.db.ler(LINK_PAI)).not.toHaveProperty('descricao_html');
    expect(rig.db.ler(LINK_FILHO)).not.toHaveProperty('descricao_html');
    // Absent `ativo`/`bloqueado` read true/false, as the store shows: never written.
    expect(rig.db.ler(LINK_FILHO)).not.toHaveProperty('ativo');
    expect(rig.db.ler(LINK_FILHO)).not.toHaveProperty('bloqueado');
    expect(rig.db.escritasEm('produtos/prod-pai')).toEqual([]);
  });

  it('um segundo Enviar sobre a mesma loja não escreve vínculo nenhum', async () => {
    const rig = montar();
    await enviarTudo(rig);
    const antes = [rig.db.escritasEm(LINK_PAI).length, rig.db.escritasEm(LINK_FILHO).length];
    expect(antes).toEqual([1, 1]);
    await enviarTudo(rig);
    expect([rig.db.escritasEm(LINK_PAI).length, rig.db.escritasEm(LINK_FILHO).length]).toEqual(
      antes,
    );
  });

  it.each([
    ['em simulação', { valvula: MODO_LI.dryRun }],
    ['fora do canário', { canario: 'outra-conta:1' }],
  ])('%s, nenhum vínculo é escrito', async (_t, o) => {
    const rig = montar({ ...o, filho: { nome: 'Outro nome' } });
    await enviarTudo(rig);
    expect(rig.db.escritasEm(LINK_PAI)).toEqual([]);
    expect(rig.db.escritasEm(LINK_FILHO)).toEqual([]);
  });

  it('um ativo guardado null é reparado para true; um ativo ausente não é escrito', async () => {
    const rig = montar();
    rig.db.seed(LINK_FILHO, { ...rig.db.ler(LINK_FILHO), ativo: null });
    await enviarTudo(rig);
    expect(rig.db.ler(LINK_FILHO)).toMatchObject({ ativo: true });
    expect(rig.db.ler(LINK_PAI)).not.toHaveProperty('ativo');
  });

  it('a variação renomeada na loja: o vínculo termina com o nome da releitura', async () => {
    const rig = montar({ filho: { nome: 'Outro nome' } });
    await enviarTudo(rig);
    expect(rig.putsPorId().map((p) => p.id)).toEqual([501]);
    expect(rig.db.escritasEm(LINK_FILHO).map((w) => w.dados?.nome)).toEqual([
      'Outro nome',
      'Produto 501',
    ]);
  });

  it('volta da lixeira: o removido guardado true vira false', async () => {
    const rig = montar();
    rig.db.seed(LINK_FILHO, { ...rig.db.ler(LINK_FILHO), removido: true });
    await enviarTudo(rig);
    expect(rig.db.ler(LINK_FILHO)).toMatchObject({ removido: false });
  });

  it.each([
    ['na lixeira', { removido: true }, CODIGO_ANUNCIO_LI.produtoRemovido],
    ['bloqueada', { bloqueado: true }, CODIGO_ANUNCIO_LI.produtoBloqueado],
  ])(
    'a variação %s na loja: o passo a recusa e o vínculo dela espelha o que a loja mostra',
    async (_t, filho, codigo) => {
      const rig = montar({ filho });
      await enviarTudo(rig);
      expect(rig.lido().problemas.map((p) => p.codigo)).toEqual([codigo]);
      expect(rig.db.ler(LINK_FILHO)).toMatchObject(filho);
    },
  );

  it('o principal na lixeira da loja: o trabalho termina e o vínculo dele espelha `removido: true`', async () => {
    const rig = montar({ pai: { removido: true } });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.produtoRemovido,
    });
    expect(rig.db.ler(LINK_PAI)).toMatchObject({ removido: true });
  });

  it('o documento de outra conta com o mesmo id não é tocado', async () => {
    const rig = montar();
    seedLinkFilho(rig.db, FILHO_ENVIAR_LI, 'link-outra', 'conta-2', 501);
    await enviarTudo(rig);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.db.ler(LINK_FILHO)).toMatchObject({ nome: 'Produto 501' });
    expect(
      rig.db.escritasEm(`produtos/${FILHO_ENVIAR_LI}/produtolojaintegrada/link-outra`),
    ).toEqual([]);
  });

  it('a identidade recusada não espelha nada daquele membro', async () => {
    const rig = montar({ filho: { pai: '/api/v1/produto/999' } });
    await enviarTudo(rig);
    expect(rig.db.escritasEm(LINK_FILHO)).toEqual([]);
  });
});

describe('o espelho que perde', () => {
  it('outro escritor entre a leitura e a escrita: o valor dele fica, UMA linha, o passo segue', async () => {
    const rig = montar();
    rig.db.antesDaProximaEscrita(LINK_FILHO, async () => {
      rig.db.seed(LINK_FILHO, { ...rig.db.ler(LINK_FILHO), nome: 'De outra pessoa' });
    });
    await enviarTudo(rig);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.db.ler(LINK_FILHO)).toMatchObject({ nome: 'De outra pessoa' });
    expect(avisos(rig, 'espelho-perdido').map(([, meta]) => meta)).toEqual([
      {
        contaId: CONTA_ENVIAR_LI,
        produtoId: 'prod-pai',
        membro: FILHO_ENVIAR_LI,
        idLi: 501,
        docIds: ['link-501'],
      },
    ]);
  });

  it('o documento apagado entre a leitura e a escrita: pulado, UMA linha', async () => {
    const rig = montar();
    rig.db.antesDaProximaEscrita(LINK_FILHO, async () => {
      await produtoLojaIntegradaLinkCollection
        .docRef(asDb(rig.db), { produtoId: FILHO_ENVIAR_LI }, 'link-501')
        .delete();
    });
    await enviarTudo(rig);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.db.ler(LINK_FILHO)).toBeUndefined();
    expect(avisos(rig, 'espelho-perdido')).toHaveLength(1);
  });

  it('a escrita responde NOT_FOUND: pulado, UMA linha com o id do documento, o trabalho conclui', async () => {
    const rig = montar();
    rig.db.falharEscrita(LINK_FILHO, grpc(5, 'NOT_FOUND'));
    const rodadas = await enviarTudo(rig);
    expect(rodadas.map(desfechoStatusLi)).not.toContain('lancou');
    expect(rig.lido().estado).toBe(E.concluido);
    expect(avisos(rig, 'espelho-perdido').map(([, meta]) => meta)).toEqual([
      {
        contaId: CONTA_ENVIAR_LI,
        produtoId: 'prod-pai',
        membro: FILHO_ENVIAR_LI,
        idLi: 501,
        docIds: ['link-501'],
      },
    ]);
  });

  it('a resposta perdida da nossa própria escrita não é uma perda', async () => {
    const rig = montar();
    rig.db.respostaPerdidaNaProximaEscrita(LINK_FILHO);
    await enviarTudo(rig);
    expect(rig.db.ler(LINK_FILHO)).toMatchObject({ nome: 'Produto 501' });
    expect(avisos(rig, 'espelho-perdido')).toEqual([]);
  });

  it('uma falha transitória é UMA linha e o trabalho conclui', async () => {
    const rig = montar();
    rig.db.falharEscrita(LINK_FILHO, grpc(14, 'UNAVAILABLE'));
    const rodadas = await enviarTudo(rig);
    expect(rodadas.map(desfechoStatusLi)).not.toContain('lancou');
    expect(rig.lido().estado).toBe(E.concluido);
    expect(avisos(rig, 'espelho-nao-gravado').map(([, meta]) => meta)).toEqual([
      { contaId: CONTA_ENVIAR_LI, produtoId: 'prod-pai', membro: FILHO_ENVIAR_LI, idLi: 501 },
    ]);
  });

  it('qualquer outra falha do Firestore derruba o passo', async () => {
    const rig = montar();
    rig.db.falharEscrita(LINK_FILHO, grpc(7, 'PERMISSION_DENIED'));
    const rodadas = await enviarTudo(rig);
    expect(rodadas.map(desfechoStatusLi)).toContain('lancou');
    expect(rig.lido().estado).toBe(E.erro);
    expect(avisos(rig, 'espelho-nao-gravado')).toEqual([]);
  });
});
