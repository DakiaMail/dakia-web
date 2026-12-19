# Documentation screenshots

Captured 2026-12-19 in Chrome using the compiled demo from source revision `59598e995edd25ddd04045af957cc18ec52e255f`. The desktop viewport was 1440 × 960 and mobile was 390 × 844 at device scale 1. The demo uses fictional mail. Its French-to-English translation is a prepared example, not a benchmark of either translation engine.

Run `npm ci` and `npm run build:demo`, then `npm exec --workspace @dakia/web -- vite preview --host 127.0.0.1 --outDir dist-demo --port 5188 --strictPort`. Use separate clean browser contexts on loopback. Use light mode for desktop and dark mode for mobile.

Open All for the attention summary, switch to Conversations, then select All and Transactions. Clear the filter and search for `subject:"Les maquettes"`. Capture the results, open Sofia’s message, then choose Translate to English. The legacy filename `automated.webp` now shows search results. Open a new message and choose Send later without sending. On mobile open Maya’s launch conversation to show its attachment.

Export the unaltered frames with `cwebp -q 90 -metadata none`.

| File | Pixels | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| `attention.webp` | 1440 × 960 | 60454 | `a1f397cc18ccf2bc214ef26c0db9f15895c3f723590453e6469e41b272bd1cfb` |
| `automated.webp` | 1440 × 960 | 28262 | `08a2b1184e7e4023e643ffb7bf6a3a5b40056ead7521e60094078b9d1815b981` |
| `compose.webp` | 1440 × 960 | 48354 | `086d7ce96a63b3e2617ea74661a6c7c8962c093066fbf8bce0a3c19cc0fcc2b8` |
| `inbox-mobile.webp` | 390 × 844 | 39916 | `06b3b8573b792819099ef3dd7ce441c8692492ad4869598d3e3aa0bf668830ac` |
| `personal.webp` | 1440 × 960 | 66408 | `103266fc1902556be613dbdd73637d2d2cc92bc9ed20f3f1fb1208f8ee797bba` |
| `reader-mobile.webp` | 390 × 844 | 17686 | `b661bc71f185f730fd9e3408d377226216d6ee271b03499ccf036f0d6b9d1e2e` |
| `transactions.webp` | 1440 × 960 | 27314 | `97b3c3008f7592e6a962197745c321f200a9ace43580577597ab30e59e3b0a3e` |
| `translation-original.webp` | 1440 × 960 | 46226 | `660e20c36c96f86e4ba738e483721d582528c4529f9ef7eabb957960c9173314` |
| `translation.webp` | 1440 × 960 | 45126 | `84b703e7ba19d2453d9176dfdb4a43adf1af27c932acbebed50f65346433beda` |
