// libheif-js ships an emscripten d.ts for the raw wasm module only, not for the
// `HeifDecoder` wrapper its `wasm-bundle` entry exports. `heic.ts` declares the
// small slice it calls and narrows to it; this keeps the import typed `unknown`.
declare module 'libheif-js/wasm-bundle' {
  const libheif: unknown;
  export default libheif;
}
