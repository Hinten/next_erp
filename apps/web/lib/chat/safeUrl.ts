/**
 * URL scheme guard for externally-sourced hrefs/srcs in the chat thread —
 * referral-card links (advertiser-supplied `image_url`/`source_url`) and the
 * legacy `anexo_url` (a bare URL persisted on inbound messages). These strings
 * come from outside our control, so only absolute `http:`/`https:` URLs are
 * allowed through; everything else is neutralized.
 *
 * The guard itself is the shared `isHttpUrl` of the schemas package, because it
 * is not specific to the chat. This module keeps the import path the chat
 * components already use.
 */
export { isHttpUrl } from '@/lib/http/httpUrl';
