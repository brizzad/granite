"""clover_orch_git — isolated Git worktrees, WIP snapshots, ownership checks, and safe integration."""
from __future__ import annotations

import fnmatch
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

import clover_orch_store as store
import clovercommon as c


def _git(repo: Path, args: list[str], *, check: bool = False, timeout: int = 120) -> subprocess.CompletedProcess:
    env = {
        k: v for k, v in os.environ.items()
        if k not in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
                     "GIT_ALTERNATE_OBJECT_DIRECTORIES")
    }
    env.update({
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_AUTHOR_NAME": os.environ.get("GIT_AUTHOR_NAME", "Leaf Orchestrator"),
        "GIT_AUTHOR_EMAIL": os.environ.get("GIT_AUTHOR_EMAIL", "clover@localhost"),
        "GIT_COMMITTER_NAME": os.environ.get("GIT_COMMITTER_NAME", "Leaf Orchestrator"),
        "GIT_COMMITTER_EMAIL": os.environ.get("GIT_COMMITTER_EMAIL", "clover@localhost"),
    })
    r = subprocess.run(
        ["git", "-C", str(repo), *args],
        capture_output=True, text=True, timeout=timeout, env=env,
    )
    if check and r.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {(r.stderr or r.stdout).strip()}")
    return r


def _rmtree_force(path: Path) -> None:
    def _on_exc(func, p, _exc):
        try:
            os.chmod(p, 0o700)
            func(p)
        except OSError:
            pass
    if path.exists():
        shutil.rmtree(path, onexc=_on_exc)


def repo_root(path: str | Path) -> Path:
    r = _git(Path(path).resolve(), ["rev-parse", "--show-toplevel"])
    if r.returncode != 0:
        raise ValueError(f"not a git repository: {path}")
    return Path(r.stdout.strip()).resolve()


def worktrees_dir(project_id: str) -> Path:
    d = store.orch_state_dir() / "worktrees" / project_id
    d.mkdir(parents=True, exist_ok=True)
    if os.name == "posix":
        os.chmod(d, 0o700)
    return d


def is_dirty(repo: Path) -> bool:
    r = _git(repo, ["status", "--porcelain"])
    return bool(r.stdout.strip())


def init_project_repo(repo_path: str | Path, project_id: str, *, allow_dirty: bool = False) -> dict[str, str]:
    root = repo_root(repo_path)
    head_r = _git(root, ["rev-parse", "HEAD"])
    if head_r.returncode != 0:
        raise ValueError("git repository has no commits yet; create an initial commit first")
    base_commit = head_r.stdout.strip()
    if not allow_dirty and is_dirty(root):
        raise ValueError("repository has uncommitted changes; commit/stash first or pass --allow-dirty")
    br_r = _git(root, ["symbolic-ref", "--short", "HEAD"])
    base_branch = br_r.stdout.strip() if br_r.returncode == 0 else "HEAD"
    integ_branch = f"clover/orch/{project_id}/integration"
    _git(root, ["branch", "-f", integ_branch, base_commit], check=True)
    return {
        "repo_path": str(root),
        "base_branch": base_branch,
        "base_commit": base_commit,
        "integration_branch": integ_branch,
    }


def create_task_worktree(repo_path: str | Path, project_id: str, task_id: str, base_ref: str) -> tuple[Path, str]:
    root = Path(repo_path)
    wt = worktrees_dir(project_id) / task_id
    branch = f"clover/orch/{project_id}/{task_id}"
    if (wt / ".git").exists():
        return wt, branch
    if wt.exists():
        shutil.rmtree(wt, ignore_errors=True)
    has_branch = _git(root, ["show-ref", "--verify", f"refs/heads/{branch}"]).returncode == 0
    if has_branch:
        _git(root, ["worktree", "add", str(wt), branch], check=True)
    else:
        _git(root, ["worktree", "add", "-b", branch, str(wt), base_ref], check=True)
    return wt, branch


def head_commit(path: str | Path) -> str:
    return _git(Path(path), ["rev-parse", "HEAD"], check=True).stdout.strip()


def snapshot_wip(worktree_path: str | Path, message: str = "clover orch: save WIP") -> str:
    wt = Path(worktree_path)
    if not wt.exists():
        return ""
    if is_dirty(wt):
        _git(wt, ["add", "-A"], check=True)
        _git(wt, ["commit", "--no-verify", "-m", message], check=True)
    return head_commit(wt)


def changed_files(repo_path: str | Path, base_ref: str, head_ref: str) -> list[str]:
    if not base_ref or not head_ref or base_ref == head_ref:
        return []
    r = _git(Path(repo_path), ["diff", "--name-only", "--no-renames", "-z", base_ref, head_ref], check=True)
    return [name for name in r.stdout.split("\0") if name]


def diff_summary(repo_path: str | Path, base_ref: str, head_ref: str, max_chars: int = 4000) -> str:
    if not base_ref or not head_ref or base_ref == head_ref:
        return "(no commits)"
    stat = _git(Path(repo_path), ["diff", "--stat", f"{base_ref}..{head_ref}"])
    return (stat.stdout or "").strip()[:max_chars]


def _matches_owned(path: str, patterns: list[str]) -> bool:
    norm = path.replace("\\", "/").removeprefix("./")
    for pat in patterns:
        p = str(pat).replace("\\", "/").removeprefix("./").rstrip("/")
        if not p:
            continue
        if norm == p or norm.startswith(p + "/") or fnmatch.fnmatch(norm, p):
            return True
    return False


def check_ownership_violations(changed: list[str], owned_paths: list[str]) -> list[str]:
    """Return changed files outside `owned_paths` (empty when `owned_paths` is unspecified)."""
    if not owned_paths:
        return []
    return [f for f in changed if not _matches_owned(f, owned_paths)]


def integrate_branches(
    repo_path: str | Path,
    integration_branch: str,
    task_branches: list[dict[str, str]],
    *,
    test_cmd: str | None = None,
    project_id: str | None = None,
    test_runner=None,
) -> dict[str, Any]:
    """Merge verified task branches into an isolated worktree on `integration_branch`."""
    root = Path(repo_path)
    pre_commit = head_commit(root) if not _git(root, ["rev-parse", integration_branch]).returncode == 0 else _git(
        root, ["rev-parse", integration_branch], check=True
    ).stdout.strip()

    pid = project_id or "manual"
    integ_wt = worktrees_dir(pid) / "_integrate"
    if integ_wt.exists():
        _git(root, ["worktree", "remove", "--force", str(integ_wt)])
        _rmtree_force(integ_wt)
    _git(root, ["worktree", "prune"])
    wt_r = _git(root, ["worktree", "add", "--detach", str(integ_wt), integration_branch])
    if wt_r.returncode != 0:
        cfg_diag = _git(root, ["config", "--local", "--list"]).stdout.strip()
        raise RuntimeError(
            f"git worktree add failed: {(wt_r.stderr or wt_r.stdout).strip()}\nlocal config:\n{cfg_diag}"
        )

    merged: list[dict[str, str]] = []
    conflicts: list[dict[str, Any]] = []
    try:
        for item in task_branches:
            tid = item["task_id"]
            branch = item["branch"]
            if _git(integ_wt, ["merge-base", "--is-ancestor", branch, "HEAD"]).returncode == 0:
                continue
            r = _git(integ_wt, ["merge", "--no-ff", "--no-edit", "-m", f"clover orch: integrate {tid}", branch])
            if r.returncode != 0:
                conf_files = [
                    line.strip() for line in _git(integ_wt, ["diff", "--name-only", "--diff-filter=U"]).stdout.splitlines()
                    if line.strip()
                ]
                _git(integ_wt, ["merge", "--abort"])
                conflicts.append({
                    "task_id": tid,
                    "branch": branch,
                    "files": conf_files,
                    "detail": (r.stderr or r.stdout).strip()[-500:],
                })
            else:
                merged.append({"task_id": tid, "branch": branch, "commit": head_commit(integ_wt)})

        if conflicts:
            return {
                "ok": False,
                "stage": "merge",
                "merged": merged,
                "conflicts": conflicts,
                "integration_commit": pre_commit,
                "test_ok": None,
                "test_output": "",
            }

        test_ok = None
        test_output = ""
        if test_cmd:
            if test_runner is not None:
                rc, stdout, stderr = test_runner(test_cmd, integ_wt)
            else:
                tr = subprocess.run(test_cmd, shell=True, cwd=str(integ_wt), capture_output=True, text=True, timeout=600)
                rc, stdout, stderr = tr.returncode, tr.stdout, tr.stderr
            test_ok = rc == 0
            test_output = c.redact_secrets(((stdout or "") + "\n" + (stderr or "")).strip()[-4000:])
            if not test_ok:
                return {
                    "ok": False,
                    "stage": "test",
                    "merged": merged,
                    "conflicts": [],
                    "integration_commit": pre_commit,
                    "test_ok": False,
                    "test_output": test_output,
                }

        new_commit = head_commit(integ_wt)
        if merged and new_commit != pre_commit:
            _git(root, ["branch", "-f", integration_branch, new_commit], check=True)
        return {
            "ok": True,
            "stage": "complete",
            "merged": merged,
            "conflicts": [],
            "integration_commit": new_commit,
            "test_ok": test_ok,
            "test_output": test_output,
        }
    finally:
        _git(root, ["worktree", "remove", "--force", str(integ_wt)])
        if integ_wt.exists():
            shutil.rmtree(integ_wt, ignore_errors=True)
        _git(root, ["worktree", "prune"])


def apply_integration_to_target(repo_path: str | Path, integration_branch: str, target_branch: str) -> dict[str, Any]:
    """Safely advance/merge `integration_branch` into `target_branch` without touching dirty user work."""
    root = Path(repo_path)
    cur_r = _git(root, ["symbolic-ref", "--short", "HEAD"])
    cur = cur_r.stdout.strip() if cur_r.returncode == 0 else None
    integ_commit = _git(root, ["rev-parse", integration_branch], check=True).stdout.strip()
    target_commit = _git(root, ["rev-parse", target_branch], check=True).stdout.strip()
    if _git(root, ["merge-base", "--is-ancestor", target_commit, integ_commit]).returncode != 0:
        raise RuntimeError("target advanced independently; rebase/review and test the combined result before applying")
    if cur == target_branch:
        if is_dirty(root):
            raise RuntimeError("target worktree has uncommitted changes; commit or stash before applying integration")
        r = _git(root, ["merge", "--ff-only", integration_branch])
        if r.returncode != 0:
            raise RuntimeError(f"failed to fast-forward {target_branch}: {(r.stderr or r.stdout).strip()}")
        return {"ok": True, "branch": target_branch, "commit": head_commit(root)}
    # Target branch is not checked out: fast-forward ref if ancestor
    target_commit = _git(root, ["rev-parse", target_branch], check=True).stdout.strip()
    if _git(root, ["merge-base", "--is-ancestor", target_commit, integ_commit]).returncode == 0:
        _git(root, ["branch", "-f", target_branch, integ_commit], check=True)
        return {"ok": True, "branch": target_branch, "commit": integ_commit}
    raise RuntimeError(f"cannot fast-forward non-checked-out branch {target_branch}; merge {integration_branch} manually")


def prepare_dependencies(worktree: str | Path, dependencies: list[dict[str, Any]]) -> str:
    """Merge completed prerequisites before a task starts; preserve WIP on retries."""
    wt = Path(worktree)
    snapshot_wip(wt, "clover orch: preserve work before dependency merge")
    for dep in dependencies:
        ref = dep.get("head_commit")
        if dep["status"] != "completed" or not ref:
            raise RuntimeError(f"dependency {dep['id']} has no completed contribution")
        result = _git(wt, ["merge", "--no-edit", ref])
        if result.returncode:
            _git(wt, ["merge", "--abort"])
            raise RuntimeError(f"dependency conflict with {dep['id']}: {(result.stderr or result.stdout).strip()}")
    return head_commit(wt)


def remove_project_worktrees(repo_path: str | Path, project_id: str, *, remove_branches: bool = False) -> None:
    root = Path(repo_path)
    wt_root = store.orch_state_dir() / "worktrees" / project_id
    if wt_root.exists():
        for child in list(wt_root.iterdir()):
            _git(root, ["worktree", "remove", "--force", str(child)])
            shutil.rmtree(child, ignore_errors=True)
        shutil.rmtree(wt_root, ignore_errors=True)
    _git(root, ["worktree", "prune"])
    if remove_branches:
        brs = _git(root, ["for-each-ref", "--format=%(refname:short)", f"refs/heads/clover/orch/{project_id}/"])
        for b in brs.stdout.splitlines():
            b = b.strip()
            if b:
                _git(root, ["branch", "-D", b])
