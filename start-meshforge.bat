@echo off
cd /d "%~dp0"
echo Starting MeshForge on http://localhost:8000 ...
rem open the browser once the server has had a moment to start
start "" /b cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:8000"
if not exist ".venv\Scripts\python.exe" (
  echo First create .venv and install requirements.lock. See README.md.
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -m uvicorn app:app --host 127.0.0.1 --port 8000
pause
