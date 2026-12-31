@echo off
cd /d "%~dp0" || exit /b 1
.\aperture.exe run --vm . --host-encode --gpu-frames --demo
if errorlevel 1 pause
