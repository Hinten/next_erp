'use client';

import { Checkbox, Stack, Text } from '@mantine/core';
import { MODO_LI, type RespostaAnuncioLi } from '@delfrance/schemas';

import { ehNovoLi, principalLi, temProblemaLi, temVinculoLi } from '@/lib/loja-integrada/anuncio';
import { ROTULO_PERMITIR_BAIXAR_LI } from '@/lib/loja-integrada/atualizacaoPreco';
import { resumoDasFotosLi } from '@/lib/loja-integrada/fichaAnuncio';
import { semEnviarOFormularioDoProduto } from '../shopee/semEnviarOFormularioDoProduto';

/** The boxes beside the Enviar. `null`: this card has no such box. */
export interface CaixasDoEnvioLi {
  readonly mostrar: boolean | null;
  readonly baixarPreco: boolean | null;
  readonly procurou: boolean | null;
}

export interface EnvioDoCartaoLiProps {
  readonly card: RespostaAnuncioLi;
  readonly caixas: CaixasDoEnvioLi;
  readonly travadas: boolean;
  readonly onMostrar: (marcada: boolean) => void;
  readonly onBaixarPreco: (marcada: boolean) => void;
  readonly onProcurou: (marcada: boolean) => void;
}

/** What an Enviar would do to the store, said before the click, and what a person may ask of it. */
export function EnvioDoCartaoLi({
  card,
  caixas,
  travadas,
  onMostrar,
  onBaixarPreco,
  onProcurou,
}: EnvioDoCartaoLiProps) {
  const caixa = (marcada: boolean, onMudar: (marcada: boolean) => void) => ({
    checked: marcada,
    disabled: travadas,
    onKeyDown: semEnviarOFormularioDoProduto,
    onChange: (e: { currentTarget: { checked: boolean } }) => onMudar(e.currentTarget.checked),
  });
  return (
    <Stack gap="sm">
      <OQueOEnviarFazLi card={card} />
      {caixas.mostrar !== null && (
        <Checkbox label="Mostrar na loja quando terminar" {...caixa(caixas.mostrar, onMostrar)} />
      )}
      {caixas.baixarPreco !== null && (
        <Checkbox
          label={ROTULO_PERMITIR_BAIXAR_LI}
          description={
            'Sem marcar, o envio não baixa nenhum preço na loja. Marcado, ele pode baixar, mas uma ' +
            'queda muito grande não é enviada: confira o preço na loja depois. Vale só para um clique.'
          }
          {...caixa(caixas.baixarPreco, onBaixarPreco)}
        />
      )}
      {caixas.procurou !== null && (
        <Checkbox
          label={`Já procurei no painel e o SKU ${String(card.skuIncerto)} não existe na loja.`}
          description="Só vale se o envio anterior foi há mais de 5 minutos."
          {...caixa(caixas.procurou, onProcurou)}
        />
      )}
    </Stack>
  );
}

/**
 * ⚠️ Nothing while a link has a problem, or a variation is linked and the main product is not: every
 * Enviar is refused then, and the situation says the way out.
 */
function OQueOEnviarFazLi({ card }: { card: RespostaAnuncioLi }) {
  const { vinculos } = card;
  const novo = ehNovoLi(principalLi(card).tipo);
  if (vinculos.some((v) => temProblemaLi(v.tipo)) || (novo && temVinculoLi(card))) return null;
  const novas = vinculos.filter((v) => ehNovoLi(v.tipo)).length;
  const fotos = resumoDasFotosLi(card);
  return (
    <div>
      {card.modo === MODO_LI.dryRun && (
        <Text size="sm" fw={600}>
          Modo de teste: nada disto é gravado na loja.
        </Text>
      )}
      {novo ? (
        <Text size="sm">
          O Enviar cria o produto na loja com o que está salvo no ERP e nesta ficha.
        </Text>
      ) : (
        <Text size="sm">
          O Enviar deixa o produto da loja igual ao ERP e a esta ficha: nome, descrição, peso,
          medidas, categoria, marca, fotos, preço e estoque.{' '}
          <strong>O que foi mudado só no painel da loja é substituído.</strong> Campo vazio mantém o
          da loja.
        </Text>
      )}
      <Text size="sm" fw={fotos.troca ? 700 : undefined}>
        {fotos.texto}
      </Text>
      {!novo && novas > 0 && (
        <Text size="sm">
          {novas === 1
            ? '1 variação sem vínculo vai ser criada na loja. Se ela já está na loja, importe com ' +
              '«Só vincular» antes.'
            : `${String(novas)} variações sem vínculo vão ser criadas na loja. Se alguma já está na ` +
              'loja, importe com «Só vincular» antes.'}
        </Text>
      )}
    </div>
  );
}
