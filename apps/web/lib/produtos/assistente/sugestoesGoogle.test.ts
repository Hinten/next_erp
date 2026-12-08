import { describe, expect, it } from 'vitest';
import { sugestoesDoGoogleValidas } from './sugestoesGoogle';

const chip =
  '<a class="chip" href="https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc">produto</a>';

describe('Google Search Suggestions', () => {
  it('accepts the provider’s static chip styling and logo with a grounded search link', () => {
    expect(
      sugestoesDoGoogleValidas(`<style>@media (prefers-color-scheme: dark) { .chip { color: #fff; } }</style>
      <div><svg viewBox="0 0 18 18"><path fill="#4285F4" d="M1 1"/></svg>${chip}</div>`),
    ).toBe(true);
  });

  it.each([
    `${chip}<script>alert(1)</script>`,
    `${chip}<svg onload="alert(1)"></svg>`,
    `${chip}<style>@import 'https://example.com/theme.css';</style>`,
    '<a href="https://www.google.com.example.com/search">produto</a>',
    '<a href="javascript:alert(1)">produto</a>',
    '<a href="https://www.google.com/url?q=https://example.com">produto</a>',
  ])('rejects unexpected active markup or links outside Search Suggestions', (html) => {
    expect(sugestoesDoGoogleValidas(html)).toBe(false);
  });
});
