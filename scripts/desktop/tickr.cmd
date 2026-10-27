@echo off
title tickr
"%~dp0runtime\node.exe" "%~dp0start.mjs"
if errorlevel 1 pause
