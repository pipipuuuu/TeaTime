import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { cpSync, existsSync, readFileSync, statSync } from 'node:fs'
import { join, normalize } from 'node:path'

// pdf.js 顯示中文 PDF 要用到字型對照表（cmaps）和標準字型：
// 開發時直接從 node_modules 給，打包時複製到 dist/pdfjs/
const PDFJS_DIR = join(import.meta.dirname, 'node_modules', 'pdfjs-dist')
function pdfjsAssets() {
  return {
    name: 'pdfjs-assets',
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const rel = normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^([/\\])+/, '')
        if (!/^(cmaps|standard_fonts)[/\\]/.test(rel)) return next()
        const file = join(PDFJS_DIR, rel)
        if (!existsSync(file) || !statSync(file).isFile()) return next()
        res.setHeader('Cache-Control', 'max-age=86400')
        res.end(readFileSync(file))
      })
    },
    closeBundle() {
      for (const d of ['cmaps', 'standard_fonts']) {
        cpSync(join(PDFJS_DIR, d), join(import.meta.dirname, 'dist', 'pdfjs', d), { recursive: true })
      }
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pdfjsAssets()],
  // pdf.js 的 worker（src/classroom/pdfWorker.js）是 ES module，打包時維持 module 格式（pdf.js 用 type: 'module' 開 worker）
  worker: { format: 'es' },
  server: {
    // 用 cloudflared 把本機開給手機／同學測試時，網址是 xxx.trycloudflare.com：要允許，不然 Vite 會擋
    allowedHosts: ['.trycloudflare.com'],
    proxy: {
      '/api': {
        // 後端位置：預設 8000（start.bat）；同時開第二套測試用後端時可以設 TEATIME_API 指到別的 port
        target: process.env.TEATIME_API || 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
    },
  },
})
