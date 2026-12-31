'use client';

import { ActionIcon, Tooltip } from '@mantine/core';
import { IconVolume, IconVolumeOff } from '@tabler/icons-react';
import { ligarSom, tocarSomFilaIa, useSomLigado } from '@/lib/chat/somFilaIa';

/** Turns the sound of the AI queue on or off in this browser. */
export function BotaoSomFilaIa() {
  const ligado = useSomLigado();
  const rotulo = ligado ? 'Desligar o som da fila da IA' : 'Ligar o som da fila da IA';
  return (
    <Tooltip label={rotulo} withArrow>
      <ActionIcon
        variant="subtle"
        color="gray"
        aria-label={rotulo}
        onClick={() => {
          ligarSom(!ligado);
          // Turning it on plays it once, so the person knows what to listen for.
          if (!ligado) void tocarSomFilaIa();
        }}
      >
        {ligado ? <IconVolume size={18} /> : <IconVolumeOff size={18} />}
      </ActionIcon>
    </Tooltip>
  );
}
