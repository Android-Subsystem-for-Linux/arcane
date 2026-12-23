"""Build SvelteKit directly into the frontend Go package's embed tree using rules_js."""

load("@aspect_rules_js//js:providers.bzl", "JsInfo")

ExecPythonInfo = provider(
    doc = "Host Python runtime resolved in the execution configuration.",
    fields = ["executable", "files"],
)

def _exec_python_runtime_impl(ctx):
    rt = ctx.toolchains["@rules_python//python:toolchain_type"].py3_runtime
    if rt.interpreter != None:
        executable = rt.interpreter
        files = depset([rt.interpreter], transitive = [rt.files])
    else:
        executable = rt.interpreter_path
        files = depset()
    return [
        ExecPythonInfo(
            executable = executable,
            files = files,
        ),
        DefaultInfo(files = files),
    ]

exec_python_runtime = rule(
    implementation = _exec_python_runtime_impl,
    toolchains = ["@rules_python//python:toolchain_type"],
)

def _strip_repo_prefix(f):
    path = f.short_path
    if path.startswith("../"):
        rest = path[3:]
        slash = rest.find("/")
        return rest[slash + 1:] if slash >= 0 else rest
    return path

def _frontend_impl(ctx):
    out_dir = ctx.actions.declare_directory(ctx.label.name)
    manifest = ctx.actions.declare_file(ctx.label.name + ".manifest.tsv")

    srcs = ctx.files.srcs
    overlay_files = ctx.files.overlay
    lines = ["{}\t{}".format(f.path, _strip_repo_prefix(f)) for f in srcs]
    ctx.actions.write(output = manifest, content = "\n".join(lines) + "\n")

    coreutils = ctx.toolchains["@bazel_lib//lib:coreutils_toolchain_type"].coreutils_info
    node_info = ctx.toolchains["@rules_nodejs//nodejs:toolchain_type"].nodeinfo
    py3 = ctx.attr._exec_python[ExecPythonInfo]

    dep_inputs = []
    for dep in ctx.attr.deps:
        if JsInfo in dep:
            js = dep[JsInfo]
            dep_inputs.append(js.sources)
            dep_inputs.append(js.transitive_sources)
            dep_inputs.append(js.npm_sources)
        dep_inputs.append(dep[DefaultInfo].files)

    nm_root = ctx.label.workspace_root or "."
    args = ctx.actions.args()
    args.add(coreutils.bin)
    args.add(ctx.executable._vp)
    args.add(node_info.target_tool_path)
    args.add(manifest)
    args.add(out_dir.path)
    args.add(ctx.attr.deps[0][DefaultInfo].files.to_list()[0].root.path if ctx.attr.deps else ctx.bin_dir.path)
    args.add(nm_root)
    args.add_all(overlay_files, before_each = "--overlay", expand_directories = False)

    ctx.actions.run_shell(
        command = """
set -eu
ROOT="$PWD"
COREUTILS="$ROOT/$1"
VP="$2"
NODE_BIN="$3"
MANIFEST="$4"
OUT="$5"
BINDIR="$6"
NM_ROOT="$7"
shift 7
WORK="$( "$COREUTILS" mktemp -d "$ROOT/arcane-fe.XXXXXX" )"
cleanup() { "$COREUTILS" rm -rf "$WORK"; }
trap cleanup EXIT

"$COREUTILS" mkdir -p "$WORK/frontend"
while IFS="$(printf '\\t')" read -r src rel; do
    [ -n "$src" ] || continue
    dst="$WORK/$rel"
    "$COREUTILS" mkdir -p "$( "$COREUTILS" dirname "$dst" )"
    "$COREUTILS" cp "$src" "$dst"
done < "$MANIFEST"

while [ "$#" -gt 0 ]; do
    if [ "$1" = "--overlay" ]; then
        "$COREUTILS" cp -R "$2"/. "$WORK"/
        shift 2
    else
        echo "unexpected arg: $1" >&2
        exit 1
    fi
done

"$COREUTILS" ln -s "$ROOT/$BINDIR/$NM_ROOT/node_modules" "$WORK/node_modules"
"$COREUTILS" ln -s "$ROOT/$BINDIR/$NM_ROOT/frontend/node_modules" "$WORK/frontend/node_modules"
"$COREUTILS" mkdir -p "$OUT"
export PATH="$( "$COREUTILS" dirname "$ROOT/$NODE_BIN" ):$PATH"
export HOME="$WORK/home"
"$COREUTILS" mkdir -p "$HOME"
export CI=true
export NODE_OPTIONS="--max-old-space-size=4096"
export BAZEL_BINDIR="."
export BUILD_PATH="$ROOT/$OUT"
unset npm_config_prefix || true
cd "$WORK/frontend"
"$ROOT/$VP" build
""",
        arguments = [args],
        inputs = depset(
            direct = srcs + overlay_files + [manifest] + list(node_info.tool_files),
            transitive = dep_inputs,
        ),
        tools = [
            coreutils.bin,
            ctx.attr._vp[DefaultInfo].files_to_run,
            py3.files,
        ],
        outputs = [out_dir],
        mnemonic = "ArcaneFrontend",
        progress_message = "Building Arcane SvelteKit frontend with rules_js",
    )
    return [DefaultInfo(files = depset([out_dir]))]

frontend_dist = rule(
    implementation = _frontend_impl,
    attrs = {
        "srcs": attr.label_list(mandatory = True, allow_files = True),
        "overlay": attr.label(allow_files = True),
        "deps": attr.label_list(default = [], cfg = "exec"),
        "_vp": attr.label(
            default = Label("//frontend:vp"),
            executable = True,
            cfg = "exec",
        ),
        "_exec_python": attr.label(
            default = Label("//bazel:exec_python"),
            cfg = "exec",
            providers = [ExecPythonInfo],
        ),
    },
    toolchains = [
        "@bazel_lib//lib:coreutils_toolchain_type",
        "@rules_nodejs//nodejs:toolchain_type",
    ],
)

_STAGE_PY = """import os, shutil, sys
src, dst = sys.argv[1], sys.argv[2]
def copy_or_link(s, d):
    try:
        os.link(s, d)
    except OSError:
        shutil.copy2(s, d)
if os.path.exists(dst):
    shutil.rmtree(dst)
shutil.copytree(src, dst, copy_function=copy_or_link)
"""

def _stage_embed_dir_impl(ctx):
    out_dir = ctx.actions.declare_directory(ctx.label.name)
    py3 = ctx.attr._exec_python[ExecPythonInfo]
    args = ctx.actions.args()
    args.add("-c", _STAGE_PY)
    args.add_all([ctx.file.src], expand_directories = False)
    args.add_all([out_dir], expand_directories = False)
    ctx.actions.run(
        executable = py3.executable,
        arguments = [args],
        inputs = [ctx.file.src],
        tools = [py3.files],
        outputs = [out_dir],
        mnemonic = "StageFrontendDist",
        progress_message = "Staging frontend dist into %{label}",
    )
    return [DefaultInfo(files = depset([out_dir]))]

stage_embed_dir = rule(
    implementation = _stage_embed_dir_impl,
    attrs = {
        "src": attr.label(mandatory = True, allow_single_file = True),
        "_exec_python": attr.label(
            default = Label("//bazel:exec_python"),
            cfg = "exec",
            providers = [ExecPythonInfo],
        ),
    },
)
