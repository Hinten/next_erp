'use client';

import { LoadErrorScreen } from './_recovery/LoadErrorScreen';

export default function GlobalError() {
  return (
    <html lang="pt-BR">
      <body style={{ margin: 0 }}>
        <LoadErrorScreen />
      </body>
    </html>
  );
}
