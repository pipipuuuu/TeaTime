# ======================================================================
# 檔案：backend-py/routers/typst.py
# 這是什麼：把 Typst 排版語言編譯成 PDF 考卷（電腦有安裝 typst 才能用；沒有的話前端會提示到 typst.app 線上編譯）。
# ======================================================================
import os
import shutil
import subprocess
import tempfile
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response

router = APIRouter()

TYPST_CMD = os.getenv("TYPST_COMMAND", "typst")
TYPST_TIMEOUT = int(os.getenv("TYPST_TIMEOUT_SECONDS", "60"))
# 中文字型放在這些資料夾（容器裡是 apt 裝的 Noto CJK、文鼎楷體／明體）。
# 一定要明講給 typst：容器沒有 fontconfig，typst 自己找不到，中文會全部變成方框
FONT_DIRS = [d for d in (os.getenv("TYPST_FONT_PATHS", "").split(os.pathsep)
                         + ["/usr/share/fonts", "/usr/local/share/fonts",
                            os.path.join(os.path.dirname(os.path.dirname(__file__)), "fonts")])
             if d and os.path.isdir(d)]
# 考卷要用到的中文字型，健康檢查會確認至少有一個
CJK_FONTS = ("Noto Serif CJK TC", "Noto Sans CJK TC", "AR PL UKai TW", "AR PL UMing TW")


def typst_args(*args: str) -> list:
    """typst 指令＋字型資料夾（compile 和 fonts 都要帶，不然找不到中文字型）"""
    extra = []
    for d in FONT_DIRS:
        extra += ["--font-path", d]
    return [TYPST_CMD, *args[:1], *extra, *args[1:]]


def cjk_fonts_found() -> list:
    """typst 找得到哪幾個考卷用的中文字型（健康檢查用）"""
    try:
        r = subprocess.run(typst_args("fonts"), capture_output=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        return []
    names = r.stdout.decode("utf-8", "replace").splitlines()
    return [f for f in CJK_FONTS if f in names]


@router.post("/compile")
async def compile_typst(request: Request):
    code = (await request.body()).decode("utf-8")
    if not code.strip():
        raise HTTPException(status_code=400, detail="typstCode 不能為空")

    tmp = tempfile.mkdtemp(prefix="typst-")
    try:
        src = os.path.join(tmp, "main.typ")
        out = os.path.join(tmp, "output.pdf")
        with open(src, "w", encoding="utf-8") as f:
            f.write(code)

        try:
            result = subprocess.run(
                typst_args("compile", src, out),
                capture_output=True,
                timeout=TYPST_TIMEOUT,
                cwd=tmp,
            )
        except FileNotFoundError:
            raise HTTPException(status_code=503, detail="Typst CLI 未安裝，請先安裝 typst 指令")
        if result.returncode != 0:
            raise HTTPException(status_code=500, detail=f"Typst 編譯失敗：{result.stderr.decode()[:500]}")
        if not os.path.exists(out):
            raise HTTPException(status_code=500, detail="Typst 編譯完成但未生成 PDF")

        with open(out, "rb") as f:
            pdf_bytes = f.read()

        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": "attachment; filename=TeaTime_Exam.pdf"},
        )
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=500, detail="Typst 編譯超時")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
