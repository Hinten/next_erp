import { spawn } from 'node:child_process';

/**
 * Keep Windows from sleeping while the night runs.
 *
 * A hidden PowerShell child calls `SetThreadExecutionState(ES_CONTINUOUS |
 * ES_SYSTEM_REQUIRED)` and then stays alive on that SAME thread (the flag dies
 * with the thread), polling for the orchestrator's pid. When the orchestrator
 * exits — normally or by a crash — the child notices within 30 s and exits,
 * releasing the request. The display may still turn off; the machine does not
 * sleep. It does NOT survive a closed lid set to "sleep" or a power loss: the
 * README's evening checklist covers the power plan.
 *
 * Not Windows: returns a no-op (the dress rehearsal and the night run on the
 * Windows PC, the decision of 2026-12-10).
 */
export function scriptManterAcordado(pid: number): string {
  return [
    '$assinatura = \'[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);\'',
    '$k = Add-Type -MemberDefinition $assinatura -Name Acordado -Namespace Cutover -PassThru',
    // ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001)
    '[void]$k::SetThreadExecutionState([uint32]2147483649)',
    `while (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 30 }`,
  ].join('; ');
}

export function manterAcordado(log: (linha: string) => void): () => void {
  if (process.platform !== 'win32') {
    log('· manter acordado: só no Windows — configure o sono deste sistema à mão');
    return () => undefined;
  }
  // -EncodedCommand takes UTF-16LE base64, which sidesteps every quoting rule.
  const codificado = Buffer.from(scriptManterAcordado(process.pid), 'utf16le').toString('base64');
  const filho = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', codificado],
    { stdio: 'ignore', windowsHide: true },
  );
  filho.on('error', (erro) =>
    log(`⚠️ manter acordado falhou: ${erro.message} — desative o sono à mão`),
  );
  filho.unref();
  log('· Windows: suspensão bloqueada enquanto o orquestrador roda');
  return () => {
    if (filho.exitCode === null) filho.kill();
  };
}
