// pdf.js 的背景 worker：先補上 Safari 缺的功能（見 streamPolyfill.js），再載入 pdf.js 原本的 worker
import './streamPolyfill.js';
import 'pdfjs-dist/build/pdf.worker.min.mjs';
