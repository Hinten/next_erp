import { publicarPromptIa, publicarPromptIaSchema } from '@/lib/ia/config';
import { mudarConfigIa } from '@/lib/ia/rotaConfig';

export const dynamic = 'force-dynamic';

/** Publishes the draft of the prompt, or restores an older version. */
export const POST = (req: Request) => mudarConfigIa(req, publicarPromptIaSchema, publicarPromptIa);
