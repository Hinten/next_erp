import { describe, expect, it } from 'vitest';

import {
  cartaCorrecaoSchema,
  ESTADO_ENVI_NFE_MSG,
  ocupaSequencia,
  type CartaCorrecao,
} from '@delfrance/schemas';

import {
  auditarSequencias,
  classificarCaminho,
  converterCce,
  planejarEscrita,
  registrosIguais,
  type Conversao,
  type EntradaAuditoria,
} from './transform';
import {
  CRIADO,
  DIGITADO,
  envEvento,
  legado,
  OUTRA_CHAVE,
  retEnvEvento,
  retEvento,
  TEXTO,
  TS,
} from './fixtures';

function ok(c: Conversao) {
  if (!c.ok) throw new Error(`expected a record, got refusal '${c.motivo}'`);
  return c;
}

describe('classificarCaminho', () => {
  it('takes exactly pedidos/{p}/nfev4/{n}/cce/{id} and keeps the doc id under cartacorrecao', () => {
    expect(classificarCaminho('pedidos/P1/nfev4/s1/cce/abc')).toEqual({
      dentro: true,
      nfe: 'pedidos/P1/nfev4/s1',
      destino: 'pedidos/P1/nfev4/s1/cartacorrecao/abc',
    });
  });

  it.each([
    ['a root cce', 'cce/abc'],
    ['cce right under a pedido', 'pedidos/P1/cce/abc'],
    ['another root', 'clientes/P1/nfev4/s1/cce/abc'],
    ['another parent collection', 'pedidos/P1/nfe/s1/cce/abc'],
    ['a deeper nesting', 'pedidos/P1/nfev4/s1/cce/abc/x/y'],
    ['the new collection itself', 'pedidos/P1/nfev4/s1/cartacorrecao/abc'],
    ['an empty segment', 'pedidos//nfev4/s1/cce/abc'],
  ])('refuses %s', (_, path) => {
    expect(classificarCaminho(path)).toEqual({ dentro: false });
  });
});

describe('converterCce — the verdict comes from the reply', () => {
  it('135: concluido, counted, sequence and protocol read from the XML', () => {
    const c = ok(converterCce(legado(), CRIADO));
    expect(c.papel).toBe('registrada');
    expect(c.avisos).toEqual([]);
    const conhecidos = {
      xCorrecao: TEXTO,
      nSeqEvento: 1,
      xml_enviado: envEvento(),
      xml_retorno: retEnvEvento([retEvento()]),
      cStat: '135',
      xMotivo: 'Evento registrado e vinculado a NF-e',
      nProt: '135240000012345',
      error: null,
      tpEmis: null,
      proximaConsultaEm: null,
      retries: null,
      estado: ESTADO_ENVI_NFE_MSG.concluido,
      timestamp: TS,
      ultima_modificacao: TS,
    } satisfies Partial<CartaCorrecao>;
    expect(c.registro).toMatchObject(conhecidos);
  });

  it('every schema field this pass does not derive is null on the record', () => {
    // A field added to `cartaCorrecaoSchema` later (the #1676 reservation adds
    // `envios`, `nSeqEventoSefazMax`, `xml_proc_evento`) must land as `null` on
    // an imported record — "written before that field existed" — never as a
    // value this pass invented. Walked from the schema, so a new field is
    // covered without editing this test.
    const c = ok(converterCce(legado(), CRIADO));
    const derivados = new Set([
      'xCorrecao',
      'nSeqEvento',
      'xml_enviado',
      'xml_retorno',
      'cStat',
      'xMotivo',
      'nProt',
      'estado',
      'timestamp',
      'ultima_modificacao',
    ]);
    const registro = c.registro as Record<string, unknown>;
    for (const k of Object.keys(cartaCorrecaoSchema.shape)) {
      if (!derivados.has(k)) expect(registro[k], k).toBeNull();
    }
    expect(Object.keys(registro).sort()).toEqual(Object.keys(cartaCorrecaoSchema.shape).sort());
  });

  it('reads the sequence from the event, never from a count: nSeqEvento 7 stays 7', () => {
    const c = ok(
      converterCce(
        legado({
          xml_enviado: envEvento({ nSeq: 7 }),
          xml_retorno: retEnvEvento([retEvento({ nSeq: 7 })]),
        }),
        CRIADO,
      ),
    );
    expect(c.registro.nSeqEvento).toBe(7);
  });

  it('136 that Flutter stored as error: written concluido and counted, cStat kept as 136', () => {
    const c = ok(
      converterCce(
        legado({
          estado: ESTADO_ENVI_NFE_MSG.error,
          cStat: '136',
          xml_retorno: retEnvEvento([
            retEvento({ cStat: '136', xMotivo: 'Evento registrado, mas nao vinculado a NF-e' }),
          ]),
        }),
        CRIADO,
      ),
    );
    expect(c.papel).toBe('registrada');
    expect(c.registro.estado).toBe(ESTADO_ENVI_NFE_MSG.concluido);
    expect(c.registro.cStat).toBe('136');
    // The decision, not a divergence from Flutter.
    expect(c.avisos).not.toContain('estado-legado-divergente');
  });

  it('never writes aguardandoVinculo — the sweep would re-send it to SEFAZ', () => {
    for (const cStat of ['135', '136', '573', '494']) {
      const c = converterCce(legado({ xml_retorno: retEnvEvento([retEvento({ cStat })]) }), CRIADO);
      expect(c.ok && c.registro.estado).not.toBe(ESTADO_ENVI_NFE_MSG.aguardandoVinculo);
    }
  });

  it('near miss — 573 is not a registration: error, but SEFAZ holds the number (ocupada)', () => {
    const c = ok(
      converterCce(
        legado({
          estado: ESTADO_ENVI_NFE_MSG.error,
          cStat: '573',
          xml_retorno: retEnvEvento([
            retEvento({ cStat: '573', xMotivo: 'Duplicidade de evento', nProt: null }),
          ]),
        }),
        CRIADO,
      ),
    );
    expect(c.papel).toBe('ocupada');
    expect(c.registro.estado).toBe(ESTADO_ENVI_NFE_MSG.error);
    expect(c.registro.cStat).toBe('573');
    expect(c.registro.nProt).toBeNull();
    expect(c.avisos).toEqual([]);
  });

  it('a lote-level rejection (no retEvento): error with the lote cStat', () => {
    const c = ok(
      converterCce(
        legado({
          estado: ESTADO_ENVI_NFE_MSG.error,
          cStat: '215',
          xml_retorno: retEnvEvento([], { cStat: '215', xMotivo: 'Falha no schema XML' }),
        }),
        CRIADO,
      ),
    );
    expect(c.papel).toBe('livre');
    expect(c.registro.estado).toBe(ESTADO_ENVI_NFE_MSG.error);
    expect(c.registro.cStat).toBe('215');
    expect(c.registro.xMotivo).toBe('Falha no schema XML');
  });

  it('more than one retEvento: error with NO cStat (the lote 128 is no verdict), so it holds', () => {
    const c = ok(
      converterCce(
        legado({
          estado: ESTADO_ENVI_NFE_MSG.error,
          error: 'Numero de carta de correções acima do esperado',
          xml_retorno: retEnvEvento([retEvento(), retEvento({ nSeq: 2 })]),
        }),
        CRIADO,
      ),
    );
    expect(c.papel).toBe('ocupada');
    expect(c.registro.estado).toBe(ESTADO_ENVI_NFE_MSG.error);
    expect(c.registro.error).toBe('Numero de carta de correções acima do esperado');
    expect(c.registro.cStat).toBeNull();
    expect(c.registro.xMotivo).toBe('Lote de Evento Processado');
  });

  it('no reply (the send threw): error, uncertain, stored cStat and error kept', () => {
    const c = ok(
      converterCce(
        legado({
          estado: ESTADO_ENVI_NFE_MSG.error,
          cStat: null,
          xMotivo: null,
          xml_retorno: null,
          error: 'SocketException: Connection reset by peer',
        }),
        CRIADO,
      ),
    );
    expect(c.papel).toBe('ocupada');
    expect(c.registro).toMatchObject({
      estado: ESTADO_ENVI_NFE_MSG.error,
      nSeqEvento: 1,
      xml_retorno: null,
      cStat: null,
      nProt: null,
      error: 'SocketException: Connection reset by peer',
    });
  });

  it('a stray numeric stored cStat is kept as its digits', () => {
    const c = ok(converterCce(legado({ xml_retorno: '', cStat: 999 }), CRIADO));
    expect(c.registro.cStat).toBe('999');
    expect(c.registro.xml_retorno).toBeNull();
  });

  it('a rejection that still carries an nProt holds its number (ocupada), as the app reads it', () => {
    const c = ok(
      converterCce(legado({ xml_retorno: retEnvEvento([retEvento({ cStat: '494' })]) }), CRIADO),
    );
    expect(c.registro.estado).toBe(ESTADO_ENVI_NFE_MSG.error);
    expect(c.registro.nProt).toBe('135240000012345');
    expect(c.papel).toBe('ocupada');
  });

  it('near miss — the same rejection without an nProt frees it (livre)', () => {
    const c = ok(
      converterCce(
        legado({ xml_retorno: retEnvEvento([retEvento({ cStat: '494', nProt: null })]) }),
        CRIADO,
      ),
    );
    expect(c.papel).toBe('livre');
  });

  it('papel is never decided here: it is the app rule applied to the written record', () => {
    const casos = [
      legado(),
      legado({ xml_retorno: retEnvEvento([retEvento({ cStat: '136' })]) }),
      legado({ xml_retorno: retEnvEvento([retEvento({ cStat: '573', nProt: null })]) }),
      legado({ xml_retorno: retEnvEvento([retEvento({ cStat: '494', nProt: null })]) }),
      legado({ xml_retorno: retEnvEvento([], { cStat: '215', xMotivo: 'Falha' }) }),
      legado({ xml_retorno: retEnvEvento([retEvento(), retEvento({ nSeq: 2 })]) }),
      legado({ xml_retorno: null, cStat: null }),
    ];
    for (const dados of casos) {
      const c = ok(converterCce(dados, CRIADO));
      const esperado =
        c.registro.estado === ESTADO_ENVI_NFE_MSG.concluido
          ? 'registrada'
          : ocupaSequencia(c.registro)
            ? 'ocupada'
            : 'livre';
      expect(c.papel).toBe(esperado);
    }
  });
});

describe('converterCce — refusals are named, never guessed', () => {
  it.each([
    ['no xml_enviado (stuck at iniciado)', { estado: '0', xml_enviado: null }],
    ['an empty xml_enviado', { xml_enviado: '' }],
  ])('sem-xml: %s', (_, over) => {
    expect(converterCce(legado(over), CRIADO)).toMatchObject({ ok: false, motivo: 'sem-xml' });
  });

  it('a never-sent document holds nothing — unless Flutter recorded it as registered', () => {
    expect(converterCce(legado({ xml_enviado: null }), CRIADO)).toEqual({
      ok: false,
      motivo: 'sem-xml',
      nSeqEvento: null,
      podeOcupar: true,
    });
    expect(
      converterCce(
        legado({ estado: ESTADO_ENVI_NFE_MSG.iniciado, xml_enviado: null, cStat: null }),
        CRIADO,
      ),
    ).toEqual({ ok: false, motivo: 'sem-xml', nSeqEvento: null, podeOcupar: false });
  });

  it('a refused document that was built keeps its sequence and may hold it', () => {
    // An unreadable reply on a sent event: the number is known, and nothing
    // Flutter stored proves a rejection (no cStat), so it may be SEFAZ's.
    expect(
      converterCce(
        legado({
          estado: ESTADO_ENVI_NFE_MSG.error,
          cStat: null,
          xml_enviado: envEvento({ nSeq: 4 }),
          xml_retorno: '<html>502</html>',
        }),
        CRIADO,
      ),
    ).toEqual({ ok: false, motivo: 'ilegivel', nSeqEvento: 4, podeOcupar: true });
  });

  it('near miss — a refused document Flutter stored as a rejection does not hold it', () => {
    expect(
      converterCce(
        legado({
          estado: ESTADO_ENVI_NFE_MSG.error,
          cStat: '494',
          xml_enviado: envEvento({ nSeq: 4 }),
          xml_retorno: '<html>502</html>',
        }),
        CRIADO,
      ),
    ).toEqual({ ok: false, motivo: 'ilegivel', nSeqEvento: 4, podeOcupar: false });
  });

  it.each([
    ['an enviado with no envEvento root', { xml_enviado: '<evento><x/></evento>' }],
    ['an enviado that is not XML', { xml_enviado: 'not xml at all' }],
    ['a non-numeric nSeqEvento', { xml_enviado: envEvento({ nSeq: 'x' }) }],
    ['a zero nSeqEvento', { xml_enviado: envEvento({ nSeq: 0 }) }],
    ['a three-digit nSeqEvento', { xml_enviado: envEvento({ nSeq: 100 }) }],
    ['a retorno with no retEnvEvento root', { xml_retorno: '<html>502 Bad Gateway</html>' }],
  ])('ilegivel: %s', (_, over) => {
    expect(converterCce(legado(over), CRIADO)).toMatchObject({ ok: false, motivo: 'ilegivel' });
  });

  it('nao-cce: a signed event of another type', () => {
    expect(
      converterCce(legado({ xml_enviado: envEvento({ tpEvento: '110111' }) }), CRIADO),
    ).toMatchObject({ ok: false, motivo: 'nao-cce' });
  });

  it('retorno-divergente: the reply names another sequence', () => {
    expect(
      converterCce(legado({ xml_retorno: retEnvEvento([retEvento({ nSeq: 2 })]) }), CRIADO),
    ).toMatchObject({ ok: false, motivo: 'retorno-divergente' });
  });

  it('retorno-divergente: the reply names another NF-e', () => {
    expect(
      converterCce(
        legado({ xml_retorno: retEnvEvento([retEvento({ chNFe: OUTRA_CHAVE })]) }),
        CRIADO,
      ),
    ).toMatchObject({ ok: false, motivo: 'retorno-divergente' });
  });

  it('near miss — a reply that omits nSeqEvento and chNFe is not a divergence', () => {
    const c = converterCce(
      legado({ xml_retorno: retEnvEvento([retEvento({ nSeq: null, chNFe: null })]) }),
      CRIADO,
    );
    expect(c).toMatchObject({ ok: true, papel: 'registrada' });
  });
});

describe('converterCce — xCorrecao is the REGISTERED text', () => {
  it('takes the text SEFAZ registered, not what the operator typed', () => {
    const c = ok(converterCce(legado(), CRIADO));
    expect(c.registro.xCorrecao).toBe(TEXTO);
    expect(c.registro.xCorrecao).not.toBe(DIGITADO);
  });

  it('decodes exactly once: a double-escaped era text keeps its literal entity', () => {
    const c = ok(
      converterCce(
        legado({
          xml_enviado: envEvento({
            xCorrecao: 'Troca o texto &amp;quot;caixa&amp;quot; do item 2',
          }),
        }),
        CRIADO,
      ),
    );
    expect(c.registro.xCorrecao).toBe('Troca o texto &quot;caixa&quot; do item 2');
  });

  it('near miss — a single escape decodes to the character', () => {
    const c = ok(
      converterCce(
        legado({
          xml_enviado: envEvento({ xCorrecao: 'Troca o texto &quot;caixa&quot; do item 2' }),
        }),
        CRIADO,
      ),
    );
    expect(c.registro.xCorrecao).toBe('Troca o texto "caixa" do item 2');
  });

  it('a 14-character registered text falls back to the trimmed justificativa, with a warning', () => {
    const c = ok(
      converterCce(
        legado({
          xml_enviado: envEvento({ xCorrecao: 'Texto curto ab' }),
          justificativa: `  ${DIGITADO}\n`,
        }),
        CRIADO,
      ),
    );
    expect(c.registro.xCorrecao).toBe(DIGITADO);
    expect(c.avisos).toContain('xcorrecao-do-justificativa');
  });

  it('near miss — 15 characters is enough: no fallback', () => {
    const c = ok(
      converterCce(legado({ xml_enviado: envEvento({ xCorrecao: 'Texto curto abc' }) }), CRIADO),
    );
    expect(c.registro.xCorrecao).toBe('Texto curto abc');
    expect(c.avisos).not.toContain('xcorrecao-do-justificativa');
  });

  it('xcorrecao-invalido when neither text fits the bound', () => {
    expect(
      converterCce(
        legado({ xml_enviado: envEvento({ xCorrecao: 'curto' }), justificativa: 'curto' }),
        CRIADO,
      ),
    ).toMatchObject({ ok: false, motivo: 'xcorrecao-invalido' });
  });
});

describe('converterCce — timestamps and warnings', () => {
  it('a missing timestamp uses the source create time, with a warning', () => {
    const c = ok(converterCce(legado({ timestamp: undefined }), CRIADO));
    expect(c.registro.timestamp).toBe(CRIADO);
    expect(c.registro.ultima_modificacao).toBe(CRIADO);
    expect(c.avisos).toContain('timestamp-ausente');
  });

  it('near miss — a µs-sized number is not a legacy ms value: it is NOT rescaled', () => {
    const c = ok(converterCce(legado({ timestamp: TS * 1000 }), CRIADO));
    expect(c.registro.timestamp).toBe(CRIADO);
    expect(c.avisos).toContain('timestamp-ausente');
  });

  it('a Timestamp-like value is read through toMillis', () => {
    const c = ok(converterCce(legado({ timestamp: { toMillis: () => TS } }), CRIADO));
    expect(c.registro.timestamp).toBe(TS);
    expect(c.avisos).not.toContain('timestamp-ausente');
  });

  it('no timestamp and no create time: null, still written', () => {
    const c = ok(converterCce(legado({ timestamp: null }), null));
    expect(c.registro.timestamp).toBeNull();
  });

  it('a registration with tpAmb=2 is flagged homologacao (still counted)', () => {
    const c = ok(
      converterCce(legado({ xml_retorno: retEnvEvento([retEvento({ tpAmb: '2' })]) }), CRIADO),
    );
    expect(c.papel).toBe('registrada');
    expect(c.avisos).toContain('homologacao');
  });

  it('a registration with no nProt is flagged sem-nprot', () => {
    const c = ok(
      converterCce(legado({ xml_retorno: retEnvEvento([retEvento({ nProt: null })]) }), CRIADO),
    );
    expect(c.registro.nProt).toBeNull();
    expect(c.avisos).toContain('sem-nprot');
  });

  it('Flutter said concluido but the reply is a rejection: estado-legado-divergente', () => {
    const c = ok(
      converterCce(legado({ xml_retorno: retEnvEvento([retEvento({ cStat: '494' })]) }), CRIADO),
    );
    expect(c.registro.estado).toBe(ESTADO_ENVI_NFE_MSG.error);
    expect(c.avisos).toContain('estado-legado-divergente');
  });

  it('Flutter said error but the reply is a 135: estado-legado-divergente', () => {
    const c = ok(converterCce(legado({ estado: ESTADO_ENVI_NFE_MSG.error }), CRIADO));
    expect(c.registro.estado).toBe(ESTADO_ENVI_NFE_MSG.concluido);
    expect(c.avisos).toContain('estado-legado-divergente');
  });

  it('every record it writes passes cartaCorrecaoSchema unchanged', () => {
    const c = ok(converterCce(legado(), CRIADO));
    expect(cartaCorrecaoSchema.parse(c.registro)).toEqual(c.registro);
  });
});

describe('planejarEscrita — convergence', () => {
  const registro = ok(converterCce(legado(), CRIADO)).registro;

  it('absent target → criar', () => {
    expect(planejarEscrita(undefined, registro)).toBe('criar');
  });

  it('⚠️ IDEMPOTENCE: a second pass over the written record plans nothing', () => {
    const gravado = structuredClone(registro);
    const segunda = ok(converterCce(legado(), CRIADO)).registro;
    expect(planejarEscrita(gravado, segunda)).toBe('ja-igual');
  });

  it('an absent nullable key reads as null — no rewrite for it', () => {
    const { tpEmis: _omitido, ...semTpEmis } = registro;
    expect(planejarEscrita(semTpEmis, registro)).toBe('ja-igual');
  });

  it.each(Object.keys(cartaCorrecaoSchema.shape))(
    'a stored record differing in %s → regravar',
    (k) => {
      const atual = (registro as Record<string, unknown>)[k];
      const outro = { ...registro, [k]: atual === 'sentinela' ? 'outro' : 'sentinela' };
      expect(planejarEscrita(outro, registro)).toBe('regravar');
    },
  );

  it('near miss — the same digits as a string are not the same nSeqEvento', () => {
    expect(registrosIguais({ ...registro, nSeqEvento: '1' }, registro)).toBe(false);
  });
});

describe('auditarSequencias — where the next CC-e may not go through', () => {
  const nfe = 'pedidos/P1/nfev4/s1';
  const registro = (nSeqEvento: number, campos: Partial<CartaCorrecao> = {}) => {
    const base = ok(converterCce(legado(), CRIADO)).registro;
    return { ...base, nSeqEvento, ...campos };
  };
  const importada = (r: CartaCorrecao, n = nfe): EntradaAuditoria => ({
    nfe: n,
    tipo: 'importada',
    registro: r,
  });
  const recusada = (nSeqEvento: number | null, podeOcupar = true, n = nfe): EntradaAuditoria => ({
    nfe: n,
    tipo: 'recusada',
    nSeqEvento,
    podeOcupar,
  });

  it('1..k registered: nothing to report', () => {
    expect(auditarSequencias([importada(registro(1)), importada(registro(2))])).toEqual([]);
  });

  it('a gap is harmless now: {1, 3} sends 4 (the app takes the max), nothing to report', () => {
    expect(auditarSequencias([importada(registro(1)), importada(registro(3))])).toEqual([]);
  });

  it('a refused CC-e that may hold a number at or above the next one: invisivel', () => {
    expect(auditarSequencias([importada(registro(1)), recusada(2)])).toEqual([
      { nfe, proxima: 2, invisiveis: [2], motivos: ['invisivel'] },
    ]);
  });

  it('a refused CC-e with an unreadable sequence: invisivel, listed as null', () => {
    expect(auditarSequencias([importada(registro(1)), recusada(null)])).toMatchObject([
      { proxima: 2, invisiveis: [null], motivos: ['invisivel'] },
    ]);
  });

  it('near miss — a refused CC-e BELOW the next sequence is covered by the max', () => {
    expect(auditarSequencias([importada(registro(3)), recusada(2)])).toEqual([]);
  });

  it('near miss — a refused CC-e that cannot hold a number is not flagged', () => {
    expect(auditarSequencias([importada(registro(1)), recusada(5, false)])).toEqual([]);
  });

  it('the next sequence is the app rule: an error record with no verdict holds its number', () => {
    const semVeredito = registro(4, {
      estado: ESTADO_ENVI_NFE_MSG.error,
      cStat: null,
      nProt: null,
    });
    expect(
      auditarSequencias([importada(registro(1)), importada(semVeredito), recusada(4)]),
    ).toEqual([]);
    expect(
      auditarSequencias([importada(registro(1)), importada(semVeredito), recusada(5)]),
    ).toEqual([{ nfe, proxima: 5, invisiveis: [5], motivos: ['invisivel'] }]);
  });

  it('past 20: esgotada', () => {
    expect(auditarSequencias([importada(registro(20))])).toMatchObject([
      { proxima: 21, motivos: ['esgotada'] },
    ]);
  });

  it('near miss — exactly 20 still has room', () => {
    expect(auditarSequencias([importada(registro(19))])).toEqual([]);
  });

  it('NF-es never mix, and the result is sorted by NF-e', () => {
    const b = 'pedidos/P2/nfev4/s1';
    const a = 'pedidos/P0/nfev4/s1';
    expect(
      auditarSequencias([
        recusada(1, true, b),
        importada(registro(1)),
        recusada(null, true, a),
      ]).map((r) => r.nfe),
    ).toEqual([a, b]);
  });
});
