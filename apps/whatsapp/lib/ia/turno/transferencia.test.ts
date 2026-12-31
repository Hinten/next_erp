import { describe, expect, it } from 'vitest';
import { motivoPelaMensagem } from './transferencia';

describe('motivoPelaMensagem', () => {
  it.each([
    ['quero falar com um atendente', 'pediuPessoa'],
    ['Posso conversar com alguém?', 'pediuPessoa'],
    ['me transfere pra um humano', 'pediuPessoa'],
    ['chama a gerente', 'pediuPessoa'],
    ['ATENDENTE!!', 'pediuPessoa'],
    ['Atendente, por favor', 'pediuPessoa'],
    ['quero uma pessoa', 'pediuPessoa'],
    ['quero ser atendido por uma pessoa', 'pediuPessoa'],
    ['quero meu dinheiro!!', 'reembolso'],
    ['vou processar', 'juridico'],
    ['falei com um advogado', 'juridico'],
    ['fui cobrado em dobro', 'contestacaoPagamento'],
    ['quero meu dinheiro de volta', 'reembolso'],
    ['pode estornar a compra', 'reembolso'],
    ['vou no Procon', 'juridico'],
    ['vou processar vocês', 'juridico'],
    ['cobraram duas vezes no cartão', 'contestacaoPagamento'],
    ['não reconheço essa compra', 'contestacaoPagamento'],
    ['apaguem meus dados', 'dadosPessoais'],
    ['tive uma alergia com o tecido', 'saudeOuSeguranca'],
    ['me machuquei com o zíper', 'saudeOuSeguranca'],
    ['tenho 12 anos', 'menorDeIdade'],
    ['isso é golpe?', 'suspeitaDeFraude'],
  ])('%j calls a person', (texto, motivo) => expect(motivoPelaMensagem([texto], [])).toBe(motivo));

  it.each([
    'quero uma camiseta para uma pessoa alta',
    'é para o meu gerente',
    'tem jaleco de médico?',
    'o tecido é antialérgico?',
    'quero devolver a calça',
    'como funciona a devolução?',
    'vocês já vão processar o pedido?',
    'meu filho tem 12 anos',
    'tenho 18 anos',
    'sou advogada e quero um blazer',
    'Pagamento 2 vezes sem juros?',
    'sou menor que ela, uso P',
    'tenho 5 anos na empresa',
    'tenho 10 anos de loja',
    'tem tamanho menor?',
    'qual o valor?',
    'tem camisa do São Jorge? falo daquela azul',
    '',
  ])('⚠️ NEAR-MISS: %j does not', (texto) => expect(motivoPelaMensagem([texto], [])).toBeNull());

  it('adds the words of the store, whole and without accents', () => {
    const palavras = ['Atacado', 'nota fiscal', ' '];
    expect(motivoPelaMensagem(['oi', 'vocês vendem no ATACADO?'], palavras)).toBe('pediuPessoa');
    expect(motivoPelaMensagem(['e a nota, fiscal?'], palavras)).toBe('pediuPessoa');
    expect(motivoPelaMensagem(['são atacados?'], palavras)).toBeNull();
    expect(motivoPelaMensagem(['nota do fiscal'], palavras)).toBeNull();
  });
});
