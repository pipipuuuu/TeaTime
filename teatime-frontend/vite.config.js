import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/api': {
        // 後端位置：預設 8000（start.bat）；同時開第二套測試用後端時可以設 TEATIME_API 指到別的 port
        target: process.env.TEATIME_API || 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
    },
  },
})
