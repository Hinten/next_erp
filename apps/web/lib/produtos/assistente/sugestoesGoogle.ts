const TAGS = new Set(['style', 'div', 'span', 'a', 'svg', 'path', 'circle', 'title']);
const ATRIBUTOS = new Set([
  'class',
  'id',
  'href',
  'target',
  'rel',
  'title',
  'role',
  'aria-label',
  'aria-hidden',
  'dir',
  'lang',
  'width',
  'height',
  'viewbox',
  'fill',
  'xmlns',
  'd',
  'fill-rule',
  'clip-rule',
  'cx',
  'cy',
  'r',
]);

/** Accept only the provider's static chip, before rendering it in an isolated style scope. */
export function sugestoesDoGoogleValidas(html: string): boolean {
  const template = document.createElement('template');
  template.innerHTML = html;
  const links = template.content.querySelectorAll('a[href]');
  if (!links.length) return false;
  return [...template.content.querySelectorAll('*')].every((el) => {
    const tag = el.localName.toLowerCase();
    if (!TAGS.has(tag)) return false;
    if (
      tag === 'style' &&
      /@(?:import|font-face|namespace)|url\s*\(|image-set\s*\(|\\|position\s*:\s*(fixed|sticky)/i.test(
        el.textContent ?? '',
      )
    )
      return false;
    return [...el.attributes].every((attr) => {
      const nome = attr.name.toLowerCase();
      if (!ATRIBUTOS.has(nome)) return false;
      if (nome === 'fill' && !/^(?:none|currentColor|#[\da-f]{3,8})$/i.test(attr.value))
        return false;
      if (nome !== 'href') return true;
      if (tag !== 'a' || !URL.canParse(attr.value)) return false;
      const url = new URL(attr.value);
      if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
      if (url.hostname === 'vertexaisearch.cloud.google.com')
        return url.pathname.startsWith('/grounding-api-redirect/');
      return (
        ['www.google.com', 'www.google.com.br'].includes(url.hostname) && url.pathname === '/search'
      );
    });
  });
}
