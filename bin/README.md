# bin: the OpenUSD parser, prebuilt

These files are Hugging Face's work. All credit to the huggingface.js team for
a USD parser and composer that runs anywhere WebAssembly does; it is what lets
a sandboxed SugarBun script read a 3,000-layer USD stage.

| File | What it is |
|---|---|
| `openusd-js-bundle.js` | The JS glue (`usd_wasm.js`), unmodified |
| `usd_wasm_bg.wasm` | The USD loader and composer, compiled from Rust |
| `LICENSE` | Hugging Face's MIT licence, which covers both files |
| `THIRD_PARTY_LICENSES` | Licences of the Rust crates compiled into the WASM |

- **Source:** [huggingface.js / packages/usd-web-viewer](https://github.com/huggingface/huggingface.js/tree/main/packages/usd-web-viewer)
- **Package:** [`@huggingface/usd-web-viewer`](https://www.npmjs.com/package/@huggingface/usd-web-viewer) 0.2.2 on npm
- **Licence:** MIT, Copyright (c) 2023 Hugging Face

## How these were made

Nothing was rebuilt: both files were copied from the published npm tarball
(`npm pack @huggingface/usd-web-viewer@0.2.2`), with `usd_wasm.js` renamed to
`openusd-js-bundle.js`. We use only the loader (`initSync`, `UsdLoader`,
`compose`, `takeScene`), not the package's three.js viewer.

```
sha256  70edd778e79e9441a9e1a0f7c232ba0f6d7149308b657f3e7c60ce7e103be789  openusd-js-bundle.js
sha256  bc6b69dd08c72bf17578449c1858d34563443ff23fd4c8a73233e0edc159daa3  usd_wasm_bg.wasm
```

To build from source instead, follow the package README in huggingface.js
(it builds the WASM with `wasm-pack`). This repo does not carry that source.

See `lib/stage.js` for how SugarBun loads them.
