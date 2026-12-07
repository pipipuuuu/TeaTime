# ======================================================================
# 檔案：backend-py/services/exam_service.py
# 這是什麼：出題的主流程：準備教材範圍 → 分批請 AI 出題 → 結構檢查（validation_service）→ 存進資料庫。
#          老師端智能出題頁和 MCP 的 questions server 都用這一份。
# 對應課程（PPT）：【第 10 週 P33】批次處理：一次請 AI 出好幾題，減少來回次數
# ======================================================================
import json
import re
import uuid
import logging
from typing import List, Optional, Callable
from datetime import datetime
from sqlalchemy.orm import Session

from models import ExamEntity
from schemas import ExamGenerateReq, ExamUpdateReq, QuestionTypeEntry
from services.ai_service import AIService
from services.prompt_service import PromptService
from services.validation_service import ValidationPipelineService, ValidationResult, similar_stem
from services.range_service import select_range
from services.scan_service import ScanService
from services.prompt_service import CONTEXT_LIMIT

logger = logging.getLogger(__name__)

CN_NUM = "一二三四五六七八九十"
MAX_RETRIES = 2
DUP_RETRIES = 2   # 重複題最多重出幾次（每次都把已出過的題目告訴 AI）
MAX_QUESTIONS = 30
BATCH_SIZE = 10


class ExamService:
    def __init__(self):
        self.ai = AIService()
        self.prompt = PromptService()
        self.validator = ValidationPipelineService()
        self.scan = ScanService()

    def _prepare_context(self, req: ExamGenerateReq) -> ExamGenerateReq:
        """有填出題範圍：只取那幾課／那個觀念；沒填：把整份教材濃縮成約 4000 字（舊行為）。"""
        doc = req.documentContext or ""
        if not doc.strip():
            return req
        if req.materialRange and req.materialRange.strip():
            r = select_range(doc, req.materialRange)
            if not r.text:
                raise ValueError(f"教材裡找不到「{'、'.join(r.missing) or req.materialRange}」，請確認課次或課名")
            ctx = r.text if len(r.text) <= CONTEXT_LIMIT else self.scan._smart_extract(r.text, CONTEXT_LIMIT)
            logger.info("出題範圍：%s → %d 字（找不到：%s）", r.found, len(ctx), r.missing)
        else:
            ctx = self.scan._smart_extract(doc)
        return req.model_copy(update={"documentContext": ctx})

    # ── 公開 API ─────────────────────────────────────────────────────────────

    def get_all_exams(self, db: Session) -> List[ExamEntity]:
        return db.query(ExamEntity).order_by(ExamEntity.created_at.desc()).all()

    def get_exam_by_id(self, exam_id: uuid.UUID, db: Session) -> ExamEntity:
        exam = db.query(ExamEntity).filter(ExamEntity.id == exam_id).first()
        if not exam:
            raise ValueError("題目不存在")
        return exam

    def generate_and_save(self, req: ExamGenerateReq, db: Session, skipped: Optional[List[dict]] = None) -> List[ExamEntity]:
        """出題並存進題庫。和前面重複、重出一次還是重複的題目不會存，原因記在 skipped。"""
        results: List[ExamEntity] = []
        self.ai.last_error = None
        self._do_generate(req, results, lambda cur, tot: None, db, skipped if skipped is not None else [])
        self._raise_if_nothing(results)
        return results

    def _raise_if_nothing(self, results: List[ExamEntity]):
        # 一題都沒出成功時，把 AI 服務的錯誤原因告訴老師，而不是只顯示 0 題
        if not results and self.ai.last_error:
            raise ValueError(f"出題失敗：{self.ai.last_error}")

    def generate_with_progress(
        self,
        req: ExamGenerateReq,
        progress_cb: Callable[[str, dict], None],
        db: Session,
    ):
        results: List[ExamEntity] = []
        try:
            def on_progress(cur: int, tot: int):
                progress_cb("progress", {"current": cur, "total": tot})

            self.ai.last_error = None
            skipped: List[dict] = []
            self._do_generate(req, results, on_progress, db, skipped)
            self._raise_if_nothing(results)
            progress_cb("done", {"saved": len(results), "skipped": skipped})
        except Exception as e:
            progress_cb("error", {"message": str(e)})

    def update_exam(self, exam_id: uuid.UUID, req: ExamUpdateReq, db: Session) -> ExamEntity:
        exam = self.get_exam_by_id(exam_id, db)
        if req.title is not None:
            exam.title = req.title
        if req.bloomLevel is not None:
            exam.bloom_level = req.bloomLevel
        if req.difficultyLevel is not None:
            exam.difficulty_level = req.difficultyLevel
        if req.content is not None:
            exam.content = req.content
        exam.updated_at = datetime.now()
        db.commit()
        db.refresh(exam)
        return exam

    def delete_exam(self, exam_id: uuid.UUID, db: Session):
        exam = self.get_exam_by_id(exam_id, db)
        db.delete(exam)
        db.commit()

    def suggest_improvement(self, exam_id: uuid.UUID, db: Session) -> str:
        exam = self.get_exam_by_id(exam_id, db)
        q_type = exam.question_type or "single"
        ans = exam.answer_text
        if q_type == "multiple" and exam.answers_data:
            ans = "、".join(exam.answers_data)
        return self.ai.suggest_improvement(
            q_type, exam.stem_text, exam.options_data, ans, exam.explanation_text
        )

    # ── 核心生成邏輯 ─────────────────────────────────────────────────────────

    # 【System 2】存進題庫之前先比對：和這次已經存的題目重複就不存（期中 Verification 國文 Case 2）
    @staticmethod
    def _duplicate_of(exam: ExamEntity, results: List[ExamEntity]) -> Optional[int]:
        for k, prev in enumerate(results):
            if exam.stem_text and prev.stem_text and similar_stem(exam.stem_text, prev.stem_text):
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
        req = self._prepare_context(req)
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
                    dup = self._duplicate_of(exam, results)
                    if dup:
                        # 重出一題換掉；還是重複就不存，告訴老師少了幾題
                        logger.warning("第 %d 題和第 %d 題重複，重出一次", global_idx, dup)
                        again = self._fallback_single(req, q_type, batch_start, 1, global_idx)[0]
                        if not self._is_mock(again):
                            exam = self._build_exam(req, again, self.validator.run_pipeline(again, q_type),
                                                    q_type, type_entry.points, global_idx, total, batch_id)
                            dup = self._duplicate_of(exam, results)
                        if dup or self._is_mock(again):
                            skipped.append({"order": global_idx, "stem": exam.stem_text, "reason": f"和第 {dup or '前面'} 題重複，重出一次還是重複，沒有存"})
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

    def _batch_with_retry(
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

    def _fallback_single(
        self, req: ExamGenerateReq, q_type: str, batch_start: int, count: int, global_start: int,
        sub_type: Optional[str] = None, avoid_stems: Optional[List[str]] = None, context: Optional[str] = None,
    ) -> List[str]:
        """逐題出題。avoid_stems：已經出過的題幹（補重複題用）；context：改用這段材料出題（題組的共用題材）。"""
        system_prompt = self.prompt.build_system_prompt(req.subject or "", req.grade or "", q_type)
        schema = self.prompt.get_response_schema(q_type)
        results = []
        for i in range(count):
            user_prompt = self.prompt.build_user_prompt(
                req.subject or "", req.grade or "", req.topic or "",
                batch_start + i, context if context else req.documentContext, q_type,
                req.difficultyLevel, req.bloomTarget, sub_type, avoid_stems,
            )
            raw = self.ai.generate_question(
                system_prompt, user_prompt,
                req.subject or "", req.topic or "", global_start + i, q_type, schema,
            )
            results.append(raw)
        return results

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
        batch_id = uuid.uuid4()
        idx = 0

        def save(ai_response, q_type, points, extra, sub_type=None, context=None):
            exam = self._build_exam(req, ai_response, self.validator.run_pipeline(ai_response, q_type),
                                    q_type, points, idx, total, batch_id)
            exam.content = {**(exam.content or {}), **extra}
            dup = self._duplicate_of(exam, results)
            # 【System 2】重複題不存，改重出一題補上，讓題數符合老師的設定。
            # 重出時把已經出過的題幹告訴 AI；題組的小題用該組的共用題材重出，題目才會接得上題材。
            tries = 0
            while dup and tries < DUP_RETRIES:
                tries += 1
                logger.warning("第 %d 題和第 %d 題重複，第 %d 次重出", idx, dup, tries)
                avoid = [r.stem_text for r in results if r.stem_text] + ([exam.stem_text] if exam.stem_text else [])
                again = self._fallback_single(req, q_type, idx, 1, idx, sub_type, avoid, context)[0]
                if self._is_mock(again):
                    break
                exam = self._build_exam(req, again, self.validator.run_pipeline(again, q_type),
                                        q_type, points, idx, total, batch_id)
                exam.content = {**(exam.content or {}), **extra}
                dup = self._duplicate_of(exam, results)
            if dup:
                skipped.append({"order": idx, "stem": exam.stem_text,
                                "reason": f"和第 {dup} 題重複，重出 {tries} 次還是重複，沒有存"})
                return
            db.add(exam)
            db.commit()
            db.refresh(exam)
            results.append(exam)

        for si, sec in enumerate(sections):
            if idx >= MAX_QUESTIONS:
                return
            q_type = sec.type or "single"
            sec_title = f"{CN_NUM[si] if si < len(CN_NUM) else si + 1}、{sec.title or self.prompt.type_label(q_type)}"
            base = {"section_order": si + 1, "section_title": sec_title}

            if sec.kind == "group":
                label = self.prompt.group_label(sec.groupType, sec.title)
                for g, size in enumerate(self._group_sizes(sec)):
                    size = min(size, MAX_QUESTIONS - idx)
                    if size <= 0:
                        return
                    gr = self._group_with_retry(req, sec, [q_type] * size, idx + 1,
                                                [r.stem_text for r in results if r.stem_text])
                    group_id = str(uuid.uuid4())
                    for i in range(size):
                        idx += 1
                        q = gr[1][i] if gr and i < len(gr[1]) else None
                        if not q or self._is_mock(q):
                            logger.warning("%s 第 %d 組第 %d 小題生成失敗，略過", sec_title, g + 1, i + 1)
                            callback(idx, total)
                            continue
                        save(q, q_type, sec.points, {**base, "group_id": group_id, "group_label": label,
                                                     "group_index": g + 1, "group_order": i + 1,
                                                     "group_size": size, "group_context": gr[0]},
                             context=gr[0])
                        callback(idx, total)
            else:
                remaining, batch_start = sec.count, 1
                while remaining > 0 and idx < MAX_QUESTIONS:
                    n = min(remaining, self.ai.batch_size, MAX_QUESTIONS - idx)
                    for q in self._batch_with_retry(req, q_type, batch_start, n, idx + 1, sec.subType,
                                                    [r.stem_text for r in results if r.stem_text]):
                        idx += 1
                        if self._is_mock(q):
                            callback(idx, total)
                            continue
                        save(q, q_type, sec.points, base, sub_type=sec.subType)
                        callback(idx, total)
                    remaining -= n
                    batch_start += n
            logger.info("大題完成：%s", sec_title)

    def _group_with_retry(self, req: ExamGenerateReq, sec, item_types: List[str], global_start: int,
                          avoid_stems: Optional[List[str]] = None):
        """出一組題組：回傳 (共用題材, [小題 JSON...])，失敗回傳 None"""
        system_prompt = self.prompt.build_group_system_prompt(req.subject or "", req.grade or "")
        user_prompt = self.prompt.build_group_user_prompt(
            req.subject or "", req.grade or "", req.topic or "", sec.groupType, sec.subType, sec.title,
            item_types, req.documentContext, req.bloomTarget, concise=self.ai.provider == "cloudflare",
            avoid_stems=avoid_stems,
        )
        schema = self.prompt.get_group_schema()
        for attempt in range(MAX_RETRIES + 1):
            raw = self.ai.generate_batch(system_prompt, user_prompt, req.subject or "", req.topic or "",
                                         global_start, len(item_types), "single", schema)
            try:
                data = json.loads(self._extract_json(raw))
                ctx, arr = (data.get("context") or "").strip(), data.get("questions") or []
                if ctx and isinstance(arr, list) and len(arr) >= len(item_types):
                    return ctx, [json.dumps(q, ensure_ascii=False) for q in arr]
                logger.warning("題組第 %d 次：題材為空或小題數不足（%d/%d）", attempt + 1, len(arr), len(item_types))
            except Exception as e:
                logger.warning("題組第 %d 次解析失敗：%s", attempt + 1, e)
        return None

    def _stem_of(self, raw: str) -> str:
        try:
            return (json.loads(self._extract_json(raw)).get("stem") or "").strip()
        except Exception:
            return ""

    def _parse_batch(self, raw: str) -> List[str]:
        try:
            clean = self._extract_json(raw)
            data = json.loads(clean)
            arr = data.get("questions", [])
            if not isinstance(arr, list) or not arr:
                return []
            return [json.dumps(q, ensure_ascii=False) for q in arr]
        except Exception as e:
            logger.warning("批次 JSON 解析失敗：%s", e)
            return []

    # ── ExamEntity 建構 ──────────────────────────────────────────────────────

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
        return "_isDemo" in response or "Mock 示範題" in response
