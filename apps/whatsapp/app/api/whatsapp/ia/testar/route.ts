import { testarIaPedidoSchema } from '@delfrance/schemas';
import { mudarConfigIa } from '@/lib/ia/rotaConfig';
import { testarIa } from '@/lib/ia/testar';

export const dynamic = 'force-dynamic';

/** One turn of a test chat. Nothing is saved or sent. */
export const POST = (req: Request) =>
  mudarConfigIa(req, testarIaPedidoSchema, (db, _uid, pedido) => testarIa(db, pedido));
