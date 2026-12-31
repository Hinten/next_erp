# Rascunho: texto de privacidade para o atendimento com IA

**Não publicado.** Depende de revisão por advogado. A página pública
(`apps/web/lib/legal/documents.tsx`) só muda, com a data de revisão, quando o texto for
aprovado e **antes** de qualquer conversa real ir para o serviço de modelos, inclusive no
modo sombra e na análise das conversas antigas.

## Seção 5, "Recursos de inteligência artificial": acrescentar

> No atendimento pelo WhatsApp, a organização pode utilizar um assistente virtual para
> responder a dúvidas, consultar produtos, preparar pedidos e registrar solicitações de
> troca ou devolução. O assistente se identifica como virtual no início do atendimento, e é
> possível pedir atendimento humano a qualquer momento.
>
> Para isso, as mensagens da conversa, inclusive áudios e imagens, e os dados do pedido
> necessários à resposta são enviados ao serviço de modelos Google/Vertex AI. Antes do
> envio, o sistema procura e oculta automaticamente dados como CPF, número de cartão, chave
> PIX e e-mail. Essa ocultação é automática e pode falhar: evite enviar esses dados quando
> não forem solicitados.
>
> Orçamentos preparados pelo assistente são revisados por uma pessoa antes do envio.
> Solicitações de devolução que atendam às regras informadas pela loja podem ser aprovadas
> automaticamente; as demais são encaminhadas a uma pessoa. O titular pode solicitar a
> revisão de uma decisão automatizada.
>
> Conversas anteriores podem ser analisadas, com dados de identificação ocultados, para
> melhorar as orientações dadas ao assistente.

## Seção 6, "Transferências internacionais": acrescentar

> O serviço de modelos utilizado no atendimento pode processar os dados fora do Brasil.

## Seção 8, "Conservação e eliminação": acrescentar

> Os registros técnicos das respostas do assistente são eliminados em até 30 dias. A
> conversa segue o prazo de conservação do atendimento.

## Perguntas para o advogado

1. Qual a hipótese legal para o atendimento com IA e para a análise de 24 meses de
   conversas antigas? É preciso registrar a avaliação de legítimo interesse e um relatório
   de impacto?
2. O processamento na localização `global` do Vertex exige qual mecanismo de transferência
   internacional?
3. O texto sobre decisões automatizadas de devolução atende ao art. 20 da LGPD?
4. Os prazos de troca e devolução configurados respeitam o CDC (arts. 18, 26 e 49)?
5. As condições atuais do WhatsApp Business permitem os dois usos acima?
