import { describe, expect, it } from 'vitest';
import {
  FASE_FOTOS_LI,
  alvosDaFaseLi,
  candidatasDeFotosLi,
  conferenciaDasFotosLi,
  contagemFotosLi,
  decidirFotosLi,
  faseDeApagarSegueLi,
  faseFotosLiSchema,
  fecharFaseLi,
  naoAdiantaPostarLi,
  nossasNaLojaLi,
  ofertaDeFotosLi,
  origemDasCandidatasLi,
  proximaFotoLi,
  recusadasDaListaLi,
  registroFotosLiSchema,
  resolverEmEnvioLi,
  resultadoDasRecusadasLi,
  semFotoApagadaLi,
  temFotoNossaNaLojaLi,
  type CandidataFotoLi,
  type DecisaoFotosLi,
  type FotoNaLojaLi,
  type ImagemDoDetalheLi,
  type OfertaDeFotosLi,
  type RegistroFotosLi,
} from './fotosLojaIntegrada';
import { varianteFakePath } from './produto/pureLogic/variacoes';

const HORA = 60 * 60 * 1000;
const AGORA = 1_700_000_000_000;
const numeros = (n: number, de = 0) => Array.from({ length: n }, (_, i) => de + i);

/* -------------------------------------------------------------------------- */

describe('candidatasDeFotosLi', () => {
  const foto = (id: string, variantePath: string | null = null) => ({
    arquivoOuterRef: `arquivos/${id}`,
    arquivoJpegOuterRef: `arquivos/${id}_jpeg`,
    variantePath,
  });
  const fotos = (n: number) => numeros(n).map((i) => foto(`pai-${i}`));
  const candidatas = (e: Partial<Parameters<typeof candidatasDeFotosLi>[0]>) =>
    candidatasDeFotosLi({ filhos: [], fotosDoPai: null, fotosDaTabela: null, ...e });
  const ids = (lista: readonly CandidataFotoLi[]) => lista.map((c) => c.arquivoId);
  const filho = (lista: unknown, variacoesUid: unknown = null) => ({ fotos: lista, variacoesUid });
  const ILEGIVEL = { arquivoId: null, jpegId: null, tabela: false };

  it('the first photo of each child, in order, then the parent photos, without repeats', () => {
    const lista = candidatas({
      filhos: [filho([foto('B'), foto('X')]), filho([foto('A')]), filho([foto('B')])],
      fotosDoPai: [foto('A'), foto('C')],
    });
    expect(ids(lista)).toEqual(['B', 'A', 'C']);
    expect(lista[0]).toEqual({ arquivoId: 'B', jpegId: 'B_jpeg', tabela: false });
  });

  it('a child without photos gives the parent photo of its variante', () => {
    const azul = varianteFakePath('g-cor', 'azul');
    const fotosDoPai = [foto('A'), foto('B', azul)];
    expect(ids(candidatas({ filhos: [filho([], [5, azul])], fotosDoPai }))).toEqual(['B', 'A']);
    expect(ids(candidatas({ filhos: [filho(null, 'x')], fotosDoPai }))).toEqual(['A', 'B']);
  });

  it('both stored ref forms name the same file', () => {
    const antiga = { arquivoOuterRef: 'documents/arquivos/A' };
    expect(candidatas({ fotosDoPai: [antiga, foto('A')] })).toEqual([
      { arquivoId: 'A', jpegId: null, tabela: false },
    ]);
  });

  it('at most 20 photos; the chart takes the last place of a full list', () => {
    expect(candidatas({ fotosDoPai: fotos(25) })).toHaveLength(20);
    for (const n of [19, 20, 25]) {
      const lista = candidatas({ fotosDoPai: fotos(n), fotosDaTabela: [foto('T'), foto('U')] });
      expect(ids(lista)).toEqual([...numeros(19).map((i) => `pai-${i}`), 'T']);
      expect(lista.map((c) => c.tabela).indexOf(true)).toBe(19);
    }
    expect(ids(candidatas({ fotosDoPai: [foto('A')], fotosDaTabela: [foto('T')] }))).toEqual([
      'A',
      'T',
    ]);
  });

  it('a chart photo that is already listed stays a product photo; one past the cut is added', () => {
    const listada = candidatas({ fotosDoPai: fotos(25), fotosDaTabela: [foto('pai-19')] });
    expect(ids(listada)).toEqual(numeros(20).map((i) => `pai-${i}`));
    expect(listada.some((c) => c.tabela)).toBe(false);
    const cortada = candidatas({ fotosDoPai: fotos(25), fotosDaTabela: [foto('pai-20')] });
    expect(cortada.at(-1)).toEqual({ arquivoId: 'pai-20', jpegId: 'pai-20_jpeg', tabela: true });
  });

  it('no product photo: an empty list, also with a chart', () => {
    expect(candidatas({ filhos: [filho(null)], fotosDaTabela: [foto('T')] })).toEqual([]);
  });

  it('what cannot be read is a photo we cannot offer, never "no photo"', () => {
    const semRef = { arquivoOuterRef: 'outra/A' };
    expect(candidatas({ fotosDoPai: [null, 5, semRef, foto('A')] })).toEqual([
      ILEGIVEL,
      ILEGIVEL,
      ILEGIVEL,
      { arquivoId: 'A', jpegId: 'A_jpeg', tabela: false },
    ]);
    expect(candidatas({ fotosDoPai: 'x' })).toEqual([ILEGIVEL]);
    expect(candidatas({ filhos: [filho('x')], fotosDoPai: [foto('A')] })).toHaveLength(2);
    expect(candidatas({ fotosDoPai: [foto('A')], fotosDaTabela: 'x' })).toEqual([
      { arquivoId: 'A', jpegId: 'A_jpeg', tabela: false },
      { ...ILEGIVEL, tabela: true },
    ]);
    expect(candidatas({ fotosDoPai: [Object.create(foto('A'))] })).toEqual([ILEGIVEL]);
  });

  it('one unreadable parent photo counts once, however many children fall back to it', () => {
    const filhos = [filho(null), filho(null), filho(null)];
    expect(candidatas({ filhos, fotosDoPai: [null] })).toEqual([ILEGIVEL]);
    // NEAR-MISS: three unreadable photos of three children are three photos.
    expect(candidatas({ filhos: [filho([null]), filho([null]), filho([null])] })).toHaveLength(3);
  });

  it('without an original id, a shared copy does not make two photos one', () => {
    const soCopia = { arquivoJpegOuterRef: 'arquivos/X_jpeg' };
    const lista = candidatas({
      fotosDoPai: [soCopia, { ...soCopia }],
      fotosDaTabela: [{ arquivoJpegOuterRef: 'arquivos/T_jpeg' }],
    });
    // The chart without an original id is not "already listed" either.
    expect(lista).toEqual([
      { arquivoId: null, jpegId: 'X_jpeg', tabela: false },
      { arquivoId: null, jpegId: 'X_jpeg', tabela: false },
      { arquivoId: null, jpegId: 'T_jpeg', tabela: true },
    ]);
  });
});

/* -------------------------------------------------------------------------- */

describe('ofertaDeFotosLi', () => {
  const candidata = (arquivoId: string | null, jpegId: string | null = null, tabela = false) => ({
    arquivoId,
    jpegId,
    tabela,
  });
  const arquivos = (tipos: Record<string, string | null>) =>
    new Map(Object.entries(tipos).map(([id, contentType]) => [id, { contentType }]));

  it('the JPEG copy goes when its file is there, else the original', () => {
    const lista = [candidata('A', 'A_jpeg'), candidata('B', 'B_jpeg')];
    const oferta = ofertaDeFotosLi(
      lista,
      arquivos({ A: 'image/png', A_jpeg: 'image/jpeg', B: 'image/png' }),
    );
    expect(oferta).toEqual({
      lista: [
        { arquivoId: 'A_jpeg', mime: 'image/jpeg', tabela: false },
        { arquivoId: 'B', mime: 'image/png', tabela: false },
      ],
      naoOferecidas: [],
      totalFotos: 2,
    });
  });

  it.each(['image/jpeg', 'image/png', 'application/octet-stream', null])(
    'the JPEG copy goes as JPEG, also stored as %j or without a readable original',
    (contentType) => {
      const mapa = arquivos({ A: 'image/png', A_jpeg: contentType });
      for (const arquivoId of ['A', null]) {
        expect(ofertaDeFotosLi([candidata(arquivoId, 'A_jpeg')], mapa)).toEqual({
          lista: [{ arquivoId: 'A_jpeg', mime: 'image/jpeg', tabela: false }],
          naoOferecidas: [],
          totalFotos: 1,
        });
      }
    },
  );

  it.each([
    ['image/jpeg', 'image/jpeg'],
    ['image/jpg', 'image/jpeg'],
    ['IMAGE/JPG; q=1', 'image/jpeg'],
    [null, 'image/jpeg'],
    ['', 'image/jpeg'],
    ['  ', 'image/jpeg'],
    ['; charset=binary', 'image/jpeg'],
    ['image/png', 'image/png'],
    ['image/webp', 'image/webp'],
    ['Image/WebP ; charset=binary', 'image/webp'],
    ['image/svg+xml', 'image/svg+xml'],
    ['image/vnd.ms-photo', 'image/vnd.ms-photo'],
  ])('an original stored as %j is offered as %j', (contentType, mime) => {
    const { lista } = ofertaDeFotosLi([candidata('A')], arquivos({ A: contentType }));
    expect(lista).toEqual([{ arquivoId: 'A', mime, tabela: false }]);
    // What the photo write accepts: a bare lower-case `image/…`.
    expect(lista[0]?.mime).toMatch(/^image\/[a-z0-9][a-z0-9.+-]*$/);
  });

  it.each([
    'application/octet-stream',
    'video/mp4',
    'image',
    'image/',
    'image/*',
    'image/x y',
    'x-image/png',
  ])('NEAR-MISS: a file stored as %j is not offered as an image', (contentType) => {
    const c = candidata('A', 'A_jpeg');
    expect(ofertaDeFotosLi([c], arquivos({ A: contentType }))).toEqual({
      lista: [],
      naoOferecidas: [{ ...c, motivo: 'nao-e-imagem' }],
      totalFotos: 1,
    });
  });

  it('no usable file, or no readable ref: not offered, and counted', () => {
    const lista = [candidata('A', 'A_jpeg'), candidata(null), candidata('B')];
    const oferta = ofertaDeFotosLi(lista, arquivos({ B: null }));
    expect(oferta.naoOferecidas).toEqual([
      { ...lista[0], motivo: 'sem-arquivo' },
      { ...lista[1], motivo: 'sem-arquivo' },
    ]);
    expect(oferta.lista.map((f) => f.arquivoId)).toEqual(['B']);
    expect(oferta.totalFotos).toBe(3);
  });

  it('one file is offered and counted once, and the chart is never counted', () => {
    const lista = [
      ...[candidata('A', 'X'), candidata('B', 'X'), candidata('C')],
      ...[candidata('D', 'X', true), candidata('T', null, true), candidata('U', null, true)],
    ];
    const oferta = ofertaDeFotosLi(lista, arquivos({ X: 'image/jpeg', C: null, T: null }));
    expect(oferta.lista.map((f) => [f.arquivoId, f.tabela])).toEqual([
      ['X', false],
      ['C', false],
      ['T', true],
    ]);
    expect(oferta.totalFotos).toBe(2);
  });
});

/* -------------------------------------------------------------------------- */

const arquivoDe = (i: number) => `foto-${i}`;
const postada = (i: number) => ({ arquivoId: arquivoDe(i), idLi: i + 1, tabela: false });
const CHART = { arquivoId: 'T', idLi: 500, tabela: true };

describe('contagemFotosLi', () => {
  /** `total` photos: the first `postadas` were posted, the last `recusadas` are refused. */
  const contar = (total: number, postadas: number, recusadas: number) =>
    contagemFotosLi({
      lista: numeros(total).map((i) => ({ arquivoId: arquivoDe(i), tabela: false })),
      novas: numeros(postadas).map(postada),
      recusadas: numeros(recusadas, total - recusadas).map(arquivoDe),
      totalFotos: total,
    });

  it('more than half, never exactly half', () => {
    expect(contar(19, 10, 0)).toBe('maioria');
    expect(contar(20, 10, 0)).toBe('alcancavel');
    expect(contar(20, 11, 9)).toBe('maioria');
    expect(contar(20, 10, 10)).toBe('perdida');
    expect(contar(20, 0, 9)).toBe('alcancavel');
  });

  it('an undo does not change a lost count', () => {
    expect(contar(20, 0, 10)).toBe('perdida');
    expect(contar(10, 0, 0)).toBe('alcancavel');
  });

  it('a photo that was posted and never seen is not accepted', () => {
    expect(contar(10, 10, 10)).toBe('perdida');
    expect(contar(10, 10, 5)).toBe('perdida');
    expect(contar(10, 10, 4)).toBe('maioria');
  });

  it('the chart never counts, and a photo we could not offer counts in the total', () => {
    const lista = [0, 1].map((i) => ({ arquivoId: arquivoDe(i), tabela: false }));
    const comTabela = {
      lista: [...lista, { arquivoId: 'T', tabela: true }],
      novas: [postada(0), CHART],
      recusadas: [arquivoDe(1)],
    };
    expect(contagemFotosLi({ ...comTabela, totalFotos: 2 })).toBe('perdida');
    expect(contagemFotosLi({ ...comTabela, recusadas: [], totalFotos: 4 })).toBe('perdida');
    expect(contagemFotosLi({ ...comTabela, recusadas: [], totalFotos: 3 })).toBe('alcancavel');
  });

  it('one file posted twice is one accepted photo', () => {
    const duasVezes = [postada(0), { ...postada(0), idLi: 99 }];
    const caso = {
      lista: numeros(3).map((i) => ({ arquivoId: arquivoDe(i), tabela: false })),
      recusadas: ['foto-1', 'foto-2'],
      totalFotos: 3,
    };
    expect(contagemFotosLi({ ...caso, novas: duasVezes })).toBe('perdida');
    expect(contagemFotosLi({ ...caso, novas: [...duasVezes, postada(1)], recusadas: [] })).toBe(
      'maioria',
    );
  });

  it('the list says which photo is the chart, whatever it was when it was posted', () => {
    const contarComT = (tabela: boolean, totalFotos: number, recusadas: string[]) =>
      contagemFotosLi({
        lista: [
          { arquivoId: 'foto-0', tabela: false },
          { arquivoId: 'T', tabela },
        ],
        novas: [postada(0), { ...CHART, tabela: !tabela }].filter(
          (f) => !recusadas.includes(f.arquivoId),
        ),
        recusadas,
        totalFotos,
      });
    // Posted as the chart, a product photo today.
    expect(contarComT(false, 2, [])).toBe('maioria');
    // Posted as a product photo, only the chart today: it is no accepted product photo.
    expect(contarComT(true, 1, ['foto-0'])).toBe('perdida');
  });
});

/* -------------------------------------------------------------------------- */

const ID_LI = 77;
const naLoja = (i: number): FotoNaLojaLi => ({ ...postada(i), posicao: i, principal: i === 0 });
/** The store shows our photo `i`, with `posicao` as text. */
const imagem = (i: number): ImagemDoDetalheLi => ({
  id: i + 1,
  posicao: String(i),
  principal: i === 0,
});
const VELHAS = [901, 902];
const imagemVelha = (id: number): ImagemDoDetalheLi => ({ id, posicao: '0', principal: false });

const oferta = (arquivos: readonly string[], semArquivo = 0): OfertaDeFotosLi => ({
  lista: arquivos.map((arquivoId) => ({
    arquivoId,
    mime: 'image/jpeg',
    tabela: arquivoId === 'T',
  })),
  naoOferecidas: [],
  totalFotos: arquivos.filter((a) => a !== 'T').length + semArquivo,
});
const DEZ = numeros(10).map(arquivoDe);

const registro = (r: Partial<RegistroFotosLi> = {}): RegistroFotosLi =>
  registroFotosLiSchema.parse({
    idLi: ID_LI,
    fase: FASE_FOTOS_LI.completa,
    totalFotos: 10,
    lista: DEZ.map((arquivoId) => ({ arquivoId, tabela: false })),
    novas: numeros(10).map(postada),
    naLoja: numeros(10).map(naLoja),
    em: AGORA - HORA,
    ...r,
  });
const decidir = (e: Partial<Parameters<typeof decidirFotosLi>[0]>) =>
  decidirFotosLi({
    registro: registro(),
    idLi: ID_LI,
    oferta: oferta(DEZ),
    tabelaEncontrada: true,
    imagens: numeros(10).map(imagem),
    primeira: false,
    agoraMs: AGORA,
    ...e,
  });
const IGUAL: DecisaoFotosLi = { acao: 'nada', motivo: 'igual' };

describe('decidirFotosLi', () => {
  it('every phase, list, old set and refused count gives its one outcome', () => {
    let casos = 0;
    for (const fase of [null, ...faseFotosLiSchema.options]) {
      for (const mesmaLista of [true, false]) {
        for (const temVelhas of [true, false]) {
          for (const primeira of [true, false]) {
            for (const recusadas of numeros(11)) {
              casos += 1;
              // A first publish may delete only our photos, so the others are never its old set.
              const velhas = temVelhas ? VELHAS : [];
              const antigas = primeira ? [] : velhas;
              const desfeita = fase === FASE_FOTOS_LI.mantida && antigas.length > 0;
              const aceitas = desfeita ? [] : numeros(10 - recusadas);
              const acabou = fase === FASE_FOTOS_LI.completa || fase === FASE_FOTOS_LI.mantida;
              const trocadas = fase === FASE_FOTOS_LI.completa ? antigas : [];
              const imagens = [
                ...(fase === null ? [] : aceitas.map(imagem)),
                ...velhas.filter((id) => !trocadas.includes(id)).map(imagemVelha),
              ];
              const decisao = decidir({
                registro:
                  fase === null
                    ? null
                    : registro({
                        fase,
                        antigas,
                        novas: aceitas.map(postada),
                        recusadas: numeros(recusadas, 10 - recusadas).map(arquivoDe),
                        naLoja: acabou ? aceitas.map(naLoja) : [],
                      }),
                oferta: oferta(mesmaLista ? DEZ : [...DEZ.slice(1), 'N']),
                imagens,
                primeira,
              });

              const nossas = fase === null ? [] : aceitas.map((i) => i + 1);
              const comecar = primeira ? nossas : imagens.map((i) => i.id);
              const esperada = {
                'sem registro': comecar,
                enviando: mesmaLista ? 'continuar' : antigas.length > 0 ? 'desfazer' : comecar,
                'apagando-antigas': recusadas < 5 ? 'terminar' : comecar,
                desfazendo: antigas.length > 0 ? 'terminar' : comecar,
                completa: mesmaLista && aceitas.length > 0 ? 'igual' : comecar,
                mantida: !mesmaLista
                  ? comecar
                  : aceitas.length > 5
                    ? 'igual'
                    : recusadas >= 5 && imagens.length > 0
                      ? 'mantida-recente'
                      : comecar,
              }[fase ?? 'sem registro'];
              const obtida =
                decisao.acao === 'comecar'
                  ? decisao.antigas
                  : decisao.acao === 'nada'
                    ? decisao.motivo
                    : decisao.acao;
              const caso = JSON.stringify({ fase, mesmaLista, temVelhas, primeira, recusadas });
              expect(obtida, caso).toEqual(esperada);
              if (decisao.acao === 'comecar') {
                expect(
                  decisao.nossas.map((f) => f.idLi),
                  caso,
                ).toEqual(nossas);
              }
            }
          }
        }
      }
    }
    expect(casos).toBe(6 * 2 * 2 * 2 * 11);
  });

  it('an open delete phase is finished before anything else', () => {
    for (const fase of [FASE_FOTOS_LI.apagandoAntigas, FASE_FOTOS_LI.desfazendo]) {
      const aberta = {
        registro: registro({ fase, antigas: VELHAS }),
        imagens: [...numeros(10).map(imagem), imagemVelha(901)],
      };
      for (const mudanca of [
        { tabelaEncontrada: false },
        { oferta: oferta([]) },
        { oferta: oferta(['foto-0'], 9) },
      ]) {
        expect(decidir({ ...aberta, ...mudanca })).toEqual({ acao: 'terminar' });
      }
    }
  });

  it('deleting the old set goes on only while more than half of the new one stands', () => {
    // Somebody deleted photos in the store panel after the run died.
    const r = registro({ fase: FASE_FOTOS_LI.apagandoAntigas, antigas: VELHAS });
    const caso = (dePe: number, tabelaEncontrada = true) =>
      decidir({
        registro: r,
        imagens: [...numeros(dePe).map(imagem), imagemVelha(902)],
        tabelaEncontrada,
      });
    expect(caso(6)).toEqual({ acao: 'terminar' });
    expect(caso(6, false)).toEqual({ acao: 'terminar' });
    expect(caso(5)).toMatchObject({ acao: 'comecar', antigas: [1, 2, 3, 4, 5, 902] });
    expect(caso(0)).toMatchObject({ acao: 'comecar', antigas: [902] });
    expect(caso(0, false)).toEqual({ acao: 'nada', motivo: 'tabela-nao-encontrada' });
  });

  it('an undo goes on only while a photo of the old set stands', () => {
    const r = registro({ fase: FASE_FOTOS_LI.desfazendo, antigas: VELHAS });
    const caso = (velhas: number[], tabelaEncontrada = true) =>
      decidir({
        registro: r,
        imagens: [imagem(0), ...velhas.map(imagemVelha)],
        tabelaEncontrada,
      });
    expect(caso([902])).toEqual({ acao: 'terminar' });
    expect(caso([902], false)).toEqual({ acao: 'terminar' });
    // NEAR-MISS: another photo is not the old set.
    expect(caso([950])).toMatchObject({ acao: 'comecar', antigas: [1, 950] });
    expect(caso([])).toMatchObject({ acao: 'comecar', antigas: [1] });
    expect(caso([], false)).toEqual({ acao: 'nada', motivo: 'tabela-nao-encontrada' });
  });

  it('our old chart alone is no old set: the new photos beside it are not undone', () => {
    const velhaTabela: FotoNaLojaLi = { ...CHART, posicao: 10, principal: false };
    const imagens = [{ id: 500, posicao: '10', principal: false }, imagem(0)];
    const caso = (fase: RegistroFotosLi['fase'], outras: ImagemDoDetalheLi[]) =>
      decidir({
        registro: registro({
          fase,
          antigas: [500, 901],
          novas: [postada(0)],
          naLoja: [velhaTabela],
        }),
        oferta: oferta(['N']),
        imagens: [...imagens, ...outras],
      }).acao;
    expect(caso(FASE_FOTOS_LI.desfazendo, [])).toBe('comecar');
    expect(caso(FASE_FOTOS_LI.enviando, [])).toBe('comecar');
    expect(caso(FASE_FOTOS_LI.desfazendo, [imagemVelha(901)])).toBe('terminar');
    expect(caso(FASE_FOTOS_LI.enviando, [imagemVelha(901)])).toBe('desfazer');
  });

  it('a posting phase: one old photo left is undone first, none left is not', () => {
    const r = registro({ fase: FASE_FOTOS_LI.enviando, antigas: VELHAS, novas: [postada(0)] });
    const com = { registro: r, imagens: [imagem(0), imagemVelha(902)] };
    const sem = { registro: r, imagens: [imagem(0)] };
    for (const mudanca of [{ tabelaEncontrada: false }, { oferta: oferta([]) }]) {
      expect(decidir({ ...com, ...mudanca })).toEqual({ acao: 'desfazer' });
      expect(decidir({ ...sem, ...mudanca }).acao).toBe('nada');
    }
    expect(decidir({ ...sem, oferta: oferta(['N']) })).toEqual({
      acao: 'comecar',
      antigas: [1],
      nossas: [naLoja(0)],
    });
  });

  it('a lost chart or no product photo in the ERP touches nothing, also in a listing not ours yet', () => {
    for (const r of [null, registro(), registro({ fase: FASE_FOTOS_LI.mantida })]) {
      expect(decidir({ registro: r, tabelaEncontrada: false })).toEqual({
        acao: 'nada',
        motivo: 'tabela-nao-encontrada',
      });
      for (const vazia of [oferta([]), oferta(['T'])]) {
        expect(decidir({ registro: r, oferta: vazia })).toEqual({
          acao: 'nada',
          motivo: 'sem-fotos-no-erp',
        });
      }
      // Both at once: the lost chart is the reason that shows.
      expect(decidir({ registro: r, tabelaEncontrada: false, oferta: oferta([]) })).toEqual({
        acao: 'nada',
        motivo: 'tabela-nao-encontrada',
      });
    }
  });

  it('files for half of the photos or fewer never replace a set', () => {
    const POUCOS = { acao: 'nada', motivo: 'poucos-arquivos' };
    const quatro = ['foto-0', 'foto-1', 'foto-2', 'foto-3'];
    const velhas = VELHAS.map(imagemVelha);
    const caso = (semArquivo: number, imagens: ImagemDoDetalheLi[], primeira = false) =>
      decidir({ registro: null, oferta: oferta([...quatro, 'T'], semArquivo), imagens, primeira });
    expect(caso(4, velhas)).toEqual(POUCOS);
    expect(caso(3, velhas).acao).toBe('comecar');
    // Nothing to replace: what we have goes.
    expect(caso(4, []).acao).toBe('comecar');
    expect(caso(4, velhas, true).acao).toBe('comecar');
    expect(decidir({ registro: null, oferta: oferta(['T'], 2), imagens: [] })).toEqual(POUCOS);
    // Also beside a set that stands: its extras stay.
    const comExtra = [...numeros(10).map(imagem), imagemVelha(901)];
    expect(decidir({ imagens: comExtra, oferta: oferta(DEZ, 10) })).toEqual(POUCOS);
    expect(decidir({ imagens: comExtra, oferta: oferta(DEZ, 9) })).toEqual({
      acao: 'apagar-extras',
      ids: [901],
    });
  });

  it('EQUAL: a set that stands as we left it costs nothing', () => {
    expect(decidir({})).toEqual(IGUAL);
    expect(decidir({ imagens: numeros(10).reverse().map(imagem) })).toEqual(IGUAL);
    expect(decidir({ imagens: numeros(10).map((i) => ({ ...imagem(i), posicao: i })) })).toEqual(
      IGUAL,
    );
    // Final, also long after and with refused photos.
    const umaRecusada = registro({
      novas: numeros(9).map(postada),
      recusadas: ['foto-9'],
      naLoja: numeros(9).map(naLoja),
      em: AGORA - 1000 * HORA,
    });
    expect(decidir({ registro: umaRecusada, imagens: numeros(9).map(imagem) })).toEqual(IGUAL);
    // The refused one, posted once, shows up late: ours, and no extra.
    const tardia = { ...umaRecusada, novas: numeros(10).map(postada) };
    expect(decidir({ registro: tardia })).toEqual(IGUAL);
    expect(decidir({ registro: tardia, imagens: numeros(9).map(imagem) })).toEqual(IGUAL);
    // Not listed yet at the close, all there now.
    expect(decidir({ registro: registro({ naLoja: [] }) })).toEqual(IGUAL);
  });

  it('NEAR-MISS: a finished set that had lost accepted photos by its close starts over', () => {
    for (const dePe of [1, 6, 9]) {
      const r = registro({ naLoja: numeros(dePe).map(naLoja) });
      expect(decidir({ registro: r, imagens: numeros(dePe).map(imagem) }).acao).toBe('comecar');
    }
  });

  it('EQUAL: a kept set whose photos all showed up late costs nothing. NEAR-MISS: half of them', () => {
    const quatro = DEZ.slice(0, 4);
    const caso = (vistas: number, recusadas: string[], agora: number) =>
      decidir({
        registro: registro({
          fase: FASE_FOTOS_LI.mantida,
          totalFotos: 4,
          lista: quatro.map((arquivoId) => ({ arquivoId, tabela: false })),
          novas: numeros(4).map(postada),
          recusadas,
          naLoja: numeros(vistas).map(naLoja),
        }),
        oferta: oferta(quatro),
        imagens: numeros(agora).map(imagem),
      });
    expect(caso(2, quatro.slice(2), 4)).toEqual(IGUAL);
    expect(caso(0, quatro, 4)).toEqual(IGUAL);
    // The caller already took the late ones out of `recusadas`.
    expect(caso(2, [], 4)).toEqual(IGUAL);
    expect(caso(2, quatro.slice(2), 2)).toEqual({ acao: 'nada', motivo: 'mantida-recente' });
  });

  it('a refused set that shows up late is the right one: only the old set goes, ours or the panel’s', () => {
    const quatro = DEZ.slice(0, 4);
    const nossaVelha: FotoNaLojaLi = {
      arquivoId: 'foto-velha',
      idLi: 901,
      tabela: false,
      posicao: 0,
      principal: false,
    };
    /** Every photo refused as never seen, the old set (901) kept; now `novas` stand beside it. */
    const caso = (
      nossa: boolean,
      primeira: boolean,
      novas = numeros(4),
      recusadas: string[] = quatro,
    ) =>
      decidir({
        registro: registro({
          fase: FASE_FOTOS_LI.mantida,
          totalFotos: 4,
          lista: quatro.map((arquivoId) => ({ arquivoId, tabela: false })),
          novas: novas.map(postada),
          recusadas,
          naLoja: nossa ? [nossaVelha] : [],
        }),
        oferta: oferta(quatro),
        imagens: [imagemVelha(901), ...novas.map(imagem)],
        primeira,
      });
    const soAVelha = { acao: 'apagar-extras', ids: [901] };
    expect(caso(false, false)).toEqual(soAVelha);
    expect(caso(true, false)).toEqual(soAVelha);
    expect(caso(true, true)).toEqual(soAVelha);
    // NEAR-MISS: the photo a person put on a hidden product stays.
    expect(caso(false, true)).toEqual(IGUAL);
    // Three of four, the fourth refused: still the right set.
    expect(caso(true, false, numeros(3))).toEqual(soAVelha);
    // NEAR-MISS: the fourth stood and was undone: the whole list again.
    expect(caso(true, false, numeros(3), quatro.slice(0, 3))).toMatchObject({
      acao: 'comecar',
      antigas: [901, 1, 2, 3],
    });
  });

  it('EQUAL: a kept set that is more than half of TODAY’s photos costs nothing. NEAR-MISS: of the record’s alone', () => {
    const quatro = DEZ.slice(0, 4);
    const caso = (doRegistro: number, hoje: number) =>
      decidir({
        registro: registro({
          fase: FASE_FOTOS_LI.mantida,
          totalFotos: doRegistro,
          lista: quatro.map((arquivoId) => ({ arquivoId, tabela: false })),
          novas: numeros(4).map(postada),
          naLoja: numeros(4).map(naLoja),
        }),
        oferta: oferta(quatro, hoje - 4),
        imagens: numeros(4).map(imagem),
      });
    // Four photos had no file when it was sent; they left the ERP since.
    expect(caso(8, 4)).toEqual(IGUAL);
    expect(caso(4, 8)).not.toEqual(IGUAL);
  });

  it('NEAR-MISS: one of ours moved, changed or gone starts over', () => {
    const trocar = (troca: Partial<ImagemDoDetalheLi>) =>
      numeros(10).map((i) => (i === 3 ? { ...imagem(i), ...troca } : imagem(i)));
    for (const imagens of [
      trocar({ posicao: '4' }),
      trocar({ posicao: null }),
      trocar({ principal: true }),
      trocar({ principal: undefined }),
      trocar({ id: 950 }),
      numeros(9).map(imagem),
      [],
    ]) {
      expect(decidir({ imagens })).toMatchObject({
        acao: 'comecar',
        antigas: imagens.map((i) => i.id),
      });
    }
  });

  it('NEAR-MISS: two of our photos that changed places start over', () => {
    const trocadas = numeros(10).map((i) => ({
      ...imagem(i),
      posicao: String(i === 3 ? 4 : i === 4 ? 3 : i),
    }));
    expect(decidir({ imagens: trocadas }).acao).toBe('comecar');
  });

  it.each([
    [0, ''],
    [3, ' 3'],
    [3, '3.0'],
    [3, '3e0'],
  ])('NEAR-MISS: photo %j at the position %j is not in its place', (qual, posicao) => {
    const imagens = numeros(10).map((i) => (i === qual ? { ...imagem(i), posicao } : imagem(i)));
    expect(decidir({ imagens }).acao).toBe('comecar');
  });

  it('the chart photo has its place too; its role alone makes no other list', () => {
    const r = registro({
      lista: [...DEZ, 'T'].map((arquivoId) => ({ arquivoId, tabela: arquivoId === 'T' })),
      novas: [...numeros(10).map(postada), CHART],
      naLoja: [...numeros(10).map(naLoja), { ...CHART, posicao: 10, principal: false }],
    });
    const hoje = oferta([...DEZ, 'T']);
    const dez = numeros(10).map(imagem);
    const noLugar = { id: 500, posicao: '10', principal: false };
    const caso = (imagens: ImagemDoDetalheLi[], lista = hoje) =>
      decidir({ registro: r, oferta: lista, imagens });
    expect(caso([...dez, noLugar])).toEqual(IGUAL);
    expect(caso(dez).acao).toBe('comecar');
    expect(caso([...dez, { ...noLugar, posicao: '11' }]).acao).toBe('comecar');
    // The same files in the same order: the chart's photo became a product photo.
    const promovida = {
      ...hoje,
      lista: hoje.lista.map((f) => ({ ...f, tabela: false })),
      totalFotos: 11,
    };
    expect(caso([...dez, noLugar], promovida)).toEqual(IGUAL);
  });

  it('NEAR-MISS: two photos swapped, or a copy in place of its original, is another list', () => {
    const [a, b, ...resto] = DEZ;
    expect(decidir({ oferta: oferta([b!, a!, ...resto]) }).acao).toBe('comecar');
    expect(decidir({ oferta: oferta(['foto-0_jpeg', b!, ...resto]) }).acao).toBe('comecar');
    expect(decidir({ oferta: oferta(DEZ.slice(0, 9)) }).acao).toBe('comecar');
    expect(decidir({ oferta: oferta([...DEZ, 'T']) }).acao).toBe('comecar');
  });

  it('only our chart left of a finished set is no set', () => {
    const tabela: FotoNaLojaLi = { ...CHART, posicao: 10, principal: false };
    const imagens = [{ id: 500, posicao: '10', principal: false }];
    expect(decidir({ registro: registro({ naLoja: [tabela] }), imagens }).acao).toBe('comecar');
    expect(decidir({ registro: registro({ naLoja: [] }), imagens: [] }).acao).toBe('comecar');
    // A record that names no product photo of ours is no set either.
    const soTabela = registro({ novas: [CHART], naLoja: [tabela] });
    expect(decidir({ registro: soTabela, imagens }).acao).toBe('comecar');
    expect(decidir({ registro: registro({ novas: [], naLoja: [] }) }).acao).toBe('comecar');
  });

  it('other photos beside our set: only they go, and never in a first publish', () => {
    const imagens = [imagemVelha(901), ...numeros(10).map(imagem), imagemVelha(902)];
    expect(decidir({ imagens })).toEqual({ acao: 'apagar-extras', ids: VELHAS });
    expect(decidir({ imagens, primeira: true })).toEqual(IGUAL);
    // Also an old one that outlived its delete.
    expect(decidir({ registro: registro({ antigas: VELHAS }), imagens })).toEqual({
      acao: 'apagar-extras',
      ids: VELHAS,
    });
  });

  it('a first publish never deletes a photo that is not ours, whatever the record calls old', () => {
    const r = registro({ antigas: VELHAS });
    const imagens = [imagem(0), imagemVelha(901)];
    expect(decidir({ registro: r, imagens, primeira: true })).toMatchObject({
      acao: 'comecar',
      antigas: [1],
    });
  });

  it('a kept old set waits 24 hours, only for photos the store refused', () => {
    const RECENTE = { acao: 'nada', motivo: 'mantida-recente' };
    const imagens = VELHAS.map(imagemVelha);
    const mantida = (r: Partial<RegistroFotosLi> = {}) =>
      registro({
        fase: FASE_FOTOS_LI.mantida,
        novas: [],
        naLoja: [],
        recusadas: DEZ.slice(5),
        antigas: VELHAS,
        em: AGORA - 24 * HORA + 1,
        ...r,
      });
    expect(decidir({ registro: mantida(), imagens })).toEqual(RECENTE);
    expect(decidir({ registro: mantida({ em: AGORA - 24 * HORA }), imagens }).acao).toBe('comecar');
    // Undone for another reason (the chart was lost halfway): nothing was refused, so no wait.
    expect(decidir({ registro: mantida({ recusadas: [] }), imagens }).acao).toBe('comecar');
    // A count lost over photos without a file, deleted in the ERP since.
    const semArquivo = mantida({ recusadas: ['foto-0'], totalFotos: 18 });
    expect(decidir({ registro: semArquivo, oferta: oferta(DEZ, 8), imagens })).toEqual(RECENTE);
    expect(decidir({ registro: semArquivo, imagens }).acao).toBe('comecar');
    // The chart's photo is a product photo today, and nothing was refused.
    const umaComTabela = mantida({
      lista: [
        { arquivoId: 'foto-0', tabela: false },
        { arquivoId: 'T', tabela: true },
      ],
      recusadas: [],
    });
    const duas = oferta(['foto-0', 'T']);
    const promovida = {
      ...duas,
      lista: duas.lista.map((f) => ({ ...f, tabela: false })),
      totalFotos: 2,
    };
    expect(decidir({ registro: umaComTabela, oferta: promovida, imagens }).acao).toBe('comecar');
    // No product photo in the store: no wait.
    const soTabela = mantida({ naLoja: [{ ...CHART, posicao: 10, principal: false }] });
    expect(decidir({ registro: soTabela, imagens: [{ id: 500 }] }).acao).toBe('comecar');
    expect(decidir({ registro: soTabela, imagens: [{ id: 500 }, { id: 901 }] })).toEqual(RECENTE);
  });

  it('30 photos in the store and 20 new ones fit, 31 do not', () => {
    const vinte = oferta(numeros(20).map(arquivoDe));
    const loja = (n: number) => numeros(n, 600).map(imagemVelha);
    expect(decidir({ registro: null, oferta: vinte, imagens: loja(30) }).acao).toBe('comecar');
    expect(decidir({ registro: null, oferta: vinte, imagens: loja(31) })).toEqual({
      acao: 'nada',
      motivo: 'muitas-fotos',
    });
    // Every photo in the store counts, also the ones a first publish keeps.
    const primeira = { registro: null, oferta: vinte, primeira: true };
    expect(decidir({ ...primeira, imagens: loja(30) }).acao).toBe('comecar');
    expect(decidir({ ...primeira, imagens: loja(31) })).toEqual({
      acao: 'nada',
      motivo: 'muitas-fotos',
    });
  });

  it('the 50 stop only a start: a right set loses its extras, a kept one waits', () => {
    const outras = numeros(41, 600);
    const cheia = [...numeros(10).map(imagem), ...outras.slice(0, 31).map(imagemVelha)];
    expect(decidir({ imagens: cheia })).toEqual({
      acao: 'apagar-extras',
      ids: outras.slice(0, 31),
    });
    expect(decidir({ imagens: cheia, primeira: true })).toEqual(IGUAL);
    const mantida = registro({
      fase: FASE_FOTOS_LI.mantida,
      novas: [],
      naLoja: [],
      recusadas: DEZ.slice(5),
    });
    expect(decidir({ registro: mantida, imagens: outras.map(imagemVelha) })).toEqual({
      acao: 'nada',
      motivo: 'mantida-recente',
    });
  });

  it('the record of another store product says nothing', () => {
    for (const fase of faseFotosLiSchema.options) {
      const r = registro({ fase, antigas: VELHAS, recusadas: DEZ });
      const imagens = [imagem(0), imagemVelha(901)];
      expect(decidir({ registro: r, idLi: ID_LI + 1, imagens, primeira: true })).toEqual({
        acao: 'comecar',
        antigas: [],
        nossas: [],
      });
    }
  });

  it('what a start keeps of our photos fits the record, also at a position that is no integer', () => {
    const imagens = [
      { id: 1, posicao: 1.5, principal: 'sim' },
      { id: 2, posicao: 'x', principal: true },
    ];
    const decisao = decidir({ imagens });
    if (decisao.acao !== 'comecar') throw new Error(decisao.acao);
    expect(decisao.nossas).toEqual([
      { ...postada(0), posicao: 1.5, principal: null },
      { ...postada(1), posicao: null, principal: true },
    ]);
    expect(registro({ naLoja: [...decisao.nossas] }).naLoja).toEqual(decisao.nossas);
  });
});

describe('registroFotosLiSchema', () => {
  const MINIMO = { idLi: 1, fase: 'enviando', totalFotos: 0, lista: [], em: AGORA };

  it('fills the empty fields', () => {
    expect(registroFotosLiSchema.parse(MINIMO)).toEqual({
      ...MINIMO,
      novas: [],
      recusadas: [],
      antigas: [],
      emEnvio: null,
      naLoja: [],
    });
  });

  it('refuses a list of 21 and an open POST that does not say what the store showed before it', () => {
    const lista = (n: number) =>
      numeros(n).map((i) => ({ arquivoId: arquivoDe(i), tabela: false }));
    expect(registroFotosLiSchema.safeParse({ ...MINIMO, lista: lista(20) }).success).toBe(true);
    expect(registroFotosLiSchema.safeParse({ ...MINIMO, lista: lista(21) }).success).toBe(false);
    const aberto = (emEnvio: unknown) => registroFotosLiSchema.safeParse({ ...MINIMO, emEnvio });
    expect(aberto({ arquivoId: 'A', vistas: [], em: AGORA }).success).toBe(true);
    expect(aberto({ arquivoId: 'A', em: AGORA }).success).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                               The send's steps                              */
/* -------------------------------------------------------------------------- */

describe('registroFotosLiSchema, the open POST', () => {
  it('needs the time it was reserved', () => {
    const MINIMO = { idLi: 1, fase: 'enviando', totalFotos: 0, lista: [], em: AGORA };
    const aberto = (emEnvio: unknown) => registroFotosLiSchema.safeParse({ ...MINIMO, emEnvio });
    expect(aberto({ arquivoId: 'A', vistas: [1], em: AGORA }).success).toBe(true);
    expect(aberto({ arquivoId: 'A', vistas: [1] }).success).toBe(false);
  });
});

describe('origemDasCandidatasLi', () => {
  const foto = (id: string, variantePath: string | null = null) => ({
    arquivoOuterRef: `arquivos/${id}`,
    arquivoJpegOuterRef: `arquivos/${id}_jpeg`,
    variantePath,
  });
  const azul = varianteFakePath('g-cor', 'azul');
  const filho = (fotos: unknown, variacoesUid: unknown = null) => ({ fotos, variacoesUid });
  const entradas: Parameters<typeof candidatasDeFotosLi>[0][] = [
    { filhos: [], fotosDoPai: null, fotosDaTabela: null },
    {
      filhos: [filho([foto('B')]), filho([foto('A')])],
      fotosDoPai: [foto('A')],
      fotosDaTabela: [foto('T')],
    },
    { filhos: [filho(null, 'x')], fotosDoPai: 'quebrado', fotosDaTabela: null },
    {
      filhos: [],
      fotosDoPai: numeros(25).map((i) => foto(`pai-${i}`)),
      fotosDaTabela: [foto('pai-21')],
    },
  ];

  it.each(entradas.map((e, i) => [i, e] as const))(
    'one walk: as many origins as candidates, in their order (input %i)',
    (_i, e) => {
      const origens = origemDasCandidatasLi(e);
      const candidatas = candidatasDeFotosLi(e);
      expect(origens).toHaveLength(candidatas.length);
      expect(origens.map((o) => o.de === 'tabela')).toEqual(candidatas.map((c) => c.tabela));
    },
  );

  it('a child’s own photo, a parent photo by its stored place (an unreadable one counted), the chart', () => {
    const e = {
      filhos: [filho([foto('B')]), filho([], [azul])],
      fotosDoPai: ['ilegível', foto('A'), foto('C', azul)],
      fotosDaTabela: [foto('T')],
    };
    expect(candidatasDeFotosLi(e).map((c) => c.arquivoId)).toEqual(['B', 'C', null, 'A', 'T']);
    expect(origemDasCandidatasLi(e)).toEqual([
      { de: 0, indice: 0 },
      { de: 'pai', indice: 2 },
      { de: 'pai', indice: 0 },
      { de: 'pai', indice: 1 },
      { de: 'tabela', indice: 0 },
    ]);
  });

  it('NEAR-MISS: a child that falls back to the parent’s photo 2 names the parent’s place, not the child', () => {
    const fotosDoPai = [foto('A'), foto('B'), foto('C', azul)];
    expect(
      origemDasCandidatasLi({ filhos: [filho([], [azul])], fotosDoPai, fotosDaTabela: null })[0],
    ).toEqual({
      de: 'pai',
      indice: 2,
    });
    expect(
      origemDasCandidatasLi({
        filhos: [filho([foto('C')], [azul])],
        fotosDoPai,
        fotosDaTabela: null,
      })[0],
    ).toEqual({ de: 0, indice: 0 });
  });

  it('a photo two children share is named by the first one', () => {
    const e = {
      filhos: [filho([foto('A')]), filho([foto('A')])],
      fotosDoPai: null,
      fotosDaTabela: null,
    };
    expect(origemDasCandidatasLi(e)).toEqual([{ de: 0, indice: 0 }]);
  });
});

/** A record posting `lista` (no old set, nothing posted yet), over `over`. */
const enviando = (over: Partial<RegistroFotosLi> = {}): RegistroFotosLi =>
  registro({
    fase: FASE_FOTOS_LI.enviando,
    totalFotos: 4,
    lista: numeros(4).map((i) => ({ arquivoId: arquivoDe(i), tabela: false })),
    novas: [],
    naLoja: [],
    antigas: [],
    ...over,
  });

describe('nossasNaLojaLi', () => {
  it('EQUAL: an image whose store id the record holds is ours, with the store’s place', () => {
    expect(nossasNaLojaLi(registro(), [imagem(0), imagem(3), imagemVelha(901)])).toEqual([
      { ...postada(0), posicao: 0, principal: true },
      { ...postada(3), posicao: 3, principal: false },
    ]);
  });

  it('NEAR-MISS: an image under an id the record does not hold is not ours, whatever its place', () => {
    expect(nossasNaLojaLi(registro(), [{ id: 999, posicao: '0', principal: true }])).toEqual([]);
    expect(nossasNaLojaLi(null, [imagem(0)])).toEqual([]);
  });
});

describe('temFotoNossaNaLojaLi', () => {
  const comTabela = [{ arquivoId: 'T', idLi: 50, tabela: true }];
  const TABELA_NA_LOJA: ImagemDoDetalheLi = { id: 50, posicao: '1', principal: false };

  it.each([
    ['posted by the last send', { novas: [postada(3)], naLoja: [] }],
    ['known from the last look alone', { novas: [], naLoja: [naLoja(3)] }],
    ['beside our size chart', { novas: [...comTabela, postada(3)], naLoja: [] }],
    ['refused at the look, and shown since', { novas: [postada(3)], recusadas: [arquivoDe(3)] }],
  ])('EQUAL: a product photo of ours that stands, %s ⇒ yes', (_caso, over) => {
    const imagens = [imagemVelha(901), TABELA_NA_LOJA, imagem(3)];
    expect(temFotoNossaNaLojaLi(registro(over), ID_LI, imagens)).toBe(true);
  });

  it.each([
    ['our size chart alone', { novas: comTabela, naLoja: [] }, [TABELA_NA_LOJA]],
    ['a photo we posted that the store does not show', { novas: [postada(3)] }, []],
    ['a photo a person put in the panel', {}, [imagemVelha(901)]],
    ['the record of another store product', { idLi: ID_LI + 1 }, [imagem(3)]],
  ])('NEAR-MISS: %s ⇒ no', (_caso, over, imagens) => {
    expect(temFotoNossaNaLojaLi(registro(over), ID_LI, imagens)).toBe(false);
  });

  it('no record ⇒ no', () => {
    expect(temFotoNossaNaLojaLi(null, ID_LI, [imagem(3)])).toBe(false);
  });
});

describe('resolverEmEnvioLi', () => {
  const PRAZO = 300_000;
  /** Photo 0 posted (id 1), photo 1's POST open, the store showing `vistas` right before it. */
  const aberto = (vistas: number[], over: Partial<RegistroFotosLi> = {}) =>
    enviando({
      novas: [postada(0)],
      emEnvio: { arquivoId: arquivoDe(1), vistas, em: AGORA },
      ...over,
    });
  const resolver = (r: RegistroFotosLi, ids: number[], agoraMs = AGORA + 1_000) =>
    resolverEmEnvioLi({
      registro: r,
      imagens: ids.map((id) => ({ id, posicao: '0', principal: false })),
      agoraMs,
      prazoMs: PRAZO,
    });

  it('no open POST ⇒ `fechado`', () => {
    expect(resolver(enviando(), [5])).toEqual({ kind: 'fechado' });
  });

  it('one new id ⇒ filed under `novas` with the POST’s file; two ⇒ only the lowest', () => {
    expect(resolver(aberto([901]), [901, 1, 7])).toEqual({
      kind: 'resolvido',
      registro: {
        ...aberto([901]),
        novas: [postada(0), { arquivoId: arquivoDe(1), idLi: 7, tabela: false }],
        emEnvio: null,
      },
    });
    const dois = resolver(aberto([901]), [901, 1, 10, 9]);
    if (dois.kind !== 'resolvido') throw new Error(dois.kind);
    expect(dois.registro.novas.map((f) => f.idLi)).toEqual([1, 9]);
  });

  it('NEAR-MISS: a photo the store showed before the POST is never taken for it', () => {
    expect(resolver(aberto([901, 902]), [901, 902, 1])).toEqual({ kind: 'em-voo' });
  });

  it('NEAR-MISS: one of ours is never taken for it', () => {
    const r = aberto([], { naLoja: [{ ...postada(2), posicao: 2, principal: false }] });
    expect(resolver(r, [1, 3])).toEqual({ kind: 'em-voo' });
  });

  it('nothing new: one ms inside the window it may still show; at the window it did not land', () => {
    expect(resolver(aberto([901]), [901, 1], AGORA + PRAZO - 1)).toEqual({ kind: 'em-voo' });
    expect(resolver(aberto([901]), [901, 1], AGORA + PRAZO)).toEqual({
      kind: 'resolvido',
      registro: { ...aberto([901]), emEnvio: null },
    });
  });

  it('the chart’s POST files the new photo as the chart', () => {
    const r = aberto([], {
      lista: [
        { arquivoId: arquivoDe(0), tabela: false },
        { arquivoId: arquivoDe(1), tabela: true },
      ],
    });
    const x = resolver(r, [1, 9]);
    if (x.kind !== 'resolvido') throw new Error(x.kind);
    expect(x.registro.novas.at(-1)).toEqual({ arquivoId: arquivoDe(1), idLi: 9, tabela: true });
  });
});

describe('proximaFotoLi', () => {
  const comT = (over: Partial<RegistroFotosLi> = {}) =>
    enviando({
      lista: [
        { arquivoId: 'A', tabela: false },
        { arquivoId: 'B', tabela: false },
        { arquivoId: 'T', tabela: true },
      ],
      ...over,
    });
  const posta = (arquivoId: string, idLi: number, tabela = false) => ({ arquivoId, idLi, tabela });

  it('in list order: the first is the main one at 0, the next one at its own place', () => {
    expect(proximaFotoLi(comT())).toEqual({
      arquivoId: 'A',
      tabela: false,
      principal: true,
      posicao: 0,
    });
    expect(proximaFotoLi(comT({ novas: [posta('A', 1)] }))).toEqual({
      arquivoId: 'B',
      tabela: false,
      principal: false,
      posicao: 1,
    });
  });

  it('a refused first photo makes the next one the main one, at 0; a refused file is never posted again', () => {
    expect(proximaFotoLi(comT({ recusadas: ['A'] }))).toEqual({
      arquivoId: 'B',
      tabela: false,
      principal: true,
      posicao: 0,
    });
    expect(proximaFotoLi(comT({ novas: [posta('A', 1)], recusadas: ['A'] }))?.arquivoId).toBe('B');
  });

  it('the chart waits for an accepted product photo, never main; never when all were refused', () => {
    expect(proximaFotoLi(comT({ novas: [posta('A', 1)], recusadas: ['B'] }))).toEqual({
      arquivoId: 'T',
      tabela: true,
      principal: false,
      posicao: 2,
    });
    expect(proximaFotoLi(comT({ recusadas: ['A', 'B'] }))).toBeNull();
    // A posted chart is no accepted product photo: B is still the main one.
    expect(proximaFotoLi(comT({ novas: [posta('T', 1, true)], recusadas: ['A'] }))).toMatchObject({
      arquivoId: 'B',
      principal: true,
    });
  });

  it('every photo posted or refused ⇒ null', () => {
    const novas = [posta('A', 1), posta('B', 2), posta('T', 3, true)];
    expect(proximaFotoLi(comT({ novas }))).toBeNull();
  });
});

describe('naoAdiantaPostarLi', () => {
  /** Six photos and the old set 901; the first `n` refused. */
  const caso = (n: number, imagens: ImagemDoDetalheLi[], over: Partial<RegistroFotosLi> = {}) =>
    naoAdiantaPostarLi(
      enviando({
        totalFotos: 6,
        lista: DEZ.slice(0, 6).map((arquivoId) => ({ arquivoId, tabela: false })),
        recusadas: DEZ.slice(0, n),
        antigas: [901],
        ...over,
      }),
      imagens,
    );

  it('half refused and an old photo stands ⇒ yes; NEAR-MISS one fewer refused ⇒ no', () => {
    expect(caso(3, [imagemVelha(901)])).toBe(true);
    expect(caso(2, [imagemVelha(901)])).toBe(false);
  });

  it('NEAR-MISS: no old photo stands, or only our old chart ⇒ no', () => {
    expect(caso(3, [])).toBe(false);
    expect(caso(3, [imagem(3)], { novas: [postada(3)] })).toBe(false);
    const soTabela = {
      antigas: [CHART.idLi],
      naLoja: [{ ...CHART, posicao: 0, principal: false }],
    };
    expect(caso(3, [imagemVelha(CHART.idLi)], soTabela)).toBe(false);
  });
});

describe('conferenciaDasFotosLi', () => {
  /** Photos 0–3 posted as ids 1–4. */
  const postadas = (over: Partial<RegistroFotosLi> = {}) =>
    enviando({ novas: numeros(4).map(postada), em: AGORA - HORA, ...over });
  const conferir = (
    r: RegistroFotosLi,
    imagens: readonly ImagemDoDetalheLi[],
    ultimaOlhada = false,
  ) => conferenciaDasFotosLi({ registro: r, imagens, ultimaOlhada, agoraMs: AGORA });
  const todas = numeros(4).map(imagem);

  it('every photo seen, no old set ⇒ `completa`, the whole record', () => {
    expect(conferir(postadas(), todas)).toEqual({
      kind: 'fechar',
      registro: {
        ...postadas(),
        fase: FASE_FOTOS_LI.completa,
        recusadas: [],
        antigas: [],
        naLoja: numeros(4).map((i) => ({ ...postada(i), posicao: i, principal: i === 0 })),
        em: AGORA,
      },
    });
  });

  it('a photo not seen ⇒ look again; at the last look it is refused', () => {
    const tres = todas.slice(0, 3);
    expect(conferir(postadas(), tres)).toEqual({ kind: 'olhar' });
    const x = conferir(postadas(), tres, true);
    if (x.kind !== 'fechar') throw new Error(x.kind);
    expect(x.registro.recusadas).toEqual([arquivoDe(3)]);
    expect(x.registro.novas).toEqual(numeros(4).map(postada));
    expect(x.registro.fase).toBe(FASE_FOTOS_LI.completa);
  });

  it('a photo already refused is not looked at again', () => {
    const x = conferir(postadas({ recusadas: [arquivoDe(3)] }), todas.slice(0, 3));
    if (x.kind !== 'fechar') throw new Error(x.kind);
    expect(x.registro.recusadas).toEqual([arquivoDe(3)]);
  });

  it('a refused photo seen late is accepted: out of `recusadas`', () => {
    const x = conferir(postadas({ recusadas: [arquivoDe(3)] }), todas);
    if (x.kind !== 'fechar') throw new Error(x.kind);
    expect(x.registro.recusadas).toEqual([]);
  });

  it('more than half and an old set standing ⇒ `apagando-antigas`, the old set kept', () => {
    const r = postadas({ antigas: VELHAS });
    const x = conferir(r, [...todas.slice(0, 3), imagemVelha(901)], true);
    if (x.kind !== 'fechar') throw new Error(x.kind);
    expect(x.registro.fase).toBe(FASE_FOTOS_LI.apagandoAntigas);
    expect(x.registro.antigas).toEqual(VELHAS);
  });

  it('NEAR-MISS: exactly half and an old set standing ⇒ `desfazendo`, never the old set', () => {
    const x = conferir(
      postadas({ antigas: VELHAS }),
      [...todas.slice(0, 2), imagemVelha(901)],
      true,
    );
    if (x.kind !== 'fechar') throw new Error(x.kind);
    expect(x.registro.fase).toBe(FASE_FOTOS_LI.desfazendo);
    expect(x.registro.antigas).toEqual(VELHAS);
  });

  it('exactly half and no old set standing ⇒ `mantida`, no old set kept', () => {
    const x = conferir(postadas({ antigas: VELHAS }), todas.slice(0, 2), true);
    if (x.kind !== 'fechar') throw new Error(x.kind);
    expect(x.registro.fase).toBe(FASE_FOTOS_LI.mantida);
    expect(x.registro.antigas).toEqual([]);
  });

  it('our old chart alone is no old set: half accepted beside it ⇒ `mantida`', () => {
    const r = postadas({
      antigas: [CHART.idLi],
      naLoja: [{ ...CHART, posicao: 9, principal: false }],
    });
    const chart = { id: CHART.idLi, posicao: '9', principal: false };
    const x = conferir(r, [...todas.slice(0, 2), chart], true);
    if (x.kind !== 'fechar') throw new Error(x.kind);
    expect(x.registro.fase).toBe(FASE_FOTOS_LI.mantida);
  });
});

describe('conferenciaDasFotosLi, our old chart beside an accepted set', () => {
  it('⚠️ NEAR-MISS of “no old set”: more than half accepted ⇒ the old chart goes too', () => {
    const r = enviando({
      novas: numeros(4).map(postada),
      antigas: [CHART.idLi],
      naLoja: [{ ...CHART, posicao: 9, principal: false }],
    });
    const chart = { id: CHART.idLi, posicao: '9', principal: false };
    const imagens = [...numeros(4).map(imagem), chart];
    const x = conferenciaDasFotosLi({ registro: r, imagens, ultimaOlhada: false, agoraMs: AGORA });
    if (x.kind !== 'fechar') throw new Error(x.kind);
    expect(x.registro.fase).toBe(FASE_FOTOS_LI.apagandoAntigas);
    expect(alvosDaFaseLi(x.registro, imagens)).toEqual([CHART.idLi]);
  });
});

describe('the delete phases', () => {
  const apagando = registro({ fase: FASE_FOTOS_LI.apagandoAntigas, antigas: [901, 902, 901] });
  const desfazendo = registro({ fase: FASE_FOTOS_LI.desfazendo, antigas: VELHAS });
  const dez = numeros(10).map(imagem);

  it('`alvosDaFaseLi`: the standing old set, or our standing new ones, each once; else none', () => {
    expect(alvosDaFaseLi(apagando, [...dez, imagemVelha(902), imagemVelha(901)])).toEqual([
      901, 902,
    ]);
    expect(alvosDaFaseLi(apagando, [...dez, imagemVelha(902)])).toEqual([902]);
    expect(alvosDaFaseLi(desfazendo, [imagem(4), imagem(1), imagemVelha(901)])).toEqual([2, 5]);
    expect(alvosDaFaseLi(registro(), [...dez, imagemVelha(901)])).toEqual([]);
  });

  it('`semFotoApagadaLi`: the photo leaves every list, and the others stay as they are', () => {
    const r = registro({ ...desfazendo, naLoja: [naLoja(1), naLoja(2)] });
    const { idLi } = postada(1);
    expect(semFotoApagadaLi(r, idLi)).toEqual({
      ...r,
      novas: [postada(0), ...numeros(8, 2).map(postada)],
      naLoja: [naLoja(2)],
    });
    expect(semFotoApagadaLi(apagando, 901)).toEqual({ ...apagando, antigas: [902] });
    expect(semFotoApagadaLi(r, 777)).toEqual(r);
    // So a photo the store goes on listing is not a target again.
    expect(alvosDaFaseLi(semFotoApagadaLi(r, idLi), [imagem(1), imagem(2)])).toEqual([3]);
  });

  it('`fecharFaseLi`: `apagando-antigas` closes `completa`, `desfazendo` `mantida` with the photos the store never showed', () => {
    expect(fecharFaseLi(apagando, dez, AGORA)).toEqual({
      ...apagando,
      fase: FASE_FOTOS_LI.completa,
      antigas: [],
      naLoja: numeros(10).map(naLoja),
      em: AGORA,
    });
    const nuncaVistas = { ...desfazendo, novas: [postada(3), postada(4)] };
    expect(fecharFaseLi(nuncaVistas, [imagem(3), imagemVelha(901)], AGORA)).toEqual({
      ...nuncaVistas,
      fase: FASE_FOTOS_LI.mantida,
      antigas: [],
      naLoja: [naLoja(3)],
      em: AGORA,
    });
  });

  it.each([FASE_FOTOS_LI.enviando, FASE_FOTOS_LI.completa, FASE_FOTOS_LI.mantida])(
    '`fecharFaseLi` refuses a %s phase',
    (fase) => {
      expect(() => fecharFaseLi(registro({ fase }), dez, AGORA)).toThrow(TypeError);
    },
  );

  it('`faseDeApagarSegueLi`: deleting the old set goes on while more than half of the new one stands', () => {
    expect(faseDeApagarSegueLi(apagando, dez.slice(0, 6))).toBe(true);
    expect(faseDeApagarSegueLi(apagando, dez.slice(0, 5))).toBe(false);
  });

  it('`faseDeApagarSegueLi`: an undo goes on while an old photo stands that is not our chart', () => {
    expect(faseDeApagarSegueLi(desfazendo, [imagemVelha(902)])).toBe(true);
    expect(faseDeApagarSegueLi(desfazendo, dez)).toBe(false);
    const soChart = registro({
      fase: FASE_FOTOS_LI.desfazendo,
      antigas: [CHART.idLi],
      naLoja: [{ ...CHART, posicao: 9, principal: false }],
    });
    expect(faseDeApagarSegueLi(soChart, [{ id: CHART.idLi }])).toBe(false);
    expect(faseDeApagarSegueLi(registro({ antigas: VELHAS }), [imagemVelha(901)])).toBe(false);
  });
});

describe('recusadasDaListaLi', () => {
  it('the refused files of the list, in its order; one seen now, or of an older list, is none', () => {
    const [a, b, c] = ['arq-3', 'arq-1', 'arq-2'].map((arquivoId) => ({
      arquivoId,
      tabela: false,
    }));
    const r = registro({
      lista: [a!, b!, c!],
      novas: [{ arquivoId: 'arq-1', idLi: 61, tabela: false }],
      recusadas: ['arq-velho', 'arq-1', 'arq-2', 'arq-3'],
    });
    expect(recusadasDaListaLi(r, [])).toEqual(['arq-3', 'arq-1', 'arq-2']);
    expect(recusadasDaListaLi(r, [{ id: 61 }])).toEqual(['arq-3', 'arq-2']);
    expect(recusadasDaListaLi({ ...r, recusadas: [] }, [])).toEqual([]);
  });
});

describe('resultadoDasRecusadasLi', () => {
  const r = (fase: RegistroFotosLi['fase']) => registro({ fase });

  it('the new set goes on ⇒ `outras-na-loja`, whatever else stands', () => {
    expect(resultadoDasRecusadasLi(r(FASE_FOTOS_LI.completa), [imagemVelha(901)])).toBe(
      'outras-na-loja',
    );
    expect(resultadoDasRecusadasLi(r(FASE_FOTOS_LI.apagandoAntigas), [])).toBe('outras-na-loja');
  });

  it('a photo not ours stands ⇒ `antigas-mantidas`; NEAR-MISS only ours ⇒ `so-as-outras`', () => {
    expect(resultadoDasRecusadasLi(r(FASE_FOTOS_LI.mantida), [imagem(0), imagemVelha(901)])).toBe(
      'antigas-mantidas',
    );
    expect(resultadoDasRecusadasLi(r(FASE_FOTOS_LI.desfazendo), [imagem(0)])).toBe('so-as-outras');
  });

  it('a photo of our older list stands ⇒ `antigas-mantidas`; NEAR-MISS our old chart alone ⇒ `so-as-outras`', () => {
    const caso = (velha: FotoNaLojaLi) =>
      resultadoDasRecusadasLi(
        registro({ fase: FASE_FOTOS_LI.desfazendo, novas: [postada(0)], naLoja: [velha] }),
        [imagem(0), { id: velha.idLi }],
      );
    expect(caso(naLoja(5))).toBe('antigas-mantidas');
    expect(caso({ ...CHART, posicao: 9, principal: false })).toBe('so-as-outras');
  });

  it('only our chart, or nothing, stands ⇒ `sem-foto`', () => {
    const comChart = registro({
      fase: FASE_FOTOS_LI.mantida,
      novas: [CHART],
      naLoja: [],
    });
    expect(resultadoDasRecusadasLi(comChart, [{ id: CHART.idLi }])).toBe('sem-foto');
    expect(resultadoDasRecusadasLi(r(FASE_FOTOS_LI.mantida), [])).toBe('sem-foto');
  });
});
