import type { Firestore } from 'firebase-admin/firestore';

export type Doc = Record<string, unknown>;

/** For tests only. Enough of Firestore for these tools: one transaction at a time, no OCC. */
export function banco(docs: Record<string, Doc>) {
  const opcoes: unknown[] = [];
  const snap = (path: string) => ({
    id: path.slice(path.lastIndexOf('/') + 1),
    exists: path in docs,
    data: () => docs[path],
    ref: ref(path),
  });
  function ref(path: string) {
    const partes = path.split('/');
    return {
      path,
      id: partes.at(-1),
      parent: {
        parent: partes.length > 2 ? { id: partes.at(-3), parent: { path: partes[0] } } : null,
      },
    };
  }
  type Filtro = (d: Doc) => boolean;
  type Ordem = [campo: string, sentido: number];
  function consulta(
    aceita: (path: string) => boolean,
    filtros: Filtro[] = [],
    max = Infinity,
    ordem?: Ordem,
  ) {
    return {
      where(campo: string, op: string, valor: unknown) {
        const f: Filtro = (d) => {
          const v = d[campo];
          if (op === 'array-contains-any')
            return Array.isArray(v) && v.some((x) => (valor as unknown[]).includes(x));
          if (op === '==') return v === valor;
          if (op === 'in') return (valor as unknown[]).includes(v);
          if (typeof v !== 'string') return false;
          return op === '>=' ? v >= String(valor) : v <= String(valor);
        };
        return consulta(aceita, [...filtros, f], max, ordem);
      },
      orderBy: (campo: string, sentido?: string) =>
        consulta(aceita, filtros, max, [campo, sentido === 'desc' ? -1 : 1]),
      limit: (n: number) => consulta(aceita, filtros, n, ordem),
      ler() {
        const achados = Object.keys(docs)
          .filter((p) => aceita(p) && filtros.every((f) => f(docs[p]!)))
          .sort((a, b) => {
            if (!ordem) return 0;
            const [x, y] = [docs[a]![ordem[0]], docs[b]![ordem[0]]] as [string, string];
            return ordem[1] * (x < y ? -1 : x > y ? 1 : 0);
          })
          .slice(0, max)
          .map(snap);
        return { docs: achados, size: achados.length };
      },
    };
  }
  const tx = {
    get: async (alvo: { path?: string; ler?: () => unknown }) =>
      alvo.ler ? alvo.ler() : snap(alvo.path!),
    update: (alvo: { path: string }, dados: Doc) => {
      docs[alvo.path] = { ...docs[alvo.path], ...dados };
    },
    getAll: async (...refs: { path: string }[]) => refs.map((r) => snap(r.path)),
  };
  const db = {
    doc: ref,
    // The last one may be the read options.
    getAll: async (...refs: { path?: string }[]) =>
      refs.flatMap(({ path }) => (path === undefined ? [] : [snap(path)])),
    collection: (caminho: string) => ({
      ...consulta((p) => p.slice(0, p.lastIndexOf('/')) === caminho),
      doc: (id: string) => ref(`${caminho}/${id}`),
    }),
    collectionGroup: (nome: string) => consulta((p) => p.split('/').at(-2) === nome),
    runTransaction: (fn: (t: typeof tx) => unknown, o: unknown) => {
      opcoes.push(o);
      return fn(tx);
    },
  };
  return { db: db as unknown as Firestore, opcoes };
}
