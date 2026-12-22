import { createHash } from 'node:crypto';
import { recoveryStyles } from '../_recovery/recovery-styles';
import { readRecoveryTarget, recoveryHref } from '../_recovery/recovery-url';

// Some browsers leave sessionStorage in the current tab after Clear-Site-Data.
const clearSession = `
  try {
    window.sessionStorage.clear();
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error;
  }
`;
const resumeScript = "window.location.replace(document.getElementById('continuar').href);";
const fullResetScript = clearSession + resumeScript;

function scriptHash(script: string) {
  return createHash('sha256').update(script).digest('base64');
}
const headers = {
  'Cache-Control': 'private, no-store',
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${scriptHash(resumeScript)}' 'sha256-${scriptHash(fullResetScript)}'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
  'Referrer-Policy': 'no-referrer',
};

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

function page(title: string, content: string): string {
  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title} | Delfrance</title>
    <style>body { margin: 0; }${recoveryStyles}</style>
  </head>
  <body>
    <main class="erp-recovery">
      <div class="erp-recovery__content">
        <h1>${title}</h1>
        ${content}
      </div>
    </main>
  </body>
</html>`;
}

// Serve this directly so it can load without the Next.js client bundle or app layout.
export function GET(request: Request): Response {
  const target = readRecoveryTarget(request.url);

  return new Response(
    page(
      'Limpar o cache e recarregar',
      `<p>O navegador vai limpar o cache e os dados locais deste ERP. Você pode precisar entrar novamente.</p>
        <p>Rascunhos locais, preferências e alterações ainda não sincronizadas podem ser apagados.</p>
        <form class="erp-recovery__actions" method="post" action="${escapeAttribute(recoveryHref(target))}">
          <button class="erp-recovery__primary" type="submit">Limpar o cache e recarregar</button>
          <a href="${escapeAttribute(target)}">Cancelar</a>
        </form>`,
    ),
    { headers },
  );
}

export function POST(request: Request): Response {
  if (request.headers.get('Sec-Fetch-Site') !== 'same-origin') {
    return new Response(
      page(
        'Não foi possível limpar o cache',
        '<p>Abra a página de recuperação e tente de novo.</p>',
      ),
      { status: 403, headers },
    );
  }

  // Existing standalone recovery forms omit modo and always confirm a full reset.
  const mode = new URL(request.url).searchParams.get('modo');
  const full = mode === null || mode === 'completo';
  const target = escapeAttribute(readRecoveryTarget(request.url));
  return new Response(
    page(
      'Reabrindo o ERP',
      `<p><a id="continuar" href="${target}">Voltar à página</a></p>
        <script>${full ? fullResetScript : resumeScript}</script>`,
    ),
    { headers: { ...headers, 'Clear-Site-Data': full ? '"cache", "storage"' : '"cache"' } },
  );
}
