"""Build the SvelteKit distribution from the frozen offline store in a private workspace."""

import os
import shutil
import subprocess
import sys
import tarfile
import tempfile


def main():
    pnpm_bin, node_bin, store_tar, manifest_file, out_dir = sys.argv[1:6]
    overlays = []
    idx = 6
    while idx < len(sys.argv):
        if sys.argv[idx] == "--overlay" and idx + 1 < len(sys.argv):
            overlays.append(os.path.abspath(sys.argv[idx + 1]))
            idx += 2
        else:
            raise ValueError(f"unexpected argument: {sys.argv[idx]}")
    pnpm_abs = os.path.abspath(pnpm_bin)
    node_dir = os.path.dirname(os.path.abspath(node_bin))
    store_tar_abs = os.path.abspath(store_tar)
    out_abs = os.path.abspath(out_dir)

    with open(manifest_file, "r", encoding="utf-8") as f:
        entries = [line.strip().split("\t", 1) for line in f if line.strip()]

    with tempfile.TemporaryDirectory(prefix="arcane-fe-") as tmp:
        work = os.path.join(tmp, "work")
        store = os.path.join(tmp, "store")
        home = os.path.join(tmp, "home")
        os.makedirs(work, exist_ok=True)
        os.makedirs(store, exist_ok=True)
        os.makedirs(home, exist_ok=True)

        with tarfile.open(store_tar_abs, "r") as tf:
            tf.extractall(store, filter="data")

        for src_path, rel in entries:
            dst = os.path.join(work, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(src_path, dst)

        for overlay_dir in overlays:
            shutil.copytree(overlay_dir, work, dirs_exist_ok=True)

        env = dict(os.environ)
        env.pop("BUILD_PATH", None)
        base_path = env.get("PATH") or os.defpath
        env["PATH"] = node_dir + os.pathsep + base_path
        env["HOME"] = home
        env["CI"] = "true"
        env["NODE_OPTIONS"] = "--max-old-space-size=4096"
        env["PNPM_MANAGE_PACKAGE_MANAGER_VERSIONS"] = "false"

        subprocess.run(
            [
                pnpm_abs,
                "install",
                "--offline",
                "--frozen-lockfile",
                "--trust-lockfile",
                "--store-dir",
                store,
                "--filter",
                "./frontend...",
            ],
            cwd=work,
            env=env,
            check=True,
        )
        subprocess.run(
            [
                pnpm_abs,
                "--filter",
                "./frontend",
                "run",
                "build",
            ],
            cwd=work,
            env=env,
            check=True,
        )

        dist_dir = os.path.join(work, "backend", "frontend", "dist")
        if not os.path.isdir(dist_dir):
            raise RuntimeError(f"arcane frontend build did not produce {dist_dir}")
        if os.path.exists(out_abs):
            shutil.rmtree(out_abs)
        shutil.copytree(dist_dir, out_abs)


if __name__ == "__main__":
    main()
