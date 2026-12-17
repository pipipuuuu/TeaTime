# ======================================================================
# 檔案：backend-py/services/prompt_service.py
# 這是什麼：組出題用的 system prompt／user prompt，以及要求 AI 回傳的 JSON Schema（結構化輸出）。
# 對應課程（PPT）：【第 5 週 P14–P17】提示設計原則；【第 6 週 P26】提示是 AI 推理的橋樑
# ======================================================================
from services import charts, math_check
from services.syllabus_service import assign_block
import re
from typing import Optional, Dict, Any, List

from services.prompt_catalog import SUB_TYPES, GROUP_TYPES, READING_GROUPS, ZH_RULES
from services.parts_service import lesson_names
from services.zh_words import WORD_TYPES
from services import zh_passages

CONTEXT_LIMIT = 8000  # 給 AI 的教材上限（字）；exam_service 會先依「出題範圍」或濃縮縮到這以內

# 自然科的科目名稱（數學不算）：出題和驗算都多一段「科學內容要正確」的規則
SCIENCE_WORDS = ("自然", "理化", "物理", "化學", "生物", "地科", "地球科學")


def is_science(subject: Optional[str]) -> bool:
    return any(w in (subject or "") for w in SCIENCE_WORDS)


SOCIAL_WORDS = ("社會", "歷史", "地理", "公民")


def is_social(subject: Optional[str]) -> bool:
    return any(w in (subject or "") for w in SOCIAL_WORDS)


# 【System 2】自然科的題目科學內容要正確（線上實測 12/17 第2章養分的實驗題組，驗算都說通過，卻有兩個錯：
# 正確選項寫唾液澱粉酶把澱粉分解成「葡萄糖」（課本是麥芽糖）；「過高或過低的溫度都會使酵素失去活性」（低溫只是活性降低）
SCIENCE_RULE = ("【自然科：科學內容要正確】題目、選項、解析的科學事實和名詞都要和國中課本一致，不可以超出課本或寫錯"
                "（例如唾液中的澱粉酶把澱粉分解成麥芽糖，不是葡萄糖；低溫只會讓酵素活性降低、回到適溫還能恢復，高溫才會讓酵素失去活性）。"
                "結論要嚴謹：正確選項只能寫數據和課本真的支持的內容，不要把「降低」說成「失去」、把「有些」說成「全部」、"
                "把一次實驗的結果說成普遍的定律。錯誤選項要錯在科學觀念上（學生常見的迷思），不要錯在用字遊戲。\n"
                "【自然科：照段考老師的想法出題】先想清楚每一題要考學生會不會什麼，再決定怎麼問："
                "考課本強調的核心觀念（構造和功能、因果關係、比較異同、實驗的變因和結論），也考把觀念用在生活情境和新的實驗上；"
                "不要考課本角落的冷門細節或背數字。問法要多變化：直接問「哪一個」「會發生什麼」「為什麼」「哪一組」，"
                "「下列敘述何者正確」最多三題出一題——四個敘述的選項很容易把別題的答案寫出來。"
                "每一題只考一個重點，同一份考卷的題目不要考同一件事，一題的題目或選項也不可以寫出另一題的答案。\n")


GROUP_MARK, ITEM_MARK = "【題組題材】", "【小題】"   # 命題範例是題組的小題時，題材和小題用這兩個標記隔開


def example_parts(example: str) -> tuple[str, str]:
    """命題範例 → (題組題材, 題目)。不是題組的，題材是空字串。"""
    if GROUP_MARK in example and ITEM_MARK in example:
        ctx, item = example.split(GROUP_MARK, 1)[1].split(ITEM_MARK, 1)
        return ctx.strip(), item.strip()
    return "", example


def example_stem(text: str) -> str:
    """命題範例的題幹：拿掉開頭的答案括號「( C )」、題號「1.」，和 (A) 之後的選項。比對有沒有照抄時用。"""
    t = re.sub(r"^\s*[(（]\s*[A-EＡ-Ｅa-e]?\s*[)）]\s*", "", example_parts(text or "")[1])
    t = re.sub(r"^\d{1,2}\s*[.．、]\s*", "", t)
    return re.split(r"[(（]\s*[AＡ]\s*[)）]", t)[0].strip()


def figure_rule(figures: list) -> str:
    """讀圖出題：教材裡的圖（看圖步驟寫好的文字說明）列給 AI，題目要用圖就在 figure 填圖的編號。"""
    if not figures:
        return ""
    lines = "\n".join(f"‧ {f['id']}（第 {f['page']} 頁{('，' + f['kind']) if f.get('kind') else ''}）：{f['description']}"
                      for f in figures)
    return ("\n\n【看圖出題】教材裡有下面這些圖，老師看得到圖，考卷上會把圖印在題目旁邊；你看不到圖，只能看文字說明：\n"
            + lines + "\n"
            "‧ 能用圖出的題目就用圖；用到圖的題目，figure 填那張圖的編號（例如 圖1）\n"
            "‧ 同一張圖可以考不同的東西（求邊長、周長、面積、角度、反過來由斜邊求股、判斷哪個敘述正確、讀圖表的數據、比較大小…），"
            "每一題的考點和問法都要不一樣；圖不夠出這麼多題，其餘的題目就出不用圖的，絕對不要重複\n"
            "‧ 題幹寫「如圖」「根據下圖」，不要把圖上已經標的數字、字母、地名再寫一遍（例如不要寫「AC＝6、BC＝8」），學生要自己看圖\n"
            "‧ 題目用到的數字、字母、地名一定要和說明裡的一樣，不能編圖上沒有的東西；說明寫「看不清楚」的地方不要考\n"
            "‧ 不需要圖的題目，figure 填空字串")


FIGURE_SCHEMA = {"type": "string"}

# 國文單選題的考法：照出版社課次卷的單選題（字音、字形、詞義、成語、修辭、文意、手法、作者文體、課外短詩）。
# 一批題目依序輪流，不要整批都問課文主旨（線上實測：〈夏夜〉單選題和題組各出一題「南瓜、小河還醒著→充滿生機」）
ZH_SINGLE_WAYS = [
    # 不給具體的例子：實測 12/17 Llama 把例子整組照抄當正確選項，答案還是錯的
    "字音：題幹「下列各組「」中的字，何者讀音相同？」，每個選項是用「／」隔開的兩個詞語，每個詞語用「」框出一個字；"
    "每組至少一個詞語來自課文或國字注音清單，另一個配字形或讀音相近的字；只有一個選項讀音相同（或不同），"
    "解析逐組寫出兩個字的注音（用注音符號，不可以用漢語拼音）",
    "字形：題幹「下列各組「」中的注音，寫成國字後何者相同？」，每個選項是用「／」隔開的兩個詞語，每個詞語用「」框出一個注音；"
    "每組至少一個詞語來自課文或國字注音清單；只有一個選項寫成國字後相同（或不同），解析逐組寫出兩個國字",
    "詞義：文句「」中的詞語經替換後何者意思不變，或「」中的詞語說明何者正確",
    "成語：和課文主題或字詞相關的成語，何者運用正確（或最不恰當）",
    "修辭：引課文的詩句或文句，問所用的修辭技巧說明何者正確（或錯誤）",
    "文意：引課文的一段文句，問它描寫的景象、傳達的情感或用意",
    "寫作手法：課文用到的手法（例如以聲襯靜、擬人、類疊），問哪一句課外詩文用了相同的手法",
    "作者與文體：作者的生平、筆名、作品風格，或這種文體（新詩、古文、詞…）的特色",
    "延伸閱讀：一首兩三行的課外短詩或一小段短文（確定是真實作品才寫作者和篇名，自己寫的標「自編」），問它描寫的對象、主旨或適合的題目",
]


class PromptService:

    DIFF_DESC = {
        1: "基礎（記憶與辨識）",
        2: "中等（理解與應用）",
        3: "中高（分析與比較）",
        4: "高（評鑑與推論）",
        5: "挑戰（綜合與創作）",
    }

    TYPE_RULES = {
        "multiple": """【多選題命題規範】
‧ 正確答案為 2–4 個選項，不得全對或全錯
‧ 選項 A–E（至多 5 個），每個選項以對應字母開頭（如 A. 文字）
‧ answers 欄填入正確字母清單，如 ["A","C"]
‧ 干擾選項需與正確選項形成有效鑑別
‧ explanation 請說明各正確選項的理由；若涉及計算或公式推導，請完整列出各步驟；並解釋錯誤選項常見迷思
""",
        "fill": """【填充題命題規範】（參考國中段考卷的寫法）
‧ 題目給的已知條件、數字、名詞都要完整寫出來，只把「要學生算出或寫出的答案」挖成 ___（三條底線）
‧ 絕對不可以把已知條件挖空；數學、自然這類計算題，填空放在句末或「則……＝___」「……為 ___」的位置
‧ 若下方另有子題型格式（例如國文字音字形、注釋、改錯字，英文字首填空），一律以子題型的格式為準
‧ 一題以 1 個填空為原則，最多 3 個；要問好幾個答案時，用 (1)(2)(3) 分開問，例如「(1) 此函數為 ___ (2) 與 x 軸的交點為 ___」
‧ 每個填空的答案必須唯一、可直接判斷對錯（數值、式子或字詞）；answers 陣列的數量和順序要和題幹的 ___ 完全對應
‧ 好的例子：「已知等比數列首項 a₁＝128、公比 r＝－3/4，則 a₄＝___。」「直線 y＝－2x＋3 與 y＝x－5 交點的 x 坐標為 ___。」「「學而時習之，不亦說乎」中的「說」通「___」字。」
‧ 錯誤示範（不可以這樣出）：「若 ___ 的 ___ 次方等於 ___，則 ___ 的 ___ 次方等於 ___。」——條件被挖空，學生不知道要算什麼
‧ explanation 說明各填空答案的來源與邏輯，若有推算或推導過程請完整列出
""",
        "calculation": """【計算題命題規範】（參考國中段考、會考非選擇題的寫法）
‧ 題幹清楚給出所有已知條件與一個明確的求解目標（或用 (1)(2) 分小題），數據要足夠算出唯一答案
‧ 優先用生活情境或應用問題包裝（例如費率、速率、成本與回本、面積、排列規律），不要只是把數字直接代進公式；情境要合理、數字要能算得乾淨
‧ 題幹要求學生寫出計算過程，不是只問答案
‧ solution_steps 詳列每個解題步驟（可用 \\n 換行），包含公式代入與數值運算
‧ answer 為最終答案（含適當單位）
‧ explanation 請說明解題核心概念，列出完整計算過程示例（公式→代入→化簡→答案），並指出常見錯誤與迷思
""",
        "short": """【簡答題命題規範】
‧ 題幹明確指出回答方向（說明、分析、比較……）
‧ model_answer 為完整參考答案
‧ scoring_points 為評分要點陣列（各要點各佔等分）
‧ explanation 說明評分標準與關鍵概念，列出常見失分點；若有公式或推導請一併列明
""",
        "single": """【單選題命題規範】
‧ 正確答案唯一，只能是 A、B、C 或 D
‧ options 陣列包含 4 個字串，各以 A. / B. / C. / D. 開頭
‧ answer 欄填入單一字母（A/B/C/D）
‧ 干擾選項要「看起來可能對、但確定錯」：用同類別的概念、學生常見的迷思或易混淆的字詞，不可以用明顯無關、荒謬的選項（例如把「溫習」的干擾選項寫成「旅行」「玩耍」）
‧ 不可以用拼錯的字當選項；英文選項必須都是真的單字或正確的文法形式
‧ 只能有一個選項正確，其他選項不可以和正解同義或部分正確；把答案填回題目後，句子必須通順、文法正確
‧ 四個選項要「同類、等長、難度相近」：詞性相同、長度差不多、難易差不多，不可以只有正解特別長、特別難或特別詳細
‧ 題幹不可以洩漏答案：例如題幹寫 an、只有一個選項是母音開頭；或主詞單複數只配得上一個選項
‧ 一題只考一個概念：文法題的四個選項只在要考的地方不同（例如只差時態），不要同時混考時態和單複數
‧ 不要用一組反義詞或兩個同義詞當選項，也不要用「以上皆是／以上皆非」
‧ 原則上用正面問法；真的要問「何者錯誤／不正確」時，把「不」字等否定詞用「」標出
‧ explanation 請說明正確答案的邏輯依據；若涉及計算或公式推導，請完整列出各步驟；並解釋其他選項錯誤的原因
""",
    }

    TYPE_SUFFIX = {
        "multiple": "此為多選題，請確保正確答案為 2–4 個。explanation 請說明各選項正誤理由，若有計算推導請完整列出。\n",
        "fill": "此為填充題：已知條件要完整寫出，只把答案挖成 ___，一題 1 個填空為原則、最多 3 個並用 (1)(2) 分開，answers 數量與順序要和 ___ 對應；若下方有子題型格式，以子題型格式為準。\n",
        "calculation": "此為計算題，solution_steps 請逐步列出公式代入與數值計算過程；explanation 請另外說明解題思路、關鍵公式，並指出常見錯誤。answer 請含單位。\n",
        "short": "此為簡答題，請提供完整參考答案及可評分的要點清單。explanation 請說明評分重點與常見失分原因。\n",
        "single": "此為單選題，請確保唯一正確答案且鑑別度高。explanation 請說明正確答案理由，若有計算推導請完整列出，並解釋干擾選項的錯誤所在。\n",
    }

    # ── 子題型（字音字形、注釋、克漏字…）──────────────────────────────────
    def sub_type_instruction(self, sub_type: Optional[str]) -> str:
        return SUB_TYPES[sub_type][1] if sub_type in SUB_TYPES else ""

    def resolve_label(self, q_type: str, sub_type: Optional[str]) -> str:
        return SUB_TYPES[sub_type][0] if sub_type in SUB_TYPES else self.type_label(q_type)

    # ── 題組 ────────────────────────────────────────────────────────────────
    def group_label(self, group_type: Optional[str], title: Optional[str] = None) -> str:
        if group_type in GROUP_TYPES:
            return GROUP_TYPES[group_type][0]
        return f"{title}題組" if title else "題組"

    # 【System 2】題目要能單獨作答（Verification Log：第 1 題只有「此糖水溶液中的溶質有多少公克？」，條件只寫在解析；
    # 出版社試卷約 9% 的題目要看圖，AI 學了也寫「如附圖」，可是考卷不能附圖）。存題前 ExamService 會再用程式檢查一次
    ANSWERABLE_RULE = ("【題目要能作答】學生只看得到題幹和選項（題組再加上共用題材 context），看不到解析："
                       "作答需要的數據、情境、條件都要寫在題幹（題組寫在 context），不能只寫在 explanation；"
                       "不要用「此、該、上述」指題目裡沒交代過的東西。"
                       "考卷不能附圖：不要出要看圖才能作答的題目，也不要寫「如圖」「下圖」「附圖」；"
                       "需要圖的觀念（量筒刻度、數線上的點、實驗裝置）改用文字把數據和條件寫清楚；"
                       "要用表格就把數據寫成文字表格（用「｜」分欄）直接放在題目或題材裡。\n")

    def answerable_rule(self) -> str:
        """一般出題考卷不能附圖；讀圖出題時下面【看圖出題】列的圖會印在題目旁邊，那幾張可以用"""
        if not self.figures:
            return self.ANSWERABLE_RULE
        return self.ANSWERABLE_RULE.replace(
            "考卷不能附圖：不要出要看圖才能作答的題目，也不要寫「如圖」「下圖」「附圖」；",
            "考卷只會附下面【看圖出題】列出的圖（題目 figure 填了編號的才會印出來）：用那些圖的題目可以寫「如圖」；"
            "沒有列出來的圖不能用，不要寫「如圖」「附圖」；")

    def build_group_system_prompt(self, subject: str, grade: str) -> str:
        return (self._intro(subject, grade)
                + "題組由一段共用題材（context）與數個小題（questions）組成，所有小題都必須依據題材作答，彼此考點不重複。\n"
                + "context 是情境、實驗、資料或短文的描述，本身不是題目：不要在 context 裡發問，也不要照抄命題範例的情境和數字。\n"
                + (SCIENCE_RULE if is_science(subject) else "")
                + self.answerable_rule()
                + "只輸出符合指定 JSON 格式的內容，不要附加任何說明文字。"
                + figure_rule(self.figures))

    # 命題範例（出版社這個單元的試卷題目）。ExamService 每次出題各自一份 PromptService，出題前設定
    style_examples: List[str] = []
    assigned: list = []     # 這一批題目各考哪一條課綱（ExamService 每次叫 AI 前設定）
    syllabus_on: bool = False   # 有對課綱考點：schema 多一個 syllabus（這題考的代碼）
    focus: str = ""      # 針對弱點出題：這次每一題都只考這個觀念（ExamService 出題前設定）
    chart: str = ""      # 針對弱點出題：這個觀念的題目附程式畫的圖（climate／contour，charts.py）；題組不附
    figures: list = []   # 讀圖出題：教材裡的圖 [{id, page, kind, description}]，有的話提示詞和 schema 多一個 figure（圖的編號）
    word_bank: list = []   # 國文：出版社試卷的國字注音、注釋（zh_words.parse_bank），字音字形、注釋題從這裡挑
    syllabus_choices: list = []   # 國文：不先分配課綱，AI 從這份清單挑這題考的那一條 [{code, text}]
    zh_turn: int = 0       # 國文單選題輪到第幾種考法（ZH_SINGLE_WAYS）
    outside_texts: list = []   # 國文閱讀題組可以用的課外文章（zh_passages），題材只能從這裡挑

    def word_bank_block(self, sub_type: Optional[str]) -> str:
        """國字注音、注釋：這一課出版社試卷的題目和標準答案（老師說：注釋考課本下方的注釋，字音字形考課本有注音、
        有注釋的重點字，考卷上通常找得到）。存題前程式會對答案（zh_words.bad_item）"""
        items = [b for b in (self.word_bank or []) if b.get("type") == sub_type and sub_type in WORD_TYPES]
        if not items:
            return ""
        name = "國字注音" if sub_type == "zh_phonetic" else "注釋"
        listed = "\n".join(f"‧ {b['q']}：{b['a']}" for b in items[:20])
        return (f"\n【這一課的{name}（出版社課次卷，冒號後面是標準答案）】\n{listed}\n"
                "題目優先從這份清單挑（可以照用清單的詞語和答案，這些就是課本的重點字，不算照抄範例；"
                "注音題可以換方向問，例如清單是「「椰」子：ㄧㄝˊ」，也可以出「「ㄧㄝˊ」子：___」答「椰」）；"
                "清單不夠才從課文裡有注音、有注釋的字詞出，答案要和課本一樣。清單裡有的字詞，answers 一定要和清單一樣。\n")

    def zh_single_block(self, subject: str, q_type: str, sub_type: Optional[str], count: int) -> str:
        """國文單選題：每一題指定一種考法（照課次卷），整批輪流"""
        if "國文" not in (subject or "") or q_type != "single" or (sub_type or "single") != "single" or self.focus:
            return ""
        lines = []
        for i in range(count):
            lines.append(f"‧ 第 {i + 1} 題：{ZH_SINGLE_WAYS[(self.zh_turn + i) % len(ZH_SINGLE_WAYS)]}")
        self.zh_turn += count
        return ("\n【國文選擇題的考法（照出版社課次卷，每題一種，不要整批都問課文的主旨）】\n" + "\n".join(lines) + "\n"
                "引用課文要和下面講義裡的課文一字不差；「」標的字和注音要正確；選項要同類、只有一個對。\n")

    def syllabus_choices_block(self, sub_type: Optional[str] = None) -> str:
        """國文不先分配課綱（以前照順序分配，篇章結構題被標成「5,000個常用語詞的使用」）：AI 看題目挑最符合的一條"""
        if not self.syllabus_choices or self.assigned or sub_type in WORD_TYPES:
            return ""
        listed = "\n".join(f"{e['code']} {e['text']}" for e in self.syllabus_choices)
        return ("\n【課綱代碼】syllabus 欄位填這題考的 108 課綱學習內容代碼：從下面挑最符合這一題的一條（只能用清單裡的代碼）\n"
                + listed + "\n")

    def focus_block(self, chart_ok: bool = True) -> str:
        """【針對弱點出題】學生分析頁勾選的常錯觀念：範圍很小，要每題都考到它、題目之間又不能只是換數字。
        chart_ok：這一題可以附程式畫的圖（題組不行：題組的題材還是用文字表格）"""
        if not self.focus:
            return ""
        draw = charts.rule(self.chart) if (chart_ok and self.chart) else ""
        return (f"\n【這次只考一個觀念：「{self.focus}」】這是學生最常錯的觀念。每一題都要讓學生實際用到「{self.focus}」才答得出來"
                "（例如判讀、比較、推論、應用到新的情境），不要考教材裡其他觀念，也不要只考名詞定義。"
                "觀念範圍很小，題目之間要換不同的情境、資料和問法，不可以只改數字、換地名或換句話說。"
                "有分配考點的話，每一題只考分配給它的那一個重點、用指定的資料方式出題；"
                "不可以每題都用同一種模板（例如每題都是「甲、乙、丙、丁四個地點的特徵如下」）。"
                "不要出把好幾個重點的說法全部列在選項裡的「下列敘述何者正確」題：同一份練習的其他題會被這些選項洩題，"
                "錯誤選項也只圍繞這一題的重點。題幹不可以先寫出答案（例如題幹寫了「形成山脊」，再問那是什麼地形）。"
                + (draw or
                   "考卷不能附圖：需要圖表才能考的觀念（例如判讀氣候圖、等高線、統計圖），把要判讀的數據寫成文字表格"
                   "（用「｜」分欄、一列一行，例如「月份｜1月｜7月」換行「氣溫(℃)｜16｜29」）放進題幹，"
                   "或用文字描述圖上的特徵（例如「甲地等高線間距 0.5 公分，乙地 2 公分」）；"
                   "不可以寫「圖中」「如圖」「圖1-3-20」「根據表格」卻沒有附上。題目給的數據要夠推出答案（說幾個地點就給幾個地點的數據）。")
                + "下面的講義內容只是參考，題目以這個觀念為準。\n")

    def examples_block(self) -> str:
        """【命題範例】給 AI 看出版社試卷的題目，學段考的題型、難度、問法（few-shot）。
        明確要求不可照抄；存題前 ExamService._copied_example 會再用程式檢查一次。"""
        exs = [e.strip() for e in (self.style_examples or []) if e and e.strip()][:6]
        if not exs:
            return ""
        listed = "\n".join(f"範例{i + 1}：{e[:420 if GROUP_MARK in e else 260]}" for i, e in enumerate(exs))
        return ("\n【命題範例：出版社這個單元的試卷題目】\n" + listed + "\n"
                "以上範例只用來參考題型、難度、敘述方式和段考的出題風格，不可以照抄或只換幾個字："
                "題幹、數字、情境、選項都要重新設計，考點要來自下方的講義內容。"
                f"{GROUP_MARK}是那幾個小題共用的情境，小題要搭配題材才能作答。\n")

    @staticmethod
    def avoid_block(avoid_stems: Optional[List[str]]) -> str:
        """這份考卷前面已經出過的題目。出題是分很多次叫 AI 的（Cloudflare 一次只出 3 題），
        每次 AI 都不記得前面出過什麼，所以把題幹帶進去，請它換別的考點，從源頭減少重複題。
        最多列最近 30 題、每題截短到 50 字，避免提示詞太長。"""
        stems = [t.strip() for t in (avoid_stems or []) if t and t.strip()][-30:]
        if not stems:
            return ""
        listed = "\n".join(f"- {t[:50]}" for t in stems)
        return ("\n【這份考卷已經出過以下題目】\n" + listed + "\n"
                "請出考點和問法都不同的新題目，不要換句話說重複出；優先從教材裡還沒考過的段落、字詞或觀念出題。\n")

    # 【System 2】題材不能把答案講完（實測：社會題組把課本重點濃縮成題材，小題再照著那幾句回問，學生照抄就答得出來）。
    # 存題前 ExamService 會再用程式檢查一次（validation_service.answer_in_context）
    NO_LEAK_RULE = ("【題材不能把答案講完】題材是要學生判讀、推論的材料，不是課本重點摘要："
                    "不要把課本的結論寫進題材再照著回問（例如題材寫「荷蘭人建立熱蘭遮城作為統治中心」，"
                    "又問「荷蘭人建立的統治中心叫什麼」，學生照抄題材就答得出來）。"
                    "每個小題的正確答案都不能是題材裡已經寫了的內容，換句話說也不行"
                    "（例如題材寫「對漢人徵收人頭稅」，選項寫「向漢人收人頭稅」一樣是洩題）；要讓學生結合課本學過的知識，"
                    "從題材的線索推論、比較、判讀出答案（例如題材引一段史料「紅毛番築城於大員」，問築城的是哪一國人）。"
                    "題材只寫看得到的現象、數據、地點、經過，不要寫出原因、結論或專有名詞——那些是要學生推論出來的"
                    "（例如題材寫「丙測站因地處高海拔，全年氣溫偏低」又問氣溫偏低的成因，就是把答案寫在題材裡；"
                    "要改成只給「丙測站海拔 2,400 公尺、年均溫 11℃，同緯度的平地測站年均溫 23℃」，讓學生自己推論）。"
                    "小題要問成因、名稱、結論時，題材裡不能有「因為、由於、因…而、所以、屬於、稱為」這類直接說出答案的句子，"
                    "題目本身也不要把原因先講出來。\n")
    # 英文：課文是單字、文法、句型的來源，不考課文情節（老師 12/17：「英文不能直接抓課文來考」）
    EN_LESSON_RULE = ("【英文：不考課文內容】講義只是這次要考的單字、文法、句型的來源。"
                      "題目要能只靠題目本身作答，學生沒讀過這課課文也答得出來："
                      "不可以考課文情節（人物的關係、職業、誰說了什麼、發生什麼事），"
                      "不可以把課文的句子照抄或挖空來考（例如課文寫 He is our new PE teacher，就不能出 He is our new PE ___ 再給 teacher／student／farmer／doctor）；"
                      "要把單字、文法放進新的句子、新的情境，題幹本身要有足夠線索（上下文、A／B 對話、中文提示）讓只有一個答案說得通。"
                      "可以考課文的單字、文法、句型、翻譯；只有閱讀測驗（題目附上整段文章）才可以考文章內容。\n")
    EN_PASSAGE_RULE = ("【英文題組：一定要附文章】context 要放一段完整的英文文章或對話（學生讀這段才能作答），"
                       "可以直接用講義 Reading、Dialogue 的原文，或照課文的單字、文法改寫成新的短文；"
                       "不可以寫成「這是一段關於…的對話」「Dialogue between A and B about…」這種摘要或說明，也不可以只寫題目要求。\n")
    EN_CLOZE_RULE = ("【克漏字】每一小題都考 context 裡的一個空格：第 n 小題的 stem 寫「第 (n) 格應填入：」，"
                     "不可以出成閱讀理解問題；context 裡 (1)、(2)…的數量要和小題數一樣。\n")

    def english_rule(self, subject: str, group_type: Optional[str] = None, doc: Optional[str] = None) -> str:
        """英文的額外規則：一般題目不考課文內容、不用課文人物；讀文章的題組一定要附文章（克漏字每小題考一格）"""
        if "英" not in (subject or ""):
            return ""
        if not group_type or (group_type not in READING_GROUPS):
            names = lesson_names(doc or "")
            if names:
                rule = (self.EN_LESSON_RULE + f"題目不要用課文人物的名字（{'、'.join(names)}），要用人物就換成新的名字和新的情境。\n")
                return rule + (self.EN_PASSAGE_RULE if group_type else "")
        if group_type == "en_cloze_group":
            return self.EN_PASSAGE_RULE + self.EN_CLOZE_RULE
        if group_type in READING_GROUPS:
            return self.EN_PASSAGE_RULE
        if group_type:
            return self.EN_LESSON_RULE + self.EN_PASSAGE_RULE
        return self.EN_LESSON_RULE

    READING_LEAK_RULE = ("【題材不能把答案講完】細節題最多一題，而且選項要換句話說，不能和文章一字不差；"
                         "其他小題考推論、主旨、字義、寫作手法，答案不能直接從文章抄到。\n")

    @staticmethod
    def avoid_context_block(avoid_contexts: Optional[List[str]]) -> str:
        """這份考卷前面的題組已經用過的題材：同一個單元連出好幾組時，AI 常把同幾句課文再寫一次，小題也跟著重複"""
        ctxs = [c.strip() for c in (avoid_contexts or []) if c and c.strip()][-5:]
        if not ctxs:
            return ""
        listed = "\n".join(f"- {c[:80]}" for c in ctxs)
        return ("\n【這份考卷前面的題組已經用過以下題材】\n" + listed + "\n"
                "這一組要換別的事件、資料或情境，不要再寫同樣的內容，小題也不要再問前面問過的事。\n")

    def build_group_user_prompt(self, subject, grade, topic, group_type, sub_type, title,
                                item_types, document_context, bloom_target, concise=False,
                                avoid_stems: Optional[List[str]] = None,
                                avoid_contexts: Optional[List[str]] = None) -> str:
        parts = [f"請為{grade}{subject}學生出一個「{self.group_label(group_type, title)}」，主題為「{topic}」。\n"]
        if group_type in GROUP_TYPES:
            parts.append(GROUP_TYPES[group_type][1] + "\n")
        else:
            parts.append("context 撰寫一段與主題相關、適合該年級程度的共用題材（短文、對話、生活情境或資料，依題型選擇最合適的形式），"
                         "所有小題都必須依據此題材作答，彼此考點不重複。"
                         "題材要像段考題組，用學生沒看過、需要判讀的材料（史料引文、人物對話、日記、新聞、統計數據、實驗紀錄、生活情境），"
                         "不要把講義內容濃縮改寫成題材。\n")
            rule = self.sub_type_instruction(sub_type)
            if rule:
                parts.append("每個小題沿用以下出題規則，但題材改由 context 提供（小題中不要再另附短文）：\n" + rule)
        parts.append(self.READING_LEAK_RULE if group_type in READING_GROUPS else self.NO_LEAK_RULE)
        parts.append(self.english_rule(subject, group_type or "group", document_context))
        if bloom_target:
            parts.append(f"目標認知層次：{bloom_target}\n")
        parts.append(f"\n先把共用題材寫在 context，再依序出以下 {len(item_types)} 個小題放進 questions 陣列（數量與順序必須完全一致）：\n")
        for i, t in enumerate(item_types):
            parts.append(f"  第 {i + 1} 小題：{self.type_label(t)}（type 填 \"{t}\"）\n")
        parts.append("\n各題型欄位規則：\n"
                     "‧ single：options 為 4 個字串，依序以 A. / B. / C. / D. 開頭；answer 填單一字母\n"
                     "‧ multiple：options 為 4–5 個選項；answers 為 2–4 個正確選項字母\n"
                     "‧ fill：stem 以 ___ 標示每個填空；answers 陣列依序對應每個 ___\n"
                     "‧ calculation：solution_steps 逐步列式計算；answer 為最終答案（含單位）\n"
                     "‧ short：model_answer 為完整參考答案；scoring_points 為評分要點陣列\n"
                     "‧ 每個小題都要有 explanation，說明答案依據（引用題材中的內容）\n"
                     "‧ 小題的 stem 不要重複貼上題材全文，直接針對題材發問（可引用段落、句子或數據）\n")
        # 國文閱讀題組：題材只能從出版社試卷選過的課外文章挑（context 寫「第幾篇」，程式換成原文）
        pool = zh_passages.available(self.outside_texts, avoid_contexts) if group_type == "zh_reading_group" else []
        if concise:
            parts.append("‧ 回覆長度有限：" + ("" if pool else "context 控制在 250 字以內，") + "每個 explanation 控制在 60 字以內\n")
        parts.append(zh_passages.prompt_block(pool))
        parts.append(assign_block(self.assigned))
        parts.append(self.syllabus_choices_block())
        parts.append(self.focus_block(chart_ok=False))
        parts.append(self.avoid_block(avoid_stems))
        parts.append(self.avoid_context_block(avoid_contexts))
        parts.append(self.examples_block())
        if document_context:
            trimmed = document_context[:CONTEXT_LIMIT] + "…（節錄）" if len(document_context) > CONTEXT_LIMIT else document_context
            head = ("課本內容節錄（學生學過的課文，用來看課文的主題和寫作手法，挑相近的課外文章；題材不可以用這裡的文字）"
                    if group_type in ("zh_reading_group", "zh_poem_group") else "講義內容節錄，請依此設計題材與題目")
            parts.append(f"\n【{head}】\n{trimmed}\n")
        return "".join(parts)

    # 題組小題每種題型的答案欄位：格式裡設成必填，AI 才不會漏寫
    #（線上實測：沒設必填時 Gemini 整組單選題都沒寫 answer，題目存進題庫顯示「尚無答案」，也驗不了、查不了洩題）
    GROUP_ANSWER_FIELDS = {"single": ["options", "answer"], "multiple": ["options", "answers"], "fill": ["answers"],
                           "calculation": ["answer"], "short": ["model_answer"]}

    def get_group_schema(self, item_types: Optional[List[str]] = None) -> Dict[str, Any]:
        s, arr = {"type": "string"}, {"type": "array", "items": {"type": "string"}}
        need = ["type", "stem", "explanation"]
        kinds = set(item_types or [])
        if len(kinds) == 1:
            need += self.GROUP_ANSWER_FIELDS.get(next(iter(kinds)), [])
        item = {"type": "object",
                "properties": {"type": s, "stem": s, "options": arr, "answer": s, "answers": arr,
                               "solution_steps": s, "model_answer": s, "scoring_points": arr, "explanation": s},
                "required": need}
        if self.figures:
            item["properties"]["figure"] = FIGURE_SCHEMA
        if self.syllabus_on:
            item["properties"]["syllabus"] = {"type": "string"}
        return {"type": "object",
                "properties": {"context": s, "questions": {"type": "array", "items": item}},
                "required": ["context", "questions"]}

    def type_label(self, q_type: str) -> str:
        return {"multiple": "多選題", "fill": "填充題", "calculation": "計算題", "short": "簡答題"}.get(
            q_type, "單選題"
        )

    def _intro(self, subject: str, grade: str) -> str:
        if grade in ("國一", "國二", "國三", "高一", "高二", "高三") and subject in ("國文", "數學", "英文", "自然科學", "社會"):
            style = "台灣國中段考與教育會考" if grade.startswith("國") else "台灣高中段考與學測、分科測驗"
            intro = f"你是一位台灣{grade}{subject}的資深命題教師，擅長仿照{style}的風格出題，題目要像真的考卷。\n\n"
        else:
            intro = f"你是一位台灣{grade}「{subject}」課程的資深命題教師，題目要符合這門課的專業內容與用語。\n\n"
        if subject == "國文":   # 國文題型定義、鑑別度、形近音近字（單題和題組的 system prompt 都經過這裡）
            intro += ZH_RULES + "\n"
        if math_check.is_math(subject):   # 只有數學科：分數寫法、答案要在選項裡（其他科目的提示詞不變）
            intro += math_check.PROMPT_RULE + "\n"
        return intro

    def build_system_prompt(self, subject: str, grade: str, q_type: str = "single") -> str:
        intro = self._intro(subject, grade)
        rules = self.TYPE_RULES.get(q_type, self.TYPE_RULES["single"])
        return (intro + rules + "\n" + (SCIENCE_RULE if is_science(subject) else "") + self.answerable_rule()
                + "只輸出符合指定 JSON 格式的「題目內容」，不要輸出格式定義（schema）本身，也不要附加任何說明文字。"
                + figure_rule(self.figures))

    def build_user_prompt(
        self,
        subject: str,
        grade: str,
        topic: str,
        question_number: int,
        document_context: Optional[str],
        q_type: str,
        difficulty_level: int,
        bloom_target: Optional[str],
        sub_type: Optional[str] = None,
        avoid_stems: Optional[List[str]] = None,
        group_context: Optional[str] = None,
        reading: bool = False,
    ) -> str:
        """group_context：題組換掉一個小題時的共用題材（學生看得到），題目要依它出、答案不能直接寫在裡面；
        reading：讀文章的題組（國文、英文閱讀），本來就可以考文章細節"""
        diff_desc = self.DIFF_DESC.get(difficulty_level, "中等（理解與應用）")
        parts = [
            f"請為{grade}{subject}學生出第 {question_number} 道{self.resolve_label(q_type, sub_type)}，主題為「{topic}」。\n",
            f"難度：{diff_desc}\n",
        ]
        if bloom_target:
            parts.append(f"目標認知層次：{bloom_target}\n")
        parts.append(self.TYPE_SUFFIX.get(q_type, self.TYPE_SUFFIX["single"]))
        parts.append(self.sub_type_instruction(sub_type))
        parts.append(self.word_bank_block(sub_type))
        if not group_context:
            parts.append(self.zh_single_block(subject, q_type, sub_type, 1))
        if not reading:   # 閱讀測驗題組的小題本來就考文章內容
            parts.append(self.english_rule(subject, doc=document_context))
        parts.append(assign_block(self.assigned))
        parts.append(self.syllabus_choices_block(sub_type))
        parts.append(self.focus_block())
        parts.append(self.avoid_block(avoid_stems))
        parts.append(self.examples_block())
        if document_context:
            trimmed = document_context[:CONTEXT_LIMIT] + "…（節錄）" if len(document_context) > CONTEXT_LIMIT else document_context
            head = "講義內容節錄（出題範圍：學生學過這些，要用來判讀下面的題材）" if group_context else "講義內容節錄，請依此設計題目與選項"
            parts.append(f"\n【{head}】\n{trimmed}\n")
        if group_context:
            parts.append("\n【題組共用題材】考卷上這段印在題目前面，學生看得到；這一題是其中一個小題，要依這段題材出題，"
                         "題幹不要再貼一次題材，直接針對題材發問。\n"
                         + (self.READING_LEAK_RULE if reading else self.NO_LEAK_RULE) + group_context + "\n")
        return "".join(parts)

    def build_batch_user_prompt(
        self,
        subject: str,
        grade: str,
        topic: str,
        count: int,
        document_context: Optional[str],
        q_type: str,
        difficulty_level: int,
        bloom_target: Optional[str],
        sub_type: Optional[str] = None,
        avoid_stems: Optional[List[str]] = None,
    ) -> str:
        diff_desc = self.DIFF_DESC.get(difficulty_level, "中等（理解與應用）")
        batch_suffix = {
            "multiple": "每道為多選題，正確答案為 2–4 個。explanation 請說明各選項正誤理由，若有計算推導請完整列出。\n",
            "fill": "每道為填充題：已知條件要完整寫出，只把答案挖成 ___，絕對不可以把條件挖空；一題 1 個填空為原則、最多 3 個並用 (1)(2) 分開，answers 數量與順序要和 ___ 對應；若下方有子題型格式，以子題型格式為準。\n",
            "calculation": "每道為計算題，solution_steps 逐步列出公式代入與數值計算；explanation 另說明解題思路與關鍵公式，並指出常見錯誤。answer 含單位。\n",
            "short": "每道為簡答題，提供完整參考答案及評分要點清單。explanation 說明評分重點與常見失分原因。\n",
            "single": "每道為單選題，唯一正確答案，鑑別度高。explanation 說明正確答案理由，若有計算推導請完整列出，並解釋干擾選項的錯誤所在。\n",
        }
        parts = [
            f"請為{grade}{subject}學生出 {count} 道{self.resolve_label(q_type, sub_type)}，主題為「{topic}」。\n",
            f"請回傳包含 {count} 道題目的 JSON 陣列（questions 欄位），每道題目格式一致。\n",
            f"難度：{diff_desc}\n",
        ]
        if bloom_target:
            parts.append(f"目標認知層次：{bloom_target}\n")
        parts.append(batch_suffix.get(q_type, batch_suffix["single"]))
        parts.append(self.sub_type_instruction(sub_type))
        parts.append(self.word_bank_block(sub_type))
        parts.append(self.zh_single_block(subject, q_type, sub_type, count))
        parts.append("各題目之間題幹與選項須有明顯差異，避免重複。\n")
        if sub_type not in ("en_reading", "en_cloze"):   # 單題的閱讀、克漏字題幹自己附短文
            parts.append(self.english_rule(subject, doc=document_context))
        parts.append(assign_block(self.assigned))
        parts.append(self.syllabus_choices_block(sub_type))
        parts.append(self.focus_block())
        parts.append(self.avoid_block(avoid_stems))
        parts.append(self.examples_block())
        if document_context:
            trimmed = document_context[:CONTEXT_LIMIT] + "…（節錄）" if len(document_context) > CONTEXT_LIMIT else document_context
            parts.append(f"\n【講義內容節錄，請依此設計題目與選項】\n{trimmed}\n")
        return "".join(parts)

    def get_response_schema(self, q_type: str) -> Dict[str, Any]:
        str_prop = {"type": "string"}
        str_arr = {"type": "array", "items": {"type": "string"}}
        schemas = {
            "single": {
                "type": "object",
                "properties": {"type": str_prop, "stem": str_prop, "options": str_arr, "answer": str_prop, "explanation": str_prop},
                "required": ["type", "stem", "options", "answer", "explanation"],
            },
            "multiple": {
                "type": "object",
                "properties": {"type": str_prop, "stem": str_prop, "options": str_arr, "answers": str_arr, "explanation": str_prop},
                "required": ["type", "stem", "options", "answers", "explanation"],
            },
            "fill": {
                "type": "object",
                "properties": {"type": str_prop, "stem": str_prop, "answers": str_arr, "explanation": str_prop},
                "required": ["type", "stem", "answers", "explanation"],
            },
            "calculation": {
                "type": "object",
                "properties": {"type": str_prop, "stem": str_prop, "solution_steps": str_prop, "answer": str_prop, "explanation": str_prop},
                "required": ["type", "stem", "solution_steps", "answer", "explanation"],
            },
            "short": {
                "type": "object",
                "properties": {"type": str_prop, "stem": str_prop, "model_answer": str_prop, "scoring_points": str_arr, "explanation": str_prop},
                "required": ["type", "stem", "model_answer", "scoring_points", "explanation"],
            },
        }
        out = schemas.get(q_type, schemas["single"])
        if self.figures:   # 讀圖出題：多一個 figure（不必填）
            out = {**out, "properties": {**out["properties"], "figure": FIGURE_SCHEMA}}
        if self.syllabus_on:   # 課綱考點：這題考的代碼
            out = {**out, "properties": {**out["properties"], "syllabus": {"type": "string"}}}
        if self.chart == "sci":   # 自然科看圖題：正確答案指的構造（程式依圖對答案用）
            out = {**out, "properties": {**out["properties"], "ask_part": {"type": "string"}},
                   "required": [*out["required"], "ask_part"]}
        return out

    def get_batch_schema(self, q_type: str) -> Dict[str, Any]:
        return {
            "type": "object",
            "properties": {"questions": {"type": "array", "items": self.get_response_schema(q_type)}},
            "required": ["questions"],
        }
