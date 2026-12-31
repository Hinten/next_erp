import { z } from 'zod';

// Global pt-BR error map for every consumer of these schemas — web forms
// (zodResolver), the data-layer converters (parseForWrite/parseSoftRead),
// integrations route handlers and test fixtures all import from this barrel,
// so the config runs before any parse. Schema-level custom messages still
// take precedence; this only replaces Zod's English defaults.
z.config(z.locales.ptBR());

export type {
  CollectionMetadata,
  CollectionDefaultQuery,
  DefaultQueryWhere,
  DefaultQueryOrderBy,
  DefaultQueryValue,
  DomainSchema,
} from './types';

export { RECENCY_SORT } from './types';

export { ALL_DOMAINS } from './registry';

export { dataCivilSchema, millisSinceEpoch, microsSinceEpoch } from './shared/datetime';

// Firestore TTL policies: the one Timestamp-typed field, its retention per
// writer, and the registry `firestore.indexes.json` must match.
export {
  TTL_FIELD,
  TTL_POLICIES,
  RETENCAO_ENVIO_PRECO_ML_DIAS,
  RETENCAO_ENVIO_PRECO_SHOPEE_DIAS,
  RETENCAO_FEED_AMAZON_DIAS,
  RETENCAO_HISTORICO_OPERACAO_ANOS,
  RETENCAO_HISTORICO_PEDIDO_ANOS,
  RETENCAO_HISTORICO_PRODUTO_DIAS,
  RETENCAO_TURNO_IA_DIAS,
  RETENCAO_VINCULO_WHATSAPP_DIAS,
  expiraEmApos,
  expiraEmAposAnos,
  ttlExpirado,
  ttlExpiry,
  type TimestampLike,
  type TtlPolicy,
} from './shared/ttl';

// The four LOCAL resilience fields shared by every failures-only inbound-webhook
// notification collection. Exported so a NEW channel's schema can spread the same
// block the pipeline in `@delfrance/data/admin/notifications` writes/reads blind.
export * from './accessOperation';
export * from './accessApi';
export * from './shared/accessRead';

export * from './whatsappContato';
export {
  notificacaoResilienciaStatusSchema,
  NOTIFICACAO_RESILIENCIA_STATUS,
  notificationResilienceFields,
  type NotificacaoResilienciaStatus,
} from './shared/notificationResilience';
// Re-export `nowMicros` so schema consumers (e.g. @delfrance/storage,
// apps/functions) can stamp numeric-epoch fields without a direct @delfrance/core
// dep. (The other epoch/coercion helpers are imported straight from
// @delfrance/core/datetime by their consumers — no re-export needed.)
export { nowMicros } from '@delfrance/core/datetime';

// Canonical structural equality lives in @delfrance/core; re-exported here so the
// data layer (which depends on schemas, not core directly) can detect changes.
export { valuesEqual } from '@delfrance/core';

export {
  outerRefSchema,
  docIdSchema,
  outerRefLooseSchema,
  toOuterRef,
  toOuterRefOrNull,
  toDocPathOrNull,
  idFromRef,
  idFromRefOrNull,
  parseRef,
  contaIdFromRef,
  naoDocId,
  type OuterRef,
  type DocId,
  type OuterRefLoose,
} from './shared/outerRef';

export {
  cliente,
  clienteSchema,
  clienteFormSchema,
  clienteMeta,
  tipoClienteSchema,
  TIPO_CLIENTE,
  TIPO_CLIENTE_LABELS,
  IE_SENTINELA,
  normalizarIe,
  refineClienteTipoDocumento,
  tipoClienteEfetivo,
  type Cliente,
  type TipoCliente,
} from './cliente';

export {
  clienteIdentidadeSchema,
  clienteIdentidadeTipoSchema,
  type ClienteIdentidade,
  type ClienteIdentidadeTipo,
} from './clienteIdentidade';

// The shared cliente-resolution DECISION (#786): telefone/e-mail are signals,
// cpf_cnpj/idEstrangeiro are identity. Consumed by the web dedup screen and by
// every unattended server importer, so the two can never drift apart again.
// `normalizeDocumento` rides along for the same reason `valuesEqual` does above.
export {
  CLIENTE_MATCH_KEY,
  CLIENTE_STRONG_KEYS,
  CLIENTE_WEAK_KEYS,
  emailLookupShapes,
  escolherClienteAmbiguo,
  idCompatible,
  identityValue,
  isSameCliente,
  isSameEmail,
  isSameTelefone,
  nomeDoContato,
  nomePlaceholder,
  normalizeDocumento,
  normalizeNome,
  sanitizeTelefone,
  shouldUpdateName,
  telefoneLookupShapes,
  type CandidatoClienteAmbiguo,
  type ClienteIdentityKeys,
  type ClienteMatchKey,
  type ClienteResolveFields,
} from './clienteIdentity';

export {
  buildClienteTelefonePatch,
  ClienteTelefoneConflitoError,
  type ClienteTelefoneState,
  type ClienteTelefoneChange,
} from './clienteTelefone';
export {
  buildClienteBuscaPatch,
  fragmentoNomeBusca,
  normalizarNomeBusca,
  normalizarTelefoneBusca,
  termoTelefoneBusca,
} from './clienteBusca';

// The shared "is this provider value usable, or is it a redaction?" rule.
// Provider-neutral on purpose: every marketplace that hides buyer data outside
// an unmask window redacts IN PLACE, so the value arrives non-empty and every
// truthiness check passes. Sits beside the cliente-identity block because the
// two are used together on every unattended buyer capture.
export {
  MOTIVO_RECUSA,
  TIPO_DE_VALOR,
  cpfCnpjUtilizavel,
  motivoDaRecusa,
  nomeUtilizavel,
  valorUtilizavel,
  type MotivoRecusa,
  type TipoDeValor,
} from './valorMascarado';

export {
  ENDERECO_SEM_CLIENTE_ID,
  endereco,
  enderecoSchema,
  enderecoMeta,
  ufSchema,
  UF_SIGLA,
  type Endereco,
  type UF,
} from './endereco';

export {
  ENDERECO_FALLBACKS,
  ENDERECO_PREFIXOS_MINIMO,
  NFE_ENDERECO_LIMITES,
  buildEnderecoForcado,
  rawEnderecoInputSchema,
  recoverEnderecoFromCep,
  resolveUf,
  sanitizeCep,
  type EnderecoBuildOutcome,
  type EnderecoForcado,
  type EnderecoRecuperado,
  type RawEnderecoInput,
} from './enderecoBuilder';

// All produto-owned schemas + logic live in ./produto, grouped by kind
// (collections, embedded objects, pure logic, page model). Domains produto only
// references (grupoDeVariacoes, listaDePrecos, deposito, categoria, …) stay below.
export * from './produto';

export {
  categoria,
  categoriaSchema,
  categoriaMeta,
  makeNomeCompleto,
  parentBreadcrumbFromDoc,
  type Categoria,
} from './categoria';

export {
  ESTADO_FRETE,
  ESTADO_FRETE_LABELS,
  // ⚠️ The two stock sets are exported because a marketplace channel has to ASK
  // whether an estado it is about to write moves physical stock (#1515, step 7).
  // Enumerating a channel-local copy instead is the two-copies-drift-toward-
  // plausible shape (#1369): the copy reads correct and the shared set moves.
  ESTADOS_FRETE_IGNORAR_REMOCAO,
  // The goods-out table (#2042 review): the Amazon CANCELLED read and the web
  // checkout must agree on it — one copy, for the same #1369 reason.
  ESTADOS_FRETE_MERCADORIA_FORA,
  ESTADOS_FRETE_NAO_POSTADO,
  ESTADOS_FRETE_PRE_AUTORIZACAO,
  ESTADOS_FRETE_REMOVE_ESTOQUE,
  FREIGHT_TIPO_CAPS,
  INTEGRACAO_FRETE,
  INTEGRACAO_FRETE_LABELS,
  MERCADORIA_FORA_POR_ESTADO_FRETE,
  MODALIDADE_FRETE,
  MODALIDADE_FRETE_LABELS,
  dimensoesSchema,
  ehFreteRoteado,
  estadoFreteSchema,
  freightCapsFor,
  freteDoPedidoSchema,
  integracoesFreteSchema,
  isFreteJaPostado,
  isFreteMarketplaceOwned,
  isFreteSelecionavelManualmente,
  modalidadeFreteSchema,
  pacoteFreteSchema,
  rastreiosPacotes,
  podeAutorizarDespacho,
  reboqueSchema,
  seedFreteInicial,
  transportadoraSchema,
  veiculoSchema,
  volumeSchema,
  type Dimensoes,
  type EstadoFrete,
  type FreightLabelMode,
  type FreightTipoCapabilities,
  type FreteDoPedido,
  type IntegracaoFrete,
  type ModalidadeFrete,
  type PacoteFrete,
  type Reboque,
  type Transportadora,
  type Veiculo,
  type Volume,
} from './shared/frete';

// Marketplace capability table — what replaced the deleted `MarketplaceChannel`
// plugin contract (#815, ADR 0015). Same shape as FREIGHT_TIPO_CAPS above.
export {
  MARKETPLACE_TIPO_CAPS,
  marketplaceCapsFor,
  marketplaceCapsOrNull,
  ehMarketplace,
  type MarketplaceCapabilities,
  type EstoqueCapabilities,
  type EstoqueProtocolo,
  type MarketplaceTipo,
  type Suporte,
} from './shared/marketplace';

export {
  DIA_DA_SEMANA_LABELS,
  // The per-channel facts of the conta → `int_frete` sync (#1528); the IO core
  // that consumes them is `@delfrance/data/admin/frete` (#1369: one core).
  VINCULO_INT_FRETE_CONTA,
  calcularPrazoDespachoCivil,
  diaDaSemanaSchema,
  // THE pick among a conta's `int_frete` docs — shared by the sync core and the
  // browser, which cannot import the core's admin entry (#1369, #1826).
  escolherIntFreteMaisNovo,
  faixaCepOptionString,
  faixaDeCepSchema,
  getPrazoDespacho,
  // The zoned binding of the SAME cut-off rule. A server surface must use this
  // one: the ambient process zone differs across this repo's backends, so
  // `getPrazoDespacho` answers a different day depending on which service ran it.
  getPrazoDespachoNoFuso,
  horarioDeCorteSchema,
  intFrete,
  intFreteMeta,
  intFreteSchema,
  mapaDeIntegracoesSchema,
  selectableFaixas,
  // `tokenMelEnv` is admin-only / default-deny: not a DomainSchema, not in
  // ALL_DOMAINS. Only its schema/meta/type are public.
  tokenMelEnvMeta,
  tokenMelEnvSchema,
  agenciaPadraoSchema,
  type AgenciaPadrao,
  type CampoBackRefIntFrete,
  type CandidatoIntFrete,
  type DiaDaSemana,
  type FaixaDeCep,
  type HorarioDeCorte,
  type IntFrete,
  type MapaDeIntegracoes,
  type PartesCivis,
  type PrazoDespachoCivil,
  type TokenMelEnv,
  type VinculoIntFreteConta,
} from './intFrete';

// Pedido domain (pedido + pagamento + incidente + historicoEstadoPedido
// collections, the totals factory, kanban buckets, and the page model) all live
// in ./pedido, grouped by kind like ./produto.
export * from './pedido';

export {
  // `credenciaisMetodoPgto` is intentionally NOT exported as a DomainSchema and
  // NOT registered in ALL_DOMAINS — it is an admin-only, default-deny secret
  // store (mirrors `credenciaisIntegracao` / `certificadoSecreto`). Only its
  // schema/meta/type are public.
  credenciaisMetodoPgtoSchema,
  credenciaisMetodoPgtoMeta,
  type CredenciaisMetodoPgto,
} from './credenciaisMetodoPgto';

export { counter, counterSchema, counterMeta, type Counter } from './counter';

export {
  configIa,
  configIaSchema,
  configIaMeta,
  provedorIaSchema,
  PROVEDOR_IA,
  CONFIG_IA_MODELO_PADRAO,
  CONFIG_IA_ML_ATRIBUTOS_DOC_ID,
  CONFIG_IA_ML_MEDIDAS_DOC_ID,
  CONFIG_IA_PRODUTO_DOC_ID,
  CONFIG_IA_AGENTES,
  type ConfigIa,
  type ConfigIaAgenteId,
  type ProvedorIa,
} from './configIa';

export * from './configAtendimentoIa';

export {
  PRODUTO_ASSISTENTE_CALLABLE,
  PRODUTO_ASSISTENTE_MAX_FOTOS,
  PRODUTO_ASSISTENTE_MAX_FOTO_BYTES,
  produtoAssistenteRequestSchema,
  produtoAssistenteResponseSchema,
  produtoAssistentePesquisaRequestSchema,
  produtoAssistentePesquisaResponseSchema,
  produtoAssistenteSugestaoSchema,
  type ProdutoAssistenteRequest,
  type ProdutoAssistenteResponse,
  type ProdutoAssistenteAcao,
  type ProdutoAssistenteCallable,
  type ProdutoAssistenteSugestao,
  type ProdutoAssistentePesquisaRequest,
  type ProdutoAssistentePesquisaResponse,
} from './produto/assistente';

export {
  conversa,
  conversaSchema,
  conversaMeta,
  mensagem,
  mensagemSchema,
  mensagemMeta,
  origemConversaSchema,
  estadoConversaSchema,
  estadoEnvioMensagemSchema,
  tipoMensagemSchema,
  ORIGEM_CONVERSA,
  ORIGEM_LABELS,
  ESTADO_CONVERSA,
  ESTADO_CONVERSA_LABELS,
  ESTADO_ENVIO,
  ESTADO_ENVIO_LABELS,
  ESTADO_ENVIO_SAIDA,
  ehEstadoDeSaida,
  TIPO_MENSAGEM,
  TIPO_MENSAGEM_LABELS,
  podeReabrirConversa,
  type Conversa,
  type Mensagem,
  type OrigemConversa,
  type EstadoConversa,
  type EstadoEnvioMensagem,
  type TipoMensagem,
} from './conversa';

// The WhatsApp AI attendant (ADR 0017).
export * from './atendimentoIa';
export * from './atendimentoIaPrompt';
export * from './atendimentoIaRegras';
export * from './atendimentoIaRevisao';
export * from './atendimentoIaSugestao';
export * from './atendimentoIaTeste';
export * from './atendimentoIaFrete';
export * from './analiseChats';
export * from './turnoIa';

export {
  ORIGEM_RULES,
  WHATSAPP_ANEXO_LIMITS,
  type OrigemRule,
  type WhatsappAnexoTipo,
} from './conversaOrigem';

export {
  integracao,
  integracaoSchema,
  refMatchesIntegracao,
  integracaoMeta,
  integracaoTipoSchema,
  INTEGRACAO_TIPO,
  INTEGRACAO_TIPO_LABELS,
  // Mercado Livre `shipping.mode` for this conta's publishes.
  modoEnvioMercadoLivreSchema,
  type ModoEnvioMercadoLivre,
  MODO_ENVIO_MERCADO_LIVRE,
  MODO_ENVIO_MERCADO_LIVRE_LABELS,
  // Shopee brand cache subcollection — a real DomainSchema, registered in
  // ALL_DOMAINS, reusing the parent `integracao` permission bits.
  brandShopee,
  brandShopeeSchema,
  brandShopeeMeta,
  // WhatsApp weekly business-hours building blocks, used by `integracaoSchema`'s
  // `horario_funcionamento` field.
  horarioWhatsappSchema,
  periodoWhatsappSchema,
  recessoWhatsappSchema,
  // Legacy-exact codec for `Horario_Whatsapp.abertura`/`.fechamento` — the
  // business-hours editor (#528) and the #529 `estaAberto` port MUST use these
  // (never re-derive the ms by hand); byte-compatible with the Flutter wire.
  encodeHorarioMs,
  decodeHorarioMs,
  // `credenciaisIntegracao` is intentionally NOT exported as a DomainSchema and
  // NOT registered in ALL_DOMAINS — it is an admin-only, default-deny secret
  // store (mirrors `certificadoSecreto`). Only its schema/meta/type are public.
  credenciaisIntegracaoSchema,
  credenciaisIntegracaoMeta,
  // `token6h` / `tokenDuravel` follow the same rule: the Mercado Livre
  // credential shapes, admin-only and default-deny — not DomainSchemas, not in
  // ALL_DOMAINS; only their schema/meta/type are public.
  token6hSchema,
  token6hMeta,
  tokenDuravelSchema,
  tokenDuravelMeta,
  TOKEN_DURAVEL_DOC_ID_ATUAL,
  // `credenciaisWhatsapp` mirrors `credenciaisIntegracao`: admin-only,
  // default-deny WhatsApp permanent-token store — not a DomainSchema, not in
  // ALL_DOMAINS; only its schema/meta/type are public.
  credenciaisWhatsappSchema,
  credenciaisWhatsappMeta,
  // `usuariosTeste` mirrors them too: the Mercado Livre test-user store holds an
  // UNRECOVERABLE password, so it is admin-only, default-deny and stays out of
  // ALL_DOMAINS. The role enum ships its companion constant per #699.
  usuarioTesteMercadoLivreSchema,
  usuarioTesteMercadoLivreMeta,
  usuarioTesteRoleSchema,
  USUARIO_TESTE_ROLE,
  USUARIO_TESTE_LIMITE_POR_CONTA,
  type Integracao,
  type IntegracaoTipo,
  type BrandShopee,
  type HorarioWhatsapp,
  type PeriodoWhatsapp,
  type RecessoWhatsapp,
  type CredenciaisIntegracao,
  type Token6h,
  type TokenDuravel,
  type CredenciaisWhatsapp,
  type UsuarioTesteMercadoLivre,
  type UsuarioTesteRole,
} from './integracao';

// `credenciaisLojaIntegrada` mirrors `credenciaisWhatsapp`: the admin-only,
// default-deny Loja Integrada Personal Token store — not a DomainSchema, not in
// ALL_DOMAINS; only its schema/meta/type and the fixed doc id are public.
// ⚠️ Never export a combined `{ schema, meta }` object for it: `registry.test.ts`
// fails any such export missing from ALL_DOMAINS, and registering it would make
// the rules generator grant clients access to a live token.
export {
  credenciaisLojaIntegradaSchema,
  credenciaisLojaIntegradaMeta,
  CREDENCIAL_LOJA_INTEGRADA_DOC_ID,
  type CredenciaisLojaIntegrada,
} from './credenciaisLojaIntegrada';

// The Loja Integrada conta wire contract — the status projection, the error
// codes and the expiry arithmetic that `apps/loja-integrada` and `apps/web`
// must agree on. Not a collection: no meta, nothing to register.
export {
  CODIGO_ERRO_LI,
  LIMIAR_AVISO_TOKEN_LI_DIAS,
  MAX_TOKEN_LI,
  SITUACAO_VALIDADE_TOKEN_LI,
  VALIDADE_TOKEN_LI_MAX_DIAS,
  corpoRenovarValidadeLiSchema,
  corpoSalvarCredencialLiSchema,
  diasParaExpirarLi,
  erroContaLojaIntegradaSchema,
  janelaDeValidadeTokenLi,
  respostaCredencialLojaIntegradaSchema,
  respostaRemocaoCredencialLiSchema,
  situacaoValidadeTokenLi,
  situacaoValidadeTokenLiSchema,
  statusContaLojaIntegradaSchema,
  type CodigoErroLi,
  type CorpoRenovarValidadeLi,
  type CorpoSalvarCredencialLi,
  type ErroContaLojaIntegrada,
  type JanelaDeValidadeTokenLi,
  type RespostaCredencialLojaIntegrada,
  type RespostaRemocaoCredencialLi,
  type SituacaoValidadeTokenLi,
  type StatusContaLojaIntegrada,
} from './contaLojaIntegrada';

// The Loja Integrada catalogue contract (step 10, #1821): the four read-only
// route answers (categories, brands, grades, one grade's options), the one
// resource-URI reader, the route-segment and grade-identity checks, and the pure
// projections the backend builds the answers with — `apps/loja-integrada` and
// the web linker must agree on them (#1369). Not a collection: no meta, nothing
// to register. A star export on purpose: the fold-inventory scan greps raw text,
// so a listed barrel would need a row.
export * from './catalogoLojaIntegrada';

// The Loja Integrada product import (step 9, #1820): the one reader of a store
// product into the row and detail views the import stores and decides on, the
// SKU identity and its create-guard probe forms; the store-category link and
// its tree helpers; the import job's contract (the job document, its five
// subcollections, the start body, the task payload and the route answers).
// Bare consts, nothing to register (the job collection is admin-only and stays
// out of `ALL_DOMAINS`). Star exports, for the reason above.
export * from './produtoImportacaoLi';
export * from './categoriaLojaIntegrada';
export * from './importacaoLojaIntegrada';
export * from './pedidoManualLojaIntegrada';

// THE Loja Integrada situação table (master plan step 5, #1817): codigo →
// create estado and payment status, the capture sets, the contest motivo — the
// order importer, the label step's paid re-check and the web all read it
// (#1369). Not a collection: no meta, nothing to register; outside `pedido/`,
// so no NF-e live run.
export {
  CODIGO_LI_CANCELADO,
  CODIGO_LI_CANCELAMENTO_SOLICITADO,
  CODIGO_LI_EM_DISPUTA,
  CODIGO_SITUACAO_LI,
  CODIGOS_LI_CAPTURADO,
  CODIGOS_LI_ESTORNO,
  CODIGOS_LI_PAGO,
  SITUACOES_LI,
  alvoDeCriacaoLi,
  codigoSituacaoLiSchema,
  situacaoLi,
  type AlvoDeCriacaoLi,
  type CodigoSituacaoLi,
  type PorCapturaLi,
  type SituacaoLi,
} from './situacaoPedidoLojaIntegrada';
// The typed Amazon shape of the GENERIC `integracao/{id}/credenciais/current`
// document (LWA tokens). Not a collection of its own: the path is
// `credenciaisIntegracaoMeta`'s (admin-only, default-deny, outside ALL_DOMAINS),
// so there is no meta here and nothing to register. ⚠️ Never export a combined
// `{ schema, meta }` object for it — see `credenciaisLojaIntegrada` above.
export {
  CREDENCIAL_AMAZON_DOC_ID,
  MAX_REF_CREDENCIAL_AMAZON,
  credenciaisAmazonSchema,
  reconexaoPendenteAmazonSchema,
  type CredenciaisAmazon,
} from './credenciaisAmazon';

// The Amazon conta wire contract — the reauthorization arithmetic, the seller-id
// and routing predicates, the error codes, the status and start answers and the
// closed OAuth-return reasons that `apps/amazon` and `apps/web` must agree on —
// and (step 14) the NF-e re-drive route's own code set, envelope and answer,
// and (step 15) the closed slugs of an Easy Ship label refusal and the label
// route's own code set and envelope.
// Not a collection: no meta, nothing to register.
export {
  CHAVE_RETORNO_OAUTH_AMAZON,
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_ETIQUETA_AMAZON,
  CODIGO_ERRO_NFE_AMAZON,
  LIMIAR_AVISO_AMAZON_DIAS,
  MAX_SELLING_PARTNER_ID,
  MOTIVO_ETIQUETA_AMAZON,
  MOTIVO_RETORNO_OAUTH_AMAZON,
  VALIDADE_AUTORIZACAO_AMAZON_DIAS,
  contaAmazonRoteavel,
  diasAteDataCivilAmazon,
  diasParaReautorizarAmazon,
  erroContaAmazonSchema,
  erroEnvioNfeAmazonSchema,
  erroEtiquetaAmazonSchema,
  motivoEtiquetaAmazonSchema,
  motivoRetornoOAuthAmazonSchema,
  reautorizarAteAmazon,
  respostaEnvioNfeAmazonSchema,
  respostaInicioOAuthAmazonSchema,
  sellingPartnerIdValido,
  statusContaAmazonSchema,
  type CodigoErroAmazon,
  type CodigoErroEtiquetaAmazon,
  type CodigoErroNfeAmazon,
  type ErroContaAmazon,
  type ErroEnvioNfeAmazon,
  type ErroEtiquetaAmazon,
  type MotivoEtiquetaAmazon,
  type MotivoRetornoOAuthAmazon,
  type RespostaEnvioNfeAmazon,
  type RespostaInicioOAuthAmazon,
  type StatusContaAmazon,
} from './contaAmazon';

// The Amazon relay ⇄ receiver wire contract (step 3): the key header, the
// input-template wrapper and the receiver path that `infra/amazon-relay` (the
// CDK app) and the `apps/amazon` receiver must agree on. Pure constants, not a
// collection: no meta, nothing to register.
export {
  CABECALHO_CHAVE_RELAY_AMAZON,
  CAMINHO_RECEPTOR_AMAZON,
  CAMPO_CORPO_RELAY_AMAZON,
  MODELO_ENTRADA_RELAY_AMAZON,
  NOME_DLQ_RELAY_AMAZON,
  NOME_FILA_RELAY_AMAZON,
} from './relayAmazon';

// Admin-only / default-deny (NOT in ALL_DOMAINS) — the failures-only backlog of
// the Amazon reads queue (master plan step 3, PR 3-b): an ids-only task payload
// (push | poll) and its stripped failure document. Bare: a combined
// `{ schema, meta }` export would trip `registry.test.ts`.
export {
  CONTA_ID_AMAZON_REGEX,
  NOTIFICATION_ID_AMAZON_REGEX,
  ORIGEM_NOTIFICACAO_AMAZON,
  PEDIDO_AMAZON_REGEX,
  TIPO_TAREFA_AMAZON,
  camposNotificacaoAmazon,
  contaIdAmazonSchema,
  notificacaoAmazonSchema,
  notificationIdAmazonSchema,
  origemNotificacaoAmazonSchema,
  pedidoAmazonSchema,
  sellerIdAmazonSchema,
  tarefaAmazonSchema,
  tipoTarefaAmazonSchema,
  type NotificacaoAmazon,
  type OrigemNotificacaoAmazon,
  type TarefaAmazon,
  type TipoTarefaAmazon,
} from './notificacaoAmazon';
export * from './importacaoPedidoAmazon';

// The per-attempt OAuth connect record (#821, #1034) — ONE shape shared by
// Mercado Livre, Melhor Envio and Mercado Pago. Admin-only and default-deny like
// `credenciaisIntegracao`: not DomainSchemas, not in ALL_DOMAINS; only the
// schema, the three metas and the types are public.
export {
  oauthStateSchema,
  oauthStateIntegracaoMeta,
  oauthStateIntFreteMeta,
  oauthStateMetodoPgtoMeta,
  type OauthState,
  type OauthStateSchema,
} from './oauthState';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the inbound webhook log,
  // like its Mercado Pago / WhatsApp siblings. Reached only through the Admin SDK.
  notificacaoStatusSchema,
  notificacaoMercadoLivreSchema,
  notificacaoMercadoLivreMeta,
  notificacaoResourceId,
  type NotificacaoStatus,
  type NotificacaoMercadoLivre,
} from './notificacaoMercadoLivre';
export {
  migracaoUptinMercadoLivreSchema,
  type MigracaoUptinVariacao,
} from './migracaoUptinMercadoLivre';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — pre-sale ML questions,
  // written only by the legacy backend. This app routes questions into
  // `chat`/`mensagem` instead (#532, #533).
  questionMercadoLivreSchema,
  questionMercadoLivreMeta,
  statusQuestionMercadoLivreSchema,
  STATUS_QUESTION_MERCADO_LIVRE,
  statusAnswerMercadoLivreSchema,
  STATUS_ANSWER_MERCADO_LIVRE,
  answerMercadoLivreSchema,
  fromMercadoLivreSchema,
  phoneMercadoLivreSchema,
  type QuestionMercadoLivre,
  type StatusQuestionMercadoLivre,
  type StatusAnswerMercadoLivre,
  type AnswerMercadoLivre,
  type FromMercadoLivre,
  type PhoneMercadoLivre,
} from './questionMercadoLivre';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the inbound webhook log,
  // mirrors notificacaoMercadoLivre above (#531).
  notificacaoMercadoPagoStatusSchema,
  notificacaoMercadoPagoSchema,
  type NotificacaoMercadoPagoStatus,
  type NotificacaoMercadoPago,
} from './notificacaoMercadoPago';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the failures-only Melhor
  // Envio order-status notification backlog (#681).
  notificacaoMelhorEnvioStatusSchema,
  notificacaoMelhorEnvioSchema,
  type NotificacaoMelhorEnvioStatus,
  type NotificacaoMelhorEnvio,
} from './notificacaoMelhorEnvio';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the inbound Shopee push
  // log, mirrors notificacaoMercadoPago above (Shopee master plan, step 3).
  notificacaoShopeeStatusSchema,
  notificacaoShopeeSchema,
  type NotificacaoShopeeStatus,
  type NotificacaoShopee,
} from './notificacaoShopee';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the failures-only backlog
  // of the Loja Integrada reads queue (master plan step 3). Bare: a combined
  // `{ schema, meta }` export would trip `registry.test.ts`.
  CONTA_ID_LI_REGEX,
  DATA_MODIFICACAO_LI_REGEX,
  NUMERO_PEDIDO_LI_REGEX,
  ORIGEM_NOTIFICACAO_LI,
  TIPO_TAREFA_LI,
  camposNotificacaoLi,
  contaIdLiSchema,
  dataModificacaoLiSchema,
  notificacaoLojaIntegradaSchema,
  numeroPedidoLiSchema,
  origemNotificacaoLiSchema,
  solicitacaoPedidoManualLiIdSchema,
  tipoTarefaLiSchema,
  type NotificacaoLojaIntegrada,
  type OrigemNotificacaoLi,
  type TipoTarefaLi,
} from './notificacaoLojaIntegrada';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the per-conta cursor,
  // lease and dedup state of the Loja Integrada order poller (master plan
  // step 3, PR 3-e). Bare: no Meta, never a combined `{ schema, meta }`.
  CURSOR_POLL_LI_REGEX,
  MARCA_DATA_ILEGIVEL_LI,
  cursorPollLiSchema,
  pollPedidosLojaIntegradaSchema,
  vistoPollLiSchema,
  type PollPedidosLojaIntegrada,
  type VistoPollLi,
} from './pollPedidosLojaIntegrada';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the per-conta cursor,
  // resumable drain, dedup and lease state of the Amazon backstop poll (master
  // plan step 4, PR 4-a). Bare: no Meta, never a combined `{ schema, meta }`.
  LAST_UPDATED_AFTER_POLL_AMAZON_REGEX,
  MARKETPLACE_IDS_POLL_AMAZON_REGEX,
  pendentePollAmazonSchema,
  pollPedidosAmazonSchema,
  type PendentePollAmazon,
  type PollPedidosAmazon,
} from './pollPedidosAmazon';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the "Importar todos os
  // anúncios" mass-import job/checkpoint doc (#621).
  importacaoMercadoLivreStatusSchema,
  IMPORTACAO_MERCADO_LIVRE_STATUS,
  massImportOptionsSchema,
  massImportFailureSchema,
  importacaoMercadoLivreSchema,
  type ImportacaoMercadoLivreStatus,
  type MassImportOptions,
  type MassImportFailure,
  type ImportacaoMercadoLivre,
} from './importacaoMercadoLivre';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the per-conta durable
  // cursor doc for the flag-gated order-backfill sweep (#360, Step 9 PR 4).
  // Bare schema+meta (perms 0n), not a DomainSchema — see the NOTE at the
  // bottom of backfillPedidosMercadoLivre.ts.
  backfillPedidosMercadoLivreSchema,
  backfillPedidosMercadoLivreMeta,
  type BackfillPedidosMercadoLivre,
} from './backfillPedidosMercadoLivre';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the per-conta durable
  // cursor doc for the flag-gated Shopee order-backfill sweep (master-plan
  // step 4, #1512). Bare schema+meta (perms 0n), not a DomainSchema — see the
  // NOTE at the bottom of backfillPedidosShopee.ts. ⚠️ Its clocks are
  // MILLISECONDS, unlike the ML pair above: apps/shopee keeps µs to its one
  // avisos module.
  backfillPedidosShopeeSchema,
  backfillPedidosShopeeMeta,
  type BackfillPedidosShopee,
} from './backfillPedidosShopee';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the per-conta durable
  // state doc for the flag-gated Shopee stock-sync sweeps (master-plan step 12,
  // #1520), twin of estoqueMercadoLivreSync below. Bare schema+meta (perms 0n),
  // not a DomainSchema — see the NOTE at the bottom of estoqueShopeeSync.ts.
  // ⚠️ Every stamp here is MILLISECONDS, unlike the ML twin's microseconds:
  // apps/shopee keeps microseconds to its one avisos module.
  modoVarreduraEstoqueSchema,
  MODO_VARREDURA_ESTOQUE,
  estoqueShopeeSyncSchema,
  estoqueShopeeSyncMeta,
  type ModoVarreduraEstoque,
  type EstoqueShopeeSync,
} from './estoqueShopeeSync';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the checkpoint/progress
  // doc for the Shopee "Importar todos os anúncios" mass-import job
  // (master-plan step 9, #1517), twin of importacaoMercadoLivre above. Bare
  // schema+meta (perms 0n), not a DomainSchema — see the NOTE at the bottom of
  // importacaoShopee.ts. ⚠️ Every stamp here is MILLISECONDS; the only SECONDS
  // are the two `…S` options, which are the wire's own unit.
  importacaoShopeeStatusSchema,
  IMPORTACAO_SHOPEE_STATUS,
  shopeeImportStatusSchema,
  SHOPEE_IMPORT_STATUS,
  SHOPEE_IMPORT_STATUS_PADRAO,
  OPCOES_IMPORTACAO_SHOPEE_PADRAO,
  importacaoShopeeOptionsSchema,
  shopeeImportacaoFalhaSchema,
  importacaoShopeeSchema,
  importacaoShopeeMeta,
  type ImportacaoShopeeStatus,
  type ShopeeImportStatus,
  type ImportacaoShopeeOptions,
  type ShopeeImportacaoFalha,
  type ImportacaoShopee,
} from './importacaoShopee';
export {
  importarPedidoShopeeInputSchema,
  orderSnImportacaoShopeeSchema,
  respostaImportarPedidoShopeeSchema,
  SHOPEE_PEDIDO_NAO_ENCONTRADO,
  STATUS_IMPORTACAO_PEDIDO_SHOPEE,
  type ImportarPedidoShopeeInput,
  type RespostaImportarPedidoShopee,
} from './importarPedidoShopeeDto';
export * from './importacaoAnuncioShopeeDto';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the per-conta durable
  // cursor doc for the WEEKLY Shopee settlement sweep (master-plan step 6,
  // #1514), which pages `get_escrow_list` and stamps `pagamento.liquidacao`.
  // Bare schema+meta (perms 0n), not a DomainSchema — see the NOTE at the
  // bottom of liquidacaoShopee.ts. ⚠️ Its clocks are MILLISECONDS like the
  // Shopee backfill cursor above, with ONE exception that names its unit:
  // `pendentes[].escrowReleaseTimeS` is the wire value in SECONDS.
  liquidacaoShopeeSchema,
  liquidacaoShopeeMeta,
  liquidacaoPendenteSchema,
  motivoPendenteShopeeSchema,
  MOTIVO_PENDENTE_SHOPEE,
  type LiquidacaoShopee,
  type LiquidacaoPendente,
  type MotivoPendenteShopee,
} from './liquidacaoShopee';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — application health
  // for the flag-gated `missed_feeds` backstop sweep (#812 / #1292). Bare schema+meta
  // (perms 0n), not a DomainSchema — see the NOTE at the bottom of
  // missedFeedsMercadoLivre.ts. Carries no cursor by design: ML's feed has no
  // time filter, so retention vs schedule period is what guarantees coverage.
  missedFeedsMercadoLivreSchema,
  missedFeedsStreamSchema,
  type MissedFeedsStream,
  missedFeedsMercadoLivreMeta,
  type MissedFeedsMercadoLivre,
} from './missedFeedsMercadoLivre';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the per-conta durable
  // state doc for the flag-gated ML stock-sync sweeps (Step 10). Bare
  // schema+meta (perms 0n), not a DomainSchema — see the NOTE at the bottom
  // of estoqueMercadoLivreSync.ts.
  estoqueMercadoLivreSyncSchema,
  estoqueMercadoLivreSyncMeta,
  type EstoqueMercadoLivreSync,
} from './estoqueMercadoLivreSync';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the manual "Atualizar
  // preços" bulk price-push job/checkpoint doc (Step 11 PR-C), mirrors
  // importacaoMercadoLivre above.
  envioPrecoMercadoLivreStatusSchema,
  ENVIO_PRECO_MERCADO_LIVRE_STATUS,
  envioPrecoFilaItemSchema,
  envioPrecoSkipSchema,
  envioPrecoFailureSchema,
  envioPrecoMercadoLivreSchema,
  type EnvioPrecoMercadoLivreStatus,
  type EnvioPrecoFilaItem,
  type EnvioPrecoSkip,
  type EnvioPrecoFailure,
  type EnvioPrecoMercadoLivre,
} from './envioPrecoMercadoLivre';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS, and deliberately exports no
  // `…Meta`) — the COMPLETE per-item report of one price-sync run, sharded under
  // the job doc. Same rationale as its parent above.
  envioPrecoResultadoSchema,
  ENVIO_PRECO_RESULTADO,
  envioPrecoFaseSchema,
  ENVIO_PRECO_FASE,
  linhaRelatorioEnvioPrecoSchema,
  relatorioEnvioPrecoSchema,
  relatorioEnvioPrecoShardId,
  relatorioEnvioPrecoRowKey,
  RELATORIO_ENVIO_PRECO_SHARD_SIZE,
  RELATORIO_ENVIO_PRECO_LINHAS_POR_PAGINA,
  RELATORIO_ENVIO_PRECO_ERRO_MAX,
  type EnvioPrecoResultado,
  type EnvioPrecoFase,
  type LinhaRelatorioEnvioPreco,
  type RelatorioEnvioPreco,
} from './relatorioEnvioPrecoMercadoLivre';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS, and deliberately exports no
  // `…Meta`) — the Shopee "Atualizar preços" account-wide price job (master-plan
  // step 13, #1521), twin of envioPrecoMercadoLivre above. Its fila holds
  // IDENTITIES, never prices, and its report binds the shared
  // relatorioEnvioPrecoSchema. ⚠️ Every stamp here is MILLISECONDS; `expiraEm`
  // is the TTL Date.
  envioPrecoShopeeStatusSchema,
  ENVIO_PRECO_SHOPEE_STATUS,
  envioPrecoShopeeModeloSchema,
  envioPrecoShopeeFilaItemSchema,
  envioPrecoShopeeSchema,
  type EnvioPrecoShopeeStatus,
  type EnvioPrecoShopeeModelo,
  type EnvioPrecoShopeeFilaItem,
  type EnvioPrecoShopee,
} from './envioPrecoShopee';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the persisted round-robin
  // cursor for the unreferenced-arquivo sweep (#234). Bare schema+meta
  // (perms 0n), not a DomainSchema — see the NOTE at the bottom of
  // arquivoOrphanSweepState.ts.
  ARQUIVO_ORPHAN_SWEEP_STATE_DOC_ID,
  arquivoOrphanSweepStateSchema,
  arquivoOrphanSweepStateMeta,
  type ArquivoOrphanSweepState,
} from './arquivoOrphanSweepState';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the inbound webhook log,
  // mirrors notificacaoMercadoPago above (#527). Bare schema+meta (perms 0n),
  // not a DomainSchema — see the NOTE at the bottom of notificacoesWhatsapp.ts.
  notificacoesWhatsappStatusSchema,
  notificacoesWhatsappSchema,
  notificacoesWhatsappMeta,
  type NotificacoesWhatsappStatus,
  type NotificacoesWhatsapp,
} from './notificacoesWhatsapp';

export {
  cargo,
  cargoSchema,
  cargoMeta,
  decodePermissoes,
  encodePermissoes,
  type Cargo,
} from './cargo';
export {
  cmun,
  cmunSchema,
  cmunMeta,
  cmunDocId,
  origemCmunSchema,
  ORIGEM_CMUN,
  type Cmun,
  type OrigemCmun,
} from './cmun';

export {
  usuario,
  usuarioSchema,
  effectiveUsuarioPermissoes,
  usuarioMeta,
  aggregatePermissoes,
  isSuperUserBits,
  SUPERUSER_MASK,
  type Usuario,
} from './usuario';
export {
  usuarioIdDaRef,
  refCanonicaDeUsuario,
  formasArmazenadasDaRefDeUsuario,
  COLECAO_USUARIOS,
  COLECAO_USUARIO_LEGADA,
} from './refDeUsuario';

export { deposito, depositoSchema, depositoMeta, type Deposito } from './deposito';

export {
  balanco,
  balancoSchema,
  balancoMeta,
  movimentoBalanco,
  movimentoBalancoSchema,
  movimentoBalancoMeta,
  relatorioBalanco,
  relatorioBalancoSchema,
  relatorioBalancoMeta,
  itemRelatorioBalancoSchema,
  finalizacaoBalancoSchema,
  estadoBalancoSchema,
  estadoBalanco,
  balancoAceitaLancamento,
  podeFinalizarBalanco,
  relatorioBalancoShardId,
  RELATORIO_BALANCO_SHARD_SIZE,
  ESTADO_BALANCO,
  ESTADO_BALANCO_VALUES,
  ESTADO_BALANCO_LABELS,
  ESTADO_BALANCO_VISIVEL_LABELS,
  type Balanco,
  type EstadoBalanco,
  type EstadoBalancoVisivel,
  type FinalizacaoBalanco,
  type MovimentoBalanco,
  type RelatorioBalanco,
  type ItemRelatorioBalanco,
} from './balanco';

export {
  grupoDeVariacoes,
  grupoDeVariacoesSchema,
  grupoDeVariacoesMeta,
  varianteSchema,
  externalVariacaoLinkSchema,
  tipoVariacaoSchema,
  TIPO_VARIACAO,
  TIPO_VARIACAO_LABELS,
  type GrupoDeVariacoes,
  type Variante,
  type ExternalVariacaoLink,
  type TipoVariacao,
} from './grupoDeVariacoes';

export {
  tabelaDeMedidas,
  tabelaDeMedidasSchema,
  tabelaDeMedidasMeta,
  lerRefTabelaDeMedidas,
  type RefTabelaDeMedidas,
  type TabelaDeMedidas,
} from './tabelaDeMedidas';

export {
  mlSizeChartRowSchema,
  mlSizeChartSchema,
  mlSizeChartWriteSchema,
  mlSizeChartsForContaSchema,
  guiasDeTodasAsContas,
  mlSizeChartsForConta,
  resolveSizeChart,
  type MlSizeChart,
  type MlSizeChartRow,
  type ScoringAttribute,
  type SizeChartMiss,
  type SizeChartResolution,
} from './tabelaDeMedidasMercadoLivre';
export {
  mlSizeChartSyncRequestSchema,
  type MlSizeChartSyncRequest,
} from './tabelaDeMedidasMercadoLivre';
export { medidasParaCliente, type TabelaParaCliente } from './medidasParaCliente';

// Shopee size charts (step 18, #1526): the stored entry, its read slice and THE
// selection rule publish and `/medidas` both call (#1369 — one copy).
export {
  entradaTabelaShopeeSchema,
  MOTIVO_ENTRADA_SHOPEE_ILEGIVEL,
  ESTADO_LISTA_SHOPEE,
  MOTIVO_SEM_TABELA_SHOPEE,
  lerEntradasShopeeDaConta,
  indiceDaEntradaShopee,
  resolverEntradaShopee,
  type EntradaTabelaShopee,
  type MotivoEntradaShopeeIlegivel,
  type EstadoListaShopee,
  type LinhaEntradaShopee,
  type LeituraEntradasShopee,
  type MotivoSemTabelaShopee,
  type ResolucaoEntradaShopee,
} from './tabelaDeMedidasShopee';

// …and the ONE projection of a `get_size_chart_detail` answer, parsed by the
// `apps/shopee` route test and by `apps/web` alike (never mirrored).
export {
  SHOPEE_SIZE_CHART_INPUT_TYPE,
  TIPO_CELULA_TABELA_SHOPEE,
  PROBLEMA_TABELA_SHOPEE,
  celulaTabelaShopeeSchema,
  colunaTabelaShopeeSchema,
  problemaTabelaShopeeSchema,
  tabelaShopeeProjetadaSchema,
  projetarTabelaShopee,
  ecoDivergenteTabelaShopee,
  type CelulaTabelaShopee,
  type ColunaTabelaShopee,
  type ProblemaTabelaShopee,
  type TabelaShopeeProjetada,
  type CelulaTabelaShopeeEntrada,
  type ColunaTabelaShopeeEntrada,
  type DetalheTabelaShopeeEntrada,
} from './tabelaDeMedidasShopeeProjecao';

// …and the two size-chart ROUTE envelopes, declared once: the `apps/shopee`
// routes build their 200s against them and `apps/web` parses with them.
export {
  tabelaMedidasLinhaDtoSchema,
  listaTabelasMedidasDtoSchema,
  detalheTabelaMedidasDtoSchema,
  type TabelaMedidasLinhaDto,
  type ListaTabelasMedidasDto,
  type DetalheTabelaMedidasDto,
} from './tabelaDeMedidasShopeeDto';

// The Shopee TAXONOMY route envelopes (#1911, P2), declared once like the
// size-chart ones above: the `apps/shopee` taxonomy routes build their 200s
// against them, for `apps/web` to parse with — including the `/medidas` slice
// of the limits answer, DERIVED from the whole one. Not a collection, so no
// `registry.ts` entry.
export {
  categoriaResumoDtoSchema,
  categoriaNoDtoSchema,
  respostaCategoriasShopeeSchema,
  atributoInfoDtoSchema,
  atributoValorDtoSchema,
  atributoDtoSchema,
  respostaAtributosShopeeSchema,
  faixaDtoSchema,
  gtinLimitDtoSchema,
  limitesDescricaoEstendidaDtoSchema,
  limitesDeItemDtoSchema,
  limitesDeKitDtoSchema,
  respostaLimitesDoItemShopeeSchema,
  respostaLimitesTabelaMedidasShopeeSchema,
  marcaDtoSchema,
  respostaMarcasShopeeSchema,
  variacaoOpcaoDtoSchema,
  variacaoGrupoDtoSchema,
  variacaoDtoSchema,
  respostaVariacoesShopeeSchema,
  recomendacaoDtoSchema,
  respostaRecomendacaoCategoriaShopeeSchema,
  type CategoriaResumoDto,
  type CategoriaNoDto,
  type RespostaCategoriasShopee,
  type AtributoInfoDto,
  type AtributoValorDto,
  type AtributoDto,
  type RespostaAtributosShopee,
  type FaixaDto,
  type GtinLimitDto,
  type LimitesDescricaoEstendidaDto,
  type LimitesDeItemDto,
  type LimitesDeKitDto,
  type RespostaLimitesDoItemShopee,
  type RespostaLimitesTabelaMedidasShopee,
  type MarcaDto,
  type RespostaMarcasShopee,
  type VariacaoOpcaoDto,
  type VariacaoGrupoDto,
  type VariacaoDto,
  type RespostaVariacoesShopee,
  type RecomendacaoDto,
  type RespostaRecomendacaoCategoriaShopee,
  categoriaEncontradaDtoSchema,
  respostaBuscaCategoriasShopeeSchema,
  type CategoriaEncontradaDto,
  type RespostaBuscaCategoriasShopee,
} from './taxonomiaShopeeDto';

// The Shopee pickers' ONE text-search fold (category search + brand filter).
export {
  dobrarTextoBuscaShopee,
  termosDaBuscaShopee,
  correspondeABuscaShopee,
} from './buscaTextoShopee';

// The Shopee CHANNELS route envelope (#1911, P15), declared once like the
// taxonomy ones above: `apps/shopee`'s `canais` route builds its 200 against it
// and `apps/web` (P16) parses with it. Not a collection, so no `registry.ts`
// entry.
export {
  motivoIndisponivelCanalShopeeSchema,
  MOTIVO_INDISPONIVEL_CANAL_SHOPEE,
  canalDaLojaShopeeDtoSchema,
  respostaCanaisShopeeSchema,
  type MotivoIndisponivelCanalShopee,
  type CanalDaLojaShopeeDto,
  type RespostaCanaisShopee,
} from './logisticaShopeeDto';

// …and THE band check + text resolution the publisher applies to a listing's
// name and description — the draft editor's counter and pendências call the
// same functions (#1369 — one copy).
export {
  textoUtilizavelShopee,
  dentroDaFaixaShopee,
  descreverFaixaShopee,
  textoNaFaixaShopee,
  tituloDoAnuncioShopee,
  descricaoDoAnuncioShopee,
  type TextoNaFaixaShopee,
} from './faixaShopee';

// …and THE listing-attribute rules (#1911, D9, P6): one decoder for the three
// stored shapes (always answering the request shape), the draft write's
// schema, the visible-given-values walk and the validator the publisher and
// the draft editor both decide with (#1369 — one copy), and what a publish
// SENDS (a read-form date converted through the one date convention).
export {
  lerAtributosArmazenadosShopee,
  atributosParaRequisicaoShopee,
  atributoShopeeRequisicaoSchema,
  atributosShopeeRequisicaoSchema,
  tipoDeEntradaShopee,
  atributosVisiveisShopee,
  validarAtributosShopee,
  atributosParaGravarShopee,
  atributosParaEnvioShopee,
  decimalShopeeDaTela,
  decimalShopeeParaTela,
  lerDataDeAtributoShopee,
  timestampDeDataShopee,
  origemValorAtributoShopeeSchema,
  ORIGEM_VALOR_ATRIBUTO_SHOPEE,
  motivoDescarteAtributoShopeeSchema,
  MOTIVO_DESCARTE_ATRIBUTO_SHOPEE,
  tipoProblemaAtributoShopeeSchema,
  TIPO_PROBLEMA_ATRIBUTO_SHOPEE,
  INPUT_TYPE_ATRIBUTO_SHOPEE,
  INPUT_VALIDATION_TYPE_ATRIBUTO_SHOPEE,
  FORMAT_TYPE_COM_UNIDADE_SHOPEE,
  DATE_FORMAT_TYPE_ATRIBUTO_SHOPEE,
  MSG_PERSONALIZADO_SEM_NOME_ATRIBUTO_SHOPEE,
  MSG_NOME_EM_VALOR_DA_LISTA_ATRIBUTO_SHOPEE,
  MSG_ATRIBUTO_REPETIDO_SHOPEE,
  type ValorAtributoShopee,
  type AtributoShopeeRequisicao,
  type OrigemValorAtributoShopee,
  type ValorAtributoLidoShopee,
  type AtributoLidoShopee,
  type MotivoDescarteAtributoShopee,
  type DescarteAtributoShopee,
  type AtributosLidosShopee,
  type EntradaAtributoShopee,
  type ArvoreAtributosShopee,
  type AtributoVisivelShopee,
  type DataDeAtributoShopee,
  type TipoProblemaAtributoShopee,
  type ProblemaAtributoShopee,
} from './atributosShopee';
export * from './marcaShopee'; // #1911 P9: typed brandshopee rows + THE reader (rules: integracao.ts)

export {
  listaDePrecos,
  listaDePrecosSchema,
  listaDePrecosMeta,
  formulaCalculoPrecoSchema,
  formulasPorCategoriaSchema,
  faixaTaxaFixaPesoSchema,
  type ListaDePrecos,
  type FormulaCalculoPreco,
  type FormulasPorCategoria,
  type FaixaTaxaFixaPeso,
} from './listaDePrecos';

export {
  operacao,
  operacaoSchema,
  operacaoMeta,
  tipoNFeSchema,
  finNFeOperacaoSchema,
  indPresOperacaoSchema,
  indIntermedOperacaoSchema,
  TIPO_NFE,
  IND_PRES_OPERACAO,
  IND_INTERMED_OPERACAO,
  TIPO_NFE_LABELS,
  FIN_NFE_OPERACAO,
  FIN_NFE_OPERACAO_LABELS,
  TP_NF_CREDITO,
  TP_NF_CREDITO_LABELS,
  TP_NF_DEBITO,
  TP_NF_DEBITO_LABELS,
  tpNFCreditoSchema,
  tpNFDebitoSchema,
  IND_PRES_OPERACAO_LABELS,
  IND_INTERMED_OPERACAO_LABELS,
  type Operacao,
  type TipoNFe,
  type FinNFeOperacao,
  type TpNFCredito,
  type TpNFDebito,
  type IndPresOperacao,
  type IndIntermedOperacao,
} from './operacao';

export {
  historicoModificacaoOperacao,
  historicoModificacaoOperacaoMeta,
} from './operacaoHistoricoModificacoes';

export {
  motivoIncidente,
  motivoIncidenteSchema,
  motivoIncidenteMeta,
  type MotivoIncidente,
} from './motivoIncidente';

export {
  filial,
  filialSchema,
  filialFormSchema,
  refineFilialCnpj,
  filialMeta,
  type Filial,
} from './filial';

export {
  certificadoSecretoSchema,
  certificadoSecretoMeta,
  certificadoFilialInfoSchema,
  encryptedBlobSchema,
  CERTIFICADO_SECRETO_PATH,
  CERTIFICADO_SECRETO_DOC_ID,
  CERTIFICADO_CACHE_TTL_MS,
  type CertificadoSecreto,
  type CertificadoFilialInfo,
  type EncryptedBlob,
} from './certificadoFilial';

export {
  bandeiraCartao,
  bandeiraCartaoSchema,
  bandeiraCartaoMeta,
  bandeiraSchema,
  BANDEIRA,
  BANDEIRA_LABELS,
  type BandeiraCartao,
  type Bandeira,
  bandeiraDoNomeDaMarca,
  type BandeiraDaMarca,
} from './bandeiraCartao';
export {
  FORMAS_COM_CARTAO_MARKETPLACE,
  cartaoMarketplace,
  cnpjInstituicaoUtilizavel,
  type CartaoMarketplace,
  type EntradaCartaoMarketplace,
} from './cartaoMarketplace';

export * from './simplesNacional';
export {
  ANEXO_SIMPLES,
  ANEXO_SIMPLES_LABELS,
  APURACAO_ESTADO,
  SIMPLES_NACIONAL_CONFIG_DOC_ID,
  anexoSimplesSchema,
  apuracaoEstadoSchema,
  apuracaoSimples,
  apuracaoSimplesMeta,
  apuracaoSimplesSchema,
  simplesNacionalConfig,
  simplesNacionalConfigMeta,
  simplesNacionalConfigSchema,
  type AnexoSimplesWire,
  type ApuracaoEstado,
  type ApuracaoSimples,
  type SimplesNacionalConfig,
} from './simplesNacionalConfig';

export {
  nfe,
  nfeSchema,
  nfeMeta,
  estadoNFeSchema,
  ESTADO_NFE,
  ESTADO_NFE_LABELS,
  ESTADOS_FINAIS_NFE,
  isEstadoFinalNFe,
  nfeImprimivel,
  envioSemResposta,
  motivoNaoDesvincularNfe,
  pedidoCopiaDesvinculoId,
  PEDIDO_COPIA_DESVINCULO_PREFIXO,
  CHAVE_NFE_REGEX,
  nfeTotaisSchema,
  nfeTotaisRtcSchema,
  type NFeTotais,
  type NFeTotaisRtc,
  type NotaFiscalEletronica,
  type EstadoNFe,
} from './nfe';

export {
  chaveAcessoValida,
  decomporChaveAcesso,
  dvChaveAcesso,
  type ChaveAcessoDecomposta,
} from './chaveAcesso';

export {
  extractTpAmb,
  extractChaveNfeProc,
  decideNfeUploadDispatch,
  decideNfeSaleUploadDispatch,
  decideNfeUploadTransition,
  finalidadeDaNfeProc,
  type FinalidadeDaNfeProc,
  type NfeSaleUploadDispatch,
  type NfeUploadDispatch,
  type NfeUploadTransition,
} from './nfeEnvioCanal';

export {
  lerIbsCbsSimplesDoProc,
  lerItensDoProc,
  type IbsCbsSimplesNoDet,
  type ItemDoProc,
} from './nfeProc';

export {
  nfeConfig,
  nfeConfigSchema,
  nfeConfigMeta,
  ambienteNFEschema,
  contingenciaModoSchema,
  AMBIENTE_NFE,
  CONTINGENCIA_MODO,
  type NFeConfig,
  type AmbienteNFE,
  type ContingenciaModo,
} from './nfeConfig';

export {
  enviNfeMsg,
  enviNfeMsgSchema,
  enviNfeMsgMeta,
  estadoEnviNFeMsgSchema,
  ESTADO_ENVI_NFE_MSG,
  type EnviNFeMsg,
  type EstadoEnviNFeMsg,
} from './enviNfeMsg';

export {
  inutNumeracao,
  inutNumeracaoSchema,
  inutNumeracaoMeta,
  inutilizacaoSeAplica,
  motivoInutilizacaoNaoSeAplica,
  type InutNumeracao,
} from './inutilizacaoNumeracao';

export {
  cartaCorrecao,
  cartaCorrecaoSchema,
  cartaCorrecaoMeta,
  type CartaCorrecao,
} from './cartaCorrecao';
export {
  NSEQ_EVENTO_CCE_MAX,
  ocupaSequencia,
  proximaSequenciaCce,
  sequenciaCce,
} from './cartaCorrecaoSequencia';

export {
  impostoProduto,
  impostoProdutoSchema,
  impostoProdutoMeta,
  operacaoIdFromImpostoRef,
  refDaOperacaoDoImposto,
  type ImpostoProduto,
} from './impostoProduto';

export {
  impostoCategoria,
  impostoCategoriaSchema,
  impostoCategoriaMeta,
  type ImpostoCategoria,
} from './impostoCategoria';

export {
  regraImposto,
  regraImpostoSchema,
  regraImpostoMeta,
  type RegraImposto,
} from './regraImposto';

// Tributary config schemas (ICMS/IPI/PIS/COFINS/ISSQN/retenção + RTC IBS/CBS/IS).
// Single source of truth, browser-safe; the NF-e tribute engine re-exports them.
export {
  // Dados Gerais folds shared by storage and the imposto editor (#466).
  nveFromScalar,
  indEscalaFromScalar,
  nveCarriesValue,
  // enums
  crtSchema,
  csosnSchema,
  cstSchema,
  modBCSchema,
  modBCSTSchema,
  motDesICMSSchema,
  origemSchema,
  cstPisCofinsSchema,
  cstIpiSchema,
  indISSSchema,
  indIncentivoSchema,
  IPI_TRIB_CSTS,
  // enum member constants
  CRT,
  CSOSN,
  CST,
  MOD_BC,
  MOD_BCST,
  ORIGEM,
  CST_PIS_COFINS,
  CST_IPI,
  IND_ISS,
  IND_INCENTIVO,
  // ICMS sub-configs (SN + Regime Normal)
  confICMSSN101Schema,
  confICMSSN201Schema,
  confICMSSN202ou203Schema,
  confICMSSN500Schema,
  confICMSSN900Schema,
  confICMS00Schema,
  confICMS10Schema,
  confICMS20Schema,
  confICMS30Schema,
  confICMS404150Schema,
  confICMS51Schema,
  confICMS60Schema,
  confICMS70Schema,
  confICMS90Schema,
  configuracaoICMSSchema,
  // PIS / COFINS / IPI / ISSQN / retenção
  confPISSchema,
  confCOFINSSchema,
  configuracaoPISSTSchema,
  configuracaoIPISchema,
  configuracaoISSQNSchema,
  retencaoSchema,
  // RTC (IBS/CBS/IS)
  configuracaoISRtcSchema,
  configuracaoIBSCBSSchema,
  configuracaoISRtcDraftSchema,
  configuracaoIBSCBSDraftSchema,
  configuracaoIBSCBSDraftPersistidoSchema,
  // canonical per-item Imposto
  impostoSchema,
  impostoPersistidoSchema,
  normalizeNCM,
  // label maps
  ORIGEM_PRODUTO_LABELS,
  CRT_LABELS,
  CSOSN_LABELS,
  CST_ICMS_LABELS,
  MOD_BC_LABELS,
  MOD_BCST_LABELS,
  MOT_DES_ICMS_LABELS,
  CST_PIS_COFINS_LABELS,
  CST_IPI_LABELS,
  IND_ISS_LABELS,
  IND_INCENTIVO_LABELS,
  // types
  type Crt,
  type Csosn,
  type Cst,
  type ModBC,
  type ModBCST,
  type MotDesICMS,
  type Origem,
  type CstPisCofins,
  type CstIpi,
  type IndISS,
  type IndIncentivo,
  type ConfICMSSN101,
  type ConfICMSSN201,
  type ConfICMSSN202ou203,
  type ConfICMSSN500,
  type ConfICMSSN900,
  type ConfICMS00,
  type ConfICMS10,
  type ConfICMS20,
  type ConfICMS30,
  type ConfICMS404150,
  type ConfICMS51,
  type ConfICMS60,
  type ConfICMS70,
  type ConfICMS90,
  type ConfiguracaoICMS,
  type ConfPIS,
  type ConfCOFINS,
  type ConfiguracaoPISST,
  type ConfiguracaoIPI,
  type ConfiguracaoISSQN,
  type Retencao,
  type ConfiguracaoISRtc,
  type ConfiguracaoIBSCBS,
  type ConfiguracaoISRtcDraft,
  type ConfiguracaoIBSCBSDraft,
  type Imposto,
  type ImpostoPersistido,
} from './imposto/tribute';

export {
  // The nota's per-field operação fallback + cEAN rule, shared with the
  // marketplaces' fiscal registration (#745).
  camposProdutoFiscal,
  gtinFiscal,
  type CamposProdutoFiscal,
  type OperacaoCamposFiscais,
} from './imposto/camposProdutoFiscal';

export {
  // The emission rules a tax config must satisfy, as verdicts: the NF-e engine
  // throws from them, and the web imposto editor can check them before a save
  // (#1655).
  CRTS_SIMPLES_NACIONAL,
  ehCrtSimplesNacional,
  usaIssqn,
  SUBCONFIGS_ICMS_SN,
  SUBCONFIG_POR_CSOSN,
  GRUPO_XSD_FCP_ST,
  GRUPOS_XSD_ICMSSN500,
  GRUPOS_XSD_ICMSSN900,
  GRUPOS_XSD_POR_SUBCONFIG,
  vereditoIcmsSn,
  ALIQUOTA_PIS_COFINS_LIMITE,
  vereditoPisCofins,
  vereditoIsRtc,
  type CrtSimplesNacional,
  type SubConfigIcmsSn,
  type GrupoXsd,
  type GrupoXsdIncompleto,
  type IcmsSnEmitivel,
  type VereditoIcmsSn,
  type CstPisCofinsAliq,
  type CstPisCofinsQtde,
  type CstPisCofinsNT,
  type CstPisCofinsOutr,
  type BasePisCofinsOutr,
  type VereditoPisCofins,
  type VereditoIsRtc,
} from './imposto/regrasDeEmissao';

export {
  // Those verdicts in pt-BR, behind the engine's own impostoSchema tier gate —
  // what the web refuses to save because the NF-e engine would refuse to emit
  // it (#1655).
  problemasDeEmissaoDoImposto,
  issuesDeEmissaoDasLinhas,
  type ProblemaDeEmissao,
} from './imposto/problemasDeEmissao';

export {
  // RTC Anexo III — cClassTrib + CST IBS/CBS tables with indicators + validator (#333)
  CCLASSTRIB_PROVENIENCIA,
  CCLASSTRIB_TABELA,
  CST_IBSCBS_CODES,
  CST_IBSCBS_LABELS,
  CST_IBSCBS_TABELA,
  IND_CCLASSTRIB,
  IND_CST_IBSCBS,
  TIPO_ALIQUOTA_RTC,
  TIPO_ALIQUOTA_RTC_LABELS,
  cClassTribCodesForCst,
  cClassTribDescricao,
  cClassTribEntriesForCst,
  cClassTribEntry,
  cstClassTribStructurallyValid,
  cstIbsCbsEntry,
  validateCstClassTrib,
  type CClassTribEntry,
  type CstClassTribValidation,
  type CstIbsCbsEntry,
  type IndicadorCClassTrib,
  type IndicadorCstIbsCbs,
  type ProvenienciaTabelaRtc,
  type TipoAliquotaRtc,
} from './imposto/cclasstrib';

export {
  // NT 2025.002 document rules shared by the pedido editor and the emission pre-flight (#330)
  REGRA_DOCUMENTO,
  REGRAS_DOCUMENTO,
  SEVERIDADE_VIOLACAO,
  bloqueiaEmissao,
  descreverViolacaoDocumento,
  tipoAindaNaoEmitido,
  violacoesDaOperacao,
  violacoesDoDocumento,
  type AjusteRtcEntrada,
  type DfeReferenciadoEntrada,
  type EntradaRegrasDocumento,
  type EntradaRegrasOperacao,
  type ItemRegrasDocumento,
  type RegraDocumento,
  type SeveridadeViolacao,
  type ViolacaoDocumento,
} from './imposto/regrasDoDocumento';

export {
  // Nota de crédito / débito (finNFe 5/6, NT 2025.002) — tipo bindings and item tax groups (#330)
  CCLASSTRIB_DO_TP_NF_CREDITO,
  CCLASSTRIB_DO_TP_NF_DEBITO,
  COMPETENCIA_AAAA_MM,
  GRUPO_AJUSTE_RTC,
  MODO_GRUPOS_IMPOSTO,
  TP_NF_DEBITO_BLOQUEADOS,
  cClassTribCompativelComTipo,
  cClassTribDoTipo,
  cClassTribVinculadoATipoDeNota,
  grupoDeAjusteDoTipo,
  grupoExigeCompetencia,
  modoGruposImposto,
  tpNFDebitoBloqueadoPelaSefaz,
  type GrupoAjusteRtc,
  type ModoGruposImposto,
  type TipoNotaAjuste,
} from './imposto/notaCreditoDebito';

export {
  // NT 2025.002 ide/emit fields beyond the tax groups — dPrevEntrega, ISUFEmit (#331)
  ISUF_EMIT_REGEX,
  MUNICIPIOS_SUFRAMA_EMITENTE,
  dPrevEntregaParaEmissao,
  somarMeses,
} from './imposto/ideRtc';

export {
  // RTC Anexo IV — cCredPres (#333)
  CCREDPRES_PROVENIENCIA,
  CCREDPRES_TABELA,
  TRIBUTO_CREDITO_PRESUMIDO,
  cCredPresEntry,
  type CCredPresEntry,
  type TributoCreditoPresumido,
} from './imposto/ccredpres';

export {
  arquivo,
  arquivoSchema,
  arquivoMeta,
  filetypeSchema,
  filetypeFromMime,
  normalizeContentType,
  externalIdSchema,
  FILETYPE,
  FILETYPE_VALUES,
  ARQUIVOS_COLLECTION,
  type Arquivo,
  type Filetype,
  type ExternalId,
} from './storage/arquivo';
export { arquivoIdDaRefDeMidia } from './storage/refDeMidia';

export {
  STORAGE_ROOT,
  PRODUTO_SUBDIR,
  PRODUCT_IMAGE_VARIANTS,
  DERIVATIVE_EXT,
  productOriginalPath,
  productDerivativePath,
  ownedDerivativePath,
  productVideoPath,
  productAnexoPath,
  mediaPath,
  whatsappArquivoId,
  whatsappMediaPath,
  chatArquivoId,
  chatMediaPath,
  tabMediOriginalPath,
  ownedArquivoId,
  productArquivoId,
  tabMediArquivoId,
  derivativeArquivoId,
  parseOwnedOriginalPath,
  isWatchedOriginal,
  parseProductMediaDir,
  parseOwnedMediaDir,
  parseMensagemMediaDir,
  isDerivativeName,
  firebaseDownloadUrl,
  arquivoObjectName,
  normalizeName,
  type VariantSpec,
  type ParsedOwnedOriginalPath,
  type ProductMediaKind,
  type ParsedProductMediaDir,
  type MediaOwnerCollection,
  type ParsedOwnedMediaDir,
  type MensagemMediaKind,
  type ParsedMensagemMediaDir,
} from './storage/storagePaths';

export {
  MENSAGEM_ARQUIVO_REF_FIELDS,
  extractMensagemArquivoIds,
  mensagemArquivoRefValues,
  type MensagemArquivoRefField,
} from './mensagemArquivoRefs';

export {
  buildFotoRefs,
  buildFotoRefsFromArquivoId,
  buildOriginalFotoRef,
  deriveFotosArquivosIds,
  fotoSchema,
  type Foto,
  type FotoRefs,
} from './storage/foto';
export {
  videoSchema,
  videoFormatoSchema,
  VIDEO_FORMATO,
  type Video,
  type VideoFormato,
} from './storage/video';

export {
  aviso,
  avisoSchema,
  avisoMeta,
  avisosLeituraSchema,
  AVISOS_LEITURA_COLLECTION_PATH,
  AVISOS_LEITURA_MAX_LIDOS,
  urlInternaAvisoSchema,
  tipoAvisoSchema,
  severidadeAvisoSchema,
  canalAvisoSchema,
  TIPO_AVISO,
  TIPO_AVISO_LABELS,
  SEVERIDADE_AVISO,
  SEVERIDADE_AVISO_LABELS,
  CANAL_AVISO,
  CANAL_AVISO_LABELS,
  ROTAS_AVISO,
  pendenciaReclamacaoSchema,
  PENDENCIA_RECLAMACAO,
  motivoImportacaoParadaLiSchema,
  MOTIVO_IMPORTACAO_PARADA_LI,
  motivoImportacaoParadaAmazonSchema,
  MOTIVO_IMPORTACAO_PARADA_AMAZON,
  motivoPedidoAmazonSchema,
  MOTIVO_PEDIDO_AMAZON,
  motivoContaAmazonSchema,
  MOTIVO_CONTA_AMAZON,
  motivoEntregaComProblemaSchema,
  MOTIVO_ENTREGA_COM_PROBLEMA,
  motivoPedidoContestadoLiSchema,
  MOTIVO_PEDIDO_CONTESTADO_LI,
  motivoFreteNaoSuportadoLiSchema,
  MOTIVO_FRETE_NAO_SUPORTADO_LI,
  motivoReversaoComEtiquetaLiSchema,
  MOTIVO_REVERSAO_COM_ETIQUETA_LI,
  motivoRastreioDivergenteLiSchema,
  MOTIVO_RASTREIO_DIVERGENTE_LI,
  motivoCategoriaSemVinculoLiSchema,
  MOTIVO_CATEGORIA_SEM_VINCULO_LI,
  motivoEstoqueVinculoLiSchema,
  MOTIVO_ESTOQUE_VINCULO_LI,
  MAX_AMOSTRA_AVISO_ESTOQUE_LI,
  motivoPrecoRecusadoLiSchema,
  MOTIVO_PRECO_RECUSADO_LI,
  motivoPrecoParadoLiSchema,
  MOTIVO_PRECO_PARADO_LI,
  MAX_AMOSTRA_AVISO_PRECO_LI,
  situacaoAnuncioForaDaSincronizacaoSchema,
  SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO,
  chaveDeAviso,
  avisoNaoLido,
  entradaDeLeitura,
  marcarTodosComoLidos,
  urlExternaSegura,
  rotaInternaSegura,
  type Aviso,
  type AvisosLeitura,
  type UrlInternaAviso,
  type TipoAviso,
  type SeveridadeAviso,
  type CanalAviso,
  type ChaveAvisoInput,
  type RotaAvisoKey,
  type PendenciaReclamacao,
  type MotivoImportacaoParadaLi,
  type MotivoImportacaoParadaAmazon,
  type MotivoPedidoAmazon,
  type MotivoContaAmazon,
  type MotivoEntregaComProblema,
  type MotivoPedidoContestadoLi,
  type MotivoFreteNaoSuportadoLi,
  type MotivoReversaoComEtiquetaLi,
  type MotivoRastreioDivergenteLi,
  type MotivoCategoriaSemVinculoLi,
  type MotivoEstoqueVinculoLi,
  type MotivoPrecoRecusadoLi,
  type MotivoPrecoParadoLi,
  type SituacaoAnuncioForaDaSincronizacao,
} from './aviso';
export * from './problemaAnuncio';
export * from './shared/inicio';
export * from './shared/vendasPeriodo';

// Firestore's storage formula (the 1 MiB document limit's own measure): the stock reconcile's byte
// budgets (`apps/loja-integrada`, which adds the Admin SDK's value types) and the import job's size
// pins in this package's tests. Pure. Not a collection, so no `registry.ts` entry; a star export
// for the fold-inventory's raw-text reason above.
export * from './shared/bytesFirestore';
export { isHttpUrl } from './shared/httpUrl';
export {
  mercadoLivreRastreioResultSchema,
  type MercadoLivreRastreioResult,
} from './rastreioMercadoLivre';
export {
  mercadoLivreImportarPedidoInputSchema,
  mercadoLivreImportarPedidoResultSchema,
  type MercadoLivreImportarPedidoInput,
  type MercadoLivreImportarPedidoResult,
} from './importarPedidoMercadoLivre';

// The ONE copy of the Shopee `return_sn` shape (step 17, #1525) — the push
// parser, the reclamação routes and the web mount all read it. Not a collection,
// so no `registry.ts` entry; outside `pedido/`, so no NF-e live run.
export { RETURN_SN_SHOPEE_MAX, ehReturnSnShopee } from './devolucaoShopee';

// "Auditar devolução no marketplace": the verdict block the ML/Shopee backends
// write on the origin pedido's audit incidente and the web reads, its deterministic
// id and the stub the devolução's creation transaction writes (#1369 — one copy).
// Not a collection, so no `registry.ts` entry; outside `pedido/`, so no NF-e live run.
export * from './auditoriaDevolucao';

// The ONE Shopee native-kit recipe module (step 19, #1527): ERP componentesKit ⇄
// Shopee component_list, THE recipe fold, the bounds and the L4 aviso decision —
// the kit arms, step 9's import, the recipe trigger and the web all call it
// (#1369). Not a collection, so no `registry.ts` entry. A star export on purpose:
// the fold-inventory scan greps raw text, so a listed barrel would need a row.
export * from './receitaKitShopee';

// The Loja Integrada freight `mapa` rules (step 20, #1826): the shipping-method
// key, the "mapped" target id, the raw presence read, the appended row and the
// target tipos — the importer, the conta screen and the window pass all call
// them (#1369). Since step 15 (#1825) also the label half of the route resolver
// and its guards. Not a collection, so no `registry.ts` entry. A star export on
// purpose: the fold-inventory scan greps raw text, so a listed barrel would need
// a row.
export * from './mapaFreteLojaIntegrada';

// The Loja Integrada label step (step 15, #1825): the paid re-check's verdict,
// wire contract, situação labels and order-id preimage; the label routing route's
// wire contract; and the checkout's retirada hand-off rule, shared by phase 2 and
// that route. Not collections, so no `registry.ts` entry; outside `pedido/` and
// `shared/frete.ts`, so no NF-e live run. Star exports, for the same raw-text
// reason as above.
export * from './conferenciaPagamentoLojaIntegrada';
export * from './rotaEtiquetaLojaIntegrada';
export * from './faseRetirada';

// Admin-only / default-deny (NOT in ALL_DOMAINS) — the failures-only backlog of
// the Loja Integrada WRITES queue (master plan step 7: the status write-back).
// Bare: no Meta, never a combined `{ schema, meta }`, so `registry.test.ts` sees
// nothing to register.
export * from './notificacaoEscritaLojaIntegrada';

// Admin-only / default-deny (NOT in ALL_DOMAINS) — the Loja Integrada stock sync
// (master plan step 12, PR 12-a): the per-conta cursor, snapshot and kits map, the
// daily reconcile's run document, and the stock tasks' ids-only payloads. Bare: no
// Meta, never a combined `{ schema, meta }`, so `registry.test.ts` sees nothing to
// register and the rules generator emits nothing.
export * from './sincEstoqueLojaIntegrada';
export * from './reconcileEstoqueLojaIntegrada';
export * from './tarefaEstoqueLojaIntegrada';

// The Loja Integrada stock sync's ERP-side READERS (master plan step 12): the stock path, the
// conta's depósito and its two stored forms, the canonical-wins record resolution and the
// conta's link verdict on one produto. Pure; moved out of `apps/loja-integrada` (which
// re-exports them) so a `tools/migrations` audit reads the identical answers. Not a collection,
// so no `registry.ts` entry; a star export for the fold-inventory's raw-text reason above.
export * from './estoqueErpLojaIntegrada';

// The Loja Integrada stock sync's two OPERATOR routes (master plan step 12, PR 12-h): the manual
// push's strict body and its answer, and the reconcile route's answer — one wire contract for the
// backend and `apps/web`. Not a collection, so no `registry.ts` entry; a star export for the same
// raw-text reason as above.
export * from './estoqueManualLojaIntegrada';

// Admin-only / default-deny (NOT in ALL_DOMAINS) — the Loja Integrada price sync (master plan
// step 13, PR 13-a): the per-conta price state and its snapshot, and the price task's ids-only
// payload. Bare: no Meta, never a combined `{ schema, meta }`, so `registry.test.ts` sees nothing
// to register and the rules generator emits nothing.
export * from './sincPrecoLojaIntegrada';
export * from './tarefaPrecoLojaIntegrada';

// The Loja Integrada price sync's ONE price function (master plan step 13): the family root, a
// tabela entry, the child's target, the store-value fold and the no-lower decision. Pure, shared
// by the send run, the trigger, the reconcile and the Loja Integrada package. Not a collection, so
// no `registry.ts` entry; a star export for the fold-inventory's raw-text reason above.
export * from './precoErpLojaIntegrada';

// The Loja Integrada price sync's two OPERATOR routes (master plan step 13): the manual push's
// strict body and its answer, and "Atualizar preços"'s body and answer — one wire contract for the
// backend and `apps/web`. Not a collection, so no `registry.ts` entry.
export * from './precoManualLojaIntegrada';

// Admin-only / default-deny (NOT in ALL_DOMAINS): the saved result of one Loja Integrada price send,
// and the wire contract of the route that reads it. Bare, for the reason above.
export * from './resultadoPrecoLojaIntegrada';
export * from './andamentoPrecoLojaIntegrada';

// What a Loja Integrada publish SENDS (master plan step 11, PR 11-b1): the weight, the sizes and the
// URL slug; the description with the size chart; the photo list, its record and its decision; and one
// canonical text per product field, for the ERP's side and the store's. Pure, for the publish task and
// the web card. Not a collection, so no `registry.ts` entry; star exports for the
// fold-inventory's raw-text reason above.
export * from './medidasLojaIntegrada';
export * from './descricaoLojaIntegrada';
export * from './fotosLojaIntegrada';
export * from './comparacaoProdutoLojaIntegrada';

// Admin-only, NOT in ALL_DOMAINS: the state document of one Loja Integrada listing and the payload of
// its task (master plan step 11, PR 11-b2). Bare schemas, never a `{ schema, meta }` export.
export * from './anuncioLojaIntegrada';
export * from './tarefaAnuncioLojaIntegrada';

// The listing routes' wire contract, every sentence a listing says to a person and the pre-flight of a
// click (PR 11-b2), shared by the backend and `apps/web`. Not a collection, so no `registry.ts` entry.
export * from './rotasAnuncioLojaIntegrada';
export * from './mensagensAnuncioLojaIntegrada';
export * from './preflightAnuncioLojaIntegrada';

// The machine-readable next step of a Shopee publish refusal (step 21, #1529):
// the refusal sites in `apps/shopee` produce it, the web's wire parses it per row
// and maps it to a button — one vocabulary, never a second copy (#1369). Also the
// ONE copy of the wait an uncertain kit create asks for. Not a collection, so no
// `registry.ts` entry.
export * from './shopeeAcaoSugerida';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the Amazon feed core (step
  // 12a, PR 12-b): the per-submission record `feedsAmazon` and the per-(fluxo,
  // conta) lease `feedsAmazonEmCurso`. Bare: no Meta, never a combined
  // `{ schema, meta }`, so rules-gen emits nothing for either.
  DESFECHO_FEED_AMAZON,
  ESTADO_VEZ_FEED_AMAZON,
  FEED_ID_REGISTRO_AMAZON_REGEX,
  FLUXO_FEED_AMAZON,
  ID_LOTE_FEED_AMAZON_REGEX,
  ORIGEM_LOTE_FEED_AMAZON_REGEX,
  STATUS_REGISTRO_FEED_AMAZON,
  TIPO_LOTE_FEED_AMAZON,
  camposJanelaFeedAmazon,
  desfechoFeedAmazonSchema,
  estadoVezFeedAmazonSchema,
  fluxoFeedAmazonSchema,
  idRegistroFeedAmazon,
  idVezFeedAmazon,
  janelaFeedAmazonSchema,
  problemasSemSkuFeedAmazonSchema,
  registroFeedAmazonSchema,
  resultadoFeedAmazonSchema,
  statusRegistroFeedAmazonSchema,
  tipoLoteFeedAmazonSchema,
  verificarJanelaFeedAmazon,
  vezFeedAmazonSchema,
  type DesfechoFeedAmazon,
  type EstadoVezFeedAmazon,
  type FluxoFeedAmazon,
  type JanelaFeedAmazon,
  type ProblemasSemSkuFeedAmazon,
  type RegistroFeedAmazon,
  type ResultadoFeedAmazon,
  type StatusRegistroFeedAmazon,
  type TipoLoteFeedAmazon,
  type VezFeedAmazon,
} from './feedAmazon';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the Amazon stock sync (step
  // 12, PR 12-d): the tick's per-conta state `sincronizacaoEstoqueAmazon`, the
  // daily reconcile run `reconciliacaoEstoqueAmazon` with its drift blocks
  // `divergenciasEstoqueAmazon`, the request doc
  // `pedidoReconciliacaoEstoqueAmazon`, the batch numbers and the index-field
  // tuples. Bare: no Meta, never a combined `{ schema, meta }`, so rules-gen
  // emits nothing for any of them. Since PR 12-g also the manual push route's
  // wire shapes: its closed error codes and its two envelopes (no document).
  CAMINHO_VINCULO_ESTOQUE_AMAZON_REGEX,
  CAMPOS_INDICE_JANELA_ESTOQUE_AMAZON,
  CAMPOS_INDICE_VARREDURA_VINCULOS_AMAZON,
  CHAVE_CONTAGEM_ESTOQUE_AMAZON_REGEX,
  CODIGO_ERRO_ESTOQUE_AMAZON,
  FASE_RECONCILIACAO_ESTOQUE_AMAZON,
  LIMIAR_FEED_ESTOQUE_AMAZON,
  LIMIAR_ZERO_SEM_LINHA_ESTOQUE_AMAZON,
  MAX_ANUNCIOS_ENVIO_ESTOQUE_MANUAL_AMAZON,
  MAX_ITENS_DIVERGENCIA_ESTOQUE_AMAZON,
  MAX_PRODUTOS_ENVIO_ESTOQUE_MANUAL_AMAZON,
  MAX_SKUS_FEED_DELTA_ESTOQUE_AMAZON,
  REF_DEPOSITO_ESTOQUE_AMAZON_REGEX,
  RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON,
  UNIDADE_LIMITE_ENVIO_ESTOQUE_MANUAL_AMAZON,
  contagensReconciliacaoEstoqueAmazonSchema,
  cursorVarreduraEstoqueAmazonSchema,
  cursoresVarreduraEstoqueAmazonSchema,
  detalhesLimiteEnvioEstoqueManualAmazonSchema,
  divergenciaEstoqueAmazonSchema,
  envioEstoqueManualAmazonSchema,
  erroEnvioEstoqueManualAmazonSchema,
  faseReconciliacaoEstoqueAmazonSchema,
  idDivergenciaEstoqueAmazon,
  itemDivergenciaEstoqueAmazonSchema,
  pedidoReconciliacaoEstoqueAmazonSchema,
  reconciliacaoEstoqueAmazonSchema,
  resultadoEnvioEstoqueManualAmazonSchema,
  sincronizacaoEstoqueAmazonSchema,
  unidadeLimiteEnvioEstoqueManualAmazonSchema,
  vezSincronizacaoEstoqueAmazonSchema,
  type CodigoErroEstoqueAmazon,
  type ContagensReconciliacaoEstoqueAmazon,
  type CursorVarreduraEstoqueAmazon,
  type CursoresVarreduraEstoqueAmazon,
  type DetalhesLimiteEnvioEstoqueManualAmazon,
  type DivergenciaEstoqueAmazon,
  type EnvioEstoqueManualAmazon,
  type ErroEnvioEstoqueManualAmazon,
  type FaseReconciliacaoEstoqueAmazon,
  type ItemDivergenciaEstoqueAmazon,
  type PedidoReconciliacaoEstoqueAmazon,
  type ReconciliacaoEstoqueAmazon,
  type ResultadoEnvioEstoqueManualAmazon,
  type SincronizacaoEstoqueAmazon,
  type UnidadeLimiteEnvioEstoqueManualAmazon,
  type VezSincronizacaoEstoqueAmazon,
} from './estoqueAmazon';

export {
  // Admin-only / default-deny (NOT in ALL_DOMAINS) — the Amazon price push
  // (step 13): the faixa and the conta's tabela parse, the price run
  // `precosAmazon` with its parts `divergenciasPrecoAmazon`, the run's numbers,
  // and the price routes' closed error codes and envelopes. Bare: no Meta,
  // never a combined `{ schema, meta }`, so rules-gen emits nothing for any of
  // them. The link doc's price outcome is `envioPrecoAmazonSchema`
  // (`produto/collection/amazonLink.ts`).
  AMOSTRA_REDUCAO_PRECO_AMAZON_REGEX,
  CHAVE_LOTE_PRECO_AMAZON_REGEX,
  CODIGO_ERRO_PRECO_AMAZON,
  DECISAO_EXECUCAO_PRECO_AMAZON,
  DESFECHO_LOTE_PRECO_AMAZON,
  ESTADO_LOTE_RESUMO_PRECO_AMAZON,
  FASE_EXECUCAO_PRECO_AMAZON,
  FRACAO_REDUCAO_EM_MASSA_PRECO_AMAZON,
  LIMIAR_FEED_PRECO_AMAZON,
  LIMIAR_REDUCAO_EM_MASSA_PRECO_AMAZON,
  MAX_AMOSTRA_PRECO_AMAZON,
  MAX_ITENS_DIVERGENCIA_PRECO_AMAZON,
  MAX_LOTES_EXECUCAO_PRECO_AMAZON,
  MAX_PARTES_EXECUCAO_PRECO_AMAZON,
  MAX_PRODUTOS_ENVIO_PRECO_MANUAL_AMAZON,
  MOTIVO_FIM_EXECUCAO_PRECO_AMAZON,
  MOTIVO_SEM_ENVIO_LOTE_PRECO_AMAZON,
  QUEDA_MAXIMA_PRECO_AMAZON,
  RETENCAO_DIVERGENCIA_PRECO_AMAZON_DIAS,
  TIPO_FAIXA_PRECO_AMAZON,
  TIPO_OFERTA_PRECO_AMAZON,
  TIPO_PRODUTO_PRECO_AMAZON_REGEX,
  contagensExecucaoPrecoAmazonSchema,
  decisaoExecucaoPrecoAmazonSchema,
  desfechoLotePrecoAmazonSchema,
  divergenciaPrecoAmazonSchema,
  envioPrecoManualAmazonSchema,
  erroPrecoAmazonSchema,
  estadoLoteResumoPrecoAmazonSchema,
  execucaoPrecoAmazonSchema,
  faixaDePrecoAmazon,
  faixaPrecoAmazonSchema,
  faseExecucaoPrecoAmazonSchema,
  fontesPrecoDaUnidadeAmazon,
  idDivergenciaPrecoAmazon,
  itemDivergenciaPrecoAmazonSchema,
  lotePrecoAmazonSchema,
  lotesExecucaoPrecoAmazonSchema,
  motivoFimExecucaoPrecoAmazonSchema,
  motivoSemEnvioLotePrecoAmazonSchema,
  ofertaPrecoAmazonSchema,
  respostaCancelamentoExecucaoPrecoAmazonSchema,
  respostaInicioExecucaoPrecoAmazonSchema,
  resumoExecucaoPrecoAmazonSchema,
  tabelasDePrecoDaContaAmazon,
  tipoFaixaPrecoAmazonSchema,
  tipoOfertaPrecoAmazonSchema,
  type CodigoErroPrecoAmazon,
  type ContagensExecucaoPrecoAmazon,
  type DecisaoExecucaoPrecoAmazon,
  type DesfechoLotePrecoAmazon,
  type DivergenciaPrecoAmazon,
  type EnvioPrecoManualAmazon,
  type ErroPrecoAmazon,
  type EstadoLoteResumoPrecoAmazon,
  type ExecucaoPrecoAmazon,
  type FaixaPrecoAmazon,
  type FaseExecucaoPrecoAmazon,
  type FontesPrecoAmazon,
  type ItemDivergenciaPrecoAmazon,
  type LotePrecoAmazon,
  type LotesExecucaoPrecoAmazon,
  type MotivoFimExecucaoPrecoAmazon,
  type MotivoSemEnvioLotePrecoAmazon,
  type OfertaPrecoAmazon,
  type PaiPrecoAmazon,
  type RespostaCancelamentoExecucaoPrecoAmazon,
  type RespostaInicioExecucaoPrecoAmazon,
  type ResultadoFaixaPrecoAmazon,
  type ResumoExecucaoPrecoAmazon,
  type TabelasDePrecoAmazon,
  type TipoFaixaPrecoAmazon,
  type TipoOfertaPrecoAmazon,
} from './precoAmazon';

// How one issue of Amazon reads: its level, and whether it is about our store. The price push and the
// listing editor (`./amazon-ficha`) decide with the same words. Not a collection.
export {
  CATEGORIAS_ISSUE_PRECO_AMAZON,
  issueDeOutraLojaAmazon,
  nivelDaIssueAmazon,
} from './issueAmazon';

// The Amazon listing link's wire contract (step 9): the two link routes' strict bodies, their
// 200 answer, their own (sixth) closed code set, the motivo slugs and the envelope, and the
// unbound line's incidente id with its parser. Not a collection: no meta, nothing to register.
export {
  CODIGO_ERRO_VINCULO_AMAZON,
  ESTOQUE_VINCULO_AMAZON,
  MAX_UNIDADES_SKU_VINCULO_AMAZON,
  MOTIVO_NAO_ENCONTRADO_VINCULO_AMAZON,
  MOTIVO_RECUSA_VINCULO_AMAZON,
  PEDIDO_ID_VINCULO_AMAZON_REGEX,
  REIMPORTACAO_VINCULO_AMAZON,
  RESULTADO_VINCULO_AMAZON,
  codigoErroVinculoAmazonSchema,
  corpoVinculoItemPedidoAmazonSchema,
  corpoVinculoSkuAmazonSchema,
  erroVinculoAmazonSchema,
  estoqueVinculoAmazonSchema,
  idIncidenteLinhaAmazon,
  motivoNaoEncontradoVinculoAmazonSchema,
  motivoRecusaVinculoAmazonSchema,
  orderItemIdDoIncidenteLinhaAmazon,
  reimportacaoVinculoAmazonSchema,
  respostaVinculoAmazonSchema,
  resultadoVinculoAmazonSchema,
  skuVinculoAmazonSchema,
  type CodigoErroVinculoAmazon,
  type CorpoVinculoItemPedidoAmazon,
  type CorpoVinculoSkuAmazon,
  type ErroVinculoAmazon,
  type EstoqueVinculoAmazon,
  type MotivoNaoEncontradoVinculoAmazon,
  type MotivoRecusaVinculoAmazon,
  type ReimportacaoVinculoAmazon,
  type RespostaVinculoAmazon,
  type ResultadoVinculoAmazon,
} from './vinculoAmazon';

// What an Amazon product type requires (step 10): the two read routes' strict queries and
// answers, their own (seventh) closed code set and motivos, and the server-only stored schema
// (`definicoesAmazon`, NOT in ALL_DOMAINS: no rules block, no client access).
export {
  CODIGO_ERRO_DEFINICAO_AMAZON,
  MAX_BUSCA_TIPOS_AMAZON,
  MIN_BUSCA_TIPOS_AMAZON,
  MOTIVO_ERRO_DEFINICAO_AMAZON,
  PARENTESCO_DEFINICAO_AMAZON,
  codigoErroDefinicaoAmazonSchema,
  consultaDefinicaoAmazonSchema,
  consultaTiposAmazonSchema,
  conteudoDefinicaoAmazonSchema,
  definicaoAmazonGuardadaSchema,
  erroDefinicaoAmazonSchema,
  esquemaDefinicaoAmazonSchema,
  grupoDefinicaoAmazonSchema,
  idDefinicaoAmazon,
  motivoErroDefinicaoAmazonSchema,
  parentescoDefinicaoAmazonSchema,
  respostaDefinicaoAmazonSchema,
  respostaTiposAmazonSchema,
  type CodigoErroDefinicaoAmazon,
  type ConsultaDefinicaoAmazon,
  type ConsultaTiposAmazon,
  type ConteudoDefinicaoAmazon,
  type DefinicaoAmazonGuardada,
  type ErroDefinicaoAmazon,
  type GrupoDefinicaoAmazon,
  type MotivoErroDefinicaoAmazon,
  type ParentescoDefinicaoAmazon,
  type RespostaDefinicaoAmazon,
  type RespostaTiposAmazon,
} from './definicaoAmazon';

// What Amazon has now for a few SKUs (step 11): the live read route's strict body, its answer (one
// row per SKU, a row nobody could read said as such), its own (eighth) closed code set and
// motivos. Not a collection.
export {
  CODIGO_ERRO_ANUNCIOS_AO_VIVO_AMAZON,
  ESTADO_ANUNCIO_AO_VIVO_AMAZON,
  MAX_SKUS_ANUNCIOS_AO_VIVO_AMAZON,
  MOTIVO_ANUNCIOS_AO_VIVO_AMAZON,
  anuncioAoVivoAmazonSchema,
  codigoErroAnunciosAoVivoAmazonSchema,
  corpoAnunciosAoVivoAmazonSchema,
  erroAnunciosAoVivoAmazonSchema,
  estadoAnuncioAoVivoAmazonSchema,
  motivoAnunciosAoVivoAmazonSchema,
  respostaAnunciosAoVivoAmazonSchema,
  type AnuncioAoVivoAmazon,
  type AnuncioAoVivoAmazonEnviado,
  type CodigoErroAnunciosAoVivoAmazon,
  type CorpoAnunciosAoVivoAmazon,
  type ErroAnunciosAoVivoAmazon,
  type EstadoAnuncioAoVivoAmazon,
  type MotivoAnunciosAoVivoAmazon,
  type RespostaAnunciosAoVivoAmazon,
  type RespostaAnunciosAoVivoAmazonEnviada,
} from './anunciosAoVivoAmazon';
export * from './tiktokCsv';

export {
  alternativasBuscaPedido,
  buscaInteligentePedido,
  normalizarRastreio,
  rastreioConhecido,
  envioMercadoLivreConhecido,
  buscaNumeroPedido,
  type BuscaNumeroPedido,
} from './pedido/buscaNumero';
export {
  PEDIDO_NUMERO_WIDTH,
  ehNumeroPedidoErp,
  formatPedidoNumero,
  pedidoCriadoNoErp,
  type OrigemPedidoInput,
} from './pedido/numeroErp';
export * from './relatorios/filtros';
export * from './relatorios/consulta';
export * from './relatorios/maisVendidos';
