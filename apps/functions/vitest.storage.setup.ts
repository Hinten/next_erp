// Fail-loud gate. Most suites here wrap themselves in `describe.skipIf(!EMULATED)`,
// keyed on one of these two hosts, and vitest exits 0 on a run that only
// skipped — so a job that lost the emulator env would report green having
// asserted nothing. A local run without emulators still skips quietly.
const missingEmulatorHosts = ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_STORAGE_EMULATOR_HOST'].filter(
  (name) => !process.env[name],
);
if (missingEmulatorHosts.length > 0 && (process.env.CI || process.env.REQUIRE_EMULATOR)) {
  throw new Error(
    `test:storage ran without ${missingEmulatorHosts.join(' and ')} — wrap it in ` +
      '`firebase emulators:exec --config firebase.functions.json --project demo-erp ' +
      '--only firestore,storage,functions` (see .github/workflows/ci-storage.yml).',
  );
}

// Bridges the env that `firebase emulators:exec` injects to what the
// firebase-admin SDK expects, so the storage integration tests talk to the
// emulators rather than a real project.
//
// - Firestore admin auto-detects `FIRESTORE_EMULATOR_HOST` (host:port).
// - Storage admin expects `STORAGE_EMULATOR_HOST` as a full URL, while
//   emulators:exec exports `FIREBASE_STORAGE_EMULATOR_HOST` as host:port —
//   bridge it here.
if (!process.env.STORAGE_EMULATOR_HOST && process.env.FIREBASE_STORAGE_EMULATOR_HOST) {
  process.env.STORAGE_EMULATOR_HOST = `http://${process.env.FIREBASE_STORAGE_EMULATOR_HOST}`;
}

// A project id is required even in demo mode; emulators:exec sets GCLOUD_PROJECT.
if (!process.env.GCLOUD_PROJECT) {
  process.env.GCLOUD_PROJECT = process.env.GCP_PROJECT ?? 'demo-erp';
}
