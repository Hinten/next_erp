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
  Telefone e nome sozinhos não autorizam associação. Vínculo com 2 ou 3 clientes é
  decidido pela regra 6 abaixo; contato sem nenhum vínculo é `pending`, ou excluído
  pela regra 7 quando o operador pede.
  Aplicação, finalização e verificação exigem zero pendências legadas: cada contato
  histórico precisa de decisão no manifesto antes de liberar consumidores.
- Criar cliente exige decisão explícita. O ID é o SHA-256 de
  `JSON.stringify(['whatsapp-migration-cliente', decisionId])`; usar o mesmo
  `decisionId` compartilha a criação, e campos divergentes bloqueiam o manifesto.
- Divergências de atendimento são decididas pela regra 4, ou por `estado`.
  Números distintos exigem escolher separadamente a fonte do destino de resposta.
  Escolher destino não aposenta nenhum outro número. Telefones aposentados e
  substituições são decisões explícitas, nunca deduções de nomes ou timestamps.
- `data_cadastro` conserva o mínimo; `ultima_modificacao`, o máximo. O destino
  recebe o relógio inbound do próprio número, sem misturar janelas de 24 horas.
  Eventos de sistema só avançam `ultimaIdentificacaoEm`; `ultimaMensagemEm`
  e `prazo_resposta` dependem de mensagens recebidas do cliente, sem eventos.
- Mensagens com `mid` usam o ID determinístico por integração/wamid. Cópias do mesmo
  `mid` que divergem seguem as regras 2 e 3; metadados de entrega só se combinam com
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
  operação separada de ADR 0013. Ver "Mídia" abaixo para o que acontece depois.

## Regras automáticas (decisões de Lucas, 2026-12-08)

Valem quando o arquivo de `--decisions` não fala do caso; uma entrada explícita
sempre vence. Cada documento decidido gera uma linha `rule` no JSONL e no manifesto
(regra, caminho e qual origem venceu, nunca o conteúdo). O resumo imprime uma
contagem por regra em `rules`, inclusive as que deram zero.

| #   | Caso (contagem de 2026-12-08)                                                   | Decisão                                                                            | Nome em `rules`                                                                                 |
| --- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 1   | Envio antigo `salva`/`enviando` sem `mid` (211)                                 | Vira `erro` (4), com um texto em `error` se estava vazio                           | `envio-pendente-vira-erro`                                                                      |
| 2   | Mesmo `mid`, só datas ou `midGroup` diferentes (91)                             | Uma cópia, com a data mais antiga; `midGroup` da cópia mais antiga que tem um      | `mesmo-mid-data-mais-antiga`                                                                    |
| 3   | Mesmo `mid`, conteúdo diferente (4)                                             | Uma cópia inteira, a mais nova                                                     | `mesmo-mid-copia-mais-nova`                                                                     |
| 4   | Duas conversas do cliente com atendimento diferente (8)                         | Estado da conversa mais nova                                                       | `estado-da-conversa-mais-nova`                                                                  |
| 5   | `recebido_fora_atendimento` ou `recebido_durante_atendimento` diferente (3 + 5) | O valor mais recente                                                               | `fora-atendimento-mais-recente`, `durante-atendimento-mais-recente`                             |
| 6   | Conversa que casa com 2 ou 3 clientes (41)                                      | Quem tem CPF/CNPJ válido; entre esses (ou se ninguém tem), o cadastrado por último | `cliente-ambiguo-escolhido`                                                                     |
| 7   | Conversa sem nenhum cliente (2)                                                 | Excluída com mensagens e `resumo`, só com `--excluir-sem-cliente <máximo>`         | `sem-cliente-conversa-excluida`, `sem-cliente-mensagem-excluida`, `sem-cliente-resumo-excluido` |

- **Regra 1.** `erro` é terminal: o envio e a varredura do app novo só pegam `salva`
  e `enviando`, e um status da Meta precisa do `mid`.
- **Regra 2** nunca decide mensagem com conteúdo diferente. Texto ou anexo presente
  numa cópia e ausente na outra conta como conteúdo diferente e cai na regra 3, mesmo
  quando as datas são iguais: uma cópia só com texto e outra só com anexo nunca se
  juntam numa só.
- **Regra 3.** Relógios, em ordem: `timestamp`, `data_cadastro`,
  `lastExternalUpdateDateTime`. A mais nova vence mesmo se tiver menos conteúdo. Com
  todos empatados, uma cópia sem o anexo (ou o texto) que a outra tem não vence;
  depois, o menor caminho. Se uma só tem texto e a outra só anexo, continua conflito.
  Empate entre cópias completas: a que tem mais campos de conteúdo.
  **Contagem acima de 4: olhar as linhas `rule` antes de aplicar.** A contagem de 4
  foi feita antes de um campo ausente numa cópia contar como diferença.
- **Regra 4.** Relógios: `ultima_modificacao`, `ultimaModificacaoIntegracao`,
  `data_cadastro`. Empate total: a conversa canônica. Nenhuma data: conflito.
- **Regra 5.** Os dois campos guardam quando o contato recebeu a última resposta
  automática, fora e dentro do horário (uma de cada a cada 24 h). Um valor mais antigo
  poderia mandar outra. Cada campo tem sua contagem; o de dentro do horário entrou em
  2026-12-09 (decisão de Lucas), quando apareceram 5 conflitos nele.
- **Regra 6.** "Mais recente" é o `timestamp` do cliente (data de cadastro). Não usa
  `ultimaModificacao`, que uma migração preencheu. Empate: menor ID. O vínculo fica
  com `confirmadaManualmente: false`.
- **Regra 7.** O máximo vai de 0 a 100. Acima dele nada é excluído e o plano fica
  bloqueado: uma importação incompleta de `clientes` faz toda conversa parecer sem
  cliente. Outra subcoleção abaixo da conversa, ou outro documento inventariado que
  aponte para ela, também bloqueia.

Continuam bloqueando: integração ausente ou de outro canal, números diferentes sem
`destino`, colisão de IDs, subcoleção desconhecida divergente, telefone reivindicado
por clientes diferentes, e mesmo `mid` com autor, destino, `context`, `referral` ou
campo desconhecido diferente. ⚠️ A regra 6 vincula 41 conversas que antes ficavam
fora do plano: elas podem trazer conflitos novos de número ou de telefone.

**Mídia.** O script não exclui arquivos. Com as functions do app novo implantadas, a
varredura de órfãos exclui, após 48 h, arquivos em `whatsapp/` e `chat/` que nenhuma
mensagem referencia. Isso inclui os anexos das conversas da regra 7 e o da cópia que
perdeu na regra 3. Arquivos em outras pastas ficam.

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
#    cada documento que se move ou é excluído. 2h06 medidas. Ver "Prova do censo"
#    abaixo. Mesmas opções do passo 2, inclusive `--excluir-sem-cliente`.
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <copia> --excluir-sem-cliente 2 --decisions <decisoes.json> --report-only --censo-movidos

# 1. Inventário, sem escrita no Firestore. Conferir `rules`, `pending` e `conflicts`.
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <destino> --excluir-sem-cliente 2 --report-only

# 2. Produz o log JSONL e o manifesto `.manifest.jsonl`. `--decisions` só se houver.
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <destino> --excluir-sem-cliente 2 --decisions <decisoes.json>

# 3. (Opcional, dispensável na janela) Revalida o manifesto sem escrever. O passo 5
#    faz a mesma conferência antes da primeira escrita.
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <destino> --manifest <manifesto.jsonl>

# 4. (Opcional) Só copia e verifica, sem excluir origens, para olhar o resultado
#    antes. Na janela, ir direto ao passo 5: separar custa uma leitura completa a mais.
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <destino> --manifest <manifesto.jsonl> --apply --writers-stopped

# 5. Só com escritores/consumidores suspensos: confere tudo, copia, confere de novo
#    e exclui as origens, filhos antes dos pais.
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <destino> --manifest <manifesto.jsonl> --apply --writers-stopped --finalize

# 6. Verifica destinos E confirma que toda origem foi excluída (só leituras em lote).
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <destino> --manifest <manifesto.jsonl> --verify --finalize

# 7. (Opcional) Prova de idempotência: repetir o comando 5. Precisa reportar
#    writes 0 e deletes 0 e registrar só `already-applied`.

# Opcional, FORA do congelamento: censo completo, uma listCollections por conversa
# e por mensagem: cerca de 374 mil chamadas, pouco mais de 4 h a 25/s (projeção).
pnpm --filter @delfrance/migrations migrate:whatsapp-contato-cliente --project <copia> --report-only --censo-completo
```

**Tempo na janela, medido** no ensaio completo de 2026-12-09 em
`migracacao-teste`, de um laptop: 868.760 escritas e 214.271 exclusões, 0
conflitos, 0 pendentes.

| Passo                      | Medido          | Detalhe                                                          |
| -------------------------- | --------------- | ---------------------------------------------------------------- |
| 2. inventário e manifesto  | 5 min 22 s      | mesmo inventário do passo 1 + log e manifesto (13 s)             |
| 5. leitura do manifesto    | 1 min 10 s      | —                                                                |
| 5. conferência inicial     | 3 min 35 s      | 1,23 milhão de leituras em lote + caminhada por chave dos grupos |
| 5. escritas                | 16 min 48 s     | o ritmo manda: 500 → 750 → 1125 → 1500/s, todos sustentados      |
| 5. segunda conferência     | 4 min 51 s      | igual à primeira                                                 |
| 5. exclusões               | 2 min 23 s      | 1.496/s; 214.221 filhos, depois 50 pais                          |
| 5. releitura das origens   | 18 s            | confirma que toda origem excluída sumiu                          |
| 6. verificação final       | 2 min 47 s      | 868.760 destinos + 214.271 origens                               |
| **Total (passos 2, 5, 6)** | **37 min 35 s** | o passo 5 sozinho: 29 min 26 s                                   |
| 7. idempotência (opcional) | 8 min 29 s      | writes 0, deletes 0                                              |

O Firestore acompanhou o ritmo em todos os degraus, então as escritas dependem só
dele: 16 min 48 s é o piso com o ritmo atual, e é previsível. As leituras variam: no
mesmo dia, o `--report-only` levou 276 s e depois 443 s sobre os mesmos dados, e a
caminhada por chave da conferência levou 3 min 35 s numa rodada e 8 min 02 s na do
passo 7. Com as fases de leitura na metade da vazão, o total chega a cerca de 50 min:
reservar isso na janela. O passo 1, se rodado na janela, soma 5 a 7 min 30 s.

Antes: 16 escritas em voo a ≈ 300 ms cada, ≈ 47/s, 6 h 20 min só de escrita.

Cada fase imprime uma linha no início, outra a cada 15 s (mesmo parada numa
chamada lenta) e outra no fim, com documentos, tempo decorrido e documentos/s.
Todo resumo traz `seconds`. O dos passos 1 e 2 traz `rules`, `seconds` (duração total), `moved` (documentos
que mudam de lugar), `censused` (documentos com subcoleções listadas, 0 sem
`--censo-movidos`), `membersOutsideChat` e `subcollections` (documentos por
subcoleção que não é uma `mensagem` comum).

**Prova do censo (passo 0).** O congelamento não lista subcoleções: só caminha
`mensagem` e `resumo` por chave, os dois nomes que as regras do legado aceitam sob
`chat` (decisão de Lucas, 2026-12-08). O passo 0 prova na cópia que não existe um
terceiro nome sob os documentos que se movem. Rodar com as decisões prontas e o
mesmo `--excluir-sem-cliente` do passo 2: conversa `pending` não conta como movida,
e sem a opção as conversas sem cliente ficam `pending` e fora do censo, embora o
manifesto do passo 2 as exclua. `subcollections` precisa sair `{}` ou só
com `resumo`. Qualquer outra chave: parar e incluir o nome em `CHAT_GROUPS`
(`walk.ts`), com os índices de chave, antes da janela. Os dois índices de chave de
`resumo` precisam estar `READY` no destino; sem eles cada página varre o grupo.
Rodado em `migracacao-teste` em 2026-12-09: `subcollections` saiu `{"resumo":38}`,
`membersOutsideChat` 0, 214.271 documentos listados a ≈ 30/s, 2h06 no total.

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
operação concluída ou pretendida; uma retomada nunca o lê, compara o manifesto com o
banco. Manifesto contém dados pessoais: conservar
em `out/`, fora do Git, com o mesmo acesso do backup da migração.

**Execução em lote e em paralelo.** Leituras pontuais (conferências e verificação)
usam `getAll` em lotes de 300, com 16 lotes em voo, e guardam só o fingerprint e o
`updateTime` de cada documento. As coleções e os grupos `mensagem` e `resumo` são lidos por
chave, em páginas de 1000. Os censos opcionais são em largura, com até 256
listagens (`listCollections`/`listDocuments`) em voo. Nunca usa consulta de
todos os descendentes (a classe de `recursiveDelete`, que varre o banco inteiro
no Enterprise, #2234). Escritas e exclusões vão em lotes atômicos de 100 (ou 2 MiB),
até 32 lotes em voo, em caminhos distintos, cada operação com sua precondição nativa
(create exige ausência; update/delete exigem o `updateTime` lido). Lotes vizinhos são
enviados longe um do outro, para não concentrar a carga numa faixa de chaves recém
importada. O ritmo total começa em 500 operações/s e cresce 50% a cada 5 min até 1500;
`--ritmo <50 a 5000>` muda o teto, e uma retomada recomeça a rampa. Toda escrita é
decidida antes da primeira ser aplicada: divergência encontrada na conferência
interrompe a passagem sem escrever nada. Uma alteração que chegue depois dela faz
falhar o lote inteiro, sem sobrescrever; os lotes já aplicados ficam.
As exclusões vão um nível de profundidade por vez, do mais fundo ao raiz, e um
nível só começa depois que o anterior terminou. Depois de uma falha, nada novo
começa, o que já estava em voo termina e o erro original é relançado. O JSONL é
gravado em disco a cada lote aplicado, na ordem em que os lotes terminam. Se a
resposta de um lote se perde, o script relê o lote para saber se ele foi aplicado; se
nem isso responder, registra os caminhos como `unconfirmed`. Uma queda do processo
pode deixar sem linha no log os lotes que estavam em voo (até 3.200 operações); a
retomada os reconhece no banco.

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

**Manifesto v3 (JSONL).** Uma linha de cabeçalho e um registro por linha. Os
documentos inventariados entram só como `{path, fingerprint}`, e o `before` de
cada escrita é um fingerprint; só o `after` leva dados completos. O fingerprint
do plano é calculado em fluxo, sem montar a string inteira, e o arquivo é
escrito e lido linha a linha, então o limite de string do V8 (≈512 Mi
caracteres) não se aplica mais. A v3 acrescenta as linhas `rule`. Manifestos v1
(`.manifest.json` indentado) e v2 são recusados: gerar de novo. O inventário completo continua em memória até o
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
de `resumo` ficou abaixo de 1 s no `--report-only` seguinte, do mesmo dia.

Esse `--report-only` levou 1.065 s, mas as fases somam só cerca de 5 min. O log antigo
abria e fechava o arquivo a cada linha: 0,28 ms por linha, 5 a 6 min para 1,08 milhão.
Gravado em blocos de 64 KiB, 0,15 s. Os outros ≈ 6 min não têm explicação ainda; a
fase `registro (JSONL)` mostra se continuam ali.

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
com triggers e sweeps efetivamente suspensos e seus eventos drenados. Mensagens
`salva`/`enviando` sem `mid` são gravadas como `erro` (regra 1), para nunca serem
reenviadas. Não confundir inbound estacionado com outbound parado.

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
wamid e colisões sem mid. Cada regra automática é testada dos dois lados: um caso
que ela decide e um parecido que ela não pode decidir. O executor é interrompido em cada operação e retomado,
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
