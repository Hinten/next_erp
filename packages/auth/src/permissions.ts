/**
 * Permission bitmask. Encoded as BigInt to support sets > 53 bits.
 * Custom claims store these as strings (`permissions: '0x...'` or decimal).
 *
 * Bits are grouped per domain. New domains take the next free byte.
 */
export const PERM = {
  cliente: {
    read: 1n << 0n,
    write: 1n << 1n,
    delete: 1n << 2n,
  },
  // Endereço — subcollection of cliente. Bits 3-5 share the cliente byte and
  // are already used by `enderecoMeta` in packages/schemas/src/endereco.ts.
  endereco: {
    read: 1n << 3n,
    write: 1n << 4n,
    delete: 1n << 5n,
  },
  produto: {
    read: 1n << 8n,
    write: 1n << 9n,
    delete: 1n << 10n,
  },
  // Categoria — catálogo de produtos. Bits 11-13 share the produto byte and
  // are already used by `categoriaMeta` in packages/schemas/src/categoria.ts.
  categoria: {
    read: 1n << 11n,
    write: 1n << 12n,
    delete: 1n << 13n,
  },
  pedido: {
    read: 1n << 16n,
    write: 1n << 17n,
    delete: 1n << 18n,
  },
  pagamento: {
    read: 1n << 24n,
    write: 1n << 25n,
    delete: 1n << 26n,
  },
  // MetodoPagamento — `metodo_pgto` collection. Bits 27-29 share the
  // pagamento byte; mirrored by `metodoPagamentoMeta` in
  // packages/schemas/src/pagamento.ts.
  metodoPagamento: {
    read: 1n << 27n,
    write: 1n << 28n,
    delete: 1n << 29n,
  },
  nfe: {
    read: 1n << 32n,
    write: 1n << 33n,
    delete: 1n << 34n,
  },
  configuracoes: {
    read: 1n << 40n,
    write: 1n << 41n,
  },
  // Chat / atendimento — Conversa documents (`chat` collection).
  chat: {
    read: 1n << 48n,
    write: 1n << 49n,
    delete: 1n << 50n,
  },
  // Mensagem — `chat/{conversaId}/mensagem` subcollection. Bits 51-53 share
  // the chat byte; mirrored by `mensagemMeta` in
  // packages/schemas/src/conversa.ts. Cargos granting chat access should
  // normally pair both domains.
  mensagem: {
    read: 1n << 51n,
    write: 1n << 52n,
    delete: 1n << 53n,
  },
  // Integracao — canais de venda / integrações (Flutter `integracao`).
  // Already in use by `packages/schemas/src/integracao.ts` since launch;
  // registered here so the next free byte is unambiguous.
  integracao: {
    read: 1n << 56n,
    write: 1n << 57n,
    delete: 1n << 58n,
  },
  // Estoque — depósitos e operações de inventário.
  estoque: {
    read: 1n << 64n,
    write: 1n << 65n,
    delete: 1n << 66n,
  },
  // Fiscal — operações fiscais (CFOPs, configurações tributárias).
  fiscal: {
    read: 1n << 72n,
    write: 1n << 73n,
    delete: 1n << 74n,
  },
  // ImpostoProduto — `produtos/{produtoId}/imposto` subcollection. Bits 75-77
  // share the fiscal byte; mirrored by `impostoProdutoMeta` in
  // packages/schemas/src/impostoProduto.ts.
  impostoProduto: {
    read: 1n << 75n,
    write: 1n << 76n,
    delete: 1n << 77n,
  },
  // Arquivo — file/storage metadata (`arquivos` collection): product images +
  // derivatives, videos, attachments, chat media. Cross-domain, so it gets its
  // own byte. Mirrored by `arquivoMeta` in packages/schemas/src/storage/arquivo.ts.
  // Also gates Cloud Storage: the root `storage.rules` reads `d_arquivo` (and the
  // owner's `d_produto` / `d_mensagem`) — see storageRules.claims.test.ts in
  // apps/functions, which fails if this domain is renamed.
  arquivo: {
    read: 1n << 80n,
    write: 1n << 81n,
    delete: 1n << 82n,
  },
  // Frete — freight integration configs (`int_frete` collection, /logistica
  // screens) and freight actions on pedidos (quote / label / tracking).
  // Mirrored by `intFreteMeta` in packages/schemas/src/intFrete.ts. The old
  // Flutter app gated this with its dedicated 'F0' perm code; the BigInt
  // claim system is independent of those codes, so this is a fresh domain.
  frete: {
    read: 1n << 88n,
    write: 1n << 89n,
    delete: 1n << 90n,
  },
  // ImpostoCategoria — `categorias/{categoriaId}/imposto` subcollection
  // (legacy Flutter wire name). Historically mis-assigned to bits 78-80: bit 80 belongs to
  // arquivo.read, and 78-79 sit in the fiscal byte but were never grantable
  // (absent from this map, the cargo editor and ALL_PERMS), so relocating to
  // byte 12 has no migration cost. Bits 78-79 stay unused; do not reuse them
  // without auditing stored cargo bitmasks first. Mirrored by
  // `impostoCategoriaMeta` in packages/schemas/src/impostoCategoria.ts.
  impostoCategoria: {
    read: 1n << 96n,
    write: 1n << 97n,
    delete: 1n << 98n,
  },
  // RegraImposto — `operacao/{operacaoId}/regras` subcollection (legacy
  // Flutter wire name). Historically mis-assigned to bits 81-83 (81-82 belong to arquivo
  // write/delete); never grantable, relocated alongside impostoCategoria in
  // byte 12. Mirrored by `regraImpostoMeta` in
  // packages/schemas/src/regraImposto.ts.
  regraImposto: {
    read: 1n << 99n,
    write: 1n << 100n,
    delete: 1n << 101n,
  },
  // CMUN — the CEP-faixa → IBGE município table (legacy Flutter `TabelaoCmun`,
  // permCode 'c2'). Byte 13; bits 102-103 are the spare tail of byte 12 and
  // cannot hold a three-bit domain. Reads stay grantable: a collection with no
  // readable rules block is denied outright. ⚠️ The original reason — the legacy
  // Flutter app querying this collection alongside us — is void (no dual run,
  // root `CLAUDE.md` rule 8); the grant is harmless (the table is public CEP →
  // IBGE data) but no longer load-bearing. Writes are `serverOwned` — the
  // ruleset denies every client write regardless of this bit; it exists so the
  // generator has a single PERM bit per action, which `claims-map.ts` requires.
  // Mirrored by `cmunMeta` in packages/schemas/src/cmun.ts.
  cmun: {
    read: 1n << 104n,
    write: 1n << 105n,
    delete: 1n << 106n,
  },
  // IncidenteResolucao — resolving a marketplace incidente ON THE PROVIDER:
  // refund, partial refund, allow-return, open-dispute. Byte 13's remaining
  // triple (107-109 sit entirely inside it, no straddle).
  //
  // ⚠️ **A dedicated domain, deliberately, and it gates NO Firestore path.**
  // These actions move money and are irreversible on the provider's side, while
  // the incidente itself is ordinary pedido business history — so gating them on
  // `pedido.write` would hand a refund button to everyone who can fix a shipping
  // address. There is no `*Meta` referencing these bits and there must not be:
  // they are checked server-side by the channel backend's `verifyCaller`, which
  // reads the `permissions` claim directly, so no ruleset changes when they are
  // added or granted.
  //
  // ⚠️ `read` is not free either — it reaches ML's API on the seller's account
  // and returns buyer-visible claim detail. No `delete`: there is nothing to
  // delete (the provider owns claim state), and `configuracoes` is the existing
  // precedent for a two-action domain.
  //
  // ⚠️ **Fail-closed for cargo-derived claims, NOT for superusers — and the
  // money-moving half is the one that differs.** Two populations:
  //
  //  - **cargo-derived** (`permissionsForUser` → the stored bitmask): genuinely
  //    fail-closed. The bits are new, so no stored mask carries them until a
  //    cargo grants them and claims are re-minted (#173).
  //  - **superusers**: already granted, retroactively, by construction.
  //    `SUPERUSER_MASK` is `(1n << 128n) - 1n` — an all-ones SENTINEL, not an
  //    enumeration of PERM (`packages/schemas/src/usuario.ts:74`) — and
  //    `verifyCaller` does a plain `hasPerm` with no superuser branch. Since
  //    `108n < 128n`, every account already carrying that claim holds
  //    `incidenteResolucao.write` the instant the route lands: no cargo edit, no
  //    re-mint, no #173.
  //
  // `grant-all-perms` sits between the two and shows the distinction: `ALL_PERMS`
  // is DERIVED from `PERM` at mint time, so an e2e user minted before this commit
  // does not hold the bits and one minted after does.
  //
  // ⚠️ So "a new money-moving verb does not arrive switched on" is true for
  // ordinary operators and false for superusers. Whoever ships the route should
  // know which population they are testing with.
  incidenteResolucao: {
    read: 1n << 107n,
    write: 1n << 108n,
  },
  // Aviso — the in-app operator notification inbox (`avisos`). Byte 14
  // (112-114); bits 109-111 are the spare tail of byte 13 and cannot hold a
  // three-bit domain (`incidenteResolucao` took 107-108 of that byte).
  //
  // A dedicated domain rather than a reused one: an aviso spans pedido, produto,
  // integração, NF-e and pure infrastructure, so every existing bit is either
  // too narrow (an operator holding `pedido.read` alone would miss channel
  // avisos) or a lie about what it gates (`integracao.read` hiding an NF-e
  // rejection). Read is the load-bearing one — the bell and the panel.
  //
  // ⚠️ `write`/`delete` gate NO client path today and must not: `avisoMeta` is
  // `serverOwned`, so the generated ruleset denies every client create/update/
  // delete outright with no `su` bypass. They exist because `resolvePermissions`
  // requires one single PERM bit per action to emit a match block at all
  // (`packages/rules-gen/src/claims-map.ts`), which is the same reason
  // `cmun.write` exists on another `serverOwned` collection.
  //
  // ⚠️ Fail-closed for cargo-derived claims: `ALL_PERMS` is derived from `PERM`
  // at MINT time, so no stored mask carries these bits until a cargo grants them
  // and claims are re-minted (#173) — an ordinary operator sees an EMPTY bell,
  // not an error, until then. Superusers hold it immediately: `SUPERUSER_MASK`
  // is `(1n << 128n) - 1n`, an all-ones sentinel, and `114n < 128n`. That is
  // `PERM.incidenteResolucao`'s exact shape, and #1234 is what it cost there.
  aviso: {
    read: 1n << 112n,
    write: 1n << 113n,
    delete: 1n << 114n,
  },
  // Byte 15 holds the read-only report groups. They gate the report pages and
  // exports. The source collections still use their operational permissions.
  relatoriosVendas: {
    read: 1n << 120n,
  },
  relatoriosCheckouts: {
    read: 1n << 121n,
  },
  relatoriosLocalizacao: {
    read: 1n << 122n,
  },
} as const;

export const PERMISSOES_RELATORIOS_VENDAS = PERM.relatoriosVendas.read | PERM.pedido.read;

/** The ranking page, the catalog's sales filter and the MCP tool ask for the same access. */
export const PERMISSOES_RELATORIO_MAIS_VENDIDOS =
  PERMISSOES_RELATORIOS_VENDAS | PERM.produto.read | PERM.integracao.read;

export const PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE =
  PERM.integracao.read |
  PERM.produto.read |
  PERM.cliente.write |
  PERM.pedido.write |
  PERM.pagamento.write;

export const PERMISSOES_IMPORTAR_TIKTOK = PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE;

export function hasPerm(grantedClaim: string | undefined, requiredBit: bigint): boolean {
  if (!grantedClaim) return false;
  try {
    return (BigInt(grantedClaim) & requiredBit) === requiredBit;
  } catch (err) {
    if (err instanceof SyntaxError) {
      return false;
    }
    throw err;
  }
}

/**
 * May the caller make the marketplace dispatch act that the FIRST print of a
 * marketplace label performs — Shopee's arrange (`ship_order`) and Amazon's
 * first Easy Ship pickup schedule? Either `pedido.write` or `frete.write`.
 *
 * The label routes still require `frete.read` to be called at all; this only
 * decides the dispatch step inside them. It is NOT `frete.write` alone because
 * that bit also edits the `int_frete` configs, reconnects the Melhor Envio
 * account and reads its OAuth tokens — none of which a packer needs to dispatch
 * an order sold on a marketplace. Dispatching an order is order work, so
 * `pedido.write` (the bit the Shopee NF-e re-send already uses) qualifies as
 * well. Buying a carrier label is the same kind of act: {@link podeComprarEtiqueta}.
 */
export function podeDespacharNoMarketplace(grantedClaim: string | undefined): boolean {
  return hasPerm(grantedClaim, PERM.pedido.write) || hasPerm(grantedClaim, PERM.frete.write);
}

/**
 * May the caller BUY a carrier label for a pedido — the Melhor Envio `comprar`
 * (cart → checkout → generate, which spends the account's balance) and the Loja
 * Integrada `rota-etiqueta` that points a pedido at the label target before that
 * buy? Either `pedido.write` or `frete.write`. Both routes still require
 * `frete.read` to be called at all (they read the account and the freight
 * configs).
 *
 * Legacy parity: the Flutter app bought the label from the browser with the
 * account's token, so its only gate was the token collection (`tokenMelEnv`,
 * legacy code `M2`). The packing and sales cargos held `M2` in full and
 * `int_frete` (`F0`) as read-only: they bought labels but could not edit the
 * freight configs. `frete.write` alone would grant that edit too (plus the
 * account reconnect), so it is too wide to be the buy bit. The token itself is
 * server-only here: no permission bit grants a client `tokenMelEnv`.
 * Both routes write the pedido's `freteInicial`, so `pedido.write` qualifies.
 */
export function podeComprarEtiqueta(grantedClaim: string | undefined): boolean {
  return hasPerm(grantedClaim, PERM.pedido.write) || hasPerm(grantedClaim, PERM.frete.write);
}
