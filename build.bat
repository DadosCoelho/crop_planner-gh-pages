@echo off
title Crop Planner - Build
color 0B
echo.
echo ============================================
echo    CROP PLANNER - BUILD SCRIPT
echo ============================================
echo.

REM ---------------------------------------------------------
REM 1) Verificar Python
REM ---------------------------------------------------------
echo [INFO] Verificando Python...
python --version >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    color 0C
    echo [ERRO] Python nao encontrado!
    echo Instale o Python em https://www.python.org/ e marque "Add to PATH".
    pause
    exit /b 1
)
echo [OK] Python encontrado!
echo.

REM ---------------------------------------------------------
REM 2) Criar / ativar ambiente virtual
REM ---------------------------------------------------------
set VENV_DIR=venv

if exist "%VENV_DIR%" (
    echo [INFO] Ambiente virtual ja existe.
) else (
    echo [INFO] Criando ambiente virtual...
    python -m venv "%VENV_DIR%"
    if %ERRORLEVEL% NEQ 0 (
        color 0C
        echo [ERRO] Falha ao criar ambiente virtual!
        pause
        exit /b 1
    )
)

echo [INFO] Ativando ambiente virtual...
call "%VENV_DIR%\Scripts\activate.bat"
if %ERRORLEVEL% NEQ 0 (
    color 0C
    echo [ERRO] Falha ao ativar ambiente virtual!
    pause
    exit /b 1
)
echo [OK] Ambiente virtual ativo!
echo.

REM ---------------------------------------------------------
REM 3) Instalar dependencias
REM ---------------------------------------------------------
echo [INFO] Instalando dependencias...
pip install -r requirements.txt
if %ERRORLEVEL% NEQ 0 (
    color 0C
    echo [ERRO] Falha ao instalar dependencias!
    pause
    exit /b 1
)
echo [OK] Dependencias instaladas!
echo.

REM ---------------------------------------------------------
REM 4) Converter favicon.png para favicon.ico
REM ---------------------------------------------------------
echo [INFO] Encerrando instancias anteriores do executavel...
taskkill /F /IM CropPlanner.exe >nul 2>&1
echo.
echo [INFO] Gerando favicon.ico...
python -c "from PIL import Image; img = Image.open('images/favicon.png'); img.save('favicon.ico', format='ICO', sizes=[(16,16),(32,32),(48,48),(64,64),(128,128),(256,256)])"
if %ERRORLEVEL% NEQ 0 (
    color 0C
    echo [ERRO] Falha ao gerar favicon.ico!
    pause
    exit /b 1
)
echo [OK] favicon.ico gerado!
echo.

REM ---------------------------------------------------------
REM 5) Gerar executavel com PyInstaller
REM ---------------------------------------------------------
echo [INFO] Gerando executavel...
pyinstaller CropPlanner.spec --clean --noconfirm
if %ERRORLEVEL% NEQ 0 (
    color 0C
    echo [ERRO] Falha ao gerar executavel!
    pause
    exit /b 1
)

echo.
color 0A
echo ============================================
echo    BUILD CONCLUIDO COM SUCESSO!
echo    Executavel: dist\CropPlanner.exe
echo ============================================
echo.
pause
