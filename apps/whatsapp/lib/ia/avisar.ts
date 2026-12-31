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
  const [atrasadas, abertos] = await Promise.all([
    // Index: chat (estadoConversa, atendimentoIa.aguardandoPessoaDesde).
    conversaCollection
      .ref(db, {})
      .where('estadoConversa', '==', ESTADO_CONVERSA.naoRespondido)
      .where('atendimentoIa.aguardandoPessoaDesde', '<=', agora - minutosParaAviso * MINUTO_MS)
      .orderBy('atendimentoIa.aguardandoPessoaDesde')
      .limit(MAX_POR_VEZ)
      .get(),
    // Index: avisos (tipo, resolvidoEm).
    avisoCollection
      .ref(db, {})
      .where('tipo', '==', TIPO_AVISO.atendimentoIaAguardando)
      .where('resolvidoEm', '==', null)
      .limit(MAX_POR_VEZ)
      .get(),
  ]);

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
  for (const aviso of abertos.docs) {
    const conversaId = String(aviso.get('params.conversa'));
    avisadas.add(conversaId);
    await isolado(conversaId, async () => {
      const snap = await conversaCollection.docRef(db, {}, conversaId).get();
      if (snap.exists && esperaPessoaDesde(conversaCollection.parseRead(snap.data())) !== null)
        return;
      if (await resolverAviso(db, aviso.id, 'atendida', { agoraUs })) resultado.resolvidos++;
    });
  }
  for (const doc of atrasadas.docs) {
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
