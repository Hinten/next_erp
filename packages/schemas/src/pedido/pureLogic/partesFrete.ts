import { normalizeDocumento } from '@delfrance/core/documents';
import { localTelefoneOrNull } from '@delfrance/core/phone';
import type { Endereco } from '../../endereco';
import type { Filial } from '../../filial';
/** The recipient identity fields read off the pedido's cliente, as a fallback
 *  for the destination address party. Structural subset of `Cliente`. */
export interface ClienteDestinoLike {
  readonly nome?: string | null;
  readonly cpf_cnpj?: string | null;
  readonly ie?: string | null;
  readonly email?: string | null;
  readonly telefone?: string | null;
}

/**
 * 14 characters = CNPJ (PJ); anything else (typically 11 = CPF) is treated as PF.
 *
 * ⚠️ Normalises punctuation without stripping letters. A `replace(/\D/g, '')`
 * here classified an alphanumeric-CNPJ cliente (RFB IN 2.229/2024) as PF, so
 * Melhor Envio received the document under the wrong party key and the label
 * went out with the wrong party type — no error anywhere.
 */
function isPessoaJuridica(document: string | null): boolean {
  return normalizeDocumento(document ?? '').length === 14;
}

/**
 * ME's `country_id` is an ISO-2 code (`BR`). Our endereços store the NF-e
 * **numeric** country code (`cPais`, `1058` = Brasil) or null, so passing it
 * straight through makes ME reject "country id inválido". Pass through only a
 * genuine 2-letter code; everything else (numeric / null) defaults to `BR`.
 */
function toCountryId(cPais: string | null | undefined): string {
  const v = (cPais ?? '').trim();
  return /^[A-Za-z]{2}$/.test(v) ? v.toUpperCase() : 'BR';
}

export function partesFrete({
  enderecoOrigem,
  filial,
  enderecoDestino,
  clienteDestino,
}: {
  enderecoOrigem: Endereco | null;
  filial: Filial | null;
  enderecoDestino: Endereco | null;
  clienteDestino: ClienteDestinoLike | null;
}) {
  // Origin (store/filial): address from the integração, fiscal identity from
  // the filial doc.
  const from = {
    name: filial?.razaoSocial ?? '',
    // Some carriers (e.g. Jadlog, service 3) require the sender phone; fall back
    // to the filial's sede phone when the integração's origin address has none.
    phone: localTelefoneOrNull(enderecoOrigem?.telefone ?? filial?.sede?.telefone),
    email: enderecoOrigem?.email ?? filial?.sede?.email ?? null,
    companyDocument: filial?.cnpj ?? null,
    stateRegister: filial?.ie ?? null,
    economicActivityCode: filial?.cnae ?? null,
    address: enderecoOrigem?.logradouro ?? '',
    complement: enderecoOrigem?.complemento ?? null,
    number: enderecoOrigem?.numero ?? '',
    district: enderecoOrigem?.bairro ?? '',
    city: enderecoOrigem?.cidade ?? '',
    stateAbbr: enderecoOrigem?.estado ?? '',
    countryId: toCountryId(enderecoOrigem?.cPais),
    postalCode: enderecoOrigem?.cep ?? '',
  };

  // Recipient: address fields from the endereço, identity falling back to the
  // cliente. PF/PJ decides document vs company_document (+ IE).
  const destDocument = enderecoDestino?.cpf_cnpj ?? clienteDestino?.cpf_cnpj ?? null;
  const pj = isPessoaJuridica(destDocument);
  const to = {
    name: enderecoDestino?.nome ?? clienteDestino?.nome ?? '',
    phone: localTelefoneOrNull(enderecoDestino?.telefone ?? clienteDestino?.telefone),
    email: enderecoDestino?.email ?? clienteDestino?.email ?? null,
    document: pj ? null : destDocument,
    companyDocument: pj ? destDocument : null,
    stateRegister: pj ? (enderecoDestino?.ie ?? clienteDestino?.ie ?? null) : null,
    address: enderecoDestino?.logradouro ?? '',
    complement: enderecoDestino?.complemento ?? null,
    number: enderecoDestino?.numero ?? '',
    district: enderecoDestino?.bairro ?? '',
    city: enderecoDestino?.cidade ?? '',
    stateAbbr: enderecoDestino?.estado ?? '',
    countryId: toCountryId(enderecoDestino?.cPais),
    postalCode: enderecoDestino?.cep ?? '',
  };

  return { from, to };
}
