// ======================================================================
// 檔案：teatime-frontend/src/classroom/doc.js
// 這是什麼：上課頁用來「照原本的樣子」顯示教材：PDF 一頁一頁畫出來（pdf.js），圖片當成一頁。
// 每頁依需要的大小重畫，放大也清楚（PDF 是向量，不會像截圖一樣糊掉）。
// ======================================================================
import './streamPolyfill.js'; // iPad Safari 讀 PDF 文字要用（見檔案說明）
import * as pdfjs from 'pdfjs-dist';
import workerUrl from './pdfWorker.js?worker&url';
import { segmentsFromItems } from './answerKey.js';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const isPdf = (mime, name) => mime === 'application/pdf' || /\.pdf$/i.test(name || '');
const isImage = (mime, name) => /^image\//.test(mime || '') || /\.(png|jpe?g|webp|gif)$/i.test(name || '');
export const canShowAsPages = (mime, name) => isPdf(mime, name) || isImage(mime, name);

// 打開檔案，回傳 { pages, size(i), render(i, widthPx), close() }；i 從 0 開始
// size(i) 回傳該頁的 { w, h }（任意單位，只看比例）
export async function openDoc(blob, mime = blob.type, name = '') {
    if (isPdf(mime, name)) {
        const pdf = await pdfjs.getDocument({
            data: new Uint8Array(await blob.arrayBuffer()),
            cMapUrl: '/pdfjs/cmaps/', cMapPacked: true,          // 中文 PDF 常用到的字型對照表
            standardFontDataUrl: '/pdfjs/standard_fonts/',
        }).promise;
        const sizes = [];
        for (let i = 1; i <= pdf.numPages; i++) {
            const vp = (await pdf.getPage(i)).getViewport({ scale: 1 });
            sizes.push({ w: vp.width, h: vp.height });
        }
        let task = null;
        return {
            pages: pdf.numPages,
            size: (i) => sizes[i],
            async render(i, widthPx) {
                const page = await pdf.getPage(i + 1);
                const vp = page.getViewport({ scale: widthPx / sizes[i].w });
                const c = document.createElement('canvas');
                c.width = Math.round(vp.width); c.height = Math.round(vp.height);
                const ctx = c.getContext('2d');
                ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
                task = page.render({ canvasContext: ctx, viewport: vp });
                await task.promise;
                return c;
            },
            // 每頁的文字和位置（備課時找題號、答案用；掃描成圖片的 PDF 會是空的）
            async textPages() {
                const out = [];
                for (let i = 1; i <= pdf.numPages; i++) {
                    const tc = await (await pdf.getPage(i)).getTextContent();
                    out.push({ ...sizes[i - 1], segs: segmentsFromItems(tc.items, sizes[i - 1].h, sizes[i - 1].w) });
                }
                return out;
            },
            // 每頁的純文字（下課出題只用「有上到的頁面」）；掃描成圖片的頁面是空字串
            async pageTexts() {
                const out = [];
                for (let i = 1; i <= pdf.numPages; i++) {
                    const tc = await (await pdf.getPage(i)).getTextContent();
                    out.push(tc.items.map(it => (it.str || '') + (it.hasEOL ? '\n' : '')).join('').replace(/[ \t]+/g, ' ').trim());
                }
                return out;
            },
            // 讀圖出題：每頁有沒有圖（不用 AI）。數這頁畫了幾張點陣圖、幾段向量線條（幾何圖、圖表多半是線條）
            async figureScores() {
                const out = [];
                for (let i = 1; i <= pdf.numPages; i++) {
                    const ops = await (await pdf.getPage(i)).getOperatorList();
                    let images = 0, paths = 0;
                    for (const fn of ops.fnArray) {
                        if (fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject
                            || fn === pdfjs.OPS.paintImageMaskXObject) images++;
                        else if (fn === pdfjs.OPS.constructPath) paths++;
                    }
                    out.push({ images, paths });
                }
                return out;
            },
            close() { task?.cancel?.(); pdf.destroy(); },
        };
    }
    if (isImage(mime, name)) {
        const img = await createImageBitmap(blob);
        return {
            pages: 1,
            size: () => ({ w: img.width, h: img.height }),
            async render(_i, widthPx) {
                // 圖片放大不會更清楚，最多畫到原本的大小
                const w = Math.min(Math.round(widthPx), img.width), h = Math.round(img.height * w / img.width);
                const c = document.createElement('canvas');
                c.width = w; c.height = h;
                const ctx = c.getContext('2d');
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(img, 0, 0, w, h);
                return c;
            },
            async textPages() { return []; },
            async pageTexts() { return []; },
            async figureScores() { return [{ images: 1, paths: 0 }]; },
            close() { img.close(); },
        };
    }
    return null;
}
