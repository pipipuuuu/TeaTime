// 課後 AI 助教設定範本
//
// 使用方式：把這個檔案複製一份，改名為 config.js，再填入自己的設定。
// config.js 不會被上傳到 GitHub（寫在 .gitignore 裡），所以各自的網址和 Key 不會外流。
//
// provider 決定用哪一個 AI：
//   "cloudflare"：透過 Cloudflare Worker 使用 Workers AI（Llama，每天有免費額度）
//                 workerUrl 填 Worker 的網址，例如 "https://tutor.你的名字.workers.dev"
//   "claude"    ：直接呼叫 Claude API（付費），apiKey 填 Claude API Key
//                 注意：放在這裡的 Key 會被任何能打開這個網頁的人看到，只適合自己測試。
//
// 兩個都留空時，系統會使用示範模式。
//
// voice 決定助教的聲音：
//   "cloud"  ：透過 Worker 使用 Azure 雲端語音，比較像真人（設定方式見 cloudflare/設定教學.md 第 7 步）
//              還沒設定或額度用完時，會自動改用瀏覽器的聲音
//   "browser"：只用瀏覽器內建的聲音
//
// mode 決定系統要不要檢查 AI 的輸出（課程的 System 1 / System 2）：
//   "sys1"：完全相信 AI，連作業都由 AI 批改；格式重試、題目檢查、報告引用檢查、「懂了」限制都關閉
//   "sys2"：打開上面所有檢查，作業由程式批改
//
// googleClientId：「連接 Google 日曆」用的 OAuth 用戶端 ID（申請步驟見 README「Google 日曆」）
//   用戶端 ID 不是密碼，放在網頁裡沒關係；留空時按鈕會提示還沒設定
window.TUTOR_CONFIG = {
  provider: "cloudflare",
  workerUrl: "",
  apiKey: "",
  model: "claude-opus-5-5",
  voice: "cloud",
  googleClientId: "",
  mode: "sys1"
};
