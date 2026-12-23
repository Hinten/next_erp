import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { MensagemContent } from './MensagemContent';

/**
 * Render a body and hand back the element that received it. Scoped to the
 * message element on purpose: the provider injects its own `<style>` into the
 * container, which would answer every "no stylesheet" assertion for it.
 */
function renderBody(conteudo: string, isHtml: boolean): HTMLElement {
  const { container } = render(
    <MantineTestProvider>
      <MensagemContent conteudo={conteudo} isHtml={isHtml} regex={null} />
    </MantineTestProvider>,
  );
  const body = container.querySelector<HTMLElement>('.mantine-Text-root');
  if (!body) throw new Error('message body element not rendered');
  return body;
}

function renderHtml(conteudo: string): HTMLElement {
  return renderBody(conteudo, true);
}

describe('MensagemContent — HTML-origem bodies', () => {
  it('keeps bold, line breaks and an https link', () => {
    const root = renderHtml(
      'Olá <b>cliente</b>,<br>veja <a href="https://example.com/pedido?id=1">seu pedido</a>.',
    );

    expect(root.querySelector('b')?.textContent).toBe('cliente');
    expect(root.querySelectorAll('br')).toHaveLength(1);
    const link = root.querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://example.com/pedido?id=1');
    expect(link?.textContent).toBe('seu pedido');
  });

  it('opens every link in a new tab with no opener', () => {
    const link = renderHtml('<a href="http://example.com/a" target="_self">ver</a>').querySelector(
      'a',
    );

    expect(link?.getAttribute('href')).toBe('http://example.com/a');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('keeps the remaining formatting tags: emphasis, paragraphs and lists', () => {
    const root = renderHtml(
      '<p><strong>a</strong> <i>b</i> <em>c</em> <u>d</u></p><ul><li>um</li></ul><ol><li>dois</li></ol>',
    );

    for (const tag of ['p', 'strong', 'i', 'em', 'u', 'ul', 'ol']) {
      expect(root.querySelector(tag), tag).not.toBeNull();
    }
    expect(root.querySelectorAll('li')).toHaveLength(2);
  });

  it('removes an embedded stylesheet and keeps the text around it', () => {
    const root = renderHtml('<style>body { display: none }</style><p>Texto da mensagem</p>');

    expect(root.querySelector('style')).toBeNull();
    expect(root.textContent).toContain('Texto da mensagem');
    expect(root.textContent).not.toContain('display');
  });

  it('removes a form and its controls and keeps the text inside it', () => {
    const root = renderHtml(
      '<form action="https://example.com/coleta">Confirme seus dados <input name="senha" type="password"><button>Enviar</button></form>',
    );

    expect(root.querySelector('form')).toBeNull();
    expect(root.querySelector('input')).toBeNull();
    expect(root.querySelector('button')).toBeNull();
    expect(root.querySelector('[action]')).toBeNull();
    expect(root.textContent).toContain('Confirme seus dados');
    expect(root.textContent).toContain('Enviar');
  });

  it('removes an image and keeps the text beside it', () => {
    const root = renderHtml('Foto do produto: <img src="https://example.com/p.png" alt="produto">');

    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('[src]')).toBeNull();
    expect(root.textContent).toContain('Foto do produto:');
  });

  it('drops a style attribute and every other attribute, keeping the element', () => {
    const root = renderHtml(
      '<span style="position:fixed;inset:0" class="x" id="y" data-k="v" aria-label="z" onclick="void 0">aviso</span>',
    );

    const span = root.querySelector('span');
    expect(span?.textContent).toBe('aviso');
    expect(span?.attributes).toHaveLength(0);
    expect(root.querySelector('[style*="fixed"]')).toBeNull();
  });

  it.each([
    ['a script scheme', 'javascript:alert(1)'],
    ['a data scheme', 'data:text/html,<b>x</b>'],
    ['a path on this origin', '/configuracoes'],
    ['a scheme-relative address', '//example.com/a'],
  ])('drops an href that is %s and keeps the link text', (_caso, href) => {
    const root = renderHtml(`<p>Leia: <a href="${href}">clique aqui</a></p>`);

    const link = root.querySelector('a');
    expect(link?.hasAttribute('href')).toBe(false);
    expect(root.textContent).toContain('clique aqui');
  });

  it('degrades a table to its text', () => {
    const root = renderHtml('<table><tr><td>Tamanho</td><td>M</td></tr></table>');

    expect(root.querySelector('table')).toBeNull();
    expect(root.textContent).toContain('Tamanho');
    expect(root.textContent).toContain('M');
  });
});

describe('MensagemContent — plain bodies', () => {
  it('renders markup as literal text when the origem is not an HTML one', () => {
    const body = renderBody('use <b>negrito</b>', false);

    expect(body.querySelector('b')).toBeNull();
    expect(body.textContent).toBe('use <b>negrito</b>');
  });
});
