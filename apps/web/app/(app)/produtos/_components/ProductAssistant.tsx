'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Drawer,
  FileInput,
  Group,
  List,
  Paper,
  Stack,
  Tabs,
  Text,
  Textarea,
} from '@mantine/core';
import { IconSparkles } from '@tabler/icons-react';
import { FirebaseError } from 'firebase/app';
import { getDocFromServer, type Firestore } from 'firebase/firestore';
import { useFormContext, useFormState } from 'react-hook-form';
import { useObjectViewSections } from '@delfrance/ui';
import {
  idFromRefOrNull,
  produtoAssistenteRequestSchema,
  PRODUTO_ASSISTENTE_MAX_FOTOS,
  PRODUTO_ASSISTENTE_MAX_FOTO_BYTES,
  type ProdutoAssistenteAcao,
  type ProdutoAssistenteRequest,
  type ProdutoAssistenteResponse,
} from '@delfrance/schemas';
import { useAuth } from '@/lib/auth';
import { categoriaCollection } from '@/lib/data/categoriaCollection';
import { AdminClientHttpError, AdminClientNetworkError } from '@/lib/firebase/callable';
import { sugerirCadastroProduto } from '@/lib/produtos/assistente/client';
import {
  CAMPOS_ASSISTENTE,
  gravarNoRascunho,
  mudancaDaSugestao,
  projetarCadastro,
  validarRascunho,
  valorDoRascunhoIgual,
  type MudancaRascunho,
} from '@/lib/produtos/assistente/rascunho';
import { AssistenteConfirmacoes } from './AssistenteConfirmacoes';
import { medidaCalculadaPeloKit } from './medidaDoKitNoAssistente';
import { AssistenteOperacoes } from './AssistenteOperacoes';
import { AssistentePesquisa } from './AssistentePesquisa';
import type { ListaComId } from './PrecoCustoManager';
import type { ProductAssistantFormBridge } from './productAssistantFormBridge';

interface ProductAssistantProps {
  produtoId: string | null;
  db: Firestore;
  canWrite: boolean;
  listas: readonly ListaComId[];
  bridge: ProductAssistantFormBridge;
  onMarksChange: (marks: ReadonlySet<string>) => void;
}

type Sugestao = ProdutoAssistenteResponse['sugestoes'][number];
interface Proposta extends MudancaRascunho {
  motivo: string;
  evidencias: Sugestao['evidencias'];
}

const ROTULOS_ACAO: Record<ProdutoAssistenteAcao['tipo'], string> = {
  kit: 'Conferir composição sugerida',
  variacoes: 'Conferir variações sugeridas',
  precos: 'Calcular preços pelas fórmulas',
  pesquisa: 'Pesquisar referências',
};

export interface AlteracaoAplicada {
  marcas: readonly string[];
  desfazer: () => boolean;
}

interface Aplicacao {
  alteracoes: AlteracaoAplicada[];
  marcasAnteriores: ReadonlySet<string>;
}

export function ProductAssistant(props: ProductAssistantProps) {
  if (!props.canWrite) return null;
  return <ProductAssistantDrawer key={props.bridge.resetRevision} {...props} />;
}

function ProductAssistantDrawer({
  produtoId,
  db,
  listas,
  bridge,
  onMarksChange,
}: ProductAssistantProps) {
  const form = useFormContext();
  const { isSubmitting } = useFormState({ control: form.control });
  const sections = useObjectViewSections();
  const { user } = useAuth();
  const [opened, setOpened] = useState(false);
  const [pedido, setPedido] = useState('');
  const [fotos, setFotos] = useState<File[]>([]);
  const [confirmados, setConfirmados] = useState<ProdutoAssistenteRequest['confirmados']>({});
  const [resposta, setResposta] = useState('');
  const [pendencias, setPendencias] = useState<string[]>([]);
  const [validacao, setValidacao] = useState<string[]>([]);
  const [acoes, setAcoes] = useState<ProdutoAssistenteAcao[]>([]);
  const [aba, setAba] = useState<string | null>('revisao');
  const [acaoSelecionada, setAcaoSelecionada] = useState<{
    acao: ProdutoAssistenteAcao;
    versao: number;
  }>();
  const [propostas, setPropostas] = useState<Proposta[]>([]);
  const [selecionadas, setSelecionadas] = useState<Set<string>>(new Set());
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [historico, setHistorico] = useState<Aplicacao[]>([]);
  const marcas = useRef<Set<string>>(new Set());
  const req = useRef<AbortController | null>(null);
  const acaoEmCurso = useRef(false);
  const ativo = useRef(true);
  const salvando = useRef(isSubmitting);

  useLayoutEffect(() => {
    salvando.current = isSubmitting;
  }, [isSubmitting]);

  useEffect(() => {
    ativo.current = true;
    return () => {
      ativo.current = false;
      req.current?.abort();
    };
  }, []);

  function abrirCampo(campo: string) {
    const raiz = campo.split('.')[0];
    if (!raiz) return;
    const section = sections?.sectionOfField(raiz);
    if (section) sections?.goToSection(section);
  }

  function alterar(campo: string, valor: unknown) {
    abrirCampo(campo);
    gravarNoRascunho(form, campo, valor);
  }

  function registrar(alteracoes: AlteracaoAplicada[]) {
    if (!alteracoes.length || !ativo.current) return;
    const marcasAnteriores = marcas.current;
    const next = new Set(marcas.current);
    for (const alteracao of alteracoes) for (const marca of alteracao.marcas) next.add(marca);
    marcas.current = next;
    onMarksChange(next);
    setHistorico((aplicacoes) => [...aplicacoes, { alteracoes, marcasAnteriores }]);
  }

  function desfazer() {
    const ultima = historico.at(-1);
    if (!ultima) return;
    const next = new Set(marcas.current);
    let conflito = false;
    for (const alteracao of [...ultima.alteracoes].reverse()) {
      if (!alteracao.desfazer()) {
        conflito = true;
        continue;
      }
      for (const marca of alteracao.marcas) {
        if (!ultima.marcasAnteriores.has(marca)) next.delete(marca);
      }
    }
    marcas.current = next;
    onMarksChange(next);
    setHistorico((aplicacoes) => aplicacoes.slice(0, -1));
    setErro(conflito ? 'Mantivemos os campos que foram editados depois da IA.' : null);
  }

  async function analisar() {
    if (!user || acaoEmCurso.current || !pedido.trim()) return;
    acaoEmCurso.current = true;
    const controller = new AbortController();
    req.current = controller;
    setOcupado(true);
    setErro(null);
    setPropostas([]);
    setResposta('');
    setPendencias([]);
    setValidacao([]);
    setAcoes([]);
    try {
      if (!(await bridge.ensureDescriptionReady())) {
        setErro('Aguarde o carregamento da descrição e tente novamente.');
        return;
      }
      if (controller.signal.aborted) return;
      setValidacao(validarRascunho(form.getValues(), produtoId));
      const base = new Map(
        Object.values(CAMPOS_ASSISTENTE).map(({ campo }) => [
          campo,
          form.getValues(campo) as unknown,
        ]),
      );
      const parsed = produtoAssistenteRequestSchema.safeParse({
        pedido,
        cadastro: projetarCadastro(form),
        confirmados,
        fotos: await Promise.all(fotos.map(lerFoto)),
      });
      if (!parsed.success) {
        setErro('Confira os dados confirmados e o formato e tamanho dos anexos.');
        return;
      }
      // A callable cannot be aborted: a cancelled review still runs to the end on
      // the server, and its late answer is dropped here.
      const resultado = await sugerirCadastroProduto(parsed.data);
      if (controller.signal.aborted) return;
      const propostas = resultado.sugestoes.flatMap((sugestao) => {
        const mudanca = mudancaDaSugestao(sugestao, base);
        if (valorDoRascunhoIgual(mudanca.anterior, mudanca.proposto)) return [];
        return [{ ...mudanca, motivo: sugestao.motivo, evidencias: sugestao.evidencias }];
      });
      setResposta(resultado.resposta);
      setPendencias(resultado.pendencias);
      setAcoes(resultado.acoes);
      setPropostas(propostas);
      setSelecionadas(
        new Set(
          propostas
            .filter(({ anterior }) => anterior == null || anterior === '')
            .map(({ campo }) => campo),
        ),
      );
    } catch (err) {
      if (controller.signal.aborted) return;
      if (
        err instanceof AdminClientHttpError ||
        err instanceof AdminClientNetworkError ||
        err instanceof FirebaseError ||
        err instanceof DOMException
      )
        setErro(err.message);
      else throw err;
    } finally {
      acaoEmCurso.current = false;
      req.current = null;
      if (!controller.signal.aborted) setOcupado(false);
    }
  }

  async function aplicar() {
    if (acaoEmCurso.current || salvando.current) return;
    acaoEmCurso.current = true;
    setOcupado(true);
    setErro(null);
    const aplicadas: AlteracaoAplicada[] = [];
    const concluidas = new Set<string>();
    const conflitos: string[] = [];
    try {
      for (const proposta of propostas) {
        if (!selecionadas.has(proposta.campo)) continue;
        if (proposta.campo === 'categoriaProdutoOuterRef') {
          const id = idFromRefOrNull(proposta.proposto);
          const categoria = id
            ? await getDocFromServer(categoriaCollection.docRef(db, {}, id))
            : null;
          if (!ativo.current || salvando.current) return;
          if (!categoria?.exists()) {
            conflitos.push('a categoria selecionada não está disponível');
            continue;
          }
        }
        if (!valorDoRascunhoIgual(form.getValues(proposta.campo), proposta.anterior)) {
          conflitos.push(proposta.rotulo);
          continue;
        }
        if (
          medidaCalculadaPeloKit(proposta.campo, {
            ehKit: form.getValues('ehKit'),
            componentesKit: form.getValues('componentesKit'),
            paiId: form.getValues('paiId'),
          })
        ) {
          conflitos.push(`${proposta.rotulo} é calculado pelos componentes do kit`);
          continue;
        }
        alterar(proposta.campo, proposta.proposto);
        concluidas.add(proposta.campo);
        aplicadas.push({
          marcas: [proposta.campo],
          desfazer: () => {
            if (!valorDoRascunhoIgual(form.getValues(proposta.campo), proposta.proposto))
              return false;
            alterar(proposta.campo, proposta.anterior);
            return true;
          },
        });
      }
      if (conflitos.length) setErro(`Atualize a proposta para revisar: ${conflitos.join(', ')}.`);
    } catch (err) {
      if (err instanceof FirebaseError)
        setErro('Não foi possível verificar a categoria no catálogo.');
      else throw err;
    } finally {
      acaoEmCurso.current = false;
      if (ativo.current) {
        registrar(aplicadas);
        setPropostas((atuais) => atuais.filter(({ campo }) => !concluidas.has(campo)));
        setSelecionadas(new Set());
        setOcupado(false);
      }
    }
  }

  return (
    <>
      <Button
        type="button"
        leftSection={<IconSparkles size={17} />}
        variant="light"
        disabled={isSubmitting}
        onClick={() => setOpened(true)}
      >
        Assistente de cadastro
      </Button>
      <Drawer
        opened={opened}
        onClose={() => setOpened(false)}
        position="right"
        size="lg"
        title="Assistente de cadastro"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <Stack>
          <Group justify="space-between">
            <Badge variant="light">Rascunho do produto</Badge>
            {historico.length > 0 && (
              <Button
                type="button"
                variant="subtle"
                size="compact-sm"
                disabled={ocupado || isSubmitting}
                onClick={desfazer}
              >
                Desfazer última aplicação
              </Button>
            )}
          </Group>
          {erro && (
            <Alert color="orange" role="alert">
              {erro}
            </Alert>
          )}
          <Tabs value={aba} onChange={setAba} keepMounted>
            <Tabs.List>
              <Tabs.Tab value="revisao">Revisão</Tabs.Tab>
              <Tabs.Tab value="operacoes">Kits, variações e preços</Tabs.Tab>
              <Tabs.Tab value="pesquisa">Inspiração</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel value="revisao" pt="md">
              <Stack>
                <Textarea
                  label="O que você quer fazer?"
                  placeholder="Ex.: revise os dados, melhore a descrição e indique o que falta."
                  value={pedido}
                  onChange={(event) => setPedido(event.currentTarget.value)}
                  maxLength={2000}
                  minRows={3}
                  autosize
                />
                <Group gap="xs">
                  {['Revisar cadastro', 'Melhorar descrição', 'Analisar fotos'].map((texto) => (
                    <Button
                      key={texto}
                      type="button"
                      size="compact-xs"
                      variant="default"
                      onClick={() => setPedido(texto)}
                    >
                      {texto}
                    </Button>
                  ))}
                </Group>
                <FileInput
                  multiple
                  label="Fotos para análise"
                  description="JPEG, PNG ou WebP. Até 3 fotos de 2 MB cada."
                  accept="image/jpeg,image/png,image/webp"
                  value={fotos}
                  onChange={(files) => {
                    const validas =
                      files.length <= PRODUTO_ASSISTENTE_MAX_FOTOS &&
                      files.every(
                        (file) =>
                          file.size > 0 &&
                          file.size <= PRODUTO_ASSISTENTE_MAX_FOTO_BYTES &&
                          ['image/jpeg', 'image/png', 'image/webp'].includes(file.type),
                      );
                    if (validas) setFotos(files);
                    setErro(
                      validas
                        ? null
                        : 'Selecione até 3 imagens JPEG, PNG ou WebP de até 2 MB cada.',
                    );
                  }}
                  clearable
                />
                <AssistenteConfirmacoes valores={confirmados ?? {}} onChange={setConfirmados} />
                <Button
                  type="button"
                  loading={ocupado}
                  disabled={!pedido.trim() || isSubmitting}
                  onClick={() => void analisar()}
                >
                  Pedir revisão
                </Button>
                {resposta && (
                  <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
                    {resposta}
                  </Text>
                )}
                {validacao.length > 0 && (
                  <Alert title="Validação do ERP" color="yellow">
                    <List size="sm">
                      {validacao.map((item, indice) => (
                        <List.Item key={indice}>{item}</List.Item>
                      ))}
                    </List>
                  </Alert>
                )}
                {pendencias.length > 0 && (
                  <Alert title="Pontos para conferir" color="yellow">
                    <List size="sm">
                      {pendencias.map((item, indice) => (
                        <List.Item key={indice}>{item}</List.Item>
                      ))}
                    </List>
                  </Alert>
                )}
                {acoes.length > 0 && (
                  <Group gap="xs">
                    {acoes.map((acao, indice) => (
                      <Button
                        key={indice}
                        type="button"
                        size="compact-sm"
                        variant="light"
                        onClick={() => {
                          setAcaoSelecionada((atual) => ({
                            acao,
                            versao: (atual?.versao ?? 0) + 1,
                          }));
                          setAba(acao.tipo === 'pesquisa' ? 'pesquisa' : 'operacoes');
                        }}
                      >
                        {ROTULOS_ACAO[acao.tipo]}
                      </Button>
                    ))}
                  </Group>
                )}
                {propostas.map((proposta) => (
                  <Paper key={proposta.campo} withBorder p="sm">
                    <Stack gap={6}>
                      <Checkbox
                        label={proposta.rotulo}
                        checked={selecionadas.has(proposta.campo)}
                        onChange={(e) => {
                          const checked = e.currentTarget.checked;
                          setSelecionadas((atual) => {
                            const next = new Set(atual);
                            if (checked) next.add(proposta.campo);
                            else next.delete(proposta.campo);
                            return next;
                          });
                        }}
                      />
                      <Text size="xs" c="dimmed">
                        Atual: {mostrarValor(proposta.anterior)}
                      </Text>
                      <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
                        Proposta: {mostrarValor(proposta.proposto)}
                      </Text>
                      <Text size="xs">{proposta.motivo}</Text>
                      {proposta.evidencias.map((e, indice) => (
                        <Text size="xs" c="dimmed" key={indice}>
                          {e.fonte}: {e.trecho}
                        </Text>
                      ))}
                    </Stack>
                  </Paper>
                ))}
                {propostas.length > 0 && (
                  <Button
                    type="button"
                    disabled={!selecionadas.size || isSubmitting}
                    loading={ocupado}
                    onClick={() => void aplicar()}
                  >
                    Aplicar ao rascunho
                  </Button>
                )}
              </Stack>
            </Tabs.Panel>
            <Tabs.Panel value="operacoes" pt="md">
              <AssistenteOperacoes
                key={acaoSelecionada?.versao}
                acao={acaoSelecionada?.acao}
                produtoId={produtoId}
                db={db}
                listas={listas}
                bridge={bridge}
                disabled={isSubmitting || ocupado}
                abrirCampo={abrirCampo}
                alterar={alterar}
                registrar={registrar}
              />
            </Tabs.Panel>
            <Tabs.Panel value="pesquisa" pt="md">
              <AssistentePesquisa produtoId={produtoId} />
            </Tabs.Panel>
          </Tabs>
        </Stack>
      </Drawer>
    </>
  );
}

function mostrarValor(valor: unknown): string {
  if (valor == null || valor === '') return 'Em branco';
  if (Array.isArray(valor)) return valor.join(', ');
  if (typeof valor === 'string' || typeof valor === 'number') return String(valor);
  return 'Valor cadastrado';
}

function lerFoto(file: File): Promise<{ mimeType: string; base64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new DOMException('Não foi possível ler a foto.'));
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new DOMException('Não foi possível ler a foto.'));
        return;
      }
      resolve({ mimeType: file.type, base64: reader.result.slice(reader.result.indexOf(',') + 1) });
    };
    reader.readAsDataURL(file);
  });
}
