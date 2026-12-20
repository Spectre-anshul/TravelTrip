"""Build the model layer (Strands Agents + Gemini) for the worker Lambda.

`sam build` resolves dependencies with the markers of the machine it runs on, so on Windows it
asks for pywin32 (needed by `mcp` on Windows only) and fails. This script installs the pinned,
already-resolved set from layers/model/requirements.lock as Linux wheels for Python 3.11, with
--no-deps so no marker is evaluated again. Run it before `sam build`.
"""
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOCK = ROOT / "layers" / "model" / "requirements.lock"
TARGET = ROOT / "layers" / "model" / "build" / "python"


def main():
    if TARGET.parent.exists():
        shutil.rmtree(TARGET.parent)
    TARGET.mkdir(parents=True)
    subprocess.run(
        [sys.executable, "-m", "pip", "install", "--quiet", "--no-user", "--disable-pip-version-check", "--no-deps", "--only-binary=:all:",
         "--platform", "manylinux2014_x86_64", "--platform", "manylinux_2_17_x86_64", "--platform", "manylinux_2_28_x86_64",
         "--implementation", "cp", "--python-version", "3.11",
         "--target", str(TARGET), "-r", str(LOCK)],
        check=True,
    )
    # trim what Lambda never needs
    for pattern in ("**/__pycache__", "**/tests", "*.dist-info/RECORD"):
        for p in TARGET.glob(pattern):
            shutil.rmtree(p, ignore_errors=True) if p.is_dir() else p.unlink(missing_ok=True)
    size = sum(f.stat().st_size for f in TARGET.rglob("*") if f.is_file())
    print(f"layer built: {TARGET} ({size / 1e6:.0f} MB)")


if __name__ == "__main__":
    main()
