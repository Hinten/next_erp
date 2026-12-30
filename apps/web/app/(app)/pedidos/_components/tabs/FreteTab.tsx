'use client';

import { useMemo } from 'react';
import { Alert, Divider, Group, Select, Skeleton, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconExclamationCircle } from '@tabler/icons-react';
import { Controller } from 'react-hook-form';
import { useQueryClient } from '@tanstack/react-query';
import type { Firestore } from 'firebase/firestore';
import { FirebaseError } from 'firebase/app';
import { dateToMicros } from '@delfrance/core/datetime';
import {
  MODALIDADE_FRETE,
  INTEGRACAO_FRETE,
  INTEGRACAO_FRETE_LABELS,
  ESTADO_FRETE_LABELS,
  MODALIDADE_FRETE_LABELS,
  ehFreteRoteado,
  estadoFreteSchema,
  formaEnvioLiDoFrete,
  isFreteMarketplaceOwned,
  modalidadeFreteSchema,
  type ModalidadeFrete,
  seedFreteInicial,
} from '@delfrance/schemas';
import { useDocSnapshot } from '@delfrance/data/hooks';
import { RecordAbsenceAlert, useRecordPresence } from '@delfrance/ui';
import { ClientePicker } from '@/components/pickers/ClientePicker';
import { EnderecoPicker, useEnderecoFromRef } from '@/components/pickers/EnderecoPicker';
import { intFreteCollection } from '@/lib/data/intFreteCollection';
import { dereferenceOuterRef } from '@/lib/data/dereferenceOuterRef';
import type { FreteInicialFormState } from '../types';
import { collectFreteErrors } from '../freteErrors';
import {
  FreteDateTimeField,
  FreteSwitchField,
  fretePath,
  type PedidoFormHandle,
} from './frete/fields';

import { cepCotadoDivergente, lembrarCepCotado, type CepCotado } from './frete/cepCotado';
import { etiquetaPendente } from './frete/enderecoAteEtiqueta';
import { formatCep } from './frete/faixaCep';
import { isAtivacaoDeFrete, seedVolumePadrao } from './frete/seedVolumePadrao';
import { prazoDespachoManual } from './frete/prazoDespacho';
import {
  notificarAvisoDimensoes,
  notificarKitsRecusados,
  notificarKitsSemCaixa,
} from './frete/notificarAviso';
import { IntegracaoFreteSelect } from './frete/IntegracaoFreteSelect';
import { GenericFreteFields } from './frete/GenericFreteFields';
import { RetiradaFields } from './frete/RetiradaFields';
import { MotoboyFields } from './frete/MotoboyFields';
import { FobFields } from './frete/FobFields';
import { MelhorEnvioFields } from './frete/MelhorEnvioFields';
import { MarketplaceReadOnly } from './frete/MarketplaceReadOnly';

export interface FreteTabProps {
  form: PedidoFormHandle;
  db: Firestore;
  disabled?: boolean;
  /** Present in edit mode; absent on /pedidos/novo. */
  pedidoId?: string;
  /**
   * The caller may write the pedido, so the delivery address may stay editable
   * past the estado lock (`disabled`) while no label has been bought yet — the
   * fix for a label refused over a bad CEP. The frete half of the decision
   * (`etiquetaPendente`, not marketplace-owned) is taken here.
   */
  liberarEnderecoAteEtiqueta?: boolean;
  /**
   * The CEP the chosen freight option was quoted for, once the delivery address
   * changed. Owned by `PedidoForm`: this tab unmounts on a tab switch.
   */
  cepCotado?: CepCotado | null;
  onCepCotadoChange?: (next: CepCotado | null) => void;
}

/**
 * Frete tab — port of the legacy `FreteInicialWidget`
 * (`.old/lib/pedido/widgets/frete_inicial_widget.dart`). The modalidade
 * selector gates everything: '9' (sem frete) collapses the editor but keeps
 * whatever `freteInicial` data the doc carries (legacy semantics). Picking
 * a freight modalidade on a pedido without `freteInicial` seeds the block
 * via `freteDoPedidoSchema.parse`, so every wire key starts at its schema
 * default — Flutter's, except `modalidade` (supplied by the caller here) and
 * `ehReverso`, both of which deliberately diverge (#1090).
 */
export function FreteTab({
  form,
  db,
  disabled,
  pedidoId,
  liberarEnderecoAteEtiqueta,
  cepCotado,
  onCepCotadoChange,
}: FreteTabProps) {
  const freteInicial = form.watch('freteInicial');
  // The `??` covers the NO-BLOCK case only — a pedido whose `freteInicial` is
  // null, which the NF-e generator also reads as '9'
  // (`buildTranspFromFrete(null)`). A block that EXISTS always carries a
  // modalidade, because `freteDoPedidoSchema` defaults it — to '1' (FOB), the
  // fail-safe non-emitente value (#1090) — so what this tab shows and what the
  // generator reads cannot diverge. The two '9's are different rules, not one.
  const modalidade: ModalidadeFrete = freteInicial?.modalidade ?? MODALIDADE_FRETE.semTransporte;
  const temFrete = freteInicial != null && modalidade !== MODALIDADE_FRETE.semTransporte;
  const queryClient = useQueryClient();
  const itensFlat = form.watch('_itensFlat') ?? [];
  // Direction of the pedido — seeds `ehReverso` on a fresh freteInicial
  // (entrada → reverse by default).
  const ehSaida = form.watch('ehSaida') ?? true;

  const clientePedidoOuterRef = form.watch('clientePedidoOuterRef');

  // Surface every invalid `freteInicial` field — including derived/cache fields
  // with no rendered input, which only mark the tab and never show inline
  // (#218). Reading `formState.errors` here subscribes the tab to error changes.
  const freteErrors = collectFreteErrors(form.formState.errors.freteInicial);

  const { endereco: enderecoFrete } = useEnderecoFromRef(
    db,
    freteInicial?.enderecoFreteOuterReference,
  );
  const cepDestino = enderecoFrete?.cep ?? null;

  const integracaoRef = useMemo(
    () => dereferenceOuterRef(db, freteInicial?.integracaoFreteOuterRef),
    [db, freteInicial?.integracaoFreteOuterRef],
  );
  const integracaoDocRef = useMemo(
    () => (integracaoRef ? intFreteCollection.docRef(db, {}, integracaoRef.id) : null),
    [db, integracaoRef],
  );
  const integracaoSnap = useDocSnapshot(integracaoDocRef);
  const { data: integracaoDoc } = integracaoSnap;
  const presencaIntegracao = useRecordPresence(integracaoSnap, integracaoDocRef);
  // Linked, but not read yet — or not found and not confirmed as gone by the server. Its tipo, and
  // so the owner of the block, is unknown until then.
  const integracaoIndefinida =
    integracaoDocRef !== null &&
    presencaIntegracao !== 'resolved' &&
    presencaIntegracao !== 'missing';

  /**
   * Seed the pedido's default Volume on a real frete activation (#371). Fired
   * from the modalidade gesture rather than a mount effect, so it survives the
   * tab unmounting mid-fetch (`keepMounted={false}`) and can never re-fire on a
   * passive remount — the two failure modes the earlier `useRef` latch had.
   *
   * Skipped while ownership is still unknown: `isFreteMarketplaceOwned`
   * returns false for an unresolved `tipo`, so seeding while the `int_frete`
   * doc is unread could inject a Volume into an importer-owned block. Same guard
   * `headerDisabled` uses. Skipped on a ROUTER doc too: the volumes of a
   * pedido still on its Loja Integrada doc are the import's, like a
   * marketplace's.
   */
  async function seedVolumeOnActivation() {
    if (importadorDono || integracaoIndefinida) return;
    try {
      const resultado = await seedVolumePadrao({
        form,
        db,
        queryClient,
        itens: itensFlat,
        marketplaceOwned: importadorDono,
      });
      if (resultado.tipo === 'recusado') {
        // A kit whose weight cannot be computed (#2358): no Volume was written,
        // so the operator must know why before quoting.
        notificarKitsRecusados(
          resultado.linhas,
          'O volume não foi criado — corrija a composição do kit ou adicione o volume manualmente.',
        );
      } else if (resultado.tipo === 'semeado') {
        // The box the estimator produced may not be shippable as-is (#371).
        // Surface that here rather than letting the operator discover it when
        // the carrier rejects the quote.
        notificarAvisoDimensoes(resultado.aviso);
        notificarKitsSemCaixa(resultado.kitsSemCaixa);
      }
    } catch (err) {
      if (!(err instanceof FirebaseError)) throw err;
      notifications.show({
        color: 'yellow',
        title: 'Peso do pedido',
        message:
          'Não foi possível calcular o peso do pedido. Adicione o volume manualmente antes de cotar.',
      });
    }
  }

  function onModalidadeChange(value: string | null) {
    const next = modalidadeFreteSchema.safeParse(value);
    if (!next.success) return;
    // Captured BEFORE the write below — `temFrete` is derived from watched form
    // state, so it only reflects the new modalidade on the next render.
    const wasAtivo = temFrete;
    if (next.data === MODALIDADE_FRETE.semTransporte) {
      // Sem frete: collapse but keep the stored data (legacy parity).
      if (freteInicial) {
        form.setValue(fretePath('modalidade'), MODALIDADE_FRETE.semTransporte, {
          shouldDirty: true,
          shouldValidate: true,
        });
      }
      return;
    }
    if (!freteInicial) {
      const seeded = seedFreteInicial(next.data, ehSaida);
      form.setValue('freteInicial', seeded as unknown as FreteInicialFormState, {
        shouldDirty: true,
        shouldValidate: true,
      });
    } else {
      form.setValue(fretePath('modalidade'), next.data, {
        shouldDirty: true,
        shouldValidate: true,
      });
    }
    if (isAtivacaoDeFrete(wasAtivo, next.data)) {
      if (!prazoBloqueado && freteInicial?.prazoDespacho == null) {
        form.setValue(fretePath('prazoDespacho'), dateToMicros(prazoDespachoManual(new Date())), {
          shouldDirty: true,
        });
      }
      void seedVolumeOnActivation();
    }
  }

  function onIntegracaoChange(id: string | null) {
    const currentId = integracaoRef?.id ?? null;
    form.setValue(fretePath('integracaoFreteOuterRef'), id ? `documents/int_frete/${id}` : null, {
      shouldDirty: true,
      shouldValidate: true,
    });
    if (id === currentId) return;

    // The integração changed → its quote (calculated for the old origin/account)
    // and any bought label (tied to the old ME account) are now stale. Clear
    // them so a stale `printLabelId` can't be printed/tracked against the new
    // integração. Only act when there is actually something to invalidate.
    const hadQuote = (form.getValues(fretePath('externalOptionId')) as string | null) != null;
    const hadLabel = (form.getValues(fretePath('printLabelId')) as string | null) != null;
    if (!hadQuote && !hadLabel) return;

    const dirty = { shouldDirty: true } as const;
    form.setValue(fretePath('externalOptionId'), null, dirty);
    form.setValue(fretePath('externalOptionIntegracao'), null, dirty);
    form.setValue(fretePath('externalOptionData'), null, dirty);
    form.setValue(fretePath('externalOptionSelectionDate'), null, dirty);
    form.setValue(fretePath('valorCobrado'), 0, dirty);
    form.setValue(fretePath('custoCalculado'), 0, dirty);
    form.setValue(fretePath('custoFinal'), 0, dirty);
    form.setValue(fretePath('dataPrevisaoEntrega'), null, dirty);
    form.setValue(fretePath('printLabelId'), null, dirty);
    form.setValue(fretePath('codRastreio'), null, dirty);
    form.setValue(fretePath('estado'), 'iniciado', dirty);
    // Drop any stale freteInicial validation errors from the previous quote —
    // validation runs onBlur, so without this the error Alert (#218) can keep
    // showing errors for fields we just reset. Re-run validation against the
    // reset values so a still-invalid field re-surfaces immediately.
    form.clearErrors('freteInicial');
    void form.trigger('freteInicial');

    if (hadLabel) {
      notifications.show({
        color: 'yellow',
        title: 'Etiqueta desvinculada',
        message:
          'A integração de frete foi alterada — a etiqueta e a cotação anteriores foram desvinculadas. Cote e compre novamente.',
      });
    }
  }

  const tipo = integracaoDoc?.data.tipo;
  const tipoDoBloco = freteInicial?.externalOptionIntegracao ?? null;
  const ehTikTok = tipoDoBloco === INTEGRACAO_FRETE.tiktok;
  const nomeFreteTikTok =
    tipo === INTEGRACAO_FRETE.tiktok && integracaoDoc?.data.nome
      ? integracaoDoc.data.nome
      : INTEGRACAO_FRETE_LABELS.tiktok;
  // ⚠️ Ownership is declared in TWO places, and the resolved `int_frete` doc is
  // the WEAKER one. A marketplace block whose integração was never materialised
  // resolves `tipo === undefined` and used to fall straight through to the
  // EDITABLE generic body, where an operator could latch `hasUserInteraction`
  // on the two fields the importer owns (`codRastreio` and the frete
  // `estado`). That shape is still live: the Shopee importer writes
  // `externalOptionIntegracao: 'shopee'` on every pedido
  // (`apps/shopee/lib/shopee/pedidos/orderFreteMapping.ts`), but stamps the
  // conta's `integracaoFreteOuterRef` only on a CREATE, and only since
  // 2026-11-18 (`importarPedido.ts`; Lucas reversed step 20's Q1 (a)), and only
  // when its conta has an ACTIVE `int_frete` doc at that moment — so a Shopee
  // pedido created while its conta had none stays ref-less for good (nothing
  // backfills it), as does one the importer UPDATES over a stored
  // `freteInicial: null` (`mesclarFreteInicialShopee` clears both refs then),
  // and only the block half locks it. (One imported before 2026-11-18 is the
  // same shape, on staging only: this app has never imported into production,
  // and a migrated legacy one always carries the legacy FreteShopee ref.)
  // Server-side the same question is already
  // answered off the block itself — `pedidoReconcile` reads
  // `freteInicial.externalOptionIntegracao` so it needs no extra transaction
  // read — so reading it here too is what stops the two from disagreeing.
  //
  // ⚠️ The combination is over the PREDICATE, not over the two VALUES. A plain
  // `tipo ?? tipoDoBloco` NARROWS instead of widening: a hand-attached
  // `retiradaNaLoja` doc on a `'shopee'` block would answer `retiradaNaLoja`,
  // which is not marketplace-owned, and the tab would unlock a block the server
  // still treats as the importer's — recreating the very disagreement above.
  // The two spellings differ ONLY when a resolved tipo is not marketplace-owned;
  // everywhere else they are the same value.
  //
  // ⚠️ This lock has NO UNDO — it removes from the screen every control that
  // could clear either declaration — so the block half must never be reachable
  // by hand. That is why `GenericFreteFields`'s `externalOptionIntegracao` Select
  // offers no marketplace tipo: an operator picking one would lock the tab for
  // good on a manual pedido. Pinned by case 6 of
  // `FreteTab.marketplaceOwned.test.tsx`, not by this comment.
  const tipoDono = (isFreteMarketplaceOwned(tipo) && !ehTikTok ? tipo : tipoDoBloco) ?? null;
  // Marketplace-managed freight (importer owns the whole block): lock the
  // common header fields too — modalidade, endereço, recebedor, status and
  // the integração itself — not just the per-tipo body. Remapping a
  // marketplace shipping option happens via the integração's `mapa`, never
  // by hand-editing the pedido. While the integração doc is still resolving
  // the header stays locked as well (tipo unknown = ownership unknown); a doc
  // the SERVER says is gone unlocks it so a dangling ref can be fixed —
  // unless the block itself names a marketplace, because `tipoDono` above only
  // ever WIDENS ownership and never narrows it.
  // Shared predicate with the pedido estado reconcile, which refuses to authorize
  // dispatch on a marketplace-owned block (#702).
  const marketplaceOwned = isFreteMarketplaceOwned(tipoDono);
  // A ROUTER doc (Loja Integrada, master plan step 15) is NOT an owner: the
  // pedido has no carrier yet, and gets one by routing ("Definir
  // transportadora" on `/pedidos`). Its BODY is read-only — the router panel —
  // but its header follows the estado lock like any pedido's, so in the cart
  // estados the integração picker (which offers no router) can re-point it by
  // hand. That is what rescues a duplicated Loja Integrada pedido, which comes
  // back at `iniciado` still on the conta's doc; a paid one stays locked by
  // `disabled`. Unlike the marketplace lock above, this one HAS an undo.
  const roteado = ehFreteRoteado(tipo);
  // Who seeds the volumes: never the tab, for an importer-owned block.
  const importadorDono = marketplaceOwned || roteado;
  const headerDisabled = disabled || marketplaceOwned || integracaoIndefinida;
  // The shipping method the customer picked in the Loja Integrada store, which the order
  // importer keeps in `externalOptionData` whichever target the conta's Mapeamento do Frete
  // routed it to. Shown read-only beside the integração, so the operator sees BOTH what the
  // customer chose and (below, per tipo) what it was linked to — the two can differ ("Frete
  // Grátis" rows map to several services). `null` for every other block, a quote included.
  const formaEnvioLi = formaEnvioLiDoFrete(freteInicial?.externalOptionData);
  const prazoBloqueado = headerDisabled || roteado || (integracaoRef != null && !integracaoDoc);
  // The delivery address alone outlives the estado lock until a label exists: a
  // carrier refusing the label over the address (e.g. Melhor Envio's
  // "to.postal_code inválido") must be fixable on a pago pedido. Never for a
  // marketplace-owned block (the importer owns that address), nor while
  // ownership is still resolving.
  const enderecoLiberado =
    headerDisabled &&
    liberarEnderecoAteEtiqueta === true &&
    !marketplaceOwned &&
    !integracaoIndefinida &&
    etiquetaPendente(freteInicial);
  const enderecoDisabled = headerDisabled && !enderecoLiberado;

  const opcaoDeFrete = {
    id: freteInicial?.externalOptionId,
    escolhidaEm: freteInicial?.externalOptionSelectionDate,
  };
  const cepDaCotacao = cepCotadoDivergente(cepCotado, cepDestino, opcaoDeFrete, tipo);

  function onEnderecoChange(docPath: string | null) {
    onCepCotadoChange?.(lembrarCepCotado(cepCotado, cepDestino, opcaoDeFrete));
    form.setValue(fretePath('enderecoFreteOuterReference'), docPath, {
      shouldDirty: true,
      shouldValidate: true,
    });
  }

  function renderTipoFields() {
    // BEFORE the `!integracaoRef` branch: ownership does not depend on the
    // integração doc existing.
    if (marketplaceOwned && tipoDono) {
      return <MarketplaceReadOnly frete={freteInicial!} tipo={tipoDono} pedidoId={pedidoId} />;
    }
    if (!integracaoRef) return <GenericFreteFields form={form} db={db} disabled={disabled} />;
    if (presencaIntegracao === 'loading') return <Skeleton height={120} />;
    if (presencaIntegracao === 'outdated') return <RecordAbsenceAlert presence="outdated" />;
    if (presencaIntegracao === 'unanswered') {
      return (
        <Alert
          color="yellow"
          title="Não foi possível conferir no servidor a integração de frete deste pedido"
        >
          Isso não significa que ela foi excluída. Verifique a conexão: os campos do frete aparecem
          assim que o servidor responder.
        </Alert>
      );
    }
    if (!integracaoDoc && integracaoSnap.error) {
      return (
        <Alert color="red" title="Falha ao carregar a integração de frete deste pedido">
          {integracaoSnap.error.message}
        </Alert>
      );
    }
    if (!integracaoDoc) {
      return (
        <Alert color="yellow">
          A integração de frete vinculada a este pedido não foi encontrada.
        </Alert>
      );
    }
    if (roteado && tipo) {
      return (
        <MarketplaceReadOnly
          frete={freteInicial!}
          tipo={tipo}
          pedidoId={pedidoId}
          variante="roteado"
        />
      );
    }
    switch (tipo) {
      case INTEGRACAO_FRETE.retiradaNaLoja:
        return <RetiradaFields form={form} db={db} disabled={disabled} />;
      case INTEGRACAO_FRETE.motoboy:
        return (
          <MotoboyFields
            form={form}
            db={db}
            disabled={disabled}
            integracao={integracaoDoc.data}
            cepDestino={cepDestino}
          />
        );
      case INTEGRACAO_FRETE.fob:
        return <FobFields form={form} db={db} disabled={disabled} />;
      case INTEGRACAO_FRETE.melhorEnvios:
        return (
          <MelhorEnvioFields
            form={form}
            db={db}
            disabled={disabled}
            integracao={integracaoDoc.data}
            cepDestino={cepDestino}
            intFreteId={integracaoDoc.id}
            pedidoId={pedidoId}
          />
        );
      case INTEGRACAO_FRETE.mercadoLivre:
      // Unreachable since the router branch above; kept so the switch stays
      // total over the tipos.
      case INTEGRACAO_FRETE.lojaIntegrada:
      case INTEGRACAO_FRETE.magalu:
      case INTEGRACAO_FRETE.shopee:
      case INTEGRACAO_FRETE.tiktok:
      case INTEGRACAO_FRETE.outros:
      // ⚠️ The constant is `amazon`; the value on disk is `'amz'` — exactly the
      // mismatch `INTEGRACAO_FRETE` exists to hide (schemas/shared/frete.ts).
      case INTEGRACAO_FRETE.amazon:
      case undefined:
      default:
        return <GenericFreteFields form={form} db={db} disabled={disabled} />;
    }
  }

  return (
    <Stack>
      {freteErrors.length > 0 && (
        <Alert
          color="red"
          title="Corrija os campos do frete"
          icon={<IconExclamationCircle size={16} />}
        >
          <Stack gap={2}>
            {freteErrors.map((e) => (
              <Text key={e.path} size="sm">
                <Text span fw={500}>
                  {e.label}:
                </Text>{' '}
                {e.message}
              </Text>
            ))}
          </Stack>
        </Alert>
      )}

      <Select
        label="Modalidade de frete"
        data={modalidadeFreteSchema.options.map((value) => ({
          value,
          label: MODALIDADE_FRETE_LABELS[value],
        }))}
        value={modalidade}
        onChange={onModalidadeChange}
        allowDeselect={false}
        disabled={headerDisabled}
      />

      {!temFrete && (
        <Text size="sm" c="dimmed">
          Sem ocorrência de transporte. Selecione outra modalidade para configurar o frete.
        </Text>
      )}

      {(temFrete || freteInicial?.prazoDespacho != null) && (
        <FreteDateTimeField
          form={form}
          name="prazoDespacho"
          label="Data máxima para despacho"
          disabled={!temFrete || prazoBloqueado}
        />
      )}

      {temFrete && (
        <Stack gap="sm">
          {ehTikTok ? (
            <TextInput label="Integração de frete" value={nomeFreteTikTok} readOnly />
          ) : (
            <>
              <IntegracaoFreteSelect
                db={db}
                value={integracaoRef?.id ?? null}
                currentFallback={
                  integracaoDoc
                    ? {
                        id: integracaoDoc.id,
                        nome: integracaoDoc.data.nome,
                        tipo: integracaoDoc.data.tipo,
                      }
                    : null
                }
                onChange={onIntegracaoChange}
                disabled={headerDisabled}
              />
              <Text size="xs" c="dimmed">
                A integração de frete define o tipo de cálculo e as opções disponíveis abaixo.
              </Text>
            </>
          )}

          {formaEnvioLi && (
            <TextInput
              label="Forma de envio escolhida pelo cliente (Loja Integrada)"
              description={formaEnvioLi.chave ? `Identificador: ${formaEnvioLi.chave}` : undefined}
              value={formaEnvioLi.rotulo}
              readOnly
            />
          )}

          <Divider label="Entrega" labelPosition="left" />

          <EnderecoPicker
            db={db}
            clienteOuterRef={clientePedidoOuterRef}
            value={freteInicial.enderecoFreteOuterReference}
            onChange={onEnderecoChange}
            disabled={enderecoDisabled}
            permitirSemCliente
          />
          {cepDaCotacao && cepDestino && (
            <Alert color="yellow" title="CEP alterado depois da cotação">
              O CEP de entrega mudou de {formatCep(cepDaCotacao)} para {formatCep(cepDestino)}{' '}
              depois da cotação.{' '}
              {/* Past the estado lock the freight fields are read-only: do not
                  ask for a new quote the operator cannot make here. */}
              {disabled
                ? 'O valor atual foi mantido. Confira o serviço e o custo ao comprar a etiqueta.'
                : 'Calcule o frete novamente; o valor atual foi mantido.'}
            </Alert>
          )}
          {enderecoLiberado && (
            <Text size="xs" c="dimmed">
              Endereço de entrega liberado até a compra da etiqueta.
            </Text>
          )}

          <Controller
            control={form.control}
            name={fretePath('clienteRecebedorOuterReference')}
            render={({ field, fieldState }) => (
              <ClientePicker
                fieldName={field.name}
                label="Quem recebe"
                value={field.value}
                onChange={field.onChange}
                onBlur={field.onBlur}
                disabled={headerDisabled}
                error={fieldState.error?.message}
              />
            )}
          />

          <Controller
            control={form.control}
            name={fretePath('estado')}
            render={({ field, fieldState }) => (
              <Select
                label="Status do frete"
                data={estadoFreteSchema.options.map((value) => ({
                  value,
                  label: ESTADO_FRETE_LABELS[value],
                }))}
                value={(field.value as string | null) ?? 'iniciado'}
                onChange={(v) => field.onChange(v)}
                allowDeselect={false}
                searchable
                disabled={headerDisabled}
                error={fieldState.error?.message}
              />
            )}
          />

          <FreteSwitchField
            form={form}
            name="ehReverso"
            label="Frete reverso"
            description="Transporte no sentido cliente → loja (padrão em entradas)."
            disabled={headerDisabled}
          />

          <Divider />

          <Group grow align="flex-start">
            {renderTipoFields()}
          </Group>
        </Stack>
      )}
    </Stack>
  );
}
