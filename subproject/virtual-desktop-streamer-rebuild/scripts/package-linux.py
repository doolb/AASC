#!/usr/bin/env python3
"""从两个全新发布目录制作 Linux x64 包，目录外的认证材料永远不进入包。"""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
BINARIES = {"LinuxUnifiedHost", "vd-vaapi-capture", "browser/BrowserMedia", "browser/OfficeTransport"}
LICENSES = {"browser/licenses/OfficeTransport-LICENSES.txt", "browser/licenses/Concentus-LICENSE.txt",
            "browser/licenses/SIPSorcery-LICENSE.md"}


def publish(project, output):
    subprocess.run(["dotnet", "publish", project, "-c", "Release", "-r", "linux-x64",
                    "--self-contained", "false", "-o", output], cwd=ROOT, check=True)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def package():
    destination = ROOT / "artifacts"
    destination.mkdir(exist_ok=True)
    folder = Path(tempfile.mkdtemp(dir=destination, prefix="x11-"))
    base = folder / "virtual-desktop-linux-x64"
    publish("tools/LinuxUnifiedHost", base)
    publish("../virtual-desktop-streamer/tools/BrowserMedia", base / "browser")
    shutil.copyfile(ROOT / "docs/usage/linux-fusion.md", base / "README.md")

    files = {}
    for item in sorted(base.rglob("*")):
        if item.is_symlink():
            raise ValueError("拒绝打包符号链接")
        if item.is_dir() or item.suffix == ".pdb":
            continue
        name = item.relative_to(base).as_posix()
        # 只收新发布的组件和许可。禁止把本机插件目录、令牌、日志或证书作为发行内容。
        allowed = (name in BINARIES | LICENSES | {"README.md"} or
                   name.endswith((".dll", ".deps.json", ".runtimeconfig.json")))
        if not allowed or not item.is_file():
            raise ValueError(f"非预期的发布文件 {name}")
        files[name] = digest(item)
    required = BINARIES | LICENSES | {"VirtualDesktop.Protocol.Core.dll", "Aasc.Streamer.Plugin.RemoteGamepad.dll"}
    if not required.issubset(files) or not all(os.access(base / n, os.X_OK) for n in BINARIES):
        raise ValueError("发布缺少组件、许可或执行权限")
    subprocess.run([base / "LinuxUnifiedHost", "--help"], check=True, stdout=subprocess.DEVNULL)
    sums = base / "SHA256SUMS.txt"
    sums.write_text("".join(f"{value}  {name}\n" for name, value in files.items()), encoding="utf-8")
    files[sums.name] = digest(sums)
    archive = folder / (base.name + ".tar.gz")
    with tarfile.open(archive, "x:gz", compresslevel=5) as output:
        for name in files:
            entry = output.gettarinfo(base / name, base.name + "/" + name)
            entry.uid = entry.gid = 0
            entry.uname = entry.gname = ""
            entry.mode = 0o755 if name in BINARIES else 0o644
            with (base / name).open("rb") as data:
                output.addfile(entry, data)
    # 逐项解压校验，避免只验证外层压缩包，解到其他机器后才发现内容或执行位缺失。
    with tarfile.open(archive, "r:gz") as reader:
        seen = set()
        for entry in reader:
            name = Path(entry.name).relative_to(base.name).as_posix()
            if (not entry.isfile() or name in seen or name not in files or
                    bool(entry.mode & 0o111) != (name in BINARIES) or
                    hashlib.sha256(reader.extractfile(entry).read()).hexdigest() != files[name]):
                raise ValueError("发布包内容校验失败")
            seen.add(name)
        if seen != set(files):
            raise ValueError("发布包内容不完整")
    print(f"Linux x64 通过 {len(files)} 项校验")
    print(digest(archive), archive)


if __name__ == "__main__":
    package()
