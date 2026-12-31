import { describe, expect, it } from 'vitest';
import { mascararDadosPessoais } from './mascararDadosPessoais';

const m = (texto: string): string => mascararDadosPessoais(texto).texto;

// Every value below is synthetic: check digits are computed, nobody owns them.
describe('mascararDadosPessoais — what must disappear', () => {
  it.each([
    ['meu cpf é 529.982.247-25', 'meu cpf é [CPF]'],
    ['52998224725', '[CPF]'],
    ['529 982 247 25 obrigada', '[CPF] obrigada'],
    ['529.982.247 - 25', '[CPF]'],
    ['cpf 529.982.247-26', 'cpf [CPF]'], // punctuated, wrong check digit
    ['comprei 10 529.982.247-25', 'comprei 10 [CPF]'],
    ['CNPJ 11.222.333/0001-81', 'CNPJ [CNPJ]'],
    ['11222333000181', '[CNPJ]'],
    ['12.ABC.345/01DE-35', '[CNPJ]'],
    ['cnpj 11.222.333 / 0001 - 81', 'cnpj [CNPJ]'],
    ['cpf 529,982,247-25', 'cpf [CPF]'],
    ['cpf 529 982\n247 25', 'cpf [CPF]'],
    ['cpf 529.982', 'cpf [CPF]'], // unfinished, but labelled
    ['rg MG 1234567', 'rg MG [RG]'],
    ['agencia 1234 conta 56789-0', 'agencia [BANCO] conta [BANCO]'],
    ['minha senha é gatinho22', 'minha senha é [SENHA]'],
    ['codigo de segurança 987', 'codigo de segurança [CARTAO]'],
    ['maria arroba gmail ponto com', '[EMAIL]'],
    ['maria@gmail', '[EMAIL]'],
    ['maria@gmail,com', '[EMAIL]'],
    ['chave 123e4567e89b12d3a456426614174000', 'chave [PIX]'],
    ['nasci em 01/02/90', 'nasci em [DATA]'],
    ['instagram.com/maria.silva', '[LINK]'],
    ['insta: maria.silva', 'insta: [USUARIO]'],
    ['pedido número 12345', 'pedido número [PEDIDO]'],
    ['fone 11 34 56 78 90', 'fone [TELEFONE]'],
    ['RG 12.345.678-9', 'RG [RG]'],
    ['4111 1111 1111 1111 val 12/29', '[CARTAO] val 12/29'],
    ['me manda no maria.s@exemplo.com.br', 'me manda no [EMAIL]'],
    ['maria @ gmail.com', '[EMAIL]'],
    ['pix 123e4567-e89b-12d3-a456-426614174000', 'pix [PIX]'],
    ['olha https://loja.exemplo.com/p?token=abc', 'olha [LINK]'],
    ['wa.me/5511987654321', '[LINK]'],
    ['nasci em 01/02/1990', 'nasci em [DATA]'],
    ['cep 01310-100', 'cep [CEP]'],
    ['meu cep é 01310100', 'meu cep é [CEP]'],
    ['rastreio BR123456789BR?', 'rastreio [RASTREIO]?'],
    ['meu pedido é o 98765', 'meu pedido é o [PEDIDO]'],
    ['pedido #12345', 'pedido #[PEDIDO]'],
    ['segue meu insta @maria.silva', 'segue meu insta [USUARIO]'],
    ['chave 35260111222333000181550010000012341000012345', 'chave [NUMERO]'],
  ])('%s', (texto, esperado) => {
    expect(m(texto)).toBe(esperado);
  });

  it.each([
    '(11) 98765-4321',
    '11987654321',
    '11 98765 4321',
    '+55 11 98765-4321',
    '5511987654321',
    '011 98765-4321',
    '(11)3456-7890',
    '98765-4321',
    '3456-7890',
    '+351 912 345 678',
    '+1 (305) 555-0123',
    '11 98765\u20114321',
    '11\u00a098765\u20134321',
    '(11) 98765\n4321',
    'onze nove oito sete meia cinco quatro três dois um',
  ])('phone %s', (texto) => {
    expect(m(`liga no ${texto} por favor`)).toBe('liga no [TELEFONE] por favor');
  });

  it('two phones in a row are two phones, not a card and a leftover', () => {
    for (const sep of [' ', '/', ' / ', ' - ', ', ']) {
      for (let i = 0; i < 200; i += 1) {
        const n = String(20_000_000 + i * 390_017);
        const texto = `11 9${n.slice(0, 4)}-${n.slice(4)}${sep}21 98765-4321`;
        expect(m(texto)).not.toMatch(/\d{3}/);
      }
    }
  });

  it.each([
    'moro na rua augusta\nnumero 1200 apto 45',
    'Av.Brasil 500',
    'r das flores 123',
    'al santos 1000',
    'SQN 210 bloco B apto 305',
    'qd 5 lt 12 setor bueno',
    'residencial das palmeiras torre 2 ap 304',
    'moro na rua augusta',
    'endereço rua das flores 123\ncasa 2\ncentro\nitu sp',
    'pça da sé, 10',
  ])('address %s', (texto) => {
    const saida = m(texto);
    expect(saida).toContain('[ENDERECO]');
    expect(saida).not.toMatch(/\d|augusta|brasil|flores|santos|palmeiras|centro|itu|sé/i);
  });

  it('a pasted PIX payload and a shared contact disappear whole', () => {
    const pix =
      '00020126360014BR.GOV.BCB.PIX\n0114+55119876543215204000053039865802BR5913ANA SOUZA6009SAO PAULO62070503***6304ABCD';
    expect(m(`segue ${pix} ok`)).toBe('segue [PIX] ok');
    expect(m('Contato compartilhado:\nAna Souza · +55 11 98765-4321')).toBe(
      'Contato compartilhado:\n[CAMPO]',
    );
  });

  it('street addresses go to the end of the line, complement included', () => {
    expect(m('Rua das Flores, 123 apto 4 bloco B\npode ser hoje?')).toBe(
      'Rua [ENDERECO]\npode ser hoje?',
    );
    expect(m('moro na av paulista 1000')).toBe('moro na av [ENDERECO]');
    expect(m('R. Augusta')).toBe('R. [ENDERECO]');
  });

  it('the value of a filled-in form line, keeping its label', () => {
    expect(m('Nome completo: ana souza\nBairro: centro\n*Cidade:* recife')).toBe(
      'Nome completo: [CAMPO]\nBairro: [CAMPO]\n*Cidade:* [CAMPO]',
    );
  });

  it.each([
    ['Nome completo:\nana souza\nCPF:\n529.982.247-25', 'Nome completo:\n[CAMPO]\nCPF:\n[CPF]'],
    ['1- Nome: ana souza', '1- Nome: [CAMPO]'],
    ['📍Endereço: das flores, 123', '📍Endereço: [ENDERECO]'],
    ['_Nome:_ ana souza', '_Nome:_ [CAMPO]'],
    ['Quem recebe: ana', 'Quem recebe: [CAMPO]'],
    // The blank form the store sends teaches what it asks for.
    ['Nome:\nCPF:\nEndereço:', 'Nome:\nCPF:\nEndereço:'],
  ])('forms: %s', (texto, esperado) => {
    expect(m(texto)).toBe(esperado);
  });

  it.each([
    ['me chamo ana souza', 'me chamo [NOME]'],
    ['aqui é a ana quero uma calça', 'aqui é a [NOME] quero uma calça'],
    ['BOM DIA CARLOS', 'BOM DIA [NOME]'],
    ['aqui é a ana', 'aqui é a [NOME]'],
    ['Oi, sou a Ana Souza', 'Oi, sou a [NOME]'],
    ['SOU A ANA', 'SOU A [NOME]'],
    ['Boa tarde Carlos, tudo bem?', 'Boa tarde [NOME], tudo bem?'],
  ])('introduced names: %s', (texto, esperado) => {
    expect(m(texto)).toBe(esperado);
  });

  // Every one of these left something in clear once.
  it.each([
    [
      'Nome - Paulo Mendes\nRua - Dom Pedro\nNúmero - 845\nBairro - Jardim Europa\nCidade - Londrina\nCEP - 86010-200\nCPF - 529.982.247-25',
      'Nome - [CAMPO]\nRua - [CAMPO]\nNúmero - [ENDERECO]\nBairro - [CAMPO]\nCidade - [CAMPO]\nCEP - [CEP]\nCPF - [CPF]',
    ],
    [
      'NOME CARLOS LIMA\nCPF 70690837852\nRUA MARECHAL DEODORO 630\nBAIRRO CENTRO\nCIDADE CURITIBA\nCEP 78684380\nTEL 47985314155',
      'NOME [CAMPO]\nCPF [CPF]\nRUA [ENDERECO]\nBAIRRO [CAMPO]\nCIDADE [CAMPO]\nCEP [CEP]\nTEL [TELEFONE]',
    ],
    [
      'Oi, segue: Nome: Paulo Mendes Bairro: Jardim Europa Cidade: Londrina',
      'Oi, segue: Nome: [CAMPO] Bairro: [CAMPO] Cidade: [CAMPO]',
    ],
    ['CPF: 551.111.592-40 Endereço: Dom Pedro 845', 'CPF: [CPF] Endereço: [ENDERECO]'],
    ['Dados: nome: Paulo Mendes, cpf: 472.639.415-03', 'Dados: nome: [CAMPO], cpf: [CPF]'],
    ['Segue meu endereço: Dom Pedro 845 Jardim Europa Londrina', 'Segue meu endereço: [ENDERECO]'],
    ['Endereço Dom Pedro 845 CEP 94440-321', 'Endereço [ENDERECO]'],
    ['Endereço - Dom Pedro 845', 'Endereço - [ENDERECO]'],
    [
      'Destinatário: Carlos Lima\nEnd: Marechal Deodoro 630',
      'Destinatário: [CAMPO]\nEnd: [ENDERECO]',
    ],
    ['Endereço de entrega\nDom Pedro, 845\nCentro', 'Endereço de entrega\n[ENDERECO]\nCentro'],
    ['o endereço da empresa é dom pedro 845 londrina', 'o endereço da empresa é [ENDERECO]'],
    ['Marechal Deodoro nº 630, Centro, Curitiba/PR', '[ENDERECO]'],
    ['é na Getúlio Vargas, 2300 sala 12', 'é na [ENDERECO]'],
    ['nosso fixo é (21) 2019-2030', 'nosso fixo é [TELEFONE]'],
    ['whats (21) 2019-2030', 'whats [TELEFONE]'],
    ['(11) 92019-1987', '[TELEFONE]'],
    ['971731970 - 2024', '[NUMERO]'],
    ['961121970 1985', '[NUMERO]'],
    ['me liga 961122500 1000 camisas', 'me liga [NUMERO] camisas'],
    ['47 98172 1026-marcia-reis14@hotmail.com', '[EMAIL]'],
    ['83 99440 9964_marcia-reis32@gmail.com', '[EMAIL]'],
    ['61 98715 5220...joaop17@hotmail.com', '[EMAIL]'],
    ['4991 0426 5415 0627-joaop31@construtoraalfa.com.br', '[EMAIL]'],
    ['16754 420-carlos_lima59@construtoraalfa.com.br', '[EMAIL]'],
    ['joaop36@gmail.com-34.021.559/0002-09', '[EMAIL]-[CNPJ]'],
    ['joao.silva.11987654321@gmail.com', '[EMAIL]'],
    [
      'Titular: Paulo Mendes\nBanco: Itaú\nAg: 0123\nCC: 12.345-6\nCPF: 529.982.247-25',
      'Titular: [CAMPO]\nBanco: Itaú\nAg: [BANCO]\nCC: [BANCO]\nCPF: [CPF]',
    ],
    ['conta 12.345-6', 'conta [BANCO]'],
    ['Agência/Conta: 0123/12345-6', 'Agência/Conta: [BANCO]'],
    ['conta corrente é 12345-6', 'conta corrente é [BANCO]'],
    ['conta corrente número 12345-6', 'conta corrente número [BANCO]'],
    ['agência é 0123', 'agência é [BANCO]'],
    ['conta corrente nº 123.456-7', 'conta corrente nº [BANCO]'],
    ['c/c 12.345-6', 'c/c [BANCO]'],
    ['conta do banco do brasil 12345-6', 'conta do banco do brasil [BANCO]'],
    ['Conta (corrente): 12345-6', 'Conta (corrente): [BANCO]'],
    ['Agência Itaú 0123', 'Agência Itaú [BANCO]'],
    ['Cta. corrente 12345-6', 'Cta. corrente [BANCO]'],
    ['paulo_mendes@hotmailcom', '[EMAIL]'],
    ['carloslima82@gmailcom', '[EMAIL]'],
    ['financeiro arroba mendes ponto com', '[EMAIL]'],
    ['financeiro arroba mendes.com.br', '[EMAIL]'],
    ['carloslima82 arroba construtoraalfa ponto com ponto br', '[EMAIL]'],
    ['paulo_mendes@mendes,com,br', '[EMAIL]'],
    ['financeiro@construtoraalfa .com.br', '[EMAIL]'],
    ['paulo ponto mendes arroba gmail ponto com', '[EMAIL]'],
    ['paulo_mendes@ig', '[EMAIL]'],
    ['Cliente: Carlos Lima\nTelefone: (96) 97993-1526', 'Cliente: [CAMPO]\nTelefone: [TELEFONE]'],
    ['Titular: Carlos Lima\nCPF: 324.534.378-79', 'Titular: [CAMPO]\nCPF: [CPF]'],
    ['Favorecido: Carlos Lima\nCPF 628.916.929-77', 'Favorecido: [CAMPO]\nCPF [CPF]'],
    ['Empresa: Construtora Alfa Ltda\nCNPJ: 93709596000184', 'Empresa: [CAMPO]\nCNPJ: [CNPJ]'],
    ['Comprador: Paulo Mendes', 'Comprador: [CAMPO]'],
    ['Quem vai receber é Paulo Mendes', 'Quem vai receber é [NOME]'],
    ['Referência: ao lado do mercado Bom Preço', 'Referência: [CAMPO]'],
    ['meus numeros 98133-5560 97116-7494', 'meus numeros [TELEFONE]'],
    ['98133-5560 / 97116-7494', '[TELEFONE] / [TELEFONE]'],
    ['97040-5546/983732159', '[TELEFONE]/[NUMERO]'],
    ['98887-5583 / 39426933', '[TELEFONE] / [NUMERO]'],
    ['cartão sus 700 1234 5678 9012', 'cartão sus [NUMERO]'],
    ['cns 898 0012 3456 7890', 'cns [NUMERO]'],
    ['chave nfe 3526 0111 2223 3300 0181 5500 1000 0000 1234 1000 0123 45', 'chave nfe [NUMERO]'],
    ['3782 8224 6310 005', '[NUMERO]'],
    ['00351 912 345 678', '[TELEFONE]'],
    ['a senha do portão é 4321', 'a senha do portão é [SENHA]'],
    ['senha do wifi: casanova22', 'senha do wifi: [SENHA]'],
    ['senha do cartao 4321', 'senha do cartao [SENHA]'],
    ['usuario: carlos82\nsenha: alfaomega', 'usuario: carlos82\nsenha: [SENHA]'],
    ['senha - 4321', 'senha - [SENHA]'],
    ['código que chegou no sms 482913', 'código que chegou no sms [SENHA]'],
    ['codigo de verificação 482913', 'codigo de verificação [SENHA]'],
    ['93616 110\n44195649', '[CEP]\n[NUMERO]'],
    ['58.317-917 - 96001-4332', '[CEP] - [TELEFONE]'],
    ['968323754 - 17.963-078', '[NUMERO] - [CEP]'],
    ['983612759 32.830.565-6', '[NUMERO] [RG]'],
    ['97684-241 36124597', '[CEP] [NUMERO]'],
    ['comprei 10 529.982.247-25', 'comprei 10 [CPF]'],
    ['rg 12,345,678-9', 'rg [RG]'],
    ['rg MG 12,345,678', 'rg MG [RG]'],
    ['cpf 529,982,247-26', 'cpf [CPF]'],
    ['cpf 529|982|247|25', 'cpf [CPF]'],
    ['cnpj 11,222,333/0001-82', 'cnpj [CNPJ]'],
    ['4406 6054 7026 5024 08/29 123', '[CARTAO] 08/29 [CARTAO]'],
    ['cartão 4284547091337419 val 0829 cod 123', 'cartão [CARTAO] val 0829 cod [CARTAO]'],
    [
      'o numero do cartao é 4666 3274 5936 9207, vence 08/29, codigo 987',
      'o numero do cartao é [CARTAO], vence 08/29, codigo [CARTAO]',
    ],
    ['cvv do cartao 345', 'cvv do cartao [CARTAO]'],
    ['4111 1111 1111 1111 val 12/29', '[CARTAO] val 12/29'],
    ['insta @maria.silva', 'insta [USUARIO]'],
    ['insta:@maria.silva', 'insta:[USUARIO]'],
    ['nome do cliente Marcos Vieira cpf 529.982.247-25', 'nome do cliente [NOME] cpf [CPF]'],
    ['nome do titular\n529.982.247-25', 'nome do titular\n[CPF]'],
    ['Nome Marcelo Dutra rg 12.345.678-9', 'Nome [NOME] rg [RG]'],
    [
      'Oi, segue meus dados\nNome Marcelo Dutra\nCpf 529.982.247-25\nTel 43 99811-2233',
      'Oi, segue meus dados\nNome [CAMPO]\nCpf [CPF]\nTel [TELEFONE]',
    ],
    [
      'CPF 529.982.247-25\nNOME MARCOS VIEIRA\nNASC 12/03/1987',
      'CPF [CPF]\nNOME [CAMPO]\nNASC [DATA]',
    ],
    ['nome marcelo dutra\ncpf 529.982.247-25', 'nome [CAMPO]\ncpf [CPF]'],
    ['Nome Marcelo Dutra cpf 529.982.247-25 rua Bahia 455', 'Nome [NOME] cpf [CPF] rua [ENDERECO]'],
    ['Nome Marcelo Dutra\n529.982.247-25', 'Nome [NOME]\n[CPF]'],
    ['Nome Marcelo Dutra\nTelefone 43 99811-2233', 'Nome [CAMPO]\nTelefone [TELEFONE]'],
    [
      'Fernanda Teixeira\n529.982.247-25\nRua Tiradentes 334\nSão Judas\nPiracicaba SP\n13416-200',
      '[NOME]\n[CPF]\nRua [ENDERECO]\n[CEP]',
    ],
    ['Marcelo Dutra - 529.982.247-25', '[NOME] - [CPF]'],
    ['Marcelo Dutra, 529.982.247-25, 43 99811-2233', '[NOME], [CPF], [TELEFONE]'],
    ['MARCELO DUTRA\nCPF 529.982.247-25\nRG 12.345.678-9', '[NOME]\nCPF [CPF]\nRG [RG]'],
    ['Fernanda Teixeira\n11222333000181', '[NOME]\n[CNPJ]'],
    ['Marcelo Dutra cpf 529.982.247-25', '[NOME] cpf [CPF]'],
    ['marcelo dutra\n529.982.247-25', '[NOME]\n[CPF]'],
    ['Quem vai retirar é o João Batista, rg 76.543.210-9', 'Quem vai retirar é o [NOME], rg [RG]'],
    ['quem vai buscar é o joao batista cpf 529.982.247-25', 'quem vai buscar é o [NOME] cpf [CPF]'],
    ['entregar pra Cleusa, tel 43 99811-2233', 'entregar pra [NOME], tel [TELEFONE]'],
    ['manda pra Beatriz Ferraz rua piaui 12', 'manda pra [NOME] rua [ENDERECO]'],
    ['Quem vai receber é minha mãe Cleusa', 'Quem vai receber é minha [NOME]'],
    ['pode deixar com o porteiro Valdir', 'pode deixar com o [NOME]'],
    ['Quem retira é Marcos Vieira', 'Quem retira é [NOME]'],
    ['r são joão, 45', 'r [ENDERECO]'],
    ['endereço são joão 45', 'endereço [ENDERECO]'],
    ['jardim são paulo 45', 'jardim [ENDERECO]'],
    ['rua são joão 45', 'rua [ENDERECO]'],
    ['Rua São João', 'Rua [ENDERECO]'],
    ['R São Paulo 455', 'R [ENDERECO]'],
    [
      'Rua Tiradentes, 334\nBairro São Judas\nPiracicaba - SP\nCep 13416-200',
      'Rua [ENDERECO]\nCep [CEP]',
    ],
    ['Rua Bahia 455\nBoa Vista\nRecife PE\n50050-100', 'Rua [ENDERECO]\n[CEP]'],
    ['Rua Bahia, 455\nVila Nova\nLondrina\nPR', 'Rua [ENDERECO]'],
    [
      'tá em nome do meu esposo anderson ferraz cpf 529.982.247-25',
      'tá em nome do meu esposo [NOME] cpf [CPF]',
    ],
    ['no nome da minha mãe Cleusa Dutra', 'no nome da minha mãe [NOME]'],
    ['o nome dele é marcelo dutra', 'o nome dele é [NOME]'],
    ['nome do cliente Marcos Vieira', 'nome do cliente [NOME]'],
    ['nome do funcionário Pedro Vieira tamanho G', 'nome do funcionário [NOME] tamanho G'],
    ['nome da criança Pedro Vieira', 'nome da criança [NOME]'],
    ['nome do aluno Pedro Vieira', 'nome do aluno [NOME]'],
    ['o nome é Pedro Vieira', 'o nome é [NOME]'],
    ['em nome de Marcos Vieira', 'em nome de [NOME]'],
    ['CPF: ***.982.247-**', 'CPF: [CPF]'],
    ['•••.982.247-••', '[CPF]'],
    ['Pagador: ANDERSON FERRAZ', 'Pagador: [CAMPO]'],
    ['Beneficiário: Anderson Ferraz', 'Beneficiário: [CAMPO]'],
    ['Titular do cartão: ANDERSON FERRAZ', 'Titular do cartão: [CAMPO]'],
    ['Titular da conta: ANDERSON FERRAZ', 'Titular da conta: [CAMPO]'],
    ['Remetente: Marcelo Dutra', 'Remetente: [CAMPO]'],
    ['Solicitante: Marcos Vieira', 'Solicitante: [CAMPO]'],
    ['Aluno: Pedro Vieira', 'Aluno: [NOME]'],
    ['Funcionário: Lucas Ferraz tam G', 'Funcionário: [NOME] tam G'],
    ['Entregar para: Cleusa Dutra', 'Entregar para: [NOME]'],
    ['Retirada: Lucas Ferraz CPF 529.982.247-25', 'Retirada: [NOME] CPF [CPF]'],
    ['aqui e a luciana da escola', 'aqui e a [NOME]'],
    ['Bom dia aqui e a Luciana', 'Bom dia aqui e a [NOME]'],
    ['oi aqui e o Marcos, tudo bem', 'oi aqui e o [NOME], tudo bem'],
    ['Oi é a Luciana, tudo bem?', 'Oi é a [NOME], tudo bem?'],
    ['Quem fala é a Luciana', 'Quem fala é a [NOME]'],
    ['Falar com Luciana', 'Falar com [NOME]'],
    ['fala com a Luciana', 'fala com a [NOME]'],
    ['falar com a Luciana', 'falar com a [NOME]'],
    ['aqui é a esposa do Carlos', 'aqui é a [NOME]'],
    ['aqui é o marido da Fernanda', 'aqui é o [NOME]'],
    ['em nome da professora Ana Souza', 'em nome da [NOME]'],
    ['Sou Enfermeira Ana Souza', 'Sou [NOME]'],
    ['Sou o porteiro Valdir', 'Sou o [NOME]'],
    ['em nome da minha mãe Cleusa', 'em nome da minha mãe [NOME]'],
    ['EMPRESA TRANSPORTADORA ALFA\nCNPJ 11.222.333/0001-81', 'EMPRESA [CAMPO]\nCNPJ [CNPJ]'],
    ['estou na rua, augusta 120', 'estou na rua, [ENDERECO]'],
    ['moro na rua com nome de santo 45', 'moro na rua [ENDERECO]'],
    ['moro na rua augusta, preciso de 10 camisas', 'moro na rua [ENDERECO], preciso de 10 camisas'],
    ['moro na rua boa vista 100', 'moro na rua [ENDERECO]'],
    ['Contato: com Ana', 'Contato: [CAMPO]'],
    ['Contato: o Marcos', 'Contato: [CAMPO]'],
    ['Endereço: o mesmo, Dom Pedro 845', 'Endereço: [CAMPO]'],
    ['Contato: depois das 18h com Marcos', 'Contato: [CAMPO]'],
    ['Edifício Comercial Alfa 120', 'Edifício [ENDERECO]'],
    ['residencial das palmeiras 120 porteiro Valdir', 'residencial [ENDERECO]'],
    ['ref 1020 11 98 76 54 32', 'ref [NUMERO]'],
    ['altura 170 tel 11 98765 4321', 'altura 170 tel [TELEFONE]'],
    ['r são joão batista 45', 'r [ENDERECO]'],
  ])('found in review: %s', (texto, esperado) => {
    expect(m(texto)).toBe(esperado);
  });

  it('known names, by any of their words, whatever the case or accent', () => {
    const nomes = [
      { rotulo: 'CLIENTE', nomes: ['José da Conceição', null] },
      { rotulo: 'ATENDENTE', nomes: ['Bia Lima'] },
    ];
    expect(mascararDadosPessoais('jose! aqui a BIA. É José da Conceição?', { nomes }).texto).toBe(
      '[CLIENTE]! aqui a [ATENDENTE]. É [CLIENTE]?',
    );
  });

  it.each([
    // A name that is a street word must not switch the address rule off.
    ['moro na Avenida Getulio Vargas 2300', 'Avenida Modas', 'moro na Avenida [ENDERECO]'],
    ['Rua Dom Pedro 845', 'Lanchonete da Rua', 'Rua [ENDERECO]'],
    ['rg do paulo 123.456', 'Paulo Mendes', 'rg do [CLIENTE] [RG]'],
    ['Maria529.982.247-25', 'Maria Souza', '[CLIENTE][CPF]'],
    ['Maria11987654321', 'Maria Souza', '[CLIENTE][TELEFONE]'],
  ])('a known name does not hide what is next to it: %s', (texto, nome, esperado) => {
    const nomes = [{ rotulo: 'CLIENTE', nomes: [nome] }];
    const r = mascararDadosPessoais(texto, { nomes }).texto;
    expect(r).toBe(esperado);
    expect(mascararDadosPessoais(r, { nomes }).texto).toBe(esperado);
  });

  it('an exact expression matches across dash, emoji and invisible variants, and whole', () => {
    const termo = (texto: string, t: string) =>
      mascararDadosPessoais(texto, { nomes: [{ rotulo: 'TERMO', nomes: [t], literal: true }] })
        .texto;
    expect(termo('na Vila Azul – casa verde', 'Vila Azul - casa verde')).toBe('na [TERMO]');
    expect(termo('loja da Cida ❤️ modas', 'loja da Cida ❤️ modas')).toBe('[TERMO]');
    expect(termo('JP200 e JP', 'JP')).toBe('JP200 e [TERMO]');
  });

  it('a match inside another still removes every character of both', () => {
    const saida = m('Endereço: Rua A, 10, cpf 529.982.247-25, falar com Ana');
    expect(saida).not.toMatch(/\d|Ana|cpf/);
  });
});

describe('⚠️ NEAR-MISS — what must survive', () => {
  it.each([
    'tem camiseta preta no tamanho 42?',
    'tem do 36 38 40 42 44?',
    'grade 36/38/40/42',
    'ficou R$ 1.299,90 em 10x de 129,99',
    'quero 100 unidades',
    'o pedido de 500 reais',
    'chega em 5 dias úteis?',
    'pode ser dia 12/10',
    'mora na rua de trás',
    'Oi! Tudo bem?',
    'Boa tarde! Gostaria de um orçamento',
    'sou a favor',
    'prefiro o modelo ABC1234',
    'medida 100x200x30',
    'tem 46 44 42 40 38?',
    'infantil 1 2 3 4 6 8 10',
    '38-10 40-20 42-30 44-10',
    '89.90 119.90 159.90',
    '100 200 300 peças',
    'medidas 90 70 100 45',
    'coleção 2024 2025',
    'entre 2500-3000 peças',
    'R$ 2500-3000',
    'quero fazer um pedido 100 camisetas',
    'Pix: 5% de desconto',
    'Endereço: qual é o de vocês?',
    'praça de alimentação tamanho 42',
    'quadra poliesportiva preciso de 20 uniformes',
    'tem o número 42?',
    'Oi! Temos sim, qual tamanho?',
    'Olá! Vou verificar para você',
    'BOA TARDE FAZEM ENTREGA?',
    'Seu Pedido saiu',
    'aqui é a loja de uniformes',
  ])('%s', (texto) => {
    expect(m(texto)).toBe(texto);
  });

  // Every one of these lost words the analysis needs once.
  it.each([
    'Olá! Entendi, vocês são um condomínio e precisam de 12 conjuntos. O prazo é de 15 dias úteis e a primeira troca é grátis. Pode me passar os tamanhos?',
    'Oi! Nós não temos loja de rua, somos só online. Entregamos em todo o Brasil em 7 dias, aceitamos pix e cartão, e a troca é grátis. Qual tamanho você usa?',
    'Uniforme para condomínio, preciso de 20 camisas e 10 calças',
    'A loja é de rua, aberta das 8 às 18h',
    'Preciso de jaqueta para estrada, tem no tamanho 48?',
    'Trabalho em loja de rua. Tem calça 42?',
    'Linha residencial: jogo de cama 4 peças',
    'trabalho na rua vendendo lanche, quero um avental',
    'P: Vocês fazem bordado?\nR: Sim, grátis acima de 20 peças\nP: Qual o prazo?\nR: 15 dias após aprovar a arte',
    'R: Não trocamos peça bordada',
    'R: Sim',
    '50 pça. brim azul, 20 pça. oxford branco, entrega em 10 dias',
    'Valor por pça: R$ 25,00',
    'Est: 20 un',
    'Lote mínimo: 50 peças',
    'Lote com 100 peças: R$ 2.500,00',
    'Nome bordado: R$ 8,00 por peça',
    'Contato: seg a sex das 8h às 18h',
    'Cidade: entregamos em todo o Brasil',
    'CPF ou CNPJ: precisamos para a nota',
    'Nome da cor: azul royal',
    'Telefone: não atendemos ligação, só mensagem',
    'CEP: pedir para calcular o frete',
    'Quem recebe: confirmar o nome',
    'Para o cadastro, me envie:\nNome completo do responsável\nCPF ou CNPJ\nEndereço com CEP',
    'Nome completo e CPF para gerar o boleto',
    'Nome completo por favor',
    'Nome completo não cabe no bordado, só o primeiro',
    'Nome completo e CPF do titular',
    'Nome:\nCPF:\nEndereço:',
    'Olá! Entendi, vou ver com a produção',
    'Oi! Depende, qual a quantidade?',
    'Bom dia! Prontinho, já enviei',
    'Bom dia, Passando para saber do meu pedido',
    'Boa tarde, Conseguem fazer até sexta?',
    'Olá, Estamos sem estoque no momento',
    'BOA TARDE, URGENTE!',
    'Seu Reembolso foi aprovado',
    'Sou Revendedora',
    'Seu Cupom é BEMVINDO10',
    'Boa tarde, Gostaríamos de um orçamento',
    'Débito: 100,00\nPix: 95,00\nCrédito: 105,00',
    'Pix: 119,90 / Cartão: 129,90',
    'Pix: R$95,00',
    'pix: 3.500,00 à vista',
    '38/2 40/3 42/5 44/1',
    '38 2 40 3 42 5 44 1',
    '36 - 2 / 38 - 4 / 40 - 6 / 42 - 2',
    '38-10-40-20-42-30',
    'busto 88 94 100 106 cintura 70 76 82 88',
    'preços para 10/25/50/100 peças',
    '15 25 35 45 reais',
    'boleto 15/30/45/60',
    'pedido 200 polos',
    'Pedido: 150 coletes refletivos',
    'Pedido 100 P, 200 M, 150 G',
    'fiz um pedido e 100 cuecas',
    'a nota foi 350,00',
    'conta 120,00',
    'camisa casa 10 e camisa fora 7',
    'número 42 casa bem, 44 fica largo',
    'entregamos de moto em qualquer bairro até 20 km',
    'frete para o bairro sai 15,00',
    'quadra de futsal short 42',
    'Cond. de pagamento 30 60 90',
    'O endereço é o mesmo do último pedido, 2 caixas',
    'tamanhos dois, quatro, seis, oito, dez, doze e quatorze',
    'modelos 4010 4020 4030',
    'ref 5010 5020',
    'R$ 2450 2890',
    'Face: algodão, avesso: poliéster',
    'face: 100% algodão',
    'aqui é o financeiro, seu boleto venceu',
    'aqui é a recepção da clínica',
    'quem recebe o pacote precisa conferir',
    'quem vai receber a mercadoria precisa assinar',
    'Falar com o Financeiro',
    'quem recebe paga o frete?',
    'Referência: ABC1234 azul',
    'mãe perguntou: qual o prazo',
    'prazo de entrega é 10 dias',
    'a entrega fica 25 reais',
    'camisa preta tamanho 42, azul',
    'quanto fica a conta em 10x sem juros',
    'fecha a conta com 12 38 40',
    'na conta de 1500',
    'a senha chegou, quero 20 camisas',
    'nome na camisa 10',
    'quem vai pegar é o motoboy',
    'quem vai retirar é a transportadora',
    'quem vai buscar é meu marido',
    'quem busca é o uber',
    'quem vai receber é o porteiro',
    'podem enviar para Curitiba?',
    'Entregar para São Paulo capital',
    'manda pra Londrina quanto fica',
    'manda pra Bahia?',
    'enviar para o Rio de Janeiro',
    'entregar para sexta',
    'mandar para bordar',
    'pode mandar para Bordar',
    'deixar com o porteiro',
    'quem pega é quem paga',
    'uniforme para quadra são umas 20',
    'o condomínio são apenas 12 funcionarios',
    'para o condominio são quase 30',
    'no residencial são dois porteiros, 4 camisas cada',
    'bairro bom para entrega',
    'rua boa para estacionar',
    'o bairro são quantos km',
    'uniforme do residencial são quatro kits 2',
    'para o condominio são poucos uns 8',
    'quero o nome do aluno atrás',
    'nome do funcionário gravado no peito',
    'nome do aluno silkado',
    'nome da criança grande nas costas',
    'nome do cliente em azul',
    'o nome é bordado ou estampado?',
    'o nome é grátis',
    'em nome da minha empresa',
    'no nome do meu marido mesmo',
    'nome do pai',
    'nome do titular completo',
    'o nome dela é bordado aonde',
    'Retirada: na loja',
    'Retirada: grátis',
    'Retirada: das 8h às 18h',
    'Aluno: camiseta branca, professor: polo azul',
    'Funcionário: polo azul',
    'Funcionário: gola careca',
    'Aluno: R$ 45,00',
    'Funcionários: 20 camisas',
    'Entregar para: sexta',
    'De: 89,90 Por: 59,90',
    'De: 89,90',
    'Para: academia',
    'Para: uso externo',
    'De\nR$ 89,90\nPara\nR$ 59,90',
    'Titular do cartão: precisa ser o mesmo',
    'Paciente: tecido leve',
    'comprei uma calça aqui e a costura soltou',
    'comprei aqui e a qualidade é ótima',
    'compro aqui e o caimento é bom',
    'aqui e a primeira vez que compro',
    'moro aqui e o correio não entrega',
    'aqui e a costureira que faz',
    'É a M',
    'É a GG',
    'é o G',
    'Oi é a M',
    'É a Slim',
    'É o Oxford',
    'oi, é a azul',
    'Falar com RH',
    'falar com alguém',
    'fala com o Financeiro',
    'aqui e a loja de uniformes',
    'oi aqui e a loja',
    'oi aqui e o financeiro',
    'quem fala é a atendente',
    'é a primeira compra',
    'É a Preta',
    'Bom dia! É a Jaqueta que pedi?',
    'Boa tarde, Tive um problema com meu pedido',
    'Boa tarde, Possuem loja física?',
    'Bom dia, Solicito orçamento de 20 jalecos',
    'Boa tarde, Informamos que seu pedido saiu',
    'Olá, Pretendo comprar 30 camisas',
    'Boa tarde! Aprovado, pode seguir',
    'Bom dia! Postado, segue o código',
    'aqui é o porteiro',
    'quem vai receber é o porteiro',
    'Sou Professora e queria uniforme',
    'Sou MEI, consigo comprar?',
    'vc me chamou?',
    'a calça me chamou atenção',
    'aqui é atacado ou varejo?',
    'aqui é online',
    'aqui é onde faz uniforme?',
    'em nome dos funcionários',
    'em nome das duas empresas',
    'no nome da pessoa física',
    'Trabalho na rua, preciso de 10 camisas de manga longa',
    'equipe trabalha na rua, 12 conjuntos calça e camisa',
    'pessoal fica na rua, uns 15 funcionários',
    'trabalho na rua e preciso de 10 camisas',
    'Tecido para quem trabalha na rua, no sol, 20 camisas UV',
    'Endereço: rua, número, bairro, cidade e CEP',
    'Endereço: o mesmo do cadastro',
    'Endereço de entrega: mesmo da nota',
    'Telefone: esse mesmo',
    'CEP: já passei',
    'CPF: depois eu mando',
    'CNPJ: é obrigatório para atacado',
    'RG: levar na retirada',
    'Contato: horário comercial',
    'Whats: atendimento 8h às 18h',
    'Cliente: quer trocar por G',
    'Nome do tecido: oxford',
    'Nome completo\nCPF\nEndereço completo\nCidade e estado\nCEP',
    'casa 3 botões',
    'Condomínio residencial, 8 zeladores',
    'Edifício comercial, 6 porteiros',
    'Jardim de infância, 35 alunos tamanhos 2 a 6',
    'Comprimento 100 102 104 106 108 110',
    'Tórax 100 104 108 112',
    'Quantidade 10 15 20 15 10',
    'Ref 1020 38/40/42/44',
  ])('found in review: %s', (texto) => {
    expect(m(texto)).toBe(texto);
  });

  it('a known name is a whole word: "Ana" is not in "banana" or "Mariana"', () => {
    const nomes = [{ rotulo: 'CLIENTE', nomes: ['Ana de Sá'] }];
    const texto = 'a banana da Mariana, de graça';
    expect(mascararDadosPessoais(texto, { nomes }).texto).toBe(texto);
  });

  it('an account called "Loja Rosa" does not delete the shop, nor the colour', () => {
    const nomes = [{ rotulo: 'ATENDENTE', nomes: ['Loja Rosa', 'Conversa sem título'] }];
    const texto = '10x sem juros? quero a calça rosa da loja';
    expect(mascararDadosPessoais(texto, { nomes }).texto).toBe(texto);
    expect(mascararDadosPessoais('Rosa, bom dia', { nomes }).texto).toBe('[ATENDENTE], bom dia');
  });

  it('a barcode is not a card unless the check digit says so', () => {
    const opcoes = { categorias: ['cartao'] as const };
    expect(mascararDadosPessoais('7891234567895', opcoes).texto).toBe('7891234567895');
    expect(mascararDadosPessoais('4111111111111112', opcoes).texto).toBe('4111111111111112');
    expect(mascararDadosPessoais('4111111111111111', opcoes).texto).toBe('[CARTAO]');
  });
});

describe('a known first name', () => {
  const nomes = [{ rotulo: 'CLIENTE', nomes: ['Maria'] }];
  const comNome = (t: string) => mascararDadosPessoais(t, { nomes }).texto;

  it.each([
    'Maria Souza\n529.982.247-25',
    'Souza Maria\nCPF 529.982.247-25',
    'me chamo Maria Souza',
    'Me chamo Joana Maria Souza',
    'Sou a Maria Souza',
    'quem vai receber é Maria Souza',
    'aos cuidados de Joana Maria Souza',
    'é na Maria Souza, 2300',
    'insta: @maria_souza',
  ])('does not leave the surname behind: %s', (texto) => {
    expect(comNome(texto)).not.toMatch(/souza|joana/i);
    expect(comNome(texto)).toContain('[CLIENTE]');
    expect(comNome(comNome(texto))).toBe(comNome(texto));
  });

  it('masks nothing beside it that is not a name', () => {
    expect(comNome('Maria pediu 2 camisetas azuis')).toBe('[CLIENTE] pediu 2 camisetas azuis');
  });
});

describe('contract', () => {
  it('masks only the categories asked for', () => {
    expect(
      mascararDadosPessoais('cpf 529.982.247-25, cep 01310-100', { categorias: ['cpf'] }).texto,
    ).toBe('cpf [CPF], cep 01310-100');
  });

  it('is idempotent, even when a known name spells a placeholder', () => {
    const nomes = [{ rotulo: 'CLIENTE', nomes: ['Cliente Nome'] }];
    const uma = mascararDadosPessoais('Nome: Cliente, cpf 529.982.247-25', { nomes }).texto;
    expect(mascararDadosPessoais(uma, { nomes }).texto).toBe(uma);
    // A placeholder is shorter than what it replaced: no rule may reach across it.
    const outra = m('cpf 11 98765-4321 cep 01310-100 pix: 1234');
    expect(m(outra)).toBe(outra);
  });

  it('counts placeholders and never carries a value', () => {
    const r = mascararDadosPessoais('529.982.247-25 e a@b.co e c@d.co');
    expect(r.contagem).toEqual({ CPF: 1, EMAIL: 1 });
  });

  it('finishes fast on hostile input', () => {
    const inicio = performance.now();
    m('1 '.repeat(20_000));
    m('Rua '.repeat(5_000));
    m('nome de '.repeat(5_000));
    m('a@'.repeat(10_000));
    m('Ana '.repeat(10_000));
    expect(performance.now() - inicio).toBeLessThan(3_000);
  });
});
