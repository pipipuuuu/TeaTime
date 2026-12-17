# ======================================================================
# 檔案：backend-py/models.py
# 這是什麼：資料庫的資料表定義（SQLAlchemy ORM）。每個 class 就是一張表。
#   上半部：智能出題原本就有的表（materials 教材、exam_entities 題目）
#   下半部：三端共用、由 MCP server 管理的表（老師、學生、師生關係、邀請、課程、作業成績、上課紀錄、
#          學生問題、繳費、家長訊息、稽核紀錄、Google 日曆連結）
# 資料庫預設是 SQLite（backend-py/teatime.db），也可以換 PostgreSQL（見 database.py）。
# 對應課程（PPT）：
#   【第 12 週 P15】MCP 標準化的是「介面」，不是資料庫：資料庫換了，client 不用改
#   【第 9 週 P36】audit_logs：稽核紀錄表
# ======================================================================
import uuid
from datetime import datetime
from sqlalchemy import BigInteger, Column, String, Integer, Boolean, DateTime, Text, JSON, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from database import Base


# PostgreSQL 用原本的 UUID / JSONB；SQLite 自動改用通用型別
def UUID(as_uuid=True):
    return Uuid(as_uuid=as_uuid)


JSONB = JSON().with_variant(JSONB(), "postgresql")


class MaterialEntity(Base):
    __tablename__ = "materials"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    # 哪位老師的教材：每位老師只看得到自己上傳／匯入的（舊資料是 NULL，啟動時用排課紀錄補上）
    teacher_id = Column(String(40), nullable=True, index=True)
    filename = Column(String(500), nullable=False)
    subject = Column(String(50), nullable=True)
    grade = Column(String(50), nullable=True)
    content = Column(Text, nullable=True)
    file_size = Column(Integer, nullable=True)
    created_at = Column(DateTime, default=datetime.now)
    # source="drive"：檔案留在老師的 Google 雲端，這裡只記檔案 ID，不存內容（content 是空的）。
    # 要用的時候由老師的瀏覽器用自己的授權從 Drive 下載，讀完就丟。
    source = Column(String(10), nullable=True, default="upload")
    drive_file_id = Column(String(200), nullable=True)
    mime_type = Column(String(200), nullable=True)
    # 原始檔（PDF／圖片）存的檔名，例如 3f2a…c1.pdf；存在 Supabase Storage 或本機 uploads（見 services/file_store.py）
    file_name = Column(String(100), nullable=True)
    # 類別：material＝一般教材（課本、講義、習作）；exam＝考卷（老師自己的、系統出題存的、其他 AI 出的）。
    # NULL＝舊資料，列教材時從檔名猜一次再存起來
    kind = Column(String(10), nullable=True)
    # 從「出題」存成考卷時一起存的答案卡（和備課 sections 同格式），備課選這份考卷就直接帶入，不用再找題目
    answer_key = Column(JSON, nullable=True)


class ExamEntity(Base):
    __tablename__ = "exam_entities"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), nullable=True)
    # 哪位老師出的題：智能出題的題庫每位老師只看得到自己的（舊資料是 NULL，誰都看不到）
    teacher_id = Column(String(40), nullable=True, index=True)
    title = Column(String, nullable=True)
    subject = Column(String(50), nullable=True)
    grade = Column(String(50), nullable=True)
    topic = Column(String(200), nullable=True)
    question_count = Column(Integer, nullable=True)
    difficulty_level = Column(Integer, nullable=True)
    bloom_level = Column(String(50), nullable=True)
    batch_id = Column(UUID(as_uuid=True), nullable=True)
    question_type = Column(String(20), nullable=True)
    stem_text = Column(Text, nullable=True)
    options_data = Column(JSONB, nullable=True)
    answer_text = Column(String(2000), nullable=True)
    answers_data = Column(JSONB, nullable=True)
    explanation_text = Column(Text, nullable=True)
    points = Column(Integer, nullable=True)
    is_valid = Column(Boolean, nullable=True)
    batch_order = Column(Integer, nullable=True)
    content = Column(JSONB, nullable=True)
    feedback_log = Column(JSONB, nullable=True)
    created_at = Column(DateTime, default=datetime.now)
    updated_at = Column(DateTime, default=datetime.now, onupdate=datetime.now)


class FigureCacheEntity(Base):
    """讀圖出題看過的教材頁面：同一份檔案（doc_key＝檔案內容的 SHA-256）的同一頁不用再花 Gemini 額度看一次。
    figures 是這頁的圖 [{box_2d, kind, description}]，空陣列＝這頁看過了、沒有可以出題的圖。"""
    __tablename__ = "figure_cache"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    doc_key = Column(String(80), index=True, nullable=False)
    page = Column(Integer, nullable=False)
    figures = Column(JSONB, nullable=True)
    created_at = Column(DateTime, default=datetime.now)


# ───────────────────────── 三端共用的資料（MCP server 管） ─────────────────────────
# 老師和學生是多對多：一個學生可以有好幾位家教，每段關係記著是哪一科（EnrollmentEntity）。


class TeacherEntity(Base):
    __tablename__ = "teachers"

    id = Column(String(20), primary_key=True)
    name = Column(String(50), nullable=False)
    email = Column(String(200), nullable=True, unique=True)


class StudentEntity(Base):
    """學生基本資料（Learning Records server 管）。account 是學生登入星星助教用的 Gmail。"""
    __tablename__ = "students"

    id = Column(String(40), primary_key=True)
    name = Column(String(50), nullable=False)
    grade = Column(String(20), nullable=True)
    school = Column(String(100), nullable=True)
    account = Column(String(200), nullable=True, index=True)
    parent_name = Column(String(50), nullable=True)
    parent_line_linked = Column(Boolean, default=False)
    parent_line_user_id = Column(String(64), nullable=True)  # 家長綁定後的 LINE userId（傳訊息用）
    line_bind_code = Column(String(10), nullable=True)       # 老師產生的綁定碼，家長在 LINE 輸入
    line_bind_expires = Column(DateTime, nullable=True)      # 綁定碼到期時間（UTC）
    note = Column(Text, nullable=True)


class EnrollmentEntity(Base):
    """哪位老師教哪位學生哪一科。老師只看得到自己教的學生和科目（第 9 週情境式授權）。"""
    __tablename__ = "enrollments"

    id = Column(Integer, primary_key=True, autoincrement=True)
    teacher_id = Column(String(20), nullable=False, index=True)
    student_id = Column(String(40), nullable=False, index=True)
    subject = Column(String(50), nullable=False)
    created_at = Column(DateTime, default=datetime.now)


class InviteEntity(Base):
    """老師寄給學生的邀請。學生在星星助教按「接受」後才建立 Enrollment。"""
    __tablename__ = "invites"

    id = Column(String(40), primary_key=True)
    teacher_id = Column(String(20), nullable=False, index=True)
    student_account = Column(String(200), nullable=False, index=True)
    student_name = Column(String(50), nullable=False)
    grade = Column(String(20), nullable=True)
    school = Column(String(100), nullable=True)
    subjects = Column(JSON, nullable=False, default=list)
    parent_name = Column(String(50), nullable=True)
    status = Column(String(20), nullable=False, default="pending")  # pending / accepted / declined
    student_id = Column(String(40), nullable=True)  # 接受後連到哪個學生
    created_at = Column(DateTime, default=datetime.now)
    answered_at = Column(DateTime, nullable=True)


class ClassEntity(Base):
    """一堂課（Calendar server 管）。時間一律存 UTC。"""
    __tablename__ = "classes"

    id = Column(String(40), primary_key=True)
    teacher_id = Column(String(20), nullable=True, index=True)
    student_id = Column(String(40), nullable=False, index=True)
    subject = Column(String(50), nullable=False)
    title = Column(String(200), nullable=True)
    start_at = Column(DateTime, nullable=False, index=True)
    end_at = Column(DateTime, nullable=False)
    mode = Column(String(10), default="online")
    material_id = Column(String(40), nullable=True)
    location = Column(String(200), nullable=True)  # 實體課的上課地點
    no_material = Column(Boolean, default=False)  # 老師排課時選「不用教材」（例如螢幕分享），今日課程就不提醒選教材
    created_at = Column(DateTime, default=datetime.now)
    # 老師排課後學生看過「新課程通知」沒：False＝還沒看（星星助教首頁會出現通知）；舊資料是 NULL，當成看過
    student_seen = Column(Boolean, nullable=True)


class ClassPrepEntity(Base):
    """一堂課的備課（Calendar server 管）：考卷、老師的詳解版、答案卡、這堂課星星助教要做的事，和隨堂練習的結果。
    答案和詳解只有老師拿得到；學生在課堂上只會收到題號和題型（老師那邊對答案）。"""
    __tablename__ = "class_preps"

    class_id = Column(String(40), primary_key=True)
    teacher_id = Column(String(20), nullable=False, index=True)
    data = Column(JSON, nullable=False, default=dict)      # 考卷、詳解版、答案卡（sections）、options
    results = Column(JSON, nullable=True)                  # 隨堂練習結果（學生的答案、對錯、分數）
    updated_at = Column(DateTime, default=datetime.utcnow)  # UTC


class AttemptEntity(Base):
    """一次作業的成績。分數由星星助教用程式對答案算出來，再用 records/record_attempt 寫進來。"""
    __tablename__ = "attempts"

    id = Column(Integer, primary_key=True, autoincrement=True)
    student_id = Column(String(40), nullable=False, index=True)
    subject = Column(String(50), nullable=False)
    unit = Column(String(200), nullable=False)
    score = Column(Integer, nullable=False)
    wrong_topics = Column(JSON, nullable=False, default=list)
    source = Column(String(30), default="star-tutor")
    taken_at = Column(DateTime, default=datetime.utcnow, index=True)  # UTC


class StudentQuestionEntity(Base):
    """學生記下來、下堂課要問老師的問題。上課前一天（開課前 24 小時）才會一起出現在老師那邊。時間存 UTC。"""
    __tablename__ = "student_questions"

    id = Column(String(40), primary_key=True)
    student_id = Column(String(40), nullable=False, index=True)
    teacher_id = Column(String(20), nullable=False, index=True)
    text = Column(Text, nullable=False)
    created_at = Column(DateTime, nullable=False)


class ClassSessionEntity(Base):
    """實際上了一堂課（按「開始上課」到「下課」）。時間存 UTC。"""
    __tablename__ = "class_sessions"

    id = Column(String(40), primary_key=True)
    class_id = Column(String(40), nullable=True)
    teacher_id = Column(String(20), nullable=False)
    student_id = Column(String(40), nullable=False, index=True)
    started_at = Column(DateTime, nullable=False)
    ended_at = Column(DateTime, nullable=True)
    note = Column(Text, nullable=True)
    # 下課後老師填的課堂回報（專心程度、理解程度、預定／實際進度、給家長的訊息、傳出去的時間）
    report = Column(JSON, nullable=True)


class PaymentEntity(Base):
    """學費紀錄。TeaTime 只做「提醒」，不經手任何金流。"""
    __tablename__ = "payments"

    id = Column(String(40), primary_key=True)
    teacher_id = Column(String(20), nullable=False, index=True)
    student_id = Column(String(40), nullable=False, index=True)
    month = Column(String(7), nullable=False)  # YYYY-MM
    amount = Column(Integer, nullable=False)
    due_at = Column(DateTime, nullable=False)  # UTC
    status = Column(String(10), nullable=False, default="unpaid")  # unpaid / paid
    reminded_at = Column(DateTime, nullable=True)


class MessageEntity(Base):
    """老師傳給家長的訊息（現在存在這裡當作 LINE 的模擬，之後接 LINE Messaging API）。"""
    __tablename__ = "parent_messages"

    id = Column(Integer, primary_key=True, autoincrement=True)
    teacher_id = Column(String(20), nullable=False, index=True)
    student_id = Column(String(40), nullable=False, index=True)
    kind = Column(String(20), nullable=False, default="message")  # message / payment
    text = Column(Text, nullable=False)
    channel = Column(String(30), default="LINE(mock)")
    sent_at = Column(DateTime, default=datetime.utcnow)
    # 家長從 LINE 傳來的訊息：from_parent=True（每位教這個學生的老師各存一筆，各自記已讀）；舊資料是 NULL＝老師傳的
    from_parent = Column(Boolean, nullable=True)
    read_at = Column(DateTime, nullable=True)


class AuditLogEntity(Base):
    """每一次 MCP 工具呼叫的稽核紀錄（第 9 週 P36–P37、P54）：誰、何時、呼叫什麼、結果、為什麼。"""
    __tablename__ = "audit_logs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    at = Column(DateTime, default=datetime.utcnow, index=True)
    server = Column(String(30), nullable=False)
    tool = Column(String(60), nullable=False)
    actor_role = Column(String(20), nullable=True)
    actor_id = Column(String(40), nullable=True)
    ok = Column(Boolean, nullable=False)
    approved = Column(Boolean, default=False)
    code = Column(Integer, nullable=True)
    detail = Column(Text, nullable=True)
    ms = Column(Integer, nullable=True)


class GoogleCalendarLinkEntity(Base):
    """老師連接 Google 日曆後，後端保存的長期授權（一定有 calendar.freebusy：看得到忙碌時段；
    老師有同意的話還有 calendar.events.readonly：讀得到行程的時間、標題、地點，排新學生時算交通時間用）。
    refresh token 用 TEATIME_SESSION_SECRET 衍生的金鑰加密後才存；老師按「取消連接」會向 Google 撤銷並刪除。"""
    __tablename__ = "google_calendar_links"

    teacher_id = Column(String(20), primary_key=True)
    email = Column(String(200), nullable=False)
    refresh_token_enc = Column(Text, nullable=False)
    scopes = Column(Text, nullable=True)  # 老師同意了哪些權限（空白隔開）；舊的連接沒有記，當成只有 freebusy
    created_at = Column(DateTime, default=datetime.now)


class TeacherTravelEntity(Base):
    """老師排課算交通時間用的設定（AI 助理「接新學生」用）。
    home_address：線上課在家上、那天前面沒有行程時從家裡出發；travel_mode：平常怎麼移動（transit／scooter／drive／walk）。"""
    __tablename__ = "teacher_travel"

    teacher_id = Column(String(20), primary_key=True)
    home_address = Column(String(200), nullable=True)
    travel_mode = Column(String(20), nullable=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class AssignmentEntity(Base):
    """老師發布給一位學生的課後作業。以前只存在老師瀏覽器的 localStorage，學生換一台裝置就收不到，現在存在這裡。
    題目、教學方式等完整內容放在 data（JSON，和前端的作業物件同一個格式）；常用來篩選的欄位另外拉出來。"""
    __tablename__ = "assignments"

    id = Column(String(40), primary_key=True)  # 前端產生的 ID（a + 時間戳）
    teacher_id = Column(String(20), nullable=False, index=True)
    student_id = Column(String(40), nullable=False, index=True)
    subject = Column(String(50), nullable=False)
    title = Column(String(200), nullable=False)
    start_ms = Column(BigInteger, nullable=False)  # 開放時間（毫秒時間戳，和前端一樣）
    end_ms = Column(BigInteger, nullable=False)
    data = Column(JSON, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class SubmissionEntity(Base):
    """學生在星星助教寫這份作業的紀錄（答案、對錯、和助教的錯題對話）。一份作業一筆，寫的過程中會一直更新。"""
    __tablename__ = "submissions"

    assignment_id = Column(String(40), primary_key=True)
    student_id = Column(String(40), nullable=False, index=True)
    data = Column(JSON, nullable=False)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class ExamScoreEntity(Base):
    """學校段考、模考的成績（老師登記）。和 attempts（星星助教的作業成績）分開，因為來源、滿分、意義都不一樣。"""
    __tablename__ = "exam_scores"

    id = Column(Integer, primary_key=True, autoincrement=True)
    student_id = Column(String(40), nullable=False, index=True)
    teacher_id = Column(String(20), nullable=False)  # 誰登記的（只有登記的老師能刪）
    exam_type = Column(String(10), nullable=False)   # 段考 / 模考
    exam_name = Column(String(60), nullable=False)   # 例如「國一上 第一次段考」「第二次模考」
    subject = Column(String(50), nullable=False)
    score = Column(Integer, nullable=False)
    full_score = Column(Integer, nullable=False, default=100)
    exam_date = Column(String(10), nullable=False)   # YYYY-MM-DD（考試那天，只到日期）
    created_at = Column(DateTime, default=datetime.utcnow)


class CurriculumFileEntity(Base):
    """課本單元、出版社試卷轉成的文字（快取）。原始檔放在出版社公開的 Google 雲端資料夾，
    第一次用到才下載、抽文字存在這裡，之後直接讀（curriculum/store.py）。內容不放進 git。"""
    __tablename__ = "curriculum_files"

    drive_id = Column(String(100), primary_key=True)  # Google 雲端檔案 ID
    kind = Column(String(20), nullable=False)          # textbook 課本 / exam 試卷
    name = Column(String(500), nullable=True)          # 原始檔名
    text = Column(Text, nullable=True)
    chars = Column(Integer, nullable=True)
    fetched_at = Column(DateTime, default=datetime.utcnow)
    # 抽文字的規則版本（curriculum/drive.py TEXT_VERSION）：舊版抽的（例如疊字被刪掉）下次用到時重抽
    text_version = Column(Integer, nullable=True)


class AiUsageEntity(Base):
    """付費 AI（老師提供的 atptoken）每一次呼叫花了多少：每日上限、健康檢查頁的「今天用了多少」都從這裡算。
    金額用「百萬分之一美元」存整數（1 美元＝1,000,000），避免小數誤差。"""
    __tablename__ = "ai_usage"

    id = Column(Uuid, primary_key=True, default=uuid.uuid4)
    day = Column(String(10), nullable=False, index=True)   # 台灣日期 YYYY-MM-DD（每日上限照台灣時間的一天算）
    at = Column(DateTime, default=datetime.utcnow)
    model = Column(String(80), nullable=False)
    role = Column(String(20), nullable=True)               # gen 出題／verify 驗算／review 複審／agent AI 助理
    prompt_tokens = Column(Integer, default=0)
    completion_tokens = Column(Integer, default=0)
    usd_micros = Column(BigInteger, default=0)
