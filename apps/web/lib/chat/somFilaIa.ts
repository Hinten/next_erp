import { useSyncExternalStore } from 'react';

/** The sound of the AI queue: a preference of this browser, on until somebody mutes it. */
const CHAVE = 'delfrance:chat:somFilaIa';
const MUDOU = 'delfrance:somFilaIa';

export function somLigado(): boolean {
  try {
    return window.localStorage.getItem(CHAVE) !== 'nao';
  } catch (err) {
    if (!(err instanceof DOMException)) throw err;
    return true;
  }
}

export function ligarSom(ligado: boolean): void {
  try {
    window.localStorage.setItem(CHAVE, ligado ? 'sim' : 'nao');
  } catch (err) {
    if (!(err instanceof DOMException)) throw err;
  }
  window.dispatchEvent(new Event(MUDOU));
}

function assinar(avisar: () => void) {
  // `storage` comes from the other tabs, and the event from this one.
  window.addEventListener('storage', avisar);
  window.addEventListener(MUDOU, avisar);
  return () => {
    window.removeEventListener('storage', avisar);
    window.removeEventListener(MUDOU, avisar);
  };
}

export const useSomLigado = () => useSyncExternalStore(assinar, somLigado, () => true);

let contexto: AudioContext | null = null;
let esperando = false;
/** Past this the alert is old news. */
const ATRASO_MAXIMO_MS = 2_000;

/**
 * Two short notes. A browser stays silent until the person clicks somewhere on the page;
 * the message on the screen does not depend on it.
 */
export async function tocarSomFilaIa(): Promise<void> {
  if (typeof AudioContext === 'undefined') return;
  contexto ??= new AudioContext();
  const ctx = contexto;
  if (ctx.state !== 'running') {
    // This one settles only when somebody clicks on the page, maybe hours later. Without
    // these two, everything that rang meanwhile would play then, all at once.
    if (esperando) return;
    esperando = true;
    const pedido = Date.now();
    try {
      await ctx.resume();
    } catch (err) {
      if (err instanceof DOMException) return;
      throw err;
    } finally {
      esperando = false;
    }
    if (Date.now() - pedido > ATRASO_MAXIMO_MS) return;
  }
  [660, 880].forEach((frequencia, i) => {
    const inicio = ctx.currentTime + i * 0.18;
    const nota = ctx.createOscillator();
    const volume = ctx.createGain();
    nota.frequency.value = frequencia;
    volume.gain.setValueAtTime(0.0001, inicio);
    volume.gain.exponentialRampToValueAtTime(0.2, inicio + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, inicio + 0.16);
    nota.connect(volume).connect(ctx.destination);
    nota.start(inicio);
    nota.stop(inicio + 0.17);
  });
}
