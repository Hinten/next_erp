import type { DocumentSnapshot, Firestore, Transaction } from 'firebase-admin/firestore';
import {
  clienteCollection,
  conversaCollection,
  mensagemCollection,
  integracaoCollection,
  whatsappIdentidadeCollection,
  whatsappConversaCollection,
  whatsappVinculoCollection,
} from '@delfrance/data/admin/collections';
import {
  formatTelefoneInternacional,
  normalizeTelefoneInternacional,
  telefoneCanonicoWhatsapp,
  telefoneCorrespondeWhatsapp,
  telefoneShapesWhatsapp,
} from '@delfrance/core/phone';
import { corToEtiquetaArgb } from '@delfrance/core/cor';
import {
  ESTADO_CONVERSA,
  ESTADO_ENVIO,
  ORIGEM_CONVERSA,
  TIPO_MENSAGEM,
  prazoWhatsapp,
  type Cliente,
  type Integracao,
  type WhatsappDestino,
  buildClienteBuscaPatch,
  buildClienteTelefonePatch,
  ClienteTelefoneConflitoError,
  escolherClienteAmbiguo,
  idFromRefOrNull,
  nomeDoContato,
  nomePlaceholder,
  normalizeNome,
} from '@delfrance/schemas';
import { prepararSessaoIa } from '@/lib/ia/sessao';
import { sha256Hex } from './ids';

export interface ContatoWhatsapp {
  integracaoId: string;
  portfolioId: string | null;
  bsuid: string | null;
  telefone: string | null;
  nome: string | null;
  timestamp: number;
}
export interface IdentidadeWhatsapp {
  id: string;
  escopo: string;
  tipo: 'bsuid' | 'telefone';
  valor: string;
}
export interface ContatoResolvido {
  kind: 'resolved';
  clienteId: string;
  conversaId: string;
  nome: string;
  destino: WhatsappDestino;
}
export type ResolucaoContato = ContatoResolvido | { kind: 'pending'; motivo: string };
export class WhatsappVinculoConflitoError extends Error {
  constructor(
    message: string,
    readonly clienteId: string | null = null,
    readonly conversaId: string | null = null,
  ) {
    super(message);
    this.name = 'WhatsappVinculoConflitoError';
  }
}
export function identidadeWhatsappId(escopo: string, tipo: string, valor: string): string {
  return sha256Hex(JSON.stringify([escopo, tipo, valor]));
}
export function conversaWhatsappKey(integracaoId: string, clienteId: string): string {
  return sha256Hex(JSON.stringify([integracaoId, clienteId]));
}
export function vinculoWhatsappId(contato: ContatoWhatsapp): string {
  return identidadeWhatsappId(
    contato.integracaoId,
    contato.bsuid ? 'bsuid' : 'telefone',
    contato.bsuid ?? contato.telefone ?? '',
  );
}
export function identidadesDoContato(contato: ContatoWhatsapp): IdentidadeWhatsapp[] {
  const result: IdentidadeWhatsapp[] = [];
  if (contato.bsuid && contato.portfolioId)
    result.push({
      id: identidadeWhatsappId(contato.portfolioId, 'bsuid', contato.bsuid),
      escopo: contato.portfolioId,
      tipo: 'bsuid',
      valor: contato.bsuid,
    });
  if (contato.telefone)
    result.push({
      id: identidadeWhatsappId(contato.integracaoId, 'telefone', contato.telefone),
      escopo: contato.integracaoId,
      tipo: 'telefone',
      valor: contato.telefone,
    });
  return result;
}
/**
 * The name a WhatsApp contact gives a stored name, or `null` to keep it.
 *
 * A real name (operator-typed or received earlier) is never replaced. A
 * {@link nomePlaceholder} — empty, `Anônimo`, ONE character, or a phone — yields
 * to a real received name, else to the formatted phone (Lucas, 2026-12-15:
 * "one character → the phone number"). With nothing stored, even a
 * placeholder received name beats none.
 */
export function nomeAtualizado(
  atual: string | null | undefined,
  recebido: string | null,
  telefone: string | null,
): string | null {
  if (!nomePlaceholder(atual)) return null;
  const real = normalizeNome(recebido);
  const melhor =
    real != null && !nomePlaceholder(real)
      ? real
      : telefone
        ? formatTelefoneInternacional(telefone)
        : normalizeNome(atual) == null
          ? real
          : null;
  return melhor != null && melhor !== atual ? melhor : null;
}
export function nomeIdentificado(
  nome: string | null | undefined,
  recebido: string | null,
  telefone: string | null = null,
): string {
  return (
    nomeAtualizado(nome, recebido, telefone) ?? (normalizeNome(nome) != null ? nome! : 'Cliente')
  );
}
/** The phone a placeholder name is replaced with: the canonical 9th-digit form. */
export function telefoneDoNome(contato: Pick<ContatoWhatsapp, 'telefone'>): string | null {
  return contato.telefone ? telefoneCanonicoWhatsapp(contato.telefone) : null;
}
/**
 * Whether the resolver files a STORED claim's messages under its `clienteId`:
 * an active claim, or a retired BSUID that has a successor (its late messages
 * are still that contact's). A retired phone never routes on its own: an older
 * message waits for an operator, a newer one is a new owner. "Trocar cliente"
 * moves exactly these, so a late message never re-creates the old cliente's chat.
 */
export function identidadeRoteiaCliente(
  identidade: Pick<WhatsappIdentidadeLida, 'tipo' | 'ativa' | 'sucessoraId'>,
): boolean {
  return identidade.ativa || (identidade.tipo === 'bsuid' && Boolean(identidade.sucessoraId));
}
type WhatsappIdentidadeLida = ReturnType<typeof whatsappIdentidadeCollection.parseRead>;
export function telefoneAtual(cliente: Pick<Cliente, 'telefone'>): string | null {
  return normalizeTelefoneInternacional(cliente.telefone ?? '');
}
/** Rows read per lookup; rule 6 picks among them. More is a cadastro problem, not a routing one. */
export const LIMITE_CADASTROS_POR_TELEFONE = 10;
/** Conversations a cliente may have had moved away ("Trocar cliente") in one integration. */
const LIMITE_CONVERSAS_MOVIDAS = 20;
/** Clientes whose MAIN phone is this WhatsApp number, both 9th-digit spellings included. */
export async function clientesPorTelefone(tx: Transaction, db: Firestore, telefone: string) {
  return tx.get(
    clienteCollection
      .ref(db, {})
      .where('telefone', 'in', telefoneShapesWhatsapp(telefone))
      .limit(LIMITE_CADASTROS_POR_TELEFONE),
  );
}
/**
 * The deterministic id of the cliente an unknown contact creates on its own: one
 * per phone (canonical 9th-digit form), or per portfolio BSUID when there is no
 * phone. Concurrent first messages therefore converge on ONE cliente (rule 7,
 * tier 0), and the same number writing to two integrations shares it.
 */
export function clienteAutomaticoWhatsappId(contato: ContatoWhatsapp): string | null {
  const telefone = contato.telefone ? telefoneCanonicoWhatsapp(contato.telefone) : null;
  if (telefone) return sha256Hex(JSON.stringify(['whatsapp-cliente', 'telefone', telefone]));
  if (contato.bsuid && contato.portfolioId)
    return sha256Hex(
      JSON.stringify(['whatsapp-cliente', 'bsuid', contato.portfolioId, contato.bsuid]),
    );
  return null;
}
/** The cliente an unknown contact creates: its profile name, else its phone. */
export function novoClienteWhatsapp(contato: ContatoWhatsapp, agora: number): Cliente {
  const telefone = contato.telefone ? telefoneCanonicoWhatsapp(contato.telefone) : null;
  const nome = nomeDoContato([contato.nome], telefone);
  return clienteCollection.parse({
    nome,
    telefone,
    ...buildClienteBuscaPatch({ nome, telefone }),
    // Same as the manual create; a BSUID-only cliente leaves the phone to a later import.
    telefoneGerenciado: telefone != null,
    timestamp: agora,
    ultimaModificacao: agora,
  });
}
/**
 * The motive of a contact still waiting in the manual queue, or `null`. While an
 * operator has not decided, later messages join the queue instead of being linked
 * automatically, so the operator's decision is never pre-empted by a second one.
 */
async function motivoVinculoAguardando(
  tx: Transaction,
  db: Firestore,
  contato: ContatoWhatsapp,
): Promise<string | null> {
  const ids = new Set<string>();
  if (contato.bsuid) ids.add(identidadeWhatsappId(contato.integracaoId, 'bsuid', contato.bsuid));
  if (contato.telefone)
    ids.add(identidadeWhatsappId(contato.integracaoId, 'telefone', contato.telefone));
  const snaps = await Promise.all(
    [...ids].map((id) => tx.get(whatsappVinculoCollection.docRef(db, {}, id))),
  );
  for (const snap of snaps) {
    if (!snap.exists) continue;
    const vinculo = whatsappVinculoCollection.parseRead(snap.data());
    if (vinculo.estado === 'aguardando') return vinculo.motivo;
  }
  return null;
}

/** Reads the reservation and conversation before returning a write closure. */
export async function prepararConversa(
  tx: Transaction,
  db: Firestore,
  contato: ContatoWhatsapp,
  clienteId: string,
  nome: string,
  conta: Integracao,
  identidade: IdentidadeWhatsapp,
  podeAtualizarDestino: boolean,
  options: {
    predecessorId?: string;
    ultimaMensagemEm?: number | null;
    /** A customer wrote and nobody decided anything: the AI may take a NEW conversa. */
    comIa?: boolean;
  } = {},
) {
  const key = conversaWhatsappKey(contato.integracaoId, clienteId);
  const claimRef = whatsappConversaCollection.docRef(db, {}, key);
  const claim = await tx.get(claimRef);
  let conversaId = claim.exists
    ? String(claim.data()?.conversaId)
    : sha256Hex(JSON.stringify(['whatsapp', contato.integracaoId, clienteId]));
  let conversaRef = conversaCollection.docRef(db, {}, conversaId);
  let snap = await tx.get(conversaRef);
  // "Trocar cliente" moves a conversation to another cliente and keeps its id,
  // which was derived from the cliente it left. That cliente's next conversation
  // takes the next id in a fixed sequence instead of writing into the other
  // cliente's chat; fixed, so concurrent first messages still converge.
  for (
    let n = 1;
    !claim.exists &&
    snap.exists &&
    idFromRefOrNull(conversaCollection.parseRead(snap.data()).clienteOuterRef) !== clienteId;
    n++
  ) {
    if (n > LIMITE_CONVERSAS_MOVIDAS)
      throw new Error('Conversas demais movidas deste cliente nesta integração.');
    conversaId = sha256Hex(JSON.stringify(['whatsapp', contato.integracaoId, clienteId, n]));
    conversaRef = conversaCollection.docRef(db, {}, conversaId);
    snap = await tx.get(conversaRef);
  }
  const current = snap.exists ? conversaCollection.parseRead(snap.data()) : null;
  const previous = current?.whatsappDestino ?? null;
  const changesIdentity = !previous || previous.identidadeId !== identidade.id;
  const identityClock = previous?.ultimaIdentificacaoEm ?? previous?.ultimaMensagemEm ?? -1;
  const newer = !previous || contato.timestamp > identityClock;
  const verifiedTie =
    options.predecessorId === previous?.identidadeId && contato.timestamp === identityClock;
  const messageClock = Object.hasOwn(options, 'ultimaMensagemEm')
    ? (options.ultimaMensagemEm ?? null)
    : contato.timestamp;
  const refreshWindow =
    !options.predecessorId &&
    !changesIdentity &&
    messageClock != null &&
    messageClock > (previous?.ultimaMensagemEm ?? -1);
  const update = !previous || (podeAtualizarDestino && (newer || verifiedTie || refreshWindow));
  const destino: WhatsappDestino = update
    ? {
        tipo: identidade.tipo,
        valor: identidade.valor,
        identidadeId: identidade.id,
        revision: (previous?.revision ?? 0) + (changesIdentity ? 1 : 0),
        ultimaIdentificacaoEm: Math.max(identityClock, contato.timestamp),
        ultimaMensagemEm: options.predecessorId
          ? changesIdentity
            ? null
            : (previous?.ultimaMensagemEm ?? null)
          : !changesIdentity && previous?.ultimaMensagemEm != null
            ? Math.max(previous.ultimaMensagemEm, messageClock ?? -1)
            : messageClock,
      }
    : previous;
  const sessaoIa =
    options.comIa && !snap.exists
      ? await prepararSessaoIa(tx, db, {
          conversaId,
          contaId: contato.integracaoId,
          mensagemEm: contato.timestamp,
          reaberta: false,
        })
      : null;
  return {
    conversaId,
    destino,
    write() {
      if (!claim.exists)
        tx.create(
          claimRef,
          whatsappConversaCollection.parse({
            integracaoId: contato.integracaoId,
            clienteId,
            conversaId,
          }),
        );
      if (!snap.exists) {
        tx.create(
          conversaRef,
          conversaCollection.parse({
            nome,
            origem: ORIGEM_CONVERSA.whatsapp,
            clienteOuterRef: 'documents/clientes/' + clienteId,
            integracaoOuterRef: 'documents/integracao/' + contato.integracaoId,
            sender_id: null,
            id: conta.phoneNumberId,
            usarioOuterRef: null,
            data_cadastro: contato.timestamp,
            ultima_modificacao: contato.timestamp,
            ultimaModificacaoIntegracao: contato.timestamp,
            prazo_resposta: prazoWhatsapp(destino.ultimaMensagemEm),
            whatsappDestino: destino,
            cor_etiqueta: corToEtiquetaArgb(conta.cor) ?? 0,
            externalLink:
              destino.tipo === 'telefone'
                ? 'https://api.whatsapp.com/send?phone=' + destino.valor
                : null,
            estadoConversa: ESTADO_CONVERSA.naoRespondido,
            atendido: false,
            ...(sessaoIa?.atendimentoIa ? { atendimentoIa: sessaoIa.atendimentoIa } : {}),
          }),
        );
        sessaoIa?.gravarControle();
        tx.create(
          mensagemCollection.docRef(db, { conversaId }, 'evento_nova'),
          mensagemCollection.parse({
            tipo: TIPO_MENSAGEM.evento,
            estadoEnvio: ESTADO_ENVIO.salva,
            conteudo: 'Nova conversa iniciada por ' + nome + '.',
            timestamp: contato.timestamp,
          }),
        );
      } else if (
        update ||
        nomeIdentificado(current?.nome, nome, telefoneDoNome(contato)) !== current?.nome
      ) {
        tx.update(conversaRef, {
          nome: nomeIdentificado(current?.nome, nome, telefoneDoNome(contato)),
          whatsappDestino: destino,
          externalLink:
            destino.tipo === 'telefone'
              ? 'https://api.whatsapp.com/send?phone=' + destino.valor
              : null,
          prazo_resposta: prazoWhatsapp(destino.ultimaMensagemEm),
        });
      }
    },
  };
}

/** Replay authorization participates in the transaction that would change identity/chat state. */
export type ValidarReplayContato = (
  tx: Transaction,
  planned: { clienteId: string; conversaId: string },
) => Promise<void>;

/**
 * Resolves an inbound contact to a cliente with as little operator work as
 * possible (Lucas, 2026-12-15), in this order — the legacy `discover_user.dart`
 * order, which #1084 had cut short at step 2:
 *
 *  0. a contact still waiting in the manual queue keeps waiting there;
 *  1. a known WhatsApp identity (the `whatsappIdentidades` claim): an active BSUID
 *     wins; an active phone claim routes to its cliente — "same cliente, unless
 *     taken": when that cliente no longer has the number as its main phone AND
 *     another cliente does, an automatic claim follows the cadastro (a manual one
 *     never moves);
 *  2. the cadastro: clientes whose MAIN phone is this number, 9th-digit spellings
 *     included; several → migration rule 6 ({@link escolherClienteAmbiguo});
 *  3. nobody: a new cliente, created in the same transaction under a deterministic
 *     id ({@link clienteAutomaticoWhatsappId}).
 *
 * Every automatic choice other than a plain match leaves an event in the chat.
 * An operator-decided replay (`validarReplay`) decides nothing automatically: it
 * re-applies the operator's decision or stays pending, as before.
 *
 * Every identity proof and canonical reservation is read in the winning transaction.
 */
export async function resolverContatoWhatsapp(
  db: Firestore,
  contato: ContatoWhatsapp,
  validarReplay?: ValidarReplayContato,
  options: { ultimaMensagemEm?: number | null } = {},
): Promise<ResolucaoContato> {
  // Without a portfolio a BSUID identifies nobody, but the phone still does
  // (`identidadesDoContato` skips the BSUID), so only a phoneless contact waits.
  const specs = identidadesDoContato(contato);
  if (!specs.length)
    return {
      kind: 'pending',
      motivo:
        contato.bsuid && !contato.portfolioId
          ? 'Configure o portfólio empresarial da integração para identificar este BSUID.'
          : 'Contato sem identidade utilizável.',
    };
  const automatico = !validarReplay;
  const usaBsuid = specs[0]!.tipo === 'bsuid';
  return db.runTransaction(async (tx): Promise<ResolucaoContato> => {
    const contaSnap = await tx.get(integracaoCollection.docRef(db, {}, contato.integracaoId));
    if (!contaSnap.exists) return { kind: 'pending', motivo: 'Integração não encontrada.' };
    const conta = integracaoCollection.parseRead(contaSnap.data());
    if (usaBsuid && conta.portfolioId !== contato.portfolioId)
      return { kind: 'pending', motivo: 'O portfólio da integração mudou; reprocesse a mensagem.' };
    // 0. The operator's pending decision is never pre-empted by an automatic one.
    if (automatico) {
      const aguardando = await motivoVinculoAguardando(tx, db, contato);
      if (aguardando != null) return { kind: 'pending', motivo: aguardando };
    }
    const snaps = await Promise.all(
      specs.map((spec) => tx.get(whatsappIdentidadeCollection.docRef(db, {}, spec.id))),
    );
    const identities = snaps.map((snap) =>
      snap.exists ? whatsappIdentidadeCollection.parseRead(snap.data()) : null,
    );
    const primaryStored = identities[0];
    const ignoredPhoneIds = new Set(
      primaryStored?.tipo === 'bsuid' && primaryStored.ativa && primaryStored.confirmadaManualmente
        ? primaryStored.aliasesTelefoneIgnorados
        : [],
    );
    const ignorePhone = (index: number) =>
      specs[index]?.tipo === 'telefone' && ignoredPhoneIds.has(specs[index]!.id);
    const iTelefone = specs.findIndex((spec) => spec.tipo === 'telefone');
    const telefoneUsavel = iTelefone >= 0 && !ignorePhone(iTelefone);
    const bsuid = usaBsuid ? identities[0] : null;
    const telefone = telefoneUsavel ? identities[iTelefone] : null;
    const cadastro =
      contato.telefone && telefoneUsavel
        ? (await clientesPorTelefone(tx, db, contato.telefone)).docs
        : [];
    const noCadastro = (id: string) => cadastro.some((doc) => doc.id === id);

    // 1. A known WhatsApp identity.
    let clienteId: string | null = null;
    /** Spec indexes whose stored claim is overwritten to point at the chosen cliente. */
    const reapontar = new Set<number>();
    /** A phone the cadastro gives to someone else is not claimed for a BSUID's cliente. */
    let criarTelefone = true;
    if (bsuid && identidadeRoteiaCliente(bsuid)) {
      clienteId = bsuid.clienteId;
      criarTelefone = !cadastro.length || noCadastro(clienteId);
    } else if (telefone?.ativa) {
      // A number handed to a new owner AUTOMATICALLY (below) records when, as
      // `vinculadaDesde`. A late message from before it — a retry, a sweep
      // re-drive — may be the previous owner's, so it is never filed in the new
      // one's chat. Strictly before: a redelivery of the message that moved the
      // number still reaches its new owner.
      if (contato.timestamp < (telefone.vinculadaDesde ?? -Infinity))
        return {
          kind: 'pending',
          motivo: 'Mensagem anterior à troca de dono deste número. Confirme o cliente.',
        };
      clienteId = telefone.clienteId;
      if (
        automatico &&
        !telefone.confirmadaManualmente &&
        cadastro.length &&
        !noCadastro(telefone.clienteId)
      ) {
        clienteId = null;
        reapontar.add(iTelefone);
      }
    } else if (telefone) {
      // Retired by a number change. A message from before that change is history
      // of the old cliente, for an operator; a later one is a new owner.
      if (!automatico || contato.timestamp <= (telefone.ultimaTransicaoEm ?? -Infinity))
        return {
          kind: 'pending',
          motivo: 'O vínculo deste telefone está inativo. Confirme o cliente.',
        };
      reapontar.add(iTelefone);
    }
    let clienteSnap: DocumentSnapshot | null = clienteId
      ? await tx.get(clienteCollection.docRef(db, {}, clienteId))
      : null;
    if (clienteSnap && !clienteSnap.exists) {
      const apagado = clienteId;
      const via = identities.find((identity) => identity?.clienteId === apagado);
      if (!automatico || !via?.ativa)
        return { kind: 'pending', motivo: 'O cliente vinculado não existe mais.' };
      // The claimed cliente was deleted: decide again, and move its claims.
      identities.forEach((identity, i) => {
        if (identity?.ativa && identity.clienteId === apagado && !ignorePhone(i)) reapontar.add(i);
      });
      clienteId = null;
      clienteSnap = null;
    }

    let novo: Cliente | null = null;
    let ambiguos = 0;
    if (!clienteId) {
      // 2. The cadastro, by main phone.
      if (cadastro.length > 1 && !automatico)
        return { kind: 'pending', motivo: 'Telefone corresponde a vários clientes.' };
      if (cadastro.length) {
        const escolhido =
          cadastro.length === 1
            ? cadastro[0]!
            : escolherClienteAmbiguo(
                cadastro.map((doc) => {
                  const lido = clienteCollection.parseRead(doc.data());
                  return { id: doc.id, cpf_cnpj: lido.cpf_cnpj, timestamp: lido.timestamp, doc };
                }),
              ).doc;
        ambiguos = cadastro.length > 1 ? cadastro.length : 0;
        clienteId = escolhido.id;
        clienteSnap = escolhido;
      } else {
        // 3. Nobody: create the cliente.
        const autoId = automatico ? clienteAutomaticoWhatsappId(contato) : null;
        if (!autoId)
          return {
            kind: 'pending',
            motivo: 'Nenhum cliente identificado. Escolha um cliente ou confirme um novo cadastro.',
          };
        const existente = await tx.get(clienteCollection.docRef(db, {}, autoId));
        if (existente.exists) {
          // The id names the number the cliente was created FROM, not its owner
          // today. Step 2 already found every cliente whose main phone IS this
          // number, so one found here has moved to another number since (a
          // provider number change, an operator edit) — and this number may now
          // be someone else's, recycled. Never hand it back automatically.
          const atual = clienteCollection.parseRead(existente.data()).telefone;
          if (!contato.telefone || !telefoneCorrespondeWhatsapp(atual, contato.telefone))
            return {
              kind: 'pending',
              motivo:
                'Este número já pertenceu a outro cliente, que mudou de número. Confirme o cliente.',
            };
          clienteSnap = existente;
        } else novo = novoClienteWhatsapp(contato, Date.now());
        clienteId = autoId;
      }
    }
    const cliente = novo ?? clienteCollection.parseRead(clienteSnap!.data());
    const telefoneNome = telefoneDoNome(contato);
    const nomeNovo = novo ? null : nomeAtualizado(cliente.nome, contato.nome, telefoneNome);
    const nome = nomeIdentificado(cliente.nome, contato.nome, telefoneNome);
    const primary = specs[0]!;
    const prepared = await prepararConversa(
      tx,
      db,
      contato,
      clienteId,
      nome,
      conta,
      primary,
      primaryStored?.ativa !== false || reapontar.has(0),
      // Only a provider event passes a null window; it is not a customer writing.
      { ...options, comIa: automatico && options.ultimaMensagemEm !== null },
    );
    await validarReplay?.(tx, { clienteId, conversaId: prepared.conversaId });
    // No reads after this point.
    const clienteRef = clienteCollection.docRef(db, {}, clienteId);
    if (novo) tx.create(clienteRef, novo);
    else if (nomeNovo != null)
      tx.update(clienteRef, {
        nome: nomeNovo,
        ...buildClienteBuscaPatch({ nome: nomeNovo }),
        ultimaModificacao: Date.now(),
      });
    const telefoneVinculo = telefoneAtual(cliente);
    const historico = primaryStored?.ativa === false && !reapontar.has(0);
    const escolhido = clienteId;
    specs.forEach((spec, i) => {
      if (ignorePhone(i)) return;
      const ref = whatsappIdentidadeCollection.docRef(db, {}, spec.id);
      const stored = identities[i];
      const claim = {
        escopo: spec.escopo,
        tipo: spec.tipo,
        valor: spec.valor,
        clienteId: escolhido,
        ativa: true,
        sucessoraId: null,
        confirmadaManualmente: false,
        telefoneClienteNoVinculo: telefoneVinculo,
      };
      if (reapontar.has(i)) {
        const novoDono =
          spec.tipo === 'telefone' && stored != null && stored.clienteId !== escolhido;
        tx.set(
          ref,
          whatsappIdentidadeCollection.parse({
            ...claim,
            ultimaTransicaoEm: stored?.ultimaTransicaoEm ?? null,
            // A phone that changes owner here records when: the ownership boundary.
            vinculadaDesde: novoDono ? contato.timestamp : (stored?.vinculadaDesde ?? null),
          }),
        );
      } else if (!stored) {
        if (historico || (spec.tipo === 'telefone' && !criarTelefone)) return;
        tx.create(ref, whatsappIdentidadeCollection.parse({ ...claim, ultimaTransicaoEm: null }));
      } else if (
        spec.tipo === 'telefone' &&
        stored.ativa &&
        stored.clienteId === escolhido &&
        stored.telefoneClienteNoVinculo !== telefoneVinculo
      ) {
        // The number still writes as this cliente after its cadastro changed:
        // that is the proof the outbound guard asks for before replying to it.
        tx.update(ref, { telefoneClienteNoVinculo: telefoneVinculo });
      }
    });
    prepared.write();
    const quantos =
      ambiguos >= LIMITE_CADASTROS_POR_TELEFONE ? `${ambiguos} ou mais` : String(ambiguos);
    const evento = novo
      ? 'Cliente criado automaticamente a partir do WhatsApp.'
      : ambiguos
        ? `Telefone encontrado em ${quantos} cadastros; conversa vinculada automaticamente a ${nome}.`
        : reapontar.size
          ? `Este número está no cadastro de ${nome}; conversa vinculada automaticamente.`
          : null;
    if (evento)
      tx.set(
        mensagemCollection.docRef(
          db,
          { conversaId: prepared.conversaId },
          'evento_vinculo_' + primary.id,
        ),
        mensagemCollection.parse({
          tipo: TIPO_MENSAGEM.evento,
          estadoEnvio: ESTADO_ENVIO.salva,
          conteudo: evento,
          timestamp: contato.timestamp,
        }),
      );
    return {
      kind: 'resolved',
      clienteId,
      conversaId: prepared.conversaId,
      nome,
      destino: prepared.destino,
    };
  });
}

/** Provider transitions are conditional on BOTH their event clock and the predecessor. */
/**
 * The predecessor phone the cadastro guard compares against. The resolver matches
 * and stores a Brazilian mobile in its 9th-digit form (`telefoneCanonicoWhatsapp`)
 * while Meta's wa_id may keep the old 8-digit one, and the shared guard compares
 * by shape only — so when the cliente's main phone IS the provider's number in its
 * other spelling, hand the guard the stored spelling. A different number still
 * fails it: the guard exists to catch a cadastro that moved since identification.
 */
function telefoneAnteriorDaTransicao(
  telefoneCliente: string | null | undefined,
  contato: ContatoWhatsapp,
  old: { telefoneClienteNoVinculo?: string | null },
): string | null {
  const anterior = contato.telefone ?? old.telefoneClienteNoVinculo ?? null;
  return contato.telefone && telefoneCorrespondeWhatsapp(telefoneCliente, contato.telefone)
    ? (telefoneCliente ?? anterior)
    : anterior;
}

export async function aplicarTransicaoWhatsapp(
  db: Firestore,
  contato: ContatoWhatsapp,
  system: { type: string; user_id?: string; previous_user_id?: string; wa_id?: string },
  validarReplay?: ValidarReplayContato,
): Promise<ResolucaoContato> {
  const newPhone = normalizeTelefoneInternacional(system.wa_id ?? '');
  const oldValue = system.previous_user_id ?? contato.bsuid ?? contato.telefone;
  const namedType = system.previous_user_id || contato.bsuid ? 'bsuid' : 'telefone';
  const namedScope = namedType === 'bsuid' ? contato.portfolioId : contato.integracaoId;
  if (!oldValue || !namedScope || (!system.user_id && !newPhone))
    return { kind: 'pending', motivo: 'Transição de identidade incompleta; revise o contato.' };
  const nextContato = { ...contato, bsuid: system.user_id ?? null, telefone: newPhone };
  const newSpecs = identidadesDoContato(nextContato);
  if (!newSpecs.length)
    return { kind: 'pending', motivo: 'Configure o portfólio para concluir a transição.' };
  return db.runTransaction(async (tx) => {
    let oldType = namedType;
    let scope = namedScope;
    let oldRef = whatsappIdentidadeCollection.docRef(
      db,
      {},
      identidadeWhatsappId(scope, oldType, oldValue),
    );
    let oldSnap = await tx.get(oldRef);
    // A number change names the BSUID the contact had, but we may know the
    // contact only by the number it changed FROM: the cutover seeded phone
    // identities alone, and a BSUID claim is stored only when a message arrives.
    // So a migrated customer whose first event since the switch is the number
    // change would wait for an operator, and their next message, from the new
    // number, would create a second cliente. The phone claim is the predecessor
    // then, exactly as when Meta sends no BSUID. A BSUID rotation keeps its
    // number, so it never takes this path.
    if (
      !oldSnap.exists &&
      oldType === 'bsuid' &&
      system.type === 'user_changed_number' &&
      contato.telefone
    ) {
      const phoneRef = whatsappIdentidadeCollection.docRef(
        db,
        {},
        identidadeWhatsappId(contato.integracaoId, 'telefone', contato.telefone),
      );
      const phoneSnap = await tx.get(phoneRef);
      if (phoneSnap.exists) {
        oldType = 'telefone';
        scope = contato.integracaoId;
        oldRef = phoneRef;
        oldSnap = phoneSnap;
      }
    }
    if (!oldSnap.exists) return { kind: 'pending', motivo: 'Identidade anterior não vinculada.' };
    const old = whatsappIdentidadeCollection.parseRead(oldSnap.data());
    // The same ownership boundary the resolver applies to messages: a number
    // change sent before this phone moved to its current owner was the PREVIOUS
    // owner's, and applying it would rewrite the current one's cadastro and hand
    // them the previous owner's new number. System events reach this function
    // directly, never through the resolver, so the check lives here too.
    if (contato.timestamp < (old.vinculadaDesde ?? -Infinity))
      return {
        kind: 'pending',
        motivo: 'Troca de número anterior à troca de dono deste número. Revise o contato.',
      };
    const clienteRef = clienteCollection.docRef(db, {}, old.clienteId);
    const clienteSnap = await tx.get(clienteRef);
    const contaSnap = await tx.get(integracaoCollection.docRef(db, {}, contato.integracaoId));
    if (!clienteSnap.exists || !contaSnap.exists)
      return { kind: 'pending', motivo: 'Cliente ou integração ausente.' };
    const cliente = clienteCollection.parseRead(clienteSnap.data());
    const conta = integracaoCollection.parseRead(contaSnap.data());
    if (oldType === 'bsuid' && conta.portfolioId !== scope)
      return { kind: 'pending', motivo: 'O portfólio da integração mudou; revise a transição.' };
    const newSnaps = await Promise.all(
      newSpecs.map((spec) => tx.get(whatsappIdentidadeCollection.docRef(db, {}, spec.id))),
    );
    if (newSnaps.some((snap) => snap.exists && snap.data()?.clienteId !== old.clienteId))
      return { kind: 'pending', motivo: 'Nova identidade pertence a outro cliente.' };
    if ((old.ultimaTransicaoEm ?? -1) >= contato.timestamp) {
      const claim = await tx.get(
        whatsappConversaCollection.docRef(
          db,
          {},
          conversaWhatsappKey(contato.integracaoId, old.clienteId),
        ),
      );
      if (!claim.exists) return { kind: 'pending', motivo: 'Conversa canônica ausente.' };
      const conv = await tx.get(
        conversaCollection.docRef(db, {}, String(claim.data()?.conversaId)),
      );
      const destino = conversaCollection.parseRead(conv.data()).whatsappDestino;
      if (!destino) return { kind: 'pending', motivo: 'Destino canônico ausente.' };
      return {
        kind: 'resolved',
        clienteId: old.clienteId,
        conversaId: conv.id,
        nome: cliente.nome ?? 'Cliente',
        destino,
      };
    }
    // A different still-active predecessor may point at an identity that already
    // completed a later transition. Its older event cannot rewind that target.
    if (
      newSnaps.some((snap) => {
        if (!snap.exists) return false;
        const target = whatsappIdentidadeCollection.parseRead(snap.data());
        const clock = target.ultimaTransicaoEm ?? -1;
        return clock > contato.timestamp || (clock === contato.timestamp && !target.ativa);
      })
    )
      return {
        kind: 'pending',
        motivo: 'A nova identidade já foi alterada por uma transição posterior. Revise o contato.',
      };
    if (!old.ativa)
      return {
        kind: 'pending',
        motivo: 'A identidade anterior já foi substituída. Revise a ordem das transições.',
      };
    let phonePatch;
    try {
      phonePatch =
        system.type === 'user_changed_user_id' && !newPhone
          ? {}
          : buildClienteTelefonePatch(cliente, {
              tipo: 'whatsapp',
              telefone: newPhone,
              telefoneAnterior: telefoneAnteriorDaTransicao(cliente.telefone, contato, old),
            });
    } catch (error) {
      if (!(error instanceof ClienteTelefoneConflitoError)) throw error;
      return { kind: 'pending', motivo: error.message };
    }
    const prepared = await prepararConversa(
      tx,
      db,
      nextContato,
      old.clienteId,
      cliente.nome ?? 'Cliente',
      conta,
      newSpecs[0]!,
      true,
      { predecessorId: oldRef.id },
    );
    const oldPhoneRef = contato.telefone
      ? whatsappIdentidadeCollection.docRef(
          db,
          {},
          identidadeWhatsappId(contato.integracaoId, 'telefone', contato.telefone),
        )
      : null;
    const oldPhone = oldPhoneRef ? await tx.get(oldPhoneRef) : null;
    await validarReplay?.(tx, { clienteId: old.clienteId, conversaId: prepared.conversaId });
    if (Object.keys(phonePatch).length)
      tx.update(clienteRef, {
        ...phonePatch,
        ...buildClienteBuscaPatch(phonePatch),
        ultimaModificacao: Date.now(),
      });
    if (!newSpecs.some((spec) => spec.id === oldRef.id))
      tx.update(oldRef, {
        ativa: false,
        sucessoraId: newSpecs[0]!.id,
        ultimaTransicaoEm: contato.timestamp,
      });
    if (
      oldPhoneRef &&
      oldPhone?.exists &&
      oldPhone.data()?.clienteId === old.clienteId &&
      !newSpecs.some((spec) => spec.id === oldPhoneRef.id)
    )
      tx.update(oldPhoneRef, {
        ativa: false,
        sucessoraId: newSpecs[0]!.id,
        ultimaTransicaoEm: contato.timestamp,
      });
    newSpecs.forEach((spec, i) =>
      tx.set(
        whatsappIdentidadeCollection.docRef(db, {}, spec.id),
        whatsappIdentidadeCollection.parse({
          // A target that already belonged to this cliente keeps its own boundary.
          vinculadaDesde: newSnaps[i]?.exists
            ? whatsappIdentidadeCollection.parseRead(newSnaps[i].data()).vinculadaDesde
            : null,
          escopo: spec.escopo,
          tipo: spec.tipo,
          valor: spec.valor,
          clienteId: old.clienteId,
          ativa: true,
          sucessoraId: null,
          ultimaTransicaoEm: contato.timestamp,
          telefoneClienteNoVinculo: Object.hasOwn(phonePatch, 'telefone')
            ? (phonePatch.telefone as string | null)
            : telefoneAtual(cliente),
          confirmadaManualmente: old.confirmadaManualmente,
          aliasesTelefoneIgnorados:
            spec.tipo === 'bsuid' && system.type === 'user_changed_user_id' && !newPhone
              ? old.aliasesTelefoneIgnorados
              : [],
        }),
      ),
    );
    prepared.write();
    return {
      kind: 'resolved',
      clienteId: old.clienteId,
      conversaId: prepared.conversaId,
      nome: cliente.nome ?? 'Cliente',
      destino: prepared.destino,
    };
  });
}
