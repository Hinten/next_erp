import { Anchor } from '@mantine/core';

export function TikTokSellerLink({ href }: { href: string }) {
  return (
    <Anchor href={href} target="_blank" rel="noopener noreferrer" size="sm">
      Abrir pedido no TikTok Shop
    </Anchor>
  );
}
