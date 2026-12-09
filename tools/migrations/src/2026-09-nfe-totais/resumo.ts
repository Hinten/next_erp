/**
 * What the operator reads: the counts of one pass, the same for `--report-only`,
 * a dry-run and `--apply`. Pure — fed one plan per note, returns lines.
 */
import { ESTADO_NFE } from '@delfrance/schemas';

import {
  lacunasDeAtribuicao,
  type FilialLida,
  type IndiceDeFiliais,
  type PlanoNota,
} from './transform';

/** How many notes, and the emission date of the newest one. */
interface Pendencia {
  notas: number;
  maisRecenteMs: number | null;
}

const novaPendencia = (): Pendencia => ({ notas: 0, maisRecenteMs: null });

function somarPendencia(p: Pendencia, dataEmissao: unknown): void {
  p.notas += 1;
  if (typeof dataEmissao !== 'number' || !Number.isFinite(dataEmissao)) return;
  p.maisRecenteMs = Math.max(p.maisRecenteMs ?? dataEmissao, dataEmissao);
}

function conta(mapa: Map<string, number>, chave: string): void {
  mapa.set(chave, (mapa.get(chave) ?? 0) + 1);
}

const n = (v: number) => String(v).padStart(8);

function porContagem(mapa: ReadonlyMap<string, number>): string[] {
  return [...mapa].sort((a, b) => b[1] - a[1]).map(([k, v]) => `    ${k.padEnd(18)} ${n(v)}`);
}

/** The newest emission date (UTC day), which is what says if it is in the 12-month window. */
function linhaPendencia(rotulo: string, p: Pendencia): string {
  const data =
    p.maisRecenteMs === null ? null : new Date(p.maisRecenteMs).toISOString().slice(0, 10);
  return `    ${rotulo.padEnd(18)} ${n(p.notas)}${data === null ? '' : `  mais recente: ${data}`}`;
}

export class Resumo {
  notas = 0;
  /** Notes the plan writes to. Zero on a second pass: the idempotence proof. */
  aGravar = 0;
  private readonly totais = new Map<string, number>();
  private readonly filial = new Map<string, number>();
  private readonly gravadasPorFilial = new Map<string, number>();
  private readonly preenchidasPorFilial = new Map<string, number>();
  private readonly cnpjSemFilial = new Map<string, number>();
  private readonly semFilialAntes = novaPendencia();
  private readonly semFilialDepois = novaPendencia();
  private readonly semTotaisDepois = novaPendencia();
  private semDataEmissao = 0;

  constructor(
    private readonly filiais: readonly FilialLida[],
    private readonly indice: IndiceDeFiliais,
  ) {}

  somar(dados: Record<string, unknown>, plano: PlanoNota): void {
    this.notas += 1;
    if (plano.patch !== null) this.aGravar += 1;
    conta(this.totais, plano.totais.motivo);

    const { filial } = plano;
    conta(this.filial, filial.motivo);
    if (filial.acao === 'gravar') conta(this.gravadasPorFilial, filial.filialId);
    else if (filial.motivo === 'ja-preenchida') {
      conta(this.preenchidasPorFilial, String(dados.filialId));
    } else if (filial.motivo === 'cnpj-sem-filial' && filial.emitente !== null) {
      conta(this.cnpjSemFilial, filial.emitente);
    }

    const lacunas = lacunasDeAtribuicao(dados);
    if (lacunas.semDataEmissao) this.semDataEmissao += 1;
    if (lacunas.semFilial) {
      somarPendencia(this.semFilialAntes, dados.data_emissao);
      if (filial.acao !== 'gravar') somarPendencia(this.semFilialDepois, dados.data_emissao);
    }
    // The apuração reads every approved note, the ones without XML included.
    if (
      dados.estado === ESTADO_NFE.aprovada &&
      plano.totais.acao === 'pular' &&
      (dados.totais ?? null) === null
    ) {
      somarPendencia(this.semTotaisDepois, dados.data_emissao);
    }
  }

  linhas(): string[] {
    const linhas = [
      `[nfe-totais] ${this.notas} NF-e no grupo, ${this.aGravar} a gravar`,
      '  totais:',
      ...porContagem(this.totais),
      '  filialId:',
      ...porContagem(this.filial),
      '  por filial (a gravar / já preenchidas):',
      ...this.filiais.map((f) => {
        const cnpj = this.indice.cnpjPorId.get(f.id) ?? `CNPJ ILEGÍVEL ${JSON.stringify(f.cnpj)}`;
        return (
          `    ${f.id}  ${cnpj}  ${n(this.gravadasPorFilial.get(f.id) ?? 0)} /` +
          `${n(this.preenchidasPorFilial.get(f.id) ?? 0)}  ${String(f.razaoSocial ?? '-')}`
        );
      }),
    ];
    if (this.cnpjSemFilial.size > 0) {
      linhas.push(
        '  emitentes sem filial cadastrada (por CNPJ):',
        ...porContagem(this.cnpjSemFilial),
      );
    }
    linhas.push(
      '  APROVADAS com XML e sem filialId:',
      linhaPendencia('antes da passada', this.semFilialAntes),
      '  o que AINDA bloqueia a apuração depois da passada (só conta se estiver nos 12 meses):',
      linhaPendencia('sem filialId', this.semFilialDepois),
      linhaPendencia('sem totais', this.semTotaisDepois),
      `  aprovadas sem data_emissao (fora de toda competência, sem contador): ${this.semDataEmissao}`,
    );
    return linhas;
  }
}
