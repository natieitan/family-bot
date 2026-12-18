# pdf.js (vendored)

Package: `pdfjs-dist`, version 6.5.438, from the npm registry
(https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-6.5.438.tgz). Licence: Apache-2.0, see LICENSE.
Used only by `public/pdf-text.mjs`, which reads the text layer of a PDF in the owner's browser.

| File here | File in the package | sha256 |
|---|---|---|
| pdf.min.mjs | build/pdf.min.mjs | 3a88402882cfa3e7e72c2c9b5149f52f0f88baf1c5b62aa11a41abdbc2072440 |
| pdf.worker.min.mjs | build/pdf.worker.min.mjs | 1e64c8240e54735ec5913b37acd5134747799cb8c6bb3777c70adbc01232d2aa |
| LICENSE | LICENSE | |

The files are byte-for-byte copies; nothing was edited. They are loaded only when a PDF is chosen.

Left out on purpose, because text extraction does not need them:
- `cmaps/`: character maps for PDFs that use predefined CJK encodings without embedding them.
  Hebrew PDFs carry their own mapping to Unicode.
- `standard_fonts/`, `wasm/`, `iccs/`, `image_decoders/`: needed to draw pages (fonts, images,
  colour), never to read text. The module also turns WebAssembly off, so the page's
  Content-Security-Policy needs no `wasm-unsafe-eval`.
- the `legacy/` build, the viewer in `web/`, type definitions and source maps.

To update: `npm pack pdfjs-dist@<version>` in a scratch directory, copy the three files, update
the version and the hashes above, and run `node scripts/pdf-check.mjs`.
