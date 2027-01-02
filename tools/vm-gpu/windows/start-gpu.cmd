@echo off
cd /d "%~dp0" || exit /b 1
.\aperture.exe run --vm . --demo
if errorlevel 1 pause
