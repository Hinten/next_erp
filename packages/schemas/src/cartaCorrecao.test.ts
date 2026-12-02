import { describe, expect, it } from 'vitest';
import { cartaCorrecaoSchema, cartaCorrecaoMeta } from './cartaCorrecao';

const MINIMAL = {
  xCorrecao: 'Correcao do endereco de entrega informado no campo observacoes',
  nSeqEvento: 1,
  xml_enviado: null,
  xml_retorno: null,
  cStat: null,
  xMotivo: null,
  nProt: null,
  error: null,
  tpEmis: null,
};

describe('cartaCorrecaoSchema', () => {
  it('parses a minimal record and defaults estado to iniciado', () => {
    const out = cartaCorrecaoSchema.parse(MINIMAL);
    expect(out.estado).toBe('0'); // EstadoEnviNFeMsg.iniciado
    expect(out.nSeqEvento).toBe(1);
  });

  it('requires xCorrecao to be at least 15 chars (SEFAZ rule)', () => {
    expect(cartaCorrecaoSchema.safeParse({ ...MINIMAL, xCorrecao: 'curto' }).success).toBe(false);
  });

  it('rejects xCorrecao longer than 1000 chars (SEFAZ rule)', () => {
    expect(cartaCorrecaoSchema.safeParse({ ...MINIMAL, xCorrecao: 'a'.repeat(1001) }).success).toBe(
      false,
    );
  });

  it('requires nSeqEvento ≥ 1', () => {
    expect(cartaCorrecaoSchema.safeParse({ ...MINIMAL, nSeqEvento: 0 }).success).toBe(false);
  });

  it('accepts a registrada record with cStat / xMotivo / nProt', () => {
    const out = cartaCorrecaoSchema.parse({
      ...MINIMAL,
      nSeqEvento: 2,
      cStat: '135',
      xMotivo: 'Evento registrado e vinculado a NF-e',
      nProt: '135200000099999',
      estado: '3', // concluido
    });
    expect(out.cStat).toBe('135');
    expect(out.nProt).toBe('135200000099999');
    expect(out.estado).toBe('3');
  });

  it('keeps a 17-digit nProt and a 4-digit cStat as-is (NT 2025.002 §5.1, #329)', () => {
    const out = cartaCorrecaoSchema.parse({
      ...MINIMAL,
      cStat: '1115',
      nProt: '13526000000012345',
    });
    expect(out.cStat).toBe('1115');
    expect(out.nProt).toBe('13526000000012345');
  });

  it('defaults the #1676 reservation fields to null, so a record written before them still parses', () => {
    const out = cartaCorrecaoSchema.parse({ ...MINIMAL, estado: '3' });
    expect(out.envios).toBeNull();
    expect(out.nSeqEventoSefazMax).toBeNull();
    expect(out.xml_proc_evento).toBeNull();
  });

  it('accepts an aguardandoEnvio reservation with its send count, and refuses envios 0', () => {
    const out = cartaCorrecaoSchema.parse({ ...MINIMAL, estado: '1', envios: 2 });
    expect(out.estado).toBe('1');
    expect(out.envios).toBe(2);
    expect(cartaCorrecaoSchema.safeParse({ ...MINIMAL, envios: 0 }).success).toBe(false);
    expect(cartaCorrecaoSchema.safeParse({ ...MINIMAL, nSeqEventoSefazMax: 0 }).success).toBe(
      false,
    );
  });

  it('targets the per-NF-e cartacorrecao subcollection', () => {
    expect(cartaCorrecaoMeta.collectionPath).toBe('pedidos/{pedidoId}/nfev4/{nfeId}/cartacorrecao');
  });
});
