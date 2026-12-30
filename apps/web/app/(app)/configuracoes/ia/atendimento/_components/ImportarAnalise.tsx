'use client';

import { useRef, useState } from 'react';
import { Button, FileButton, List, Modal, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
  analiseDeChatsSchema,
  lacunasDaPolitica,
  lacunasDoPrompt,
  rascunhoDaAnalise,
  ROTULO_INTENCAO_DE_CHAT,
  type AnaliseDeChats,
  type PoliticaAtendimentoIa,
  type PromptAtendimentoIa,
  type SecaoDeChat,
} from '@delfrance/schemas';
import type { AbaProps } from './campos';

/** What a person needs to know and the draft cannot hold. */
const PARA_LER: [titulo: string, ler: (a: AnaliseDeChats) => SecaoDeChat][] = [
  ['Perguntas mais comuns', (a) => a.perguntas],
  ['O que faz o cliente desistir', (a) => a.objecoes],
  ['Motivos de troca ou devolução', (a) => a.motivosDevolucao],
  ['Quando a conversa foi para outra pessoa', (a) => a.motivosTransferencia],
];

/** The analysis, or null when the file is something else. */
function lerAnalise(texto: string): AnaliseDeChats | null {
  try {
    const lida = analiseDeChatsSchema.safeParse(JSON.parse(texto));
    return lida.success ? lida.data : null;
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

/** Turns the `analise.json` of the old-chats tool into a draft. Nothing is saved here. */
export function ImportarAnalise({
  atual,
  podeEditar,
  importar,
}: {
  atual: { prompt: PromptAtendimentoIa; politicas: PoliticaAtendimentoIa[] };
  podeEditar: boolean;
  importar: AbaProps['mudar'];
}) {
  const [analise, setAnalise] = useState<AnaliseDeChats | null>(null);

  const limparArquivo = useRef<() => void>(null);

  const abrir = async (arquivo: File | null) => {
    if (arquivo === null) return;
    // Otherwise the browser says nothing when the same file is chosen again.
    limparArquivo.current?.();
    const lida = lerAnalise(await arquivo.text());
    if (lida === null)
      notifications.show({
        color: 'red',
        title: 'Este arquivo não é uma análise',
        message: 'Escolha o arquivo analise.json que a ferramenta de análise gerou.',
      });
    else setAnalise(lida);
  };

  const rascunho =
    analise && rascunhoDaAnalise(analise, atual, () => globalThis.crypto.randomUUID());
  const lacunas = rascunho
    ? [
        ...new Set([
          ...lacunasDoPrompt(rascunho.prompt),
          ...rascunho.politicas.flatMap(lacunasDaPolitica),
        ]),
      ]
    : [];

  const trocadas = rascunho
    ? [
        rascunho.prompt.atendimento !== atual.prompt.atendimento && '"Como atender"',
        rascunho.prompt.exemplos !== atual.prompt.exemplos && '"Exemplos de resposta"',
      ].filter((c) => c !== false)
    : [];
  const fora = rascunho
    ? [
        ...rascunho.roteirosFora.map((i) => ROTULO_INTENCAO_DE_CHAT[i]),
        ...(rascunho.exemplosFora > 0 ? [`${rascunho.exemplosFora} exemplos`] : []),
        ...(rascunho.politicasFora > 0 ? [`${rascunho.politicasFora} políticas`] : []),
      ]
    : [];

  return (
    <>
      <FileButton
        resetRef={limparArquivo}
        accept="application/json,.json"
        onChange={(f) => void abrir(f)}
      >
        {(props) => (
          <Button {...props} variant="default" disabled={!podeEditar}>
            Importar análise
          </Button>
        )}
      </FileButton>
      <Modal
        opened={analise !== null}
        onClose={() => setAnalise(null)}
        title="Importar análise dos chats antigos"
        size="lg"
      >
        {analise && rascunho && (
          <Stack>
            <Text size="sm">
              Análise de {analise.sessoes.toLocaleString('pt-BR')} atendimentos, feita em{' '}
              {new Date(analise.geradoEm).toLocaleDateString('pt-BR')}.
            </Text>
            <List size="sm" spacing={4}>
              <List.Item>
                {trocadas.length === 0
                  ? 'As instruções ficam como estão.'
                  : `O texto da análise entra no lugar de ${trocadas.join(' e ')}. As outras caixas ficam como estão.`}
              </List.Item>
              <List.Item>
                {analise.politicas.falhou
                  ? 'A análise das políticas falhou.'
                  : rascunho.politicasNovas === 0
                    ? 'Nenhuma política nova.'
                    : `Políticas novas: ${rascunho.politicasNovas}, desativadas até você conferir.`}
              </List.Item>
              {fora.length > 0 && (
                <List.Item>
                  Não couberam: {fora.join(', ')}. Tudo está no arquivo analise.md.
                </List.Item>
              )}
              {analise.playbooksQueFalharam.length > 0 && (
                <List.Item>
                  A análise falhou em:{' '}
                  {analise.playbooksQueFalharam.map((i) => ROTULO_INTENCAO_DE_CHAT[i]).join(', ')}.
                </List.Item>
              )}
              {lacunas.length > 0 && (
                <List.Item>
                  Preços, prazos e nomes antigos foram apagados. Você precisará preencher:{' '}
                  {lacunas.join(', ')}.
                </List.Item>
              )}
            </List>
            {PARA_LER.map(([titulo, ler]) => {
              const { grupos, falhou } = ler(analise);
              return (
                <Stack key={titulo} gap={4}>
                  <Text fw={600} size="sm">
                    {titulo}
                  </Text>
                  {grupos.length === 0 ? (
                    <Text size="sm" c="dimmed">
                      {falhou ? 'A análise desta parte falhou.' : 'Nada com clientes suficientes.'}
                    </Text>
                  ) : (
                    <List size="sm">
                      {grupos.map((g, i) => (
                        <List.Item key={i}>
                          {g.nome} ({g.pessoas} clientes)
                        </List.Item>
                      ))}
                    </List>
                  )}
                </Stack>
              );
            })}
            <Button
              onClick={() => {
                importar({ rascunho: rascunho.prompt, politicas: rascunho.politicas });
                setAnalise(null);
                notifications.show({
                  color: 'green',
                  message: 'Rascunho criado. Confira os textos e clique em Salvar.',
                });
              }}
            >
              Criar rascunho
            </Button>
          </Stack>
        )}
      </Modal>
    </>
  );
}
