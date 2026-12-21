"""Build SvelteKit directly into the frontend Go package's embed tree."""

_PNPM = Label("//bazel:pnpm_toolchain_type")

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

def _pnpm_toolchain_impl(ctx):
    return [platform_common.ToolchainInfo(binary = ctx.file.binary, store = ctx.file.store)]

pnpm_toolchain = rule(
    implementation = _pnpm_toolchain_impl,
    attrs = {
        "binary": attr.label(mandatory = True, allow_single_file = True),
        "store": attr.label(mandatory = True, allow_single_file = True),
    },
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

    py3 = ctx.attr._exec_python[ExecPythonInfo]
    node_info = ctx.toolchains["@rules_nodejs//nodejs:toolchain_type"].nodeinfo
    pnpm = ctx.toolchains[_PNPM]
    pnpm_bin = pnpm.binary
    store_tar = pnpm.store

    args = ctx.actions.args()
    args.add(ctx.file._script)
    args.add(pnpm_bin)
    args.add(node_info.target_tool_path)
    args.add(store_tar)
    args.add(manifest)
    args.add_all([out_dir], expand_directories = False)
    args.add_all(overlay_files, before_each = "--overlay", expand_directories = False)

    ctx.actions.run(
        executable = py3.executable,
        arguments = [args],
        inputs = depset(
            direct = srcs + overlay_files + [ctx.file._script, pnpm_bin, store_tar, manifest] + list(node_info.tool_files),
        ),
        tools = [py3.files],
        outputs = [out_dir],
        mnemonic = "ArcaneFrontend",
        progress_message = "Building Arcane SvelteKit frontend offline",
    )
    return [DefaultInfo(files = depset([out_dir]))]

frontend_dist = rule(
    implementation = _frontend_impl,
    attrs = {
        "srcs": attr.label_list(mandatory = True, allow_files = True),
        "overlay": attr.label(allow_files = True),
        "_exec_python": attr.label(
            default = Label("//bazel:exec_python"),
            cfg = "exec",
            providers = [ExecPythonInfo],
        ),
        "_script": attr.label(
            default = Label("//bazel:build_frontend.py"),
            allow_single_file = True,
        ),
    },
    toolchains = [
        "@rules_nodejs//nodejs:toolchain_type",
        _PNPM,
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
