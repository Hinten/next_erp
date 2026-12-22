import { initialCheckoutState, type CheckoutState } from './checkoutReducer';

type Formats = Pick<CheckoutState, 'formatoDanfe' | 'formatoEtiqueta'>;
type Option<T> = { value: T; label: string };

export const DANFE_OPTIONS: Option<Formats['formatoDanfe']>[] = [
  { value: 'simplificadoPdf', label: 'Simplificado PDF' },
  { value: 'simplificadoZpl2', label: 'Simplificado ZPL2' },
  { value: 'retrato', label: 'Retrato PDF' },
  { value: 'paisagem', label: 'Paisagem PDF' },
];

export const ETIQUETA_OPTIONS: Option<Formats['formatoEtiqueta']>[] = [
  { value: 'pdf', label: 'PDF' },
  { value: 'zpl2', label: 'ZPL2' },
];

function key(uid: string, field: keyof Formats) {
  return `delfrance:checkout:${uid}:${field}`;
}

export function readPrintFormats(uid: string | null): Formats {
  function read<K extends keyof Formats>(field: K, options: Option<Formats[K]>[]): Formats[K] {
    if (uid !== null && typeof window !== 'undefined') {
      try {
        const stored = window.localStorage.getItem(key(uid, field));
        const match = options.find(({ value }) => value === stored);
        if (match) return match.value;
      } catch (err) {
        if (!(err instanceof DOMException)) throw err;
      }
    }
    return initialCheckoutState[field];
  }

  return {
    formatoDanfe: read('formatoDanfe', DANFE_OPTIONS),
    formatoEtiqueta: read('formatoEtiqueta', ETIQUETA_OPTIONS),
  };
}

export function savePrintFormat<K extends keyof Formats>(
  uid: string | null,
  field: K,
  value: Formats[K],
) {
  if (uid === null || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key(uid, field), value);
  } catch (err) {
    // Disabled storage or a full quota must leave the in-memory choice usable.
    if (!(err instanceof DOMException)) throw err;
  }
}
