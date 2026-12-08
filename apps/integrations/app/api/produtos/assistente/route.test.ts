import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { PERM } from '@delfrance/auth';
import type { GenerateFn } from '@delfrance/ai/admin';
import {
  CONFIG_IA_MODELO_PADRAO,
  CONFIG_IA_PRODUTO_DOC_ID,
  configIaSchema,
  type ProdutoAssistenteRequest,
} from '@delfrance/schemas';

const h = vi.hoisted(() => ({
  verify: vi.fn(),
  config: vi.fn(),
  search: vi.fn(),
  generate: vi.fn<GenerateFn>(),
}));

vi.mock('@/lib/auth/verifyCaller', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/verifyCaller')>()),
  verifyCaller: h.verify,
}));
vi.mock('@/lib/firebase/admin', () => ({ getAdminFirestore: () => ({}) }));
vi.mock('@delfrance/ai/admin', async (importActual) => ({
  ...(await importActual<typeof import('@delfrance/ai/admin')>()),
  loadConfigIa: h.config,
  createVertexGenerateFn: () => h.generate,
  createVertexListModelsFn: () => async () => [],
  pesquisarComVertex: h.search,
}));

import { POST } from './route';
import { POST as pesquisar } from './pesquisa/route';
import { GET as modelos } from './modelos/route';

const URL = 'http://localhost:3001/api/produtos/assistente';

function request(input: unknown, endpoint = URL): Request {
  return new Request(endpoint, { method: 'POST', body: JSON.stringify(input) });
}

const input: ProdutoAssistenteRequest = {
  pedido: 'Revise o nome e preencha os dados confirmados.',
  cadastro: {
    nome: 'CAMISETA',
    descricao: 'Camiseta azul, manga curta.',
    dados: { pesoBrutoKg: 0.3 },
  },
  confirmados: { pesoLiquidoKg: 0.2 },
};

function proposta(campo: string, valor: string, fonte: string, trecho: string) {
  return { campo, valores: [valor], motivo: 'Dados do produto', evidencias: [{ fonte, trecho }] };
}

beforeEach(() => {
  vi.resetAllMocks();
  h.verify.mockResolvedValue({ caller: { uid: 'operador' } });
  h.config.mockResolvedValue(configIaSchema.parse({}));
  h.generate.mockResolvedValue({ resposta: 'Cadastro revisado.' });
});

describe('assistente de cadastro de produto', () => {
  it('requires both product permissions before reading settings or calling the model', async () => {
    h.verify.mockResolvedValue({ error: NextResponse.json({}, { status: 403 }) });
    const req = request(input);
    expect((await POST(req)).status).toBe(403);
    expect(h.verify).toHaveBeenCalledWith(req, PERM.produto.read | PERM.produto.write);
    expect(h.config).not.toHaveBeenCalled();
    expect(h.generate).not.toHaveBeenCalled();
  });

  it('uses the product assistant settings and accepts only grounded draft changes', async () => {
    h.generate.mockResolvedValueOnce({
      resposta: 'Revise as alterações.',
      sugestoes: [
        proposta(
          'nome',
          'Camiseta azul de manga curta',
          'cadastro.descricao',
          'Camiseta azul, manga curta.',
        ),
        proposta('nome', 'Camiseta azul', 'cadastro.descricao', 'Camiseta azul'),
        proposta(
          'descricao',
          'Camiseta azul com 10 botões.',
          'cadastro.descricao',
          'Camiseta azul',
        ),
        proposta('metaDescricao', 'Camiseta azul', 'pesquisa.fonte', 'Camiseta azul'),
        proposta('marca', 'Marca externa', 'cadastro.descricao', 'Camiseta azul'),
        proposta('pesoLiquidoKg', '0.2', 'confirmados.pesoLiquidoKg', '0.2'),
        proposta('pesoBrutoKg', '0.5', 'confirmados.pesoLiquidoKg', '0.2'),
      ],
      acoes: { precos: 'abrir', kit: [{ nome: 'Camiseta', quantidade: '2' }] },
    });
    h.generate.mockResolvedValueOnce({ aprovados: ['nome'] });
    const res = await POST(request(input));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(h.config).toHaveBeenCalledWith({}, CONFIG_IA_PRODUTO_DOC_ID);
    const geracao = h.generate.mock.calls[0]?.[0].request;
    expect(geracao?.text).toContain('CAMISETA');
    expect(geracao?.responseSchema).toMatchObject({
      required: ['resposta'],
      properties: { sugestoes: { type: 'array' } },
    });
    // The staging model rejected nested array bounds. The wire parser owns those limits.
    expect(JSON.stringify(geracao?.responseSchema)).not.toContain('"maxItems"');
    expect(await res.json()).toMatchObject({
      sugestoes: [
        { campo: 'nome', valor: 'Camiseta azul de manga curta' },
        { campo: 'pesoLiquidoKg', valor: 0.2 },
      ],
      pendencias: [expect.stringContaining('foram descartadas')],
      acoes: [
        { tipo: 'precos' },
        { tipo: 'kit', componentes: [{ nome: 'Camiseta', quantidade: 2 }] },
      ],
    });
  });

  it('withholds invented material even when the first pass quotes a real draft fact', async () => {
    h.generate.mockResolvedValueOnce({
      resposta: 'Revise a descrição.',
      sugestoes: [
        proposta('nome', 'Camiseta azul', 'cadastro.descricao', 'Camiseta azul'),
        proposta('descricao', 'Camiseta azul de algodão.', 'cadastro.descricao', 'Camiseta azul'),
        proposta(
          'metaDescricao',
          'Camiseta azul de manga curta. Lavar à mão.',
          'confirmados.observacoes',
          'Lavar à mão.',
        ),
      ],
    });
    h.generate.mockResolvedValueOnce({ aprovados: ['nome'] });
    const res = await POST(request({ ...input, confirmados: { observacoes: 'Lavar à mão.' } }));
    expect(await res.json()).toMatchObject({
      sugestoes: [{ campo: 'nome', valor: 'Camiseta azul' }],
      pendencias: [expect.stringContaining('foram descartadas')],
    });
    const verificacao = h.generate.mock.calls[1]?.[0].request;
    expect(verificacao?.images).toEqual([]);
    expect(JSON.parse(verificacao!.text)).toEqual([
      { campo: 'nome', valor: 'Camiseta azul', trechos: ['Camiseta azul'] },
      { campo: 'descricao', valor: 'Camiseta azul de algodão.', trechos: ['Camiseta azul'] },
      {
        campo: 'metaDescricao',
        valor: 'Camiseta azul de manga curta. Lavar à mão.',
        trechos: ['Lavar à mão.'],
      },
    ]);
  });

  it('drops free text when verification has no valid approvals and keeps exact structured confirmations', async () => {
    h.generate.mockResolvedValueOnce({
      resposta: 'Confirme as alterações.',
      sugestoes: [
        proposta('nome', 'Camiseta azul', 'cadastro.descricao', 'Camiseta azul'),
        proposta('pesoLiquidoKg', '0.2', 'confirmados.pesoLiquidoKg', '0.2'),
      ],
    });
    h.generate.mockResolvedValueOnce({ aprovados: ['precos'] });
    const res = await POST(request(input));
    expect(await res.json()).toMatchObject({
      sugestoes: [{ campo: 'pesoLiquidoKg', valor: 0.2 }],
      pendencias: [expect.stringContaining('foram descartadas')],
    });
  });

  it('keeps the saved draft untouched when the confirmed weights disagree', async () => {
    h.generate.mockResolvedValue({
      resposta: 'Confirme os pesos.',
      sugestoes: [proposta('pesoLiquidoKg', '0.4', 'confirmados.pesoLiquidoKg', '0.4')],
    });
    const res = await POST(request({ ...input, confirmados: { pesoLiquidoKg: 0.4 } }));
    expect(await res.json()).toMatchObject({
      sugestoes: [],
      pendencias: [expect.stringContaining('acima do peso bruto')],
    });
    expect(h.generate).toHaveBeenCalledTimes(1);
  });

  it('rejects changes outside the general product editor', async () => {
    h.generate.mockResolvedValue({
      resposta: 'Alterado.',
      sugestoes: [proposta('integracoesComProduto', 'externo', 'cadastro.nome', 'CAMISETA')],
    });
    expect((await POST(request(input))).status).toBe(502);
  });

  it('rejects bytes that do not match the claimed photo type before invoking Vertex', async () => {
    const res = await POST(
      request({ ...input, fotos: [{ mimeType: 'image/jpeg', base64: 'cG5n' }] }),
    );
    expect(await res.json()).toMatchObject({ code: 'AI_FOTO_INVALIDA' });
    expect(h.generate).not.toHaveBeenCalled();
  });

  it('declines both paid actions when the assistant is disabled', async () => {
    h.config.mockResolvedValue(configIaSchema.parse({ ativo: false }));
    expect((await POST(request(input))).status).toBe(409);
    expect((await pesquisar(request({ consulta: 'Camiseta azul' }))).status).toBe(409);
    expect(h.generate).not.toHaveBeenCalled();
    expect(h.search).not.toHaveBeenCalled();
  });

  it('offers the current product model and its instructions in settings', async () => {
    const req = new Request(`${URL}/modelos`);
    const res = await modelos(req);
    expect(h.verify).toHaveBeenCalledWith(req, PERM.integracao.read);
    expect(await res.json()).toMatchObject({
      agente: CONFIG_IA_PRODUTO_DOC_ID,
      promptPadrao: expect.stringContaining('cadastro geral'),
      efetivo: { modelo: CONFIG_IA_MODELO_PADRAO },
    });
  });
});

describe('pesquisa pública', () => {
  it('takes a public query without passing product drafts or invoking the editor model', async () => {
    const payload = {
      resposta: 'Exemplos de camisetas.',
      fontes: [{ titulo: 'Loja', url: 'https://loja.example/' }],
      sugestoesHtml: '<div>Pesquisa</div>',
    };
    h.search.mockResolvedValue(payload);
    const res = await pesquisar(request({ consulta: 'Camiseta azul' }));
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual(payload);
    expect(h.search).toHaveBeenCalledWith({
      modelo: CONFIG_IA_MODELO_PADRAO,
      consulta: 'Camiseta azul',
      signal: expect.any(AbortSignal),
    });
    expect(h.generate).not.toHaveBeenCalled();

    const acidental = await pesquisar(
      request({ consulta: 'Camiseta azul', cadastro: input.cadastro }),
    );
    expect(acidental.status).toBe(400);
    expect(h.search).toHaveBeenCalledTimes(1);
  });

  it('returns an error if the model answers without accompanying search metadata', async () => {
    h.search.mockResolvedValue({
      resposta: 'Talvez tenha algumas opções.',
      fontes: [],
      sugestoesHtml: '',
    });
    const res = await pesquisar(request({ consulta: 'Camiseta azul' }));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: 'AI_PESQUISA_SEM_FONTES' });
  });
});
