"""System information header and a quiet access log for the backend's debug log."""

import logging
import os
import platform
import shutil
import subprocess
import sys
from datetime import datetime

import psutil
from aiohttp.abc import AbstractAccessLogger

# POSTs that only read data and are sent many times per screen; their successes
# would drown out the requests that change something.
READ_ONLY_POSTS = {
    "/species/headshots",
    "/clips/batch",
    "/project/recordings/events",
}


def _cpu_model():
    system = platform.system()
    if system == "Darwin":
        return subprocess.run(
            ["sysctl", "-n", "machdep.cpu.brand_string"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=True,
            timeout=10,
        ).stdout.strip()
    if system == "Linux":
        with open("/proc/cpuinfo", encoding="utf-8") as f:
            for line in f:
                if line.startswith("model name"):
                    return line.split(":", 1)[1].strip()
    return platform.processor()


def _os_description():
    system = platform.system()
    if system == "Darwin":
        return f"macOS {platform.mac_ver()[0]} ({platform.release()})"
    return f"{system} {platform.release()} ({platform.version()})"


def disk_space_line(label, path):
    """Free / total space of the volume that holds `path` (or its nearest existing parent)."""
    path = os.path.abspath(path)
    while not os.path.exists(path):
        path = os.path.dirname(path)
    usage = shutil.disk_usage(path)
    return (
        f"Disk ({label}): {usage.free / 1024**3:.1f} GB free of "
        f"{usage.total / 1024**3:.1f} GB, {path}"
    )


def system_info_lines(app_version=None, gpu_lines=(), env_lines=()):
    """Describe the machine and software, one 'label: value' line each.

    `gpu_lines` and `env_lines` come from the caller, which owns GPU detection and
    the ML environment check.
    """
    memory = psutil.virtual_memory()
    lines = [
        f"Dipper version: {app_version or 'unknown (not reported by the frontend)'}",
        f"OS: {_os_description()}",
        f"Architecture: {platform.machine()}",
        f"CPU: {_cpu_model()} ({psutil.cpu_count(logical=False)} cores, "
        f"{psutil.cpu_count(logical=True)} threads)",
        f"Memory: {memory.total / 1024**3:.1f} GB total, "
        f"{memory.available / 1024**3:.1f} GB available",
        f"Backend Python: {sys.version.split()[0]}"
        f"{' (PyInstaller build)' if getattr(sys, 'frozen', False) else ' (from source)'}",
        *gpu_lines,
        *env_lines,
    ]
    return lines


def debug_log_header(lines):
    """The block put at the top of a downloaded debug log."""
    rule = "=" * 72
    return "\n".join(
        [
            rule,
            f"Dipper debug log, downloaded {datetime.now().astimezone():%Y-%m-%d %H:%M:%S %Z}",
            rule,
            *lines,
            rule,
            "",
            "",
        ]
    )


class AccessLogger(AbstractAccessLogger):
    """One short line per request that matters.

    Successful GET / OPTIONS requests (the frontend polls constantly) are not
    logged. Errors are logged, but a request that keeps failing the same way is
    logged on its 1st, 2nd, 4th, 8th... occurrence so a looping client cannot
    fill the file. Successful requests that change something are always logged.
    """

    _error_counts = {}

    def log(self, request, response, time):
        status = response.status
        is_error = status >= 400
        if not is_error:
            if request.method in ("GET", "OPTIONS", "HEAD"):
                return
            if request.path in READ_ONLY_POSTS:
                return
        if is_error:
            key = (request.method, request.path, status)
            count = self._error_counts.get(key, 0) + 1
            self._error_counts[key] = count
            if count & (count - 1):  # not a power of two
                return
            repeat = f" (occurrence {count})" if count > 1 else ""
            target = request.path_qs
        else:
            repeat = ""
            target = request.path
        level = logging.WARNING if is_error else logging.INFO
        self.logger.log(
            level,
            "%s %s -> %d, %.0f ms, %s bytes%s",
            request.method,
            target,
            status,
            time * 1000,
            response.body_length,
            repeat,
        )
