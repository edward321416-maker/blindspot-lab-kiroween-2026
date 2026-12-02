@echo off
rem Re:Collection English local review preview (LOCAL_REVIEW_ONLY). Opens index.html from this folder. No server, no network.
set "PAGE=%~dp0index.html"
if not exist "%PAGE%" goto missing
set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if exist "%EDGE%" goto edge
set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if exist "%EDGE%" goto edge
start "" "%PAGE%"
exit /b 0
:edge
start "" "%EDGE%" "%PAGE%"
exit /b 0
:missing
echo index.html not found next to this file.
pause
exit /b 1
