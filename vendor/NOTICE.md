# Third-party media libraries

The editor loads these browser bundles locally. The WebAssembly payloads are embedded in their respective JavaScript files.

| Local file | Distribution | Source and license |
| --- | --- | --- |
| `mediabunny.min.js` | `mediabunny@1.66.4`, distributed as `mediabunny.min.cjs` | [Mediabunny source](https://github.com/Vanilagy/mediabunny/tree/2953e86300eb0b086a7e7e4aeaa0d9afd345339e), [Mozilla Public License 2.0](licenses/mediabunny-MPL-2.0.txt) |
| `mediabunny-aac-encoder.min.js` | `@mediabunny/aac-encoder@1.66.4` | [Extension source](https://github.com/Vanilagy/mediabunny/tree/2953e86300eb0b086a7e7e4aeaa0d9afd345339e/packages/aac-encoder), [Mozilla Public License 2.0](licenses/mediabunny-MPL-2.0.txt) |
| `h264-mp4-encoder.web.js` | `h264-mp4-encoder@1.0.12` | [Encoder and build source](https://github.com/TrevorSundberg/h264-mp4-encoder/tree/6d177fd043157606224cef4702e134dd31f6adfa), [MIT license](licenses/h264-mp4-encoder-MIT.md) |
| `three-glb.min.js` | `three@0.187.0` including GLTFLoader, bundled with esbuild | [Three.js r187](https://github.com/mrdoob/three.js/tree/r187), [MIT license](licenses/three-MIT.txt) |

To rebuild the Three.js browser bundle, run `npm ci` and `npm run build` in `tools/three/`.

The AAC extension includes FFmpeg's AAC encoder under LGPL 2.1 or later. [Exact source and build instructions](licenses/aac-build-and-sources.md) · [FFmpeg license notice](licenses/ffmpeg-license.md) · [LGPL 2.1](licenses/ffmpeg-LGPL-2.1.txt)

The fallback H.264 encoder includes minih264 and libmp4v2. [minih264 source](https://github.com/TrevorSundberg/minih264/tree/25f441086ac8f2eef1c883476c095f9397843ac8) · [CC0](licenses/minih264.txt) · [libmp4v2 source](https://github.com/TrevorSundberg/libmp4v2/tree/d49b4466ed76fc23b59e31a5f7f10f34b30ad7c4) · [Mozilla Public License 1.1](licenses/libmp4v2.txt)
