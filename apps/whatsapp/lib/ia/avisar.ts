import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { isGrpcStatusError } from '@delfrance/data/admin';
import { escreverAviso, resolverAviso } from '@delfrance/data/admin/avisos';
import {
  avisoCollection,
  configAtendimentoIaCollection,
  conversaCollection,
} from '@delfrance/data/admin/collections';
import { millisToMicros } from '@delfrance/core/datetime';
import {
  CANAL_AVISO,
  CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID,
  ESTADO_CONVERSA,
  esperaPessoaDesde,
  lerConfigAtendimentoIa,
  limitesAtendimentoIaSchema,
  ROTAS_AVISO,
  SEVERIDADE_AVISO,
  TIPO_AVISO,
} from '@delfrance/schemas';

/** Of new ones: the rest waits for the next run. */
const MAX_POR_VEZ = 200;
const MINUTO_MS = 60_000;

export interface ResultadoAvisos {
  criados: number;
  resolvidos: number;
  erros: { conversaId: string; codigo: string }[];
}

/**
 * Rings the bell for the chats that have waited for a person longer than the settings
 * allow, and silences it for the ones that no longer wait.
 */
export async function avisarEsperaIa(db: Firestore, agora = Date.now()): Promise<ResultadoAvisos> {
  const config = lerConfigAtendimentoIa(
    (
      await configAtendimentoIaCollection
        .docRef(db, {}, CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID)
        .get()
    ).data(),
  );
  // With the AI off or its settings broken, whoever already waits still does.
  const { minutosParaAviso } = config?.limites ?? limitesAtendimentoIaSchema.parse({});
  const resultado: ResultadoAvisos = { criados: 0, resolvidos: 0, erros: [] };
  const isolado = async (conversaId: string, fazer: () => Promise<void>) => {
    try {
      await fazer();
    } catch (err) {
      // One that fails must not hold the others; the next run tries it again.
      if (!isGrpcStatusError(err)) throw err;
      resultado.erros.push({ conversaId, codigo: String(err.code) });
    }
  };
  const agoraUs = millisToMicros(agora);

  const avisadas = new Set<string>();
  // ⚠️ Both whole, not only a first page: the oldest waits stay after their bell rang, and a
  // page of them would silence every customer who came later. And no cursor: over a field
  // inside a map, the Enterprise emulator finds nothing with one, and says nothing.
  const [abertos, atrasadas] = await Promise.all([
    // Index: avisos (tipo, resolvidoEm).
    avisoCollection
      .ref(db, {})
      .where('tipo', '==', TIPO_AVISO.atendimentoIaAguardando)
      .where('resolvidoEm', '==', null)
      .get(),
    // Index: chat (estadoConversa, atendimentoIa.aguardandoPessoaDesde).
    conversaCollection
      .ref(db, {})
      .where('estadoConversa', '==', ESTADO_CONVERSA.naoRespondido)
      .where('atendimentoIa.aguardandoPessoaDesde', '<=', agora - minutosParaAviso * MINUTO_MS)
      .orderBy('atendimentoIa.aguardandoPessoaDesde')
      .select('atendimentoIa.motivo')
      .get(),
  ]);
  for (const aviso of abertos.docs) {
    const conversaId = String(aviso.get('params.conversa'));
    avisadas.add(conversaId);
    await isolado(conversaId, async () => {
      const snap = await conversaCollection.docRef(db, {}, conversaId).get();
      const espera = snap.exists
        ? esperaPessoaDesde(conversaCollection.parseRead(snap.data()))
        : null;
      if (espera !== null && millisToMicros(espera) <= Number(aviso.get('criadoEm'))) return;
      if (await resolverAviso(db, aviso.id, 'atendida', { agoraUs })) resultado.resolvidos++;
      // That one was answered, and the customer waits again: a new one, which rings again.
      if (espera !== null) avisadas.delete(conversaId);
    });
  }
  for (const doc of atrasadas.docs) {
    if (resultado.criados + resultado.erros.length >= MAX_POR_VEZ) break;
    const conversaId = doc.id;
    if (avisadas.has(conversaId)) continue;
    await isolado(conversaId, async () => {
      await escreverAviso(
        db,
        {
          tipo: TIPO_AVISO.atendimentoIaAguardando,
          entidade: conversaId,
          severidade: SEVERIDADE_AVISO.atencao,
          canal: CANAL_AVISO.whatsapp,
          params: { conversa: conversaId, motivo: doc.get('atendimentoIa.motivo') ?? 'sugestao' },
          urlInterna: { rota: ROTAS_AVISO.conversa.build(conversaId), campo: null },
        },
        { increment: (by) => FieldValue.increment(by), agoraUs },
      );
      resultado.criados++;
    });
  }
  return resultado;
}
