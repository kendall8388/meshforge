@echo off
cd /d "%~dp0"
echo Starting MeshForge on http://localhost:8000 ...
rem open the browser once the server has had a moment to start
start "" /b cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:8000"
"C:\Users\kc-88\AppData\Local\Python\pythoncore-3.14-64\python.exe" -m uvicorn app:app --port 8000
pause
