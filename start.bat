@echo off
chcp 65001 >nul
setlocal

set "ROOT_DIR=%~dp0"

echo ==> 1. 准备 Python 后端环境 (FastAPI + Backtrader)...
cd /d "%ROOT_DIR%backend"
if not exist ".venv\Scripts\python.exe" (
    python -m venv .venv
)
.venv\Scripts\pip.exe install -q -r requirements.txt
.venv\Scripts\python.exe scripts\generate_sample_data.py

echo ==> 2. 在新窗口启动后端服务 (port 8000)...
start "EdgeFinder Backend (8000)" cmd /k "cd /d "%ROOT_DIR%backend" && .venv\Scripts\uvicorn.exe app.main:app --host 0.0.0.0 --port 8000"

echo ==> 3. 准备并启动 Next.js 前端 (port 3000)...
cd /d "%ROOT_DIR%frontend"
if not exist "node_modules" (
    call npm install
)

echo ==> 启动完成后请在浏览器打开 http://localhost:3000
call npm run dev
