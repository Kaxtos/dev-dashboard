@echo off
title StreamlineCY Dev Dashboard
cd /d "%~dp0"

:: Double-click this file to start the dashboard on Windows.
:: It does the same as typing "npm start" in this folder.

where node >nul 2>&1
if errorlevel 1 (
    echo.
    echo   Node.js is not installed, and the dashboard needs it.
    echo   Download it from https://nodejs.org, install it, then double-click this file again.
    echo.
    pause
    exit /b 1
)

node start.js
if errorlevel 1 pause
