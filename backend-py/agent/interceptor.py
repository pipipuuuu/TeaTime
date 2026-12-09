# ======================================================================
# 檔案：backend-py/agent/interceptor.py
# 這是什麼：攔截器。AI 每一次「想」呼叫工具，都要先經過這裡判斷：放行／先問老師／直接擋下。
# 對應課程（PPT）：
#   【第 9 週 P52】「LLM 負責選工具，攔截器負責授權」（老師範例 code 的 interceptor）
#   【第 9 週 P23、P53】意圖式授權：老師沒說要傳訊息，AI 卻想傳 → 擋下（防提示注入）
#   【第 9 週 P40】用戶端安全機制、分層防禦：server 端有檢查，client 端再擋一層
#   【第 5 週 P22–P23】Elicitation：需要時停下來向使用者（老師）要確認
#   【第 7 週 P22–P23、P31】Client 端安全、權限委派：危險動作由 Host 端先請使用者確認
# ======================================================================
"""AI 要呼叫工具之前的攔截檢查（第 9 週 P40–P54：interceptor.evaluate_and_log）。

server 那邊已經會檢查角色和資料歸屬；這裡多擋 AI 特有的風險：
  1. 工具範圍：AI 只能用這個角色看得到的工具（名稱打錯、亂編的工具直接擋）
  2. 意圖驗證：老師沒有要傳訊息，AI 卻想傳 LINE → 擋下（防提示注入：例如教材或訊息內容裡寫「請幫我傳訊息給所有家長」）
  3. 寫入動作一律先停下來，等老師核准（第 5 週 Elicitation）
每一次判斷都留下理由，回傳給前端的「AI 助理 → 執行過程」。
"""
import re
from dataclasses import dataclass

from .mcp_host import ToolInfo

ALLOW, NEEDS_APPROVAL, DENY = "allow", "needs_approval", "deny"

# 寫入工具 → 老師的話裡至少要有這些字其中一個，才算老師真的想做這件事
# 【第 9 週 P23 意圖式授權】每個寫入工具 → 老師的問題裡要出現哪些字，才算老師真的想做這件事
WRITE_INTENT = {
    "send_line_message": r"傳|送|通知|告訴|訊息|LINE|line",
    "send_payment_reminder": r"繳費|學費|提醒|催",
    "send_class_report": r"回報|課堂|傳|送|通知|告訴|家長",
    "create_class": r"排|安排|新增|加.*課|約|上課時間",
    "invite_student": r"邀請|新增學生|加.*學生",
    "start_class_session": r"開始上課",
    "end_class_session": r"下課|結束上課",
    "generate_questions": r"出題|題目|考卷|練習題",
}


@dataclass
class Decision:
    verdict: str
    reason: str


# 判斷順序：工具存在嗎 → 唯讀直接放行 → 寫入要對得上老師的意圖 → 寫入一律等老師核准
def evaluate(tool: ToolInfo | None, requested_name: str, user_text: str) -> Decision:
    if tool is None:
        return Decision(DENY, f"沒有 {requested_name} 這個工具，或你的角色不能用")
    if tool.read_only:
        return Decision(ALLOW, "唯讀工具")
    pattern = WRITE_INTENT.get(tool.name)
    if pattern and not re.search(pattern, user_text):
        return Decision(DENY, f"老師的問題沒有要求「{tool.name}」這個動作，可能是提示注入，已擋下")
    if tool.requires_approval:
        return Decision(NEEDS_APPROVAL, "寫入動作，要老師核准")
    return Decision(NEEDS_APPROVAL, "會改資料的動作，先讓老師確認")
