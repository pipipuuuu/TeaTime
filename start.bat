@echo off
rem ======================================================================
rem TeaTime one-click start: just double-click this file.
rem   1. Opens a window for the backend  (FastAPI, http://localhost:8000)
rem   2. Opens a window for the frontend (Vite,    http://localhost:5173)
rem   3. Opens the browser
rem To stop: close the two black windows.
rem The backend uses --reload: after editing backend code it restarts by itself (no need to rerun this file).
rem (Keep this file ASCII-only: cmd.exe misreads UTF-8 Chinese in .bat files.)
rem ======================================================================
cd /d "%~dp0"

if not exist "backend-py\.venv\Scripts\python.exe" (
    echo [First run] Creating Python venv and installing packages, please wait...
    py -3.13 -m venv backend-py\.venv || python -m venv backend-py\.venv
    backend-py\.venv\Scripts\python.exe -m pip install -r backend-py\requirements.txt
)
if not exist "teatime-frontend\node_modules" (
    echo [First run] Installing frontend packages...
    pushd teatime-frontend
    call npm install
    popd
)

start "TeaTime backend (8000)" /d "%~dp0backend-py" cmd /k ".venv\Scripts\python.exe -m uvicorn main:app --port 8000 --reload --reload-exclude .venv --timeout-graceful-shutdown 3"
start "TeaTime frontend (5173)" /d "%~dp0teatime-frontend" cmd /k "npm run dev -- --port 5173 --strictPort"

echo Waiting for servers to start...
ping -n 7 127.0.0.1 >nul
start "" http://localhost:5173
