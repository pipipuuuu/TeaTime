// ======================================================================
// 檔案：teatime-frontend/src/main.jsx
// 這是什麼：React 的進入點，把 <App /> 畫到 index.html 的 #root。
// ======================================================================
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../index.css'
import App from './App.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
