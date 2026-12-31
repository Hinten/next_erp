import { z } from 'zod';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import {
  configAtendimentoIaCollection,
  integracaoCollection,
  versaoPromptIaCollection,
} from '@delfrance/data/admin/collections';
import {
  CAMPOS_EDITAVEIS_CONFIG_IA,
  CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID as DOC_ID,
  configAtendimentoIaParaEditar,
  configAtendimentoIaSchema,
  faltaParaLigarIa,
  lacunasDaPolitica,
  lacunasDoPrompt,
  modoAtendimentoIaSchema,
  MODOS_DISPONIVEIS_IA,
  PROMPT_PADRAO_ATENDIMENTO_IA,
  promptAtendimentoIaSchema,
  versaoPromptIaSchema,
  type ConfigAtendimentoIa,
} from '@delfrance/schemas';

/** Someone saved after this page was opened. */
export class ConfigIaConflitoError extends Error {
  constructor() {
    super('Outra pessoa alterou estas configurações. Recarregue para ver os valores atuais.');
    this.name = 'ConfigIaConflitoError';
  }
}

/** The change is not allowed; the message says why, for the person who asked. */
export class ConfigIaRecusadaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigIaRecusadaError';
  }
}

/** The model or Google did not answer. Trying again may work. */
export class IaIndisponivelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IaIndisponivelError';
  }
}

const revisao = z.number().int().nonnegative();
/** The fields themselves are checked together with the stored ones. */
export const salvarConfigIaSchema = z.object({
  revisao,
  config: z.record(z.string(), z.unknown()),
});
export const publicarPromptIaSchema = z.object({
  revisao,
  nota: z.string().trim().max(300),
  /** Republish this version instead of the draft. 0 is the text shipped with the system. */
  restaurar: revisao.nullable().default(null),
});

const NIVEIS = modoAtendimentoIaSchema.options;

/** Reads the settings and refuses a change made over an older revision. */
async function abrir(tx: Transaction, db: Firestore, revisaoVista: number) {
  const ref = configAtendimentoIaCollection.docRef(db, {}, DOC_ID);
  const { config } = configAtendimentoIaParaEditar((await tx.get(ref)).data());
  if (config.revisao !== revisaoVista) throw new ConfigIaConflitoError();
  return { ref, config };
}

const carimbar = (config: ConfigAtendimentoIa, uid: string): ConfigAtendimentoIa => ({
  ...config,
  revisao: config.revisao + 1,
  ultimaModificacao: Date.now(),
  alteradoPor: uid,
});

/** Saves what the page edits. A field the page did not send keeps its stored value. */
export function salvarConfigIa(
  db: Firestore,
  uid: string,
  pedido: z.infer<typeof salvarConfigIaSchema>,
): Promise<{ revisao: number }> {
  return db.runTransaction(async (tx) => {
    const { ref, config: atual } = await abrir(tx, db, pedido.revisao);
    const enviados = CAMPOS_EDITAVEIS_CONFIG_IA.filter((c) => Object.hasOwn(pedido.config, c));
    const lida = configAtendimentoIaSchema.safeParse({
      ...atual,
      ...Object.fromEntries(enviados.map((c) => [c, pedido.config[c]])),
    });
    if (!lida.success) {
      const problema = lida.error.issues[0]!;
      throw new ConfigIaRecusadaError(`${problema.path.join('.')}: ${problema.message}`);
    }

    // The old-chats tool leaves [PRAZO] where a chat had a deadline: a customer must not read it.
    const incompleta = lida.data.politicas.find((p) => p.ativa && lacunasDaPolitica(p).length > 0);
    if (incompleta)
      throw new ConfigIaRecusadaError(
        `Preencha ${lacunasDaPolitica(incompleta).join(', ')} na política "${incompleta.titulo}" antes de ativar.`,
      );

    // Only what goes UP is checked: turning the AI off must work even if an account broke.
    const subindo = Object.entries(lida.data.contas).filter(
      ([id, { modo }]) =>
        NIVEIS.indexOf(modo) > NIVEIS.indexOf(atual.contas[id]?.modo ?? NIVEIS[0]!),
    );
    for (const [id, { modo }] of subindo) {
      if (!MODOS_DISPONIVEIS_IA.includes(modo))
        throw new ConfigIaRecusadaError('Este modo ainda não está disponível.');
      const snap = await tx.get(integracaoCollection.docRef(db, {}, id));
      const falta = snap.exists
        ? faltaParaLigarIa(integracaoCollection.parseRead(snap.data(), snap.ref.path))
        : ['conta não encontrada'];
      if (falta.length > 0)
        throw new ConfigIaRecusadaError(
          `Não é possível ligar a IA nesta conta: ${falta.join(', ')}.`,
        );
    }

    const nova = carimbar(lida.data, uid);
    tx.set(ref, nova);
    return { revisao: nova.revisao };
  });
}

/** Publishes the draft, or an older version again, under the next number. */
export function publicarPromptIa(
  db: Firestore,
  uid: string,
  { revisao: vista, nota, restaurar }: z.infer<typeof publicarPromptIaSchema>,
): Promise<{ revisao: number; numero: number }> {
  return db.runTransaction(async (tx) => {
    const { ref, config } = await abrir(tx, db, vista);
    const versao = (n: number) =>
      versaoPromptIaCollection.docRef(db, { agenteId: DOC_ID }, String(n));

    let prompt = config.rascunho;
    if (restaurar === 0) prompt = PROMPT_PADRAO_ATENDIMENTO_IA;
    else if (restaurar !== null) {
      const antiga = versaoPromptIaSchema.safeParse((await tx.get(versao(restaurar))).data());
      if (!antiga.success) throw new ConfigIaRecusadaError('Versão não encontrada.');
      prompt = antiga.data.prompt;
    }
    if (prompt === null) throw new ConfigIaRecusadaError('Não há rascunho para publicar.');
    if (prompt.identidade.trim() === '' || prompt.atendimento.trim() === '')
      throw new ConfigIaRecusadaError(
        'Preencha "Identidade e tom" e "Como atender" para publicar.',
      );

    const lacunas = lacunasDoPrompt(prompt);
    if (lacunas.length > 0)
      throw new ConfigIaRecusadaError(
        `Preencha ou apague nas instruções antes de publicar: ${lacunas.join(', ')}.`,
      );

    // From the newest version, not `versaoPublicada`: a repaired document has lost that one.
    const ultima = await tx.get(
      versaoPromptIaCollection.ref(db, { agenteId: DOC_ID }).orderBy('numero', 'desc').limit(1),
    );
    const numero = Number(ultima.docs[0]?.id ?? 0) + 1;
    const nova = carimbar(
      {
        ...config,
        versaoPublicada: numero,
        rascunho: restaurar === null ? null : config.rascunho,
      },
      uid,
    );
    // `create`: a version that exists is never rewritten.
    tx.create(
      versao(numero),
      versaoPromptIaSchema.parse({
        numero,
        prompt: promptAtendimentoIaSchema.parse(prompt),
        nota: nota === '' ? null : nota,
        publicadoPor: uid,
        publicadoEm: nova.ultimaModificacao,
        restauradaDe: restaurar,
      }),
    );
    tx.set(ref, nova);
    return { revisao: nova.revisao, numero };
  });
}
