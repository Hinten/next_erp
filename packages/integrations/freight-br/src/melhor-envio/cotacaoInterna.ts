/**
 * The quote route only this ERP's services call. ⚠️ The Google ID token is minted for this exact
 * URL, so the caller and the route must build it here, from the same `MELHOR_ENVIO_PUBLIC_URL`.
 *
 * Null while the origin is unset or is not HTTPS: the route is then closed.
 */
export function urlCotacaoInterna(origem: string | undefined): string | null {
  const texto = origem?.trim() ?? '';
  if (!URL.canParse(texto)) return null;
  const url = new URL(texto);
  return url.protocol === 'https:' ? `${url.origin}/api/internal/atendimento/cotar` : null;
}
