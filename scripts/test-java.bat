@echo off
rem 净帧 · 纯 Java 逻辑测试（不需要 Android SDK）
setlocal
set JDK=E:\android-sdk\jdk\jdk-17.0.21.1+2
set OUT=tmp\jtest
if exist "%OUT%" rmdir /s /q "%OUT%"
mkdir "%OUT%"

"%JDK%\bin\javac.exe" -encoding UTF-8 -nowarn -cp tmp\lib\json.jar -d "%OUT%" ^
  android\app\src\main\java\com\cleanframe\app\DouyinParser.java ^
  android\app\src\main\java\com\cleanframe\app\KuaishouParser.java ^
  android\app\src\main\java\com\cleanframe\app\WebAssets.java ^
  tools\SelfTest.java ^
  tools\MultiTest.java ^
  tools\NoteTest.java
if errorlevel 1 (
  echo 编译失败
  exit /b 1
)

echo.
echo === 基础自测 ===
"%JDK%\bin\java.exe" -Dfile.encoding=UTF-8 -cp "%OUT%;tmp\lib\json.jar" com.cleanframe.app.SelfTest

echo.
echo === 多平台 ===
"%JDK%\bin\java.exe" -Dfile.encoding=UTF-8 -cp "%OUT%;tmp\lib\json.jar" com.cleanframe.app.MultiTest

echo.
echo === 图文 ===
"%JDK%\bin\java.exe" -Dfile.encoding=UTF-8 -cp "%OUT%;tmp\lib\json.jar" com.cleanframe.app.NoteTest
