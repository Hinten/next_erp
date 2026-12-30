'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { ZodError } from 'zod';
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
  type AcaoAnuncioLi,
  CODIGO_ANUNCIO_LI,
  CODIGO_ERRO_LI,
  type CorpoAnuncioStatusLi,
  type CorpoDesvincularLi,
  type CorpoPublicarLi,
  mensagemAnuncioLi,
  MODO_LI,
  MOTIVO_SEM_CONFIRMACAO_LI,
  type RespostaAnuncioLi,
  type RespostaAnuncioStatusLi,
  type RespostaDesvincularLi,
  type RespostaPublicarLi,
  RESULTADO_ENVIO_PRECO_LI,
} from '@delfrance/schemas';

import { RetryAlert } from '@/components/feedback/RetryAlert';
import { usePermission } from '@/lib/auth';
import {
  type AcaoDoCartaoLi,
  acaoVisivelLi,
  aposAcaoIncertaLi,
  cartaoComEnvioIniciadoLi,
  cartaoComStatusIniciadoLi,
  CODIGOS_CERTOS_ANUNCIO_LI,
  ehVinculadoLi,
  envioBloqueadoLi,
  MENSAGEM_ANUNCIOS_DESLIGADOS_LI,
  MENSAGEM_BACKEND_SEM_ANUNCIOS_LI,
  modoAbertoLi,
  motivoDesligadoLi,
  motivoDoEnviarDesligadoLi,
  principalLi,
  semVinculoNoAlvoLi,
  type SituacaoDoCartaoLi,
  situacaoDoCartaoLi,
} from '@/lib/loja-integrada/anuncio';
import {
  type LojaIntegradaClient,
  LojaIntegradaClientHttpError,
  useLojaIntegradaClient,
} from '@/lib/loja-integrada/client';
import { classificarFalhaLi } from '@/lib/loja-integrada/erros';
import {
  aposEnviarIncertoLi,
  conflitoDaFichaLi,
  corpoDoEnviarLi,
  type RascunhoCartaoLi,
  rascunhoVivoLi,
} from '@/lib/loja-integrada/fichaAnuncio';
import { type LeituraDoAnuncioLi, useAnuncioLi } from '@/lib/loja-integrada/useAnuncioLi';
import { formatarInstanteJob } from '@/lib/marketplace/contaJobs/cadencia';
import { OuterFormDirty } from '../marketplace/OuterFormDirty';
import { DesvincularLiModal } from './DesvincularLiModal';
import { type CaixasDoEnvioLi, EnvioDoCartaoLi } from './EnvioDoCartaoLi';
import { FichaAnuncioLi } from './FichaAnuncioLi';
import { VinculosDoCartaoLi } from './VinculosDoCartaoLi';

type AcaoDeStatusLi = CorpoAnuncioStatusLi['acao'];
type CliqueDoCartaoLi = AcaoDoCartaoLi | typeof ACAO_ANUNCIO_LI.enviar;

const BOTOES_DE_STATUS: readonly { readonly acao: AcaoDeStatusLi; readonly rotulo: string }[] = [
  { acao: ACAO_ANUNCIO_LI.pausar, rotulo: 'Pausar' },
  { acao: ACAO_ANUNCIO_LI.reativar, rotulo: 'Reativar' },
];
const BOTAO_DESVINCULAR = { acao: 'desvincular', rotulo: 'Desvincular produto' } as const;
const BOTAO_ENVIAR = { acao: ACAO_ANUNCIO_LI.enviar, rotulo: 'Enviar' };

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
  /** The page holds unsaved product changes that the form around this card does not know of. */
  readonly produtoSujoForaDoFormulario: boolean;
  /** What was typed and chosen on this card. Held above it: a card is read again, and may go. */
  readonly rascunho: RascunhoCartaoLi;
  readonly onRascunho: (atualizar: (antes: RascunhoCartaoLi) => RascunhoCartaoLi) => void;
}

/**
 * One product's listing in one Loja Integrada store: how it stands, what is wrong, its links, what it
 * has of its own there, and the buttons (master plan step 11). How it stands and why a button is off
 * come from `lib/loja-integrada/anuncio.ts`.
 */
export function CartaoAnuncioLi(props: CartaoAnuncioLiProps) {
  const leitura = useAnuncioLi(props.contaId, props.produtoId);
  const { card, erro, reler } = leitura;
  const { rascunho: guardado, onRascunho } = props;
  // Drawn without what the card has outrun, and then stored without it: a later card would wake it.
  const rascunho = card === undefined ? guardado : rascunhoVivoLi(card, guardado);
  useEffect(() => {
    if (card !== undefined && rascunho !== guardado) {
      onRascunho((antes) => rascunhoVivoLi(card, antes));
    }
  }, [card, rascunho, guardado, onRascunho]);

  if (card !== undefined) {
    return (
      <OuterFormDirty>
        {(formularioSujo) => (
          <CartaoLidoLi
            {...props}
            card={card}
            leitura={leitura}
            rascunho={rascunho}
            produtoSujo={formularioSujo || props.produtoSujoForaDoFormulario}
          />
        )}
      </OuterFormDirty>
    );
  }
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
  /** Everything to fix, where `texto` alone does not say it. */
  readonly itens?: readonly { readonly mensagem: string }[];
  /** A lost answer: the click, and the card it was made on. Gone once a read shows its job. */
  readonly duvida?: { readonly antes: RespostaAnuncioLi; readonly acao: AcaoAnuncioLi };
}

/** An Enviar refused for a card somebody else changed: its line follows what is on screen now. */
const FICHA_MUDOU = 'ficha-mudou';

function fichaMudouLi(leituraFalhou: boolean, emConflito: boolean): ResultadoDoCliqueLi {
  let texto =
    'Nada foi enviado: a ficha guardada tinha mudado. Confira e clique em Enviar de novo.';
  // ⚠️ The conflict first: it is on screen, so the new ficha was read, whatever became of a later read.
  if (emConflito) texto = 'Nada foi enviado: escolha acima qual ficha vale.';
  else if (leituraFalhou) {
    texto =
      'Nada foi enviado: a ficha guardada mudou, e não foi possível ler a nova. Clique em ' +
      'Atualizar: nada do que você digitou se perde.';
  }
  return { cor: 'orange', texto };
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
  rascunho,
  onRascunho,
  produtoSujo,
}: CartaoAnuncioLiProps & {
  card: RespostaAnuncioLi;
  leitura: LeituraDoAnuncioLi;
  produtoSujo: boolean;
}) {
  const { erro, reler, guardar } = leitura;
  const client = useLojaIntegradaClient();
  const escrita = usePermission(PERM.integracao.write);
  // The bit the ruleset asks for to delete a link.
  const { allowed: podeDesvincular } = usePermission(PERM.produto.delete);
  const base = useId();
  const situacaoRef = useRef<HTMLDivElement>(null);
  // The lock: a second click can land before `emVoo` renders.
  const travaRef = useRef(false);
  const cliquesRef = useRef(0);
  const [emVoo, setEmVoo] = useState<CliqueDoCartaoLi | null>(null);
  // Only a read this person asked for, or the one after the product was saved: a poll that turned a
  // button off would take the focus away.
  const [relendo, setRelendo] = useState(false);
  const [resultado, setResultado] = useState<ResultadoDoCliqueLi | typeof FICHA_MUDOU | null>(null);
  const [baixarPreco, setBaixarPreco] = useState(false);
  // `confirmada` is closed too: its button is off by then, so the focus goes to the situation.
  const [pausa, setPausa] = useState<'aberta' | 'confirmada' | null>(null);
  const [desvinculo, setDesvinculo] = useState<DesvinculoLi | null>(null);

  // Dropped, not hidden: a later action of someone else must not bring it back.
  const duvida = resultado === FICHA_MUDOU ? undefined : resultado?.duvida;
  if (duvida !== undefined && aposAcaoIncertaLi(duvida.antes, card, duvida.acao) === null) {
    setResultado(null);
  }
  const mudar = (parte: Partial<RascunhoCartaoLi>) =>
    onRascunho((antes) => ({ ...antes, ...parte }));

  const conflito = conflitoDaFichaLi(card, rascunho.edicao);
  const linha =
    resultado === FICHA_MUDOU ? fichaMudouLi(erro !== null, conflito.length > 0) : resultado;
  const bloqueado = envioBloqueadoLi(card);
  // A product the ERP paused is never shown by a box nobody marked.
  const mostrarSemResposta = !card.pausado;
  const caixas: CaixasDoEnvioLi = {
    mostrar: card.primeiraTerminada ? null : (rascunho.mostrar ?? mostrarSemResposta),
    baixarPreco: ehVinculadoLi(principalLi(card).tipo) ? baixarPreco : null,
    procurou: card.skuIncerto === null ? null : rascunho.skuProcurado !== null,
  };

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
  const deEnviar = {
    ...BOTAO_ENVIAR,
    motivo: motivoDoEnviarDesligadoLi(card, {
      emConflito: conflito.length > 0,
      usado: (rascunho.edicao?.valores ?? card.ficha).usado,
      produtoSujo,
    }),
  };
  const deStatus = BOTOES_DE_STATUS.filter(({ acao }) => acaoVisivelLi(acao, card)).map(comMotivo);
  const deDesvincular =
    podeDesvincular && acaoVisivelLi('desvincular', card) ? comMotivo(BOTAO_DESVINCULAR) : null;
  const deEscrita = escrita.allowed ? [deEnviar, ...deStatus] : [];
  const botoes = [...deEscrita, ...(deDesvincular === null ? [] : [deDesvincular])];
  // The banner above says why a closed valve turns a button off.
  const motivos = [...new Set(botoes.map(({ motivo }) => motivo))].filter(
    (m) => m !== null && m !== MENSAGEM_ANUNCIOS_DESLIGADOS_LI,
  );
  const idDoMotivo = (motivo: string | null) => {
    if (motivo === null) return undefined;
    if (motivo === MENSAGEM_ANUNCIOS_DESLIGADOS_LI) return idDoModo;
    return `${base}-motivo-${String(motivos.indexOf(motivo))}`;
  };

  async function lerDeNovo() {
    setRelendo(true);
    const lido = await reler();
    setRelendo(false);
    return lido;
  }

  /**
   * ⚠️ Never during a click: a second read would answer the click's own with the OLD card. What the
   * last click left may not be true of the new card, so it goes, unless that click came meanwhile.
   */
  async function atualizar() {
    if (travaRef.current) return;
    const cliques = cliquesRef.current;
    if ((await lerDeNovo()) !== null && cliquesRef.current === cliques) setResultado(null);
  }

  // What this card says of the product itself (photos, text, size chart) was read before its last
  // save. The line of the last click stays: it may list more to fix.
  const lidoAntesDeSalvarRef = useRef(false);
  useEffect(() => {
    if (produtoSujo) lidoAntesDeSalvarRef.current = true;
    else if (lidoAntesDeSalvarRef.current && emVoo === null) {
      lidoAntesDeSalvarRef.current = false;
      void lerDeNovo();
    }
  });

  /** One click: the request, then exactly one read, and only then the next click. */
  async function clicar<T>(
    acao: CliqueDoCartaoLi,
    pedir: (client: LojaIntegradaClient) => Promise<T>,
    terminar: (resposta: T, lido: RespostaAnuncioLi | null) => void,
  ) {
    if (client === null || travaRef.current) return;
    travaRef.current = true;
    cliquesRef.current += 1;
    setEmVoo(acao);
    setResultado(null);
    try {
      const resposta = await pedir(client);
      terminar(resposta, await reler());
    } finally {
      travaRef.current = false;
      setEmVoo(null);
      // Said for one click, whatever became of it.
      setBaixarPreco(false);
    }
  }

  /** What a click that did not do its work leaves. `perdida`: the line of a lost answer, if any. */
  const contarFalha = (falha: CliqueSemSucessoLi, acao: AcaoAnuncioLi, perdida: string | null) => {
    if (falha.tipo === 'recusado') setResultado(falha);
    else if (perdida !== null) {
      setResultado({ cor: 'orange', texto: perdida, duvida: { antes: card, acao } });
    }
  };

  const enviar = () => {
    const corpo = corpoDoEnviarLi({
      contaId,
      produtoId,
      card,
      edicao: rascunho.edicao,
      opcoes: {
        mostrar: caixas.mostrar ?? mostrarSemResposta,
        baixarPreco: caixas.baixarPreco === true,
      },
      skuProcurado: rascunho.skuProcurado,
    });
    return clicar(
      ACAO_ANUNCIO_LI.enviar,
      async (c) => {
        const resposta = await pedirEnvioLi(c, corpo);
        if (resposta.tipo === 'iniciado') {
          const { fichaEm } = resposta;
          await guardar((antes) =>
            cartaoComEnvioIniciadoLi(antes, { ficha: corpo.ficha, fichaEm }),
          );
          // «Mostrar» stays: a send may stop halfway, and the next one must not show the product
          // behind a person who hid it.
          mudar({ edicao: null, skuProcurado: null });
        } else if (resposta.tipo === 'recusado' && resposta.fichaEm !== null) {
          // Refused, and saved all the same: nothing of it is typed text any more.
          const { fichaEm } = resposta;
          await guardar((antes) => ({ ...antes, ficha: corpo.ficha, fichaEm }));
          mudar({ edicao: null });
        } else if (resposta.tipo === 'incerto') {
          // It may have run already: a word given for that send must not reach the next one.
          mudar({ skuProcurado: null });
        }
        return resposta;
      },
      (resposta, depois) => {
        if (resposta.tipo === FICHA_MUDOU) setResultado(FICHA_MUDOU);
        else if (resposta.tipo !== 'iniciado') {
          const perdida = aposEnviarIncertoLi(card, depois, corpo.ficha);
          contarFalha(resposta, ACAO_ANUNCIO_LI.enviar, perdida);
        }
      },
    );
  };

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
        if (resposta.tipo !== 'iniciado') {
          contarFalha(resposta, acao, aposAcaoIncertaLi(card, depois, acao));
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

  /**
   * Where the focus of a button that goes off is put. ⚠️ Without scrolling: the line that says how
   * the click ended comes under the buttons, a whole card below.
   */
  const focarSituacao = () => situacaoRef.current?.focus({ preventScroll: true });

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
        <ProblemasDoCartaoLi card={card} situacao={situacao} jaDita={linha?.texto} />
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

        <Divider />
        <FichaAnuncioLi
          card={card}
          edicao={rascunho.edicao}
          conflito={conflito}
          travada={emVoo !== null || !escrita.allowed || bloqueado}
          emVoo={emVoo !== null}
          onEdicao={(atualizar) =>
            onRascunho((antes) => ({ ...antes, edicao: atualizar(antes.edicao) }))
          }
        />

        {botoes.length > 0 && <Divider />}
        {/* Not while a job runs: its options are not known here, and a box would invent them. */}
        {escrita.allowed && !bloqueado && (
          <EnvioDoCartaoLi
            card={card}
            caixas={caixas}
            travadas={emVoo !== null}
            onMostrar={(mostrar) => mudar({ mostrar })}
            onBaixarPreco={setBaixarPreco}
            onProcurou={(marcada) => mudar({ skuProcurado: marcada ? card.skuIncerto : null })}
          />
        )}
        {botoes.length > 0 && (
          <Group justify="space-between" gap="sm">
            <Group gap="sm">
              {deEscrita.map(({ acao, rotulo, motivo }) => (
                <Button
                  key={acao}
                  type="button"
                  variant={acao === ACAO_ANUNCIO_LI.enviar ? 'filled' : 'default'}
                  loading={emVoo === acao}
                  // Not over a card being read again: what the send does is told from it.
                  disabled={
                    emVoo !== null ||
                    motivo !== null ||
                    (relendo && acao === ACAO_ANUNCIO_LI.enviar)
                  }
                  aria-describedby={idDoMotivo(motivo)}
                  onClick={() => {
                    if (acao === ACAO_ANUNCIO_LI.pausar) {
                      setPausa('aberta');
                      return;
                    }
                    focarSituacao();
                    void (acao === ACAO_ANUNCIO_LI.enviar ? enviar() : mudarStatus(acao));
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
        {!escrita.allowed && !escrita.loading && (
          <Text size="sm" c="dimmed">
            Enviar, Pausar e Reativar precisam da permissão de escrita de Integrações.
          </Text>
        )}
      </Stack>
      {/* Outside the stack: empty, it would still take a gap. */}
      <div role="status" aria-label="Resultado do último clique">
        {linha !== null && (
          <Alert color={linha.cor} variant="light" mt="md">
            {linha.texto}
            <ListaDeMensagens itens={linha.itens ?? []} />
          </Alert>
        )}
      </div>

      <Modal
        opened={pausa === 'aberta'}
        onClose={() => setPausa(null)}
        title="Pausar na Loja Integrada?"
        centered
        onExitTransitionEnd={() => {
          if (pausa === 'confirmada') focarSituacao();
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
        onSaida={desvinculo?.fase === 'feito' ? focarSituacao : undefined}
      />
    </Paper>
  );
}

/** A click that did not do what it asked for, or (`incerto`) nobody knows whether it did. */
type CliqueSemSucessoLi =
  | {
      readonly tipo: 'recusado';
      readonly cor: 'orange' | 'red';
      readonly texto: string;
      readonly itens?: ResultadoDoCliqueLi['itens'];
    }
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

/**
 * `fichaEm` of a refusal: the stamp the typed card was saved with, or `null` when it was not.
 *
 * ⚠️ The refusal of a card somebody else changed is told by its code, and its own sentence is not
 * used: it carries that person's stamp, not one of ours, and asks for a reload that drops the text.
 */
async function pedirEnvioLi(
  client: LojaIntegradaClient,
  corpo: CorpoPublicarLi,
): Promise<
  | ({ readonly tipo: 'iniciado' } & RespostaPublicarLi)
  | { readonly tipo: typeof FICHA_MUDOU }
  | Extract<CliqueSemSucessoLi, { tipo: 'incerto' }>
  | (Extract<CliqueSemSucessoLi, { tipo: 'recusado' }> & { readonly fichaEm: number | null })
> {
  try {
    return { tipo: 'iniciado', ...(await client.publicarAnuncio(corpo)) };
  } catch (err) {
    if (err instanceof ZodError) {
      const texto = 'Um dos campos não é aceito. Nada foi enviado.';
      return { tipo: 'recusado', cor: 'red', texto, fichaEm: null };
    }
    const falha = falhaDoCliqueLi(err);
    if (falha === null) throw err;
    if (falha.tipo === 'incerto') return falha;
    if (!(err instanceof LojaIntegradaClientHttpError)) return { ...falha, fichaEm: null };
    if (err.code === CODIGO_ERRO_LI.fichaDesatualizada) return { tipo: FICHA_MUDOU };
    // Alone, a reason is the answer's own sentence.
    const itens = err.recusas.length > 1 ? err.recusas : [];
    return { ...falha, itens, fichaEm: err.fichaEm ?? null };
  }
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
        {MENSAGEM_ANUNCIOS_DESLIGADOS_LI} Aqui aparecem os vínculos e o que está guardado.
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
  jaDita,
}: {
  card: RespostaAnuncioLi;
  situacao: SituacaoDoCartaoLi;
  /** The line of the last click: an end that says the same is not printed twice. */
  jaDita: string | undefined;
}) {
  const { codigo, codigoDe, mensagem, skuIncerto } = card;
  const fim = mensagem === jaDita ? null : mensagem;
  const mostra = situacao.mostraProblemas;
  const problemas = card.problemas.filter((p) => p.mensagem !== mensagem);
  const incerta =
    skuIncerto !== null &&
    !(mostra && mensagem !== null && codigo === CODIGO_ANUNCIO_LI.criacaoIncerta);
  const deOutroEnvio = codigoDe === ACAO_ANUNCIO_LI.enviar && card.acao !== codigoDe;
  return (
    <>
      {mostra && (fim !== null || problemas.length > 0) && (
        <Alert
          color={codigo === CODIGO_ANUNCIO_LI.comProblemas ? 'orange' : 'red'}
          variant="light"
          title={deOutroEnvio ? 'O último envio ainda tem um problema' : undefined}
        >
          {fim !== null && <Text size="sm">{fim}</Text>}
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
