// ======================================================================
// 檔案：teatime-frontend/src/demoPresets.js
// 這是什麼：期末 demo 的預設出題設定。後端 backend-py/services/demo_practice.py（data/demo_practice.json）
//          認得同樣的設定，用事先出好、檢查過的題目（不叫 AI）；改這裡要一起改那邊，不然就照常叫 AI 出題。
//   - WEAK_PRESETS：學生分析頁「針對弱點出題」，學生 ID → 預設勾哪些觀念、題型出幾題（WeakPractice.jsx）
//   - SMART_EXAM_PRESET：智能出題頁預設選的課本單元和題型（CurriculumPicker.jsx、UploadView.jsx）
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
