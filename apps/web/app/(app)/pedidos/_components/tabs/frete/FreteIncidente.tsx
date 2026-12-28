'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  CopyButton,
  Divider,
  Group,
  Loader,
  Modal,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { IconArrowBackUp, IconBarcode, IconTruckDelivery } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { getDoc } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import {
  ESTADO_FRETE,
  ESTADO_FRETE_LABELS,
  INTEGRACAO_FRETE,
  operacoesFreteIncidente,
  freteIncidenteBloqueado,
  type AgenciaPadrao,
  type Incidente,
  type OperacaoFreteIncidente,
} from '@delfrance/schemas';
import { formatReais, roundReais } from '@delfrance/core/money';
import { DecimalInput } from '@delfrance/ui';
import {
  FreightPrecoCarrinhoError,
  meOptionPrice,
  type CalculateOption,
  type DadosFreteIncidente,
  type FreightHttpClient,
  type PedidoFreteIncidente,
  type ResumoFreteIncidente,
} from '@delfrance/integrations-freight-br/http-client';
import { AgenciaPostagemField } from '@/components/etiqueta/AgenciaPostagemField';
import { usePermission } from '@/lib/auth/usePermission';
import { intFreteCollection } from '@/lib/data/intFreteCollection';
import { useFreightClient } from '@/lib/freight/client';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { freightErrorMessage } from '@/lib/freight/errorMessage';
import { useAgenciasPostagem } from '@/lib/freight/useAgenciasPostagem';
import { IntegracaoFreteSelect } from './IntegracaoFreteSelect';
import { CamposVolumes } from './VolumesEditor';
import { volumePadrao } from './pesoPedido';
import { opcoesCotacao } from './quoteOptions';

const operacoes = {
  devolucao: {
    nome: 'Etiqueta de devolução',
    acao: 'Comprar etiqueta de devolução',
    icone: IconArrowBackUp,
  },
  codigo: { nome: 'Código de devolução', acao: 'Comprar código de devolução', icone: IconBarcode },
  reenvio: {
    nome: 'Nova etiqueta de envio',
    acao: 'Comprar novo envio ao cliente',
    icone: IconTruckDelivery,
  },
};
const SEM_PADRAO: readonly AgenciaPadrao[] = [];
const confirmar = (op: OperacaoFreteIncidente) =>
  op === 'reenvio'
    ? 'Confirmo que a loja enviará outro item ao cliente.'
    : 'Confirmo que o cliente enviará a mercadoria para a loja.';
/** Declared value of the selected items — the insured value's default. */
const somaDosItens = (resumo: ResumoFreteIncidente, itens: DadosFreteIncidente['itens']) =>
  roundReais(itens.reduce((s, i) => s + i.quantidade * (resumo.itens[i.linha]?.unitario ?? 0), 0));
/** Melhor Envio refuses an insured value below R$ 1. */
const SEGURO_MINIMO = 1;
interface Alvo {
  pedidoId: string;
  incidenteId: string;
}
type Props = Alvo & { incidente: Incidente; disabled?: boolean };

export function FreteIncidente({ pedidoId, incidenteId, incidente, disabled }: Props) {
  const client = useFreightClient();
  const ler = usePermission(PERM.frete.read);
  const editar = usePermission(PERM.pedido.write);
  const [op, setOp] = useState<OperacaoFreteIncidente | null>(null);
  const [erro, setErro] = useState('');
  const [busy, setBusy] = useState(false);
  const [aceite, setAceite] = useState(false);
  const [mensagem, setMensagem] = useState('');
  const [documento, setDocumento] = useState<{ url: string; nome: string } | null>(null);
  const alvo = { pedidoId, incidenteId };
  const f = incidente.resolucao?.frete;
  const permitidas = operacoesFreteIncidente(incidente);
  const travado = disabled || !editar.allowed;
  if (!ler.allowed || !client) return null;
  const atual = f?.operacaoIncidente;
  const codigo = atual === 'codigo';
  const bloqueado =
    f?.estado === ESTADO_FRETE.cancelado ||
    f?.estado === ESTADO_FRETE.suspenso ||
    !!f?.validadeCodigo;
  const direcao = f?.ehReverso ? 'Cliente → Loja' : 'Loja → Cliente';
  async function executar(req: PedidoFreteIncidente) {
    if (!client) return;
    setBusy(true);
    setErro('');
    setMensagem('');
    setDocumento(null);
    setAceite(false);
    try {
      const r = await client.incidente(req);
      if (r.tipo === 'documento') {
        // Keep a link for browsers that block popups after an async request.
        setDocumento({
          url: r.url,
          nome: req.acao === 'dace' ? 'Abrir declaração' : 'Abrir etiqueta',
        });
        window.open(r.url, '_blank', 'noopener,noreferrer');
      }
      if (r.tipo === 'situacao')
        setMensagem(
          !r.gerado
            ? 'Geração pendente. Confira a situação antes de retomar.'
            : codigo && !r.codigo
              ? 'Aguardando o código dos Correios. Consulte novamente.'
              : 'Situação atualizada.',
        );
    } catch (err) {
      const msg = freightErrorMessage(err);
      if (msg === null) throw err;
      setErro(msg);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Stack gap="xs" mt="sm">
      <Divider label="Frete da resolução" labelPosition="left" />
      {f?.printLabelId ? (
        <>
          <Group>
            <Badge color={f.ehReverso ? 'teal' : 'blue'}>{direcao}</Badge>
            <Text fw={600}>
              {atual ? operacoes[atual].nome : 'Frete'} ·{' '}
              {ESTADO_FRETE_LABELS[f.estado] ?? f.estado}
            </Text>
            {f.custoFinal != null && <Text>{formatReais(f.custoFinal)}</Text>}
          </Group>
          <Text size="sm">
            {String(f.externalOptionData?.name ?? 'Melhor Envio')} · {f.printLabelId}
          </Text>
          {f.itensIncidente?.map((it) => (
            <Text key={it.linha} size="sm">
              {it.quantidade} × {it.nome}
            </Text>
          ))}
          {codigo && bloqueado ? (
            <Alert color="orange">
              Código indisponível. Verifique a situação da devolução no Melhor Envio.
              {f.validadeCodigo && ' Expirou em ' + f.validadeCodigo}
            </Alert>
          ) : codigo ? (
            <Alert color="teal" title="Devolução pelos Correios">
              <Stack gap="xs">
                {f.codigoDevolucao ? (
                  <Group>
                    <Text fw={700} size="lg">
                      {f.codigoDevolucao}
                    </Text>
                    <CopyButton value={f.codigoDevolucao}>
                      {({ copied, copy }) => (
                        <Button type="button" variant="light" onClick={copy}>
                          {copied ? 'Copiado' : 'Copiar código de devolução'}
                        </Button>
                      )}
                    </CopyButton>
                  </Group>
                ) : (
                  <Text>Código pendente. Consulte a situação antes de tentar novamente.</Text>
                )}
                <Text size="sm">
                  Envie ao cliente o código e a declaração. Leve o pacote e a declaração impressa à
                  agência dos Correios. Não é necessário imprimir etiqueta.
                </Text>
                <Text size="sm">
                  Validade de 7 dias após a geração.
                  {f.geradoEm ? ' Gerado em ' + f.geradoEm : ''}
                </Text>
              </Stack>
            </Alert>
          ) : (
            f.codRastreio && <Text>Rastreio: {f.codRastreio}</Text>
          )}
          <Group>
            <Button
              type="button"
              variant="default"
              disabled={busy}
              onClick={() => void executar({ ...alvo, acao: 'consultar' })}
            >
              Atualizar situação
            </Button>
            {!bloqueado && !codigo && !f.compraPendente && (
              <Button
                type="button"
                variant="light"
                disabled={busy}
                onClick={() => void executar({ ...alvo, acao: 'imprimir' })}
              >
                Reimprimir etiqueta
              </Button>
            )}
            {!f.compraPendente && (
              <Button
                type="button"
                variant="light"
                disabled={busy}
                onClick={() => void executar({ ...alvo, acao: 'dace' })}
              >
                Baixar declaração (PDF)
              </Button>
            )}
          </Group>
          {busy && <Text size="sm">Aguardando o Melhor Envio…</Text>}
          {!busy && !bloqueado && f.compraPendente && atual && permitidas.includes(atual) && (
            <>
              <Checkbox
                label={confirmar(atual)}
                checked={aceite}
                onChange={(e) => setAceite(e.currentTarget.checked)}
              />
              <Button
                type="button"
                disabled={busy || travado || !aceite}
                onClick={() => void executar({ ...alvo, acao: 'retomar', confirmacao: atual })}
              >
                Retomar compra de {operacoes[atual].nome.toLowerCase()}
              </Button>
            </>
          )}
          {documento && (
            <a href={documento.url} target="_blank" rel="noopener noreferrer">
              {documento.nome}
            </a>
          )}
          {mensagem && <Text size="sm">{mensagem}</Text>}
          {erro && <Alert color="red">{erro}</Alert>}
        </>
      ) : (
        !freteIncidenteBloqueado(incidente) && (
          <>
            {disabled && (
              <Text size="sm">Salve as alterações e aguarde a sincronização antes de comprar.</Text>
            )}
            <Group>
              {permitidas.map((o) => {
                const { icone: Icon, nome } = operacoes[o];
                return (
                  <Button
                    type="button"
                    disabled={travado || busy}
                    key={o}
                    color={o === 'reenvio' ? 'blue' : 'teal'}
                    variant="light"
                    leftSection={<Icon size={17} />}
                    onClick={() => setOp(o)}
                  >
                    {nome}
                  </Button>
                );
              })}
            </Group>
            {op && permitidas.includes(op) && !travado && (
              <CompraModal
                key={String(incidente.ultimaModificacao)}
                alvo={alvo}
                client={client}
                op={op}
                fechar={() => setOp(null)}
                busy={busy}
                setBusy={setBusy}
                erroCompra={setErro}
              />
            )}
          </>
        )
      )}
    </Stack>
  );
}

interface CompraProps {
  alvo: Alvo;
  client: FreightHttpClient;
  op: OperacaoFreteIncidente;
  fechar: () => void;
  busy: boolean;
  setBusy: (b: boolean) => void;
  erroCompra: (msg: string) => void;
}

function CompraModal(props: CompraProps) {
  const { alvo, op, client, fechar } = props;
  const [conta, setConta] = useState<string | null>(null);
  const { busy } = props;
  const preparo = useQuery({
    queryKey: ['preparo-incidente', alvo, op, conta],
    enabled: !!conta,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: () =>
      client.incidente({ ...alvo, acao: 'preparar', intFreteId: conta!, operacao: op }),
  });
  const saldo = useQuery({
    queryKey: ['saldo-incidente', conta],
    enabled: !!conta,
    retry: false,
    queryFn: () => client.conta(conta!),
  });
  const valor = saldo.data?.balance?.balance;
  return (
    <Modal
      opened
      onClose={() => {
        if (!busy) fechar();
      }}
      title={operacoes[op].nome}
      size="xl"
      closeOnClickOutside={false}
      withCloseButton={!busy}
    >
      <Stack gap="sm">
        <Alert
          color={op === 'reenvio' ? 'blue' : 'teal'}
          title={op === 'reenvio' ? 'Novo envio · Loja → Cliente' : 'Devolução · Cliente → Loja'}
        >
          {op === 'codigo'
            ? 'PAC ou SEDEX, um pacote por código. A declaração deve ser impressa.'
            : 'Confira os endereços e o sentido antes de pagar.'}
        </Alert>
        <IntegracaoFreteSelect
          db={getFirebaseFirestore()}
          value={conta}
          tipo={INTEGRACAO_FRETE.melhorEnvios}
          onChange={setConta}
          disabled={busy}
        />
        {conta && (
          <Group gap={6}>
            <Text size="sm">Saldo Melhor Envio ·</Text>
            {/* Spinner while there is no value yet — the first load and a retry
                after a failure — so "Indisponível" never stands in for "wait". */}
            {saldo.isFetching && valor == null ? (
              <>
                <Loader size="xs" />
                <Text size="sm" c="dimmed">
                  carregando…
                </Text>
              </>
            ) : (
              <Text size="sm">{valor == null ? 'Indisponível' : formatReais(valor)}</Text>
            )}
          </Group>
        )}
        {conta && preparo.isFetching && (
          <Group gap="xs">
            <Loader size="sm" />
            <Text size="sm">Carregando dados do frete…</Text>
          </Group>
        )}
        {preparo.isError && (
          <Alert color="red">
            {freightErrorMessage(preparo.error) ?? 'Falha ao carregar o frete.'}
          </Alert>
        )}
        {conta && preparo.data?.tipo === 'preparo' && (
          <Revisao
            key={preparo.data.resumo.versao}
            {...props}
            resumo={preparo.data.resumo}
            intFreteId={conta}
            saldo={valor}
          />
        )}
      </Stack>
    </Modal>
  );
}

function Revisao({
  resumo,
  intFreteId,
  op,
  client,
  alvo,
  saldo,
  busy,
  setBusy,
  fechar,
  erroCompra,
}: CompraProps & {
  resumo: ResumoFreteIncidente;
  intFreteId: string;
  saldo?: number | null;
}) {
  const [dados, setDados] = useState<DadosFreteIncidente>(() => {
    const itens = resumo.itens
      .map((i, linha) => ({ linha, quantidade: i.quantidade }))
      .filter((i) => i.quantidade > 0);
    return {
      itens,
      volumes: resumo.volumes,
      seguro: Math.max(SEGURO_MINIMO, somaDosItens(resumo, itens)),
      email: resumo.email,
      telefone: resumo.telefone,
      chave: '',
      declaracao: false,
    };
  });
  const [opcoes, setOpcoes] = useState<CalculateOption[]>([]);
  // A fresh quote lands below the fold of a tall modal: bring its picker into view.
  const servicoRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (opcoes.length) servicoRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [opcoes]);
  const [servico, setServico] = useState<string | null>(null);
  const [agencia, setAgencia] = useState<string | null>(null);
  const [aceite, setAceite] = useState(false);
  const [erro, setErro] = useState('');
  const [acao, setAcao] = useState<'cotar' | 'comprar' | null>(null);
  // Set when Melhor Envio's cart came back dearer than the quote: the operator
  // may confirm again and buy at exactly that price. Its own message, so the
  // alert keeps its text while the retry clears `erro`.
  const [oferta, setOferta] = useState<{ preco: number; mensagem: string } | null>(null);
  const opcao = opcoes.find((o) => String(o.id) === servico);
  const preco = opcao ? meOptionPrice(opcao) : null;
  const precoFinal = oferta?.preco ?? preco;
  const somaItens = somaDosItens(resumo, dados.itens);
  // A cleared field is sent as the minimum — never as the 0 the server refuses.
  const base = {
    ...alvo,
    intFreteId,
    operacao: op,
    dados: { ...dados, seguro: Math.max(SEGURO_MINIMO, dados.seguro) },
    versao: resumo.versao,
  };
  // The integração's default agency is where the STORE posts, so it is read only
  // for the new shipment; on a return the customer chooses where to post.
  const integracao = useQuery({
    queryKey: ['int-frete-agencias-padrao', intFreteId],
    enabled: op === 'reenvio',
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const snap = await getDoc(intFreteCollection.docRef(getFirebaseFirestore(), {}, intFreteId));
      return snap.data()?.agenciasPadrao ?? [];
    },
  });
  const agencias = useAgenciasPostagem({
    intFreteId,
    service: opcao?.id ?? null,
    companyId: opcao?.company?.id ?? null,
    remetente: { estado: resumo.remetente.uf, cidade: resumo.remetente.cidade },
    padroes: integracao.data ?? SEM_PADRAO,
    persistida: null,
    habilitado: !!opcao && op !== 'codigo',
  });
  const consultandoAgencias =
    agencias.assentando || (op === 'reenvio' && integracao.isLoading && !!opcao);
  const agenciaId = agencia !== null ? Number(agencia) : agencias.sugestao.id;
  // No list and no default to fall back on: the cart would be sent without the
  // agency a drop-off carrier demands.
  const semAgencias = agencias.falhou && agenciaId === null;
  function selecionar(v: string | null) {
    setAceite(false);
    setAgencia(null);
    setOferta(null);
    setServico(v);
  }
  function mudar(patch: Partial<DadosFreteIncidente>) {
    setDados({ ...dados, ...patch });
    selecionar(null);
    setOpcoes([]);
    setErro('');
  }
  async function enviar(comprar: boolean) {
    if (busy) return;
    erroCompra('');
    setErro('');
    setBusy(true);
    setAcao(comprar ? 'comprar' : 'cotar');
    try {
      if (comprar) {
        if (!opcao || !preco || !aceite) return;
        const r = await client.incidente({
          ...base,
          acao: 'comprar',
          servico: opcao.id,
          agencia: op === 'codigo' ? null : agenciaId,
          // The quote, which the server finds again; a dearer cart only at the
          // exact price the operator accepted (sent only then).
          preco,
          ...(oferta ? { precoAceito: oferta.preco } : {}),
          confirmacao: op,
        });
        if (r.tipo === 'situacao') fechar();
      } else {
        selecionar(null);
        setOpcoes([]);
        const r = await client.incidente({ ...base, acao: 'cotar' });
        if (r.tipo === 'cotacao') {
          setOpcoes(r.opcoes);
          if (!r.opcoes.length) setErro('Nenhum serviço disponível para este trecho.');
        }
      }
    } catch (err) {
      const msg = freightErrorMessage(err);
      if (msg === null) throw err;
      if (comprar) erroCompra(msg);
      // Any other refusal drops back to the quoted price: the operator only ever
      // buys above the quote by confirming the number the cart actually showed.
      const nova =
        comprar && err instanceof FreightPrecoCarrinhoError
          ? { preco: err.precoCarrinho, mensagem: msg }
          : null;
      if (comprar) setOferta(nova);
      if (!nova) setErro(msg);
    } finally {
      setBusy(false);
      setAcao(null);
      setAceite(false);
    }
  }
  const invalido =
    !dados.itens.length ||
    !dados.volumes.length ||
    (op === 'codigo' && (dados.volumes.length !== 1 || !dados.email || !dados.telefone)) ||
    (op === 'reenvio' && !dados.declaracao && !dados.chave);
  return (
    <>
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        {(
          [
            ['Remetente', resumo.remetente],
            ['Destinatário', resumo.destinatario],
          ] as const
        ).map(([titulo, p]) => (
          <Stack gap={2} key={titulo}>
            <Text size="xs" c="dimmed">
              {titulo}
            </Text>
            <Text fw={600}>{p.nome}</Text>
            <Text size="sm">{p.endereco}</Text>
          </Stack>
        ))}
        <TextInput
          label="E-mail do cliente"
          required={op === 'codigo'}
          value={dados.email}
          disabled={busy}
          onChange={(e) => mudar({ email: e.currentTarget.value })}
        />
        <TextInput
          label="Telefone do cliente"
          required={op === 'codigo'}
          value={dados.telefone}
          disabled={busy}
          onChange={(e) => mudar({ telefone: e.currentTarget.value })}
        />
      </SimpleGrid>
      <Divider label="Itens do pacote" labelPosition="left" />
      {resumo.itens.map((item, linha) => {
        const qtd = dados.itens.find((i) => i.linha === linha)?.quantidade ?? 0;
        function alterar(quantidade: number) {
          const itens = [...dados.itens.filter((i) => i.linha !== linha), { linha, quantidade }]
            .filter((i) => i.quantidade > 0)
            .sort((a, b) => a.linha - b.linha);
          mudar({ itens, seguro: Math.max(SEGURO_MINIMO, somaDosItens(resumo, itens)) });
        }
        return (
          <Group key={linha} justify="space-between">
            <Checkbox
              checked={qtd > 0}
              label={item.nome + ' · ' + formatReais(item.unitario)}
              disabled={busy || !item.quantidade}
              onChange={(e) => alterar(e.currentTarget.checked ? item.quantidade : 0)}
            />
            <DecimalInput
              label={'Quantidade de ' + item.nome}
              w={150}
              min={0}
              max={item.quantidade}
              value={qtd}
              disabled={busy}
              onChange={(v) => alterar(v ?? 0)}
            />
          </Group>
        );
      })}
      <CamposVolumes
        compacto
        disabled={busy}
        maxVolumes={op === 'codigo' ? 1 : undefined}
        volumes={dados.volumes.map((v) => ({
          ...volumePadrao(v.weight),
          dimensoes: { altura: v.height, largura: v.width, comprimento: v.length },
        }))}
        update={(vs) =>
          mudar({
            volumes: vs.map((v) => ({
              height: v.dimensoes?.altura ?? 0,
              width: v.dimensoes?.largura ?? 0,
              length: v.dimensoes?.comprimento ?? 0,
              weight: v.pesoBruto ?? 0,
            })),
          })
        }
        adicionarVolume={() =>
          mudar({ volumes: [...dados.volumes, { height: 20, width: 20, length: 20, weight: 1 }] })
        }
      />
      <DecimalInput
        label="Valor segurado (R$)"
        description={`Soma dos itens: ${formatReais(somaItens)} · mínimo ${formatReais(SEGURO_MINIMO)}`}
        // Empty while being retyped; a cleared field settles on the minimum on blur.
        value={dados.seguro > 0 ? dados.seguro : null}
        min={SEGURO_MINIMO}
        disabled={busy}
        onChange={(v) => mudar({ seguro: v ?? 0 })}
        onBlur={() => {
          if (dados.seguro < SEGURO_MINIMO) mudar({ seguro: SEGURO_MINIMO });
        }}
      />
      {op === 'reenvio' && (
        <>
          <TextInput
            label="Chave da nova NF-e"
            description="Não reutilize a nota do envio original."
            value={dados.chave}
            maxLength={44}
            disabled={busy || dados.declaracao}
            onChange={(e) => mudar({ chave: e.currentTarget.value.trim().toUpperCase() })}
          />
          <Checkbox
            label="Confirmo que este envio permite declaração de conteúdo."
            disabled={busy}
            checked={dados.declaracao}
            onChange={(e) => mudar({ declaracao: e.currentTarget.checked, chave: '' })}
          />
        </>
      )}
      <Button
        type="button"
        variant="light"
        loading={acao === 'cotar'}
        disabled={busy || invalido}
        onClick={() => void enviar(false)}
      >
        Cotar frete
      </Button>
      {!!opcoes.length && (
        <div ref={servicoRef}>
          <Select
            label="Transportadora e serviço"
            data={opcoesCotacao(opcoes)}
            value={servico}
            disabled={busy}
            onChange={selecionar}
          />
        </div>
      )}
      {opcao && preco != null && precoFinal != null && (
        <>
          {op !== 'codigo' && (
            <AgenciaPostagemField
              agencias={agencias}
              escolha={agencia}
              onChange={(v) => {
                setAgencia(v);
                setAceite(false);
                // The offer was for a cart posted at the OTHER agency.
                setOferta(null);
              }}
              reverso={op !== 'reenvio'}
              disabled={busy}
            />
          )}
          {semAgencias && <Alert color="red">Refaça a cotação para tentar de novo.</Alert>}
          {saldo != null && saldo < precoFinal && <Alert color="orange">Saldo insuficiente.</Alert>}
          <Text fw={600}>
            {opcao.company?.name} {opcao.name} · {formatReais(preco)}
          </Text>
          {oferta && (
            <Alert color="orange" title="O carrinho saiu mais caro que a cotação">
              <Stack gap={4}>
                <Text size="sm">{oferta.mensagem}</Text>
                <Text size="sm">
                  Para comprar por {formatReais(oferta.preco)}, confirme de novo abaixo. Ou altere
                  os dados e refaça a cotação.
                </Text>
              </Stack>
            </Alert>
          )}
          <Checkbox
            label={confirmar(op)}
            checked={aceite}
            disabled={busy || consultandoAgencias}
            onChange={(e) => setAceite(e.currentTarget.checked)}
          />
          <Button
            type="button"
            color={op === 'reenvio' ? 'blue' : 'teal'}
            loading={acao === 'comprar'}
            disabled={
              busy ||
              !aceite ||
              consultandoAgencias ||
              semAgencias ||
              (saldo != null && saldo < precoFinal)
            }
            onClick={() => void enviar(true)}
          >
            {operacoes[op].acao} · {formatReais(precoFinal)}
          </Button>
        </>
      )}
      {erro && <Alert color="red">{erro}</Alert>}
    </>
  );
}
