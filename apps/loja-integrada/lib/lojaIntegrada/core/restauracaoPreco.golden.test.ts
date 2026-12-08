/**
 * The restore line of a PRICE write, whole, as the sink writes it. Its readers are people and
 * scripts after a bad write, so its bytes never move when another write kind gets its own line.
 *
 * Every value is invented. No Loja Integrada call: the store is a stub `fetch`, and the global one
 * throws.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';

import { FakeDb, asDb } from '../testing/fakeDb';
import { AGORA_MS, gravadorDeLog, seedConta, seedCredencial } from '../testing/fixtures';
import { criarPlataformaEscritaLi } from '../testing/plataformaEscritaLi';
import { __setRelogioDoCacheParaTestes } from './contaCache';
import { loadLojaIntegradaContextoEscrita } from './contextoEscrita';
import { criarMotorEscritaLi, iniciarEscritaLi, lerBaseLi } from './escrita';
import { linhaSerializadaLi } from './log';
import { CANARIO_ENV_LI, CHAMADAS_ENV_LI, FLUXO_LI, MODO_LI, VALVULA_ENV_LI } from './valvulas';

const ID = 'conta-1';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('restauracaoPreco.golden.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

it('the price restore line, byte for byte', async () => {
  const db = new FakeDb();
  seedConta(db, ID);
  seedCredencial(db, ID);
  // The nine leaves between others, in an order of the store's own.
  const p = criarPlataformaEscritaLi({
    produtos: [
      {
        id: 1103,
        altura: 5,
        ativo: true,
        bloqueado: false,
        descricao_completa: '<p>Camiseta "lisa" & leve</p>',
        imagens: [{ id: 5101, caminho: 'a.jpg' }],
        nome: 'Camiseta inventada',
        removido: false,
        sku: 'SKU-A',
        tipo: 'atributo_opcao',
        preco_cheio: 55.55,
        preco_custo: '12.3400',
        preco_promocional: null,
        preco_sob_consulta: false,
        estoque_quantidade: 3,
      },
    ],
  });
  const ambiente = {
    [CHAMADAS_ENV_LI]: MODO_LI.on,
    [VALVULA_ENV_LI.preco]: MODO_LI.on,
    [CANARIO_ENV_LI.preco]: '*',
  };
  const { linhas, escrever } = gravadorDeLog();
  const inicio = iniciarEscritaLi(FLUXO_LI.preco, ambiente, { conta: ID, escrever });
  if (inicio.kind !== 'ativo') throw new TypeError('a válvula está desligada');
  const contexto = await loadLojaIntegradaContextoEscrita(asDb(db), ID, {
    ambiente,
    esperar: p.esperar,
    fetch: p.fetch,
    registro: { escrever, fluxo: FLUXO_LI.preco },
  });
  const motor = criarMotorEscritaLi({
    inicio,
    contexto,
    agora: () => AGORA_MS,
    inicioDaTarefaMs: AGORA_MS,
    registro: { escrever, tentativa: 1, idTarefa: 't-1' },
  });
  await lerBaseLi(motor, { contaId: ID, recurso: 1103 }, 'produto-detalhe');
  const restauracoes = linhas.filter((l) => l.campos.evento === 'restauracao');
  expect(restauracoes.map((l) => linhaSerializadaLi(l.severidade, l.mensagem, l.campos))).toEqual([
    '{"severity":"INFO","message":"[loja-integrada] restauracao","evento":"restauracao","conta":"conta-1","fluxo":"preco","tentativa":1,"idTarefa":"t-1","idNotificacao":null,"recurso":1103,"caminho":"/v1/produto/1103/","status":200,"politica":"catalogo","corpo":"{\\"id\\":1103,\\"ativo\\":true,\\"bloqueado\\":false,\\"removido\\":false,\\"tipo\\":\\"atributo_opcao\\",\\"preco_cheio\\":55.55,\\"preco_custo\\":\\"12.3400\\",\\"preco_promocional\\":null,\\"preco_sob_consulta\\":false}"}',
  ]);
});
