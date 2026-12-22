---
"@delfrance/nfe-app": patch
---

`GET /api/health` answers liveness only — `status`, `service`, `ambiente`, `uf`, `timestamp` — and a runtime misconfiguration returns 503 with the fixed code `nfe-runtime-misconfigured`, the message going to the server log. `verifyCaller` no longer copies the Firebase Admin init message into its 500 body; it keeps the `app/…` code, like the other channel backends.
