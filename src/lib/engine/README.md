# Stockfish Engine Notes

The app loads `stockfish`'s lite single-threaded WASM build through
`stockfish.worker.ts`. That path works on ordinary static hosts because it does
not require `SharedArrayBuffer`.

`vite.config.ts` still sets these headers for local dev and preview:

- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Embedder-Policy: require-corp`

Those headers are required before switching to Stockfish's stronger threaded
WASM build. Production hosts such as Netlify, Vercel, or Cloudflare Pages should
serve the same headers if the threaded build is enabled later.
