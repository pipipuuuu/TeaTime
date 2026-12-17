// ======================================================================
// 檔案：teatime-frontend/src/examSections.js
// 這是什麼：各科的出題題型（試卷大題）設定，智能出題（UploadView）和學生頁的針對弱點出題（WeakPractice）共用同一份。
// 參考國中段考卷：依「一、二、三…」大題順序排列。每個大題都能切換「單題／題組」：
//   單題：count 題，每題獨立（subType 決定專屬出題指示）
//   題組：sizes = 每一組各自的小題數；每組由 AI 先寫共用題材，再出該題型的小題
//         groupType 為專屬題組寫法（克漏字、閱讀測驗、數學情境…），沒有則用通用題材
// ======================================================================
// R(key, subType, type, label, desc, { mode, count, sizes, groupType, points })
const R = (key, subType, type, label, desc, o = {}) => ({
    key, subType, type, label, desc,
    mode:      o.mode      ?? 'single',
    count:     o.count     ?? 0,
    sizes:     o.sizes     ?? [],
    groupType: o.groupType ?? null,
    points:    o.points    ?? 2,
});

export const SUBJECT_SECTIONS = {
    '國文': [
        R('zh_phonetic',   'zh_phonetic',   'fill',   '字音字形', '注音寫國字／國字寫注音', { count: 4, points: 1 }),
        R('zh_annotation', 'zh_annotation', 'fill',   '注釋',     '解釋字詞意義',           { count: 3 }),
        R('zh_correction', 'zh_correction', 'fill',   '改錯字',   '找出錯字並訂正',         { count: 2 }),
        R('zh_choice',     'single',        'single', '選擇題',   '四選一，唯一正解',       { count: 8, groupType: 'zh_reading_group' }),
        R('zh_reading',    'zh_reading',    'single', '閱讀測驗', '短文閱讀後作答',         { mode: 'group', count: 3, sizes: [3], groupType: 'zh_reading_group' }),
        R('zh_poem_read',  'single',        'single', '詩詞賞析', '詩詞字義、意境、修辭',   { mode: 'group', count: 2, sizes: [], groupType: 'zh_poem_group' }),
        R('zh_poem',       'zh_poem',       'short',  '翻譯詩句', '詩句譯為白話',           { count: 1, points: 4, groupType: 'zh_poem_group' }),
    ],
    '英文': [
        R('en_grammar',   'en_grammar',   'single', '字彙與文法',   '單句選擇，考字彙與文法',       { count: 8 }),
        R('en_cloze',     'en_cloze',     'single', '克漏字',       '短文空格選填',                 { mode: 'group', count: 3, sizes: [5], groupType: 'en_cloze_group' }),
        R('en_reading',   'en_reading',   'single', '閱讀測驗',     '閱讀短文後作答',               { mode: 'group', count: 3, sizes: [4], groupType: 'en_reading_group' }),
        R('en_initial',   'en_initial',   'fill',   '字首單字填空', '依字首提示寫出單字',           { count: 4 }),
        R('en_guided',    'en_guided',    'short',  '依提示作答',   '重組、改疑問句、造問句、改錯（題組＝連續作答）', { count: 2, groupType: 'en_guided_group' }),
        R('en_translate', 'en_translate', 'short',  '整句式翻譯',   '中翻英完整句子',               { count: 2, points: 3 }),
    ],
    '數學': [
        R('math_single', 'single',      'single',      '選擇題', '四選一，唯一正解', { count: 8, points: 4, groupType: 'math_scenario_group' }),
        R('math_fill',   'fill',        'fill',        '填充題', '填入答案',         { count: 4, points: 5, groupType: 'math_scenario_group' }),
        R('math_calc',   'calculation', 'calculation', '計算題', '列式求解',         { count: 2, points: 8, groupType: 'math_scenario_group' }),
    ],
    '自然科學': [
        R('sci_single', 'single', 'single', '選擇題',         '四選一，唯一正解',       { count: 10, points: 3, groupType: 'sci_experiment_group' }),
        R('sci_group',  'single', 'single', '實驗／數據題組', '實驗或數據表＋數題選擇', { mode: 'group', count: 3, sizes: [3, 3], points: 3, groupType: 'sci_experiment_group' }),
        R('sci_short',  'short',  'short',  '非選擇題',       '文字說明作答',           { count: 2, points: 4, groupType: 'sci_experiment_group' }),   // 段考通常有幾題要寫文字說明
    ],
    '社會': [
        R('soc_single', 'single', 'single', '單選題', '四選一，唯一正解',                 { count: 15, groupType: 'soc_source_group' }),
        R('soc_group',  'single', 'single', '題組題', '史料、統計表或地圖文字描述＋數題', { mode: 'group', count: 3, sizes: [3, 3], groupType: 'soc_source_group' }),
        R('soc_short',  'short',  'short',  '簡答題', '文字說明作答',                     { count: 2, points: 4, groupType: 'soc_source_group' }),
    ],
    // 其他科目（作業系統、會計、程式設計…）：通用題型
    '其他': [
        R('gen_single',   'single',      'single',      '選擇題', '四選一，唯一正解',   { count: 8, points: 3 }),
        R('gen_multiple', 'multiple',    'multiple',    '多選題', '答案 2～4 個',       { count: 0, points: 4 }),
        R('gen_fill',     'fill',        'fill',        '填充題', '填入答案',           { count: 4, points: 3 }),
        R('gen_short',    'short',       'short',       '簡答題', '文字說明作答',       { count: 2, points: 6 }),
        R('gen_calc',     'calculation', 'calculation', '計算題', '列式求解',           { count: 0, points: 8 }),
    ],
};

/** 這一列（一個大題）共幾題 */
export const rowCount = (r) => (r.mode === 'group' ? r.sizes.reduce((a, n) => a + n, 0) : r.count);

/** 這一科預設的大題（複製一份，改了不會動到設定） */
export const defaultSections = (subject) =>
    (SUBJECT_SECTIONS[subject] || SUBJECT_SECTIONS['數學']).map(r => ({ ...r, sizes: [...r.sizes] }));

/** 學習紀錄的科目 → 題型表的科目（自然 → 自然科學；表裡沒有的用通用題型） */
export const sectionSubject = (subject) => {
    const s = (subject || '').trim();
    if (SUBJECT_SECTIONS[s]) return s;
    if (/自然|理化|生物|物理|化學|地科/.test(s)) return '自然科學';
    if (/歷史|地理|公民/.test(s)) return '社會';
    return '其他';
};

/** 大題設定 → generate_exam 的 sections（題數是 0 的大題不送） */
export const toSections = (rows) => rows
    .filter(r => rowCount(r) > 0)
    .map(r => r.mode === 'group'
        ? { kind: 'group', title: r.label, type: r.type, subType: r.subType,
            groupType: r.groupType, groupSizes: r.sizes, groupCount: r.sizes.length, points: r.points }
        : { kind: 'single', title: r.label, type: r.type, subType: r.subType, count: r.count, points: r.points });
