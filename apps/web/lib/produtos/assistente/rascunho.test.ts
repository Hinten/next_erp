import { act, renderHook } from '@testing-library/react';
import { useForm, type FieldValues } from 'react-hook-form';
import { describe, expect, it } from 'vitest';
import {
  gravarNoRascunho,
  lerDoRascunho,
  projetarCadastro,
  validarRascunho,
  valorDoRascunhoIgual,
} from './rascunho';

describe('product assistant form draft', () => {
  it('merges a description proposal into the draft and preserves siblings through undo', () => {
    const { result } = renderHook(() =>
      useForm<FieldValues>({
        defaultValues: {
          extraData: {
            descricao: 'Camiseta',
            marca: 'Marca real',
            googleMerchantData: { genero: 'unissex' },
          },
        },
      }),
    );
    act(() => gravarNoRascunho(result.current, 'extraData.descricao', 'Camiseta de gola redonda'));
    expect(result.current.getValues('extraData')).toEqual({
      descricao: 'Camiseta de gola redonda',
      marca: 'Marca real',
      googleMerchantData: { genero: 'unissex' },
    });
    act(() => gravarNoRascunho(result.current, 'extraData.descricao', 'Camiseta'));
    expect(result.current.getValues('extraData.marca')).toBe('Marca real');
    expect(result.current.getValues('extraData.descricao')).toBe('Camiseta');
  });

  it('projects unsaved values and omits marketplace data, link URLs, and identifier values', () => {
    const { result } = renderHook(() =>
      useForm<FieldValues>({
        defaultValues: {
          nome: 'Em edição',
          sku: 'interno-1',
          gtin: '123456789',
          mercadoLivre: { titulo: 'separado' },
          fotos: [{ url: 'https://private.example/file' }],
        },
      }),
    );
    act(() => result.current.setValue('nome', 'Camiseta em edição'));
    const cadastro = projetarCadastro(result.current);
    expect(cadastro.nome).toBe('Camiseta em edição');
    expect(cadastro.dados).toMatchObject({ 'Fotos cadastradas': 1, 'SKU informado': true });
    expect(JSON.stringify(cadastro)).not.toMatch(/interno-1|123456789|separado|private\.example/);
  });

  it('runs the ERP kit validation and ignores a staged price removal', () => {
    expect(
      validarRascunho({ nome: 'Kit', ehKit: true, precos: { lista: { _delete: true } } }, null),
    ).toEqual(['Um kit precisa de ao menos um componente.']);
  });

  it('accepts equal draft values and keeps near misses distinct for conflict and undo', () => {
    expect(valorDoRascunhoIgual({ keyWords: ['01'] }, { keyWords: ['01'] })).toBe(true);
    expect(valorDoRascunhoIgual({ keyWords: ['01'] }, { keyWords: ['1'] })).toBe(false);
  });

  it('preserves the entire price list ID when a legacy ID contains a dot', () => {
    const { result } = renderHook(() =>
      useForm<FieldValues>({
        defaultValues: {
          precos: {
            'loja.sp': { valor: 20 },
            loja: { valor: 30 },
          },
        },
      }),
    );
    expect(lerDoRascunho(result.current, 'precos.loja.sp')).toEqual({ valor: 20 });
    act(() => gravarNoRascunho(result.current, 'precos.loja.sp', { valor: 25 }));
    expect(result.current.getValues('precos')).toEqual({
      'loja.sp': { valor: 25 },
      loja: { valor: 30 },
    });
  });
});
