@echo off
title AGAR.IO-CASH Server + Tunnel
echo ========================================
echo  AGAR.IO-CASH - Servidor + Tunnel
echo ========================================
echo.

cd /d C:\Users\cristofer\agariio

REM Cargar la service account de Firebase
set FIREBASE_SERVICE_ACCOUNT=
for /f "delims=" %%a in (service-account.json) do set FIREBASE_SERVICE_ACCOUNT=!FIREBASE_SERVICE_ACCOUNT!%%a

REM Iniciar el servidor Node.js
echo [1/2] Iniciando servidor en http://localhost:3000 ...
start "AGARIO-SERVER" cmd /k "node server/index.js"
timeout /t 3 /nobreak >nul

REM Iniciar el túnel de Cloudflare
echo [2/2] Iniciando túnel de Cloudflare ...
echo.
echo ========================================
echo  IMPORTANTE: Copia la URL https://xxx.trycloudflare.com
echo  de la ventana del túnel y actualiza public/config.js
echo ========================================
echo.
"C:\Program Files (x86)\cloudflared\cloudflared.exe" tunnel --url http://localhost:3000

pause