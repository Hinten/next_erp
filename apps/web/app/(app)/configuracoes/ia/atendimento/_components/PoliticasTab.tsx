'use client';

import { Button, Card, Group, Stack, Switch, Text, Textarea, TextInput } from '@mantine/core';
import {
  lacunasDaPolitica,
  lacunasDoTexto,
  MAX_POLITICAS_IA,
  TEMAS_DE_POLITICA_IA,
  type PoliticaAtendimentoIa,
} from '@delfrance/schemas';
import type { AbaProps } from './campos';

export function PoliticasTab({ form, mudar, podeEditar }: AbaProps) {
  const { politicas } = form;
  const adicionar = (titulo: string) =>
    mudar({
      politicas: [...politicas, { id: crypto.randomUUID(), titulo, texto: '', ativa: false }],
    });
  const alterar = (id: string, patch: Partial<PoliticaAtendimentoIa>) =>
    mudar({ politicas: politicas.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  const podeAdicionar = podeEditar && politicas.length < MAX_POLITICAS_IA;

  return (
    <Stack>
      <Text size="sm" c="dimmed">
        A IA só explica as regras da loja sobre troca, entrega, pagamento e garantia com base nestes
        textos. Sem um texto ativo sobre o assunto, ela chama uma pessoa. A situação de um pedido
        ela consulta no próprio pedido.
      </Text>
      {politicas.map((p) => {
        const semLacunas = lacunasDaPolitica(p).length === 0;
        const preencher = (texto: string) =>
          lacunasDoTexto(texto).length > 0 &&
          `Preencha ${lacunasDoTexto(texto).join(', ')} para ativar.`;
        return (
          <Card key={p.id} withBorder>
            <Stack gap="xs">
              <Group align="flex-end">
                <TextInput
                  label="Assunto"
                  value={p.titulo}
                  onChange={(e) => alterar(p.id, { titulo: e.currentTarget.value })}
                  maxLength={120}
                  error={p.titulo.trim() === '' ? 'Escreva o assunto' : preencher(p.titulo)}
                  disabled={!podeEditar}
                  flex={1}
                />
                <Button
                  variant="subtle"
                  color="red"
                  disabled={!podeEditar}
                  onClick={() => mudar({ politicas: politicas.filter((o) => o.id !== p.id) })}
                >
                  Remover
                </Button>
              </Group>
              <Textarea
                label="Texto"
                description="Escreva como a IA deve explicar ao cliente."
                value={p.texto}
                onChange={(e) => alterar(p.id, { texto: e.currentTarget.value })}
                maxLength={4_000}
                autosize
                minRows={3}
                maxRows={12}
                error={preencher(p.texto)}
                disabled={!podeEditar}
              />
              <Switch
                label="Ativa"
                description={
                  p.ativa && p.texto.trim() === '' ? 'Sem texto, a IA não usa esta política.' : null
                }
                checked={p.ativa}
                onChange={(e) => alterar(p.id, { ativa: e.currentTarget.checked })}
                disabled={!podeEditar || (!p.ativa && !semLacunas)}
              />
            </Stack>
          </Card>
        );
      })}
      <Group gap="xs">
        {TEMAS_DE_POLITICA_IA.filter((t) => !politicas.some((p) => p.titulo === t)).map((t) => (
          <Button
            key={t}
            size="xs"
            variant="light"
            disabled={!podeAdicionar}
            onClick={() => adicionar(t)}
          >
            {t}
          </Button>
        ))}
        <Button size="xs" variant="default" disabled={!podeAdicionar} onClick={() => adicionar('')}>
          Outro assunto
        </Button>
      </Group>
    </Stack>
  );
}
