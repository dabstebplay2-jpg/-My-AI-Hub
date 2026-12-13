import base64
import json
import os
from pathlib import Path
import resource
import stat
import subprocess
import sys
import tempfile


def run():
    request = json.load(sys.stdin)
    home = Path(tempfile.mkdtemp(prefix="dabsteb-", dir="/tmp"))
    inputs, outputs = home / "input", home / "output"
    inputs.mkdir()
    outputs.mkdir()
    for name, encoded in request["inputs"].items():
        file = inputs / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(base64.b64decode(encoded, validate=True))

    def limit_file_size():
        resource.setrlimit(resource.RLIMIT_FSIZE, (2 * 1024 * 1024,) * 2)

    output_fd = os.open(outputs, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    with tempfile.TemporaryFile(dir="/tmp") as stdout, tempfile.TemporaryFile(dir="/tmp") as stderr:
        completed = subprocess.run(
            [sys.executable, "-I", "-B", "-u", "-"],
            cwd=home, input=request["code"].encode("utf-8"),
            stdout=stdout, stderr=stderr, preexec_fn=limit_file_size, check=False,
        )
        stdout.seek(0)
        stderr.seek(0)
        out, err = stdout.read(12001), stderr.read(8001)

    files, warnings = [], []
    remaining = 512 * 1024
    for name in request["outputs"]:
        try:
            fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=output_fd)
            with os.fdopen(fd, "rb") as file:
                info = os.fstat(file.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > remaining:
                    raise ValueError("file type or size rejected")
                data = file.read(remaining + 1)
                if len(data) > remaining:
                    raise ValueError("output size exceeded")
            remaining -= len(data)
            files.append({"name": name, "base64": base64.b64encode(data).decode("ascii")})
        except (OSError, ValueError):
            warnings.append(f"Requested output missing, linked, or over limit: {name}")
    errors = err[:8000].decode("utf-8", "replace")
    if warnings:
        errors += "\n" + "\n".join(warnings)
    os.close(output_fd)
    return {
        "code": completed.returncode or int(bool(warnings)), "stdout": out[:12000].decode("utf-8", "replace"),
        "stderr": errors, "truncated": len(out) > 12000 or len(err) > 8000, "files": files,
    }


print(json.dumps(run(), ensure_ascii=False))
