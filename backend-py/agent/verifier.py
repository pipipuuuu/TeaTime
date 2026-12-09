# ======================================================================
# 檔案：backend-py/agent/verifier.py
# 這是什麼：System 2 驗證器。AI 寫好回答後，用「程式」檢查回答裡的數字、學生名字、宣稱做過的動作，
#          是不是都真的出現在工具回傳的資料裡。沒通過就請 AI 重寫一次。
# 對應課程（PPT）：
#   【期末報告 System 2】AI 驗證流程（評分 30%）：不盲目相信 AI 的輸出
#   【第 12 週 P49–P51】生成品質評估：忠實度（faithfulness）── 回答要忠於檢索到的資料，不可以多編
#   【第 12 週 P5】幻覺：用檢索到的資料「接地」（grounding），每個說法都要有出處
#   【第 11 週 P44】專業團隊：回答（LLM）和審核（程式）是兩個不同的角色
# ======================================================================
"""System 2 驗證：AI 的回答要對得上工具真的回傳的資料（程式檢查，不靠 AI 自己判斷）。

三條規則：
  1. 數字有根據：回答裡的數字（分數、金額、次數、日期）都要出現在工具結果裡
     （或是結果裡某個清單的筆數、問題本身提到的數字）
  2. 學生有根據：回答提到的學生名字，要出現在工具結果裡（避免把 A 的成績說成 B 的）
  3. 動作有根據：回答說「已傳送／已排課／已邀請」，就一定要有那個寫入工具成功執行過
沒通過時，orchestrator 會把問題丟回給 AI 改一次；改完還是沒過，回答會附上警告。
"""
import re
from datetime import datetime

from mcp_servers.common import TAIPEI

NUMBER = re.compile(r"(?<![\w.])\d[\d,]*(?:\.\d+)?")
ISO_TIME = re.compile(r"^\d{4}-\d{2}-\d{2}T")
# 規則 3 用：回答裡出現「已傳送／已排課／已邀請」→ 對應的寫入工具一定要成功執行過
ACTION_CLAIMS = {
    r"已(經)?(傳送|送出|傳給|發送|通知)": ("send_line_message", "send_payment_reminder", "send_class_report"),
    r"已(經)?(排|新增|安排).{0,6}課": ("create_class",),
    r"已(經)?(寄出|送出)?邀請": ("invite_student",),
}


def _num(text: str) -> str:
    return text.replace(",", "").rstrip("0").rstrip(".") if "." in text else text.replace(",", "")


# 把工具結果裡所有數字和文字收集起來（日期會轉成台灣時間的年月日時分），當作「有根據的事實」
def _collect(value, numbers: set, texts: list) -> None:
    """把工具結果裡所有數字、文字都收集起來。時間會換成台灣時間的月、日、時、分。"""
    if isinstance(value, dict):
        for v in value.values():
            _collect(v, numbers, texts)
    elif isinstance(value, list):
        numbers.add(str(len(value)))
        for v in value:
            _collect(v, numbers, texts)
    elif isinstance(value, bool) or value is None:
        return
    elif isinstance(value, (int, float)):
        numbers.add(_num(str(round(value, 2))))
        if isinstance(value, float) and 0 < value <= 1:
            numbers.add(str(round(value * 100)))  # 0.8 → 80%
    elif isinstance(value, str):
        texts.append(value)
        if ISO_TIME.match(value):
            try:
                t = datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(TAIPEI)
                numbers.update({str(t.year), str(t.month), str(t.day), str(t.hour), f"{t.minute:02d}", str(t.minute)})
            except ValueError:
                pass
        numbers.update(_num(n) for n in NUMBER.findall(value))


# 三條規則逐一檢查，回傳 [{rule, pass, detail}]，前端「驗證」區塊直接顯示
def verify(answer: str, question: str, tool_log: list, known_names: set) -> list[dict]:
    """tool_log：[{"tool", "ok", "data"}]。回傳每條規則的檢查結果。"""
    numbers, texts = set(), []
    for entry in tool_log:
        if entry["ok"]:
            _collect(entry["data"], numbers, texts)
    numbers.update(_num(n) for n in NUMBER.findall(question))
    corpus = "\n".join(texts)

    unsupported = sorted({n for n in (_num(x) for x in NUMBER.findall(answer)) if n not in numbers and len(n) > 0})
    checks = [{"rule": "數字有根據", "pass": not unsupported,
               "detail": f"這些數字在工具結果裡找不到：{'、'.join(unsupported)}" if unsupported else ""}]

    names = sorted(n for n in known_names if n in answer and n not in corpus)
    checks.append({"rule": "學生有根據", "pass": not names,
                   "detail": f"提到 {'、'.join(names)}，但沒有查過他的資料" if names else ""})

    done = {e["tool"] for e in tool_log if e["ok"]}
    claimed = [pat for pat, tools in ACTION_CLAIMS.items() if re.search(pat, answer) and not done.intersection(tools)]
    checks.append({"rule": "動作有根據", "pass": not claimed,
                   "detail": "回答說已經完成某個動作，但那個工具沒有成功執行" if claimed else ""})
    return checks
