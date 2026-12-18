# ======================================================================
# 檔案：backend-py/schemas.py
# 這是什麼：REST API 的請求／回應格式（Pydantic），FastAPI 用它自動檢查前端送來的資料。
#          主要給智能出題（exams）和 Word 匯出（export）用。
# ======================================================================
from __future__ import annotations
from typing import Optional, List, Any, Dict
from datetime import datetime
from uuid import UUID
from pydantic import BaseModel, ConfigDict


class QuestionTypeEntry(BaseModel):
    type: Optional[str] = "single"
    count: int = 1
    points: int = 5


class ExamSectionEntry(BaseModel):
    """試卷中的一個大題（和 Java 的 ExamSectionEntry 相同）。
    kind = single：type / subType / count / points
    kind = group ：groupType / type（小題題型）/ groupSizes（每組小題數）/ points
    """
    kind: str = "single"
    title: Optional[str] = None
    type: Optional[str] = "single"
    subType: Optional[str] = None
    count: int = 0
    groupType: Optional[str] = None
    groupSizes: Optional[List[int]] = None
    groupCount: int = 0
    itemsPerGroup: int = 0
    points: int = 2


class PageImage(BaseModel):
    """讀圖出題：教材某一頁轉成的圖片（瀏覽器用 pdf.js 轉好，base64、不含 data: 前綴）。
    data 空的：先問後端這頁看過沒有（看過的圖有存起來，不用再送圖片）"""
    page: int = 1                  # 教材的第幾頁
    data: Optional[str] = None
    mime: str = "image/jpeg"


class FigureRef(BaseModel):
    """讀圖出題：看圖步驟記下來的一張圖（出題時只給 AI 文字說明，題目用 id 指定要附哪張）"""
    id: str                        # 圖1、圖2…
    page: int
    box_2d: List[int]              # [ymin, xmin, ymax, xmax]，0–1000
    description: str
    kind: str = ""


class ExamGenerateReq(BaseModel):
    subject: Optional[str] = None
    grade: Optional[str] = None
    topic: Optional[str] = None
    questionCount: int = 5
    documentContext: Optional[str] = None
    materialRange: Optional[str] = None   # 出題範圍：第3課、論語選、一元一次方程式…
    materialParts: Optional[List[str]] = None   # 英文課本只用哪幾段出題：課文、單字、文法、習題（services/parts_service.py）
    difficultyLevel: int = 2
    bloomTarget: Optional[str] = None
    questionTypes: Optional[List[QuestionTypeEntry]] = None
    sections: Optional[List[ExamSectionEntry]] = None   # 試卷結構（出題頁的大題設定）
    styleExamples: Optional[List[str]] = None   # 命題範例（出版社試卷題目）：只學風格，存題前會檢查有沒有照抄
    contextLimit: Optional[int] = None          # 沒填出題範圍時教材濃縮到幾字（課本單元用 8000，預設約 4000）
    aiFirst: Optional[str] = None   # 先用哪個 AI：atp（老師的付費 AI）／gemini／cloudflare；不填或 auto 照後端設定
    figures: Optional[List[FigureRef]] = None      # 讀圖出題：教材裡的圖（文字說明），題目可以指定附哪一張
    syllabusPlan: Optional[List[Dict[str, Any]]] = None   # 課綱考點（plan_exam 對好的 [{code, text, focus}]）；不給就出題前自己對
    focusConcept: Optional[str] = None   # 針對弱點出題：每一題都只考這個觀念（學生分析頁勾選的常錯觀念，例如「氣候圖判讀」）
    # 國文：出版社試卷的國字注音、注釋 [{type, q, a, char, word, source}]（curriculum.store.word_bank）。
    # 字音字形、注釋題從這裡挑，存題前程式對答案
    wordBank: Optional[List[Dict[str, Any]]] = None
    # 國文閱讀題組可以用的課外文章 [{text, cite, from}]（curriculum.store.outside_texts）：題材只能從這裡挑，AI 不自己寫
    outsideTexts: Optional[List[Dict[str, Any]]] = None
    textbook: bool = False   # 教材是課本單元（documentContext 是課本內容）：國文題組不可以拿課文當題材


class ExamUpdateReq(BaseModel):
    title: Optional[str] = None
    bloomLevel: Optional[str] = None
    difficultyLevel: Optional[int] = None
    content: Optional[Dict[str, Any]] = None


class ExamOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    userId: Optional[UUID] = None
    title: Optional[str] = None
    subject: Optional[str] = None
    grade: Optional[str] = None
    topic: Optional[str] = None
    questionCount: Optional[int] = None
    difficultyLevel: Optional[int] = None
    bloomLevel: Optional[str] = None
    batchId: Optional[UUID] = None
    questionType: Optional[str] = None
    stemText: Optional[str] = None
    optionsData: Optional[List[str]] = None
    answerText: Optional[str] = None
    answersData: Optional[List[str]] = None
    explanationText: Optional[str] = None
    points: Optional[int] = None
    isValid: Optional[bool] = None
    batchOrder: Optional[int] = None
    content: Optional[Dict[str, Any]] = None
    feedbackLog: Optional[List[Dict[str, Any]]] = None
    createdAt: Optional[datetime] = None
    updatedAt: Optional[datetime] = None

    @classmethod
    def from_orm_camel(cls, obj) -> ExamOut:
        return cls(
            id=obj.id,
            userId=obj.user_id,
            title=obj.title,
            subject=obj.subject,
            grade=obj.grade,
            topic=obj.topic,
            questionCount=obj.question_count,
            difficultyLevel=obj.difficulty_level,
            bloomLevel=obj.bloom_level,
            batchId=obj.batch_id,
            questionType=obj.question_type,
            stemText=obj.stem_text,
            optionsData=obj.options_data,
            answerText=obj.answer_text,
            answersData=obj.answers_data,
            explanationText=obj.explanation_text,
            points=obj.points,
            isValid=obj.is_valid,
            batchOrder=obj.batch_order,
            content=obj.content,
            feedbackLog=obj.feedback_log,
            createdAt=obj.created_at,
            updatedAt=obj.updated_at,
        )


# ── Word export schemas ───────────────────────────────────────────────────────

class ExportSettings(BaseModel):
    paper: str = "a4"
    orientation: str = "portrait"
    marginTop: int = 25
    marginBottom: int = 25
    marginLeft: int = 30
    marginRight: int = 25
    font: str = ""
    fontSize: str = "12pt"
    lineSpacing: str = "1.5"
    schoolName: str = ""
    examTitle: str = "測驗題目卷"
    subject: str = ""
    grade: str = ""
    date: str = ""
    headerLine: bool = True
    showClassName: bool = True
    showSeatNo: bool = True
    showStudentName: bool = True
    showTotalScore: bool = False
    numberingStyle: str = "1."
    questionStartNumber: int = 1
    optionStyle: str = "A."
    optionColumns: int = 1
    optionIndentMm: int = 10
    questionSpacingPt: int = 10
    sectionTitle: str = ""
    showPoints: bool = False
    pointsPerQuestion: int = 5
    autoSections: bool = True
    openQuestionLines: int = 4
    showAnswerKey: bool = False
    footerNote: str = ""
    showPageNumber: bool = False
    pageNumberAlign: str = "center"
    twoColumnLayout: bool = False           # 題目分左右兩欄（頁首還是橫跨整頁）
    answerKeyPosition: str = "inline"       # 教師版答案：inline 每題下面／end 最後附答案表
    pointsPerType: dict = {}                # 每種題型一題幾分（大題標題用）


class ExportQuestion(BaseModel):
    type: str = "single"
    stem: Optional[str] = None
    options: Optional[List[str]] = None
    answer: Optional[str] = None
    answers: Optional[List[str]] = None
    explanation: Optional[str] = None
    solutionSteps: Optional[str] = None
    modelAnswer: Optional[str] = None
    scoringPoints: Optional[List[str]] = None
    figure: Optional[str] = None   # 讀圖出題的附圖（data:image/jpeg;base64,...）
    syllabus: Optional[str] = None   # 這題考的 108 課綱學習內容（「Db-Ⅳ-1 動物體…」，教師版才印）
    groupId: Optional[str] = None        # 題組：同一組小題 groupId 一樣
    groupContext: Optional[str] = None   # 題組的共用題材，印在第一個小題前面
    section: Optional[str] = None        # 自然科：這題在哪個大題（智能出題設定的名稱，例如「實驗／數據題組」）；沒填照題型分
    science: bool = False                # 自然科（舊欄位；題材裡「｜」的數據現在每一科都排成表格）


class WordExportReq(BaseModel):
    settings: ExportSettings = ExportSettings()
    questions: List[ExportQuestion] = []
