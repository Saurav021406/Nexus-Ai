@echo off
setlocal
title Nexus AI Launcher
powershell.exe -NoProfile -File "%~dp0scripts\start-local.ps1"
if errorlevel 1 (
    pause
    exit /b 1
)
