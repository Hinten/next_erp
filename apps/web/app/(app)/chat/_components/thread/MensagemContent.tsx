'use client';

import { useMemo } from 'react';
import { Text } from '@mantine/core';
import DOMPurify, { type Config } from 'dompurify';
import { HighlightedText } from '@/lib/chat/highlight';
import { isHttpUrl } from '@/lib/chat/safeUrl';

/** Cheap heuristic: does the string contain an HTML tag? */
function looksLikeHtml(s: string): boolean {
  return /<[a-z][\s\S]*>/i.test(s);
}

/** Strip tags for a text-only fallback (SSR / no DOM available). */
function stripTags(s: string): string {
  return s.replace(/<[^>]*>/g, '');
}

/**
 * The only markup a message body may keep: inline emphasis, line and paragraph
 * breaks, lists, and links. Everything else — forms and their controls, images,
 * tables, embedded styles — is removed, and a removed element degrades to the
 * text it contained (DOMPurify's `KEEP_CONTENT` default), so a message never
 * loses its words, only its layout.
 *
 * `href` is the single attribute kept, so no element carries `style`, `class`,
 * `id`, `src` or `action`. `span` stays because legacy bodies wrap runs of text
 * in it; without attributes it is inert.
 */
const SANITIZE_CONFIG: Config = {
  ALLOWED_TAGS: ['b', 'strong', 'i', 'em', 'u', 'br', 'p', 'ul', 'ol', 'li', 'span', 'a'],
  ALLOWED_ATTR: ['href'],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  // Second check on the scheme; the hook below is the one that decides.
  ALLOWED_URI_REGEXP: /^https?:/i,
};

// Registered once, at module scope. Without a DOM (the server pass over this
// client module) the library exposes no `addHook`, hence the `isSupported` gate.
//
// It runs after the attribute allow-list, so what it sets survives it: every
// link opens in a new tab with no handle back to this app, and an `href` that is
// not an absolute http(s) URL is dropped, leaving the anchor as plain text. A
// relative one is dropped too — it would resolve against THIS origin.
if (DOMPurify.isSupported) {
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.nodeName !== 'A') return;
    const href = node.getAttribute('href');
    if (href !== null && !isHttpUrl(href)) node.removeAttribute('href');
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  });
}

/**
 * Message body renderer:
 *   - ML-origem HTML (`ORIGEM_RULES[origem].isHtml` AND the body looks like
 *     HTML) → reduced to the {@link SANITIZE_CONFIG} subset and rendered as
 *     markup (legacy `HtmlWidget(sanitizeHtml(conteudo))`,
 *     `mensagem.dart:303-304`);
 *   - otherwise plain text with newlines preserved and the search term
 *     highlighted (highlight is skipped in the HTML branch).
 *
 * DOMPurify needs a DOM; the thread only ever renders client-side (behind
 * `useRequireAuth`, data via `onSnapshot`), so the `typeof window` guard's
 * tag-stripped fallback is a defensive path, not the hot path.
 */
export function MensagemContent({
  conteudo,
  isHtml,
  regex,
  active = false,
}: {
  conteudo: string;
  isHtml: boolean;
  regex: RegExp | null;
  active?: boolean;
}) {
  const html = useMemo(() => {
    if (!isHtml || !looksLikeHtml(conteudo)) return null;
    if (typeof window === 'undefined') return null;
    return DOMPurify.sanitize(conteudo, SANITIZE_CONFIG);
  }, [conteudo, isHtml]);

  if (isHtml && looksLikeHtml(conteudo)) {
    if (html == null) {
      // No DOM yet — render the tag-stripped text so nothing dangerous shows.
      return (
        <Text size="sm" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {stripTags(conteudo)}
        </Text>
      );
    }
    return (
      <Text
        size="sm"
        component="div"
        style={{ wordBreak: 'break-word' }}
        // `html` is the output of the allow-list above: formatting tags and
        // http(s) links only, no other element and no other attribute.
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }

  return (
    <Text size="sm" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
      <HighlightedText text={conteudo} regex={regex} active={active} />
    </Text>
  );
}
