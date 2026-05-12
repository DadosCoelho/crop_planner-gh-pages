@echo off
title Crop Planner - Iniciando...
color 0A
echo.
echo =============================================
echo    STARDEW VALLEY CROP PLANNER
echo =============================================
echo.

echo [INFO] Verificando Python...
python --version >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    color 0C
    echo [ERRO] Python nao encontrado!
    echo Instale o Python em https://www.python.org/ e marque "Add to PATH".
    pause
    exit /b 1
)

set VENV_DIR=venv

if not exist "%VENV_DIR%" (
    echo [INFO] Criando ambiente virtual...
    python -m venv "%VENV_DIR%"
)

echo [INFO] Ativando ambiente virtual...
call "%VENV_DIR%\Scripts\activate.bat"

echo [INFO] Instalando dependencias...
pip install -r requirements.txt --quiet

echo [INFO] Iniciando aplicacao...
python app.py

:end
pause
