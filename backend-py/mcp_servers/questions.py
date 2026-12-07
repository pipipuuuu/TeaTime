# ======================================================================
# 檔案：backend-py/mcp_servers/questions.py
# 這是什麼：Question Bank MCP Server（題庫）。AI 出題 ＋ 用「程式」逐題檢查（System 2 的驗證工具）。
# 誰會用到：AI 助理、老師端智能出題
# 提供的能力：validate_question（程式檢查一題）、generate_questions（出題＋自動檢查）、recommend_practice（依弱點推薦練習題）
# 這個檔案的區塊：
#   1. 上半部 check_question()、mark_duplicates()：檢查規則（純程式，不用 AI）
#   2. 下半部三個 Tool
# 對應課程（PPT）：
#   【期末報告 System 2】AI 驗證：用程式規則擋住 System 1 的幻覺（每條規則都對應 Verification Log 的一個缺陷）
#   【第 11 週 P44】專業團隊模式：出題（AI）和檢查（程式）分開，各做各的專業
#   【第 12 週 P49–P51】生成品質評估：答案要「忠於」檢索到的教材（faithfulness）
#   【第 12 週 P3】RAG：generate_questions 先檢索教材範圍（_scope），再交給 AI 生成
# ======================================================================
"""Question Bank Server：出題，並用程式檢查每一題（System 2 的驗證工具）。

validate_question 針對 Verification Log 裡的缺陷各有一條規則：
  - 社會 #5「解析與答案矛盾」：解析把沒標示的選項也當成答案 → 「解析沒有肯定未標示的選項」
  - 國文 Case 1「把別課說成論語選」：題目講的東西不在出題範圍 → 「題目提到的詞在教材範圍內」
  - 國文 Case 2「分批出題重複」：generate_questions 整批比對 → 「題目不重複」
這些檢查都是程式做的，不靠 AI 自己判斷，所以 AI 說錯也擋得住。
"""
import re
from typing import List, Optional, Union

from mcp.server.mcpserver import Context, MCPServer

from models import AttemptEntity, ExamEntity
from schemas import ExamGenerateReq
from services.exam_service import ExamService
from services.range_service import select_range
from services.validation_service import similar_stem

from .common import AI_FAILED, INVALID_PARAMS, RANGE_NOT_FOUND, db_session, fail, load_material, material_text, meta
from .security import STUDENT, TEACHER, ToolGuard, student_of, visible_subjects
from services.errors import user_message

# ---- 檢查規則用到的正規表示式 ----
LETTERS = "ABCDE"
NEGATION = re.compile(r"不是|並非|並不|錯誤|不正確|不對|有誤|無關|不屬於|不符|而非|排除|迷思")
OPTION_PREFIX = re.compile(r"^\s*[\(（]?\s*[A-Ea-e]\s*[\)）.．、:：]?\s*")
QUOTED = re.compile(r"[「『〈《“\"]([^」』〉》”\"]{2,20})[」』〉》”\"]")
# 選項常帶「省、市」等字尾，解析裡只寫「廣東」也要認得
SUFFIX = re.compile(r"(省|市|縣|鄉|鎮|區|國|州|人|族)$")


mcp = MCPServer(
    "TeaTime Question Bank",
    instructions="出題與題目檢查。出題用 generate_questions（會自動檢查每一題）；"
                 "自己寫或修改過的題目，用 validate_question 檢查答案是否唯一、解析是否一致、內容是否在教材範圍內。"
                 "要幫學生找練習題用 recommend_practice（依最常錯的觀念）。",
)
guard = ToolGuard("questions")


def _core(option: str) -> str:
    text = OPTION_PREFIX.sub("", str(option)).strip()
    core = SUFFIX.sub("", text) if len(text) > 2 else text
    return re.sub(r"\s", "", core)


def _answer_letters(answer: Union[str, List[str]]) -> List[str]:
    items = answer if isinstance(answer, list) else re.split(r"[,，、\s]+", str(answer))
    return [a.strip().upper()[:1] for a in items if a and a.strip()]


NUMBER = re.compile(r"^[-+－＋]?\d+(\.\d+)?$")


def _flat(text: str) -> str:
    return re.sub(r"\s", "", text or "").replace("－", "-").replace("＋", "+")


def _mentions(text: str, core: str) -> bool:
    """text 有沒有提到這個選項。數字要完整比對：「105」不能算在「1105」裡。"""
    if NUMBER.match(core):
        return re.search(rf"(?<![\d.]){re.escape(core.lstrip('+'))}(?![\d.])", text) is not None
    return core in text


def _sentences(text: str) -> List[str]:
    return [s for s in re.split(r"[。；;！!？?\n]", text or "") if s.strip()]


# 【System 2 驗證】一題選擇題的所有規則。每條規則都回傳 pass／level／detail，前端照著顯示紅黃綠
def check_question(stem: str, options: List[str], answer: Union[str, List[str]], explanation: str = "",
                   q_type: str = "single", scope_text: str = "") -> dict:
    """程式檢查一題選擇題。回傳 checks（每條規則的結果）和 valid（沒有 error 就算通過）。"""
    checks = []

    def add(rule, ok, level="error", detail=""):
        checks.append({"rule": rule, "pass": ok, "level": "ok" if ok else level, "detail": detail})

    cores = [_flat(_core(o)) for o in options]
    dup = {c for c in cores if c and cores.count(c) > 1}
    add("選項不重複", not dup, detail=f"重複的選項：{'、'.join(sorted(dup))}" if dup else "")

    letters = _answer_letters(answer)
    valid_letters = LETTERS[:len(options)]
    bad = [l for l in letters if l not in valid_letters]
    add("答案是存在的選項", bool(letters) and not bad, detail=f"答案 {answer} 不在 {valid_letters} 裡" if bad or not letters else "")
    if q_type == "single":
        add("單選題只有一個答案", len(letters) == 1, detail=f"標了 {len(letters)} 個答案" if len(letters) != 1 else "")

    marked = {valid_letters.index(l) for l in letters if l in valid_letters}
    answer_cores = [cores[i] for i in marked if cores[i]]
    affirmed, mentioned = [], []
    stem_flat = _flat(stem)
    for i, c in enumerate(cores):
        # 題目本身就出現的詞（例如算式裡的數字）是已知條件，解析提到它不代表它是答案
        if i in marked or len(c) < 2 or _mentions(stem_flat, c):
            continue
        for s in _sentences(explanation):
            if _mentions(_flat(s), c):
                together = any(_mentions(_flat(s), a) for a in answer_cores)
                (mentioned if NEGATION.search(s) else affirmed).append((LETTERS[i], c, together))
                break
    strong = [(l, c) for l, c, together in affirmed if together]
    if strong:
        add("解析沒有肯定未標示的選項", False, "error",
            "解析把未標示的選項和答案並列：" + "、".join(f"{l}「{c}」" for l, c in strong) + "，答案可能不只一個")
    elif affirmed:
        add("解析沒有肯定未標示的選項", False, "warning",
            "解析提到未標示的選項：" + "、".join(f"{l}「{c}」" for l, c, _ in affirmed) + "，請確認是不是也算對")
    else:
        add("解析沒有肯定未標示的選項", True)

    if scope_text:
        flat = re.sub(r"\s", "", scope_text)
        missing = [t for t in dict.fromkeys(QUOTED.findall(stem)) if re.sub(r"\s", "", t) not in flat]
        add("題目提到的詞在教材範圍內", not missing,
            detail=f"題目提到「{'」「'.join(missing)}」，但出題範圍裡找不到" if missing else "")
        lost = [c for c in answer_cores if len(c) >= 2 and not _mentions(_flat(scope_text), c)]
        add("答案在教材範圍內", not lost, "warning",
            detail=f"答案「{'、'.join(lost)}」在出題範圍裡找不到（計算題可忽略）" if lost else "")

    return {"valid": not any(c["level"] == "error" for c in checks), "checks": checks}


def _similar(a: str, b: str) -> bool:
    """兩個題幹是不是在考同一件事（規則在 services/validation_service.similar_stem，存題庫前也用同一條）。"""
    return similar_stem(a, b)


# 【System 2】整批比對重複題（Verification Log 國文 Case 2：分批出題沒有共享紀錄，出了重複題）
def mark_duplicates(questions: List[dict]) -> None:
    """整批題目互相比對，題幹幾乎一樣的後面那題標成錯誤（國文 Case 2：分批沒有共享紀錄）。"""
    for i, q in enumerate(questions):
        same = [j + 1 for j in range(i) if _similar(q["stem"], questions[j]["stem"])]
        v = q["validation"]
        v["checks"].append({"rule": "題目不重複", "pass": not same, "level": "error" if same else "ok",
                            "detail": f"和第 {'、'.join(map(str, same))} 題幾乎一樣" if same else ""})
        v["valid"] = not any(c["level"] == "error" for c in v["checks"])


# 【第 12 週 P3 Retrieval】先從教材庫取出這次出題的範圍，後面拿來檢查「題目有沒有超出範圍」
def _scope(material_id: Optional[str], range: str) -> str:
    if not material_id:
        return ""
    with db_session() as db:
        text = material_text(load_material(db, material_id))
    if range.strip():
        r = select_range(text, range)
        if not r.text:
            raise fail(RANGE_NOT_FOUND, f"教材裡找不到「{'、'.join(r.missing) or range}」", "先用 library 的 list_lessons 看有哪幾課")
        return r.text
    return text


# 【System 2】程式檢查，不呼叫 AI：AI 說錯也擋得住（_meta.checked_by = program）
@guard.tool(mcp, roles=TEACHER)
def validate_question(stem: str, options: List[str], answer: Union[str, List[str]], ctx: Context, explanation: str = "",
                      q_type: str = "single", material_id: Optional[str] = None, range: str = "") -> dict:
    """System 2 檢查一題選擇題（程式檢查，不用 AI）：選項不重複、答案存在且唯一、
    解析沒有把未標示的選項也說成對的；有給 material_id 時，再檢查題目提到的詞和答案是否在教材範圍（range）內。
    answer 填字母，例如 "B"；多選題填 ["A","C"] 並把 q_type 設成 multiple。"""
    with guard.check(ctx):
        if q_type not in ("single", "multiple"):
            raise fail(INVALID_PARAMS, "validate_question 目前只檢查選擇題（single、multiple）")
        if len(options) < 2:
            raise fail(INVALID_PARAMS, "選項至少要 2 個")
        result = check_question(stem, options, answer, explanation, q_type, _scope(material_id, range))
    return {**result, **meta("questions", checked_by="program")}


# 【第 12 週 P3 RAG 生成】依教材範圍出題 → 每一題都跑 check_question → 回傳通過／失敗數
@guard.tool(mcp, roles=TEACHER, read_only=False, idempotent=False)
def generate_questions(material_id: str, range: str, ctx: Context, count: int = 5, subject: Optional[str] = None,
                       grade: Optional[str] = None, difficulty: int = 2) -> dict:
    """依教材的某個範圍出單選題，並用 validate_question 的規則逐題檢查；只有通過檢查的題目會留在題庫，沒過的列在 rejected（附原因）。
    range 必填（課次、課名或觀念），只把那部分教材交給 AI，避免像 System 1 一樣只看到被截斷的片段。
    題目會存進題庫（智能出題頁看得到）。"""
    with guard.check(ctx) as actor:
        if not range.strip():
            raise fail(INVALID_PARAMS, "range 必填", "先用 library 的 list_lessons 看有哪幾課，例如填「第3課」或「論語選」")
        if not 1 <= count <= 20:
            raise fail(INVALID_PARAMS, "count 要在 1 到 20 之間")
        scope = _scope(material_id, range)
        with db_session() as db:
            m = load_material(db, material_id, actor.id)  # 只能用自己的教材出題
            req = ExamGenerateReq(subject=subject or m.subject, grade=grade or m.grade, topic=range, questionCount=count,
                                  documentContext=m.content, materialRange=range, difficultyLevel=difficulty,
                                  questionTypes=[{"type": "single", "count": count}])
            skipped: List[dict] = []
            exam_svc = ExamService()   # 每次出題各自一份，多位老師同時出題時不會互相干擾
            exam_svc.teacher_id = actor.id
            try:
                saved = exam_svc.generate_and_save(req, db, skipped)  # 重複題在存之前就擋掉了（skipped）
            except Exception as e:
                raise fail(AI_FAILED, "AI 出題失敗：" + user_message(e, "請稍後再試。"), "稍後再試一次，或減少題數")
            out = []
            for e in saved:
                q = {"id": str(e.id), "stem": e.stem_text, "options": e.options_data or [], "answer": e.answer_text,
                     "explanation": e.explanation_text}
                q["validation"] = check_question(q["stem"] or "", q["options"], q["answer"] or "", q["explanation"] or "",
                                                 "single", scope)
                out.append(q)
            mark_duplicates(out)
            # 【System 2】檢查沒過（有 error）的題目不留在題庫：從資料庫刪掉，改列在 rejected 告訴老師原因
            # （期中 Verification：System 1 標了「可能重複」還是存進去）
            rejected = [q for q in out if not q["validation"]["valid"]]
            for q in rejected:
                row = next((e for e in saved if str(e.id) == q["id"]), None)
                if row is not None:
                    db.delete(row)
                q["reasons"] = [c["detail"] or c["rule"] for c in q["validation"]["checks"] if c["level"] == "error"]
                q["id"] = None
            db.commit()
    kept = [q for q in out if q["validation"]["valid"]]
    rejected += [{"id": None, "stem": x["stem"], "reasons": [x["reason"]]} for x in skipped]
    return {"questions": kept, "passed": len(kept), "failed": len(rejected), "rejected": rejected,
            **meta("questions", scope_chars=len(scope), model=exam_svc.ai.provider, saved_only_valid=True)}


def _weak_topics(db, student_id: str, subjects: Optional[List[str]]) -> List[str]:
    q = db.query(AttemptEntity).filter(AttemptEntity.student_id == student_id)
    if subjects is not None:
        q = q.filter(AttemptEntity.subject.in_(subjects))
    counts: dict = {}
    for a in q.all():
        for t in a.wrong_topics or []:
            counts[t] = counts.get(t, 0) + 1
    return [t for t, _ in sorted(counts.items(), key=lambda kv: -kv[1])]


# 【第 11 週 P35 共享情境】讀 records 的作業紀錄（常錯觀念），再到題庫找題目；題庫沒有的列在 missing_topics
@guard.tool(mcp, roles=TEACHER + STUDENT)
def recommend_practice(ctx: Context, student_id: Optional[str] = None, count: int = 3) -> dict:
    """依學生最常錯的觀念，從題庫找練習題（題幹或主題有提到那個觀念、而且通過檢查的題目）。
    題庫裡還沒有的觀念會列在 missing_topics，可以用 generate_questions 出新題。學生本人呼叫時可以不填 student_id。"""
    with guard.check(ctx) as actor, db_session() as db:
        if not 1 <= count <= 10:
            raise fail(INVALID_PARAMS, "count 要在 1 到 10 之間")
        if actor.role == "student" and not student_id:
            me = student_of(db, actor)
            student_id = me.id if me else "-"
        topics = _weak_topics(db, student_id, visible_subjects(db, actor, student_id))[:count]
        # 題庫只找這位學生的老師出的題（老師：自己出的；學生：教自己的老師出的）
        from .library import _owners
        owners = _owners(db, actor)
        questions, missing = [], []
        for t in topics:
            row = (db.query(ExamEntity)
                   .filter(ExamEntity.is_valid.isnot(False), ExamEntity.teacher_id.in_(owners),
                           (ExamEntity.stem_text.contains(t)) | (ExamEntity.topic.contains(t)))
                   .order_by(ExamEntity.created_at.desc()).first())
            if row:
                questions.append({"id": str(row.id), "topic": t, "stem": row.stem_text, "options": row.options_data or []})
            else:
                missing.append(t)
    return {"student_id": student_id, "topics": topics, "questions": questions, "missing_topics": missing,
            **meta("questions", based_on="records.attempts")}


if __name__ == "__main__":
    from .seed import init_db
    init_db()
    mcp.run()  # stdio
