/**
 * A decisão do backfill de `totais` (#1491) e de `filialId`, isolada do Firestore.
 *
 * O bloco `nfeTotaisSchema` passou a ser gravado na EMISSÃO
 * (`apps/nfe/lib/nfe/orchestrator/audit.ts`, no mesmo write que persiste
 * `xml_nfe_proc`). Toda nota autorizada ANTES disso não o tem — e enquanto não
 * tiver, a apuração mensal a conta em `notasIlegiveis` e se RECUSA a publicar
 * uma alíquota. Este backfill é a chave que liga a feature, não uma faxina.
 *
 * ⚠️ **A releitura usa o MESMO `extrairTotaisNFe` da emissão**, injetado como
 * parâmetro. Uma segunda cópia da dobra XML→números divergiria devagar, e a
 * divergência aqui seria invisível: o número continua saindo, só sai errado.
 */
import { normalizeDocumento } from '@delfrance/core/documents';
import {
  decomporChaveAcesso,
  ESTADO_NFE,
  extractTpAmb,
  nfeTotaisRtcSchema,
  nfeTotaisSchema,
  type NFeTotais,
  type NFeTotaisRtc,
} from '@delfrance/schemas';

/** Por que uma nota não recebe bloco. */
export type MotivoPular =
  /** Sem `xml_nfe_proc`: nunca autorizada, ou EPEC ainda em trânsito. */
  | 'sem-xml'
  /** Tem XML, mas o parser não conseguiu ler os totais. Precisa de humano. */
  | 'ilegivel'
  /** Já tem exatamente este bloco — a idempotência. */
  | 'ja-igual';

/** Por que uma nota recebe bloco. */
export type MotivoGravar =
  /** Não tinha bloco nenhum — a população principal. */
  | 'ausente'
  /** Tinha um bloco que DISCORDA do recalculado (ver o ⚠️ em `planejarTotais`). */
  | 'divergente';

export type PlanoTotais =
  | { readonly acao: 'gravar'; readonly motivo: MotivoGravar; readonly totais: NFeTotais }
  | { readonly acao: 'pular'; readonly motivo: MotivoPular };

/**
 * As chaves comparadas saem do PRÓPRIO schema, nunca de uma lista à mão: um
 * campo novo em `nfeTotaisSchema` que esta comparação ignorasse faria o backfill
 * responder `ja-igual` para exatamente as notas que precisam dele — um pulo
 * silencioso, que é a única classe de erro que este pacote não pode ter.
 */
const CHAVES_TOTAIS = Object.keys(nfeTotaisSchema.shape) as readonly (keyof NFeTotais)[];
const CHAVES_RTC = Object.keys(nfeTotaisRtcSchema.shape) as readonly (keyof NFeTotaisRtc)[];

/**
 * `undefined` (chave ausente) e `null` significam a mesma coisa nos dois lados —
 * "esta nota não tem grupo RTC" — e precisam comparar iguais, ou toda nota
 * pré-Reforma seria reescrita a cada passada.
 */
function rtcIgual(armazenado: unknown, calculado: NFeTotaisRtc | null): boolean {
  const stored = armazenado ?? null;
  if (calculado === null || stored === null) return calculado === stored;
  if (typeof stored !== 'object') return false;
  const bruto = stored as Record<string, unknown>;
  return CHAVES_RTC.every((chave) => bruto[chave] === (calculado[chave] as unknown));
}

/**
 * O bloco gravado é o mesmo que acabamos de calcular?
 *
 * ⚠️ Comparação de CAMPOS nomeados, não um `deepEqual`: o que conta como "igual"
 * é uma decisão desta migração e fica escrita aqui, onde o teste de campo-a-campo
 * ao lado a percorre inteira a partir do schema.
 */
export function totaisIguais(armazenado: unknown, calculado: NFeTotais): boolean {
  if (typeof armazenado !== 'object' || armazenado === null) return false;
  const bruto = armazenado as Record<string, unknown>;
  for (const chave of CHAVES_TOTAIS) {
    if (chave === 'rtc') continue;
    if (bruto[chave] !== (calculado[chave] as unknown)) return false;
  }
  return rtcIgual(bruto.rtc, calculado.rtc);
}

/**
 * O que fazer com uma NF-e.
 *
 * ⚠️ **`divergente` reescreve, e é o caso que existe de verdade.** A fatia 1
 * (#1541) gravou o bloco sem `receitaBruta`; a fatia 2 acrescentou o campo. Toda
 * nota emitida entre as duas carrega um bloco PARCIAL — completo pelo schema da
 * época, incompleto para a soma mensal, que ignora em silêncio o documento sem
 * `receitaBruta`. Recalcular a partir do mesmo `xml_nfe_proc` é seguro porque
 * esse campo tem UM escritor (`swapAnchorForProc`) e é imutável depois de
 * gravado: os bytes de origem não mudam, então as duas leituras só discordam
 * quando o PARSER mudou — que é justamente quando queremos a nova.
 *
 * ⚠️ `ilegivel` nunca vira zero. Um componente malformado dobrado para `0`
 * deixaria a nota parecendo legível e a apuração publicaria uma alíquota sobre
 * uma receita que ela própria estragou. A nota fica sem bloco, contada, e o log
 * a nomeia.
 */
export function planejarTotais(
  dados: Record<string, unknown>,
  extrair: (xml: string) => NFeTotais | null,
): PlanoTotais {
  const xml = dados.xml_nfe_proc;
  if (typeof xml !== 'string' || xml === '') return { acao: 'pular', motivo: 'sem-xml' };

  const calculado = extrair(xml);
  if (calculado === null) return { acao: 'pular', motivo: 'ilegivel' };

  const armazenado = dados.totais ?? null;
  if (armazenado === null) return { acao: 'gravar', motivo: 'ausente', totais: calculado };
  if (totaisIguais(armazenado, calculado)) return { acao: 'pular', motivo: 'ja-igual' };
  return { acao: 'gravar', motivo: 'divergente', totais: calculado };
}

/**
 * As duas lacunas que fazem uma nota APROVADA sair da apuração sem que ninguém
 * a some, como estavam GRAVADAS quando a passada leu o documento.
 *
 * A apuração lê a janela com `estado == aprovada` e um range em `data_emissao`,
 * e atribui o resultado por `filialId`. Os dois campos são tolerantes no
 * `nfeSchema` — `filialId` é `.nullable().optional()` explicitamente por causa
 * do documento legado, e `data_emissao` é `.nullable()` — e cada ausência tem
 * um efeito diferente:
 *
 * - **sem `filialId`**: desde o #1546 a nota já não some — ela vira
 *   `notasIndeterminadas` e BLOQUEIA a publicação da alíquota. O que muda é a
 *   pergunta: não é mais "vai sumir?", é "quantas são?". Se forem milhares,
 *   nenhuma filial publica alíquota nenhuma até que alguém as trate, e é muito
 *   melhor saber disso ANTES da janela de migração do que no dia seguinte.
 * - **sem `data_emissao`**: um `null` reprova qualquer range, então a nota não
 *   está em competência nenhuma — nem nesta janela, nem em outra. Ela não é
 *   contada em lugar algum, e nem o controle a alcança, porque o controle
 *   também usa o range. É a única lacuna que continua silenciosa.
 *
 * ⚠️ `filialId` is FILLED by this same pass ({@link planejarFilial}).
 * `data_emissao` stays measured only: the production copy has no approved note
 * without it (2026-12-07).
 */
export interface LacunasDeAtribuicao {
  /** Aprovada, com XML, e sem filial — bloqueia a alíquota de todas as filiais. */
  readonly semFilial: boolean;
  /** Aprovada, com XML, e sem data — fora de toda competência, sem contador. */
  readonly semDataEmissao: boolean;
}

export function lacunasDeAtribuicao(dados: Record<string, unknown>): LacunasDeAtribuicao {
  const temXml = typeof dados.xml_nfe_proc === 'string' && dados.xml_nfe_proc !== '';
  // Só a população que a apuração lê. Uma nota cancelada ou nunca autorizada
  // não tem receita para perder, e contá-la inflaria o número que alguém vai
  // usar para decidir se pode rodar a janela.
  const aprovada = dados.estado === ESTADO_NFE.aprovada;
  if (!temXml || !aprovada) return { semFilial: false, semDataEmissao: false };

  const filialId = dados.filialId;
  const dataEmissao = dados.data_emissao;
  return {
    semFilial: typeof filialId !== 'string' || filialId === '',
    semDataEmissao: typeof dataEmissao !== 'number' || !Number.isFinite(dataEmissao),
  };
}

/* -------------------------------------------------------------------------- */
/*                                  filialId                                  */
/* -------------------------------------------------------------------------- */

/** A `filiais/{id}` document, as the attribution needs it. */
export interface FilialLida {
  readonly id: string;
  readonly cnpj: unknown;
  readonly razaoSocial: unknown;
}

export interface IndiceDeFiliais {
  /** Canonical CNPJ → every filial registered with it. Two ids = ambiguous. */
  readonly porCnpj: ReadonlyMap<string, readonly string[]>;
  /** Only the filiais with a readable CNPJ: no note can match any other. */
  readonly cnpjPorId: ReadonlyMap<string, string>;
}

/**
 * The ONE form two CNPJs are compared in: punctuation stripped, uppercase,
 * letters KEPT (the alphanumeric CNPJ, RFB IN 2.229/2024), 14 characters.
 *
 * ⚠️ Nothing else is folded. A 13-digit value is NOT padded back to 14, and the
 * 8-character root is never compared: matriz and filial share it and are
 * different emitters. No checksum: a stored filial may carry a value the
 * checksum rejects, and equality with an authorized XML is proof enough.
 */
export function cnpjCanonico(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  const cnpj = normalizeDocumento(valor);
  return /^[0-9A-Z]{12}[0-9]{2}$/.test(cnpj) ? cnpj : null;
}

export function indexarFiliais(filiais: readonly FilialLida[]): IndiceDeFiliais {
  const porCnpj = new Map<string, string[]>();
  const cnpjPorId = new Map<string, string>();
  for (const filial of filiais) {
    const cnpj = cnpjCanonico(filial.cnpj);
    if (cnpj === null) continue;
    cnpjPorId.set(filial.id, cnpj);
    porCnpj.set(cnpj, [...(porCnpj.get(cnpj) ?? []), filial.id]);
  }
  return { porCnpj, cnpjPorId };
}

const EMIT = /<(?:[\w.-]+:)?emit(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?emit>/;
const CNPJ = /<(?:[\w.-]+:)?CNPJ>([^<]*)<\/(?:[\w.-]+:)?CNPJ>/;

/**
 * `<emit><CNPJ>` of an authorized NF-e, canonical, or `null`.
 *
 * ⚠️ Scope before you match: `<NFref>` (which comes BEFORE `<emit>`), `<dest>`,
 * `<transporta>` and `<autXML>` carry a `<CNPJ>` too. An emitter identified by
 * CPF has no CNPJ and reads `null`.
 */
export function cnpjDoEmitente(xml: string): string | null {
  const emit = EMIT.exec(xml)?.[1];
  return emit === undefined ? null : cnpjCanonico(CNPJ.exec(emit)?.[1]);
}

/** Why a note's `filialId` is left as it is. */
export type MotivoPularFilial =
  /** No authorized XML. Never filled from the `chave` — see {@link planejarFilial}. */
  | 'sem-xml'
  /** Already attributed, and the XML does not contradict it. */
  | 'ja-preenchida'
  /** Stored `filialId` names a filial that is not the XML's emitter. */
  | 'divergente'
  /** The XML has no readable `<emit><CNPJ>`. */
  | 'emitente-ilegivel'
  /** `tpAmb` 2: a test note, which is nobody's revenue. */
  | 'homologacao'
  /** No readable `tpAmb`: cannot prove it is a production note. */
  | 'tpamb-ilegivel'
  /** The stored `chave` names another emitter than the XML beside it. */
  | 'chave-divergente'
  /** Two or more `filiais` documents share the emitter's CNPJ. */
  | 'cnpj-ambiguo'
  /** No `filiais` document has the emitter's CNPJ. */
  | 'cnpj-sem-filial';

export type PlanoFilial =
  | { readonly acao: 'gravar'; readonly motivo: 'ausente'; readonly filialId: string }
  | {
      readonly acao: 'pular';
      readonly motivo: MotivoPularFilial;
      /** What a human needs to look at; `null` when there is nothing to look at. */
      readonly detalhe: string | null;
      /** The XML's emitter, for the report that groups by CNPJ. */
      readonly emitente: string | null;
    };

/**
 * Which filial issued this note.
 *
 * **The XML decides, never the parent pedido.** SEFAZ authorized the note for
 * `<emit><CNPJ>`, and those bytes never change. The pedido holds no filial: it is
 * reached through `pedido → integração → filialIntegracaoPedidoOuterRef`, which
 * says where that integração points TODAY. It would also cost a read per note.
 *
 * ⚠️ **Fill-only, and every doubt is a skip.** A note without `filialId` blocks
 * the Simples Nacional rate loudly; a note on the wrong filial moves revenue
 * between companies with every counter clean. So nothing here guesses.
 *
 * ⚠️ **Homologação is withheld for the same reason.** The apuração does not read
 * `tpAmb`: a test note given a filial is summed into RBT12 as real revenue.
 *
 * ⚠️ **No XML, no filial, even with a readable `chave`.** An approved one blocks
 * the apuração through its missing `totais` whatever its filial, the export has
 * nothing to export, and `filialId` changes which recovery path the NF-e sweep
 * takes for an in-flight or EPEC note. A backfill must not steer that.
 */
export function planejarFilial(
  dados: Record<string, unknown>,
  filiais: IndiceDeFiliais,
): PlanoFilial {
  const gravada =
    typeof dados.filialId === 'string' && dados.filialId !== '' ? dados.filialId : null;
  const xml = typeof dados.xml_nfe_proc === 'string' ? dados.xml_nfe_proc : '';
  const emitente = xml === '' ? null : cnpjDoEmitente(xml);
  const pular = (motivo: MotivoPularFilial, detalhe: string | null): PlanoFilial => ({
    acao: 'pular',
    motivo,
    detalhe,
    emitente,
  });

  if (gravada !== null) {
    const cnpjGravado = filiais.cnpjPorId.get(gravada) ?? null;
    if (emitente === null || cnpjGravado === emitente) return pular('ja-preenchida', null);
    return pular(
      'divergente',
      `filial gravada tem CNPJ ${cnpjGravado ?? '(inexistente ou ilegível)'}, XML emitido por ${emitente}`,
    );
  }

  if (xml === '') return pular('sem-xml', null);
  if (emitente === null) return pular('emitente-ilegivel', 'sem <emit><CNPJ> legível no XML');

  const tpAmb = extractTpAmb(xml);
  if (tpAmb === null) return pular('tpamb-ilegivel', 'sem <tpAmb> legível no XML');
  if (tpAmb !== '1') return pular('homologacao', 'nota de homologação (tpAmb 2)');

  // Only a chave with a valid check digit has an opinion: a missing or damaged
  // one contradicts nothing, and the XML is the authority anyway.
  const daChave =
    typeof dados.chave === 'string' ? decomporChaveAcesso(dados.chave)?.cnpjCpfEmitente : undefined;
  if (daChave !== undefined && daChave !== emitente) {
    return pular('chave-divergente', `chave emitida por ${daChave}, XML emitido por ${emitente}`);
  }

  const [filialId, ...outras] = filiais.porCnpj.get(emitente) ?? [];
  if (filialId === undefined) {
    return pular('cnpj-sem-filial', `nenhuma filial com o CNPJ ${emitente}`);
  }
  if (outras.length > 0) {
    return pular('cnpj-ambiguo', `CNPJ ${emitente} em ${[filialId, ...outras].join(', ')}`);
  }
  return { acao: 'gravar', motivo: 'ausente', filialId };
}

/* -------------------------------------------------------------------------- */
/*                              Both, as one write                            */
/* -------------------------------------------------------------------------- */

export interface PlanoNota {
  readonly totais: PlanoTotais;
  readonly filial: PlanoFilial;
  /** Only the fields that change; `null` when the note needs no write. */
  readonly patch: { readonly totais?: NFeTotais; readonly filialId?: string } | null;
}

/**
 * Both decisions over one read. They are independent: a note that already has
 * its `totais` gets only `filialId`, and one whose totals are unreadable is
 * still attributed.
 */
export function planejarNota(
  dados: Record<string, unknown>,
  filiais: IndiceDeFiliais,
  extrair: (xml: string) => NFeTotais | null,
): PlanoNota {
  const totais = planejarTotais(dados, extrair);
  const filial = planejarFilial(dados, filiais);
  const patch = {
    ...(totais.acao === 'gravar' ? { totais: totais.totais } : {}),
    ...(filial.acao === 'gravar' ? { filialId: filial.filialId } : {}),
  };
  return { totais, filial, patch: Object.keys(patch).length === 0 ? null : patch };
}
