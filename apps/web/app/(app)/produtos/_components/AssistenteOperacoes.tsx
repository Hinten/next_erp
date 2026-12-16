'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { Accordion, Alert, Button, Group, List, MultiSelect, Stack, Text } from '@mantine/core';
import { FirebaseError } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';
import { useFormContext } from 'react-hook-form';
import { formatReais } from '@delfrance/core/money';
import { DecimalInput } from '@delfrance/ui';
import {
  idFromRefOrNull,
  parseFakePath,
  varianteFakePath,
  type ProdutoAssistenteAcao,
} from '@delfrance/schemas';
import { CollectionSelect } from '@/components/collection-select/CollectionSelect';
import { getDocsByIds } from '@/lib/data/getDocsByIds';
import { pesquisarProdutos } from '@/lib/produtos/pesquisaProduto';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { sugerirPrecosAssistente } from '@/lib/produtos/assistente/precos';
import { lerDoRascunho, valorDoRascunhoIgual } from '@/lib/produtos/assistente/rascunho';
import type { ListaComId } from './PrecoCustoManager';
import type { AlteracaoAplicada } from './ProductAssistant';
import type { ProductAssistantFormBridge } from './productAssistantFormBridge';

interface OperacoesProps {
  acao?: ProdutoAssistenteAcao;
  produtoId: string | null;
  db: Firestore;
  listas: readonly ListaComId[];
  bridge: ProductAssistantFormBridge;
  disabled: boolean;
  abrirCampo: (campo: string) => void;
  alterar: (campo: string, valor: unknown) => void;
  registrar: (alteracoes: AlteracaoAplicada[]) => void;
}

interface KitComponenteEscolhido {
  produtoId: string;
  nome: string;
  quantidade: number;
}

interface PrecoProposto {
  listaId: string;
  valor: number;
  anterior: { valor?: number | null; _delete?: boolean } | undefined;
}

export function AssistenteOperacoes({
  acao,
  produtoId,
  db,
  listas,
  bridge,
  disabled,
  abrirCampo,
  alterar,
  registrar,
}: OperacoesProps) {
  const form = useFormContext();
  const listasAtuais = useRef(listas);
  const indisponivel = useRef(disabled);
  useLayoutEffect(() => {
    listasAtuais.current = listas;
  }, [listas]);
  useLayoutEffect(() => {
    indisponivel.current = disabled;
    return () => {
      indisponivel.current = true;
    };
  }, [disabled]);
  const [busy, setBusy] = useState(false);
  const ocupado = useRef(false);
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [selecaoKit, setSelecaoKit] = useState<{ ref: string; id: string; nome: string } | null>(
    null,
  );
  const [quantidade, setQuantidade] = useState<number | null>(1);
  const [componentes, setComponentes] = useState<KitComponenteEscolhido[]>([]);
  const [variantes, setVariantes] = useState<string[]>([]);
  const [listaIds, setListaIds] = useState<string[]>([]);
  const [previsao, setPrevisao] = useState<PrecoProposto[]>([]);
  const [avisos, setAvisos] = useState<string[]>([]);
  const [sugestaoKit, setSugestaoKit] = useState<number | null>(null);
  const sugestoesKit = acao?.tipo === 'kit' ? acao.componentes : [];
  const termoKit = sugestaoKit === null ? undefined : sugestoesKit[sugestaoKit]?.nome;

  async function executar(acao: () => Promise<void>) {
    if (disabled || ocupado.current) return;
    ocupado.current = true;
    setBusy(true);
    setMensagem(null);
    try {
      await acao();
    } catch (err) {
      if (err instanceof FirebaseError)
        setMensagem('Não foi possível verificar os dados no ERP. Tente novamente.');
      else throw err;
    } finally {
      ocupado.current = false;
      setBusy(false);
    }
  }

  function adicionarComponente() {
    if (!selecaoKit || quantidade === null || !Number.isSafeInteger(quantidade) || quantidade < 1)
      return;
    setComponentes((atuais) => [
      ...atuais.filter(({ produtoId }) => produtoId !== selecaoKit.id),
      { produtoId: selecaoKit.id, nome: selecaoKit.nome, quantidade },
    ]);
    setSelecaoKit(null);
    setSugestaoKit(null);
    setQuantidade(1);
  }

  function localizarVariantes() {
    if (acao?.tipo !== 'variacoes') return;
    const localizadas = new Set(variantes);
    const ambiguas: string[] = [];
    for (const proposta of acao.opcoes) {
      const candidatas = bridge.grupos.flatMap(({ id, data }) =>
        data.nome === proposta.grupo
          ? (data.variacoes ?? [])
              .filter(({ nome }) => nome === proposta.valor)
              .map((opcao) => varianteFakePath(id, opcao.id))
          : [],
      );
      if (candidatas.length === 1 && candidatas[0]) localizadas.add(candidatas[0]);
      else ambiguas.push(`${proposta.grupo}: ${proposta.valor}`);
    }
    setVariantes([...localizadas]);
    setMensagem(
      ambiguas.length
        ? `Confirme no seletor: ${ambiguas.join(', ')}.`
        : 'Confira as opções localizadas antes de aplicar.',
    );
  }

  async function aplicarKit() {
    abrirCampo('componentesKit');
    const staged = await bridge.stageKitComponents(componentes);
    if (!staged) {
      setMensagem('Revise os componentes e os avisos na aba Kit.');
      return;
    }
    registrar([
      {
        marcas: [
          ...staged.componentIds.map((id) => `componentesKit.${id}`),
          ...(staged.promoted ? ['ehKit'] : []),
        ],
        desfazer: staged.undo,
      },
    ]);
    setComponentes([]);
    setMensagem('Componentes aplicados ao rascunho. Confira na aba Kit.');
  }

  function aplicarVariantes() {
    const opcoes = variantes.flatMap((ref) => {
      const opcao = parseFakePath(ref);
      return opcao ? [opcao] : [];
    });
    abrirCampo('variacoesUid');
    const staged = bridge.stageVariations(opcoes);
    if (!staged) {
      setMensagem('Confira as opções disponíveis e os avisos na aba Variações.');
      return;
    }
    registrar([{ marcas: ['variacoesUid'], desfazer: staged.undo }]);
    setVariantes([]);
    setMensagem(
      produtoId
        ? 'Confira as variações no rascunho.'
        : 'Plano de variações pronto. Confira as linhas no editor depois de criar o produto.',
    );
  }

  async function calcular(ids = listaIds) {
    const { alteracoes, avisos } = await sugerirPrecosAssistente({
      listas: () => listasAtuais.current,
      listaIds: ids.length ? ids : undefined,
      lerForm: form.getValues,
      carregarProdutos: (produtos) =>
        getDocsByIds(db, produtoCollection, produtos, {}, { source: 'server' }),
    });
    return {
      avisos,
      novos: alteracoes.map(
        (preco): PrecoProposto => ({
          ...preco,
          anterior: structuredClone(
            lerDoRascunho(form, `precos.${preco.listaId}`),
          ) as PrecoProposto['anterior'],
        }),
      ),
    };
  }

  async function preverPrecos() {
    setPrevisao([]);
    setAvisos([]);
    const { novos, avisos } = await calcular();
    setPrevisao(novos);
    setAvisos(avisos);
    if (!novos.length && !avisos.length) {
      setMensagem('Os preços já correspondem às fórmulas do ERP.');
    }
  }

  async function aplicarPrecos() {
    const { novos, avisos } = await calcular(previsao.map(({ listaId }) => listaId));
    if (indisponivel.current) return;
    setAvisos(avisos);
    if (!valorDoRascunhoIgual(novos, previsao)) {
      setMensagem('O cálculo mudou. Confira os valores atualizados antes de aplicar.');
      setPrevisao(novos);
      return;
    }
    const aplicadas = novos.map(({ listaId, valor, anterior }): AlteracaoAplicada => {
      const campo = `precos.${listaId}`;
      const proposto = { ...anterior, valor };
      alterar(campo, proposto);
      return {
        marcas: [campo],
        desfazer: () => {
          if (!valorDoRascunhoIgual(lerDoRascunho(form, campo), proposto)) return false;
          alterar(campo, anterior);
          return true;
        },
      };
    });
    registrar(aplicadas);
    setPrevisao([]);
    setMensagem('Preços calculados aplicados ao rascunho.');
  }

  const travado = disabled || busy;

  return (
    <Stack>
      {mensagem && <Alert role="status">{mensagem}</Alert>}
      <Accordion
        variant="separated"
        defaultValue={acao?.tipo === 'pesquisa' ? 'kit' : (acao?.tipo ?? 'kit')}
      >
        <Accordion.Item value="kit">
          <Accordion.Control>Montar kit</Accordion.Control>
          <Accordion.Panel>
            <Stack>
              {sugestoesKit.length > 0 && (
                <Stack gap="xs">
                  <Text size="sm">
                    Composição sugerida. Selecionar o produto correspondente confirma o item do ERP.
                  </Text>
                  <Group gap="xs">
                    {sugestoesKit.map(({ nome, quantidade }, indice) => (
                      <Button
                        type="button"
                        key={indice}
                        size="compact-sm"
                        variant="default"
                        disabled={travado}
                        onClick={() => {
                          setSugestaoKit(indice);
                          setSelecaoKit(null);
                          setQuantidade(quantidade);
                        }}
                      >
                        {quantidade !== null ? `${quantidade} × ` : ''}
                        {nome}
                      </Button>
                    ))}
                  </Group>
                </Stack>
              )}
              <CollectionSelect
                key={sugestaoKit ?? 'manual'}
                collection={produtoCollection}
                labelField="nome"
                searchOptions={pesquisarProdutos}
                initialSearch={termoKit}
                fieldName="assistente.componenteKit"
                label="Produto do kit"
                value={selecaoKit?.ref}
                disabled={travado}
                excludeIds={produtoId ? [produtoId] : undefined}
                onChange={(ref, option) => {
                  const id = idFromRefOrNull(ref);
                  setSelecaoKit(
                    id && typeof ref === 'string' ? { ref, id, nome: option?.label ?? id } : null,
                  );
                }}
              />
              <Group align="end">
                <DecimalInput
                  label="Quantidade"
                  value={quantidade}
                  min={1}
                  allowDecimal={false}
                  onChange={setQuantidade}
                  disabled={travado}
                />
                <Button
                  type="button"
                  variant="default"
                  disabled={travado || !selecaoKit}
                  onClick={adicionarComponente}
                >
                  Adicionar componente
                </Button>
              </Group>
              {componentes.map(({ produtoId, nome, quantidade }) => (
                <Group key={produtoId} justify="space-between">
                  <Text size="sm">
                    {quantidade} × {nome}
                  </Text>
                  <Button
                    type="button"
                    size="compact-xs"
                    variant="subtle"
                    disabled={travado}
                    onClick={() =>
                      setComponentes((atuais) =>
                        atuais.filter((item) => item.produtoId !== produtoId),
                      )
                    }
                  >
                    Remover
                  </Button>
                </Group>
              ))}
              <Button
                type="button"
                disabled={!componentes.length || travado}
                onClick={() => void executar(aplicarKit)}
              >
                Aplicar kit ao rascunho
              </Button>
            </Stack>
          </Accordion.Panel>
        </Accordion.Item>
        <Accordion.Item value="variacoes">
          <Accordion.Control>Gerar variações</Accordion.Control>
          <Accordion.Panel>
            <Stack>
              {acao?.tipo === 'variacoes' && (
                <Button
                  type="button"
                  variant="light"
                  disabled={travado}
                  onClick={localizarVariantes}
                >
                  Localizar opções sugeridas no ERP
                </Button>
              )}
              <MultiSelect
                searchable
                label="Opções confirmadas"
                value={variantes}
                onChange={setVariantes}
                disabled={travado}
                data={bridge.grupos.map(({ id, data }) => ({
                  group: data.nome,
                  items: (data.variacoes ?? []).map((variante) => ({
                    value: varianteFakePath(id, variante.id),
                    label: variante.nome,
                  })),
                }))}
              />
              {!produtoId && (
                <Text size="sm" c="dimmed">
                  O ERP gera as linhas no editor depois de criar o produto.
                </Text>
              )}
              <Button
                type="button"
                disabled={!variantes.length || travado}
                onClick={aplicarVariantes}
              >
                {produtoId ? 'Aplicar variações ao rascunho' : 'Preparar plano de variações'}
              </Button>
            </Stack>
          </Accordion.Panel>
        </Accordion.Item>
        <Accordion.Item value="precos">
          <Accordion.Control>Recalcular preços</Accordion.Control>
          <Accordion.Panel>
            <Stack>
              <MultiSelect
                label="Listas de preços"
                placeholder="Todas as listas ativas"
                value={listaIds}
                onChange={(ids) => {
                  setListaIds(ids);
                  setPrevisao([]);
                  setAvisos([]);
                }}
                disabled={travado}
                data={listas
                  .filter(({ data }) => data.ativo)
                  .map(({ id, data }) => ({ value: id, label: data.nome }))}
              />
              <Button
                type="button"
                variant="default"
                disabled={travado}
                onClick={() => void executar(preverPrecos)}
              >
                Calcular pelas fórmulas do ERP
              </Button>
              {avisos.length > 0 && (
                <Alert color="yellow" title="Verificação de preços">
                  <List size="sm">
                    {avisos.map((aviso, index) => (
                      <List.Item key={index}>{aviso}</List.Item>
                    ))}
                  </List>
                </Alert>
              )}
              {previsao.map(({ listaId, valor, anterior }) => (
                <Text size="sm" key={listaId}>
                  {listas.find(({ id }) => id === listaId)?.data.nome ?? listaId}:{' '}
                  {anterior?.valor == null ? 'Em branco' : formatReais(anterior.valor)} →{' '}
                  {formatReais(valor)}
                </Text>
              ))}
              {previsao.length > 0 && (
                <Button
                  type="button"
                  disabled={travado}
                  onClick={() => void executar(aplicarPrecos)}
                >
                  Aplicar preços ao rascunho
                </Button>
              )}
            </Stack>
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    </Stack>
  );
}
