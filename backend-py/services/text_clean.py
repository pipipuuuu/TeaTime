# ======================================================================
# 檔案：backend-py/services/text_clean.py
# 這是什麼：把 AI 回覆裡混進來的外文字拿掉。
#   Cloudflare 的 Llama 偶爾在中文句子裡冒出越南文（例如「這兩篇短文 đều 是透過…」，đều＝都），
#   也看過俄文、泰文、韓文、日文假名。老師和學生看到會以為系統壞了，所以 AI 的每一則回覆都先過這裡。
#   只拿掉「越南文特有的字母、俄泰韓日文字」，以及夾在中文中間的帶重音拉丁字（có、là）；
#   一般英文（英文科題目）、注音、全形標點不受影響。
#   前端 teatime-frontend/src/homework/prompts.js 的 foreignWords 是同一條規則（老師自己改的題目再檢查一次）。
# ======================================================================
import logging
import re

logger = logging.getLogger(__name__)

_LAT = "A-Za-zÀ-ɏḀ-ỿ̀-ͯ"
_VIET = "ăâđêôơưĂÂĐÊÔƠƯẠ-ỹ̀-̣̃̉"
FOREIGN = re.compile(
    rf"[{_LAT}]*[{_VIET}][{_LAT}]*"      # 越南文（有越南文特有的字母）
    r"|[Ѐ-ӿ]+"                  # 俄文
    r"|[฀-๿]+"                  # 泰文
    r"|[가-힯ᄀ-ᇿ]+"     # 韓文
    r"|[぀-ヺ]+"                  # 日文假名（不含中文常用的「・」「ー」）
)
_ZH = "一-鿿，。、；：！？「」『』（）"
# 夾在中文中間、帶重音的拉丁字（越南文的 có、là 只用到西歐重音字母，單看字母分不出來，要看前後是中文）
ACCENTED_IN_ZH = re.compile(rf"(?<=[{_ZH}])[ \t]*[{_LAT}]*[À-ÿ][{_LAT}]*(?=[ \t]*[{_ZH}])")
_MARK = "\x00"
_GAP = re.compile(rf"[ \t]*{_MARK}(?:[ \t]*{_MARK})*[ \t]*")
_ZH_CHAR = re.compile(rf"[{_ZH}]")


def non_big5(text: str) -> list:
    """臺灣課本用不到的中文字，多半是簡體字（闭、这、说）。判斷方式：Big5（臺灣的中文編碼）裡沒有這個字。
    少數罕用異體字（峯、着）也會算進來，國中國文考卷本來就不用。
    實測 12/17：Llama 出國文字音題寫「闔」和「闭」讀音相同，答案錯、驗算的 AI 也沒看出來。"""
    out = []
    for ch in dict.fromkeys(text or ""):
        if "一" <= ch <= "鿿":
            try:
                ch.encode("cp950")
            except UnicodeEncodeError:
                out.append(ch)
    return out


def foreign_words(text: str) -> list:
    t = text or ""
    return list(dict.fromkeys(FOREIGN.findall(t) + [w.strip() for w in ACCENTED_IN_ZH.findall(t)]))


def strip_foreign(text: str) -> str:
    """拿掉外文字。夾在兩個中文字中間的連空白一起拿掉（「短文 đều 是」→「短文是」），其他位置留一個空白。"""
    if not text or not (FOREIGN.search(text) or ACCENTED_IN_ZH.search(text)):
        return text
    words = foreign_words(text)
    t = ACCENTED_IN_ZH.sub(_MARK, FOREIGN.sub(_MARK, text))

    def gap(m: re.Match) -> str:
        before = t[m.start() - 1] if m.start() > 0 else ""
        after = t[m.end()] if m.end() < len(t) else ""
        if not before or not after or _ZH_CHAR.match(before) or _ZH_CHAR.match(after):
            return ""
        return " "

    out = _GAP.sub(gap, t)
    logger.warning("AI 回覆混進外文字，已經拿掉：%s", "、".join(words)[:200])
    return out
