/**
 * What `pnpm conta:autorizacao-manual` prints and keeps as evidence, built from
 * a {@link ResultadoAutorizacaoManualAmazon}. Pure and total: no clock, no I/O.
 *
 * The operator text is Portuguese (the ERP's language); the evidence row is
 * the same facts as closed codes.
 *
 * ⚠️ Neither carries a token, the client secret, a ref or fingerprint, a
 * seller id or the SKU — the result types hold none of them except the stored
 * fingerprint, which nothing here reads.
 */
import { MARKETPLACE_ID_BR } from '@delfrance/integrations-amazon-sp-api';

import type {
  DetalheFalhaAmazon,
  EstadoContaAutorizacaoAmazon,
  EstadoCredencialAmazon,
  FalhaValidacaoAmazon,
  ProvaAutorizacaoAmazon,
  RecusaDoEstadoAmazon,
  ResultadoAutorizacaoManualAmazon,
} from './autorizacaoManual';
import type { ResultadoGravacaoAutorizacao } from './gravarAutorizacao';

const CREDENCIAL: Readonly<Record<EstadoCredencialAmazon, string>> = {
  ausente: 'nenhuma salva',
  invalida: 'salva, mas ilegível',
  parada: 'salva, mas PARADA (a Amazon a recusou)',
  ativa: 'salva e ATIVA',
};

const RECUSA: Readonly<Record<RecusaDoEstadoAmazon, string>> = {
  'conta-ausente': 'não há conta Amazon com esse id neste projeto.',
  'vendedor-diferente':
    'a conta já está vinculada a OUTRO seller id (o valor não é mostrado). Confira o --vendedor: ' +
    'é o "token de comerciante" da conta que gerou o refresh token?',
  'vendedor-em-outra-conta': 'outra conta Amazon ATIVA deste projeto já usa esse seller id.',
};

const FALHA: Readonly<Record<FalhaValidacaoAmazon, string>> = {
  'lwa-aplicacao-recusada':
    'o LWA recusou o PAR do app (invalid_client/unauthorized_client). Confira AMAZON_LWA_CLIENT_ID e ' +
    'AMAZON_LWA_CLIENT_SECRET neste shell: são do MESMO app que gerou o token? O segredo pode ter sido rotacionado.',
  'lwa-token-recusado':
    'o LWA recusou o refresh token (invalid_grant): copiado incompleto, revogado, ou gerado por OUTRO app. ' +
    'Gere outro no Seller Central e rode de novo.',
  'lwa-recusou': 'o LWA recusou a troca do token por outro motivo: veja a evidência.',
  'sp-api-sem-permissao':
    'a SP-API recusou a leitura dos marketplaces (401/403): o app precisa do papel "Product Listing" ' +
    '(ou "Selling Partner Insights") e de uma autorização feita DEPOIS de o papel ser concedido.',
  'br-ausente': `o Brasil (${MARKETPLACE_ID_BR}) não está entre os marketplaces deste token: ele é de outra conta?`,
  'br-nao-participa': `o vendedor não participa (hoje) do marketplace do Brasil (${MARKETPLACE_ID_BR}).`,
  'sku-nao-encontrado':
    'a busca de anúncios sob esse --vendedor não achou o --sku: ou o token de comerciante não é o deste ' +
    'refresh token, ou esse SKU não existe nesta conta.',
  'sku-recusado':
    'a Amazon recusou a busca de anúncios sob esse --vendedor: provavelmente o token de comerciante não ' +
    'é o deste refresh token.',
  'amazon-indisponivel':
    'falha transitória (429, 5xx ou rede): espere alguns minutos e rode de novo.',
  'resposta-inesperada': 'a Amazon respondeu fora do formato esperado: veja a evidência.',
};

const GRAVACAO_RECUSADA: Readonly<
  Record<Extract<ResultadoGravacaoAutorizacao, { tipo: 'vinculo-recusado' }>['decisao'], string>
> = {
  'conta-ausente': 'a conta foi apagada antes da gravação.',
  'vendedor-diferente': 'a conta passou a ter OUTRO seller id antes da gravação.',
  'vendedor-em-outra-conta': 'outra conta ativa passou a usar esse seller id antes da gravação.',
  conflito: 'a conta mudou três vezes seguidas durante a gravação: rode de novo.',
};

function linhaDetalhe(d: DetalheFalhaAmazon): string {
  const partes = [`etapa ${d.etapa}`, d.classe];
  if (d.status !== null) partes.push(`HTTP ${String(d.status)}`);
  if (d.codigoLwa !== null) partes.push(d.codigoLwa);
  return `(${partes.join(' · ')})`;
}

/** The conta as the operator sees it BEFORE pasting the token. */
export function linhasDoEstado(estado: EstadoContaAutorizacaoAmazon): readonly string[] {
  if (estado.nome === null && estado.ativa === null) return ['conta: não encontrada'];
  const linhas = [
    `conta: ${estado.nome ?? '(sem nome)'} · ${estado.ativa === false ? 'INATIVA' : 'ativa'}`,
    `seller id na conta: ${
      estado.vendedorNaConta === 'ausente'
        ? 'nenhum (o digitado será gravado)'
        : estado.vendedorNaConta === 'igual'
          ? 'IGUAL ao digitado'
          : 'DIFERENTE do digitado'
    }`,
    `credencial: ${CREDENCIAL[estado.credencial]}`,
  ];
  if (estado.ativa === false) {
    linhas.push(
      'nota: conta inativa no ERP — conectar não a reativa; o poll a ignora enquanto inativa.',
    );
  }
  return linhas;
}

function linhasDaProva(prova: ProvaAutorizacaoAmazon): readonly string[] {
  const linhas = [
    'LWA: refresh token aceito',
    `Brasil (${MARKETPLACE_ID_BR}): participa${prova.anunciosSuspensos === true ? ' · há anúncios SUSPENSOS' : ''}`,
  ];
  linhas.push(
    prova.vendedor === 'confirmado-por-sku'
      ? 'seller id: CONFIRMADO — a busca do --sku sob ele achou o anúncio'
      : 'seller id: NÃO confirmado — aceito como digitado (nenhuma chamada documentada da Amazon devolve ' +
          'o seller id; passe --sku <um SKU da conta> para confirmá-lo)',
  );
  return linhas;
}

/** The operator's report for a finished run. */
export function linhasDoResultado(r: ResultadoAutorizacaoManualAmazon): readonly string[] {
  switch (r.tipo) {
    case 'configuracao':
      return [
        r.motivo === 'chamadas-desligadas'
          ? 'RECUSADO: AMAZON_CHAMADAS não é exatamente "on" neste shell. Nada foi lido.'
          : r.motivo === 'lwa-ausente'
            ? `RECUSADO: defina ${r.chaves.join(' e ')} neste shell. Nada foi lido.`
            : `RECUSADO: ${r.chaves.join(' e ')} tem espaço, quebra de linha ou caractere inválido ` +
              '(cópia do Secret Manager?). Nada foi lido.',
      ];
    case 'recusada':
      return [`RECUSADO antes de pedir o token: ${RECUSA[r.motivo]} Nada foi gravado.`];
    case 'token-invalido':
      return [
        'RECUSADO: o valor colado está vazio ou tem caractere que nenhum token LWA tem. ' +
          'Nada foi enviado nem gravado.',
      ];
    case 'validacao-falhou':
      return [`FALHOU na Amazon: ${FALHA[r.falha]} ${linhaDetalhe(r.detalhe)} Nada foi gravado.`];
    case 'ja-gravada':
      return [
        ...linhasDaProva(r.prova),
        'JÁ GRAVADO: este mesmo token já é a credencial ativa da conta, com este seller id. Nada a fazer.',
      ];
    case 'simulada':
      return [
        ...linhasDaProva(r.prova),
        `SIMULAÇÃO OK — com --apply gravaria a credencial (hoje: ${CREDENCIAL[r.plano.substitui]})` +
          `${r.plano.vinculo === 'gravar' ? ' e o seller id digitado na conta' : ''}. Nada foi gravado.`,
        ...(r.plano.substitui === 'ativa'
          ? [
              'ATENÇÃO: a conta já tem uma credencial ATIVA; --apply a substitui (a anterior segue válida ' +
                'na Amazon até ser revogada no Seller Central).',
            ]
          : []),
      ];
    case 'aplicada': {
      const g = r.gravacao;
      if (g.tipo === 'gravada') {
        return [
          ...linhasDaProva(r.prova),
          `GRAVADO: credencial salva${g.vinculo === 'gravado' ? ' e seller id gravado na conta' : ''}. ` +
            'O poll de pedidos usa a conta no próximo ciclo (até 15 min).',
        ];
      }
      if (g.tipo === 'conta-removida') {
        return ['NÃO GRAVADO: a conta foi apagada durante a gravação; a credencial foi desfeita.'];
      }
      return [`NÃO GRAVADO: ${GRAVACAO_RECUSADA[g.decisao]}`];
    }
  }
}

/** Whether the run ended as the operator wanted (exit 0). */
export function resultadoOk(r: ResultadoAutorizacaoManualAmazon): boolean {
  return (
    r.tipo === 'simulada' ||
    r.tipo === 'ja-gravada' ||
    (r.tipo === 'aplicada' && r.gravacao.tipo === 'gravada')
  );
}

/** The state as evidence: closed codes, NOT the stored fingerprint. */
function estadoComoEvidencia(e: EstadoContaAutorizacaoAmazon): Record<string, unknown> {
  return {
    decisao: e.decisao,
    nome: e.nome,
    ativa: e.ativa,
    vendedorNaConta: e.vendedorNaConta,
    credencial: e.credencial,
  };
}

/** The evidence row of a finished run. */
export function evidenciaDoResultado(r: ResultadoAutorizacaoManualAmazon): Record<string, unknown> {
  switch (r.tipo) {
    case 'configuracao':
      return { kind: 'resultado', tipo: r.tipo, motivo: r.motivo, chaves: [...r.chaves] };
    case 'recusada':
      return {
        kind: 'resultado',
        tipo: r.tipo,
        motivo: r.motivo,
        estado: estadoComoEvidencia(r.estado),
      };
    case 'token-invalido':
      return { kind: 'resultado', tipo: r.tipo, estado: estadoComoEvidencia(r.estado) };
    case 'validacao-falhou':
      return {
        kind: 'resultado',
        tipo: r.tipo,
        falha: r.falha,
        detalhe: { ...r.detalhe },
        estado: estadoComoEvidencia(r.estado),
      };
    case 'ja-gravada':
      return {
        kind: 'resultado',
        tipo: r.tipo,
        prova: { ...r.prova },
        estado: estadoComoEvidencia(r.estado),
      };
    case 'simulada':
      return {
        kind: 'resultado',
        tipo: r.tipo,
        prova: { ...r.prova },
        plano: { ...r.plano },
        estado: estadoComoEvidencia(r.estado),
      };
    case 'aplicada':
      return {
        kind: 'resultado',
        tipo: r.tipo,
        prova: { ...r.prova },
        plano: { ...r.plano },
        gravacao: { ...r.gravacao },
        estado: estadoComoEvidencia(r.estado),
      };
  }
}
