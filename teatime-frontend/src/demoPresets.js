// ======================================================================
// 檔案：teatime-frontend/src/demoPresets.js
// 這是什麼：期末 demo 的預設出題設定。後端 backend-py/services/demo_practice.py（data/demo_practice.json）
//          認得同樣的設定，用事先出好、檢查過的題目（不叫 AI）；改這裡要一起改那邊，不然就照常叫 AI 出題。
//   - WEAK_PRESETS：學生分析頁「針對弱點出題」，學生 ID → 預設勾哪些觀念、題型出幾題（WeakPractice.jsx）
//   - SMART_EXAM_PRESET：智能出題頁預設選的課本單元和題型（CurriculumPicker.jsx、UploadView.jsx）
//   - DEMO_ANALYSIS、DEMO_PARENT_REPORTS：林小明的 AI 成效分析、家長報告用寫好的內容（只在前端，後端不用改）
// ======================================================================

export const WEAK_PRESETS = {
    // 王大同：氣候圖判讀＋等高線判讀，社會單選 2 題、題組 2 組×2 題
    s03: { topics: ['氣候圖判讀', '等高線判讀'],
           rows: { soc_single: { count: 2 }, soc_group: { unit: 2, sizes: [2, 2] }, soc_short: { count: 0 } } },
};

// 自然 國一上 第2章 養分＋第3章 生物的運輸與防禦：選擇題 4 題、實驗／數據題組 3 組×2 題、非選擇題 0 題
export const SMART_EXAM_PRESET = {
    subject: '自然', grade: '國一', semester: '上', unitIds: ['sc-1a-ch2', 'sc-1a-ch3'],
    rows: { sci_single: { mode: 'single', count: 4 }, sci_group: { mode: 'group', sizes: [2, 2, 2] }, sci_short: { mode: 'single', count: 0 } },
};

/** 選的單元是不是剛好是預設那幾課 */
export const isSmartPresetUnits = (units) => {
    const ids = (units || []).map(u => u.unit_id).sort();
    const want = [...SMART_EXAM_PRESET.unitIds].sort();
    return ids.length === want.length && ids.every((id, i) => id === want[i]);
};

/** 題型設定照預設改（rows 裡沒寫的大題不動） */
export const applyPresetRows = (rows, preset) =>
    rows.map(r => (preset?.[r.key] ? { ...r, ...preset[r.key] } : r));

/** 這份題型設定和預設的題數一樣嗎（題數 0 的大題、配分不算） */
export const sameAsPresetRows = (rows, preset) => {
    const pick = (r) => (r.mode === 'group' ? `${r.key}:g:${r.sizes.join(',')}` : `${r.key}:s:${r.count}`);
    const want = applyPresetRows(rows, preset);
    const live = (list) => list.filter(r => (r.mode === 'group' ? r.sizes.length : r.count) > 0).map(pick).join('|');
    return live(rows) === live(want);
};

// ── 期末 demo：林小明（s01）的 AI 成效分析、家長報告用事先寫好的內容（demo 現場網路不穩，叫 AI 可能等很久）。
//    按了先轉一下（DEMO_DELAY）再顯示，不叫後端 AI。內容照林小明的示範資料寫（seed.py、demo_story.py）。
//    分析的格式：每段「標題：內容」，內容用「；」分成幾點，**粗體** 是重點（StudentsView.jsx 的 AnalysisView 會排版）
export const DEMO_DELAY = 2600;
export const demoWait = (ms = DEMO_DELAY) => new Promise(r => setTimeout(r, ms + Math.random() * 600));

export const DEMO_ANALYSIS = {
    s01: {
        sources: { scores: 5, exams: 6, reports: 7, questions: 3 },
        text: [
            '成績和上課表現：學校段考數學 **62 → 75 分，進步 13 分**；國文 81 → 83 分，表現穩定；作業最低的是 12/13 數學「分數的四則運算」**50 分**，負數乘法和通分都出錯；12/14 數學課**移項已經能一次做對**，但分數和符號題還在失分；國文上課專心，12/12 回報**修辭和字詞解釋**還要留意',
            '卡住的真正原因：**符號沒有先判斷**：計算會做，但起手沒先決定正負；**通分沒有做完**：找到公分母後，沒有把分子各自換好再相減；他問「負數乘負數為什麼會變成正的？」，可見**符號規則還沒和理由連起來**',
            '證據：星星助教第 1 題 (−2/3) × (9/4) 答成 **3/2**，提示「負的嗎？」後就改對成 −3/2，**計算會、只是漏判符號**；第 4 題 −5/6 − 1/4 答成 **−6/10**，說得出「通分」「12」，但**沒有完成同分母相減**；12/07 課堂回報：去括號遇到負號會忘記變號',
            '下次上課這樣教：用第 1、4 題請他**口述步驟**：「判符號 → 算乘積」「找公分母 → 換分子 → 相減」，每一步寫一行；加練**負號在括號前**的題目，檢查他會不會沿用符號；回到他問的「x/3 − 2 = 1 可以先把分母消掉嗎」，讓他**等號兩邊每一項都乘 3**，再比較只乘 x/3 會錯在哪裡',
            '可以跟家長說：數學段考**進步 13 分**，12/14 課堂回報移項已經很穩；目前的失分點很具體：**分數題起手漏看負號、通分後沒算完**；在家可以請他做完題目時，**口頭說一次符號和分母怎麼處理**',
        ].join('\n'),
    },
};

export const DEMO_PARENT_REPORTS = {
    s01: {
        week: '林媽媽您好，小明這週在數學「一元一次方程式」的移項已經掌握得很穩；國文〈夏夜〉作業拿到 90 分，看得出他有認真準備。這週數學課大致專心、內容都能理解，國文課也很專心，複習內容大致能掌握。\n\n'
            + '您提到想再加強一元一次方程式，下一堂數學課會上一元一次方程式的應用問題，也會一起加強分數運算中的通分與正負號；國文則會再練習修辭和字詞解釋。有任何問題歡迎回覆，謝謝！',
        month: '林媽媽您好，跟您分享小明這個月的學習狀況：\n\n'
            + '數學：學校段考從 62 分進步到 75 分，進步很明顯；課堂上一元一次方程式的移項已經能一次做對。目前比較需要加強的是分數的四則運算，12/13 的作業拿到 50 分，主要是起手漏看負號、通分後沒有算完。\n'
            + '國文：段考從 81 分到 83 分，表現穩定；〈夏夜〉作業拿到 90 分，上課也很專心，修辭和字詞解釋可以再熟練一點。\n\n'
            + '下個月數學會先把分數的符號判斷和通分步驟練熟，國文會多做修辭和字詞的練習。在家可以請小明做完題目時，口頭說一次符號和分母怎麼處理，對他很有幫助。有任何問題歡迎回覆，謝謝！',
    },
};
