# ======================================================================
# 檔案：backend-py/mcp_servers/security.py
# 這是什麼：每一次 MCP 工具呼叫都會經過的「安全閘門」（ToolGuard）。
#          檢查順序：你是誰 → 你的角色能不能用這個工具 → 寫入動作老師核准了沒 → 有沒有呼叫太頻繁 → 執行 → 寫稽核紀錄
# 怎麼讀：先看 ToolGuard.tool()（註冊工具時宣告誰能用）→ ToolGuard.check()（每次呼叫的檢查流程）
#        → 最下面的 visible_subjects()（「這筆資料是不是你的」）
# 對應課程（PPT）：
#   【第 5 週 P27–P31】安全介面：稽核、限流、身分驗證；P31 用 _meta 傳身分
#   【第 9 週 P18–P21】三種授權模型：RBAC（角色）＋ 情境式授權（看資料歸屬）
#   【第 9 週 P24、P53–P54】情境式政策＋稽核日誌（老師範例 code 的 evaluate_and_log）
#   【第 9 週 P36–P37】稽核與日誌：每一次呼叫都留下誰、什麼時候、成功或失敗
#   【第 10 週 P16】不可預測的負載：限流保護 server
#   【第 6 週 P4、P20】可發現性、角色存取提示：誰能用、要不要核准，寫在工具的 _meta，client 用 tools/list 就看得到
# ======================================================================
"""每個 MCP 工具呼叫都會經過的檢查（第 9 週：RBAC、情境式授權、稽核；第 10 週：限流）。

呼叫者是誰、老師按過核准沒有，都放在請求的 _meta 裡（第 5 週 P31：auth context 用 _meta 傳）：
    {"teatime/actor": {"role": "teacher", "id": "t01"},
     "teatime/approved": true,
     "teatime/intent": "老師問：王大同最近表現如何"}

用法：
    guard = ToolGuard("records")

    @guard.tool(mcp, roles=TEACHER)
    def list_students(ctx: Context) -> dict:
        with guard.check(ctx) as actor, db_session() as db:
            ...

身分以 Google 登入後拿到的登入憑證為準（_meta 的 teatime/session，見 identity.py）：
簽名驗過才用憑證裡的身分，瀏覽器自己寫的 teatime/actor 會被忽略。
沒有憑證的請求（訪客示範）只在 TEATIME_ALLOW_DEMO_ACTOR 沒有設成 0 時才接受。
"""
import json
import logging
import os
import time
from collections import defaultdict, deque
from contextlib import contextmanager
from dataclasses import dataclass, field

from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ToolError

from models import AuditLogEntity, EnrollmentEntity, StudentEntity

from .common import APPROVAL_REQUIRED, FORBIDDEN, RATE_LIMITED, db_session, fail
from .identity import SESSION_KEY, demo_actor_allowed, verify_session

# 【第 5 週 P31】身分、核准、意圖都放在 MCP 請求的 _meta 裡傳過來（和老師範例把 API Key 放 _meta 一樣）
ACTOR_KEY = "teatime/actor"
APPROVED_KEY = "teatime/approved"
INTENT_KEY = "teatime/intent"

# 【第 9 週 P20 RBAC】三種角色
TEACHER, STUDENT, PARENT = ("teacher",), ("student",), ("parent",)
RATE_LIMIT_PER_MINUTE = 60


# 呼叫者（actor）：從 _meta 解析出來的「現在是誰在呼叫」
@dataclass(frozen=True)
class Actor:
    role: str                     # teacher / student / parent
    id: str                       # 老師 id、學生帳號、家長 id
    student_id: str | None = None  # 家長：自己的孩子；學生：自己（接受邀請後才有）
    accounts: tuple = field(default=())  # 學生的帳號和 Email，用來比對邀請


@dataclass(frozen=True)
class Policy:
    roles: tuple
    approval: bool


# 【第 9 週 P10 身分驗證】從 _meta 找出呼叫者。
# 優先相信「有簽名的登入憑證」；沒有憑證才看是不是允許訪客示範身分。
def actor_from_meta(meta) -> Actor | None:
    meta = meta or {}
    raw = meta.get(ACTOR_KEY)
    # Google 登入過的人：憑證可以放在 _meta 最外層，或放在 actor 裡（AI 助理轉交時）
    token = meta.get(SESSION_KEY) or (raw or {}).get("session")
    if token:
        verified = verify_session(token)
        if not verified:
            return None  # 憑證是假的或過期了：當成不知道是誰，不退回去相信瀏覽器寫的身分
        email = verified.get("email") or ""
        return Actor(role=verified["role"], id=str(verified["id"]), student_id=verified.get("student_id"),
                     accounts=(email.lower(),) if email else ())
    if not demo_actor_allowed():
        return None
    if not raw:
        # 用 stdio 單獨跑（Claude Desktop、MCP Inspector）時沒有 _meta，可以用環境變數指定身分，例如 teacher:t01
        role, _, ident = os.getenv("TEATIME_ACTOR", "").partition(":")
        raw = {"role": role, "id": ident} if role and ident else None
    if not raw or raw.get("role") not in ("teacher", "student", "parent") or not raw.get("id"):
        return None
    accounts = tuple(a.strip().lower() for a in (raw.get("account"), raw.get("email")) if a and a.strip())
    return Actor(role=raw["role"], id=str(raw["id"]), student_id=raw.get("student_id"), accounts=accounts)


class ToolGuard:
    """一個 server 一個：登記每個工具誰能用、要不要核准；呼叫時檢查、限流、寫稽核紀錄。"""

    def __init__(self, server: str):
        self.server = server
        self.policies: dict[str, Policy] = {}
        self._calls: dict[str, deque] = defaultdict(deque)

    # 【第 6 週 P4 可發現性、P20 操作提示】註冊工具時一起宣告：
    #   - annotations：MCP 規範的提示（唯讀？可重複呼叫？會刪資料？）
    #   - _meta：誰能用（teatime/roles）、要不要老師核准（teatime/requiresApproval）
    # 這些都會出現在 tools/list 的回應裡，client 和 AI 不用另外維護一份權限表。
    def tool(self, mcp, *, roles: tuple, approval: bool = False, read_only: bool = True,
             idempotent: bool = True, destructive: bool = False):
        """註冊工具。annotations 用 MCP 規範的提示；誰能用、要不要核准放在工具的 _meta，
        client 用 tools/list 就看得到（第 6 週 P4 可發現性），不用另外維護一份清單。"""
        annotations = {"readOnlyHint": read_only, "idempotentHint": idempotent}
        if not read_only:
            annotations["destructiveHint"] = destructive

        def register(fn):
            self.policies[fn.__name__] = Policy(tuple(roles), approval)
            meta = {"teatime/roles": list(roles), "teatime/requiresApproval": approval}
            return mcp.tool(annotations=annotations, meta=meta)(fn)
        return register

    # 【第 9 週 P24 情境式授權＋稽核（老師範例的 evaluate_and_log）】每一次工具呼叫的檢查流程
    @contextmanager
    def check(self, ctx: Context):
        """檢查呼叫者 → 執行工具 → 寫稽核。檢查失敗或工具丟錯，一樣會留下紀錄。"""
        rc = ctx.request_context
        tool = (rc.params or {}).get("name", "?")
        policy = self.policies[tool]
        actor = actor_from_meta(rc.meta)
        approved = bool((rc.meta or {}).get(APPROVED_KEY))
        intent = str((rc.meta or {}).get(INTENT_KEY) or "")[:300]
        started = time.perf_counter()
        error: ToolError | None = None
        try:
            if actor is None:
                raise fail(FORBIDDEN, "不知道是誰在呼叫，或登入已經過期",
                           f"請重新用 Google 登入（_meta 帶 {SESSION_KEY}）；訪客示範可帶 {ACTOR_KEY}")
            # 【第 9 週 P20 RBAC】角色不對就擋
            if actor.role not in policy.roles:
                raise fail(FORBIDDEN, f"角色「{actor.role}」不能呼叫 {tool}", "這個工具只給 " + "、".join(policy.roles) + " 用")
            # 【第 6 週 P9 使用者同意、第 7 週 P31 Host 端確認】寫入動作要老師按過「核准」才能執行
            if policy.approval and not approved:
                raise fail(APPROVAL_REQUIRED, f"{tool} 需要老師核准後才能執行", "先讓老師看過內容並按核准")
            self._enforce_limit(actor)
            yield actor
        except ToolError as e:
            error = e
            raise
        except Exception as e:  # 非預期的錯誤也要記下來（原始內容寫進後端紀錄，畫面只顯示一句話）
            logging.getLogger(__name__).exception("MCP 工具 %s 發生非預期的錯誤", tool)
            error = ToolError(json.dumps({"code": -32603, "message": "系統發生問題，請稍後再試。"}, ensure_ascii=False))
            raise error from e
        # 【第 9 週 P36 稽核】不管成功、失敗、被擋，都會寫一筆稽核紀錄
        finally:
            self._audit(tool, actor, approved, intent, error, started)

    # 【第 10 週 P16、第 5 週 P30-B 速率限制】滑動視窗限流：最近 60 秒內超過 60 次就擋
    def _enforce_limit(self, actor: Actor) -> None:
        """每個人每分鐘最多 60 次（第 10 週：保護 server，也避免 AI 迴圈一直呼叫）。"""
        q, now = self._calls[f"{actor.role}:{actor.id}"], time.monotonic()
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= RATE_LIMIT_PER_MINUTE:
            raise fail(RATE_LIMITED, "呼叫太頻繁了", "等一分鐘再試")
        q.append(now)

    # 【第 9 週 P36–P37 稽核日誌】寫進資料庫的 audit_logs 表，老師端「AI 助理 → 稽核紀錄」看得到
    def _audit(self, tool, actor, approved, intent, error, started) -> None:
        code, detail = None, intent
        if error is not None:
            try:
                body = json.loads(str(error))
                code, detail = body.get("code"), body.get("message")
            except ValueError:
                detail = str(error)
        with db_session() as db:
            db.add(AuditLogEntity(server=self.server, tool=tool, actor_role=actor.role if actor else None,
                                  actor_id=actor.id if actor else None, ok=error is None, approved=approved,
                                  code=code, detail=detail, ms=round((time.perf_counter() - started) * 1000)))
            db.commit()


# ---- 情境式授權：不只看角色，還看「這筆資料是不是你的」（第 9 週 P19–P21）----

def student_of(db, actor: Actor) -> StudentEntity | None:
    """學生本人對應到哪一筆學生資料（用帳號或 Email 找）。"""
    if actor.role != "student" or not actor.accounts:
        return None
    return db.query(StudentEntity).filter(StudentEntity.account.in_(actor.accounts)).first()


def teacher_subjects(db, teacher_id: str, student_id: str) -> list[str]:
    rows = db.query(EnrollmentEntity.subject).filter(EnrollmentEntity.teacher_id == teacher_id,
                                                     EnrollmentEntity.student_id == student_id).all()
    return [r.subject for r in rows]


# 【第 9 週 P20–P22 情境式授權】不只看角色，還看「這位學生是不是你的」：
#   老師 → 只看得到自己教的學生、自己教的科目（陳老師看不到林小明的數學）
#   學生 → 只看得到自己；家長 → 只看得到自己的孩子
def visible_subjects(db, actor: Actor, student_id: str) -> list[str] | None:
    """actor 能看這位學生哪些科目。None 代表全部（學生本人、家長）；老師只能看自己教的科目。
    看不到這位學生就丟 FORBIDDEN。"""
    if actor.role == "teacher":
        subjects = teacher_subjects(db, actor.id, student_id)
        if subjects:
            return subjects
        raise fail(FORBIDDEN, f"你沒有教學生 {student_id}", "先用 list_students 看你的學生")
    if actor.role == "student":
        me = student_of(db, actor)
        if me and me.id == student_id:
            return None
        raise fail(FORBIDDEN, "學生只能看自己的資料")
    if actor.role == "parent" and actor.student_id == student_id:
        return None
    raise fail(FORBIDDEN, "家長只能看自己孩子的資料")


def my_student_ids(db, teacher_id: str) -> list[str]:
    rows = db.query(EnrollmentEntity.student_id).filter(EnrollmentEntity.teacher_id == teacher_id).distinct().all()
    return [r.student_id for r in rows]
