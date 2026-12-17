# ======================================================================
# 檔案：backend-py/services/exam_service.py
# 這是什麼：出題的主流程：準備教材範圍 → 分批請 AI 出題 → 結構檢查（validation_service）→ 存進資料庫。
#          老師端智能出題頁和 MCP 的 questions server 都用這一份。
# 對應課程（PPT）：【第 10 週 P33】批次處理：一次請 AI 出好幾題，減少來回次數
# ======================================================================
import json
import random
import re
import math
import unicodedata
from difflib import SequenceMatcher
from fractions import Fraction
import uuid
import logging
import time
from typing import Dict, List, Optional, Callable
from datetime import datetime
from sqlalchemy.orm import Session

from models import ExamEntity
from schemas import ExamGenerateReq, ExamUpdateReq, QuestionTypeEntry
from services.ai_service import AIService, friendly_ai_error
from services.errors import user_message
from services.prompt_service import PromptService
from services import charts, concept_parts, math_check, moe_dict, sci_figures, zh_bank, syllabus_service as syl, zh_passages, zh_words
from services.validation_service import (ValidationPipelineService, ValidationResult, answer_in_context, answer_in_stem, copied_from,
                                         missing_context, needs_figure, similar_stem)
from services.prompt_catalog import READING_GROUPS
from services.text_clean import non_big5
from services.range_service import select_range
from services.parts_service import select_parts, lesson_names
from services.answer_balance import AnswerBalancer
from services.scan_service import ScanService
from services.prompt_service import CONTEXT_LIMIT, example_parts, example_stem, is_science, is_social

logger = logging.getLogger(__name__)

CN_NUM = "一二三四五六七八九十"
MAX_RETRIES = 2
class GenerationCancelled(Exception):
    """老師按了取消出題"""


DUP_RETRIES = 2   # 重複題最多重出幾次（每次都把已出過的題目告訴 AI）
VERIFY_MARKS = ("AI 另外算", "AI 檢查覺得")   # 驗算對不上的原因開頭（和格式不合格、重複分開處理）
TOPUP_ROUNDS = 3  # 一個大題出完還少題（被擋下來沒存）：再補出幾輪，盡量補到老師要的題數
# 要驗算答案的科目和題型：需要計算、答案唯一的才驗（國文、英文、社會的答案多半是文字，同義不同字會誤判）
VERIFY_SUBJECT_WORDS = ("數學", "自然", "理化", "物理", "化學", "生物", "地科", "地球科學")
# 智能出題「自動」時先用 Gemini（老師在畫面上選了別的就照老師的）：實測 Cloudflare 的 Llama 寫不出正確的注音和錯別字（會改課文、配錯注音），
# 計算題也比較常算錯；Gemini 幾乎都對。Gemini 金鑰都用完（或沒有設定）才用 Cloudflare。
PREFER = "gemini"
MAX_QUESTIONS = 30
BATCH_SIZE = 10

# 最近一次出題的驗算結果（健康檢查頁 /api/health 顯示，部署的人不用翻紀錄也知道驗算到底有沒有跑）
LAST_CHECK: dict = {}
CHECK_LABEL = {"ok": "AI 驗算通過", "issue": "AI 驗算有疑問", "unchecked": "沒有驗算到", "na": "這題不用 AI 驗算"}


class ExamService:
    def __init__(self):
        self.ai = AIService()
        self.prompt = PromptService()
        self.validator = ValidationPipelineService()
        self.scan = ScanService()
        self._group_fail: Optional[str] = None   # 上一組題組為什麼出不來（給老師看）
        # 【驗算紀錄】每一份 AI 回覆（原始文字）→ 這題的驗算結果 {status, by, made_by, note}。
        # 存題時寫進 content.ai_check，出完題整理成 verification 摘要（老師畫面、MCP 結果、健康檢查頁都看得到）
        self._vlog: Dict[str, dict] = {}
        # 單選題的答案平均分到 A～D（AI 很愛放 A）：出完題、驗算之前由程式對調選項
        self._balancer = AnswerBalancer()

    # ── 課綱考點 ─────────────────────────────────────────────────────────────
    def _plan_syllabus(self, req: ExamGenerateReq) -> None:
        """出題前對考點：教材對到哪幾條 108 課綱學習內容（plan_exam 對好了就直接用），再把每一題分配到一條。
        這個科目沒有課綱清單、或 AI 沒對成功，就照原本的方式出題（不擋）。
        針對弱點出題（focusConcept）：先把觀念拆成幾個不同的判讀重點，每題分到一個（_focus_parts）。"""
        self._slots, self._plan, self._spare, self._slot_override = [], {}, [], {}
        self.prompt.syllabus_on, self.prompt.assigned = False, []
        has_syl = bool(syl.entries(req.subject, req.grade))
        focus = (req.focusConcept or "").strip()[:30]
        self.prompt.syllabus_choices = []
        if has_syl and not focus and syl.subject_key(req.subject) == "國文":
            # 國文不先對考點、不照順序分配課綱（以前照順序分配，「第一節寫黃昏、第二節寫深夜」被標成
            # 「5,000個常用語詞的使用」）：AI 看題目從國文課綱挑一條；國字注音、注釋由程式指定（zh_words.SYLLABUS）。
            # 也省一次對考點的 AI 呼叫
            items = syl.entries(req.subject, req.grade)
            self._plan = {e["code"]: {"code": e["code"], "text": e["text"], "focus": ""} for e in items}
            self.prompt.syllabus_choices = items
            self.prompt.syllabus_on = True
            return
        if not has_syl and not focus:
            return
        total = (sum(self._section_count(s) for s in req.sections) if req.sections else req.questionCount) or 0
        points = []
        for p in (req.syllabusPlan or []) if has_syl else []:   # 前端先對好的：代碼要真的在課綱清單裡
            e = syl.lookup(str(p.get("code") or ""), req.subject or "")
            if e:
                points.append({"code": e["code"], "text": e["text"], "focus": str(p.get("focus") or "")[:40]})
        if has_syl and not points:
            points, _, err = syl.plan(req.subject or "", req.grade or "", focus or req.topic or "",
                                      req.documentContext or "", total)
            if err:
                logger.warning("對課綱考點失敗，照原本方式出題：%s", err)
        if focus:
            # 針對弱點出題：只考一個觀念，不要平均分到單元的其他考點（只留一條課綱）。
            # 線上實測（等高線判讀 3 題）：只分「問法」不夠，三題都是「甲乙丙丁四個地點的等高線特徵」，
            # 前兩題的正解一樣，還用「何者正確」把疏密、V 字全列進選項，等於寫出第三題的答案。
            # 所以先把觀念拆成不同的判讀重點，每題考一個、用不同的資料方式出
            base = points[0] if points else {"code": "", "text": focus}
            parts = [{"code": base["code"], "text": base["text"], "focus": f"{focus}：{x['focus']}", "form": x["form"],
                      "ask": x.get("ask", "")} for x in self._focus_parts(req, focus, total)]
            k = max(1, min(total or 1, len(parts)))
            # 用不到的子題留著：某一題重出幾次都不合格，補題時換一個子題出（線上實測：指定的子題和題庫舊題重複，三次都被擋）
            self._spare = [{**x, "angle": ""} for x in parts[k:]]
            points = parts[:k] or ([{**base, "focus": focus}] if points else [])
        if points:
            self._plan = {p["code"]: p for p in points if p["code"]}
            self._slots = syl.slots(points, max(total, 1), req.subject or "")
            self.prompt.syllabus_on = bool(self._plan)
            logger.info("考點：%s", "、".join(p["code"] or p["focus"] for p in points))

    def _off_part(self, exam: ExamEntity, order: int) -> Optional[str]:
        """針對弱點出題：這題有沒有考指定給它的子題（concept_parts 第三欄：題目一定要出現的字）"""
        slot = self._slot(order) if self.prompt.focus else None
        ask = (slot or {}).get("ask")
        if not ask:
            return None
        text = " ".join([exam.stem_text or ""] + [str(o) for o in exam.options_data or []])
        if re.search(ask, text):
            return None
        part = str(slot.get("focus") or "").split("：")[-1]
        return f"這題考的不是指定的子題（第 {order} 題要考「{part}」）"

    STATEMENT_ASK = re.compile(r"敘述|說法|何者(正確|錯誤|有誤|不正確|為真)|哪一(項|個)(正確|錯誤|有誤)")
    STATEMENT_REASON = ("這題問「下列敘述何者正確」，程式沒辦法依圖算出答案（實測 AI 驗算會看錯）："
                        "要直接問一件圖上讀得到的事（例如哪個月、哪一季、哪一地）")

    @staticmethod
    def _many_points_statement(opts) -> Optional[str]:
        """「下列敘述何者正確」把好幾個地點的特徵全列進選項（你一開始抓到的：等高線判讀三題，
        選項列了甲地山脊、乙地河谷、丙地密集、丁地稀疏），同一份練習的其他題就被洩題了"""
        names = set()
        for o in opts or []:
            t = re.sub(r"^\s*[\(（]?[A-Ea-e][\)）.、．]\s*", "", str(o))
            m = re.match(r"([甲乙丙丁戊])(地|點|處|站|城|國|河|山)?", t)
            if m and len(t) >= 8:
                names.add(m.group(1))
        if len(names) >= 3:
            return "選項把好幾個地點的特徵全列出來（「下列敘述何者正確」），會洩掉同一份練習其他題的答案"
        return None

    def _earlier_on_focus(self, req: ExamGenerateReq, db: Session) -> List[ExamEntity]:
        """題庫裡以前針對同一個觀念出過的題目（同一位老師、同一個主題，最近 30 題）：
        新題目不能和它們重複，子題也從上次用到的下一個接著出"""
        if not self.teacher_id or not req.topic:
            return []
        try:
            return (db.query(ExamEntity).filter(ExamEntity.teacher_id == self.teacher_id, ExamEntity.topic == req.topic)
                    .order_by(ExamEntity.created_at.desc()).limit(30).all())
        except Exception:
            logger.exception("讀題庫裡以前出的同觀念題目失敗（照樣出題，只是不會和舊題比）")
            return []

    _PARTS_SYSTEM = (
        "你是台灣國中{grade}{subject}的資深命題老師。學生最常錯的觀念是「{focus}」，老師要出 {total} 題練習。"
        "請把這個觀念拆成 {k} 個不同的判讀重點（學生要會做的小技能），每個重點出一題："
        "重點之間不可以重疊，一題考的東西不可以在別題的題目或選項裡被寫出來（例如「等高線疏密→坡度陡緩」只能有一題考）。"
        "每個重點寫 focus（學生要做什麼，20 字內，例如「由等高線間距判斷哪段路較陡」）、"
        "form（這題給資料的方式，每題都不一樣，20 字內，例如「兩條步道的等高線間距數據表」「計算兩地的高度差」"
        "「判斷溪流流向」「一段登山情境描述」）。只用國中課本範圍內的內容。")
    _PARTS_SCHEMA = {"type": "object", "properties": {"parts": {"type": "array", "items": {
        "type": "object", "properties": {"focus": {"type": "string"}, "form": {"type": "string"}},
        "required": ["focus", "form"]}}}, "required": ["parts"]}

    def _focus_parts(self, req: ExamGenerateReq, focus: str, total: int) -> List[dict]:
        """每題考哪個子題。常錯觀念的子題寫在 concept_parts（程式指定，不讓 AI 自己決定），
        從題庫裡已經有幾題往下接著輪；表裡沒有的觀念才請 AI 拆（最多 6 個），AI 沒拆成功就回空的（照原本只分問法）。"""
        builtin = concept_parts.parts_for(focus)
        if builtin:
            # 題庫裡以前的題目已經考過哪些子題：有記錄的照記錄算，舊題（沒有記錄）看題目裡有沒有那個子題的關鍵字。
            # 考得最少的排前面（線上實測：照「題庫有幾題」往下輪，輪到的「登山路線」和老師原本的「平緩健行步道」重複）
            earlier = getattr(self, "_earlier", None) or []
            def covered(part):
                n = 0
                for e in earlier:
                    done = (((e.content or {}) if isinstance(e.content, dict) else {}).get("syllabus") or {}).get("focus") or ""
                    if done:
                        n += part["focus"] in done
                    elif part.get("ask"):
                        text = " ".join([e.stem_text or ""] + [str(o) for o in e.options_data or []])
                        n += bool(re.search(part["ask"], text))
                return n
            cover = [covered(p) for p in builtin]
            out = [builtin[i] for i in sorted(range(len(builtin)), key=lambda i: (cover[i], i))]
            logger.info("「%s」照內建子題出（題庫舊題考過的次數：%s）：%s", focus,
                        "、".join(f"{p['focus']}={c}" for p, c in zip(builtin, cover)),
                        "；".join(x["focus"] for x in out[:max(total, 1)]))
            return out
        k = max(1, min(total or 1, 6))
        system = self._PARTS_SYSTEM.format(grade=req.grade or "", subject=req.subject or "", focus=focus, total=total, k=k)
        material = (req.documentContext or "").strip()[:3000]
        earlier = [e.stem_text[:60] for e in (getattr(self, "_earlier", None) or [])[:10] if e.stem_text]
        user = (f"觀念：{focus}\n" + (f"\n【課本內容節錄】\n{material}\n" if material else "")
                + ("\n【題庫裡已經出過的題目，換別的重點】\n" + "\n".join(f"- {t}" for t in earlier) + "\n" if earlier else "")
                + f"\n請回傳 {k} 個判讀重點。")
        try:
            raw = self.ai._complete(system, user, self._PARTS_SCHEMA, max_tokens=1024, temperature=0.4, timeout=60,
                                    prefer=PREFER)
            parts = json.loads(self._extract_json(raw or ""))["parts"]
        except Exception as e:
            logger.warning("拆「%s」的判讀重點失敗，照原本方式出題：%s", focus, self.ai.last_error or e)
            return []
        out, seen = [], set()
        for x in parts if isinstance(parts, list) else []:
            f, form = str((x or {}).get("focus") or "").strip()[:30], str((x or {}).get("form") or "").strip()[:30]
            if f and f not in seen:
                seen.add(f)
                out.append({"focus": f, "form": form})
        logger.info("「%s」拆成 %d 個判讀重點：%s", focus, len(out), "；".join(x["focus"] for x in out))
        return out[:k]

    def _slot(self, order: int) -> Optional[dict]:
        override = (getattr(self, "_slot_override", None) or {}).get(order)
        if override:   # 補題時換成別的子題
            return override
        base = self._slots[(order - 1) % len(self._slots)] if getattr(self, "_slots", None) and order >= 1 else None
        zh = (getattr(self, "_zh_plan", None) or {}).get(order)
        if zh:   # 國文：程式指定這題考什麼（哪一種考法、哪個字詞），AI 照著出
            return {**(base or {"code": "", "text": ""}), "angle": zh}
        return base

    def _plan_zh(self, req: ExamGenerateReq) -> None:
        """國文像老師出題：先決定每一題考什麼，再請 AI 出（zh_bank）。
        選擇題輪流考字音、字形、成語運用、修辭、詞義、文意（不會整份都是同一種、誘答亂湊）；
        改錯字指定考古題常見的錯字；字音字形指定易讀錯的字（讀音照簡編本）。有教材時優先考教材裡出現的詞。
        題組（讀文章作答）不指定，照題材出。"""
        self._zh_plan = {}
        if "國文" not in (req.subject or "") or not req.sections or (req.focusConcept or "").strip():
            return
        rng = random.Random()
        order = 0
        for sec in [s for s in req.sections if self._section_count(s) > 0]:
            n = self._section_count(sec)
            sub = (sec.subType or "").strip() or sec.type
            if sec.kind != "group" and ((sec.type == "single" and sub == "single") or sub in ("zh_correction", "zh_phonetic")):
                for k, spec in enumerate(zh_bank.plan(sub if sub != "single" else "single", n, req.documentContext, rng)):
                    self._zh_plan[order + 1 + k] = spec
            order += n
        if self._zh_plan:
            logger.info("國文考點：%s", "；".join(v[:24] for v in list(self._zh_plan.values())[:8]))

    @staticmethod
    def _word_syllabus(sub_type: Optional[str], subject: Optional[str]) -> dict:
        """國字注音、注釋考的課綱是固定的（不讓 AI 選，也不照順序分配）"""
        code = zh_words.SYLLABUS.get(sub_type or "")
        e = syl.lookup(code, subject or "") if code and syl.subject_key(subject) == "國文" else None
        return {"syllabus": {"code": e["code"], "text": e["text"], "focus": ""}} if e else {}

    def _syl_extra(self, raw: Optional[str], order: int) -> dict:
        """這題考哪一條課綱：AI 填的代碼在這次的考點裡就用它，不然用分配給這一題的"""
        if not getattr(self, "_plan", None):
            return {}
        code = ""
        try:
            code = str(json.loads(self._extract_json(raw or "")).get("syllabus") or "").strip().replace("IV", "Ⅳ")
        except Exception:
            pass
        slot = self._slot(order)   # 同一條課綱可能有好幾個重點：AI 填的代碼和分配的一樣，就用分配的那個重點
        p = slot if slot and slot["code"] == code else (self._plan.get(code) or slot)
        return {"syllabus": {"code": p["code"], "text": p["text"], "focus": p.get("focus", "")}} if p else {}

    def _assign(self, orders: List[int], draw: bool = True) -> None:
        """接下來這次叫 AI 的題目各考哪一條（放進提示詞）。
        draw：針對弱點出題的氣候圖、等高線，先把每一題的圖做好（AI 出資料、程式畫圖算事實），出題時照圖上的事實出。
        題組不附圖（draw=False）"""
        if self.prompt.chart == "sci":   # 自然科看圖題：每題各自一張圖（複製一份，不要改到共用的課綱考點）
            self.prompt.assigned = [dict(self._slot(o) or {}) for o in orders]
        else:
            self.prompt.assigned = [x for x in (self._slot(o) for o in orders) if x]
        if draw and self.prompt.chart:
            for slot in self.prompt.assigned:
                if "chart" not in slot:
                    self._make_chart(slot)
        elif self.prompt.chart:   # 題組：考點裡不要列圖
            self.prompt.assigned = [{k: v for k, v in x.items() if k not in ("chart", "facts")} for x in self.prompt.assigned]

    def _make_chart(self, slot: dict) -> None:
        """先做這一題的圖：請 AI 出資料 → 程式畫圖、算事實 → 檢查這張圖能不能考這個子題（不能就請 AI 重畫，最多 3 次）。
        線上實測：讓 AI 一次出題目和圖的資料，AI 看不到畫出來的圖，題目說「甲地位於山谷」，圖上甲地只是普通山坡"""
        kind = self.prompt.chart
        if kind == "sci":   # 自然科看圖題：程式隨機出圖（構造標甲乙丙丁、視野、酵素曲線），不叫 AI
            pool = getattr(self, "_sci_pool", None) or []
            if pool:
                key = pool[self._sci_next % len(pool)]
                self._sci_next += 1
                data = sci_figures.make(key)
                drawn = charts.render("sci", data) if data else None
                if drawn:
                    slot.update(chart=data, facts=drawn["facts"], sci_rule=sci_figures.ask_rule(data))
            return
        part = str(slot.get("focus") or "").split("：")[-1]
        if kind in ("contour", "climate"):
            # 等高線圖、氣候圖整張由程式出（地點、測站都照子題擺好），不叫 AI：AI 擺不好地點，還花額度
            data = charts.make_contour(part) if kind == "contour" else charts.make_climate(part)
            drawn = charts.render(kind, data) if data else None
            if drawn:
                slot["chart"], slot["facts"] = drawn["chart"], drawn["facts"]
            else:
                logger.warning("「%s」的%s程式畫不出來", part, charts.CHART_NAMES[kind])
            return
        system = charts.make_rule(kind, part, slot.get("form") or "")
        user = f"請寫這張{charts.CHART_NAMES[kind]}的資料。"
        feedback, best = "", None
        for _ in range(3):
            raw = self.ai._complete(system, user + feedback, charts.schema(kind), max_tokens=1500, temperature=0.7,
                                    timeout=60, prefer=PREFER)
            try:
                data = json.loads(self._extract_json(raw or ""))
            except Exception:
                feedback = "\n（上一次沒有回傳正確的 JSON，請只回傳 JSON）"
                continue
            drawn = charts.render(kind, data)
            if not drawn:
                feedback = ("\n（上一次的資料不合理，程式畫不出來：月份要剛好 12 個；地點座標要在 3～97 之間、名稱不重複；"
                            "等高線要有 4～15 條）")
                continue
            best = drawn
            why = charts.supports(kind, part, drawn["chart"])
            if not why:
                break
            feedback = f"\n（上一張圖不能考這一題：{why}。請重畫）"
            logger.info("「%s」的圖不能考這題，重畫：%s", part, why)
        if best:
            slot["chart"], slot["facts"] = best["chart"], best["facts"]
        else:
            logger.warning("「%s」的%s做不出來：%s", part, charts.CHART_NAMES[kind], self.ai.last_error or "資料一直不合理")

    def _inject_charts(self, raws: List[str]) -> List[str]:
        """出好的題目接上它那一題的圖（題目和 self.prompt.assigned 同一個順序）：驗算、存題都用這張圖"""
        if not self.prompt.chart:
            return raws
        out = []
        for i, raw in enumerate(raws):
            slot = self.prompt.assigned[i] if i < len(self.prompt.assigned) else None
            chart = (slot or {}).get("chart")
            if chart and raw and not self._is_mock(raw):
                try:
                    node = json.loads(self._extract_json(raw))
                    node["chart"] = chart
                    raw = json.dumps(node, ensure_ascii=False)
                except Exception:
                    pass
            out.append(raw)
        return out

    def _prepare_context(self, req: ExamGenerateReq) -> ExamGenerateReq:
        """有填出題範圍：只取那幾課／那個觀念；沒填：把整份教材濃縮成約 4000 字（舊行為）。"""
        doc = req.documentContext or ""
        if not doc.strip():
            return req
        ranged = bool(req.materialRange and req.materialRange.strip())
        if ranged:
            r = select_range(doc, req.materialRange)
            if not r.text:
                raise ValueError(f"教材裡找不到「{'、'.join(r.missing) or req.materialRange}」，請確認課次或課名")
            logger.info("出題範圍：%s → %d 字（找不到：%s）", r.found, len(r.text), r.missing)
            doc = r.text
        # 英文課本只用老師勾的段落（課文／單字／文法，不要課本習題）；分不出段落就照原本整份用，並記下來
        if req.materialParts is not None:
            if not req.materialParts:
                raise ValueError("「出題用的內容」至少要勾一項（課文、單字、文法、習題）")
            p = select_parts(doc, req.materialParts)
            if p.ok and p.text.strip():
                logger.info("只用 %s 出題：%d → %d 字", "、".join(req.materialParts), len(doc), len(p.text))
                doc, ranged = p.text, True
            else:
                logger.warning("這份教材分不出課文／單字／文法／習題，整份交給 AI（%d 字）", len(doc))
        if ranged:
            ctx = doc if len(doc) <= CONTEXT_LIMIT else self.scan._smart_extract(doc, CONTEXT_LIMIT)
        else:
            ctx = self.scan._smart_extract(doc, req.contextLimit) if req.contextLimit else self.scan._smart_extract(doc)
        return req.model_copy(update={"documentContext": ctx})

    # 【System 2】命題範例只能學風格：題幹和範例題幾乎一樣（文字很像，或數字全部一樣）就算照抄，重出
    def _copied_example(self, exam: ExamEntity) -> Optional[str]:
        """【System 2】命題範例只能學風格：題幹和範例幾乎一樣，或大段照抄（只換幾個字）都擋下來重出。
        兩邊都先拿掉選項再比（範例是從 PDF 抽的文字，選項常和題幹黏在同一行）。
        國字注音、注釋不檢查：考的就是課本的重點字，和出版社試卷的一樣是正常的（「「闔」上眼睛：ㄏㄜˊ」）"""
        if self._sub_type(exam) in zh_words.WORD_TYPES:
            return None
        stem = example_stem(exam.stem_text or "")
        if stem and any(similar_stem(stem, src) or copied_from(stem, src) for src in self._example_texts()):
            return "和出版社的範例題幾乎一樣（範例只能參考風格，不能照抄）"
        return None

    def _example_texts(self) -> List[str]:
        """命題範例拆成可以比對的段落：題目（拿掉選項）、題組題材各一段。"""
        out = []
        for ex in self.prompt.style_examples:
            ex = re.sub(r"^（[^）]{1,8}）", "", ex)   # 去掉「（選擇題）」這種大題標記
            ctx, _ = example_parts(ex)
            out += [t for t in (example_stem(ex), ctx) if t]
        return out

    # 課本的圖號（圖1-3-20、圖 2）。附了程式畫的圖時「圖中甲地」可以，寫課本圖號不行
    TEXTBOOK_FIG_NO = re.compile(r"(?<![地下上])圖\s*\d{1,2}(?:\s*[-－–]\s*\d{1,3}){0,2}(?![\d年月日])")

    # 【System 2】題目要能單獨作答：學生只看得到題幹、選項（題組再加上題材），看不到解析；考卷也不能附圖
    # （讀圖出題附了圖的題目例外：那張圖會印在題目下面）
    @staticmethod
    def _unanswerable(exam: ExamEntity, context: Optional[str] = None) -> Optional[str]:
        stem = exam.stem_text or ""
        fig = (exam.content or {}).get("figure") if isinstance(exam.content, dict) else None
        has_fig = bool(fig)
        if (fig or {}).get("kind") == "chart" and ExamService.TEXTBOOK_FIG_NO.search(stem):
            # 附的是程式畫的圖（「下圖」），題目卻寫課本的圖號（實測：「圖1-3-20中，哪些位置位在河谷？」）
            return "題目引用課本的圖（例如圖1-3-20），但附的是程式依資料畫的圖"
        if not has_fig and needs_figure(" ".join([stem, context or ""] + [str(o) for o in exam.options_data or []])):
            return "題目要看圖（或沒附上的表）才能作答，但考卷不能附圖"
        if missing_context(stem, context or ""):
            return "題目沒有交代作答需要的情境或條件（例如只寫「此…」「該…」）"
        return None

    @staticmethod
    def _copied_textbook(exam: ExamEntity, req: ExamGenerateReq) -> Optional[str]:
        """【System 2】數理科不能照抄課本的例題、練習題（學生早就看過答案）。國文、社會常要引用課文原句，不檢查。
        做法：題幹每 8 個字取一段，七成以上在課本裡找得到就算照抄（課本是 PDF 抽的文字，先拿掉空白和標點再比）。"""
        if not any(w in (req.subject or "") for w in VERIFY_SUBJECT_WORDS) or not req.documentContext:
            return None
        stem = re.sub(r"[\W_]", "", exam.stem_text or "")
        if len(stem) < 24:
            return None
        book = re.sub(r"[\W_]", "", req.documentContext)
        grams = [stem[i:i + 8] for i in range(0, len(stem) - 7, 4)]
        if sum(g in book for g in grams) / len(grams) >= 0.7:
            return "照抄課本的例題或練習題（要改情境、數字重新出題）"
        return None

    # 英文縮寫還原成完整寫法再比（課文 He's，題目 He is 也算照抄）
    _EN_CONTRACT = [(r"\b(he|she|it|who|what|that|there|where)'s\b", r"\1 is"), (r"\bi'm\b", "i am"),
                    (r"\b(you|we|they)'re\b", r"\1 are"), (r"\bisn't\b", "is not"), (r"\baren't\b", "are not"),
                    (r"\b(\w+)n't\b", r"\1 not"), (r"\b(\w+)'ll\b", r"\1 will")]

    @classmethod
    def _en_words(cls, text: str) -> List[str]:
        t = unicodedata.normalize("NFKC", text or "").lower().replace("’", "'")
        for pat, to in cls._EN_CONTRACT:
            t = re.sub(pat, to, t)
        return re.findall(r"[a-z]+", t)

    @classmethod
    def _copied_lesson_en(cls, exam: ExamEntity, req: ExamGenerateReq, q_type: str, context: Optional[str]) -> Optional[str]:
        """【System 2】英文單選、填充不能把課文的句子照抄（或挖空）來考：學生要讀過課文才答得出來（老師 12/17 回饋）。
        題目和課文有兩段以上連續 5 個字一樣，或一段連續 7 個字一樣，就算照抄。題組（閱讀、克漏字）、有中文提示的題目不檢查。
        只靠程式抓不到「沒照抄、但還是考課文情節」的題目，那種靠出題規則（EN_LESSON_RULE）和驗算的 AI（_EN_LESSON_CHECK）。"""
        if "英" not in (req.subject or "") or context or q_type not in ("single", "fill") or not req.documentContext:
            return None
        raw_stem = exam.stem_text or ""
        if re.search(r"\b(?:the|this|that) (?:passage|reading|dialogue|story|text|lesson)\b|\baccording to\b|課文|文章|對話中|根據",
                     raw_stem, re.I):
            return "題目要看課文或文章才能作答，但這題沒有附文章（要考文章內容請出成閱讀測驗題組）"
        names = [n for n in lesson_names(req.documentContext) if re.search(rf"\b{n}\b", raw_stem)]
        if names:
            return (f"用課文人物（{'、'.join(names[:3])}）出題，容易變成考課文情節、要讀過課文才答得出來；"
                    "人物要換成新的名字和新的情境")
        if re.search(r"[\(（]\s*[\u4e00-\u9fff]", raw_stem):
            return None   # 有中文提示（例如「(消防員)」）：沒讀過課文也答得出來，用課文句子考單字可以
        stem = re.sub(r"_{2,}|\(\s*\)|（\s*）", " ", exam.stem_text or "")
        words = cls._en_words(stem)
        if len(words) < 5:
            return None
        book = " " + " ".join(cls._en_words(req.documentContext)) + " "
        runs, k, longest = set(), 0, 0
        while k + 5 <= len(words):
            n = 5
            if f" {' '.join(words[k:k + n])} " in book:
                while k + n < len(words) and f" {' '.join(words[k:k + n + 1])} " in book:
                    n += 1
                runs.add(" ".join(words[k:k + n]))
                longest = max(longest, n)
                k += n
            else:
                k += 1
        if len(runs) >= 2 or longest >= 7:
            quote = max(runs, key=len)
            return (f"照抄課文的句子來考（「{quote[:40]}」），要讀過課文才答得出來；"
                    "要把單字、文法放進新的句子和情境")
        return None

    @staticmethod
    def _cloze_off(exam: ExamEntity) -> Optional[str]:
        """克漏字小題要考自己那一格（第 n 小題考第 (n) 格）：12/17 實測，補題換上來的小題變成閱讀理解、選項還是中文"""
        n = (exam.content or {}).get("cloze_blank") if isinstance(exam.content, dict) else None
        if not n:
            return None
        if re.search(rf"[\(（]\s*{n}\s*[\)）]|第\s*{n}\s*格|blank\s*{n}\b", exam.stem_text or "", re.I):
            return None
        return f"克漏字第 {n} 小題要考第 ({n}) 格：stem 寫「第 ({n}) 格應填入：」，選項是填進第 ({n}) 格的英文字詞"

    @staticmethod
    def _drop_repeated_context(exam: ExamEntity, context: Optional[str]) -> None:
        """題組小題的題幹又整段貼了題材（考卷上題材已經印在前面）：拿掉重複的那段。
        不拿掉的話同一組的小題開頭都一樣，會被當成重複題擋掉。"""
        ctx, stem = (context or "").strip(), exam.stem_text or ""
        if len(ctx) < 10 or not stem.startswith(ctx):
            return
        rest = stem[len(ctx):].lstrip("，,。 　\n")
        if len(rest) >= 6:
            exam.stem_text = rest
            exam.content = {**(exam.content or {}), "stem": rest}

    # 洩題（題組的答案題材裡已經寫了）的原因都用 LEAK_MARK 開頭：存題時重出次數比較少（同一段題材很難換出不洩題的題目）
    LEAK_MARK = "答案題材裡已經寫了"
    LEAK_REASON = LEAK_MARK + "，學生照抄就答得出來（要改問需要推論、判讀的問題）"

    @staticmethod
    def _answer_texts(q_type: str, stem: str, options, answer, answers) -> List[str]:
        """單選題、填充題的正確答案文字（選擇題是答案那個選項的內容，不是字母）。多選、計算、簡答不檢查。"""
        if q_type == "fill":
            return [str(a) for a in (answers or []) if a]
        if q_type != "single" or not options or not answer:
            return []
        m = re.search(r"[A-D]", str(answer).upper())
        i = "ABCD".index(m.group(0)) if m else -1
        return [re.sub(r"^\s*[\(（]?[A-Da-d][\)）.、．]\s*", "", str(options[i]))] if 0 <= i < len(options) else []

    def _leak(self, q_type: str, stem: str, options, answer, answers, context: Optional[str]) -> str:
        """【System 2】題組小題的答案題材裡已經寫明：回傳題材裡洩漏答案的那句話，沒有回傳空字串"""
        if not context:
            return ""
        for a in self._answer_texts(q_type, stem, options, answer, answers):
            hit = answer_in_context(stem, a, context)
            if hit:
                return hit
        return ""

    def _answer_given(self, exam: ExamEntity, q_type: str, context: Optional[str], group: bool = False) -> Optional[str]:
        if self._leak(q_type, exam.stem_text or "", exam.options_data, exam.answer_text, exam.answers_data, context):
            return self.LEAK_REASON
        if not context and not group:
            # 一般題目：題幹自己把答案寫出來（「冬季吹東北季風…請問冬季吹什麼季風？」）
            hit = answer_in_stem(q_type, exam.stem_text or "", exam.options_data, exam.answer_text, exam.answers_data)
            if hit:
                return f"題幹自己把答案寫出來了（「{hit[:30]}」），學生不用想就答得出來"
        return None

    # 英文題組的題材寫成摘要（12/17 實測：「Dialogue at school between Ann and Nick about…」，學生根本沒文章可讀）
    _EN_SUMMARY = re.compile(r"^\s*(?:a\s+|the\s+)?(?:dialogue|conversation|passage|reading|story|text|article)\b.{0,60}\b(?:between|about)\b"
                             r"|^\s*this\s+(?:is\s+)?(?:a\s+)?(?:dialogue|conversation|passage|story)", re.I)

    def _bad_en_context(self, ctx: str, group_type: Optional[str], n_items: int) -> Optional[str]:
        """英文讀文章的題組：題材一定要是一段真的文章（不是摘要）；克漏字的空格數要和小題數一樣。"""
        words = len(re.findall(r"[A-Za-z]+", ctx))
        sentences = len(re.findall(r"[.!?](?=\s|$|[\"'”’])", ctx))
        if self._EN_SUMMARY.search(ctx) or words < 40 or sentences < 3:
            return ("題材不是一段文章（只有摘要或說明、太短）；context 要放完整的英文文章或對話，"
                    "可以用講義 Reading、Dialogue 的原文或改寫，學生讀這段才能作答")
        if group_type == "en_cloze_group":
            blanks = {int(b) for b in re.findall(r"[\(（]\s*(\d{1,2})\s*[\)）]", ctx)}
            if not all(k in blanks for k in range(1, n_items + 1)):
                return f"克漏字的文章要依序標出 (1)～({n_items}) 共 {n_items} 個空格，每一小題考一格"
        return None

    # 照出版社課次卷：國文題組的文章是課外的（〈夏夜〉課次卷是林煥彰〈白鷺鷥〉、歸人〈憶詩人楊喚〉）。
    # 線上出過把〈夏夜〉課文整篇貼成題材，小題又問課文主旨，和單選題重複
    ZH_OWN_TEXT = ("題材是課文（課本裡的文字）；國文題組要用課外的真實作品（不可以自己寫），課文放在單選題考")
    # 選課本單元出國文閱讀題組：題材只能用出版社試卷選過的課外文章（老師說考卷都是找真實作品，不會自己寫）
    NOT_OUTSIDE = ("題材不是列出的課外文章；國文閱讀題組只能從列出的文章挑一篇，context 寫「第幾篇」，"
                   "不可以自己寫、改寫或換成別的文章")

    def _outside_pool(self, group_type: Optional[str], earlier: Optional[List[str]] = None) -> List[dict]:
        """這一組國文閱讀題組還可以用的課外文章（前面的題組用過的拿掉）；不是國文閱讀題組回空清單"""
        if group_type != "zh_reading_group":
            return []
        return zh_passages.available(getattr(self.prompt, "outside_texts", None), earlier)

    def _outside_context(self, ctx: str, group_type: Optional[str], earlier: Optional[List[str]] = None) -> str:
        """AI 寫「第 2 篇」或照抄了那篇：換成原文＋出處（AI 不能改字）；對不上的照原樣，_bad_context 會退回"""
        hit = zh_passages.match(ctx, self._outside_pool(group_type, earlier))
        return zh_passages.full_text(hit) if hit else ctx

    @staticmethod
    def _copied_answer(q: dict, ctx: str) -> Optional[str]:
        """國文讀文章的題組：正確選項是從文章一字不差抄來的，其他選項卻不是（學生對字就找得到答案，不用讀懂）。
        實測 12/17：「楊喚的童年是怎樣的？」答「悽慘的」、「散文風格？」答整句原文，驗算的 AI 都說對。
        四個選項都是文章原句的「下列哪一句最能表現…」是在考理解，不算。回傳抄來的那句，沒有就回 None。"""
        opts = q.get("options") or []
        m = re.search(r"[A-D]", unicodedata.normalize("NFKC", str(q.get("answer") or "")).upper())
        if len(opts) != 4 or not m:
            return None
        flat = lambda t: re.sub(r"[\W_]", "", t or "")
        body = flat(ctx)
        texts = [flat(re.sub(r"^\s*[\(（]?[A-Da-d][\)）.、．]\s*", "", str(o))) for o in opts]
        inside = [len(t) >= 3 and t in body for t in texts]
        k = "ABCD".index(m.group(0))
        return texts[k] if inside[k] and not all(inside) else None

    @staticmethod
    def _from_book(ctx: str, book: str) -> bool:
        """題材有一半以上是課本裡的文字（每 8 個字取一段，拿掉空白、標點再比）"""
        flat = lambda t: re.sub(r"[\W_]", "", t or "")
        c, b = flat(ctx), flat(book)
        if len(c) < 24 or not b:
            return False
        grams = [c[i:i + 8] for i in range(0, len(c) - 7, 4)]
        return sum(g in b for g in grams) / len(grams) >= 0.5

    def _bad_context(self, ctx: str, earlier: Optional[List[str]] = None, subject: str = "",
                     group_type: Optional[str] = None, n_items: int = 0) -> Optional[str]:
        """題組的共用題材不合格的原因：要看圖、本身是題目、照抄範例、和前面的題組題材幾乎一樣；英文讀文章的題組沒附文章；國文閱讀題組不是列出的課外文章。"""
        if "英" in (subject or "") and group_type in ("en_reading_group", "en_cloze_group"):
            why = self._bad_en_context(ctx, group_type, n_items)
            if why:
                return why
        pool = self._outside_pool(group_type, earlier)
        if pool:   # 國文閱讀題組：一定要是列出的課外文章原文（出版社試卷的文章，不算照抄範例）
            return None if any(ctx == zh_passages.full_text(p) for p in pool) else self.NOT_OUTSIDE
        if needs_figure(ctx) and not getattr(self, "_figs", None):   # 讀圖出題時題材可以提到附的圖
            return "題材要看圖（或沒附上的表），但考卷不能附圖；請改用文字把數據寫清楚，表格寫成文字表格（用「｜」分欄）"
        if re.search(r"[？?]\s*$", ctx):
            return "題材本身是一道題目；題材要寫情境、實驗或資料，問題放在小題"
        if getattr(self, "_zh", False) and non_big5(ctx):
            return self._simplified(non_big5(ctx))
        if (group_type in ("zh_reading_group", "zh_poem_group") and getattr(self, "_book", "")
                and self._from_book(ctx, self._book)):
            return self.ZH_OWN_TEXT
        if any(similar_stem(ctx, src) or copied_from(ctx, src) for src in self._example_texts()):
            return "題材照抄了命題範例；情境、數字都要重新設計"
        for k, prev in enumerate(earlier or []):
            if similar_stem(ctx, prev) or copied_from(ctx, prev):
                return f"題材和前面第 {k + 1} 組題組幾乎一樣；要換別的事件、資料或情境"
        return None

    # ── 公開 API ─────────────────────────────────────────────────────────────

    # 出題的是哪位老師：存題目時記下來（router／MCP 建立 ExamService 後設定）
    teacher_id: Optional[str] = None

    def get_all_exams(self, db: Session, teacher: str) -> List[ExamEntity]:
        return db.query(ExamEntity).filter(ExamEntity.teacher_id == teacher).order_by(ExamEntity.created_at.desc()).all()

    def get_exam_by_id(self, exam_id: uuid.UUID, db: Session, teacher: str) -> ExamEntity:
        # 別人的題目當作不存在
        exam = db.query(ExamEntity).filter(ExamEntity.id == exam_id, ExamEntity.teacher_id == teacher).first()
        if not exam:
            raise ValueError("題目不存在")
        return exam

    def generate_and_save(self, req: ExamGenerateReq, db: Session, skipped: Optional[List[dict]] = None) -> List[ExamEntity]:
        """出題並存進題庫。和前面重複、重出一次還是重複的題目不會存，原因記在 skipped。"""
        results: List[ExamEntity] = []
        self.ai.last_error = None
        self.ai.choose_first(req.aiFirst)
        self._do_generate(req, results, lambda cur, tot: None, db, skipped if skipped is not None else [])
        self._raise_if_nothing(results)
        return results

    def _raise_if_nothing(self, results: List[ExamEntity]):
        # 一題都沒出成功時，把 AI 服務的錯誤原因告訴老師，而不是只顯示 0 題
        if not results and self.ai.last_error:
            logger.warning("出題失敗：%s", self.ai.last_error)   # 原始錯誤只寫在後端紀錄
            if self.ai.exhausted():
                raise ValueError(self.ai.quota_message())
            raise ValueError(friendly_ai_error(self.ai.last_error))

    def generate_with_progress(
        self,
        req: ExamGenerateReq,
        progress_cb: Callable[[str, dict], None],
        db: Session,
        cancel=None,
    ):
        """cancel：threading.Event，老師按「取消出題」（連線中斷）時會被設起來：做完手上這一批就停，這次存的題目全部刪掉。"""
        results: List[ExamEntity] = []
        self._cancel = cancel
        try:
            def on_progress(cur: int, tot: int):
                if cancel is not None and cancel.is_set():
                    raise GenerationCancelled()
                progress_cb("progress", {"current": cur, "total": tot})

            self.ai.last_error = None
            self.ai.choose_first(req.aiFirst)
            self._flagged = []
            skipped: List[dict] = []
            self._do_generate(req, results, on_progress, db, skipped)
            self._raise_if_nothing(results)
            progress_cb("done", {"saved": len(results), "skipped": skipped,
                                 "flagged": getattr(self, "_flagged", []),
                                 "verification": self.verification_summary(req, results, skipped),
                                 "ids": [str(e.id) for e in results],
                                 # 讀圖出題：哪些題目要附圖、附哪一頁的哪一塊（前端裁好圖再交回來看圖驗算）
                                 "figures": [{"id": str(e.id), "page": e.content["figure"]["page"],
                                              "box_2d": e.content["figure"]["box_2d"]}
                                             for e in results if isinstance(e.content, dict)
                                             and (e.content.get("figure") or {}).get("page") is not None]})
        except GenerationCancelled:
            # 取消＝這次出題整個不算：已經存進題庫的題目全部刪掉
            for exam in results:
                db.delete(exam)
            db.commit()
            logger.info("老師取消出題，刪掉這次已經存的 %d 題", len(results))
        except ValueError as e:   # 我們自己寫的中文原因（例如教材找不到那一課、額度用完）
            progress_cb("error", {"message": user_message(e, "出題失敗，請稍後再試。")})
        except Exception:         # 程式自己出錯：原始內容寫進後端紀錄，老師只看到一句話
            logger.exception("出題時程式出錯")
            progress_cb("error", {"message": "出題時系統發生問題，請稍後再試。"})
        finally:
            self._cancel = None

    def update_exam(self, exam_id: uuid.UUID, req: ExamUpdateReq, db: Session, teacher: str) -> ExamEntity:
        exam = self.get_exam_by_id(exam_id, db, teacher)
        if req.title is not None:
            exam.title = req.title
        if req.bloomLevel is not None:
            exam.bloom_level = req.bloomLevel
        if req.difficultyLevel is not None:
            exam.difficulty_level = req.difficultyLevel
        if req.content is not None:
            exam.content = req.content
            # 編輯畫面送來的是 content.stem／options／answer／explanation，但題庫、考卷、匯出讀的是下面這幾欄：
            # 以前只改 content，老師改了題幹畫面上還是舊的。這幾欄要一起改
            c = req.content
            if isinstance(c.get("stem"), str) and c["stem"].strip():
                exam.stem_text = c["stem"].strip()
            if isinstance(c.get("options"), list) and exam.options_data is not None:
                exam.options_data = c["options"]
            if isinstance(c.get("explanation"), str):
                exam.explanation_text = c["explanation"]
            if isinstance(c.get("answer"), str) and c["answer"].strip() and (exam.question_type or "single") == "single":
                exam.answer_text = c["answer"].strip()
        exam.updated_at = datetime.now()
        db.commit()
        db.refresh(exam)
        return exam

    def delete_exam(self, exam_id: uuid.UUID, db: Session, teacher: str):
        exam = self.get_exam_by_id(exam_id, db, teacher)
        db.delete(exam)
        db.commit()

    def suggest_improvement(self, exam_id: uuid.UUID, db: Session, teacher: str) -> str:
        exam = self.get_exam_by_id(exam_id, db, teacher)
        q_type = exam.question_type or "single"
        ans = exam.answer_text
        if q_type == "multiple" and exam.answers_data:
            ans = "、".join(exam.answers_data)
        return self.ai.suggest_improvement(
            q_type, exam.stem_text, exam.options_data, ans, exam.explanation_text
        )

    # ── 核心生成邏輯 ─────────────────────────────────────────────────────────

    # 【System 2】存進題庫之前先比對：和這次已經存的題目重複就不存（期中 Verification 國文 Case 2）
    # ── 【System 2】解題 Agent：另一個模型獨立解題，答案對不上就重出 ──────────────

    def _verify(self, req: ExamGenerateReq, q_type: str, raws: List[str], context: Optional[str] = None,
                leak_check: bool = False) -> List[Optional[str]]:
        """【System 2】另一個模型檢查一批題目，回傳和 raws 對齊的清單：有問題的是原因字串，沒問題、驗不了的是 None。
        兩種檢查方式（同一批通常只叫一次 AI）：
        ‧ 解題：答案唯一的題目（選擇題、數理的填充／計算、英文句型改寫／改正錯誤）→ 不給答案讓它自己解，答案要對得上；
          同時順便「審題」：題目有錯字文法錯、條件不足、不只一個答案、誘答選項不合理，也要挑出來。
        ‧ 判斷：答案不只一種的題目（國文／英文／社會的填充、簡答、造原問句…）→ 附上出題者的答案，
          問它「這個答案能不能接受、題目本身有沒有問題」，不要求一字不差。
        leak_check（題組，讀文章的題組除外）：同一次順便問「答案是不是題材裡已經寫了（換句話說也算）」。
        程式只抓得到字面一樣的（answer_in_context），換句話說的洩題要靠 AI 判斷。洩題的原因字串以 LEAK_MARK 開頭。"""
        out: List[Optional[str]] = [None] * len(raws)
        subject = req.subject or ""
        science = any(w in subject for w in VERIFY_SUBJECT_WORDS)
        made_by = self.ai.label(self.ai.last_provider)   # 付費 AI 顯示模型名稱
        solve_items, judge_items = [], []
        program_bad = {}   # 程式依圖算出來答案不對（或圖上分不出答案）的題目：以程式為準
        for i, raw in enumerate(raws):
            if not raw or self._is_mock(raw):
                continue
            try:
                node = json.loads(self._extract_json(raw))
            except Exception:
                continue
            if not isinstance(node, dict):
                continue
            stem = str(node.get("stem") or "").strip()
            if not stem:
                continue
            self._vlog[raw] = {"status": "na", "made_by": made_by, "note": "題目沒有附答案，沒辦法驗算"}
            fig = self._clean_figure(node.get("figure"))
            if fig:   # 讀圖出題：驗算的 AI 看不到圖，把圖的文字說明附上（看圖驗算另外在畫面裁好圖之後做）
                stem += f"（這題附圖，圖的內容：{fig['description']}）"
            drawn = charts.render(self.prompt.chart, node.get("chart")) if (self.prompt.chart and node.get("chart")) else None
            if drawn:   # 程式畫的圖：資料和程式算好的事實就是標準答案，答案和它不合就是錯的
                stem += (f"\n（這題附一張程式依資料畫的{charts.CHART_NAMES[self.prompt.chart]}。圖上的資料和程式算好的事實"
                         f"（一定正確，請以這些為準判斷答案）：\n{drawn['facts']}）")
            given = (node.get("answers") if q_type in ("fill", "multiple")
                     else node.get("model_answer") if q_type == "short" else node.get("answer"))
            if not given:
                continue
            opts = node.get("options") or []
            chart_data = node.get("chart")
            if self.prompt.chart == "sci" and isinstance(chart_data, dict):   # 看圖題：AI 填的「答案指的構造」給程式對答案
                chart_data = {**chart_data, "_ask": str(node.get("ask_part") or "")}
            prog = charts.check_answer(self.prompt.chart, chart_data, node.get("stem") or "", opts, given) if drawn else None
            told = (charts.tells_chart(self.prompt.chart, node.get("chart"), node.get("stem") or "", opts)
                    or charts.uses_chart(self.prompt.chart, node.get("chart"), node.get("stem") or "", opts,
                                         given if q_type == "single" else None) if drawn else None) \
                or (self._many_points_statement(opts) if self.prompt.focus else None)
            if drawn and not told and prog is None and q_type == "single" and self.STATEMENT_ASK.search(node.get("stem") or ""):
                # 線上實測（12/17）：三題氣候圖都問「下列敘述何者正確」，程式算不出答案、只剩 AI 驗算：
                # 一題把圖的數字整段寫進題幹、一題考錯子題。CLAUDE.md：讀圖題不可以只靠 AI 驗算
                told = self.STATEMENT_REASON
            if told:
                prog = ("bad", told)
            if not prog and math_check.is_math(subject):
                # 【數學】一元一次方程式、純數字算式由程式自己算；解析在改題目、分數寫壞、題幹寫出化簡後的式子也擋
                # （12/17 實測：答案不在選項裡的題目，驗算的 AI 也跟著選錯，顯示「驗算通過」）。其他科目不會跑這段
                why = math_check.check(q_type, node.get("stem") or "", opts, given, node.get("explanation") or "")
                if why:
                    prog = ("bad", why)
            if prog:   # 程式自己算答案（哪一地最陡、哪個月最多雨、年溫差…）
                self._vlog[raw]["program_check"] = prog[1]
                if prog[0] != "ok":
                    program_bad[i] = prog[1]
                    logger.warning("第 %d 題%s（題目：%s）", i + 1, prog[1], stem[:40])
                    # 程式已經確定要重出：不送 AI 驗算、也不送 Gemini 比對重複（省額度）
                    self._vlog[raw].update(status="issue", note=prog[1], by="程式")
                    continue
            if "國文" in subject and q_type == "fill" and self._zh_dict_verified(node):
                # 字音、改錯字查辭典確認過答案：以辭典為準，不送 AI（實測 Cloudflare 把查辭典確認的答案說成錯的）
                self._vlog[raw].update(status="ok", by="教育部辭典", how="查辭典", note="")
                continue
            if "國文" in subject and q_type == "fill":   # 注釋題：給驗算的 AI 教育部簡編本的釋義當標準（國中的標準解釋）
                term = "".join(moe_dict.HAN.findall(moe_dict.word_part(node.get("stem") or "")))
                meaning = moe_dict.definition(term) if 2 <= len(term) <= 8 else ""
                if meaning:
                    stem += f"\n（教育部《國語辭典簡編本》「{term}」的釋義，請以此為標準判斷答案：{meaning[:200]}）"
            unique = (q_type in ("single", "multiple")
                      or (q_type in ("fill", "calculation") and science)
                      or (q_type == "short" and "英" in subject and re.search(r"句型改寫|改正錯誤", stem)))
            (solve_items if unique else judge_items).append((i, stem, opts, given))

        self._cur_raws = raws
        self._ref_used = False
        leak = bool(leak_check and context)
        if solve_items:
            self._verify_solve(req, q_type, solve_items, context, out, leak)
        if judge_items:
            self._verify_judge(req, q_type, judge_items, context, out, leak)
        if leak and (solve_items or judge_items):
            self._leak_second_opinion(req, q_type, solve_items + judge_items, context, out)
        if "國文" in subject and q_type == "single" and solve_items:
            self._zh_review(req, solve_items, context, out)
        # 自然科的整份考卷也要查：一題的題目或選項寫出另一題的答案（例如選擇題選項寫「高溫使酵素失去活性」，
        # 題組又問溫度過高時酵素會怎樣），一題一題驗算看不出來。和針對弱點出題同一個檢查，每批多叫一次 Gemini
        if (self.prompt.focus or is_science(subject)) and (solve_items or judge_items):
            self._overlap_check(req, q_type, solve_items + judge_items, context, out)
        for i, why in program_bad.items():   # 程式算的比 AI 準：換一題（不是標「請確認答案」）
            out[i] = why
        for items, how in ((solve_items, "獨立解題"), (judge_items, "審查答案")):
            for i, *_ in items:
                rec = self._vlog[raws[i]]
                rec["how"] = how + ("（對照課本）" if self._ref_used else "")
                if rec["status"] == "unchecked":
                    continue
                rec["status"], rec["note"] = ("issue", out[i]) if out[i] else ("ok", "")
        return out

    def _mark_unchecked(self, raws_of_items: List[str], reason: str) -> None:
        for raw in raws_of_items:
            if raw in self._vlog:
                self._vlog[raw].update(status="unchecked", note=reason, by=None)

    _REVIEW_RULE = ("另外請替每一題「審題」：題目本身真的有錯才在 issue 寫出問題（例如錯字、英文文法錯誤、條件不足或互相矛盾、"
                    "不只一個選項正確、某個選項明顯荒謬或和其他選項不同類、看完題目還是不知道要答什麼、"
                    "作答需要的數據或情境沒寫在題目裡（只寫在解析不算）、要看圖或表才能作答但題目沒有附、"
                    "題幹自己就把答案說出來了（換句話說也算，例如題幹寫「冬季吹東北季風」又問冬季吹什麼風）），"
                    "沒有問題就寫空字串。只挑真正的錯誤，不要挑寫作風格或難易度。")

    # 【System 2】自然科另外審科學內容（不多叫 AI，和審題同一次）。線上實測 12/17：實驗題組正確選項寫「澱粉酶把澱粉分解成葡萄糖」、
    # 「過高或過低的溫度都會使酵素失去活性」，驗算都說通過；只問「答案對不對」時，驗算的 AI 會順著出題者的說法選同一個選項
    _SCI_RULE = ("這是自然科：審題時也要檢查科學內容，正確選項和解析的科學事實、名詞要和國中課本一致"
                 "（例如唾液澱粉酶把澱粉分解成麥芽糖、不是葡萄糖；低溫使酵素活性降低、高溫才使酵素失去活性），"
                 "結論不可以超過數據和課本能支持的範圍（把「降低」說成「失去」、把「有些」說成「全部」都算錯），"
                 "實驗題的設計要合理（有對照組、只改變一個變因、步驟順序正確），題材的數據要前後一致。"
                 "這些有錯就寫在 issue；就算答案選得出來，正確選項的科學內容寫錯也要寫。")

    # 【System 2】社會科的事實要和課本一致（不多叫 AI，和審題同一次）。線上實測 12/18：題組題材寫「1723 年中部、北部、澎湖
    # 都設了新官署」、答案「彰化縣、淡水廳、澎湖廳」，課本寫澎湖廳是 1727 年設的；驗算的 AI 只看得到題材，照題材解出同一個
    # 答案就判通過。現在附上課本裡和這批題目最相關的幾段（程式挑，_textbook_refs），年代、人物、地名、制度以課本為準
    _SOC_RULE = ("這是社會科：審題時也要對照附上的「課本相關內容」，題目、題組題材、選項、答案、解析裡的年代、人物、地名、"
                 "制度、事件先後、數據要和課本一致（例如課本寫 1727 年設澎湖廳，題目卻說 1723 年設澎湖廳）。"
                 "不一致就在 issue 寫出哪裡和課本不同；就算照題目或題材選得出答案，題材或正確選項的事實寫錯也要寫。"
                 "課本相關內容只是節錄，課本沒提到的內容不要只因為沒寫到就判錯。")
    TEXTBOOK_REF_LIMIT = 1500   # 附給驗算 AI 的課本內容最多幾個字
    _REF_WINDOW = 240           # 一段幾個字（課本 PDF 抽出來的字沒有段落，用固定長度切）

    def _textbook_refs(self, req: ExamGenerateReq, items, context: Optional[str]) -> str:
        """社會科驗算用：從教材挑出和這批題目最相關的幾段，最多約 TEXTBOOK_REF_LIMIT 字。
        和題目共有的兩字詞越多、那個詞在教材裡越少見（例如「澎湖廳」「1723」比「清廷」「臺灣」少見），那段分數越高。"""
        doc = re.sub(r"\s+", " ", getattr(self, "_ref_doc", "") or req.documentContext or "").strip()
        if not is_social(req.subject) or len(doc) < 50:
            return ""
        if len(doc) <= self.TEXTBOOK_REF_LIMIT:
            return doc

        def grams(t: str) -> set:
            t = re.sub(r"[\W_]", "", t)
            return {t[i:i + 2] for i in range(len(t) - 1)}

        parts = [context or ""]
        for _, stem, opts, given in items:
            parts += [stem, *map(str, opts or []), *(map(str, given) if isinstance(given, list) else [str(given or "")])]
        want = grams("".join(parts))
        size, step = self._REF_WINDOW, self._REF_WINDOW // 2
        starts = list(range(0, max(1, len(doc) - size // 2), step))
        wins = [grams(doc[a:a + size]) for a in starts]
        df: dict = {}
        for w in wins:
            for g in w & want:
                df[g] = df.get(g, 0) + 1
        n = len(wins)
        scores = [sum(math.log((n + 1) / df[g]) for g in w & want) for w in wins]
        picked: List[int] = []
        floor = max(scores, default=0) * 0.35   # 只附真的相關的段落，不要為了湊滿字數附上別的
        for k in sorted(range(n), key=lambda k: -scores[k]):
            if scores[k] <= 0 or scores[k] < floor or (len(picked) + 1) * size > self.TEXTBOOK_REF_LIMIT:
                break
            if all(abs(starts[k] - starts[j]) >= size for j in picked):   # 不要挑到重疊的兩段
                picked.append(k)
        return "\n…\n".join(doc[starts[k]:starts[k] + size] for k in sorted(picked))

    def _with_refs(self, req, items, context, system: str, user: str) -> tuple:
        """社會科：提示詞加上「對照課本」的規則，題目前面附上課本相關內容；別的科目、沒有教材就照原樣"""
        refs = self._textbook_refs(req, items, context)
        if not refs:
            return system, user
        self._ref_used = True
        return system + self._SOC_RULE, f"【課本相關內容（節錄；年代、人物、地名、制度以這裡為準）】\n{refs}\n\n" + user

    # 英文：要讀過課文才答得出來的題目（考課文情節、把課文句子挖空），驗算的 AI 也要挑出來
    _EN_LESSON_CHECK = ("英文題目另外檢查：學生沒讀過課本課文，只看題目本身也要能作答且只有一個答案；"
                        "如果要知道課文情節（人物的關係、職業、誰說了什麼）才選得出來，或是好幾個選項放進去文法和句意都說得通，"
                        "在 issue 寫「要讀過課文才答得出來」。")

    def _subject_check(self, req: ExamGenerateReq, context: Optional[str]) -> str:
        return self._EN_LESSON_CHECK if ("英" in (req.subject or "") and not context) else ""

    # 【System 2】題組洩題：換句話說也算（老師要求：「不可以換句話說洩題」）
    _LEAK_RULE = ("另外請判斷每一題是不是「題材洩題」：學生不需要課本學過的知識，只要在題組題材裡找到對應的句子，"
                  "就能選出或寫出答案——就算答案換了說法也算洩題（同義詞、順序對調、把題材的句子拆開或合併、"
                  "例如題材寫「生絲、瓷器轉賣到日本與歐洲」答案是「日本和歐洲」；題材寫「建立熱蘭遮城作為統治中心」答案是「統治臺灣」）。"
                  "洩題的 leak 填 true，並在 leak_quote 抄出題材裡洩題的那句話；"
                  "要結合課本知識、或要比較、計算、推論才答得出來的，leak 填 false、leak_quote 寫空字串"
                  "（例如題材只寫「某大型遠東貿易組織在大員建立據點」，問這是哪個組織，答案「荷蘭東印度公司」題材裡沒有寫，不算洩題）。")
    _LEAK_PROPS = {"leak": {"type": "boolean"}, "leak_quote": {"type": "string"}}
    _FOCUS_PROPS = {"on_concept": {"type": "boolean"}, "off_why": {"type": "string"}}   # 針對弱點出題：考的是不是那個觀念

    # 【System 2】選擇題不只一個選項對（老師要求：兩個正確答案的題目不能存）。
    # 線上實測：選項 A「熱蘭遮城」、D「安平古堡」是同一個地方，只靠 issue 自由填寫，驗算的 AI 沒提；改成每題都要明確回答。
    # 原因字串不是 VERIFY_MARKS 開頭：存題時當成不合格重出，重出還是兩個答案就不存（不是存起來標「請確認答案」）。
    TWO_MARK = "不只一個選項是對的"
    _NONE_RULE = "單選題如果你算出來的正確答案不在四個選項裡，answer 請寫「無」，不要硬選一個最接近的字母。"
    _NONE_ANSWER = re.compile(r"無|都不對|皆非|沒有正確|不在選項")

    _TWO_RULE = ("另外請在 also_correct 寫出：除了你選的答案以外，還有沒有別的選項依課本也算對"
                 "（例如同一個地方、人物、事件的不同名稱，像「熱蘭遮城」和「安平古堡」；兩個選項其實是同一件事換句話說；"
                 "題目沒說清楚，兩種解讀各有一個選項對）。有就寫那些選項的字母，沒有就寫空字串。"
                 "只有學生真的可以主張也對才寫，不要因為選項和題目有關就寫。")
    _TWO_WORDS = re.compile(r"不只一個|不止一個|兩個(選項|答案)|多個(選項|答案)|(也|都)(是)?(正確|對)")
    _FILLER = re.compile(r"[的之和與及並在是了為於等各其也而或跟]")

    # 【System 2】題組洩題的第二意見：請 Gemini 再判斷一次。
    # 線上實測：驗算的 Cloudflare（Llama）連正常的判讀題也每次說洩題，只好要求「答案的字詞題材裡真的有」才算，
    # 結果用詞完全不同的換句話說（題材「灌注水庫」→ 答案「增加水庫蓄水量」）擋不到。Gemini 分得出來，
    # 它說洩題、而且引用的句子真的在題材（或題目）裡，就算洩題。Gemini 沒判斷到（沒設定、額度用完）就照原本的檢查，
    # 題目上和健康檢查頁都看得到「沒判斷到」和原因。
    LEAK_JUDGE = "gemini"
    _LEAK_JUDGE_RULE = (
        "請逐題判斷是不是「洩題」：學生不需要課本學過的知識，只要讀題材或題目本身就找得到答案——"
        "答案的內容題材或題目裡已經寫了，就算換了說法也算洩題。\n"
        "算洩題的例子：\n"
        "1. 題材寫「沿海向外12浬範圍內的領域屬於領海」，問領海範圍，答案「12浬」。\n"
        "2. 題材寫「颱風帶來豐沛的水氣灌注水庫」，答案「增加水庫蓄水量」（換句話說也算）。\n"
        "3. 題材寫「丙測站因地處高海拔，全年氣溫偏低」，問氣溫偏低的原因，答案「地勢愈高氣溫愈低」（題材已經寫出原因）。\n"
        "4. 題目寫「這些離島與本島同屬我國領土」，答案「屬於國家主權管轄的領土」（題目自己講出答案）。\n"
        "不算洩題的例子：\n"
        "1. 題材只寫現象，答案是要用課本知識才知道的名稱或原因：題材寫「氣溫驟降、養殖的虱目魚大量凍死」，答案「寒害」；"
        "題材寫「某大型遠東貿易組織在大員建立據點」，答案「荷蘭東印度公司」；"
        "題材寫「丁測站海拔 2,400 公尺、年均溫 11℃，同緯度平地 23℃」，問原因答「海拔較高」（要知道氣溫隨高度遞減）。\n"
        "2. 要讀懂數據、比較、計算才得到的結論：題材給各月雨量（85% 集中在 5～9 月），問這是哪一種降水特色，答案「夏雨冬乾」。\n"
        "只挑真的洩題的，拿不準就寫 false。leak 為 true 時，quote 照抄題材或題目裡洩題的那句話，why 用一句話說明；"
        "不是洩題，quote 和 why 都寫空字串。")

    def _leak_second_opinion(self, req: ExamGenerateReq, q_type: str, items, context: str, out: list) -> None:
        """題組小題請 Gemini 判斷洩題（第二意見）。洩題的寫進 out（洩題最優先）；判斷結果記在 _vlog（題目的 ai_check 看得到）。"""
        system = (f"你是台灣{req.grade or ''}{req.subject or ''}的資深命題老師，負責審查題組小題有沒有洩題。"
                  + self._LEAK_JUDGE_RULE)
        shown = [(i, stem, opts, self._shown_answer(q_type, opts, given)) for i, stem, opts, given in items]
        user = (f"【題組共用題材】\n{context}\n\n請逐題判斷以下 {len(items)} 道小題，results 依題號順序回傳 {len(items)} 筆：\n\n"
                + self._item_lines(shown, with_answer=True))
        schema = {"type": "object", "properties": {"results": {"type": "array", "items": {
            "type": "object", "properties": {"leak": {"type": "boolean"}, "quote": {"type": "string"}, "why": {"type": "string"}},
            "required": ["leak", "quote", "why"]}}}, "required": ["results"]}
        raw = self.ai.ask_only(self.LEAK_JUDGE, system, user, schema)
        try:
            res = json.loads(self._extract_json(raw or ""))["results"]
            if not isinstance(res, list) or len(res) != len(items):
                raise ValueError(f"回了 {len(res) if isinstance(res, list) else '?'} 筆，小題有 {len(items)} 題")
        except Exception as e:
            why = self.ai.last_ask_error or (str(e) if isinstance(e, ValueError) else "回傳格式不對")
            logger.warning("題組洩題的第二意見（%s）沒有判斷到：%s；只用驗算的 AI 和程式檢查", self.LEAK_JUDGE, why)
            for i, *_ in items:
                self._vlog[self._cur_raws[i]].update(leak_by=None, leak_note=f"Gemini 沒有判斷到洩題：{why}")
            return
        for (i, stem, opts, given), r in zip(items, res):
            r = r or {}
            flagged = r.get("leak")
            flagged = flagged.strip().lower() in ("true", "是", "yes", "1") if isinstance(flagged, str) else flagged is True
            quote, why = str(r.get("quote") or "").strip(), str(r.get("why") or "").strip()
            real = flagged and self._quote_in(quote, context + "\n" + stem)
            rec = self._vlog[self._cur_raws[i]]
            rec.update(leak_by=self.LEAK_JUDGE, leak_note=(f"洩題：{why[:60]}" if real else "沒有洩題"))
            if flagged and not real:
                logger.info("Gemini 說第 %d 題洩題，但引用的句子題材裡找不到（%s），不算", i + 1, quote[:40])
            if real and not (out[i] or "").startswith(self.LEAK_MARK):
                out[i] = f"{self.LEAK_MARK}（換句話說也算）：「{quote[:40]}」"
                logger.warning("第 %d 題 Gemini 判斷洩題：%s（題目：%s）", i + 1, why[:60], stem[:40])

    # 【System 2】國文選擇題請 Gemini 逐一判斷每個選項（老師要求：多花額度沒關係，要對）。
    # 線上實測（12/17 本機小考）：「成語使用何者最恰當」(A) 不相上下、(B) 考前熬夜臨陣磨槍、(C) 看小說津津有味，
    # 三個都用對了，Cloudflare（Llama）驗算說沒問題；另一題 (B)(D) 根本不是成語，一眼就能排除，也說沒問題。
    # 兩個以上選項對、Gemini 選的和答案不同、誘答選項沒有鑑別度 → 整題重出。Gemini 沒審到要記在題目上，不悄悄跳過。
    ZH_JUDGE = "gemini"
    # 老師要求：Gemini 沒複審到（沒金鑰、額度用完）的國文選擇題不存，寫明原因。不重出、不補題（Gemini 還是審不了，白花出題額度）
    ZH_DOWN_MARK = "國文選擇題 Gemini 沒有複審到"
    _ZH_RULE = (
        "請像國中國文老師審考卷，逐題、逐一選項判斷，標準以教育部《國語辭典簡編本》、《國語一字多音審訂表》和國中課本為準：\n"
        "1. correct：依題幹要求，把「每一個」符合要求的選項字母都寫出來（成語、詞語用法恰當的、字音字形正確的、修辭判斷正確的…）。"
        "不要先看出題者的答案再找理由；每個選項都要單獨判斷，例如「考前熬夜苦讀是臨陣磨槍」用法正確，就要算進去。\n"
        "2. weak：寫出「沒有鑑別度」的誘答選項字母：學生一眼就能排除（根本不是成語或詞語、和題目無關、和其他選項不同類、明顯荒謬）。"
        "好的誘答選項是學生真的會選錯的（形近字、音近字、義近詞、常見誤用），這種不要寫進 weak。\n"
        "3. flaw：題目本身有問題才寫，例如題幹說「替換後」卻沒寫要換成什麼、題幹要求不清楚、學生看了不知道要比什麼；沒有就寫空字串。\n"
        "4. why：用一句話說明你的判斷（有選項也對、或誘答太弱時要說是哪個、為什麼）。")

    def _zh_review(self, req: ExamGenerateReq, items, context: Optional[str], out: list) -> None:
        """國文單選題請 Gemini 判斷：每個選項對不對、誘答選項有沒有鑑別度。不合格的寫進 out（重出）。"""
        system = f"你是台灣{req.grade or ''}國文的資深命題老師，負責審查選擇題。" + self._ZH_RULE
        shown = [(i, stem, opts, "") for i, stem, opts, _ in items]
        user = ((f"【題組共用題材】\n{context}\n\n" if context else "")
                + f"請逐題判斷以下 {len(items)} 道選擇題，results 依題號順序回傳 {len(items)} 筆：\n\n"
                + self._item_lines(shown, with_answer=False))
        arr = {"type": "array", "items": {"type": "string"}}
        schema = {"type": "object", "properties": {"results": {"type": "array", "items": {
            "type": "object", "properties": {"correct": arr, "weak": arr, "flaw": {"type": "string"}, "why": {"type": "string"}},
            "required": ["correct", "weak", "flaw", "why"]}}}, "required": ["results"]}
        raw = self.ai.ask_only(self.ZH_JUDGE, system, user, schema)
        try:
            res = json.loads(self._extract_json(raw or ""))["results"]
            if not isinstance(res, list) or len(res) != len(items):
                raise ValueError(f"回了 {len(res) if isinstance(res, list) else '?'} 筆，題目有 {len(items)} 題")
        except Exception as e:
            why = self.ai.last_ask_error or (str(e) if isinstance(e, ValueError) else "回傳格式不對")
            logger.warning("國文選擇題 Gemini 複審沒有審到：%s", why)
            for i, *_ in items:
                self._vlog[self._cur_raws[i]].update(zh_by=None, zh_note=f"Gemini 沒有複審到：{why}")
                if not out[i] or out[i].startswith(VERIFY_MARKS):   # 驗算對不上的也不存成「請確認答案」
                    out[i] = f"{self.ZH_DOWN_MARK}（{why}），沒辦法確定只有一個答案、誘答選項有鑑別度"
            return
        letters = lambda xs: {m.group(0) for x in (xs if isinstance(xs, list) else [xs] if xs else [])
                              if (m := re.search(r"[A-E]", unicodedata.normalize("NFKC", str(x)).upper()))}
        for (i, stem, opts, given), r in zip(items, res):
            r = r or {}
            correct, weak, why = letters(r.get("correct")), letters(r.get("weak")), str(r.get("why") or "").strip()
            ans = letters([given])
            # 字形題、字音題：查辭典決定哪些選項對（實測 Gemini 說「再接再勵」字形正確；讀音 AI 常記錯一字多音）
            prog = self._zh_word_options(stem, opts) or self._zh_sound_options(stem, opts)
            who = "查教育部辭典" if prog is not None else "Gemini 複審"
            if prog is not None:
                correct, why = prog
            if len(correct) > 1:
                bad = f"{self.TWO_MARK}（{who}：{'、'.join(sorted(correct))} 都對）：{why[:80]}"
            elif prog is not None and not correct:
                bad = f"{who}：沒有一個選項符合題目要求：{why[:80]}"
            elif correct and ans and correct != ans:
                bad = f"{who}：正解是 {next(iter(correct))}，不是 {next(iter(ans))}：{why[:80]}"
            elif (flaw := str(r.get("flaw") or "").strip()):
                bad = f"題目本身有問題：{flaw[:80]}"
            elif len(weak - ans) >= 2:
                bad = (f"誘答選項 {'、'.join(sorted(weak - ans))} 一眼就能排除，沒有鑑別度（要換成學生真的會選錯的："
                       f"形近、音近、義近或常見誤用）：{why[:80]}")
            else:
                bad = None
            # 只有 1 個誘答比較弱：段考題也常有 1 個好排除的選項，存起來、註記給老師看（老師決定 12/17：
            # 實測一個弱選項就整題重出，4 題選擇題重出十幾次還補不滿，又多花錢）
            soft = f"（誘答選項 {next(iter(weak - ans))} 比較容易排除：{why[:60]}）" if not bad and len(weak - ans) == 1 else ""
            rec = self._vlog[self._cur_raws[i]]
            rec.update(zh_by=self.ZH_JUDGE, zh_note=bad or f"{who}通過{soft}")
            # 國文選擇題以這裡（Gemini 逐一選項＋查辭典）為準：Cloudflare 獨立解題常解錯國文（實測多題「另外算一次得到 C」
            # 其實正解沒錯），Gemini 同意出題者的答案、也沒有別的問題，就不因為 Cloudflare 的答案不同而重出
            if not bad and (out[i] or "").startswith("AI 另外算一次"):
                rec["zh_note"] += f"（{rec.get('by') or '驗算的 AI'} 解出別的答案，以{who}為準）"
                out[i] = None
            if bad and not out[i]:
                out[i] = bad
                logger.warning("第 %d 題國文複審不通過：%s（題目：%s）", i + 1, bad[:80], stem[:40])

    @staticmethod
    def _zh_dict_verified(node: dict) -> bool:
        """國文字音、改錯字題：查辭典能確認答案就回 True（題目 JSON 還沒存，用題幹的樣子判斷是哪一種）"""
        stem, ans = str(node.get("stem") or ""), node.get("answers") or []
        if not isinstance(ans, list) or not ans:
            return False
        try:
            if "錯字" in stem and len(ans) >= 2:
                why, note = moe_dict.check_correction(stem.split("錯字")[0], str(ans[0]).strip(), str(ans[1]).strip())
            elif len(ans) == 1 and re.search(r"「[^「」]+」", moe_dict.word_part(stem)):
                why, note = moe_dict.check_phonetic(stem, str(ans[0]))
            else:
                return False
        except Exception:
            return False
        # 要辭典確實查到（不是 unchecked，也不是要改正答案的）才算
        return not why and note.startswith("教育部")

    @staticmethod
    def _zh_sound_options(stem: str, opts) -> Optional[tuple]:
        """字音選擇題（每個選項兩、三個詞，各用「」標一個字，例如「(A)「蛻」變／「說」服」）：查簡編本讀音決定哪個選項符合。
        題幹問「讀音相同」→ 選項裡標的字讀音都一樣的是正解；問「讀音不同／都不相同」→ 讀音兩兩不同的是正解。
        不是這種題目、一字多音判斷不了、辭典連不上，回傳 None（交給 Gemini）。回傳 (正解字母集合, 說明)。"""
        if not opts or len(opts) < 4 or not re.search(r"讀音|字音|音讀", stem):
            return None
        want_same = bool(re.search(r"(讀音|字音|音讀)[^，。？]{0,4}相同", stem))
        want_diff = bool(re.search(r"(讀音|字音|音讀)[^，。？]{0,4}(不同|不相同|不一樣)", stem))
        if want_same == want_diff:
            return None
        picks, notes = set(), []
        try:
            for k, o in enumerate(opts):
                rs = moe_dict.marked_readings(str(o))
                if len(rs) < 2 or any(len(r) != 1 for r in rs):   # 不是「」標字的選項、或一字多音判斷不了
                    return None
                vals = [r[0] for r in rs]
                if (want_same and len(set(vals)) == 1) or (want_diff and len(set(vals)) == len(vals)):
                    picks.add("ABCDE"[k])
                notes.append(f"({'ABCDE'[k]}) " + "／".join(vals))
        except moe_dict.DictDown:
            return None
        return picks, "查教育部簡編本讀音：" + "；".join(notes)

    @staticmethod
    def _zh_word_options(stem: str, opts) -> Optional[tuple]:
        """字形選擇題（選項都是一個詞語或成語，例如「(A) 再接再「勵」」）：查辭典判斷每個選項的寫法對不對。
        題幹問「正確」→ 對的選項是正解；問「錯誤／錯別字」→ 寫錯的選項是正解。
        不是這種題目、或辭典連不上，回傳 None（交給 Gemini）。回傳 (正解字母集合, 說明)。"""
        if not opts or len(opts) < 4:
            return None
        want_bad = bool(re.search(r"錯誤|錯別字|錯字|不正確|有誤|用字不當", stem))
        if not want_bad and not re.search(r"正確|無誤|沒有錯", stem):
            return None
        words = []
        for o in opts:
            body = re.sub(r"^\s*[（(]?[A-EＡ-Ｅ][)）.．、]?\s*", "", str(o))
            w = "".join(moe_dict.HAN.findall(body))
            if not (2 <= len(w) <= 6) or re.search(r"[，。；！？／/]", body) or body.count("「") > 1:   # 句子或好幾個詞：不是單純的字形題
                return None
            words.append(w)
        try:
            ok = [moe_dict.is_word(w) for w in words]
        except moe_dict.DictDown:
            return None
        picks = {"ABCDE"[k] for k, good in enumerate(ok) if good != want_bad}
        bad_words = [w for w, good in zip(words, ok) if not good]
        return picks, ("查教育部辭典：" + ("、".join(f"「{w}」不是辭典裡的寫法" for w in bad_words) or "四個寫法辭典都有"))

    # 【System 2】針對弱點出題：同一份練習的題目之間不能重複、不能互相洩題。
    # 線上實測（等高線判讀 3 題）：三題都是「甲乙丙丁四個地點的等高線特徵」，前兩題正解一樣，
    # 還用「何者正確」把疏密、V 字全列進選項，等於寫出第三題（哪裡最平緩）的答案。驗算一題一題看，看不出來。
    # 請 Gemini 把這份練習已經存的題目和這一批一起看；Gemini 沒檢查到就記在題目上，不悄悄跳過
    OVERLAP_MARK = "和同一份練習的其他題重複或洩題"
    _OVERLAP_RULE = (
        "這些題目是同一份練習卷，學生會一起寫。請逐題檢查「這一批新題目」：\n"
        "(1) 和已經存的題目、或這一批前面的題目考的是同一個判讀重點，情境和問法幾乎一樣（只換人名、地名、說法）；\n"
        "(2) 它的題目或選項寫出了另一題的答案或判斷方法（例如這題的選項寫「等高線密集代表坡度陡峭」，另一題問哪裡坡度最陡）；\n"
        "(3) 題幹自己先寫出了答案（例如題幹寫「形成山脊」，再問那裡是什麼地形）。\n"
        "有就 overlap 寫 true，with 寫是哪一題（例如「已存第 2 題」「本批第 1 題」，第 (3) 種寫「題幹」），why 用一句話說明；"
        "兩題重疊時只標後面那一題（本批的題目排在已存的題目後面）。只挑真的有問題的，沒有就 overlap 寫 false、with 和 why 寫空字串。")

    def _overlap_check(self, req: ExamGenerateReq, q_type: str, items, context: Optional[str], out: list) -> None:
        saved = ([e for e in (getattr(self, "_earlier", None) or [])[:12] if e.stem_text]
                 + [e for e in (getattr(self, "_results_ref", None) or []) if e.stem_text])
        if len(items) + len(saved) < 2:
            return
        def saved_line(k, e):
            opts = "\n" + "\n".join(map(str, e.options_data)) if e.options_data else ""
            return f"已存第 {k} 題：{e.stem_text[:300]}{opts}\n答案：{self._answer_value(e)[:80]}"
        paper = f"一份針對「{self.prompt.focus}」的練習卷" if self.prompt.focus else f"一份{req.topic or ''}的段考卷"
        system = (f"你是台灣{req.grade or ''}{req.subject or ''}的資深命題老師，負責檢查{paper}。"
                  + self._OVERLAP_RULE
                  + ("\n同一個題組的小題本來就共用題材，不算情境重複；但還是不可以考同一件事、或一題寫出另一題的答案。" if context else ""))
        shown = [(i, stem, opts, self._shown_answer(q_type, opts, given)) for i, stem, opts, given in items]
        user = (("【這份練習已經存的題目】\n" + "\n\n".join(saved_line(k, e) for k, e in enumerate(saved, 1)) + "\n\n")
                if saved else "") + (f"【題組共用題材】\n{context}\n\n" if context else "") \
            + f"【這一批新題目】results 依序回傳 {len(items)} 筆：\n\n" + self._item_lines(shown, with_answer=True)
        schema = {"type": "object", "properties": {"results": {"type": "array", "items": {
            "type": "object", "properties": {"overlap": {"type": "boolean"}, "with": {"type": "string"}, "why": {"type": "string"}},
            "required": ["overlap", "with", "why"]}}}, "required": ["results"]}
        raw = self.ai.ask_only(self.LEAK_JUDGE, system, user, schema)
        try:
            res = json.loads(self._extract_json(raw or ""))["results"]
            if not isinstance(res, list) or len(res) != len(items):
                raise ValueError(f"回了 {len(res) if isinstance(res, list) else '?'} 筆，題目有 {len(items)} 題")
        except Exception as e:
            why = self.ai.last_ask_error or (str(e) if isinstance(e, ValueError) else "回傳格式不對")
            logger.warning("題目之間有沒有重複、互相洩題（%s）沒有檢查到：%s", self.LEAK_JUDGE, why)
            for i, *_ in items:
                self._vlog[self._cur_raws[i]]["overlap_note"] = f"Gemini 沒檢查到這題和其他題有沒有重複、互相洩題：{why}"
            return
        for (i, stem, opts, given), r in zip(items, res):
            r = r or {}
            flag = r.get("overlap")
            flag = flag.strip().lower() in ("true", "是", "yes", "1") if isinstance(flag, str) else flag is True
            if flag and not out[i]:
                who, why = str(r.get("with") or "").strip()[:20], str(r.get("why") or "").strip()[:60]
                out[i] = f"{self.OVERLAP_MARK}" + (f"（{who}）" if who else "") + (f"：{why}" if why else "")
                logger.warning("第 %d 題%s（題目：%s）", i + 1, out[i], stem[:40])

    @staticmethod
    def _shown_answer(q_type: str, opts, given) -> str:
        """出題者的答案寫成文字（選擇題寫出選項內容，判斷洩題要看答案說了什麼）"""
        if q_type in ("single", "multiple") and opts:
            text = "".join(map(str, given)) if isinstance(given, list) else str(given or "")
            picked = [str(opts[k]) for k in ("ABCDE".index(c) for c in
                      re.findall(r"[A-E]", unicodedata.normalize("NFKC", text).upper())) if k < len(opts)]
            if picked:
                return "；".join(picked)
        return "；".join(map(str, given)) if isinstance(given, list) else str(given or "")

    @staticmethod
    def _quote_in(quote: str, text: str) -> bool:
        """AI 引用的句子真的在題材（或題目）裡：照抄的、或七成以上的兩字詞都找得到（AI 偶爾會少抄幾個字、改標點）"""
        flat = lambda t: re.sub(r"[\W_]", "", t or "")
        q, t = flat(quote), flat(text)
        if len(q) < 4:
            return False
        if q in t:
            return True
        grams = {q[k:k + 2] for k in range(len(q) - 1)}
        return sum(g in t for g in grams) / len(grams) >= 0.7

    # 【System 2】針對弱點出題：每一題都要考勾選的那個觀念。
    # 實測（氣候圖判讀）：AI 出了一題「寒流的定義」，驗算只看答案對不對，照樣通過。請驗算的 AI 順便判斷，考別的觀念就換一題
    OFF_MARK = "這題考的不是"

    def _focus_rule(self) -> str:
        f = self.prompt.focus
        chart = (f"這份練習每題都附一張{charts.CHART_NAMES.get(self.prompt.chart, '圖')}，就是要學生讀圖："
                 "不看圖、只靠原理或常識就答得出來的題目（例如選項是「河水由高處流向低處」這種一定對的道理）也寫 false，"
                 "off_why 寫「不用讀圖就答得出來」。") if self.prompt.chart else ""
        return (f"\n這份練習只考「{f}」這一個觀念（學生最常錯的）。請逐題判斷：學生要用到「{f}」才答得出來嗎？"
                f"是就在 on_concept 寫 true；明顯考的是別的觀念（例如要考氣候圖判讀，卻問寒流的定義）就寫 false，"
                "並在 off_why 寫這題其實考什麼。" + chart + "拿不準就寫 true。") if f else ""

    def _off_concept(self, r: dict) -> Optional[str]:
        if not self.prompt.focus:
            return None
        on = r.get("on_concept")
        if isinstance(on, str):
            on = on.strip().lower() not in ("false", "否", "no", "0")
        if on is not False:
            return None
        why = str(r.get("off_why") or "").strip()[:40]
        return f"{self.OFF_MARK}「{self.prompt.focus}」" + (f"（考的是{why}）" if why else "")

    def _two_correct(self, r: dict, given, got: str, opts) -> Optional[str]:
        """驗算的 AI 覺得單選題不只一個選項對：回傳原因（存題時當不合格，重出還是一樣就不存）。
        出題者的答案在 AI 認為對的選項裡、而且還有別的選項也對才算；AI 解出別的答案、沒說原答案也對的，照原本「答案對不上」處理。"""
        n = len(opts or []) or 4
        def letters(t) -> set:
            t = "".join(map(str, t)) if isinstance(t, list) else str(t or "")
            if re.fullmatch(r"\s*(無|沒有|none|n/?a|null|nil|-)?\s*[。.]?\s*", t, re.I):
                return set()
            return {c for c in re.findall(r"[A-E]", unicodedata.normalize("NFKC", t).upper()) if "ABCDE".index(c) < n}
        mine = letters(given)
        if len(mine) != 1:
            return None
        said = letters(r.get("also_correct")) | (letters(got) if len(letters(got)) == 1 else set())
        others = said - mine
        if mine <= said and others:
            return f"{self.TWO_MARK}（{'、'.join(sorted(said))} 都可以算對），學生會有爭議"
        issue = str(r.get("issue") or "")
        if not self._no_issue(issue) and self._TWO_WORDS.search(issue):
            return f"{self.TWO_MARK}：{issue.strip()[:60]}"
        return None

    def _leak_reason(self, r: dict, q_type: str, opts, given, context: Optional[str]) -> Optional[str]:
        """驗算的 AI 判斷這題洩題：回傳原因（給老師看、也告訴重出的 AI 哪裡要改）。
        AI 說洩題，還要題材裡真的找得到答案的內容才算（_leak_backed）。"""
        leak = r.get("leak")
        if isinstance(leak, str):
            leak = leak.strip().lower() in ("true", "是", "yes", "1")
        if leak is not True:
            return None
        quote = str(r.get("leak_quote") or "").strip()
        if not self._leak_backed(q_type, opts, given, context or ""):
            logger.info("驗算的 AI 說洩題（%s），但題材裡找不到答案的內容，不算洩題", quote[:40])
            return None
        return f"{self.LEAK_MARK}（換句話說也算）" + (f"：「{quote[:40]}」" if quote else "")

    def _leak_backed(self, q_type: str, opts, given, context: str) -> bool:
        """答案的內容題材裡真的有：答案的兩字詞有一半以上出現在題材的同一句話裡。
        線上實測：Cloudflare 驗算時，把「題材只寫『某大型遠東貿易聯合組織，於大員建立據點』，問這是哪個組織」
        這種要用課本知識推論的好題目也判成洩題，整組小題都被擋掉。換句話說的洩題（「日本與歐洲」→「日本和歐洲」、
        「對漢人徵收人頭稅」→「向漢人收人頭稅」）答案的字詞大多還是在題材裡，照樣擋得到。
        答案只有一個字、判斷不了的，照 AI 的判斷。
        答案是一整句敘述（「何者正確」的選項）時，換句話說會把大部分字詞換掉：同一句話裡有 4 個以上、兩成以上的
        兩字詞對得上就算。線上實測：題材寫「受教士指導…多數已改信基督教」，答案「曾派遣傳教士向臺灣原住民傳播基督教」
        只對上兩成多，AI 判洩題卻被放行；答案是名稱（「新港文書」「荷蘭東印度公司」）的照舊要對上一半。"""
        opts = [str(o) for o in (opts or [])]
        strip = lambda o: re.sub(r"^\s*[\(（]?[A-Ea-e][\)）.、．]\s*", "", o)
        if q_type in ("single", "multiple") and opts:
            letters = set(re.findall(r"[A-E]", unicodedata.normalize("NFKC", "".join(map(str, given if isinstance(given, list) else [given]))).upper()))
            texts = [strip(o) for k, o in enumerate(opts) if k < 5 and "ABCDE"[k] in letters]
        else:
            texts = [str(x) for x in (given if isinstance(given, list) else [given]) if x]
        sentences = [re.sub(r"[\W_]", "", s) for s in re.split(r"[。！？!?；;\n]", context) if s.strip()]
        judged = False
        for t in texts:
            words = re.sub(r"[\W_]", "", self._FILLER.sub("", t))
            grams = {words[i:i + 2] for i in range(len(words) - 1)}
            if not grams:
                continue
            judged = True
            best = max((sum(g in s for g in grams) for s in sentences), default=0)
            if best / len(grams) >= 0.5 or (len(grams) >= 8 and best >= 4 and best / len(grams) >= 0.2):
                return True
        return not judged

    @staticmethod
    def _no_issue(t) -> bool:
        t = re.sub(r"[\s。.!！]", "", str(t or "")).lower()
        return len(t) < 2 or t in ("無", "沒有", "none", "na", "n/a", "ok", "沒問題", "無問題", "沒有問題", "無明顯問題", "正確", "null")

    def _ask_checker(self, system: str, user: str, item_props: Dict, required: List[str], n: int) -> Optional[list]:
        """叫另一個 AI 驗算；沒回應或筆數對不上就再試一次。還是不行：回 None，原因記在 self._check_fail
        （這批題目會標成「沒有驗算到」，老師畫面和健康檢查頁都看得到，不會悄悄跳過）。驗的 AI 記在 self._checked_by。"""
        schema = {"type": "object", "properties": {"results": {"type": "array", "items": {
            "type": "object", "properties": item_props, "required": required}}}, "required": ["results"]}
        self._check_fail, self._checked_by = None, None
        for attempt in (1, 2):
            raw = self.ai.solve(system, user, schema)
            try:
                res = json.loads(self._extract_json(raw or ""))["results"]
            except Exception:
                self._check_fail = self.ai.last_solve_error or "驗算的 AI 回傳格式不對"
                logger.warning("驗算／審題第 %d 次沒有回應或格式不對：%s", attempt, self._check_fail)
                continue
            if not isinstance(res, list) or len(res) != n:
                self._check_fail = f"驗算的 AI 回了 {len(res) if isinstance(res, list) else '?'} 筆，題目有 {n} 題"
                logger.warning("驗算／審題第 %d 次：%s", attempt, self._check_fail)
                continue
            self._check_fail, self._checked_by = None, self.ai.last_solver
            logger.info("驗算完成：%d 題由 %s 驗算", n, self._checked_by)
            return res
        logger.warning("這批 %d 題沒有驗算到（%s），先不擋，題目會標成「沒有驗算到」", n, self._check_fail)
        return None

    def _attach_check(self, exam: ExamEntity, raw: Optional[str]) -> None:
        """把這題的驗算結果寫進題目（content.ai_check），題庫的題目詳情看得到「誰驗的、結果、原因」"""
        rec = self._vlog.get(raw or "")
        check = {"status": rec["status"], "by": rec.get("by"), "made_by": rec.get("made_by"),
                 "how": rec.get("how"), "note": rec.get("note") or ""} if rec else \
                {"status": "unchecked", "note": "這題沒有經過 AI 驗算"}
        if rec and "leak_by" in rec:   # 題組小題：Gemini 有沒有判斷洩題（沒判斷到寫原因）
            check.update(leak_by=rec["leak_by"], leak_note=rec.get("leak_note") or "")
        if rec and "zh_by" in rec:   # 國文選擇題：Gemini 複審結果（沒審到寫原因）
            check.update(zh_by=rec["zh_by"], zh_note=rec.get("zh_note") or "")
        if rec and rec.get("overlap_note"):   # 針對弱點出題：Gemini 沒檢查到題目之間有沒有重複
            check["overlap_note"] = rec["overlap_note"]
        if rec and rec.get("program_check"):   # 程式畫的圖：程式依圖算過答案
            check["program"] = rec["program_check"]
        exam.content = {**(exam.content or {}), "ai_check": check}

    def verification_summary(self, req: ExamGenerateReq, results: List[ExamEntity], skipped: Optional[list] = None) -> dict:
        """這次存進題庫的題目，驗算的結果統計（給老師畫面、MCP 回傳、健康檢查頁）。
        skipped：沒存的題目；國文選擇題因為 Gemini 沒複審到而沒存的，也要算進「沒複審到」（健康檢查頁亮黃燈）。"""
        counts = {"ok": 0, "issue": 0, "unchecked": 0, "na": 0}
        by, made_by, reasons = set(), set(), []
        for e in results:
            c = (e.content or {}).get("ai_check") or {"status": "unchecked", "note": "這題沒有經過 AI 驗算"}
            counts[c["status"]] = counts.get(c["status"], 0) + 1
            by.add(c.get("by")) if c.get("by") else None
            made_by.add(c.get("made_by")) if c.get("made_by") else None
            note = (c.get("note") or "").rstrip("。")
            if c["status"] == "unchecked" and note and note not in reasons:
                reasons.append(note)
        checked = counts["ok"] + counts["issue"]
        # 題組小題的洩題第二意見（Gemini）：判斷了幾題、沒判斷到的原因
        leak_recs = [(e.content or {}).get("ai_check") or {} for e in results]
        leak_recs = [c for c in leak_recs if "leak_by" in c]
        leak_judged = sum(1 for c in leak_recs if c.get("leak_by"))
        leak_missed = [(c.get("leak_note") or "").replace("Gemini 沒有判斷到洩題：", "")
                       for c in leak_recs if not c.get("leak_by")]
        summary = {**counts, "total": len(results), "checked": checked, "checked_by": sorted(by),
                   "made_by": sorted(made_by), "unchecked_reasons": reasons[:3],
                   "leak_judged": leak_judged, "leak_unjudged": len(leak_missed),
                   "leak_unjudged_reason": next((m for m in leak_missed if m), "")}
        if counts["unchecked"]:
            summary["message"] = f"有 {counts['unchecked']} 題沒有驗算到（{'；'.join(reasons[:2]) or '原因不明'}），請老師自己看一下答案"
        elif checked:
            summary["message"] = f"{checked} 題都由 {'、'.join(sorted(by)) or 'AI'} 另外驗算過" + \
                                 (f"，其中 {counts['issue']} 題答案請老師確認" if counts["issue"] else "")
        else:
            summary["message"] = "這次的題目都不需要 AI 驗算"
        zh_recs = [c for c in (((e.content or {}).get("ai_check") or {}) for e in results) if "zh_by" in c]
        zh_missed = [c.get("zh_note") or "" for c in zh_recs if not c.get("zh_by")]
        zh_dropped = [sk.get("reason") or "" for sk in (skipped or [])
                      if (sk.get("reason") or "").startswith(self.ZH_DOWN_MARK)]
        summary["zh_reviewed"], summary["zh_unreviewed"] = len(zh_recs) - len(zh_missed), len(zh_missed) + len(zh_dropped)
        summary["zh_dropped"] = len(zh_dropped)
        overlap_missed = sum(1 for e in results if ((e.content or {}).get("ai_check") or {}).get("overlap_note"))
        summary["overlap_unchecked"] = overlap_missed
        if overlap_missed:
            summary["message"] += f"；有 {overlap_missed} 題 Gemini 沒檢查到和其他題有沒有重複、互相洩題"
        if leak_missed:
            summary["message"] += (f"；有 {len(leak_missed)} 題題組小題 Gemini 沒判斷到洩題"
                                   f"（{summary['leak_unjudged_reason'] or '原因不明'}），只用程式和驗算的 AI 檢查")
        elif leak_judged:
            summary["message"] += f"；題組 {leak_judged} 題另外由 Gemini 判斷過有沒有洩題"
        if zh_dropped:
            m = re.search(r"（(.*?)）", zh_dropped[0])
            if not results:
                summary["message"] = "沒有存任何題目"
            summary["message"] += (f"；有 {len(zh_dropped)} 題國文選擇題 Gemini 沒複審到（{m.group(1) if m else '原因不明'}），"
                                   "沒有存（請加 Gemini 金鑰或等額度恢復再出）")
        elif zh_missed:
            summary["message"] += f"；有 {len(zh_missed)} 題國文選擇題 Gemini 沒複審到（{zh_missed[0].replace('Gemini 沒有複審到：', '')}）"
        elif zh_recs:
            summary["message"] += f"；國文選擇題 {len(zh_recs)} 題另外由 Gemini 逐一選項複審過"
        logger.info("出題驗算結果：%s", summary["message"])
        LAST_CHECK.clear()
        LAST_CHECK.update({**summary, "subject": req.subject, "at": datetime.now().strftime("%Y-%m-%d %H:%M")})
        return summary

    def _record_checker(self, items, res) -> None:
        """這批題目是誰驗的；沒驗成就記下原因"""
        raws = [self._cur_raws[i] for i, *_ in items]
        if res is None:
            self._mark_unchecked(raws, self._check_fail or "驗算的 AI 沒有回應")
            return
        for raw in raws:
            if raw in self._vlog:
                self._vlog[raw]["by"] = self._checked_by

    @staticmethod
    def _item_lines(items, with_answer: bool = False) -> str:
        lines = []
        for k, (_, stem, opts, given) in enumerate(items, 1):
            t = f"第 {k} 題：{stem}" + ("\n" + "\n".join(opts) if opts else "")
            if with_answer:
                t += "\n出題者的答案：" + ("；".join(map(str, given)) if isinstance(given, list) else str(given))
            lines.append(t)
        return "\n\n".join(lines)

    def _verify_solve(self, req, q_type, items, context, out, leak: bool = False) -> None:
        subject = req.subject or ""
        how = {"single": "回答正確選項的字母（A/B/C/D）",
               "multiple": "回答所有正確選項的字母，用逗號分隔（例如 A,C）",
               "fill": "依序回答每個 ___ 的答案，多個答案用「；」分隔",
               "calculation": "回答最終答案（含單位）",
               "short": "寫出完整、正確的英文句子（照題目要求改寫或改正，其他部分不要改動）"}[q_type]
        two = q_type == "single"
        # 【數學】12/17 實測：正確答案不在選項裡時，驗算的 AI 只能回答字母，就跟著選了出題者的錯答案 → 允許回答「無」
        none_ok = two and math_check.is_math(subject)
        system = (f"你是台灣{req.grade or ''}{subject}的老師，負責驗算和審查考卷。請只根據題目本身，獨立、仔細地解出每一題，"
                  f"先在 work 寫出簡短的過程，再在 answer {how}。題目沒有附答案，不要猜出題者的意思。" + self._REVIEW_RULE
                  + (self._NONE_RULE if none_ok else "")
                  + (self._SCI_RULE if is_science(subject) else "")
                  + (self._TWO_RULE if two else "") + (self._LEAK_RULE if leak else "") + self._focus_rule()
                  + self._subject_check(req, context))
        user = ((f"【題組共用題材】\n{context}\n\n" if context else "")
                + f"請解出並審查以下 {len(items)} 道題目，results 陣列依題號順序回傳 {len(items)} 筆：\n\n" + self._item_lines(items))
        system, user = self._with_refs(req, items, context, system, user)
        props = {"work": {"type": "string"}, "answer": {"type": "string"}, "issue": {"type": "string"},
                 **({"also_correct": {"type": "string"}} if two else {}), **(self._LEAK_PROPS if leak else {}),
                 **(self._FOCUS_PROPS if self.prompt.focus else {})}
        need = (["work", "answer", "issue"] + (["also_correct"] if two else []) + (["leak"] if leak else [])
                + (["on_concept"] if self.prompt.focus else []))
        res = self._ask_checker(system, user, props, need, len(items))
        self._record_checker(items, res)
        if res is None:
            return
        for (i, stem, opts, given), r in zip(items, res):
            r = r or {}
            got = str(r.get("answer") or "").strip()
            leaked = self._leak_reason(r, q_type, opts, given, context) if leak else None
            both = self._two_correct(r, given, got, opts) if two else None
            off = self._off_concept(r)
            if leaked:   # 洩題最優先：這題一定要換掉
                out[i] = leaked
            elif both:   # 兩個選項都對：不能存，換一題
                out[i] = both
            elif off:    # 針對弱點出題卻考別的觀念：換一題
                out[i] = off
            elif none_ok and self._NONE_ANSWER.search(got) and not re.search(r"[A-D]", unicodedata.normalize("NFKC", got).upper()):
                out[i] = f"AI 另外算一次得到 {str(r.get('work') or '')[-40:]}，四個選項都不對"
            elif got and not self._same_answer(q_type, given, got):
                shown = "；".join(map(str, given)) if isinstance(given, list) else str(given)
                out[i] = f"AI 另外算一次得到 {got[:40]}，和題目給的答案 {shown[:40]} 不一樣"
            elif not self._no_issue(r.get("issue")):
                out[i] = f"AI 檢查覺得：{str(r.get('issue')).strip()[:80]}"
            if out[i]:
                logger.warning("第 %d 題%s（題目：%s）", i + 1, out[i], stem[:40])

    def _verify_judge(self, req, q_type, items, context, out, leak: bool = False) -> None:
        subject = req.subject or ""
        system = (f"你是台灣{req.grade or ''}{subject}的資深老師，負責審查同事出的考卷。每題都附上出題者的答案。"
                  "請判斷：(1) 出題者的答案是否正確——這類題目的正確答案可能不只一種寫法，只要是可以接受的正確答案就算對，"
                  "不要因為和你想的寫法不同就判錯；(2) 題目本身有沒有問題。"
                  "答案錯誤或題目有問題時 ok 填 false，並在 issue 寫出原因；兩者都沒問題 ok 填 true、issue 寫空字串。"
                  + self._REVIEW_RULE + (self._SCI_RULE if is_science(subject) else "") + (self._LEAK_RULE if leak else "") + self._focus_rule()
                  + self._subject_check(req, context))
        user = ((f"【題組共用題材】\n{context}\n\n" if context else "")
                + f"請審查以下 {len(items)} 道題目，results 陣列依題號順序回傳 {len(items)} 筆：\n\n"
                + self._item_lines(items, with_answer=True))
        system, user = self._with_refs(req, items, context, system, user)
        res = self._ask_checker(system, user, {"ok": {"type": "boolean"}, "issue": {"type": "string"},
                                               **(self._LEAK_PROPS if leak else {}),
                                               **(self._FOCUS_PROPS if self.prompt.focus else {})},
                                ["ok", "issue"] + (["leak"] if leak else []) + (["on_concept"] if self.prompt.focus else []),
                                len(items))
        self._record_checker(items, res)
        if res is None:
            return
        for (i, stem, opts, given), r in zip(items, res):
            r = r or {}
            ok = r.get("ok")
            if isinstance(ok, str):
                ok = ok.strip().lower() not in ("false", "否", "no", "0")
            issue = r.get("issue")
            leaked = self._leak_reason(r, q_type, opts, given, context) if leak else None
            off = self._off_concept(r)
            if leaked or off:
                out[i] = leaked or off
                logger.warning("第 %d 題%s（題目：%s）", i + 1, out[i], stem[:40])
            elif ok is False or (ok is not True and not self._no_issue(issue)):
                out[i] = f"AI 檢查覺得：{str(issue or '答案不正確').strip()[:80]}"
                logger.warning("第 %d 題%s", i + 1, out[i])

    @staticmethod
    def _norm_answer(t: str) -> str:
        t = unicodedata.normalize("NFKC", str(t)).replace("−", "-").replace("－", "-").replace("×", "*")
        t = re.sub(r"\s+", "", t).strip("。.，,")
        t = re.sub(r"(?<=\d),(?=\d{3}(?!\d))", "", t)   # 千分位逗號：1,200 → 1200
        return re.sub(r"^[^=]{1,12}=", "", t)   # 「a₄＝15」「x=3」只比等號後面的答案

    @staticmethod
    def _numbers(t: str) -> List[Fraction]:
        out = []
        for m in re.findall(r"-?\d+(?:\.\d+)?(?:/\d+(?:\.\d+)?)?", t):
            try:
                out.append(Fraction(m))
            except (ValueError, ZeroDivisionError):
                pass
        return out

    @staticmethod
    def _norm_sentence(t: str) -> str:
        t = unicodedata.normalize("NFKC", str(t)).lower().replace("’", "'")
        for a, b in (("isn't", "is not"), ("aren't", "are not"), ("don't", "do not"), ("doesn't", "does not"),
                     ("didn't", "did not"), ("can't", "cannot"), ("can not", "cannot"), ("won't", "will not"),
                     ("wasn't", "was not"), ("weren't", "were not"), ("i'm", "i am"), ("it's", "it is"),
                     ("he's", "he is"), ("she's", "she is"), ("they're", "they are"), ("we're", "we are"),
                     ("you're", "you are"), ("there're", "there are"), ("there's", "there is")):
            t = t.replace(a, b)
        return " ".join(re.findall(r"[a-z0-9']+", t))

    def _same_answer(self, q_type: str, given, got: str) -> bool:
        if q_type == "short":   # 英文句子：縮寫展開、大小寫和標點不計
            return self._norm_sentence(given) == self._norm_sentence(got)
        if q_type == "multiple":
            a = set(re.findall(r"[A-E]", unicodedata.normalize("NFKC", "".join(map(str, given)) if isinstance(given, list) else str(given)).upper()))
            b = set(re.findall(r"[A-E]", unicodedata.normalize("NFKC", got).upper()))
            return not (a and b) or a == b
        if q_type == "single":
            a = re.search(r"[A-D]", unicodedata.normalize("NFKC", str(given)).upper())
            b = re.search(r"[A-D]", unicodedata.normalize("NFKC", got).upper())
            return not (a and b) or a.group() == b.group()
        if q_type == "fill":
            mine = [self._norm_answer(x) for x in (given if isinstance(given, list) else [given])]
            theirs = [self._norm_answer(x) for x in re.split(r"[；;]", got) if x.strip()]
            if len(theirs) != len(mine):
                return len(theirs) == 0   # 數量對不上又解不出來，就不擋
            return all(self._same_value(a, b) for a, b in zip(mine, theirs))
        return self._same_value(self._norm_answer(given), self._norm_answer(got))

    # 答案後面接著寫過程或驗算（「x=8，驗算結果左右兩邊皆為33，故正確」）：只比前面的答案，不然驗算的數字會被當成答案
    _EXPLAIN = re.compile(r"[，,；;。:：（(]\s*(?=驗算|檢驗|檢查|代入|因為|因此|所以|故|解[:：析]|理由|說明|過程|計算|算式)")

    def _same_value(self, a: str, b: str) -> bool:
        a, b = self._EXPLAIN.split(a)[0], self._EXPLAIN.split(b)[0]
        if a == b:
            return True
        na, nb = self._numbers(a), self._numbers(b)
        if na and nb:
            return sorted(na) == sorted(nb)   # 數字都一樣就算對（單位、寫法不同不算錯）
        return a in b or b in a               # 沒有數字：一邊包含另一邊就算對，寧可放過也不要誤殺

    NO_ANSWER = "AI 沒有寫正確答案（沒有答案就沒辦法驗算，也查不了洩題）"

    @staticmethod
    def _raw_has_answer(q, q_type: str) -> bool:
        """AI 回傳的一題（還沒存）有沒有附答案"""
        if not isinstance(q, dict):
            return False
        if q_type in ("single", "multiple"):
            given = q.get("answer") if q_type == "single" else (q.get("answers") or q.get("answer"))
            text = "".join(map(str, given)) if isinstance(given, list) else str(given or "")
            return bool(re.search(r"[A-E]", unicodedata.normalize("NFKC", text).upper()))
        if q_type == "fill":
            return any(str(a).strip() for a in (q.get("answers") or []))
        if q_type == "short":
            return bool(str(q.get("model_answer") or "").strip())
        return bool(str(q.get("answer") or "").strip())

    def _bad_format(self, exam: ExamEntity, q_type: str) -> Optional[str]:
        """各題型的格式檢查（能用程式判斷的錯誤），不合格回傳原因。"""
        if not (exam.stem_text or "").strip():
            # 實測（12/17 付費 AI 國文小考）：重出時 AI 只回了一個「B」（把出題指令當題目作答），解析不出題目，
            # 卻存成一題沒有題幹、沒有答案的無效題。解析不出題目就重出，不可以存
            return "AI 回的不是題目（解析不出題幹），重出"
        if (q_type in ("single", "multiple") and exam.options_data
                and not re.search(r"[A-E]", unicodedata.normalize("NFKC", exam.answer_text or "").upper())):
            return self.NO_ANSWER
        if getattr(self, "_zh", False):
            # 國文：簡體字在字音字形題裡就是錯字（「闭」當成「閉」），驗算的 AI 也不一定看得出來
            answers = exam.answers_data if isinstance(exam.answers_data, list) else []
            odd = non_big5(" ".join([exam.stem_text or "", *map(str, exam.options_data or []), exam.answer_text or "",
                                     *map(str, answers), exam.explanation_text or ""]))
            if odd:
                return self._simplified(odd)
        if q_type == "fill":
            # 國文國字注音、注釋：照課次卷的寫法、答案和出版社試卷一樣（zh_words）
            return (zh_words.bad_item(exam.stem_text or "", exam.answers_data, self._sub_type(exam),
                                      getattr(self.prompt, "word_bank", None))
                    or self._bad_fill(exam))
        if q_type == "short":
            return self._bad_short(exam)
        if q_type == "single":
            return self._bad_single(exam)
        return None

    @staticmethod
    def _simplified(chars: List[str]) -> str:
        return f"用了簡體字或臺灣課本不用的字（{''.join(chars[:6])}），國文題目要全部用正體字"

    @staticmethod
    def _bad_single(exam: ExamEntity) -> Optional[str]:
        """選擇題：英文選項只差一個字母（usually／usualy）幾乎一定是拼錯字當干擾選項；選項也不能重複。"""
        if exam.options_data is not None and len(exam.options_data) != 4:
            return f"選擇題要剛好 4 個選項（A～D），這題有 {len(exam.options_data)} 個"
        opts = [re.sub(r"^\s*[\(（]?[A-Da-d][\)）.、．]\s*", "", str(o)).strip().lower() for o in (exam.options_data or [])]
        if len(set(opts)) < len(opts):
            return "選項有重複"
        def one_edit(a: str, b: str) -> bool:
            if a == b or abs(len(a) - len(b)) > 1:
                return False
            if len(a) == len(b):
                if a[:-1] == b[:-1] and {a[-1], b[-1]} <= set("sdr"):   # liked／likes 是同一個字的變化
                    return False
                diff = [k for k, (x, y) in enumerate(zip(a, b)) if x != y]
                if len(diff) == 2 and diff[1] == diff[0] + 1 and a[diff[0]] == b[diff[1]] and a[diff[1]] == b[diff[0]]:
                    return True   # 相鄰兩個字母對調（visit／visti）
                return len(diff) == 1
            if len(a) > len(b):
                a, b = b, a
            if b == a + "s" or b == a + "d":   # clean／cleans、like／liked 是動詞變化，不是拼錯
                return False
            return any(b[:i] + b[i + 1:] == a for i in range(len(b)))
        words = [o for o in opts if re.fullmatch(r"[a-z]{4,}", o)]
        for i in range(len(words)):
            for j in range(i + 1, len(words)):
                if one_edit(words[i], words[j]):
                    return f"選項 {words[i]}／{words[j]} 只差一個字母，像是拼錯字當干擾選項"
        return None

    @staticmethod
    def _bad_short(exam: ExamEntity) -> Optional[str]:
        """簡答題的格式檢查。目前檢查英文【句子重組】：答案用的字要和題目給的字完全一樣（實測 AI 會多用題目沒給的字）。"""
        stem = exam.stem_text or ""
        if "句子重組" not in stem or "/" not in stem:
            return None
        given_part = re.sub(r"^.*?】", "", stem)
        given_part = re.sub(r"[（(][^）)]*[）)]", "", given_part)   # 去掉括號裡的中文提示
        words = lambda t: sorted(w for w in re.findall(r"[A-Za-z']+", t.lower()))
        given, ans = words(given_part.replace("/", " ")), words(exam.answer_text or "")
        if given and ans and given != ans:
            return "句子重組的答案用了題目沒給的字，或少用了題目給的字"
        return None

    @staticmethod
    def _dict_note(exam: ExamEntity, note: str) -> None:
        """查辭典的結果記在 content.dict_check（題庫點開看得到）；萌典連不上標 unchecked，不悄悄跳過"""
        if isinstance(exam.content, dict) and note:
            unchecked = note.startswith("unchecked：")
            exam.content["dict_check"] = {"status": "unchecked" if unchecked else "ok",
                                          "note": note.removeprefix("unchecked："), "by": "教育部辭典（簡編本優先，沒收再查重編本）"}

    @staticmethod
    def _bad_fill(exam: ExamEntity) -> Optional[str]:
        """填充題的格式檢查（參考國中段考卷：條件寫齊、只挖答案）。不合格就回傳原因，合格回傳 None。"""
        stem = exam.stem_text or ""
        sub = (exam.content or {}).get("_sub_type")
        if sub == "zh_correction":
            # 實測：AI 把答案填進「錯字：厲 應改為：___」，只剩一個空格。程式改回標準格式（兩格都空著），不浪費一次重出
            m = re.search(r"錯字[：:]\s*([^\s_＿]{1,2})\s*[，,、]?\s*(應?改為)", stem)
            if m:
                stem = exam.stem_text = stem[:m.start(1)] + "___ " + stem[m.end(1):].lstrip()
            m = re.search(r"(應?改為)[：:]\s*([^\s_＿]{1,2})\s*$", stem)
            if m:
                stem = exam.stem_text = stem[:m.start(2)] + "___"
        blanks = re.findall(r"_{2,}|＿{2,}", stem)
        if not blanks:
            return "填充題沒有填空"
        # 國文題型不可以混：改錯字＝句子裡「已經有錯字」讓學生訂正（句子本身不挖空）；
        # 字音字形、注釋＝填充（挖空讓學生寫），題幹不可以出現「錯字」要學生找錯
        if sub == "zh_correction" and re.search(r"_{2,}|＿{2,}", stem.split("錯字")[0]):
            return "改錯字題的句子裡挖了空格（那是填充題）；句子要完整寫出、裡面放一個錯字"
        if len(blanks) > 3:
            return f"填充題有 {len(blanks)} 個填空（最多 3 個）"
        answers = exam.answers_data if isinstance(exam.answers_data, list) else None
        if answers is not None and len(answers) != len(blanks):
            return f"填空有 {len(blanks)} 個，答案卻有 {len(answers)} 個"
        if sub == "zh_correction":
            if "改為" not in stem or len(blanks) != 2:
                return "改錯字題格式要是「句子」錯字：___ 應改為：___（兩個空格）"
        elif sub in ("zh_phonetic", "zh_annotation") and re.search(r"錯字|改為|訂正", stem):
            return "字音字形／注釋是填充題，不可以寫成找錯字訂正（那是改錯字題）"
        # 國文改錯字：錯字要真的在句子裡、和正確字形近或音近，訂正後是教育部辭典的詞（查辭典，不花 AI 額度）
        if sub == "zh_correction" and answers and len(answers) >= 2:
            wrong, right = str(answers[0]).strip(), str(answers[1]).strip()
            if not wrong or wrong == right:
                return "改錯字題的錯字和正確字一樣（句子裡沒有錯字）"
            sentence = stem.split("錯字")[0]
            if wrong not in sentence:
                return "改錯字題的錯字沒有出現在句子裡"
            why, note = moe_dict.check_correction(sentence, wrong, right)
            if why:
                return why
            ExamService._dict_note(exam, note)
        # 國文字音字形：注音和國字要對得上教育部辭典
        # 讀音和辭典不一樣：照辭典改正（國字寫注音改答案；注音寫國字改題幹裡的注音），改了什麼記在 dict_check
        if sub == "zh_phonetic" and answers:
            clean = moe_dict.word_part(stem) + "：___"   # 拿掉 AI 抄進題幹的作答說明和題號（大題標題已經有說明）
            if clean != stem and "「" in clean:
                exam.stem_text = stem = clean
            why, note = moe_dict.check_phonetic(stem, str(answers[0]))
            if why:
                return why
            if note.startswith("fix:"):
                _, fixed, note = note.split(":", 2)
                m = re.search(r"「([^「」]+)」", stem)
                if m and moe_dict.BOPO.fullmatch(m.group(1).strip()):   # 注音寫國字：題幹的注音寫錯
                    exam.stem_text = stem[:m.start(1)] + fixed + stem[m.end(1):]
                else:                                                  # 國字寫注音：答案寫錯
                    exam.answers_data = [fixed] + list(answers[1:])
                note = "已改正：" + note
            ExamService._dict_note(exam, note)
        # 英文字首填空：___ 前面要緊接字首字母，而且要和答案的第一個字母一樣
        if (exam.content or {}).get("_sub_type") == "en_initial":
            m0 = re.search(r"([A-Za-z])(?:_{2,}|＿{2,})", stem)
            if not m0:
                return "字首填空沒有給字首"
            if answers and str(answers[0])[:1].lower() != m0.group(1).lower():
                return "字首和答案的第一個字母不一樣"
        # 「若 ___ ……，則 ___」：「則／求」前面就有填空，代表已知條件被挖掉了
        m = re.search(r"[則求]", stem)
        if m and re.search(r"_{2,}|＿{2,}", stem[:m.start()]) and \
                (exam.content or {}).get("_sub_type") not in ("zh_phonetic", "zh_annotation", "zh_correction", "en_initial"):
            return "填充題把已知條件挖空了"
        return None

    @staticmethod
    def _answer_value(exam: ExamEntity) -> str:
        """正確答案的內容（選擇題是答案那個選項的文字，不是字母），比較兩題是不是問同一件事用"""
        if exam.answers_data:
            v = "、".join(str(x) for x in exam.answers_data)
        elif exam.options_data and exam.answer_text:
            m = re.search(r"[A-D]", exam.answer_text.upper())
            i = "ABCD".index(m.group(0)) if m else -1
            v = str(exam.options_data[i]) if 0 <= i < len(exam.options_data) else ""
            v = re.sub(r"^\s*[\(（]?[A-Da-d][\)）.、．]\s*", "", v)
        else:
            v = exam.answer_text or ""
        return re.sub(r"[\s。．.]", "", v)

    @staticmethod
    def _sub_type(exam: ExamEntity) -> Optional[str]:
        """這題的子題型（zh_phonetic、zh_annotation…），存題時記在 content._sub_type"""
        return exam.content.get("_sub_type") if isinstance(exam.content, dict) else None

    @staticmethod
    def _figure_id(exam: ExamEntity) -> Optional[str]:
        c = exam.content if isinstance(exam.content, dict) else {}
        return (c.get("figure") or {}).get("id")

    EARLIER = "題庫"

    def _dup(self, exam: ExamEntity, results: List[ExamEntity]):
        """重複題：和這次的題目比（回第幾題）；針對弱點出題時也和題庫裡以前出過的同觀念題目比（回 EARLIER）"""
        k = self._duplicate_of(exam, results)
        if k:
            return k
        earlier = getattr(self, "_earlier", None) or []
        return self.EARLIER if earlier and self._duplicate_of(exam, earlier) else None

    def _dup_why(self, dup) -> str:
        return "和題庫裡以前出過的同觀念題目重複" if dup == self.EARLIER else f"和第 {dup or '前面'} 題重複"

    @staticmethod
    def _same_options(a: ExamEntity, b: ExamEntity) -> int:
        """兩題有幾個選項幾乎一樣（只比 5 字以上的選項：「甲地」「12」這種短選項很多題都一樣，不算）。
        線上實測：兩題「何者正確」的選項「丙地等高線密集，代表坡度陡峭」「丁地等高線稀疏，代表坡度較陡」
        只差「較」字，題幹也只換了開頭，問的是同一件事"""
        def norm(o):
            return re.sub(r"[\W_]", "", re.sub(r"^\s*[\(（]?[A-Da-d][\)）.、．]\s*", "", str(o)))
        xs = [norm(o) for o in (a.options_data or [])]
        ys = [norm(o) for o in (b.options_data or [])]
        xs, ys = [x for x in xs if len(x) >= 5], [y for y in ys if len(y) >= 5]
        used, n = set(), 0
        for x in xs:
            for j, y in enumerate(ys):
                if j not in used and SequenceMatcher(None, x, y).ratio() >= 0.75:
                    used.add(j); n += 1
                    break
        return n

    @classmethod
    def _duplicate_of(cls, exam: ExamEntity, results: List[ExamEntity]) -> Optional[int]:
        fig = cls._figure_id(exam)
        sub = cls._sub_type(exam)
        for k, prev in enumerate(results):
            if not (exam.stem_text and prev.stem_text):
                continue
            if sub in zh_words.WORD_TYPES or cls._sub_type(prev) in zh_words.WORD_TYPES:
                # 國字注音和注釋可以考同一個詞（課次卷「「闔」上眼睛」兩種都考）；同一種裡考同一個字（詞）才算重複
                if sub == cls._sub_type(prev):
                    mine = zh_words.key(exam.stem_text, exam.answers_data, sub)
                    if mine and mine == zh_words.key(prev.stem_text, prev.answers_data, sub):
                        return k + 1
                    if similar_stem(exam.stem_text, prev.stem_text):
                        return k + 1
                continue
            if fig and fig == cls._figure_id(prev):
                # 同一張圖的題目：開頭常常都在描述同一張圖、數字也都是圖上的（6、8），
                # 只比「問什麼」——拿掉兩題共同的開頭，剩下的問法一樣才算重複
                a, b = exam.stem_text.strip(), prev.stem_text.strip()
                n = 0
                while n < min(len(a), len(b)) and a[n] == b[n]:
                    n += 1
                ra, rb = a[n:], b[n:]
                if not ra or not rb or (len(ra) >= 4 and len(rb) >= 4 and similar_stem(ra, rb)):
                    return k + 1
                va, vb = cls._answer_value(exam), cls._answer_value(prev)
                if va and va == vb:   # 同一張圖、正確答案也一樣（「AB 多長」和「斜邊多長」都是 10）：換句話問同一題
                    return k + 1
                continue
            if similar_stem(exam.stem_text, prev.stem_text):
                return k + 1
            # 比「選項內容是什麼」：三個選項幾乎一樣，或兩個一樣、題幹又有一半一樣，就是同一題換說法
            same = cls._same_options(exam, prev)
            if same >= 3 or (same >= 2 and SequenceMatcher(None, exam.stem_text, prev.stem_text).ratio() >= 0.5):
                return k + 1
            # 正確答案的文字一樣、題幹又有一半以上一樣：換句話問同一題
            # （實測：「荷蘭東印度公司最初試圖占領哪個島嶼」和「…曾占領哪個島嶼，但被沈有容勸退」都答澎湖）。
            # 數字答案不算（數學常常好幾題答案剛好都是 4）
            # 針對弱點出題實測：「丙地等高線密集，代表坡度陡峭」和「丙地等高線較密集，代表坡度較陡峭」只差一個字，
            # 題幹相似度 0.71，原本要答案一字不差才算，沒擋到 → 答案文字九成相同也算一樣
            va, vb = cls._answer_value(exam), cls._answer_value(prev)
            if (len(va) >= 2 and re.search(r"[\u3400-\u9fff]", va) and cls._same_answer_text(va, vb)
                    and SequenceMatcher(None, exam.stem_text, prev.stem_text).ratio() >= 0.55):
                return k + 1
        return None

    @staticmethod
    def _same_answer_text(a: str, b: str) -> bool:
        """正確答案的文字一樣，或 6 字以上、九成相同（只差「較」「的」這種字）"""
        fa, fb = re.sub(r"[\W_]", "", a or ""), re.sub(r"[\W_]", "", b or "")
        if not fa or not fb:
            return False
        return fa == fb or (min(len(fa), len(fb)) >= 6 and SequenceMatcher(None, fa, fb).ratio() >= 0.9)

    @staticmethod
    def _quotes(text: str) -> List[str]:
        return [q for q in re.findall(r"「([^」]{3,})」", text or "")]

    @classmethod
    def _overlap_of(cls, exam: ExamEntity, results: List[ExamEntity]) -> Optional[int]:
        """選擇題題幹不同、但四個選項拿的是同一批課文句子（例如兩題都用「習、三人行、慍、恕」當選項，
        只差一題問正確、一題問錯誤）：算「內容太像」。回傳像哪一題（第幾題），不像回傳 None。"""
        mine = [cls._quotes(o) for o in (exam.options_data or [])]
        if len([q for q in mine if q]) < 3:
            return None
        def share(xs, ys):
            return any(x in y or y in x for x in xs for y in ys)
        for k, prev in enumerate(results):
            theirs = [cls._quotes(o) for o in (prev.options_data or [])]
            used, hits = set(), 0
            for qs in mine:
                for j, ts in enumerate(theirs):
                    if j not in used and qs and ts and share(qs, ts):
                        used.add(j); hits += 1
                        break
            if hits >= 3:
                return k + 1
        return None

    def _do_generate(
        self,
        req: ExamGenerateReq,
        results: List[ExamEntity],
        callback: Callable[[int, int], None],
        db: Session,
        skipped: Optional[List[dict]] = None,
    ):
        skipped = skipped if skipped is not None else []
        # 讀圖出題：教材裡的圖（看圖步驟寫好的文字說明）放進提示詞，schema 多一個 figure（圖的編號）。
        # 出題本身不送圖片，所以 Cloudflare、Gemini 照原本的順序輪流用
        self._figs = {f.id: f for f in (req.figures or [])[:15]}
        self.prompt.figures = [{"id": f.id, "page": f.page, "kind": f.kind, "description": f.description}
                               for f in self._figs.values()]
        # 社會科驗算對照課本用完整教材挑段落（濃縮成 8000 字時，課本「1727 年設澎湖廳」這句被刪掉了）
        self._ref_doc = req.documentContext or ""
        req = self._prepare_context(req)
        self.prompt.focus = (req.focusConcept or "").strip()[:30]   # 針對弱點出題：每題都只考這個觀念
        self.prompt.chart = concept_parts.chart_kind(self.prompt.focus)   # 氣候圖、等高線：AI 出資料、程式畫圖
        self._results_ref = results   # 這次已經存的題目（針對弱點出題時，新題目要和它們比有沒有重複、互相洩題）
        self._earlier = self._earlier_on_focus(req, db) if self.prompt.focus else []
        # 自然科看圖題（程式出資料、畫圖、算答案）：這個單元可以出哪幾種（顯微鏡視野、酵素活性曲線），
        # 選擇題大題裡每 4 題約 1 題。構造圖用課本原圖（讀圖出題，self.prompt.figures），不在這裡
        self._sci_pool = (sci_figures.for_topic(req.topic or "")
                          if is_science(req.subject) and not self.prompt.focus else [])
        random.shuffle(self._sci_pool)
        self._sci_next = 0
        self._plan_syllabus(req)
        self._plan_zh(req)
        self.prompt.style_examples = [e for e in (req.styleExamples or []) if e and e.strip()][:8]
        self.prompt.word_bank = list(req.wordBank or [])   # 國文：出版社試卷的國字注音、注釋
        self.prompt.zh_turn = 0
        self.prompt.outside_texts = list(req.outsideTexts or [])   # 國文閱讀題組可以用的課外文章
        self._book =(req.documentContext or "") if req.textbook else ""   # 課本內容：國文題組不可以拿課文當題材
        self._zh = syl.subject_key(req.subject or "") == "國文"   # 國文題目有簡體字就重出
        if req.sections and any(self._section_count(s) > 0 for s in req.sections):
            return self._do_generate_sections(req, results, callback, db, skipped)
        types = self._resolve_types(req)
        total = min(sum(e.count for e in types), MAX_QUESTIONS)
        batch_id = uuid.uuid4()
        global_idx = 0

        for type_entry in types:
            remaining = type_entry.count
            if remaining <= 0:
                continue
            q_type = type_entry.type or "single"
            batch_start = 1

            while remaining > 0:
                if global_idx >= MAX_QUESTIONS:
                    return
                batch_count = min(remaining, min(self.ai.batch_size, MAX_QUESTIONS - global_idx))

                batch_responses = self._batch_with_retry(req, q_type, batch_start, batch_count, global_idx + 1,
                                                         avoid_stems=[r.stem_text for r in results if r.stem_text])

                for ai_response in batch_responses:
                    global_idx += 1
                    if self._is_mock(ai_response):
                        logger.warning("第 %d 題為 mock，略過", global_idx)
                        callback(global_idx, total)
                        continue

                    validation = self.validator.run_pipeline(ai_response, q_type)
                    exam = self._build_exam(req, ai_response, validation, q_type, type_entry.points, global_idx, total, batch_id)
                    dup = self._dup(exam, results) or ("範例" if self._copied_example(exam) else None)
                    if dup:
                        # 重出一題換掉；還是重複就不存，告訴老師少了幾題
                        logger.warning("第 %d 題%s，重出一次", global_idx, self._dup_why(dup))
                        again = self._fallback_single(req, q_type, batch_start, 1, global_idx)[0]
                        if not self._is_mock(again):
                            exam = self._build_exam(req, again, self.validator.run_pipeline(again, q_type),
                                                    q_type, type_entry.points, global_idx, total, batch_id)
                            dup = self._dup(exam, results) or ("範例" if self._copied_example(exam) else None)
                        if dup or self._is_mock(again):
                            why = "和出版社的範例題太像（只能參考風格）" if dup == "範例" else self._dup_why(dup)
                            skipped.append({"order": global_idx, "stem": exam.stem_text, "reason": f"{why}，重出一次還是一樣，沒有存"})
                            callback(global_idx, total)
                            continue
                    db.add(exam)
                    db.commit()
                    db.refresh(exam)
                    results.append(exam)
                    callback(global_idx, total)
                    logger.info("已儲存第 %d/%d 題（%s）", global_idx, total, q_type)
                    if global_idx >= MAX_QUESTIONS:
                        return

                remaining -= batch_count
                batch_start += batch_count

    def _batch_with_retry(self, req: ExamGenerateReq, q_type: str, *args, **kwargs) -> List[str]:
        return self._balance(q_type, self._inject_charts(self._batch_with_retry_raw(req, q_type, *args, **kwargs)))

    def _balance(self, q_type: str, raws: List[str]) -> List[str]:
        """單選題：正確選項換到目前最少當答案的位置（A～D 平均），解析裡的選項字母一起換。要在驗算之前做。"""
        if q_type != "single":
            return raws
        return [r if (not r or self._is_mock(r)) else self._balancer.balance_raw(r, self._extract_json) for r in raws]

    def _batch_with_retry_raw(
        self, req: ExamGenerateReq, q_type: str, batch_start: int, count: int, global_start: int,
        sub_type: Optional[str] = None, avoid_stems: Optional[List[str]] = None,
    ) -> List[str]:
        system_prompt = self.prompt.build_system_prompt(req.subject or "", req.grade or "", q_type)
        batch_schema = self.prompt.get_batch_schema(q_type)

        for attempt in range(MAX_RETRIES + 1):
            user_prompt = self.prompt.build_batch_user_prompt(
                req.subject or "", req.grade or "", req.topic or "",
                count, req.documentContext, q_type, req.difficultyLevel, req.bloomTarget, sub_type,
                avoid_stems,
            )
            raw = self.ai.generate_batch(
                system_prompt, user_prompt,
                req.subject or "", req.topic or "", global_start, count, q_type, batch_schema,
                prefer=self._prefer(sub_type),
            )
            parsed = self._parse_batch(raw)
            if parsed:
                if attempt > 0:
                    logger.info("批次第 %d 次嘗試成功", attempt + 1)
                if len(parsed) < count:
                    # AI 回傳的題數不夠：逐題補出缺的題目（原本是複製最後一題，會產生重複題）
                    have = len(parsed)
                    logger.warning("批次只回傳 %d/%d 題，逐題補足", have, count)
                    got = [self._stem_of(q) for q in parsed]
                    parsed += self._fallback_single(req, q_type, batch_start + have, count - have, global_start + have,
                                                    sub_type, (avoid_stems or []) + got)
                return parsed[:count]
            logger.warning("批次解析失敗（%d/%d）", attempt + 1, MAX_RETRIES + 1)

        logger.warning("批次全數失敗，改用逐題模式補救")
        return self._fallback_single(req, q_type, batch_start, count, global_start, sub_type, avoid_stems)

    def _fallback_single(self, req: ExamGenerateReq, q_type: str, batch_start: int, count: int, global_start: int,
                         sub_type: Optional[str] = None, avoid_stems: Optional[List[str]] = None,
                         context: Optional[str] = None, reading: bool = False) -> List[str]:
        raws = self._fallback_single_raw(req, q_type, batch_start, count, global_start, sub_type, avoid_stems, context, reading)
        return self._balance(q_type, raws if context else self._inject_charts(raws))

    def _fallback_single_raw(
        self, req: ExamGenerateReq, q_type: str, batch_start: int, count: int, global_start: int,
        sub_type: Optional[str] = None, avoid_stems: Optional[List[str]] = None, context: Optional[str] = None,
        reading: bool = False,
    ) -> List[str]:
        """逐題出題。avoid_stems：已經出過的題幹（補重複題用）；context：題組的共用題材（換掉題組裡的一個小題用）；
        reading：讀文章的題組（答案可以是文章裡的細節）。"""
        system_prompt = self.prompt.build_system_prompt(req.subject or "", req.grade or "", q_type)
        chart, self.prompt.chart = self.prompt.chart, ("" if context else self.prompt.chart)   # 題組的小題不附圖
        try:
            schema = self.prompt.get_response_schema(q_type)
            prompts = [self.prompt.build_user_prompt(
                req.subject or "", req.grade or "", req.topic or "",
                batch_start + i, req.documentContext, q_type,
                req.difficultyLevel, req.bloomTarget, sub_type, avoid_stems,
                group_context=context, reading=reading,
            ) for i in range(count)]
        finally:
            self.prompt.chart = chart
        results = []
        for i, user_prompt in enumerate(prompts):
            raw = self.ai.generate_question(
                system_prompt, user_prompt,
                req.subject or "", req.topic or "", global_start + i, q_type, schema,
                prefer=self._prefer(sub_type),
            )
            results.append(self._tidy_raw(raw))
        return results

    def _prefer(self, sub_type: Optional[str]) -> Optional[str]:
        """「自動」時一律先用 Gemini（Cloudflare 的模型常寫錯注音、算錯）；老師自己選了先用哪個 AI 就照老師的。"""
        if self.ai.chosen:
            return None
        return PREFER

    # ── 試卷結構（大題、題組；和 Java 版 doGenerateSections 相同）────────────

    @staticmethod
    def _group_sizes(sec) -> List[int]:
        if sec.groupSizes:
            return [n for n in sec.groupSizes if n and n > 0]
        return [sec.itemsPerGroup] * sec.groupCount if sec.itemsPerGroup > 0 else []

    def _section_count(self, sec) -> int:
        return sum(self._group_sizes(sec)) if sec.kind == "group" else max(0, sec.count)

    def _do_generate_sections(self, req: ExamGenerateReq, results: List[ExamEntity],
                              callback: Callable[[int, int], None], db: Session, skipped: List[dict]):
        sections = [s for s in req.sections if self._section_count(s) > 0]
        total = min(sum(self._section_count(s) for s in sections), MAX_QUESTIONS)
        flagged = self._flagged = []   # 答案 AI 沒辦法確定、請老師確認的題目（done 事件會帶給前端）
        self._balancer = AnswerBalancer()   # 每一份考卷重新算 A～D 各當過幾次答案
        # 自然科的解析常寫「B、C、D 都不是」「B 的魚類」：對調選項時這種寫法的字母也要跟著換（12/18 線上實測解析指錯選項）。
        # 社會科、國文也一樣（12/18 線上實測：歷史卷答案換到 D 後，解析還寫「D以建省為目的，不符合」，6 題錯 3 題；
        # 國文卷答案換到 B，解析還寫「正解為 A」）。英文（解析裡的 A 可能是單字）、數學（A 點、B 點）不開
        self._balancer.loose_refs = is_science(req.subject) or is_social(req.subject) or "國文" in (req.subject or "")
        doubt: dict = {}               # 題號 → (題目, 原因)：驗算對不上、先放著等補題換掉的題目
        batch_id = uuid.uuid4()
        idx = 0
        group_contexts: List[str] = []   # 前面幾組題組的題材：下一組要換別的內容，不要再寫同幾句課文

        def cheap_bad(ai_response, q_type, points, o, sub_type=None) -> bool:
            """不用 AI 就看得出不合格（重複、格式、洩題、考錯子題…）：這種題目不送去 AI 驗算，省額度。
            save() 會再檢查一次、照原本的方式重出"""
            if not ai_response or self._is_mock(ai_response):
                return False
            try:
                exam = self._build_exam(req, ai_response, self.validator.run_pipeline(ai_response, q_type),
                                        q_type, points, o, total, batch_id)
                exam.content = {**(exam.content or {}), **self._syl_extra(ai_response, o),
                                **({"_sub_type": sub_type} if sub_type else {})}
                return bool(self._dup(exam, results) or self._copied_example(exam) or self._copied_textbook(exam, req)
                            or self._copied_lesson_en(exam, req, q_type, None) or self._unanswerable(exam, None) or self._answer_given(exam, q_type, None)
                            or self._bad_format(exam, q_type) or self._off_part(exam, o))
            except Exception:
                return False

        def verify_batch(batch, q_type, points, orders, sub_type=None):
            pre = [cheap_bad(q, q_type, points, o, sub_type) for q, o in zip(batch, orders)]
            if any(pre):
                logger.info("這批有 %d 題程式就看得出不合格，不送 AI 驗算", sum(pre))
            return self._verify(req, q_type, [None if bad else q for q, bad in zip(batch, pre)])

        def save(ai_response, q_type, points, extra, sub_type=None, context=None, wrong=None, order=None, quiet=False,
                 leak_check=False):
            """存一題（不合格會重出）。order：題號（補題時用被擋下來那一題的位置）；quiet：補題時存不成就算了，不另外記一筆。
            leak_check：題組小題要檢查答案是不是題材裡已經寫明（讀文章的題組不檢查）。回傳有沒有存進題庫。"""
            o = order or idx
            extra = {**extra, **self._word_syllabus(sub_type, req.subject)}   # 國字注音、注釋的課綱固定
            raw_now = ai_response
            leak_ctx = context if leak_check else None
            exam = self._build_exam(req, ai_response, self.validator.run_pipeline(ai_response, q_type),
                                    q_type, points, o, total, batch_id)
            exam.content = {**(exam.content or {}), **extra, **({"_sub_type": sub_type} if sub_type else {})}
            self._drop_repeated_context(exam, context)
            dup = self._dup(exam, results)
            alike = None if dup else self._overlap_of(exam, results)
            bad = (self._copied_example(exam) or self._copied_textbook(exam, req) or self._unanswerable(exam, context)
                   or self._copied_lesson_en(exam, req, q_type, context) or self._cloze_off(exam) or self._answer_given(exam, q_type, leak_ctx, group=bool(context)) or self._bad_format(exam, q_type)
                   or (None if context else self._off_part(exam, o))
                   or (wrong if (wrong or dup or raw_now in self._vlog or self._is_mock(raw_now))
                       # 整批驗算時先被程式判定不合格、沒送去驗算，這裡卻都通過了（線上實測 12/17：兩邊判斷不一樣，
                       # 一題把圖的數字整段寫進題幹的題目就這樣沒驗算直接存了）：現在補驗，不可以沒驗就存
                       else self._verify(req, q_type, [raw_now], context, leak_check=leak_check)[0]))
            # 【System 2】重複題、格式不合格、不能作答（缺條件、要看圖）的題目都不存，改重出一題補上，讓題數符合老師的設定。
            # 重出時把已經出過的題幹告訴 AI；題組的小題用該組的共用題材重出，題目才會接得上題材。
            # 選項內容太像（alike）也重出，但重出還是像就照存：教材很短時本來就會考到同幾句，題數比較重要。
            tries = 0
            # 洩題只重出一次：題材本身把答案寫了，同一段題材一直重出也很難好（還有下面的補題再試）
            zh_down = (bad or "").startswith(self.ZH_DOWN_MARK)   # Gemini 審不了：重出也一樣，直接不存
            while (dup or bad or alike) and tries < (0 if zh_down else 1 if (bad or "").startswith(self.LEAK_MARK)
                                                       else DUP_RETRIES):
                tries += 1
                why = self._dup_why(dup) if dup else bad or f"選項和第 {alike} 題用的是同幾句課文"
                logger.warning("第 %d 題%s，第 %d 次重出", o, why, tries)
                avoid = [r.stem_text for r in results if r.stem_text] + ([exam.stem_text] if exam.stem_text else [])
                if alike:
                    used = "、".join(dict.fromkeys(q for o in (exam.options_data or []) for q in self._quotes(o)))
                    avoid.append(f"（選項不要再用這幾句：{used[:200]}，換考教材裡其他的句子或觀念）")
                elif bad and not dup:
                    avoid.append(f"（上一題不合格：{bad[:120]}）")   # 原因要完整（哪幾個選項太弱、為什麼），AI 才知道怎麼改
                self._assign([o], draw=not context)
                again = self._fallback_single(req, q_type, o, 1, o, sub_type, avoid, context, reading=not leak_check)[0]
                self.prompt.assigned = []
                if self._is_mock(again):
                    break
                raw_now = again
                exam = self._build_exam(req, again, self.validator.run_pipeline(again, q_type),
                                        q_type, points, o, total, batch_id)
                exam.content = {**(exam.content or {}), **extra, **({"_sub_type": sub_type} if sub_type else {})}
                self._drop_repeated_context(exam, context)
                dup = self._dup(exam, results)
                alike = None if dup else self._overlap_of(exam, results)
                bad = (self._copied_example(exam) or self._copied_textbook(exam, req) or self._unanswerable(exam, context)
                       or self._copied_lesson_en(exam, req, q_type, context) or self._cloze_off(exam) or self._answer_given(exam, q_type, leak_ctx, group=bool(context)) or self._bad_format(exam, q_type)
                       or (None if context else self._off_part(exam, o))
                       or self._verify(req, q_type, [again], context, leak_check=leak_check)[0])
            self._attach_check(exam, raw_now)
            if dup or (bad and not bad.startswith(VERIFY_MARKS)):
                why = self._dup_why(dup) if dup else bad
                if not quiet:
                    skipped.append({"order": o, "stem": exam.stem_text, "dup": bool(dup), "reason": f"{why}，沒有存"})
                return False
            if bad:
                # 驗算一直對不上：先不存，等「補題」換一題答案確定的；補不到才存起來，標記請老師確認答案（keep_doubt）
                if not quiet:
                    doubt[o] = (exam, bad)
                return False
            db.add(exam)
            db.commit()
            db.refresh(exam)
            results.append(exam)
            return True

        def keep_doubt(o):
            """補題也換不掉的題目：還是存進題庫（題數不能少），標記請老師確認答案"""
            exam, bad = doubt.pop(o)
            dup = self._dup(exam, results)
            if dup:
                skipped.append({"order": o, "stem": exam.stem_text, "dup": True,
                                "reason": f"{self._dup_why(dup)}（AI 驗算也對不上答案），沒有存"})
                return
            exam.is_valid = False
            exam.feedback_log = (exam.feedback_log or []) + [{
                "isValid": False, "confidenceLevel": "低", "feedbackMessage": f"{bad}，請老師確認答案"}]
            flagged.append({"order": o, "stem": exam.stem_text, "reason": bad})
            db.add(exam)
            db.commit()
            db.refresh(exam)
            results.append(exam)

        def give_up(sk):
            """補題也補不到：原因寫白話"""
            sk["reason"] = ("教材內容太少，沒辦法出這麼多不重複的題目，這題沒有存" if sk.pop("dup", False)
                            else sk["reason"].replace("，沒有存", "，換了幾題都不合格，這題沒有存"))

        def stop_if_exhausted():
            if getattr(self, "_cancel", None) is not None and self._cancel.is_set():
                raise GenerationCancelled()
            # 只是每分鐘次數上限（太頻繁）：等它恢復再接著出，最多等 3 分鐘，不要叫老師明天再來
            if self.ai.exhausted() and self.ai.quota_kind() == "rate":
                logger.warning("AI 請求太頻繁，等 %d 秒再接著出題", self.ai.quota_wait())
                deadline = time.time() + 180
                while self.ai.exhausted() and self.ai.quota_kind() == "rate" and time.time() < deadline:
                    if getattr(self, "_cancel", None) is not None and self._cancel.is_set():
                        raise GenerationCancelled()
                    time.sleep(max(1, min(5, self.ai.quota_wait())))
            # 兩邊的 AI 都今天額度用完：不要一題一題重試讓老師空等好幾分鐘，直接停下來說原因
            if self.ai.exhausted():
                logger.warning("AI 都不能用，停止出題：%s", self.ai.last_error)
                raise ValueError(self.ai.quota_message(len(results)))

        try:
            for si, sec in enumerate(sections):
                if idx >= MAX_QUESTIONS:
                    return
                stop_if_exhausted()
                q_type = sec.type or "single"
                if (sec.kind == "group" and not sec.groupType and syl.subject_key(req.subject) == "國文"
                        and (sec.subType or "single") in ("single", "zh_reading")):
                    # 國文的題組沒指定寫法（例如 AI 助理叫 generate_exam 只給 kind=group）：照課次卷用課外文章出閱讀題組
                    sec = sec.model_copy(update={"groupType": "zh_reading_group"})
                sec_title = f"{CN_NUM[si] if si < len(CN_NUM) else si + 1}、{sec.title or self.prompt.type_label(q_type)}"
                base = {"section_order": si + 1, "section_title": sec_title}

                if sec.kind == "group":
                    label = self.prompt.group_label(sec.groupType, sec.title)
                    leak_check = sec.groupType not in READING_GROUPS   # 讀文章的題組本來就考文章裡的細節

                    def cloze(n, _gt=sec.groupType):   # 克漏字小題記下考第幾格（_cloze_off 檢查用）
                        return {"cloze_blank": n} if _gt == "en_cloze_group" else {}
                    for g, size in enumerate(self._group_sizes(sec)):
                        stop_if_exhausted()
                        size = min(size, MAX_QUESTIONS - idx)
                        if size <= 0:
                            return
                        self._assign([idx + 1], draw=False)   # 題組：整組考同一條課綱（不附圖）
                        gr = self._group_with_retry(req, sec, [q_type] * size, idx + 1,
                                                    [r.stem_text for r in results if r.stem_text], group_contexts)
                        for _ in range(TOPUP_ROUNDS - 1):   # 【補題】整組都失敗：再出幾次，不要整組少掉
                            if gr:
                                break
                            stop_if_exhausted()
                            gr = self._group_with_retry(req, sec, [q_type] * size, idx + 1,
                                                        [r.stem_text for r in results if r.stem_text], group_contexts)
                        self.prompt.assigned = []
                        if gr and is_science(req.subject):   # 表格寫成同一行（「；」分列）：改成一列一行，才畫得出圖、排得成表格
                            gr = (charts.tidy_sci_table(gr[0]),) + tuple(gr[1:])
                        if gr:
                            group_contexts.append(gr[0])
                        # 國文不先分配課綱（AI 從國文課綱挑）：用小題填的代碼，不然整組都沒有課綱（實測 12/17）
                        group_syl = self._syl_extra(gr[1][0] if gr and getattr(self, "_zh", False) else None, idx + 1)
                        # _group_with_retry 已經驗算過（含洩題）就直接用；字面洩題的那一版還沒驗過，這裡補驗
                        checks = ((gr[2] or self._verify(req, q_type, gr[1][:size], gr[0], leak_check=leak_check))
                                  if gr else [None] * size)
                        group_id = str(uuid.uuid4())
                        group_skip, first = len(skipped), idx + 1
                        # 自然科：題材的數據表由程式畫成圖（不叫 AI），附在這組第一個存進題庫的小題（考卷上印在題材後面）
                        fig = [charts.science_chart(gr[0]) if (gr and is_science(req.subject)) else None]

                        def with_fig(extra):
                            return {**extra, "figure": fig[0]} if fig[0] else extra
                        for i in range(size):
                            idx += 1
                            q = gr[1][i] if gr and i < len(gr[1]) else None
                            if not q or self._is_mock(q):
                                logger.warning("%s 第 %d 組第 %d 小題生成失敗，略過", sec_title, g + 1, i + 1)
                                # 少了的題目要告訴老師原因，不要默默少一題
                                skipped.append({"order": idx, "stem": f"{label}第 {g + 1} 組第 {i + 1} 小題",
                                                "reason": self._group_fail or "AI 沒有產生這一題，沒有存"})
                                callback(idx, total)
                                continue
                            if save(q, q_type, sec.points, with_fig({**base, **group_syl, "group_id": group_id, "group_label": label,
                                                                     **cloze(i + 1), "group_index": g + 1, "group_order": i + 1,
                                                                     "group_size": size, "group_context": gr[0]}),
                                    context=gr[0], wrong=checks[i] if i < len(checks) else None, leak_check=leak_check):
                                fig[0] = None
                            callback(idx, total)
                        # 【補題】這組有小題被擋下來或答案沒把握：用同一段題材再出，接手那一題的題號
                        targets = sorted(list(skipped[group_skip:]) + [{"order": o, "stem": doubt[o][0].stem_text, "doubt": True}
                                                                       for o in doubt if first <= o <= idx],
                                         key=lambda t: t["order"])
                        for sk in targets:
                            filled = False
                            leaky = (sk.get("reason") or "").startswith(self.LEAK_MARK)
                            if (sk.get("reason") or "").startswith(self.ZH_DOWN_MARK):
                                continue   # Gemini 審不了：補題也一樣審不了，原因照寫、不存
                            for _ in range((1 if leaky else TOPUP_ROUNDS) if gr else 0):
                                stop_if_exhausted()
                                avoid = [r.stem_text for r in results if r.stem_text] + [sk.get("stem") or ""]
                                pos = sk["order"] - (idx - size)   # 被換掉的是這組的第幾小題，補上的就排在那裡
                                if cloze(pos):
                                    avoid.append(f"（這一題是克漏字第 {pos} 小題：stem 寫「第 ({pos}) 格應填入：」，"
                                                 f"四個選項是填進題材第 ({pos}) 格的英文字詞）")
                                self._assign([first], draw=False)
                                again = self._fallback_single(req, q_type, sk["order"], 1, sk["order"], sec.subType,
                                                              avoid, gr[0], reading=not leak_check)[0]
                                self.prompt.assigned = []
                                if self._is_mock(again):
                                    break
                                if save(again, q_type, sec.points,
                                        with_fig({**base, **group_syl, "group_id": group_id, "group_label": label, **cloze(pos),
                                                  "group_index": g + 1,
                                                  "group_order": pos, "group_size": size, "group_context": gr[0]}),
                                        context=gr[0], wrong=self._verify(req, q_type, [again], gr[0], leak_check=leak_check)[0],
                                        order=sk["order"], quiet=True, leak_check=leak_check):
                                    doubt.pop(sk["order"]) if sk.get("doubt") else skipped.remove(sk)
                                    callback(min(len(results), total), total)
                                    filled = True
                                    fig[0] = None
                                    break
                            if not filled:
                                keep_doubt(sk["order"]) if sk.get("doubt") else give_up(sk)
                else:
                    sec_start, skip_start, first = len(results), len(skipped), idx + 1
                    remaining, batch_start = sec.count, 1
                    # 【自然科看圖題】選擇題大題先出幾題附程式畫的圖（顯微鏡視野、酵素活性曲線，每 4 題約 1 題）。
                    # 圖和答案都是程式出的：題目的答案程式會依圖再對一次（_verify 的 check_answer），不只靠 AI 驗算
                    n_fig = (min(len(self._sci_pool), max(1, sec.count // 4), MAX_QUESTIONS - idx)
                             if (getattr(self, "_sci_pool", None) and q_type == "single" and sec.count >= 2
                                 and (sec.subType or "single") == "single") else 0)
                    if n_fig > 0:
                        stop_if_exhausted()
                        self.prompt.chart = "sci"
                        figs, self.prompt.figures = self.prompt.figures, []   # 這幾題用程式畫的圖，不用課本的圖
                        try:
                            self._assign(list(range(idx + 1, idx + n_fig + 1)))
                            batch = self._batch_with_retry(req, q_type, batch_start, n_fig, idx + 1, sec.subType,
                                                           [r.stem_text for r in results if r.stem_text])
                            self.prompt.assigned = []
                            checks = verify_batch(batch, q_type, sec.points, list(range(idx + 1, idx + 1 + len(batch))))
                            for q, wrong in zip(batch, checks):
                                idx += 1
                                if self._is_mock(q):
                                    skipped.append({"order": idx, "stem": f"{sec_title}第 {idx} 題（看圖題）",
                                                    "reason": "AI 沒有產生這一題，沒有存"})
                                    callback(idx, total)
                                    continue
                                save(q, q_type, sec.points, {**base, **self._syl_extra(q, idx)}, sub_type=sec.subType, wrong=wrong)
                                callback(idx, total)
                        finally:
                            self.prompt.chart = ""
                            self.prompt.assigned = []
                            self.prompt.figures = figs
                        remaining -= n_fig
                        batch_start += n_fig
                    while remaining > 0 and idx < MAX_QUESTIONS:
                        stop_if_exhausted()
                        n = min(remaining, self.ai.batch_size, MAX_QUESTIONS - idx)
                        self._assign(list(range(idx + 1, idx + n + 1)))
                        batch = self._batch_with_retry(req, q_type, batch_start, n, idx + 1, sec.subType,
                                                       [r.stem_text for r in results if r.stem_text])
                        self.prompt.assigned = []
                        checks = verify_batch(batch, q_type, sec.points, list(range(idx + 1, idx + 1 + len(batch))),
                                              sec.subType)   # 整批一起驗算，省額度
                        for q, wrong in zip(batch, checks):
                            idx += 1
                            if self._is_mock(q):
                                skipped.append({"order": idx, "stem": f"{sec_title}第 {idx} 題",
                                                "reason": f"AI 沒有產生這一題（{friendly_ai_error(self.ai.last_error)}），沒有存"
                                                if self.ai.last_error else "AI 沒有產生這一題，沒有存"})
                                callback(idx, total)
                                continue
                            save(q, q_type, sec.points, {**base, **self._syl_extra(q, idx)}, sub_type=sec.subType, wrong=wrong)
                            callback(idx, total)
                        remaining -= n
                        batch_start += n
                    # 【補題】有題目被擋下來（重複、格式不合格、AI 沒產生）：再出幾輪補上，題數要符合老師的設定。
                    # 補上的題目接手被擋那一題的題號，「沒有存」的清單裡就拿掉那一筆
                    pending = sorted([sk for sk in skipped[skip_start:]   # Gemini 審不了的國文選擇題不補（補了也審不了）
                                      if not (sk.get("reason") or "").startswith(self.ZH_DOWN_MARK)]
                                     + [{"order": o, "stem": doubt[o][0].stem_text, "doubt": True}
                                                             for o in doubt if o >= first],
                                     key=lambda t: t["order"])
                    rounds = 0
                    while pending and rounds < TOPUP_ROUNDS and len(results) < MAX_QUESTIONS:
                        stop_if_exhausted()
                        rounds += 1
                        n = min(len(pending), self.ai.batch_size)
                        logger.info("%s 少 %d 題，第 %d 輪補題", sec_title, len(pending), rounds)
                        avoid = [r.stem_text for r in results if r.stem_text] + [sk.get("stem") or "" for sk in pending]
                        avoid.append("（補題：前面有題目重複或不合格被擋下來，請換教材裡還沒考過的觀念、段落或問法）")
                        for t in pending[:n]:   # 針對弱點出題：同一個子題重出幾次都不合格，換一個還沒用過的子題
                            if self._spare and t["order"] not in self._slot_override:
                                self._slot_override[t["order"]] = self._spare.pop(0)
                                logger.info("第 %d 題改考「%s」", t["order"], self._slot_override[t["order"]]["focus"])
                        self._assign([t["order"] for t in pending[:n]])
                        batch = self._batch_with_retry(req, q_type, batch_start, n, pending[0]["order"], sec.subType, avoid)
                        self.prompt.assigned = []
                        checks = verify_batch(batch, q_type, sec.points,
                                              [pending[min(k, len(pending) - 1)]["order"] for k in range(len(batch))],
                                              sec.subType)
                        batch_start += n
                        for q, wrong in zip(batch, checks):
                            if not pending or self._is_mock(q):
                                continue
                            if save(q, q_type, sec.points, {**base, **self._syl_extra(q, pending[0]["order"])},
                                    sub_type=sec.subType, wrong=wrong, order=pending[0]["order"], quiet=True):
                                t = pending.pop(0)
                                doubt.pop(t["order"]) if t.get("doubt") else skipped.remove(t)
                                callback(min(len(results), total), total)
                    for t in pending:   # 補不到：答案沒把握的還是存（請老師確認），其他的寫明原因
                        keep_doubt(t["order"]) if t.get("doubt") else give_up(t)
                    if pending:
                        logger.warning("%s 補了 %d 輪還有 %d 題補不到", sec_title, rounds, len(pending))
                logger.info("大題完成：%s", sec_title)
        finally:
            # 中途停下來（題數上限、AI 額度用完）時，還放著等補題的題目也要存，不能默默不見
            for o in sorted(doubt):
                keep_doubt(o)

    def _group_with_retry(self, req: ExamGenerateReq, sec, item_types: List[str], global_start: int,
                          avoid_stems: Optional[List[str]] = None, earlier_contexts: Optional[List[str]] = None):
        """出一組題組：回傳 (共用題材, [小題 JSON...], 驗算結果或 None)，失敗回傳 None（原因放在 self._group_fail，給老師看）。
        【System 2】題材也要檢查：要看圖、本身是一道題目、照抄命題範例、和前面的題組一樣的都退回重寫，並告訴 AI 哪裡不合格。
        小題洩題（答案題材裡已經寫了，照抄或換句話說就答得出來）也整組重寫：字面一樣的程式先抓，
        換句話說的請驗算的 AI 判斷（同一次順便驗答案，驗算結果一起回傳，不用再驗一次）。
        重寫幾次都還有，就用洩題最少的那次，剩下洩題的小題存題時會擋下來、用同一段題材換一題。"""
        # 選課本單元出國文閱讀題組，卻沒有可以用的課外文章（試卷讀不到、都用過了）：不叫 AI 自己找（會亂編），直接說原因
        if (sec.groupType == "zh_reading_group" and getattr(self, "_book", "")
                and not self._outside_pool(sec.groupType, earlier_contexts)):
            self._group_fail = ("找不到可以用的課外文章（出版社試卷的題組文章讀不到或都用過了），這組閱讀題組沒有出；"
                                "要出的話請不選課本單元，改用自己的教材（貼上一篇課外文章）出題")
            return None
        # 題組和一般大題一樣，「自動」時先用 Gemini（以前題組沒有指定，線上 AI_PROVIDER=cloudflare 時題組都是 Cloudflare 出的，
        # 題材常常就是把講義重點濃縮一遍，小題再照著問）
        prefer = self._prefer(sec.subType)
        system_prompt = self.prompt.build_group_system_prompt(req.subject or "", req.grade or "")
        user_prompt = self.prompt.build_group_user_prompt(
            req.subject or "", req.grade or "", req.topic or "", sec.groupType, sec.subType, sec.title,
            item_types, req.documentContext, req.bloomTarget, concise=(prefer or self.ai.provider) == "cloudflare",
            avoid_stems=avoid_stems, avoid_contexts=earlier_contexts,
        )
        schema = self.prompt.get_group_schema(item_types)
        check_leak = sec.groupType not in READING_GROUPS
        self._group_fail, feedback, best = None, "", None
        for attempt in range(MAX_RETRIES + 1):
            raw = self.ai.generate_batch(system_prompt, user_prompt + feedback, req.subject or "", req.topic or "",
                                         global_start, len(item_types), "single", schema, prefer=prefer)
            try:
                data = json.loads(self._extract_json(raw))
                ctx, arr = (data.get("context") or "").strip(), data.get("questions") or []
                if isinstance(arr, list):   # 單選小題的答案也要平均分到 A～D（克漏字、閱讀測驗也是）
                    for q, t in zip(arr, item_types):
                        if t == "single" and isinstance(q, dict):
                            self._balancer.balance_node(q)
                if ctx and isinstance(arr, list) and len(arr) >= len(item_types):
                    ctx = self._outside_context(ctx, sec.groupType, earlier_contexts)   # 「第 2 篇」→ 原文＋出處
                    why = self._bad_context(ctx, earlier_contexts, req.subject or "", sec.groupType, len(item_types))
                    if not why and sec.groupType == "en_cloze_group":
                        # 克漏字每一小題都要考一個空格（12/17 實測：5 格只考了第 1 格，其他小題變成閱讀理解）
                        off = [n for n, q in enumerate(arr[:len(item_types)], 1)
                               if not (isinstance(q, dict) and re.search(rf"[\(（]\s*{n}\s*[\)）]|第\s*{n}\s*格|blank\s*{n}\b",
                                                                          str(q.get("stem") or ""), re.I))]
                        if off:
                            why = (f"克漏字第 {'、'.join(map(str, off))} 小題沒有考對應的空格；"
                                   "第 n 小題的 stem 要寫「第 (n) 格應填入：」，選項是填進那一格的字詞")
                    if not why:
                        items = [json.dumps(self._tidy_node(q) or {}, ensure_ascii=False) for q in arr]
                        n_items = len(item_types)
                        # 小題沒寫答案：驗算、洩題檢查都做不了（線上出現過整組「尚無答案」、12浬洩題沒擋到），整組重寫
                        missing = [n for n, (q, t) in enumerate(zip(arr, item_types), 1) if not self._raw_has_answer(q, t)]
                        if missing:
                            nums = "、".join(map(str, missing))
                            logger.warning("題組第 %d 次：第 %s 小題沒有寫答案", attempt + 1, nums)
                            if best is None or len(missing) < best[0]:
                                best = (len(missing), (ctx, items, None))
                            feedback = (f"\n【上一次的題組不合格，請整組重寫】第 {nums} 小題沒有寫正確答案。"
                                        "每一小題都要附答案（選擇題在 answer 寫正確選項的字母）。\n")
                            continue
                        # 國文讀文章的題組：正確選項照抄文章原句（找原句就答得出來，不是語意理解）→ 整組重寫，最後一次就照用
                        copied = [(n, hit) for n, q in enumerate(arr[:n_items], 1)
                                  if getattr(self, "_zh", False) and sec.groupType in READING_GROUPS
                                  and isinstance(q, dict) and (hit := self._copied_answer(q, ctx))]
                        if copied and attempt < MAX_RETRIES:
                            nums = "、".join(str(n) for n, _ in copied)
                            logger.warning("題組第 %d 次：第 %s 小題的正確選項照抄文章（%s）", attempt + 1, nums, copied[0][1][:30])
                            if best is None or len(copied) < best[0]:
                                best = (len(copied), (ctx, items, None))
                            feedback = (f"\n【上一次的題組不合格，請整組重寫】第 {nums} 小題的正確選項是從文章一字不差抄來的"
                                        f"（「{copied[0][1][:40]}」），學生在文章裡找到同樣的字就答得出來，不用讀懂。"
                                        "小題要考語意理解：詞句在文中的意思、作者的想法或態度、段落大意、從線索推論；"
                                        "正確選項要用自己的話換句話說。文章不用換（context 一樣寫「第幾篇」）。\n")
                            continue
                        leaks = []   # (第幾小題, 題材裡洩漏答案的那句話)
                        for n, (q, t) in enumerate(zip(arr, item_types), 1):
                            hit = check_leak and isinstance(q, dict) and self._leak(
                                t, q.get("stem") or "", q.get("options"), q.get("answer"), q.get("answers"), ctx)
                            if hit:
                                leaks.append((n, hit))
                        # 字面上沒洩題：再請驗算的 AI 看（順便驗答案），換句話說的洩題也要抓出來
                        checks = None
                        if not leaks:
                            checks = self._verify(req, item_types[0], items[:n_items], ctx, leak_check=check_leak)
                            leaks = [(n, (c.split("「", 1)[1].rstrip("」") if "「" in c else ""))
                                     for n, c in enumerate(checks, 1) if c and c.startswith(self.LEAK_MARK)]
                            if not leaks:
                                return ctx, items, checks
                        if best is None or len(leaks) < best[0]:
                            best = (len(leaks), (ctx, items, checks))
                        nums = "、".join(str(n) for n, _ in leaks)
                        quote = next((q for _, q in leaks if q), "")
                        logger.warning("題組第 %d 次：第 %s 小題洩題（%s）", attempt + 1, nums, quote[:40])
                        feedback = (f"\n【上一次的題組不合格，請整組重寫】第 {nums} 小題的答案題材裡已經寫了"
                                    + (f"（題材寫「{quote[:60]}」）" if quote else "")
                                    + "，學生照抄或換句話說就答得出來。"
                                    "題材改用學生沒看過、要判讀的材料，不要把講義重點寫進題材；"
                                    "小題要結合課本知識、從題材的線索推論，正確答案不能是題材裡寫了的內容，換句話說也不行。\n")
                        continue
                    logger.warning("題組第 %d 次：%s（題材：%s）", attempt + 1, why, ctx[:60])
                    self._group_fail = f"題組題材不合格：{why}。重寫 {attempt + 1} 次還是不行，這組沒有存"
                    feedback = f"\n【上一次的題材不合格，請整組重寫】{why}。\n"
                    continue
                logger.warning("題組第 %d 次：題材為空或小題數不足（%d/%d）", attempt + 1, len(arr), len(item_types))
            except Exception as e:
                logger.warning("題組第 %d 次解析失敗：%s", attempt + 1, e)
        if best:
            logger.warning("題組重寫 %d 次還有 %d 小題的答案寫在題材裡：那幾題存題時換掉", MAX_RETRIES + 1, best[0])
            return best[1]
        return None

    @staticmethod
    def _tidy_node(q) -> Optional[dict]:
        """AI 回的一題：不是物件（字母、字串、null）回 None；是物件就拿掉值是 null 的欄位"""
        if not isinstance(q, dict):
            return None
        def tidy(v):   # 選項清單裡的 null 也拿掉（選項數量不對，格式檢查會擋下重出）
            if isinstance(v, dict):
                return {k: tidy(x) for k, x in v.items() if x is not None}
            if isinstance(v, list):
                return [tidy(x) for x in v if x is not None]
            return v
        return tidy(q)

    def _tidy_raw(self, raw: Optional[str]) -> Optional[str]:
        """單題出題的回覆：解析得出來但不是題目（例如只回「B」）→ 空字串（當作沒出成功、重出）；有 null 欄位就拿掉"""
        if not raw or self._is_mock(raw):
            return raw
        try:
            node = json.loads(self._extract_json(raw))
        except Exception:
            return raw   # 解析不出來：照原本流程（驗證會說 JSON 解析失敗，重出）
        q = self._tidy_node(node)
        return json.dumps(q, ensure_ascii=False) if q else ""

    def _stem_of(self, raw: str) -> str:
        try:
            return str(json.loads(self._extract_json(raw)).get("stem") or "").strip()
        except Exception:
            return ""

    def _parse_batch(self, raw: str) -> List[str]:
        try:
            clean = self._extract_json(raw)
            data = json.loads(clean)
            arr = data.get("questions", []) if isinstance(data, dict) else []
            if not isinstance(arr, list) or not arr:
                return []
            # 付費 AI 偶爾在題目位置回一個字母（「B」）或 null、欄位寫 null：不是題目的丟掉（不夠的題數會補出），
            # 是題目的把 null 欄位拿掉（不然後面 node.get("stem", "").strip() 會整次出題出錯，12/18 線上自然科實測）
            return [json.dumps(q, ensure_ascii=False) for q in map(self._tidy_node, arr) if q]
        except Exception as e:
            logger.warning("批次 JSON 解析失敗：%s", e)
            return []

    # ── ExamEntity 建構 ──────────────────────────────────────────────────────

    def _clean_figure(self, f) -> Optional[dict]:
        """AI 說這題要附哪張圖（圖的編號，例如「圖2」）：要是這次真的有的圖，不然就不附圖"""
        figs = getattr(self, "_figs", None) or {}
        if isinstance(f, dict):
            f = f.get("id")
        key = re.sub(r"\s", "", str(f or ""))
        if key and key not in figs and key.isdigit():
            key = f"圖{key}"
        ref = figs.get(key)
        if not ref:
            return None
        return {"id": ref.id, "page": ref.page, "box_2d": list(ref.box_2d), "description": ref.description}

    def _build_exam(
        self,
        req: ExamGenerateReq,
        ai_response: str,
        validation: ValidationResult,
        q_type: str,
        points: int,
        batch_order: int,
        total_count: int,
        batch_id: uuid.UUID,
    ) -> ExamEntity:
        exam = ExamEntity()
        exam.id = uuid.uuid4()
        exam.teacher_id = self.teacher_id
        exam.subject = req.subject
        exam.grade = req.grade
        exam.topic = req.topic
        exam.question_count = total_count
        exam.bloom_level = self._resolve_bloom(req)
        exam.difficulty_level = req.difficultyLevel if req.difficultyLevel > 0 else 2
        exam.question_type = q_type
        exam.points = points if points > 0 else 5
        exam.batch_order = batch_order
        exam.batch_id = batch_id
        exam.is_valid = validation.is_valid

        try:
            json_str = self._extract_json(ai_response)
            node = json.loads(json_str)

            exam.stem_text = node.get("stem", "").strip() or None
            exam.explanation_text = node.get("explanation", "").strip() or None

            if q_type == "multiple":
                exam.options_data = node.get("options")
                exam.answers_data = node.get("answers")
                if exam.answers_data:
                    exam.answer_text = ",".join(exam.answers_data)
            elif q_type == "fill":
                exam.answers_data = node.get("answers")
                if exam.answers_data:
                    exam.answer_text = "；".join(exam.answers_data)
            elif q_type == "calculation":
                exam.answer_text = node.get("answer", "").strip() or None
            elif q_type == "short":
                exam.answer_text = node.get("model_answer", "").strip() or None
            else:
                exam.options_data = node.get("options")
                exam.answer_text = node.get("answer", "").strip() or None

            exam.title = self._build_title(req, q_type, batch_order, exam.stem_text)
            fig = self._clean_figure(node.get("figure"))
            if fig:
                node["figure"] = fig
            else:
                node.pop("figure", None)
            chart = node.pop("chart", None)
            if chart is not None and self.prompt.chart:
                # AI 出資料、程式畫圖：畫不出來（資料不合理）就不附圖，題目寫了「下圖」會被當成缺圖擋下來重出
                drawn = charts.render(self.prompt.chart, chart)
                if drawn:
                    node["figure"] = drawn
                else:
                    logger.warning("第 %d 題的%s資料不合理，畫不出來", batch_order, charts.CHART_NAMES.get(self.prompt.chart, "圖"))
            exam.content = node

        except Exception as e:
            logger.error("解析 AI JSON 失敗（題號=%d）：%s", batch_order, e)
            exam.title = f"{req.topic} {req.subject} {self.prompt.type_label(q_type)} #{batch_order}"
            exam.content = {"rawContent": ai_response}

        exam.feedback_log = [{
            "isValid": validation.is_valid,
            "confidenceLevel": validation.confidence_level,
            "feedbackMessage": validation.feedback_message,
        }]
        return exam

    # ── 工具方法 ─────────────────────────────────────────────────────────────

    def _resolve_types(self, req: ExamGenerateReq) -> List[QuestionTypeEntry]:
        if req.questionTypes:
            return req.questionTypes
        entry = QuestionTypeEntry(type="single", count=max(1, min(req.questionCount, MAX_QUESTIONS)), points=5)
        return [entry]

    def _resolve_bloom(self, req: ExamGenerateReq) -> str:
        if req.bloomTarget:
            return req.bloomTarget
        topic = req.topic or ""
        if any(k in topic for k in ["定義", "概念", "名詞"]):
            return "記憶"
        if any(k in topic for k in ["理解", "說明", "解釋"]):
            return "理解"
        if any(k in topic for k in ["分析", "比較", "對比"]):
            return "分析"
        if any(k in topic for k in ["評估", "評鑑", "判斷"]):
            return "評鑑"
        if any(k in topic for k in ["創作", "設計", "創造"]):
            return "創作"
        return "應用"

    def _build_title(self, req: ExamGenerateReq, q_type: str, order: int, stem: Optional[str]) -> str:
        label = self.prompt.type_label(q_type)
        if stem and len(stem) > 20:
            preview = stem[:20] + "…"
        elif stem:
            preview = stem
        else:
            preview = ""
        if preview:
            return f"[{label}] {preview}"
        return f"{req.topic} {req.subject} {label} #{order}"

    def _extract_json(self, text: str) -> str:
        if not text:
            return "{}"
        clean = re.sub(r"(?s)```(?:json)?\s*", "", text).strip()
        start = clean.find("{")
        end = clean.rfind("}")
        if start != -1 and end != -1 and end > start:
            return clean[start : end + 1]
        return clean

    def _is_mock(self, response: str) -> bool:
        if not response:
            return True
        # 示範題（AI 沒設定或全部失敗時產生的假題）題幹寫的是「（Mock #N）」，以前只比對「Mock 示範題」所以沒擋到，假題被存進題庫
        return "_isDemo" in response or "Mock 示範題" in response or "（Mock #" in response
