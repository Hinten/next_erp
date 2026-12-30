import { salvarConfigIa, salvarConfigIaSchema } from '@/lib/ia/config';
import { mudarConfigIa } from '@/lib/ia/rotaConfig';

export const dynamic = 'force-dynamic';

/** Saves the AI attendant's settings and the draft of its prompt. */
export const POST = (req: Request) => mudarConfigIa(req, salvarConfigIaSchema, salvarConfigIa);
