$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$orig = 'C:\Users\Abdulbosit\.gemini\antigravity\scratch\new-tashkent-change-queue\.venv\Scripts'
$venv = if (Test-Path "$here\.venv\Scripts\uvicorn.exe") { "$here\.venv\Scripts" } else { $orig }
$env:DATA_PACK_DIR = 'C:\Users\Abdulbosit\Downloads\uzspace_ch2_new_tashkent_pack\uzspace_ch2_new_tashkent_pack'
$env:PYTHONPATH = $here
Set-Location $here
& "$venv\uvicorn.exe" backend.app:app --host 127.0.0.1 --port 8011
