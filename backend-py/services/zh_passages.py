# ======================================================================
# 檔案：backend-py/services/zh_passages.py
# 這是什麼：國文閱讀題組用的課外文章，從出版社試卷抓。
#   老師說：考卷的題組都是找課外的真實作品，不會自己寫（AI 寫的文章感覺和專業的不一樣，也怕亂編作者）。
#   出版社試卷題組的文章最後都會註明出處，例如「（改寫自胡適 苟且）」「（節選自歸人  憶詩人楊喚）」，
#   這裡把「文章＋出處」抓出來；出題時列給 AI 挑一篇，存題前程式確認題材真的是其中一篇，並換回原文（AI 不能改字）。
#   雙欄排版的卷，出處有時候接在別篇文章後面（實測 3上第1課：講「景」的文章後面接「改寫自梁實秋 佛跳牆」），
#   作者標錯也算亂編，所以只收：從「(一)」「(二)」開始、中間沒有題目和選項、題號順序沒有亂掉的文章。
# ======================================================================
import re
from typing import List, Optional

_CITE = re.compile(r"^[ \t　]*[（(][ \t　]*((?:節選|選|摘錄|摘|改寫|改編)自[^）)\n]{2,60})[）)][ \t　]*$")
_LABEL = re.compile(r"^[ \t　]*[（(]([一二三四五六])[）)][ \t　]*")
# 文章裡不會有的東西：選項「(A)」、題號「3.」、題目用語、大題標題「：10 分」
_NOISE = re.compile(r"[（(][ \t　]*[A-DＡ-Ｄ][ \t　]*[）)]|^[ \t　]*\d{1,2}[ \t　]*[.．、]|請回答|下列|何者|根據本文|題組|：\s*\d+\s*分")
_ORDER = "一二三四五六"
_INDENT = re.compile(r"^[ \t　]{2,}")
_MIN_CHARS, _MAX_CHARS, _MAX_LINES = 100, 800, 80
_PICK = re.compile(r"^\s*第\s*(\d{1,2}|[一二三四五六七八九十])\s*篇")   # 「第 2 篇」「第二篇（改寫自…）」


def parse_passages(text: str) -> List[dict]:
    """試卷文字 → [{text, cite}]：題組文章（段落用換行分開）和出處（「改寫自胡適 苟且」）。抓不乾淨的不收。"""
    lines = (text or "").split("\n")
    labels = [(i, m.group(1)) for i, m in ((i, _LABEL.match(l)) for i, l in enumerate(lines)) if m]
    out = []
    for i, line in enumerate(lines):
        m = _CITE.match(line)
        if not m:
            continue
        start = next((j for j, _ in reversed(labels) if j < i), None)
        if start is None or i - start > _MAX_LINES:
            continue
        no = _ORDER.index(_LABEL.match(lines[start]).group(1))
        if any(_ORDER.index(n) > no for j, n in labels if j < start):   # 題號順序亂掉：雙欄排版，出處可能接錯
            continue
        raw = [_LABEL.sub("", lines[start])] + lines[start + 1:i]
        if any(_NOISE.search(r) for r in raw):
            continue
        paras: List[str] = []
        for r in raw:
            if not r.strip():
                continue
            if not paras or _INDENT.match(r):   # 縮排開頭：新的一段
                paras.append(r.strip())
            else:
                paras[-1] += r.strip()
        body = "\n".join(paras)
        if not (_MIN_CHARS <= len(body) <= _MAX_CHARS) or not re.search(r"[。！？」…]$", body):
            continue
        out.append({"text": body, "cite": re.sub(r"[ \t　]+", " ", m.group(1)).strip()})
    return out


def full_text(p: dict) -> str:
    """存進題庫的題材：文章原文，最後一行是出處"""
    return f"{p['text']}\n（{p['cite']}）"


def _flat(t: str) -> str:
    return re.sub(r"[\W_]", "", t or "")


def available(pool: Optional[List[dict]], used: Optional[List[str]] = None) -> List[dict]:
    """還可以用的文章：前面的題組用過的拿掉（出題提示的編號和存題前的檢查都用這份清單，編號才對得上）"""
    return [p for p in (pool or []) if not any(match(u, [p]) for u in (used or []))]


def match(ctx: str, pool: List[dict]) -> Optional[dict]:
    """題材是清單裡的哪一篇：寫「第 2 篇」，或照抄了那篇（每 8 個字取一段，八成以上在那篇文章裡）"""
    pick = _PICK.match(ctx or "")
    if pick and len(ctx) <= 80:
        k = pick.group(1)
        n = int(k) if k.isdigit() else "一二三四五六七八九十".index(k) + 1
        return pool[n - 1] if 1 <= n <= len(pool) else None
    c = _flat(ctx)
    if len(c) < 24:
        return None
    grams = [c[i:i + 8] for i in range(0, len(c) - 7, 4)]
    for p in pool:
        b = _flat(full_text(p))
        if sum(g in b for g in grams) / len(grams) >= 0.8:
            return p
    return None


def prompt_block(pool: List[dict]) -> str:
    """出題提示：列出可以用的文章，AI 在 context 寫「第幾篇」就好（程式換成原文，省字數也不會抄錯）"""
    if not pool:
        return ""
    lines = ["\n【課外文章（出版社試卷選用的真實作品）】題材只能從下面挑一篇：挑和課文主題或寫作手法最接近的，"
             "context 只寫「第幾篇」（例如「第 2 篇」），程式會換成原文和出處；不可以自己寫文章、改寫或換成別的文章。"
             "小題照下面的原文出。\n"]
    for k, p in enumerate(pool, 1):
        lines.append(f"第 {k} 篇（{p['cite']}）：\n{p['text']}\n")
    return "".join(lines)
