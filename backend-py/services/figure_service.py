# ======================================================================
# 檔案：backend-py/services/figure_service.py
# 這是什麼：讀圖出題的「看圖」和「看圖驗算」（只有 Gemini 看得懂圖片）。
#   1. read_pages：教材頁面（瀏覽器轉好的圖片）一次看 4 頁，把每張圖記成文字：在第幾頁、位置（box_2d）、圖的內容。
#      出題時只把這些文字說明交給 AI，所以 Cloudflare、Gemini 都能出圖的題目，不用每次都送圖片（省額度）。
#   2. check：題目出好、圖裁好之後，把「那張圖＋題目」給 Gemini（換另一把金鑰）獨立作答，對不上答案就請老師確認。
# ======================================================================
import json
import logging
import re
from typing import Dict, List, Optional

from services.ai_service import AIService

logger = logging.getLogger(__name__)

PAGES_PER_CALL = 4
MAX_FIGURES_PER_PAGE = 6

READ_SYSTEM = (
    "你是台灣國中老師，正在整理講義裡的圖，之後要用這些圖出考題。"
    "使用者會給你教材頁面的圖片（第 1 張、第 2 張…）。請找出每一頁上「可以拿來出題的圖」："
    "幾何圖形、函數圖形、數線、統計圖表、表格、地圖、實驗裝置、生物構造圖、示意圖、流程圖。"
    "照片、插畫、人物、裝飾、頁首頁尾的小圖示不要。\n"
    "每張圖填：\n"
    "‧ image：第幾張圖片（從 1 開始）\n"
    "‧ box_2d：[ymin, xmin, ymax, xmax]，0–1000 的相對座標。圖上和圖旁的標示（頂點字母、邊長數字、座標軸和刻度、"
    "圖例、地名、圖說）都要整個框進去，寧可框大一點；不要框到旁邊的題目文字、答案或解析\n"
    "‧ kind：圖的種類（例如 幾何圖形、長條圖、地圖）\n"
    "‧ description：把圖的內容完整寫成文字，讓沒看到圖的人也能只靠這段文字出題和解題："
    "寫出所有標示的字母、數字、單位、座標、刻度、數據、地名、箭頭方向、哪些角是直角、哪些線段相等或平行。"
    "看不清楚的地方寫「看不清楚」，不要猜。\n"
    "這一頁沒有可以出題的圖就不用列。只輸出 JSON。"
)
READ_SCHEMA = {"type": "object", "required": ["figures"], "properties": {"figures": {"type": "array", "items": {
    "type": "object", "required": ["image", "box_2d", "description"],
    "properties": {"image": {"type": "integer"}, "box_2d": {"type": "array", "items": {"type": "integer"}},
                   "kind": {"type": "string"}, "description": {"type": "string"}}}}}}

CHECK_SYSTEM = (
    "你是台灣國中{subject}老師，負責審查同事出的看圖題。你看不到出題者的答案。"
    "使用者會給你題目附的圖和題目。請看著圖獨立作答：work 寫簡短的判斷過程，"
    "answer 寫答案（選擇題只寫選項字母，例如 B；複選題用逗號分開；填充題寫最終答案；簡答題寫一句重點）。"
    "issue：題目和圖對不上（題目說的數字、標示、地名在圖上找不到或不一樣、圖被切掉看不出答案、"
    "不看圖也能作答、不只一個答案）才寫出問題，沒有問題寫空字串。只挑真正的錯誤。"
)
CHECK_SCHEMA = {"type": "object", "required": ["work", "answer", "issue"],
                "properties": {"work": {"type": "string"}, "answer": {"type": "string"}, "issue": {"type": "string"}}}


def _box(v) -> Optional[List[int]]:
    try:
        box = [int(round(float(x))) for x in (v or [])]
    except (TypeError, ValueError):
        return None
    if len(box) != 4:
        return None
    y0, x0, y1, x1 = (max(0, min(1000, x)) for x in box)
    if y1 - y0 < 40 or x1 - x0 < 40:
        return None
    return [y0, x0, y1, x1]


def _json(raw: Optional[str]) -> Optional[dict]:
    if not raw:
        return None
    try:
        return json.loads(AIService._pick_json(raw))
    except Exception:
        try:
            return json.loads(raw)
        except Exception:
            return None


class FigureService:
    def __init__(self):
        self.ai = AIService()
        self.last_error: Optional[str] = None

    def available(self) -> bool:
        # 免費 Gemini 金鑰，或老師付費的 Gemini（atp-review）其中一個能用就可以看圖
        return bool(self.ai.api_keys) or self.ai._has("atp-review")

    def read_pages(self, pages: List[Dict]) -> Dict[int, List[dict]]:
        """pages：[{page, data, mime}]（data 是 base64）。回傳 {頁碼: [{box_2d, kind, description}]}；
        沒看成功的頁不會出現在結果裡（下次再試），有看但沒有圖的頁是空陣列（記下來，下次不用再看）。"""
        out: Dict[int, List[dict]] = {}
        for i in range(0, len(pages), PAGES_PER_CALL):
            chunk = pages[i:i + PAGES_PER_CALL]
            ai = AIService()
            ai.images = tuple({"mime": p.get("mime") or "image/jpeg", "data": p["data"]} for p in chunk)
            ai.key_offset = i // PAGES_PER_CALL          # 每一批從不同的金鑰開始，分散額度
            raw = ai._complete(READ_SYSTEM, f"請整理這 {len(chunk)} 頁教材裡的圖。", READ_SCHEMA,
                               max_tokens=4096, temperature=0.2, timeout=150)
            data = _json(raw)
            if not isinstance(data, dict):
                self.last_error = ai.last_error or "看圖沒有回應"
                logger.warning("看圖失敗（第 %s 頁起）：%s", chunk[0].get("page"), self.last_error)
                continue
            for p in chunk:
                out[int(p["page"])] = []
            for f in data.get("figures") or []:
                try:
                    n = int(f.get("image"))
                except (TypeError, ValueError):
                    continue
                box, desc = _box(f.get("box_2d")), str(f.get("description") or "").strip()
                if not (1 <= n <= len(chunk)) or not box or len(desc) < 4:
                    continue
                page = int(chunk[n - 1]["page"])
                if len(out[page]) < MAX_FIGURES_PER_PAGE:
                    out[page].append({"box_2d": box, "kind": str(f.get("kind") or "").strip()[:20],
                                      "description": desc[:600]})
        return out

    def check(self, subject: str, q: dict, image_b64: str, mime: str = "image/jpeg") -> Optional[dict]:
        """看圖驗算：回傳 {answer, issue}；Gemini 用不了（沒金鑰、額度用完）回 None（不擋題目）。"""
        ai = AIService()
        ai.images = ({"mime": mime, "data": image_b64},)
        ai.key_offset = 1   # 換另一把金鑰（看圖用的是第一把開始）
        lines = [f"題型：{q.get('type') or 'single'}", f"題目：{q.get('stem') or ''}"]
        if q.get("options"):
            lines.append("選項：\n" + "\n".join(str(o) for o in q["options"]))
        raw = ai._complete(CHECK_SYSTEM.format(subject=subject or ""), "\n".join(lines), CHECK_SCHEMA,
                           max_tokens=1024, temperature=0.1, timeout=90)
        data = _json(raw)
        if not isinstance(data, dict):
            self.last_error = ai.last_error
            return None
        return {"answer": str(data.get("answer") or "").strip(), "issue": str(data.get("issue") or "").strip()}


def letters(text: str) -> List[str]:
    """選擇題答案取出字母：'B'、'(B)'、'B、D' → ['B']、['B','D']"""
    return sorted(set(re.findall(r"[A-E]", str(text or "").upper())))
