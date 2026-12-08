# WhatsApp: contato → cliente e uma conversa por cliente/integração (#1084)

Esta operação pertence à janela de corte de ADR 0013 e ao runbook #1208,
acompanhada por [#1604](https://github.com/Hinten/next_erp/issues/1604).
Agentes não a executam contra produção. O código não constitui evidência sobre
o corpus: a auditoria e o ensaio com a importação real ainda precisam ocorrer.

## Garantias e decisões

- Uma conversa canônica por `(integração, cliente)`: conserva o menor ID existente
  em ordem lexicográfica. A escolha fica congelada no manifesto.
- A integração precisa existir e carregar o tipo WhatsApp oficial (`6`). Tipo
  ausente, desconhecido ou de outro canal bloqueia até revisão da conta/referência.
- Resolve automaticamente somente um `clienteOuterRef` existente ou um vínculo
  `userCliente` legado único. Reconhece `user` e `usuarios`, com e sem `documents/`,
  só como texto da referência: os documentos dessas coleções não são lidos.
  Telefone e nome sozinhos não autorizam associação; contatos sem vínculo ou com
  vínculo ambíguo aparecem como `pending` no relatório completo.
  Aplicação, finalização e verificação exigem zero pendências legadas: cada contato
  histórico precisa de decisão no manifesto antes de liberar consumidores.
- Criar cliente exige decisão explícita. O ID é o SHA-256 de
  `JSON.stringify(['whatsapp-migration-cliente', decisionId])`; usar o mesmo
  `decisionId` compartilha a criação, e campos divergentes bloqueiam o manifesto.
- Divergências de atendimento exigem uma conversa fonte para o estado operacional.
  Números distintos exigem escolher separadamente a fonte do destino de resposta.
  Escolher destino não aposenta nenhum outro número. Telefones aposentados e
  substituições são decisões explícitas, nunca deduções de nomes ou timestamps.
- `data_cadastro` conserva o mínimo; `ultima_modificacao`, o máximo. O destino
  recebe o relógio inbound do próprio número, sem misturar janelas de 24 horas.
  Eventos de sistema só avançam `ultimaIdentificacaoEm`; `ultimaMensagemEm`
  e `prazo_resposta` dependem de mensagens recebidas do cliente, sem eventos.
- Mensagens com `mid` usam o ID determinístico por integração/wamid. Mesmo `mid`
  com conteúdo divergente é conflito; metadados de entrega só se combinam com
  relógio explícito suficiente. Mensagens sem `mid` nunca deduplicam por texto.
  Colisões sem `mid` recebem `migrado_<sha256(caminhoOriginal)>`.
  `whatsappIdentidadeId` registra a identidade remetente de cada inbound na conversa
  original; mensagens de saída recebem null. Recibos de leitura respeitam essa origem.
- Campos desconhecidos, subcoleções arbitrárias e tipos Firestore são conservados.
  Subcoleções desconhecidas são procuradas sob todo documento que muda de lugar
  ou é excluído; as de um documento que fica onde está não são tocadas (ver
  "O que o inventário cobre").
  Colisão desconhecida divergente bloqueia a operação. Referências exatas para
  conversas/mensagens movidas são reescritas, inclusive contexto e reação.
  Textos livres não sofrem substituição de substrings.
- Registros `whatsappConversas`, `whatsappMensagens` e `whatsappIdentidades`
  são semeados. Um registro já existente divergente bloqueia a execução.
- `whatsappConversaAliases/{oldChatId}` e sua subcoleção
  `mensagens/{oldMsgId}` preservam links antigos, sem duas fontes de histórico.
- A migração não exclui usuários sintéticos nem arquivos de mídia. Anexos
  continuam apontando aos mesmos arquivos; transferência de bucket/URLs é a
  operação separada de ADR 0013.

## Revisão das decisões

JSON opcional fornecido com `--decisions <arquivo>`:

```json
{
  "clientes": {
    "chat-sem-vinculo": { "clienteId": "cliente-existente" },
    "chat-novo": {
      "novo": {
        "decisionId": "contato-revisado-001",
        "fields": { "nome": "Nome confirmado", "telefone": "5511999998888" }
      }
    }
  },
  "estado": { "id-canonico": "chat-com-atendimento-que-deve-continuar" },
  "destino": { "id-canonico": "chat-do-numero-atual-confirmado" },
  "telefones": {
    "cliente-existente": {
      "principal": "5511999998888",
      "historicos": ["5511888887777"]
    }
  },
  "identidades": {
    "id-da-identidade-aposentada": { "ativa": false, "sucessoraId": "id-da-sucessora" }
  }
}
```

O relatório imprime os caminhos necessários para essas decisões. `documentos`
permite um objeto completo por caminho final para resolver conflito de conteúdo
revisado. Ele preserva obrigatoriamente os campos protegidos de identidade e de
destino; não é uma forma de mudar o cliente depois de calcular os registros.
Arquivar o motivo humano ao lado do arquivo de decisões. Gerar novo manifesto
depois de revisar decisões; nunca editar um manifesto em execução.

`telefonesAdicionais` contém os históricos explicitamente informados; o principal
existente permanece salvo quando não há decisão de troca. O snapshot
`telefoneClienteNoVinculo` usa o principal resultante para que uma alteração
cadastral futura invalide o vínculo telefônico antigo. BSUID não é inventado a
partir de telefone ou de `sender_id`: esta passagem semeia identidades telefônicas
do corpus legado; o runtime recebe BSUID comprovado da Meta.
Vínculos decididos explicitamente em `clientes` ou `identidades` registram
`confirmadaManualmente: true`; associações automáticas recebem false. A decisão
humana pode resolver telefones ambíguos, mas continua sujeita à revogação e à
alteração posterior do principal cadastrado.

## Ensaio e operação humana

Credenciais do destino devem estar configuradas no ambiente ou em
`--service-account <arquivo>`. O script não carrega arquivos de ambiente; o
`--project` obrigatório é conferido contra o projeto da service account.

```bash
# 0. Prova, ANTES da janela e só numa cópia descartável: lista as subcoleções de
#    cada documento que se move. Cerca de 2h25. Ver "Prova do censo" abaixo.
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <copia> --decisions <decisoes.json> --report-only --censo-movidos

# 1. Inventário, sem escrita no Firestore.
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <destino> --report-only

# 2. Depois das decisões, produz o log JSONL e o manifesto `.manifest.jsonl`.
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <destino> --decisions <decisoes.json>

# 3. Revalida o manifesto sem escrever. Conflitos bloqueiam; pending é contado.
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <destino> --manifest <manifesto.jsonl>

# 4. Só com escritores/consumidores suspensos: copia e verifica, sem excluir origens.
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <destino> --manifest <manifesto.jsonl> --apply --writers-stopped

# 5. Finaliza: revalida tudo e exclui cópias antigas, filhos antes dos pais.
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <destino> --manifest <manifesto.jsonl> --apply --writers-stopped --finalize

# 6. Verifica destinos E confirma que toda origem foi excluída (só leituras em lote).
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <destino> --manifest <manifesto.jsonl> --verify --finalize

# 7. (Opcional) Prova de idempotência: repetir o comando 5. Precisa reportar
#    writes 0 e deletes 0 e registrar só `already-applied`.

# Opcional, FORA do congelamento: censo completo, uma listCollections por conversa
# e por mensagem: cerca de 374 mil chamadas, pouco mais de 4 h a 25/s (projeção).
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <copia> --report-only --censo-completo
```

Cada fase imprime uma linha no início, outra a cada 15 s (mesmo parada numa
chamada lenta) e outra no fim, com documentos, tempo decorrido e documentos/s.
O resumo dos passos 1 e 2 traz `seconds` (duração total), `moved` (documentos
que mudam de lugar), `censused` (documentos com subcoleções listadas, 0 sem
`--censo-movidos`), `membersOutsideChat` e `subcollections` (documentos por
subcoleção que não é uma `mensagem` comum).

**Prova do censo (passo 0).** O congelamento não lista subcoleções: só caminha
`mensagem` e `resumo` por chave, os dois nomes que as regras do legado aceitam sob
`chat` (decisão de Lucas, 2026-12-08). O passo 0 prova na cópia que não existe um
terceiro nome sob os documentos que se movem. Rodar com as decisões prontas:
conversa `pending` não conta como movida. `subcollections` precisa sair `{}` ou só
com `resumo`. Qualquer outra chave: parar e incluir o nome em `CHAT_GROUPS`
(`walk.ts`), com os índices de chave, antes da janela. Os dois índices de chave de
`resumo` precisam estar `READY` no destino; sem eles cada página varre o grupo.

`--verify` sem `--finalize` confere só os destinos; ele é o que serve entre os
passos 4 e 5. Depois do passo 5, use sempre `--verify --finalize`: um passo 5
interrompido no meio das exclusões não grava checkpoint, e só essa forma
encontra as origens que sobraram. A intenção vem do operador, nunca do
checkpoint.

Usar o mesmo manifesto ao retomar uma execução interrompida. Fingerprints
before/after permitem reconhecer operações já concluídas; precondições nativas
impedem sobrescrever alterações concorrentes. O preflight confere todos os
documentos originais e procura `mensagem` e `resumo` novos antes da primeira
escrita e de novo antes das exclusões. Se aparecer um depois da cópia, nada é
excluído, mas as cópias já foram gravadas. Nesse caso **não gerar outro manifesto
sobre as cópias**: mensagens sem `mid` seriam copiadas de novo como `migrado_…`.
Descobrir quem escreveu depois do congelamento; então retirar o documento novo e
retomar com o mesmo manifesto, ou restaurar a cópia importada e recomeçar do
passo 2.
O checkpoint vincula-se ao fingerprint do manifesto. O JSONL registra cada
operação concluída ou pretendida. Manifesto contém dados pessoais: conservar
em `out/`, fora do Git, com o mesmo acesso do backup da migração.

**Execução em lote e em paralelo.** Leituras pontuais (preflight, verificação,
decisão de cada escrita, leitura antes de excluir) usam `getAll` em lotes de
300, com 8 lotes em voo. As coleções e os grupos `mensagem` e `resumo` são lidos por
chave, em páginas de 1000. Os censos opcionais são em largura, com até 256
listagens (`listCollections`/`listDocuments`) em voo. Nunca usa consulta de
todos os descendentes (a classe de `recursiveDelete`, que varre o banco inteiro
no Enterprise, #2234). Escritas e exclusões rodam com até 16 em voo, em caminhos
distintos, cada uma com sua precondição nativa (create exige ausência;
update/delete exigem o `updateTime` lido). Toda escrita é decidida antes da
primeira ser aplicada: um conflito interrompe a passagem sem escrever nada.
As exclusões vão um nível de profundidade por vez, do mais fundo ao raiz, e um
nível só começa depois que o anterior terminou. Depois de uma falha, nada novo
começa, o que já estava em voo termina, o JSONL registra na ordem do manifesto
exatamente o que foi aplicado, e o erro original é relançado.

**O que o inventário cobre** (decisão de 2026-12-08):

- `chat` na raiz e todo membro dos grupos `mensagem` e `resumo` sob `chat/`, em
  qualquer profundidade. Uma mensagem sob conversa ausente entra. Membros fora de
  `chat/` são descartados e contados.
- Lê pontualmente os aliases de destino, que essas caminhadas não enxergam, então
  uma colisão continua sendo conflito e nunca sobrescrita.
- Só com `--censo-movidos`: lista as subcoleções de cada documento que o plano
  move ou exclui. O que aparecer entra no inventário, é copiado, e o plano é
  refeito.
- **Fica de fora:** subcoleção com um terceiro nome, criada depois da prova. Ela
  não é copiada e a execução não a recusa. O script não a exclui (só exclui
  caminhos do manifesto), mas ela fica no caminho antigo, sob uma conversa que não
  existe mais.
- ⚠️ **Com `onConversaDeleted` já implantado, essa sobra seria excluída** pelo
  trigger. Rodar antes da implantação dos triggers (fase 3 do ADR 0013), ou com
  eles suspensos e drenados, como em "SDK writes disparam triggers" abaixo.

`clientes`, `integracao`, `whatsappConversas`,
`whatsappIdentidades` e `whatsappMensagens` são lidas somente na raiz.
`integracao` é lida só pelo campo `tipo` (projeção na leitura e no preflight):
credenciais legadas na raiz, como o `token_id` da Loja Integrada, nunca entram
no processo nem no manifesto, e a limpeza de `li-token-legado` pode rodar antes
ou depois deste script sem invalidar o manifesto. Não caminha pelas
subcoleções de credenciais de integração. `usuarios` e `user` não são lidos.
Tipos Firestore nativos não reconhecidos recusam serialização, em vez de perder
dados.

**Manifesto v2 (JSONL).** Uma linha de cabeçalho e um registro por linha. Os
documentos inventariados entram só como `{path, fingerprint}`, e o `before` de
cada escrita é um fingerprint; só o `after` leva dados completos. O fingerprint
do plano é calculado em fluxo, sem montar a string inteira, e o arquivo é
escrito e lido linha a linha, então o limite de string do V8 (≈512 Mi
caracteres) não se aplica mais. Manifestos v1 (`.manifest.json` indentado) são
recusados: gerar de novo. O inventário completo continua em memória até o
planejamento: no ensaio, rodar até o passo 2 inclusive e registrar quantidade
de documentos inventariados, bytes do manifesto, RSS de pico e duração de cada
passo. Se a memória apertar, aumentar o heap com
`NODE_OPTIONS=--max-old-space-size=<MiB>` no comando.

**Medições.** Sonda somente leitura em `migracacao-teste`, 2026-12-08, de um
laptop, **uma amostra por chamada**: não são regime permanente.

| Chamada                                                            | Tempo           |
| ------------------------------------------------------------------ | --------------- |
| `chat` por chave, 300 documentos                                   | 1,04 s          |
| `listCollections()` de uma conversa (só `mensagem`)                | 2,06 s          |
| `mensagem` dessa conversa por chave (11 documentos)                | 0,30 s          |
| a mesma por `listDocuments`, showMissing false / true              | 1,10 s / 1,03 s |
| `chat` por `listDocuments`, 300, showMissing false / true          | 0,43 s / 4,87 s |
| `chat` por `listDocuments` como o Admin SDK chama (100 documentos) | 4,19 s          |
| `integracao` por `listDocuments`, showMissing (10 documentos)      | 4,49 s          |

O inventário antigo listava subcoleções de toda conversa e de toda mensagem. Um
`--report-only` foi interrompido à mão após cerca de 80 min, sem saída e quase
sem CPU; não se sabe em que ponto estava.

**Inventário novo, medido** em `migracacao-teste`, 2026-12-08, `--report-only`,
de um laptop. O grupo `mensagem` tem 355 mil documentos; os "cerca de 43 mil"
publicados antes (#2337) estavam errados, e os 62 mil documentos no total também.

| Fase                              | Documentos | Tempo                     |
| --------------------------------- | ---------- | ------------------------- |
| `clientes`                        | 130.575    | 1m13s                     |
| `chat`                            | 18.643     | 11s                       |
| `mensagem` (grupo)                | 355.188    | 2m53s                     |
| planejamento                      | —          | 20s                       |
| censo antigo (32 chamadas em voo) | 213.324    | ≈ 12/s: quase 5 h (proj.) |

O censo tinha 39.482 documentos prontos após 54m16s, e rodaria pelo menos duas
vezes na janela: quase 10 h. Por isso saiu do congelamento. O tempo da caminhada
de `resumo` ainda não foi medido.

**Sonda do censo (`medir:censo-whatsapp`), rodada em 2026-12-08** em
`migracacao-teste`, de um laptop, janelas de 20 s:

| Em voo | Canais | Documentos/s | p50    | Uma passagem (213.324) |
| ------ | ------ | ------------ | ------ | ---------------------- |
| 32     | 1      | 11,7         | 2,6 s  | 5h04                   |
| 64     | 1      | 20,4         | 3,1 s  | 2h55                   |
| 128    | 2      | 21,1         | 5,6 s  | 2h49                   |
| 256    | 3      | 24,7         | 9,6 s  | 2h24                   |
| 512    | 6      | 20,6         | 16,4 s | 2h53, 7 timeouts       |
| 256    | 16     | 27,9         | 8,3 s  | 2h07                   |

A vazão para perto de 28/s com a CPU do laptop em 3%, sem `RESOURCE_EXHAUSTED`: o
limite parece ser do Firestore. `pageSize: 1`, `readTime` passado e chaves
espalhadas não mudaram nada. O censo opcional usa 256 em voo pelo Admin SDK, que
abre 3 canais.

Como a sonda funciona: somente leitura, 6 a 8 min. Responde se mais chamadas em voo, mais canais gRPC ou uma forma de
pedido mais barata aceleram o censo. Não rodar junto com um `--report-only`: os
dois disputam o mesmo banco e o resultado não vale.

```bash
pnpm --filter @delfrance/migrations medir:censo-whatsapp --project <destino>
```

- Colhe cerca de 64 mil caminhos de `mensagem`, só chaves, em 64 pontos espalhados
  do grupo. Nenhum documento é usado duas vezes, então cache não favorece um degrau.
- Quatro formas com 32 em voo: `sdk` (a chamada atual), `simples` (o mesmo RPC sem
  novas tentativas), `pagina-1` (`pageSize: 1`) e `leitura-passada` (`readTime` de
  um minuto atrás). O SDK repete `RESOURCE_EXHAUSTED` em silêncio por até 10 min,
  então `sdk` bem mais lento que `simples` indica limitação escondida.
- Depois 64, 128, 256 e 512 em voo. Uma forma só substitui `simples` aqui se for
  1,5 vez mais rápida. A melhor largura é repetida com um canal a cada 16 chamadas,
  e de novo com chaves espalhadas.
- Cada degrau tem rampa de 5 s (20 s no primeiro) e 20 s de medição
  (`--segundos`); `--larguras 64,128` muda as larguras.
- Para no primeiro `RESOURCE_EXHAUSTED`, com mais de 2% de erros num degrau, ou se
  a amostra acabar.
- A API não devolve unidades de leitura por chamada. A saída traz o total de
  chamadas e o intervalo em UTC, para conferir no Cloud Monitoring. O ADR 0010
  mediu cerca de 5 unidades por chamada: perto de 1,07 milhão por passagem.

## Ordem e impedimentos reais

1. Ensaiar num projeto descartável, com snapshot representativo e sem consumidores.
2. Congelar o legado e estacionar notificações; importar a cópia final no destino.
3. Executar a normalização de telefones com a classificação internacional correta.
4. Auditar, revisar decisões, gerar manifesto e executar os comandos acima.
5. Verificar históricos, contagens por wamid, refs, estados, anexos e links antigos.
6. Implantar/liberar consumidores e reprocessar notificações estacionadas.

**SDK writes disparam triggers.** O `--writers-stopped` é uma declaração
operacional exigida pela CLI, não uma suspensão implementada por ela. Execute
antes da primeira implantação dos triggers de negócio (fase 3 de ADR 0013), ou
com triggers e sweeps efetivamente suspensos e seus eventos drenados. Copiar
mensagens `salva`/`enviando` sem `mid` pode reenviar mensagens; essa população
aparece como conflito e precisa ser reconciliada. Não confundir inbound
estacionado com outbound parado.

Não liberar a UI entre cópia e finalização, pois as origens ainda existem nesse
intervalo. Resolver todas as pendências históricas no arquivo de decisões e
regenerar o manifesto antes da aplicação. Integração ausente ou destino sem
evidência também bloqueiam até revisão humana documentada. O fluxo manual do
runtime atende novos inbound; ele não consolida históricos legados.

Rollback simples é restaurar a cópia/export no destino descartável e repetir
o manifesto antes de receber novas escritas. **Depois do primeiro inbound,
replay, envio ou escrita humana no destino, voltar ao legado exige reconciliar
essas escritas.** A migração não implementa rollback automático sobre dados novos.

## Validação automatizada

Os testes puros verificam igualdade estrita, vínculos ambíguos, cliente explícito,
dois números/mesmo cliente, referências, campos desconhecidos, autoria, dedup por
wamid e colisões sem mid. O executor é interrompido em cada operação e retomado,
com paralelismo 1 e 16; drift, `mensagem` ou `resumo` novos (inclusive sob conversa
ausente) e exclusões fora do inventário são recusados, e uma exclusão mais rasa nunca começa
antes de todas as mais fundas terminarem. O inventário por chave e o censo em
paralelo são comparados com o caminhamento antigo sobre a mesma árvore falsa. Fingerprints das
decisões do plano, registrados com a implementação anterior, fixam que agrupar
em tempo linear e trocar o formato do manifesto não mudaram nenhuma decisão. O
fingerprint em fluxo é igual ao direto, e o manifesto JSONL faz ida e volta. O
codec testa timestamps, geopoints, bytes, valores numéricos especiais e mapas
escapados.
`apps/whatsapp/lib/whatsapp/migracao.firestore.test.ts` executa o adaptador, o codec
e a transformação reais no Firestore local do carve-out `firebase.e2e.json`, em
`demo-erp/default`. Verifica tipos nativos, aliases, subárvores sob pais ausentes,
dedup, preservação de anexos, duas finalizações, drift e precondições nativas.
O inventário não entra em subcoleções da integração nem coleta arquivos fora de
sua lista de raízes; o teste usa sentinelas sintéticas para conferir esse limite,
inclusive um campo na raiz de `integracao` e documentos em `usuarios`/`user`.
Isso não substitui o ensaio nem demonstra que a base real não possui conflitos.
