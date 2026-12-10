@echo off
chcp 65001 >nul
title CleanFrame Publish
powershell -NoProfile -ExecutionPolicy Bypass -File "E:\deepseek\cleanframe\scripts\publish.ps1"
