# ======================================================================
# 檔案：backend-py/services/prompt_service.py
# 這是什麼：組出題用的 system prompt／user prompt，以及要求 AI 回傳的 JSON Schema（結構化輸出）。
# 對應課程（PPT）：【第 5 週 P14–P17】提示設計原則；【第 6 週 P26】提示是 AI 推理的橋樑
# ======================================================================
from typing import Optional, Dict, Any, List

from services.prompt_catalog import SUB_TYPES, GROUP_TYPES

CONTEXT_LIMIT = 8000  # 給 AI 的教材上限（字）；exam_service 會先依「出題範圍」或濃縮縮到這以內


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
        "fill": """【填充題命題規範】
‧ 題幹中每個填空以 ___ 標示（三條底線）
‧ answers 陣列的順序對應題幹中從左到右的填空位置
‧ 答案應精確，避免同義詞造成模糊評分
‧ explanation 說明各填空答案的來源與邏輯，若有推算或推導過程請完整列出
""",
        "calculation": """【計算題命題規範】
‧ 題幹清楚給出已知條件與求解目標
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
‧ 干擾選項需合理但明確錯誤，提供有效鑑別度
‧ explanation 請說明正確答案的邏輯依據；若涉及計算或公式推導，請完整列出各步驟；並解釋其他選項錯誤的原因
""",
    }

    TYPE_SUFFIX = {
        "multiple": "此為多選題，請確保正確答案為 2–4 個。explanation 請說明各選項正誤理由，若有計算推導請完整列出。\n",
        "fill": "此為填充題，請在題幹中以 ___ 標示填空，並確保 answers 陣列順序對應。\n",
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

    def build_group_system_prompt(self, subject: str, grade: str) -> str:
        return (self._intro(subject, grade)
                + "題組由一段共用題材（context）與數個小題（questions）組成，所有小題都必須依據題材作答，彼此考點不重複。\n"
                + "只輸出符合指定 JSON 格式的內容，不要附加任何說明文字。")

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

    def build_group_user_prompt(self, subject, grade, topic, group_type, sub_type, title,
                                item_types, document_context, bloom_target, concise=False,
                                avoid_stems: Optional[List[str]] = None) -> str:
        parts = [f"請為{grade}{subject}學生出一個「{self.group_label(group_type, title)}」，主題為「{topic}」。\n"]
        if group_type in GROUP_TYPES:
            parts.append(GROUP_TYPES[group_type][1] + "\n")
        else:
            parts.append("context 撰寫一段與主題相關、適合該年級程度的共用題材（短文、對話、生活情境或資料，依題型選擇最合適的形式），"
                         "所有小題都必須依據此題材作答，彼此考點不重複。\n")
            rule = self.sub_type_instruction(sub_type)
            if rule:
                parts.append("每個小題沿用以下出題規則，但題材改由 context 提供（小題中不要再另附短文）：\n" + rule)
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
        if concise:
            parts.append("‧ 回覆長度有限：context 控制在 250 字以內，每個 explanation 控制在 60 字以內\n")
        parts.append(self.avoid_block(avoid_stems))
        if document_context:
            trimmed = document_context[:CONTEXT_LIMIT] + "…（節錄）" if len(document_context) > CONTEXT_LIMIT else document_context
            parts.append(f"\n【講義內容節錄，請依此設計題材與題目】\n{trimmed}\n")
        return "".join(parts)

    def get_group_schema(self) -> Dict[str, Any]:
        s, arr = {"type": "string"}, {"type": "array", "items": {"type": "string"}}
        item = {"type": "object",
                "properties": {"type": s, "stem": s, "options": arr, "answer": s, "answers": arr,
                               "solution_steps": s, "model_answer": s, "scoring_points": arr, "explanation": s},
                "required": ["type", "stem", "explanation"]}
        return {"type": "object",
                "properties": {"context": s, "questions": {"type": "array", "items": item}},
                "required": ["context", "questions"]}

    def type_label(self, q_type: str) -> str:
        return {"multiple": "多選題", "fill": "填充題", "calculation": "計算題", "short": "簡答題"}.get(
            q_type, "單選題"
        )

    def _intro(self, subject: str, grade: str) -> str:
        if grade in ("國一", "國二", "國三", "高一", "高二", "高三") and subject in ("國文", "數學", "英文", "自然科學", "社會"):
            intro = f"你是一位台灣{grade}{subject}的資深命題教師，擅長仿照歷屆學測、統測、會考風格出題。\n\n"
        else:
            intro = f"你是一位台灣{grade}「{subject}」課程的資深命題教師，題目要符合這門課的專業內容與用語。\n\n"
        return intro

    def build_system_prompt(self, subject: str, grade: str, q_type: str = "single") -> str:
        intro = self._intro(subject, grade)
        rules = self.TYPE_RULES.get(q_type, self.TYPE_RULES["single"])
        return intro + rules + "\n只輸出符合指定 JSON 格式的內容，不要附加任何說明文字。"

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
    ) -> str:
        diff_desc = self.DIFF_DESC.get(difficulty_level, "中等（理解與應用）")
        parts = [
            f"請為{grade}{subject}學生出第 {question_number} 道{self.resolve_label(q_type, sub_type)}，主題為「{topic}」。\n",
            f"難度：{diff_desc}\n",
        ]
        if bloom_target:
            parts.append(f"目標認知層次：{bloom_target}\n")
        parts.append(self.TYPE_SUFFIX.get(q_type, self.TYPE_SUFFIX["single"]))
        parts.append(self.sub_type_instruction(sub_type))
        parts.append(self.avoid_block(avoid_stems))
        if document_context:
            trimmed = document_context[:CONTEXT_LIMIT] + "…（節錄）" if len(document_context) > CONTEXT_LIMIT else document_context
            parts.append(f"\n【講義內容節錄，請依此設計題目與選項】\n{trimmed}\n")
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
            "fill": "每道為填充題，題幹用 ___ 標示填空，answers 陣列順序對應。\n",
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
        parts.append("各題目之間題幹與選項須有明顯差異，避免重複。\n")
        parts.append(self.avoid_block(avoid_stems))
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
        return schemas.get(q_type, schemas["single"])

    def get_batch_schema(self, q_type: str) -> Dict[str, Any]:
        return {
            "type": "object",
            "properties": {"questions": {"type": "array", "items": self.get_response_schema(q_type)}},
            "required": ["questions"],
        }
