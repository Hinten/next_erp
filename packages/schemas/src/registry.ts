import type { z } from 'zod';
import type { DomainSchema } from './types';
import { cliente } from './cliente';
import { endereco } from './endereco';
import {
  produto,
  produtoExtraData,
  estoqueProduto,
  historicoEstoque,
  historicoModificacao,
  fotoReferencia,
  PRODUTO_SUBCOLLECTION_DOMAINS,
} from './produto';
import { categoria } from './categoria';
import { intFrete } from './intFrete';
import {
  pedido,
  pagamento,
  metodoPagamento,
  incidente,
  checkout,
  historicoEstadoPedido,
  historicoFtIni,
  historicoModificacaoPedido,
  orderML,
  linkPgtoMercadoPago,
} from './pedido';
import { counter } from './counter';
import { configIa } from './configIa';
import { configAtendimentoIa, versaoPromptIa } from './configAtendimentoIa';
import { conversa, mensagem } from './conversa';
import { turnoIa } from './turnoIa';
import { integracao, brandShopee } from './integracao';
import { cargo } from './cargo';
import { cmun } from './cmun';
import { usuario } from './usuario';
import { deposito } from './deposito';
import { balanco, movimentoBalanco, relatorioBalanco } from './balanco';
import { grupoDeVariacoes } from './grupoDeVariacoes';
import { tabelaDeMedidas } from './tabelaDeMedidas';
import { listaDePrecos } from './listaDePrecos';
import { operacao } from './operacao';
import { historicoModificacaoOperacao } from './operacaoHistoricoModificacoes';
import { motivoIncidente } from './motivoIncidente';
import { filial } from './filial';
import { bandeiraCartao } from './bandeiraCartao';
import { nfe } from './nfe';
import { nfeConfig } from './nfeConfig';
import { apuracaoSimples, simplesNacionalConfig } from './simplesNacionalConfig';
import { enviNfeMsg } from './enviNfeMsg';
import { inutNumeracao } from './inutilizacaoNumeracao';
import { cartaCorrecao } from './cartaCorrecao';
import { impostoProduto } from './impostoProduto';
import { impostoCategoria } from './impostoCategoria';
import { regraImposto } from './regraImposto';
import { arquivo } from './storage/arquivo';
import { aviso } from './aviso';
import { problemaAnuncio } from './problemaAnuncio';

/**
 * Every DomainSchema in the package, in barrel-export order. This is the
 * single enumeration the Firestore rules generator (`@delfrance/rules-gen`)
 * walks to emit match blocks — a domain missing here gets NO rules and is
 * therefore denied outright once the generated ruleset deploys.
 *
 * `registry.test.ts` enforces set-equality between this list and every
 * DomainSchema-shaped export in the barrel, so forgetting to register a new
 * domain fails plain `turbo run test`.
 */
export const ALL_DOMAINS: ReadonlyArray<DomainSchema<z.ZodTypeAny>> = [
  cliente,
  endereco,
  produto,
  ...PRODUTO_SUBCOLLECTION_DOMAINS,
  categoria,
  intFrete,
  pedido,
  pagamento,
  metodoPagamento,
  incidente,
  checkout,
  historicoEstadoPedido,
  historicoFtIni,
  historicoModificacaoPedido,
  orderML,
  linkPgtoMercadoPago,
  counter,
  configIa,
  configAtendimentoIa,
  versaoPromptIa,
  conversa,
  mensagem,
  turnoIa,
  integracao,
  brandShopee,
  aviso,
  problemaAnuncio,
  cargo,
  cmun,
  usuario,
  deposito,
  balanco,
  movimentoBalanco,
  relatorioBalanco,
  grupoDeVariacoes,
  tabelaDeMedidas,
  listaDePrecos,
  operacao,
  historicoModificacaoOperacao,
  motivoIncidente,
  filial,
  bandeiraCartao,
  nfe,
  nfeConfig,
  simplesNacionalConfig,
  apuracaoSimples,
  enviNfeMsg,
  inutNumeracao,
  cartaCorrecao,
  impostoProduto,
  impostoCategoria,
  regraImposto,
  historicoModificacao,
  fotoReferencia,
  produtoExtraData,
  estoqueProduto,
  historicoEstoque,
  arquivo,
];
