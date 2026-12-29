'use client';

import { useId, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Divider,
  Group,
  List,
  Loader,
  Modal,
  Paper,
  Stack,
  Text,
} from '@mantine/core';
import { PERM } from '@delfrance/auth';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  type CorpoAnuncioStatusLi,
  type CorpoDesvincularLi,
  mensagemAnuncioLi,
  MODO_LI,
  MOTIVO_SEM_CONFIRMACAO_LI,
  type RespostaAnuncioLi,
  type RespostaAnuncioStatusLi,
  type RespostaDesvincularLi,
  RESULTADO_ENVIO_PRECO_LI,
} from '@delfrance/schemas';

import { RetryAlert } from '@/components/feedback/RetryAlert';
import { usePermission } from '@/lib/auth';
import {
  type AcaoDoCartaoLi,
  acaoVisivelLi,
  aposAcaoIncertaLi,
  cartaoComStatusIniciadoLi,
  CODIGOS_CERTOS_ANUNCIO_LI,
  MENSAGEM_ANUNCIOS_DESLIGADOS_LI,
  MENSAGEM_BACKEND_SEM_ANUNCIOS_LI,
  modoAbertoLi,
  motivoDesligadoLi,
  semVinculoNoAlvoLi,
  type SituacaoDoCartaoLi,
  situacaoDoCartaoLi,
} from '@/lib/loja-integrada/anuncio';
import { type LojaIntegradaClient, useLojaIntegradaClient } from '@/lib/loja-integrada/client';
import { classificarFalhaLi } from '@/lib/loja-integrada/erros';
import { type LeituraDoAnuncioLi, useAnuncioLi } from '@/lib/loja-integrada/useAnuncioLi';
import { formatarInstanteJob } from '@/lib/marketplace/contaJobs/cadencia';
import { DesvincularLiModal } from './DesvincularLiModal';
import { VinculosDoCartaoLi } from './VinculosDoCartaoLi';

type AcaoDeStatusLi = CorpoAnuncioStatusLi['acao'];

const BOTOES_DE_STATUS: readonly { readonly acao: AcaoDeStatusLi; readonly rotulo: string }[] = [
  { acao: ACAO_ANUNCIO_LI.pausar, rotulo: 'Pausar' },
  { acao: ACAO_ANUNCIO_LI.reativar, rotulo: 'Reativar' },
];
const BOTAO_DESVINCULAR = { acao: 'desvincular', rotulo: 'Desvincular produto' } as const;

export interface CartaoAnuncioLiProps {
  readonly contaId: string;
  /** The MAIN product. */
  readonly produtoId: string;
  readonly produto: { readonly nome: string | null; readonly sku: string | null };
  /** Its live variations: the card's own read gives ids alone. */
  readonly filhos: readonly {
    readonly id: string;
    readonly nome: string | null;
    readonly sku: string | null;
  }[];
}

/**
 * One product's listing in one Loja Integrada store: how it stands, what is wrong, its links, and
 * the buttons (master plan step 11). How it stands and why a button is off come from
 * `lib/loja-integrada/anuncio.ts`.
 */
export function CartaoAnuncioLi(props: CartaoAnuncioLiProps) {
  const leitura = useAnuncioLi(props.contaId, props.produtoId);
  const { card, erro, reler } = leitura;
  if (card !== undefined) return <CartaoLidoLi {...props} card={card} leitura={leitura} />;
  if (erro !== null) return <SemCartaoLi erro={erro} onReler={() => void reler()} />;
  return (
    <Group justify="center" py="md" role="status" aria-label="Carregando o anúncio">
      <Loader size="sm" />
    </Group>
  );
}

/** The first read failed. Any coded answer tells the truth: a read puts nothing at stake. */
function SemCartaoLi({ erro, onReler }: { erro: unknown; onReler: () => void }) {
  const falha = classificarFalhaLi(erro, {
    codigosCertos: 'todos',
    backendAntigo: MENSAGEM_BACKEND_SEM_ANUNCIOS_LI,
  });
  // A foreign error too: thrown from here it would take the whole product page away.
  if (falha?.tipo !== 'certo') {
    return <RetryAlert message="Não foi possível ler o anúncio." onRetry={onReler} />;
  }
  return falha.mensagem === MENSAGEM_BACKEND_SEM_ANUNCIOS_LI ? (
    <RetryAlert color="yellow" message={falha.mensagem} />
  ) : (
    <RetryAlert message={falha.mensagem} onRetry={onReler} />
  );
}

/** What the last click left under the buttons, until the next one or a good Atualizar. */
interface ResultadoDoCliqueLi {
  readonly cor: 'gray' | 'green' | 'orange' | 'red';
  readonly texto: string;
  /** A lost answer: the click, and the card it was made on. Gone once a read shows its job. */
  readonly duvida?: { readonly antes: RespostaAnuncioLi; readonly acao: AcaoDeStatusLi };
}

/** The unlink's dialog. `feito` is closed too: the focus goes to the situation. */
interface DesvinculoLi {
  readonly alvo: CorpoDesvincularLi['alvo'];
  readonly fase: 'aberto' | 'cancelado' | 'feito';
  readonly falha: string | null;
}

function CartaoLidoLi({
  contaId,
  produtoId,
  produto,
  filhos,
  card,
  leitura,
}: CartaoAnuncioLiProps & { card: RespostaAnuncioLi; leitura: LeituraDoAnuncioLi }) {
  const { erro, reler, guardar } = leitura;
  const client = useLojaIntegradaClient();
  const escrita = usePermission(PERM.integracao.write);
  // The bit the ruleset asks for to delete a link.
  const { allowed: podeDesvincular } = usePermission(PERM.produto.delete);
  const base = useId();
  const situacaoRef = useRef<HTMLDivElement>(null);
  // The lock: a second click can land before `emVoo` renders.
  const travaRef = useRef(false);
  const [emVoo, setEmVoo] = useState<AcaoDoCartaoLi | null>(null);
  // Only a read this person asked for: a poll that turned its button off would take the focus away.
  const [relendo, setRelendo] = useState(false);
  const [resultado, setResultado] = useState<ResultadoDoCliqueLi | null>(null);
  // `confirmada` is closed too: its button is off by then, so the focus goes to the situation.
  const [pausa, setPausa] = useState<'aberta' | 'confirmada' | null>(null);
  const [desvinculo, setDesvinculo] = useState<DesvinculoLi | null>(null);

  // Dropped, not hidden: a later action of someone else must not bring it back.
  const duvida = resultado?.duvida;
  if (duvida !== undefined && aposAcaoIncertaLi(duvida.antes, card, duvida.acao) === null) {
    setResultado(null);
  }

  const itens = new Map([
    [produtoId, produto],
    ...filhos.map((filho) => [filho.id, filho] as const),
  ]);
  const skuDe = (id: string) => itens.get(id)?.sku?.trim() || null;
  const semNome = (id: string) => (id === produtoId ? 'Produto principal' : `Variação ${id}`);
  const nomeDe = (id: string) => itens.get(id)?.nome?.trim() || skuDe(id) || semNome(id);

  const situacao = situacaoDoCartaoLi(card, nomeDe);
  const idDoModo = `${base}-modo`;
  const comMotivo = <T extends { readonly acao: AcaoDoCartaoLi }>(b: T) => ({
    ...b,
    motivo: motivoDesligadoLi(b.acao, card),
  });
  const deStatus = BOTOES_DE_STATUS.filter(({ acao }) => acaoVisivelLi(acao, card)).map(comMotivo);
  const deDesvincular =
    podeDesvincular && acaoVisivelLi('desvincular', card) ? comMotivo(BOTAO_DESVINCULAR) : null;
  const botoes = [
    ...(escrita.allowed ? deStatus : []),
    ...(deDesvincular === null ? [] : [deDesvincular]),
  ];
  // The banner above says why a closed valve turns a button off.
  const motivos = [...new Set(botoes.map(({ motivo }) => motivo))].filter(
    (m) => m !== null && m !== MENSAGEM_ANUNCIOS_DESLIGADOS_LI,
  );
  const idDoMotivo = (motivo: string | null) => {
    if (motivo === null) return undefined;
    if (motivo === MENSAGEM_ANUNCIOS_DESLIGADOS_LI) return idDoModo;
    return `${base}-motivo-${String(motivos.indexOf(motivo))}`;
  };

  /**
   * ⚠️ Never during a click: a second read would answer the click's own with the OLD card. What the
   * last click left may not be true of the new card, so it goes.
   */
  async function atualizar() {
    if (travaRef.current) return;
    setRelendo(true);
    if ((await reler()) !== null) setResultado(null);
    setRelendo(false);
  }

  /** One click: the request, then exactly one read, and only then the next click. */
  async function clicar<T>(
    acao: AcaoDoCartaoLi,
    pedir: (client: LojaIntegradaClient) => Promise<T>,
    terminar: (resposta: T, lido: RespostaAnuncioLi | null) => void,
  ) {
    if (client === null || travaRef.current) return;
    travaRef.current = true;
    setEmVoo(acao);
    setResultado(null);
    try {
      const resposta = await pedir(client);
      terminar(resposta, await reler());
    } finally {
      travaRef.current = false;
      setEmVoo(null);
    }
  }

  const mudarStatus = (acao: AcaoDeStatusLi) =>
    clicar(
      acao,
      async (c) => {
        const resposta = await pedirStatusLi(c, { contaId, acao, produtoIds: [produtoId] });
        // No message for this one: the situation says it, even when the read after it fails.
        if (resposta.tipo === 'iniciado') {
          await guardar((antes) => cartaoComStatusIniciadoLi(antes, acao));
        }
        return resposta;
      },
      (resposta, depois) => {
        if (resposta.tipo === 'recusado') {
          setResultado({ cor: resposta.cor, texto: resposta.texto });
        } else if (resposta.tipo === 'incerto') {
          const texto = aposAcaoIncertaLi(card, depois, acao);
          if (texto !== null) {
            setResultado({ cor: 'orange', texto, duvida: { antes: card, acao } });
          }
        }
      },
    );

  const desvincular = (alvo: CorpoDesvincularLi['alvo']) =>
    clicar(
      'desvincular',
      (c) => pedirDesvinculoLi(c, { contaId, produtoId, alvo }),
      (resposta, depois) => {
        const recusa = resposta.tipo === 'recusado' ? resposta.texto : null;
        setDesvinculo({ alvo, fase: recusa === null ? 'feito' : 'aberto', falha: recusa });
        if (resposta.tipo === 'incerto') {
          const saiu = depois !== null && semVinculoNoAlvoLi(depois, alvo);
          setResultado(saiu ? desvinculadoLi(alvo) : DESVINCULO_INCERTO);
        } else if (resposta.tipo === 'desvinculado') {
          setResultado(resposta.apagados === 0 ? NADA_A_DESVINCULAR : desvinculadoLi(alvo));
        }
      },
    );

  const pedirDesvinculo = (alvo: CorpoDesvincularLi['alvo']) =>
    setDesvinculo({ alvo, fase: 'aberto', falha: null });

  return (
    <Paper withBorder p="md">
      <Stack gap="md">
        <FaixaDoModoLi card={card} id={idDoModo} />
        {erro !== null && (
          <RetryAlert
            variant="compact"
            color="yellow"
            message="Não foi possível atualizar. Os dados abaixo podem estar velhos."
            onRetry={() => void atualizar()}
            retrying={relendo}
          />
        )}

        <Group justify="space-between" align="flex-start" gap="sm">
          <Stack
            ref={situacaoRef}
            role="status"
            aria-label="Situação do anúncio"
            tabIndex={-1}
            gap={4}
            align="flex-start"
            style={{ flex: '1 1 280px', minWidth: 0, overflowWrap: 'anywhere' }}
          >
            <Badge color={situacao.cor} variant="light">
              {situacao.selo}
            </Badge>
            {situacao.texto !== null && <Text size="sm">{situacao.texto}</Text>}
          </Stack>
          <Group gap="sm">
            {card.atualizadoEm !== null && (
              <Text size="xs" c="dimmed">
                Última atualização: {formatarInstanteJob(card.atualizadoEm)}
              </Text>
            )}
            <Button
              type="button"
              size="xs"
              variant="default"
              loading={relendo}
              disabled={emVoo !== null}
              onClick={() => void atualizar()}
            >
              Atualizar
            </Button>
          </Group>
        </Group>
        <ContagemDoEnvioLi card={card} />
        <ProblemasDoCartaoLi card={card} situacao={situacao} />
        <VinculosDoCartaoLi
          card={card}
          nomeDe={nomeDe}
          skuDe={skuDe}
          abreItens={situacao.abreItens}
          desvincular={
            deDesvincular && {
              desligado: emVoo !== null || deDesvincular.motivo !== null,
              idDoMotivo: idDoMotivo(deDesvincular.motivo),
              onPedir: (variacaoId) => pedirDesvinculo([variacaoId]),
            }
          }
        />

        {botoes.length > 0 && <Divider />}
        {botoes.length > 0 && (
          <Group justify="space-between" gap="sm">
            <Group gap="sm">
              {escrita.allowed &&
                deStatus.map(({ acao, rotulo, motivo }) => (
                  <Button
                    key={acao}
                    type="button"
                    variant="default"
                    loading={emVoo === acao}
                    disabled={emVoo !== null || motivo !== null}
                    aria-describedby={idDoMotivo(motivo)}
                    onClick={() => {
                      if (acao === ACAO_ANUNCIO_LI.pausar) {
                        setPausa('aberta');
                        return;
                      }
                      // Its button goes off now, and would drop the focus.
                      situacaoRef.current?.focus();
                      void mudarStatus(acao);
                    }}
                  >
                    {rotulo}
                  </Button>
                ))}
            </Group>
            {deDesvincular !== null && (
              <Button
                type="button"
                variant="subtle"
                color="red"
                disabled={emVoo !== null || deDesvincular.motivo !== null}
                aria-describedby={idDoMotivo(deDesvincular.motivo)}
                onClick={() => pedirDesvinculo('familia')}
              >
                {deDesvincular.rotulo}
              </Button>
            )}
          </Group>
        )}
        {motivos.map((motivo) => (
          <Text key={motivo} id={idDoMotivo(motivo)} size="sm" c="dimmed">
            {botoes
              .filter((b) => b.motivo === motivo)
              .map((b) => b.rotulo)
              .join(', ')}
            : {motivo}
          </Text>
        ))}
        {deStatus.length > 0 && !escrita.allowed && !escrita.loading && (
          <Text size="sm" c="dimmed">
            Pausar e Reativar precisam da permissão de escrita de Integrações.
          </Text>
        )}
      </Stack>
      {/* Outside the stack: empty, it would still take a gap. */}
      <div role="status" aria-label="Resultado do último clique">
        {resultado !== null && (
          <Alert color={resultado.cor} variant="light" mt="md">
            {resultado.texto}
          </Alert>
        )}
      </div>

      <Modal
        opened={pausa === 'aberta'}
        onClose={() => setPausa(null)}
        title="Pausar na Loja Integrada?"
        centered
        onExitTransitionEnd={() => {
          if (pausa === 'confirmada') situacaoRef.current?.focus();
        }}
      >
        <Stack gap="md">
          <Text size="sm">
            {card.modo === MODO_LI.dryRun
              ? 'Modo de teste: nada muda na loja.'
              : 'O produto deixa de vender nesta loja. Leva alguns minutos.'}
          </Text>
          {card.emAndamento && card.acao === ACAO_ANUNCIO_LI.enviar && (
            <Text size="sm">O envio em andamento para onde está.</Text>
          )}
          <Group justify="flex-end" gap="sm">
            <Button type="button" variant="default" data-autofocus onClick={() => setPausa(null)}>
              Cancelar
            </Button>
            <Button
              type="button"
              color="orange"
              onClick={() => {
                setPausa('confirmada');
                void mudarStatus(ACAO_ANUNCIO_LI.pausar);
              }}
            >
              Pausar
            </Button>
          </Group>
        </Stack>
      </Modal>
      <DesvincularLiModal
        aberto={desvinculo?.fase === 'aberto'}
        alvo={desvinculo?.alvo ?? 'familia'}
        card={card}
        nomeDe={nomeDe}
        pausarLigado={botoes.some((b) => b.acao === ACAO_ANUNCIO_LI.pausar && b.motivo === null)}
        enviando={emVoo === 'desvincular'}
        falha={desvinculo?.falha ?? null}
        onConfirmar={() => {
          // The dialog is still there while it fades out, with its button on.
          if (desvinculo?.fase !== 'aberto') return;
          const { alvo } = desvinculo;
          // Without the refusal of the last try.
          pedirDesvinculo(alvo);
          void desvincular(alvo);
        }}
        onCancelar={() => {
          // Its answer has nowhere else to be read.
          if (!travaRef.current) setDesvinculo((d) => d && { ...d, fase: 'cancelado' });
        }}
        onSaida={desvinculo?.fase === 'feito' ? () => situacaoRef.current?.focus() : undefined}
      />
    </Paper>
  );
}

/** A click that did not do what it asked for, or (`incerto`) nobody knows whether it did. */
type CliqueSemSucessoLi =
  | { readonly tipo: 'recusado'; readonly cor: 'orange' | 'red'; readonly texto: string }
  | { readonly tipo: 'incerto' };

/** How a request failed; `null` for what is no failure of the call. */
function falhaDoCliqueLi(err: unknown): CliqueSemSucessoLi | null {
  const falha = classificarFalhaLi(err, {
    codigosCertos: CODIGOS_CERTOS_ANUNCIO_LI,
    backendAntigo: MENSAGEM_BACKEND_SEM_ANUNCIOS_LI,
  });
  if (falha === null) return null;
  return falha.tipo === 'certo'
    ? { tipo: 'recusado', cor: 'red', texto: falha.mensagem }
    : { tipo: 'incerto' };
}

/** ⚠️ A 200 says nothing by itself: the row does. */
async function pedirStatusLi(
  client: LojaIntegradaClient,
  corpo: CorpoAnuncioStatusLi,
): Promise<CliqueSemSucessoLi | { readonly tipo: 'iniciado' }> {
  let resposta: RespostaAnuncioStatusLi;
  try {
    resposta = await client.mudarStatusAnuncio(corpo);
  } catch (err) {
    const falha = falhaDoCliqueLi(err);
    if (falha === null) throw err;
    return falha;
  }
  const linha = resposta.listings[0];
  if (linha === undefined || linha.motivo === MOTIVO_SEM_CONFIRMACAO_LI) {
    return { tipo: 'incerto' };
  }
  if (linha.resultado === RESULTADO_ENVIO_PRECO_LI.enfileirado) return { tipo: 'iniciado' };
  const cor = linha.resultado === RESULTADO_ENVIO_PRECO_LI.pulado ? 'orange' : 'red';
  return { tipo: 'recusado', cor, texto: linha.mensagem };
}

async function pedirDesvinculoLi(
  client: LojaIntegradaClient,
  corpo: CorpoDesvincularLi,
): Promise<CliqueSemSucessoLi | ({ readonly tipo: 'desvinculado' } & RespostaDesvincularLi)> {
  try {
    return { tipo: 'desvinculado', ...(await client.desvincularAnuncio(corpo)) };
  } catch (err) {
    const falha = falhaDoCliqueLi(err);
    if (falha === null) throw err;
    return falha;
  }
}

const DESVINCULO_INCERTO: ResultadoDoCliqueLi = {
  cor: 'orange',
  texto:
    'Não foi possível confirmar: parte dos vínculos pode ter sido removida. Veja os itens; repetir ' +
    'é seguro.',
};

const NADA_A_DESVINCULAR: ResultadoDoCliqueLi = {
  cor: 'gray',
  texto: 'Não havia vínculo para remover.',
};

function desvinculadoLi(alvo: CorpoDesvincularLi['alvo']): ResultadoDoCliqueLi {
  const texto =
    alvo === 'familia'
      ? 'Produto desvinculado. O ERP não envia mais preço nem estoque.'
      : 'Variação desvinculada. O ERP não envia mais preço nem estoque dela.';
  return { cor: 'green', texto };
}

function FaixaDoModoLi({ card, id }: { card: RespostaAnuncioLi; id: string }) {
  if (!modoAbertoLi(card.modo)) {
    return (
      <Alert id={id} color="gray" variant="light">
        {MENSAGEM_ANUNCIOS_DESLIGADOS_LI} Aqui aparecem só os vínculos e a situação.
      </Alert>
    );
  }
  if (card.modo !== MODO_LI.dryRun) return null;
  return (
    <Alert color="yellow" variant="light">
      <Text size="sm">
        Modo de teste: os botões funcionam, mas nada é gravado na loja. Desvincular vale de verdade,
        também em modo de teste.
      </Text>
      {card.chaveCanario !== null && (
        <Text size="sm" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
          Chave deste produto para a lista de liberação: {card.chaveCanario}
        </Text>
      )}
    </Alert>
  );
}

/**
 * How far a running Enviar is. Outside the situation's region, or each read would be told aloud.
 */
function ContagemDoEnvioLi({ card }: { card: RespostaAnuncioLi }) {
  if (!card.emAndamento || card.acao !== ACAO_ANUNCIO_LI.enviar) return null;
  const { feitos, total } = card.progresso ?? { feitos: 0, total: 0 };
  let texto = `${String(feitos)} de ${String(total)} itens prontos (produto principal e variações).`;
  if (total === 0) texto = 'Conferindo o cadastro…';
  else if (feitos >= total) texto = 'Itens prontos. Terminando as fotos e a exibição…';
  return (
    <Text size="sm" c="dimmed">
      {texto}
    </Text>
  );
}

/** The backend's own sentences, as they are. */
function ProblemasDoCartaoLi({
  card,
  situacao,
}: {
  card: RespostaAnuncioLi;
  situacao: SituacaoDoCartaoLi;
}) {
  const { codigo, codigoDe, mensagem, skuIncerto } = card;
  const mostra = situacao.mostraProblemas;
  const problemas = card.problemas.filter((p) => p.mensagem !== mensagem);
  const incerta =
    skuIncerto !== null &&
    !(mostra && mensagem !== null && codigo === CODIGO_ANUNCIO_LI.criacaoIncerta);
  const deOutroEnvio = codigoDe === ACAO_ANUNCIO_LI.enviar && card.acao !== codigoDe;
  return (
    <>
      {mostra && (mensagem !== null || problemas.length > 0) && (
        <Alert
          color={codigo === CODIGO_ANUNCIO_LI.comProblemas ? 'orange' : 'red'}
          variant="light"
          title={deOutroEnvio ? 'O último envio ainda tem um problema' : undefined}
        >
          {mensagem !== null && <Text size="sm">{mensagem}</Text>}
          <ListaDeMensagens itens={problemas} />
        </Alert>
      )}
      {incerta && (
        <Alert color="orange" variant="light">
          {mensagemAnuncioLi(CODIGO_ANUNCIO_LI.criacaoIncerta, { sku: skuIncerto })}
        </Alert>
      )}
      {mostra && card.avisos.length > 0 && (
        <div>
          <Text size="sm" fw={600}>
            Avisos
          </Text>
          <ListaDeMensagens itens={card.avisos} />
        </div>
      )}
    </>
  );
}

function ListaDeMensagens({ itens }: { itens: readonly { readonly mensagem: string }[] }) {
  if (itens.length === 0) return null;
  return (
    <List size="sm">
      {itens.map(({ mensagem }, i) => (
        // Two items may say the same.
        <List.Item key={i}>{mensagem}</List.Item>
      ))}
    </List>
  );
}
