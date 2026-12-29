import { dataCivilNoFuso, microsDeDataHoraNoFuso } from '@delfrance/core/datetime';
import { FORMA_PAGAMENTO, ehNumeroPedidoTikTok, type FormaPagamento } from '@delfrance/schemas';

const FUSO = 'America/Sao_Paulo';
const MAX_ROWS = 1000;
const COLUNAS = [
  'Order ID',
  'Package ID',
  'Order Status',
  'Order Substatus',
  'SKU ID',
  'Seller SKU',
  'Product Name',
  'Quantity',
  'SKU Subtotal Before Discount',
  'SKU Subtotal After Discount',
  'Shipping Fee After Discount',
  'Order Amount',
  'Payment Method',
  'Created Time',
  'Paid Time',
  'CPF Number',
  'CPF Name',
  'Recipient',
  'Phone #',
  'Street Name',
  'Street Number',
  'Neighborhood',
  'House Name or Number',
  'City',
  'State',
  'Country',
  'Zipcode',
] as const;

type Linha = Record<(typeof COLUNAS)[number], string>;

const CAMPOS_DO_PEDIDO = [
  'Order Status',
  'Order Substatus',
  'Shipping Fee After Discount',
  'Order Amount',
  'Payment Method',
  'Created Time',
  'Paid Time',
  'CPF Number',
  'CPF Name',
  'Recipient',
  'Phone #',
  'Street Name',
  'Street Number',
  'Neighborhood',
  'House Name or Number',
  'City',
  'State',
  'Country',
  'Zipcode',
] as const satisfies readonly (keyof Linha)[];

export class CsvTikTokInvalido extends Error {}
export class PedidoTikTokInvalido extends Error {}

/** Read the original comma-delimited export, including quoted newlines and doubled quotes. */
function lerCsv(csv: string): string[][] {
  const source = csv.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let state: 'field' | 'quoted' | 'closed' = 'field';

  function finishCell() {
    row.push(cell.trim());
    cell = '';
    state = 'field';
  }

  function finishRow() {
    finishCell();
    if (row.some(Boolean)) rows.push(row);
    if (rows.length > MAX_ROWS + 1) {
      throw new CsvTikTokInvalido('O CSV deve conter até 1.000 linhas de itens.');
    }
    row = [];
  }

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (state === 'quoted') {
      if (ch !== '"') {
        cell += ch;
      } else if (source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else {
        state = 'closed';
      }
    } else if (ch === ',') {
      finishCell();
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      finishRow();
    } else if (state === 'closed' && (ch === ' ' || ch === '\t')) {
      continue;
    } else if (state === 'field' && ch === '"' && cell === '') {
      state = 'quoted';
    } else if (state === 'closed' || ch === '"') {
      throw new CsvTikTokInvalido('O CSV contém aspas inválidas.');
    } else {
      cell += ch;
    }
  }
  if (state === 'quoted') throw new CsvTikTokInvalido('O CSV contém um campo sem fechar aspas.');
  finishRow();
  return rows;
}

export function agruparCsvTikTok(csv: string): ReadonlyMap<string, readonly Linha[]> {
  const [header, ...rows] = lerCsv(csv);
  if (!header || rows.length === 0) throw new CsvTikTokInvalido('O CSV não contém itens.');
  const posicoes = COLUNAS.map((coluna) => header.indexOf(coluna));
  const ausentes = COLUNAS.filter((_, i) => posicoes[i] === -1);
  if (ausentes.length > 0) {
    throw new CsvTikTokInvalido('Colunas ausentes no CSV: ' + ausentes.join(', '));
  }
  if (new Set(header).size !== header.length) {
    throw new CsvTikTokInvalido('O cabeçalho do CSV contém colunas repetidas.');
  }

  const pedidos = new Map<string, Linha[]>();
  for (const [i, row] of rows.entries()) {
    if (row.length !== header.length) {
      throw new CsvTikTokInvalido('Quantidade de colunas inválida no registro ' + (i + 2) + '.');
    }
    const linha = Object.fromEntries(
      COLUNAS.map((coluna, j) => [coluna, row[posicoes[j]!]]),
    ) as Linha;
    const id = linha['Order ID'];
    if (!ehNumeroPedidoTikTok(id)) {
      throw new CsvTikTokInvalido('Order ID inválido no registro ' + (i + 2) + '.');
    }
    const pedido = pedidos.get(id);
    if (pedido) pedido.push(linha);
    else pedidos.set(id, [linha]);
  }
  return pedidos;
}

function lerCentavos(valor: string): number {
  const brl = /^BRL\s+(\d+|\d{1,3}(?:\.\d{3})+),(\d{2})$/.exec(valor);
  const centavos = brl ? Number(brl[1]!.replaceAll('.', '') + brl[2]) : NaN;
  if (!Number.isSafeInteger(centavos)) {
    throw new PedidoTikTokInvalido('O pedido contém um valor inválido em reais.');
  }
  return centavos;
}

function lerData(valor: string): number | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2}) (AM|PM)$/.exec(valor);
  if (!m) return null;
  const [, mes, dia, ano, hora, minuto, segundo, periodo] = m;
  const hora12 = Number(hora);
  if (hora12 < 1 || hora12 > 12) return null;
  const hora24 = String((hora12 % 12) + (periodo === 'PM' ? 12 : 0)).padStart(2, '0');
  return microsDeDataHoraNoFuso(
    ano + '-' + mes + '-' + dia + 'T' + hora24 + ':' + minuto + ':' + segundo,
    FUSO,
  );
}

export function prazoDespachoTikTok(nowMs: number): number {
  const hoje = dataCivilNoFuso(nowMs, FUSO);
  const prazo = hoje && microsDeDataHoraNoFuso(hoje + 'T16:00:00', FUSO);
  if (!prazo) throw new RangeError('Data do importador TikTok inválida.');
  return prazo;
}

const DESCRICAO_LOJA = 'TikTok Shop';

/** The pagamento's forma and `descricaoPagamento` (the NF-e `xPag` when forma is 99). */
function formaPagamento(metodo: string): { forma: FormaPagamento; descricao: string } {
  switch (metodo) {
    case 'Pix':
      return { forma: FORMA_PAGAMENTO.pix, descricao: DESCRICAO_LOJA };
    case 'Parcelamento de cartão de crédito':
    case 'Cartão de crédito':
      return { forma: FORMA_PAGAMENTO.cartao_credito, descricao: DESCRICAO_LOJA };
    // The export does not say whether the card was credit or debit, so 03 and
    // 04 would both be a guess: "outros", named by its description (owner call).
    case 'Cartão de crédito/débito':
      return { forma: FORMA_PAGAMENTO.outros, descricao: 'TikTok Cartão' };
    // Card or Pix plus TikTok Shop balance. The export gives no split between
    // the two parts, so one "outros" payment for the full amount, whose
    // description (the NF-e xPag) names both (owner call, per combination).
    case 'Cartão de crédito/débito + Saldo do TikTok Shop':
      return { forma: FORMA_PAGAMENTO.outros, descricao: 'TikTok Cartão + Saldo' };
    case 'Pix + Saldo do TikTok Shop':
      return { forma: FORMA_PAGAMENTO.outros, descricao: 'TikTok Pix + Saldo' };
    // Buy now, pay later. Never `credito_loja`: `coberturaDoPedido` subtracts
    // those payments from the credit of a troca's returned items (owner call).
    case 'PayLater':
      return { forma: FORMA_PAGAMENTO.outros, descricao: 'TikTok PayLater' };
    case 'Apple Pay':
    case 'Google Pay':
      return {
        forma: FORMA_PAGAMENTO.carteira_digital_transferencia_bancaria,
        descricao: DESCRICAO_LOJA,
      };
    default:
      // The label is TikTok's payment-method name, not buyer data; quoting it
      // (JSON-escaped, so an empty or control-character value stays visible)
      // lets the operator report a new label without an investigation.
      throw new PedidoTikTokInvalido(
        'Forma de pagamento não reconhecida no CSV: ' + JSON.stringify(metodo) + '.',
      );
  }
}

export function lerPedidoTikTok(linhas: readonly Linha[]) {
  const primeira = linhas[0]!;
  if (!linhas.every((linha) => CAMPOS_DO_PEDIDO.every((c) => linha[c] === primeira[c]))) {
    throw new PedidoTikTokInvalido('As linhas do pedido têm dados divergentes.');
  }
  if (
    primeira['Order Status'] !== 'A ser enviado' ||
    primeira['Order Substatus'] !== 'Aguardando envio' ||
    !['BR', 'Brasil'].includes(primeira.Country)
  ) {
    throw new PedidoTikTokInvalido('A importação aceita pedidos brasileiros aguardando envio.');
  }
  const criadoEm = lerData(primeira['Created Time']);
  const pagoEm = lerData(primeira['Paid Time']);
  if (pagoEm === null || criadoEm === null || pagoEm < criadoEm) {
    throw new PedidoTikTokInvalido('Datas de criação ou pagamento inválidas no CSV.');
  }

  const itens = linhas.map((linha) => {
    const quantidade = /^\d+$/.test(linha.Quantity) ? Number(linha.Quantity) : 0;
    const bruto = lerCentavos(linha['SKU Subtotal Before Discount']);
    const liquido = lerCentavos(linha['SKU Subtotal After Discount']);
    if (!Number.isSafeInteger(quantidade) || quantidade < 1 || liquido > bruto) {
      throw new PedidoTikTokInvalido('Quantidade ou subtotal de item inválido.');
    }
    if (!linha['Seller SKU']) throw new PedidoTikTokInvalido('Item sem Seller SKU.');
    return {
      sku: linha['Seller SKU'],
      skuTikTok: linha['SKU ID'],
      nome: linha['Product Name'],
      quantidade,
      bruto,
      liquido,
    };
  });
  const valorCentavos = itens.reduce((total, item) => total + item.liquido, 0);
  const freteExcluidoCentavos = lerCentavos(primeira['Shipping Fee After Discount']);
  const totalCsv = lerCentavos(primeira['Order Amount']);
  const diferencaExcluidaCentavos = totalCsv - valorCentavos - freteExcluidoCentavos;
  const metodo = primeira['Payment Method'];
  if (
    !Number.isSafeInteger(valorCentavos + freteExcluidoCentavos) ||
    diferencaExcluidaCentavos < 0 ||
    (diferencaExcluidaCentavos > 0 && metodo !== 'Parcelamento de cartão de crédito')
  ) {
    throw new PedidoTikTokInvalido(
      'O total do CSV diverge dos itens e do frete. Confira no TikTok Shop.',
    );
  }
  const { forma, descricao: descricaoPagamento } = formaPagamento(metodo);

  return {
    criadoEm,
    pagoEm,
    itens,
    valorCentavos,
    freteExcluidoCentavos,
    diferencaExcluidaCentavos,
    forma,
    descricaoPagamento,
    cpf: primeira['CPF Number'],
    nomeFiscal: primeira['CPF Name'],
    destinatario: primeira.Recipient,
    telefone: primeira['Phone #'],
    endereco: {
      cepRaw: primeira.Zipcode,
      logradouro: primeira['Street Name'],
      numero: primeira['Street Number'],
      bairro: primeira.Neighborhood,
      complemento: primeira['House Name or Number'],
      cidade: primeira.City,
      estadoRaw: primeira.State,
    },
    pacotes: [...new Set(linhas.map((linha) => linha['Package ID']).filter(Boolean))].sort(),
  };
}
