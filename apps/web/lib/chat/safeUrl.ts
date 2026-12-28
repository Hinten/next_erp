/**
 * URL scheme guard for externally-sourced hrefs/srcs in the chat thread —
 * referral-card links (advertiser-supplied `image_url`/`source_url`) and the
 * legacy `anexo_url` (a bare URL persisted on inbound messages). These strings
 * come from outside our control, so only absolute `http:`/`https:` URLs are
 * allowed through; everything else is neutralized.
 *
 * The guard itself lives in `lib/http/httpUrl.ts`, because it is not specific
 * to the chat: the channel clients use the same one on URLs a backend answers
 * with. This module keeps the import path the chat components already use.
 */
export { isHttpUrl } from '@/lib/http/httpUrl';
