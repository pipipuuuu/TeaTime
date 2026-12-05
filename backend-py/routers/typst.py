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
                [TYPST_CMD, "compile", src, out],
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
