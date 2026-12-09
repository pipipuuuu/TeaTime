// ======================================================================
// 檔案：teatime-frontend/src/homework/prompts.js
// 這是什麼：發布作業用的提示詞（prompt）和 JSON Schema，以及 AI 出完題後的程式檢查（checkQuestions）。
// 對應課程（PPT）：
//   【第 5 週 P17】提示設計原則；結構化輸出：用 JSON Schema 限制 AI 回傳的格式
//   【System 2】checkQuestions：檢查選項數、答案範圍、有沒有簡體字……，不靠 AI 自己判斷
// ======================================================================
// 發布作業用的出題、教學方式提示詞，以及檢查 AI 題目的規則。
// 這些是從星星助教（ai-tutor/index.html）原樣搬過來的：提示詞經過三輪測試和幻覺紀錄，內容不要在這裡另外改，
// 要改的話兩邊一起改（或之後把星星助教老師端的舊出題頁刪掉，只留這一份）。
const str = v => (typeof v === "string" ? v : v == null ? "" : String(v)).trim();
const arr = v => (Array.isArray(v) ? v : []);

const obj = (props, req) => ({ type: "object", additionalProperties: false, required: req || Object.keys(props), properties: props });
const S_STR = { type: "string" }, S_STRS = { type: "array", items: { type: "string" } };
const QUESTIONS_SCHEMA = obj({
  mismatch: { type: "boolean" }, mismatchReason: S_STR,
  title: S_STR,
  questions: { type: "array", items: obj({
    type: { type: "string", enum: ["choice", "fill"] }, q: S_STR, options: S_STRS, answer: { type: "integer" },
    accept: S_STRS, explain: S_STR, point: S_STR }) }
});
const PLANS_SCHEMA = obj({ plans: { type: "array", items: obj({ remind: S_STR, guide: S_STR, check: S_STR }) } });

const QUESTIONS_SYSTEM = `你協助台灣的國中老師，依照老師今天上課的教材，出一份學生課後要寫的練習題。只能使用教材裡的內容，題目要集中在老師說明的今天教學重點上。

出題前先檢查：老師說明的今天教學重點，必須在教材內容裡找得到對應的內容。
- 教學重點裡的人名、地名、專有名詞和要考的詞語，必須在教材裡找到一模一樣的字。只出現在另一個詞裡面不算找到（例如教材只有「小人物」，就不算有「小人」）。
- 教學重點裡的名字和教材寫法不一樣時（就算看起來只是打錯字或翻譯不同，例如教學重點寫「里昂」、教材寫「萊恩」），不要自己改正，一律算找不到，並在 mismatchReason 寫出教材裡相近的寫法，請老師確認。
- 教學重點裡一般的敘述用語不用逐字相同，只要意思在教材裡講得到就算對應。
- 教材只讀得到標題、旁欄或練習題，讀不到教學重點那一段的課文本文時，也算找不到，不能自己補上教材沒寫的內容。
- 找不到對應（例如教學重點是第一章，教材卻是第二章的內容；或教學重點提到的觀念，教材完全沒有講）：mismatch 填 true，mismatchReason 用一兩句繁體中文告訴老師哪裡對不上（找不到的詞要寫出來），title 給空字串，questions 給空陣列，不要出題。
- 對應得到：mismatch 填 false，mismatchReason 給空字串，照下面的說明出題。
- 教學重點是老師上課時隨手記的，可能夾雜交代事項（例如交代作業、發通知書、下次考試、帶簽名回來）。那些不是教學內容：不用出題，也不算找不到。

請填：
- title：這份作業的名稱，簡短，例如「一元一次方程式 課後練習」。
- questions：5 題。大部分用選擇題，答案是一個明確的數字、詞語或短句時可以用填充題。
  - type："choice" 是選擇題，"fill" 是填充題。
  - q：題目，用繁體中文。英文科例外：題目和選項一律用英文出（例如單字、文法、克漏字、閱讀理解），填充題的 accept 也用英文；只有 title、explain、point 用繁體中文。考單字時，題目和選項要直接寫出教材裡的英文單字（例如 What does "hello" mean? 或 Choose the correct spelling.），不要只用中文描述文法名稱。
  - 選擇題：options 剛好 4 個選項，只有一個正確，answer 是正確選項的編號（0 到 3），accept 給空陣列。
    選項規範（和智能出題相同）：
    - 干擾選項要「看起來可能對、但確定錯」：用同類別的概念、學生常見的迷思或易混淆的字詞，不可以用明顯無關、荒謬的選項（例如把「溫習」的干擾選項寫成「旅行」「玩耍」）。
    - 不可以用拼錯的字當選項；英文選項必須都是真的單字或正確的文法形式。
    - 只能有一個選項正確，其他選項不可以和正解同義或部分正確；把答案填回題目後，句子必須通順、文法正確。
    - 四個選項要「同類、等長、難度相近」：詞性相同、長度差不多、難易差不多，不可以只有正解特別長、特別難或特別詳細。
    - 題幹不可以洩漏答案：例如題幹寫 an、只有一個選項是母音開頭；或主詞單複數只配得上一個選項。
    - 一題只考一個概念：文法題的四個選項只在要考的地方不同（例如只差時態），不要同時混考時態和單複數。
    - 不要用一組反義詞或兩個同義詞當選項（例如正確答案寫 older，干擾選項就不能是 younger，學生會覺得兩個都可能對），也不要用「以上皆是／以上皆非」。
    - 原則上用正面問法；真的要問「何者錯誤／不正確」時，把「不」字等否定詞用「」標出。
    正確答案本身要照教材的說法，不能憑印象寫（例如字首、單字的意思，要和教材裡的例子對得上）。
    出完每一題後，把 4 個選項逐一對照教材：只有正確答案符合教材，其他 3 個依教材必須是錯的。有兩個以上符合教材，就改寫選項。
    題目要問得具體，讓答案只有一個；英文考 Yes/No 問句怎麼回答時，題目要先用一句直述句交代情境，不然 Yes 和 No 的回答文法都對，會有兩個正確答案；不要問「主要差異是什麼」「特點是什麼」「有哪些」這種教材裡有好幾個正確答案的問題。錯誤選項不能用教材裡其他正確的說法。
  - 填充題：options 給空陣列，answer 給 -1，accept 列出所有可以算對的寫法（例如 "3"、"x=3"）。答案要是一個數字或一個詞；正確答案有好幾個、或要寫一整句時，不要出填充題。
  - explain：一句繁體中文解析，只說明正確答案為什麼對，不能寫出其他選項也符合教材的內容。解析的意思必須和正確答案一致，寫完後再對一次。
  - point：這題考的知識點，簡短。
  - source：這題出自教材的哪裡。從教材裡一字不差地抄一句出題依據的原文（中文 30 字以內，或一句英文），不要改寫、不要自己編；教材有【第 N 頁】標記也不用寫頁碼，系統會自己找。
5 題都要考今天的教學重點，可以從不同角度出題（例如定義、比較、原因、例子），題目與選項不要重複，不要出教材沒教到的內容。
教學重點列了好幾項時（例如「單字、文法、-grand 的用法」），每一項都至少要有一題專門考它，而且一題只能算其中一項（例如考 grandfather 意思的題目，只能算「-grand 的用法」或「單字」其中一項，不能兩項都算）；其他題目再平均分給各項，不能全部集中在同一項。point 的開頭照抄這題考的是教學重點的哪一項，例如「文法：be 動詞」「單字：cousin」「-grand的用法：grandmother」。教學重點只寫了一兩項時，題目才可以集中在那幾項。
5 題的考法要不一樣：同一種問法（例如都問「What does … mean?」，只換了考的詞）最多 2 題，其他題換別的考法，例如選意思、拼字、克漏字填空、選出正確的句子、句型改寫、挑出錯的地方、計算、應用題。
選擇題的 4 個選項都一定要寫出內容，不能留空。
選擇題的 4 個選項要同一種語言、同一種形式（例如都是中文意思，或都是英文單字），不能三個英文、一個中文，學生看語言就猜得到。
題目裡不能出現正確答案的字或句子（不能把答案寫在題目裡再問學生），要改用教材裡的情境或例句，把要考的地方挖空。
考單字的填充題一律出成翻譯題：題目給中文意思、學生寫英文單字（例如「堂兄弟姊妹（英文）：______」），或題目給英文單字、學生寫中文意思（例如「cousin 的中文意思是 ______」）；這兩種題目可以中英混用。不可以把要考的英文單字寫在題目裡再叫學生拼（例如 The word "cousin" is spelled ______），也不要把答案寫成 c-o-u-s-i-n 這種拆開的字母。
【題目要能作答】學生只看得到題目和選項，看不到教材、課本的圖和解析：作答需要的人物關係、情境、條件都要寫在題目裡，不能只寫在教材或解析；不要問教材圖片或對話裡才看得到的事（例如「Nick 和 Bella 是什麼關係？」卻沒說明他們是誰），要問的話先在題目用一句話交代情境（例如「Bella is Nick's father's sister. What is Bella to Nick?」）。不要出要看圖才能作答的題目，也不要寫「如圖」「下圖」。不要用「此、該、上述」指題目裡沒交代過的東西。
考文法要考文法規則或句型；考單字要考單字的意思、拼法或用法。課文內容理解不算文法也不算單字，教學重點沒寫課文或閱讀就不要出。
數學科以計算題為主，題目裡的數字和答案要自己算過一次；規則要照教材的說法，不要自己改寫定義，也不要出「某種方法的優點是什麼」這種教材沒寫的問題。
選擇題的正確答案位置要分散在 0 到 3，不要集中在同一個選項。除了英文科的題目和選項，全部使用繁體中文，不要出現簡體字。`;

const PLANS_SYSTEM = `你協助台灣的國中老師，規劃學生寫錯練習題時，課後 AI 助教要怎麼教。依照題目的順序，每一題給一組：
- remind：學生錯這題時，助教要先提醒的重點（一到兩句）。
- guide：助教怎麼一步一步引導學生自己想出答案，不要直接說出答案（兩到三句）。
- check：一個和原題不同、但考同一個重點的小問題，用來確認學生真的懂了。英文科的 check 要用英文出，並寫出實際的英文單字或句子。
只能根據教材內容。除了英文科的 check，全部使用繁體中文，不要出現簡體字。`;

// AI 有時把選項寫成「A. 問號」，畫面又會在前面加 A，變成「A. A. 問號」：
// 只有開頭的字母剛好是這個位置的字母（第 1 個是 A、第 2 個是 B…）才去掉，避免誤刪「A.M.」這種內容
const OPT_LABEL = /^\s*(?:[(（]\s*([A-Da-dＡ-Ｄａ-ｄ])\s*[)）]|([A-Da-dＡ-Ｄａ-ｄ])\s*[.．、:：)）])\s*/;
function stripOptionLabel(o, j) {
  const m = String(o ?? "").match(OPT_LABEL);
  if (!m) return String(o ?? "");
  const letter = (m[1] || m[2]).normalize("NFKC").toUpperCase();
  return letter === "ABCD"[j] ? String(o).slice(m[0].length) : String(o);
}
// 已經存好的題目（舊作業）顯示前也整理一次
const cleanQuestion = q => (q && q.type === "choice" && Array.isArray(q.options) ? { ...q, options: q.options.map(stripOptionLabel) } : q);

function normalizeQuestions(x) {
  x = x || {};
  const toIndex = v => { if (typeof v === "string" && /^[A-Da-d]$/.test(v.trim())) return "ABCD".indexOf(v.trim().toUpperCase()); const n = Number(v); return Number.isInteger(n) ? n : -1; };
  return {
    title: str(x.title),
    questions: arr(x.questions).map(q => {
      const type = str(q && q.type) === "fill" || !arr(q && q.options).length ? "fill" : "choice";
      return { type, q: str(q && q.q), options: type === "choice" ? arr(q.options).map(str).slice(0, 4).map(stripOptionLabel) : [], answer: type === "choice" ? toIndex(q.answer) : -1,
        accept: type === "fill" ? arr(q.accept).map(str).filter(Boolean) : [], explain: str(q && q.explain), point: str(q && q.point) };
    }).filter(q => q.q)
  };
}
// ---- 教學重點的每一項都有考到嗎（老師寫「文法、單字」，AI 常常只出單字）----
// 把「主要希望學生了解文法、單字」拆成「文法」「單字」；寫成一整段話的教學重點不拆（拆不準就不檢查）
const FOCUS_FILLER = /^(今天|這堂課|本課|主要|重點是|重點|希望|讓|學生|能夠|能|會|要|去|了解|理解|學會|熟悉|認識|複習|練習|加強|教|的|是)+/;
// 交代事項（交代作業、發通知書、下次考試…）：老師上課記在備課重點或備註裡，但不是要考的教學內容
const ADMIN = /交代|作業|通知|聯絡簿|簽名|繳交|繳費|學費|收費|點名|請假|攜帶|記得帶|下次|下週|下星期|考試日期|考試時間|段考範圍|發下|發回|收回|家長|補課|調課|放假/;
/** 教學重點拿掉交代事項（一行一行看；一行裡用頓號分開的也一項一項看），出題和檢查只看剩下的 */
function teachingFocus(focus) {
  return String(focus || "").split(/\n+/).map(line => {
    const parts = line.split(/[、，,；;]+/);
    const keep = parts.filter(p => !ADMIN.test(p));
    return keep.length === parts.length ? line : keep.join("、");
  }).map(l => l.trim()).filter(Boolean).join("\n");
}
const FOCUS_ALIAS = { 單字: ["單字", "單詞", "字彙", "詞彙", "vocabulary", "word"], 文法: ["文法", "語法", "句型", "grammar"] };
function focusItems(focus) {
  const parts = teachingFocus(focus).split(/[、，,；;／/\n]+|以及|和|跟|與|及/)
    .map(p => p.trim().replace(FOCUS_FILLER, "").replace(/(的部分|部分|等等|等)$/, "").trim()).filter(Boolean);
  if (parts.length < 2 || parts.some(p => p.length > 12)) return [];
  return [...new Set(parts)];
}
// 「…的用法」「…的意思」這種，後面那段太籠統，改看前面那段（「-grand的用法」看 grand）
const GENERIC_TAIL = /^(用法|意思|規則|概念|應用|練習|定義|觀念|寫法|說法|題型|部分)$/;
/** 教學重點這一項，題目的知識點或題目裡出現哪些字就算有考到 */
function itemNames(item) {
  const alias = Object.keys(FOCUS_ALIAS).find(k => item === k || item.includes(k)); // 「三個文法」也算文法
  if (alias) return [item, ...FOCUS_ALIAS[alias]];
  const names = [item];
  const parts = item.split("的"), tail = parts.length > 1 ? parts.pop() : "";
  if (tail) names.push(GENERIC_TAIL.test(tail) ? parts.join("的") : tail);   // 「一元一次方程式的移項」看「移項」
  const core = item.replace(/[^A-Za-z0-9]/g, "");
  if (core.length >= 2) names.push(core);                                    // 「-grand的用法」也看 grand
  return [...new Set(names.map(n => n.trim()).filter(n => n.length >= 2))];
}
/** 這一題有沒有考到教學重點的這一項（看知識點和題目） */
function coversItem(q, item) {
  const text = `${q.point || ""} ${q.q || ""}`.toLowerCase();
  return itemNames(item).some(n => text.includes(n.toLowerCase()));
}
/**
 * 每一題分給教學重點的哪一項（一題只能算一項）：回傳每題的項目編號，沒分到的是 -1。
 * 用二分圖配對，盡量讓每一項都分到一題（5 題都考 grandfather，「單字」和「-grand的用法」也只能各算一題，「文法」就是沒考到）
 */
function focusOwner(qs, items) {
  const owner = arr(qs).map(() => -1);
  const assign = (it, seen) => {
    for (let k = 0; k < owner.length; k++) {
      if (seen.has(k) || !coversItem(qs[k], items[it])) continue;
      seen.add(k);
      if (owner[k] < 0 || assign(owner[k], seen)) { owner[k] = it; return true; }
    }
    return false;
  };
  items.forEach((_, it) => assign(it, new Set()));
  return owner;
}
// ---- 出題表：照老師備忘的教學重點，程式先排好每一題考哪一項，AI 照表出題 ----
// 每一項先各分一題（打勾），題目還有剩就從第一項開始再分一輪，考同一項裡不同的內容。
// 英文科每題再配一種考法，5 題的考法才不會都一樣。教學重點拆不出兩項以上就不排（交給 AI 依重點出）
const EN_FORMS = ["看英文選中文意思", "克漏字填空（句子要交代清楚情境）", "選出正確的句子", "看中文寫英文單字（填充題）", "句型改寫或挑出錯的地方"];
function questionPlan(focus, subject, total = 5) {
  const items = focusItems(focus);
  if (items.length < 2) return [];
  const slots = items.length >= total ? items : Array.from({ length: total }, (_, k) => items[k % items.length]);
  return slots.map((item, k) => ({ item, form: /英/.test(subject || "") ? EN_FORMS[k % EN_FORMS.length] : "", nth: slots.slice(0, k).filter(x => x === item).length + 1 }));
}
/** 出題表寫成給 AI 看的文字 */
function planNote(plan) {
  if (!plan.length) return "";
  return `\n【出題表】照順序出 ${plan.length} 題，第幾題考哪一項不能換；point 的開頭照抄那一項的名稱（例如「${plan[0].item}：…」）。每一題只考自己那一項，不要拿表上其他項的內容來出（例如考「${plan[0].item}」的題目，不要考到「${[...new Set(plan.map(x => x.item))].pop()}」那一項的東西）。\n`
    + plan.map((s, k) => `第 ${k + 1} 題：考「${s.item}」`
      + (s.nth > 1 ? `（這一項的第 ${s.nth} 題：要考這一項裡不同的內容，例如換一個單字、句型或情境，不能和前面考同一個東西）` : "")
      + (s.form ? `，建議考法：${s.form}（不適合這一項可以換，但同一種考法最多 2 題）` : "")).join("\n") + "\n";
}

/** 教學重點裡哪幾項沒有一題專門考它 */
function missingFocus(qs, focus) {
  const items = focusItems(focus), owner = focusOwner(qs, items);
  return items.filter((_, it) => !owner.includes(it));
}
// ---- 5 題的考法不能都一樣（都問 What does … mean?，只換了詞）----
// 把題目裡引號內的詞、底線、數字拿掉，剩下的句型一樣就算同一種考法
const formOf = q => String(q.q || "").toLowerCase().replace(/[「『“"'‘][^」』”"'’]*[」』”"'’]/g, " ").replace(/_+|＿+/g, " ").replace(/\d+/g, " ");
function sameForm(a, b) {
  const wa = new Set(formOf(a).match(/[a-z]+|[一-鿿]/g) || []), wb = new Set(formOf(b).match(/[a-z]+|[一-鿿]/g) || []);
  if (wa.size < 3 || wb.size < 3) return false;
  return [...wa].filter(w => wb.has(w)).length / Math.max(wa.size, wb.size) >= 0.8;
}

// AI（尤其 Llama）偶爾在中文裡混進越南文、俄文、泰文、韓文、日文假名（例如「這兩篇短文 đều 是…」）。
// 只抓越南文特有的字母和這些文字；英文、一般拼音符號不算。後端 services/text_clean.py 會先自動拿掉，這裡給老師自己改的題目再檢查一次
// 字元類別裡故意放了越南文的組合聲調符號（U+0300 這些），要一個一個比對，不是寫錯
// eslint-disable-next-line no-misleading-character-class
const FOREIGN_WORD = /[A-Za-zÀ-ɏḀ-ỿ̀-ͯ]*[ăâđêôơưĂÂĐÊÔƠƯẠ-ỹ̀-̣̃̉][A-Za-zÀ-ɏḀ-ỿ̀-ͯ]*|[Ѐ-ӿ]+|[฀-๿]+|[가-힯ᄀ-ᇿ]+|[぀-ヺ]+/g;
const foreignWords = t => [...new Set(String(t || "").match(FOREIGN_WORD) || [])];
// common characters that only appear in simplified Chinese
const SIMPLIFIED = /[们这个说时为么还没过来对开关见间问题学习应该与数将会让从发经变确实现识读写课练讲试]/;
// 【System 2】AI 出完題後用程式逐題檢查
// 「選項空白、沒選答案」是表單本身不完整（學生根本沒辦法作答），sys1 也擋；其他檢查只在 sys2 跑
// 相反詞：兩個選項把其中一組換掉後一模一樣，就是「只差在相反詞」
const OPPOSITES = [["older", "younger"], ["elder", "younger"], ["above", "below"], ["before", "after"], ["more", "less"], ["bigger", "smaller"], ["larger", "smaller"],
  ["taller", "shorter"], ["longer", "shorter"], ["up", "down"], ["increase", "decrease"], ["positive", "negative"], ["higher", "lower"], ["first", "last"],
  ["上一代", "下一代"], ["上一輩", "下一輩"], ["長輩", "晚輩"], ["增加", "減少"], ["變大", "變小"], ["之前", "之後"]];
// 單一個中文字（大／小、正／負）太常見，「−3 是正數還是負數」這種題目本來就要兩個都放，所以只列明確的詞
const normOpt = s => String(s || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
function isMirror(a, b) {
  const x = normOpt(a), y = normOpt(b);
  if (!x || x === y) return false;
  return OPPOSITES.some(([p, q]) => [[p, q], [q, p]].some(([u, v]) => {
    const re = /^[a-z]+$/.test(u) ? new RegExp(`\\b${u}\\b`, "g") : new RegExp(u, "g");
    return re.test(x) && x.replace(re, v) === y;
  }));
}
/** 兩個英文字只差一個字母（多一個、少一個、換一個、相鄰兩個對調）；動詞變化（like／liked、clean／cleans）不算 */
function oneEdit(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    if (a.slice(0, -1) === b.slice(0, -1) && "sdr".includes(a.at(-1)) && "sdr".includes(b.at(-1))) return false;
    const diff = [...a].map((c, k) => (c !== b[k] ? k : -1)).filter(k => k >= 0);
    if (diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]]) return true;
    return diff.length === 1;
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  if (l === s + "s" || l === s + "d") return false;
  return [...l].some((_, k) => l.slice(0, k) + l.slice(k + 1) === s);
}
function checkQuestions(qs, SYS2, focus = "") {
  const warns = [], blocks = [];
  if (!SYS2) {
    qs.forEach((q, i) => {
      const n = `第 ${i + 1} 題`;
      if (!q.q) blocks.push(`${n}沒有題目。`);
      if (q.type === "choice" && (q.options.length !== 4 || q.options.some(o => !String(o).trim()))) blocks.push(`${n}的選項要剛好 4 個而且都要填。`);
      else if (q.type === "choice" && !(q.answer >= 0 && q.answer < 4)) blocks.push(`${n}還沒選正確答案。`);
      else if (q.type !== "choice" && !q.accept.length) blocks.push(`${n}（填充題）還沒填可接受的答案。`);
    });
    return { warns, blocks };
  }
  if (!qs.length) blocks.push("至少要有一題。");
  const miss = qs.length ? missingFocus(qs, focus) : [];
  if (miss.length) warns.push(`教學重點的「${miss.join("」「")}」沒有題目考到（自動補題也沒補到，可能教材裡沒有這部分）。要考的話請自己加一題；不用考就不用管。`);
  const words = t => new Set(String(t).toLowerCase().match(/[a-z0-9']+|[一-鿿]/g) || []);
  const optKey = q => q.options.map(o => o.toLowerCase()).sort().join("|");
  qs.forEach((q, i) => {
    const n = `第 ${i + 1} 題`;
    if (!q.q) blocks.push(`${n}沒有題目。`);
    if (q.type === "choice") {
      if (q.options.length !== 4 || q.options.some(o => !String(o).trim())) blocks.push(`${n}的選項要剛好 4 個而且都要填。`);
      else if (!(q.answer >= 0 && q.answer < 4)) blocks.push(`${n}還沒選正確答案。`);
      else if (new Set(q.options.map(o => o.toLowerCase())).size < 4) warns.push(`${n}有重複的選項。`);
    } else if (!q.accept.length) blocks.push(`${n}（填充題）還沒填可接受的答案。`);
    if (SIMPLIFIED.test(q.q + q.options.join("") + q.explain)) warns.push(`${n}可能有簡體字，請檢查。`);
    const odd = foreignWords(q.q + " " + q.options.join(" ") + " " + q.explain);
    if (odd.length) warns.push(`${n}有看不懂的外文字「${odd.join("」「")}」（AI 偶爾會混進越南文等），請改掉。`);
    // 和 Question Bank MCP 的 check_question 同樣的規則（老師自己改過的題目也要看得到）
    if (q.type === "choice" && q.options.length === 4) {
      const zh = o => /[一-鿿]/.test(o) && !/[A-Za-z]{2,}/.test(o), en = o => /[A-Za-z]{2,}/.test(o) && !/[一-鿿]/.test(o);
      if (q.options.some(zh) && q.options.some(en)) warns.push(`${n}的選項有中文也有英文，學生看語言就猜得到答案。`);
      const flat = t => String(t).toLowerCase().replace(/\s/g, ""), stem = flat(q.q), right = flat(q.options[q.answer] || "");
      if (right.length >= 3 && !/^[-+]?\d+(\.\d+)?$/.test(right) && stem.includes(right)
          && !q.options.some((o, k) => k !== q.answer && flat(o).length >= 2 && stem.includes(flat(o))))
        warns.push(`${n}的題目裡就寫了正確答案「${q.options[q.answer]}」。`);
    }
    const [head, topic] = String(q.point || "").split("：");
    if (topic && /^(文法|單字)$/.test(head.trim()) && /理解|閱讀|課文|內容|對話|故事|文章|情節/.test(topic))
      warns.push(`${n}的知識點寫「${q.point}」，但考的是課文內容，不是${head.trim()}。`);
  });
  // 選項和正確答案只差在相反詞（older／younger、上一代／下一代）：學生會覺得兩個都可能對，答案本身也常常是 AI 憑印象寫錯的
  qs.forEach((q, i) => {
    if (q.type !== "choice" || !(q.answer >= 0 && q.answer < q.options.length)) return;
    const right = q.options[q.answer];
    const mirror = q.options.find((o, k) => k !== q.answer && isMirror(right, o));
    if (mirror) warns.push(`第 ${i + 1} 題的選項「${right}」（正確答案）和「${mirror}」只差在相反詞，學生會覺得兩個都可能對；請換掉陷阱選項，並依教材確認正確答案本身對不對。`);
  });
  // 填充題：答案就寫在題目裡（The word "cousin" is spelled ___，答案 c-o-u-s-i-n），或答案寫成拆開的字母
  qs.forEach((q, i) => {
    if (q.type === "choice") return;
    const n = `第 ${i + 1} 題`, letters = t => String(t || "").toLowerCase().replace(/[^a-z一-鿿0-9]/g, "");
    const stem = letters(q.q);
    const inStem = q.accept.find(a => { const x = letters(a); return x.length >= 3 && !/^\d+$/.test(x) && stem.includes(x); });
    if (inStem) warns.push(`${n}的題目裡就寫了正確答案「${inStem}」；考單字請改成翻譯題（給中文寫英文，或給英文寫中文）。`);
    const split = q.accept.find(a => /^([a-z]\s*-\s*){2,}[a-z]$/i.test(String(a).trim()));
    if (split) warns.push(`${n}的答案「${split}」是拆開的字母，學生照一般寫法寫會被判錯；請改成完整的單字。`);
  });
  // 以下兩條和智能出題（backend-py/services/exam_service.py 的 _bad_single、出題規範）相同
  qs.forEach((q, i) => {
    if (q.type !== "choice" || q.options.length !== 4) return;
    const n = `第 ${i + 1} 題`;
    // 英文選項只差一個字母（usually／usualy）：幾乎一定是拼錯字當干擾選項
    const ws = q.options.map(o => normOpt(o)).filter(o => /^[a-z]{4,}$/.test(o));
    const typo = ws.flatMap((a, x) => ws.slice(x + 1).map(b => [a, b])).find(([a, b]) => oneEdit(a, b));
    if (typo) warns.push(`${n}的選項 ${typo[0]}／${typo[1]} 只差一個字母，像是拼錯字當干擾選項；英文選項都要是真的單字。`);
    // 題幹寫 a／an，只有一個選項配得上：學生看冠詞就猜得到答案
    const art = String(q.q).match(/\b(a|an)\s+(?:_{2,}|＿+|\(\s*\)|（\s*）)/i);
    if (art) {
      const vowel = o => /^[aeiou]/i.test(normOpt(o));
      const fit = q.options.filter(o => /^[a-z]/i.test(normOpt(o)) && (art[1].toLowerCase() === "an" ? vowel(o) : !vowel(o)));
      if (fit.length === 1) warns.push(`${n}的題目寫「${art[1]}」，只有「${fit[0]}」配得上，學生看冠詞就猜得到答案（題幹洩漏答案）。`);
    }
  });
  // 同一種考法超過 2 題：第 3 題起提醒（換別的考法）。數學計算題格式本來就一樣，不算
  const isMath = q => (String(q.q).match(/\d/g) || []).length >= 2;
  qs.forEach((q, i) => {
    if (isMath(q)) return;
    const before = qs.slice(0, i).map((x, k) => k).filter(k => !isMath(qs[k]) && sameForm(qs[k], q));
    if (before.length >= 2) warns.push(`第 ${i + 1} 題和第 ${before.map(k => k + 1).join("、")} 題是同一種考法（只換了考的詞），請換一種考法（例如克漏字、選出正確的句子、句型改寫）。`);
  });
  // 題目裡的數字（帶正負號）。兩題都是算式時只比數字：計算題格式都一樣（「計算 (…)+(…) 的值」），
  // 用字幾乎相同，只比用字會把每一題都當成重複（和後端 validation_service.similar_stem 同一條規則）
  const nums = t => (String(t).replace(/[－−]/g, "-").replace(/\s/g, "").match(/(?:(?<=\()-)?\d+(?:\.\d+)?/g) || []).sort().join(",");
  for (let i = 0; i < qs.length; i++) for (let j = i + 1; j < qs.length; j++) {
    const a = words(qs[i].q), b = words(qs[j].q);
    const na = nums(qs[i].q), nb = nums(qs[j].q);
    const bothMath = na.split(",").length >= 2 && nb.split(",").length >= 2;
    const same = bothMath ? (na === nb ? 1 : 0) : [...a].filter(w => b.has(w)).length / Math.max(1, Math.max(a.size, b.size));
    if (same > 0.9) warns.push(`第 ${i + 1} 題和第 ${j + 1} 題幾乎一樣，建議換一題。`);
    else if (qs[i].type === "choice" && qs[j].type === "choice" && optKey(qs[i]) === optKey(qs[j])) warns.push(`第 ${i + 1} 題和第 ${j + 1} 題的四個選項完全相同，學生可能用刪去法猜出答案。`);
  }
  return { warns, blocks };
}

const answerText = q => q.type === "choice"
  ? (q.answer >= 0 && q.answer < q.options.length ? `${"ABCD"[q.answer]}. ${stripOptionLabel(q.options[q.answer], q.answer)}` : "（還沒選答案）")
  : (q.accept.length ? q.accept.join(" 或 ") : "（還沒填答案）");

export { str, arr, QUESTIONS_SCHEMA, QUESTIONS_SYSTEM, PLANS_SCHEMA, PLANS_SYSTEM, normalizeQuestions, checkQuestions, answerText, SIMPLIFIED, stripOptionLabel, cleanQuestion, focusItems, missingFocus, coversItem, focusOwner, questionPlan, planNote, teachingFocus, foreignWords };
