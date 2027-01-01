"""System-wide CPU and GPU load, and the share used by Dipper's own processes.

`UsageMonitor.sample(root_pids)` is polled by the Settings tab (`GET /system/usage`).
`root_pids` are the processes Dipper started (ML job scripts, SongSpace workers); their
child processes (DataLoader workers) are included.

GPU sources:
- NVIDIA (Windows/Linux): `nvidia-smi`. Utilization and memory per GPU, and the
  memory held by Dipper's processes. On Windows (WDDM) the driver may not report
  per-process memory; Dipper's share is then None.
- Apple silicon (macOS): the IOKit `AGXAccelerator` statistics read with `ioreg`.
  They are system-wide only, macOS has no per-process GPU counter without root, so
  Dipper's share is None.
"""

import platform
import re
import shutil
import subprocess

import psutil

NVIDIA_SMI_TIMEOUT_S = 10


def parse_nvidia_smi_number(text):
    """A number from an nvidia-smi CSV field, or None for '[N/A]' / '[Not Supported]'."""
    text = text.strip()
    return float(text) if re.fullmatch(r"\d+(\.\d+)?", text) else None


def _csv_rows(output):
    return [
        [field.strip() for field in line.split(",")]
        for line in output.splitlines()
        if line.strip()
    ]


def _run_nvidia_smi(nvidia_smi, query_flag, fields):
    result = subprocess.run(
        [nvidia_smi, f"--{query_flag}={fields}", "--format=csv,noheader,nounits"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=NVIDIA_SMI_TIMEOUT_S,
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"nvidia-smi failed: {result.stderr.strip() or result.stdout.strip()}"
        )
    return _csv_rows(result.stdout)


def read_nvidia_gpus(dipper_pids):
    """One entry per NVIDIA GPU. Raises RuntimeError if nvidia-smi is missing or fails."""
    nvidia_smi = shutil.which("nvidia-smi")
    if nvidia_smi is None:
        raise RuntimeError("no NVIDIA driver found (nvidia-smi not available)")
    gpu_rows = _run_nvidia_smi(
        nvidia_smi, "query-gpu", "uuid,name,utilization.gpu,memory.used,memory.total"
    )
    app_rows = _run_nvidia_smi(
        nvidia_smi, "query-compute-apps", "gpu_uuid,pid,used_memory"
    )
    dipper_memory = {}  # gpu uuid -> MB held by Dipper's processes, None if not reported
    for uuid, pid, used in app_rows:
        if int(pid) not in dipper_pids:
            continue
        used_mb = parse_nvidia_smi_number(used)
        if used_mb is None:
            dipper_memory[uuid] = None
        elif dipper_memory.get(uuid, 0.0) is not None:
            dipper_memory[uuid] = dipper_memory.get(uuid, 0.0) + used_mb
    return [
        {
            "name": name,
            "utilization_percent": parse_nvidia_smi_number(util),
            "memory_used_mb": parse_nvidia_smi_number(mem_used),
            "memory_total_mb": parse_nvidia_smi_number(mem_total),
            # 0 when Dipper has no process on this GPU; None when the driver does not
            # report per-process memory
            "dipper_memory_mb": dipper_memory.get(uuid, 0.0),
            "dipper_note": None,
        }
        for uuid, name, util, mem_used, mem_total in gpu_rows
    ]


def parse_ioreg_gpu(text):
    """The Apple GPU entry from `ioreg -r -d 1 -w0 -c AGXAccelerator` output."""
    utilization = re.search(r'"Device Utilization %"=(\d+)', text)
    memory = re.search(r'"In use system memory"=(\d+)', text)
    model = re.search(r'"model" = "([^"]+)"', text)
    if not (utilization and memory and model):
        raise RuntimeError("ioreg output has no AGXAccelerator performance statistics")
    return {
        "name": model.group(1),
        "utilization_percent": float(utilization.group(1)),
        "memory_used_mb": int(memory.group(1)) / 1024**2,
        # unified memory: the GPU shares the system's RAM
        "memory_total_mb": psutil.virtual_memory().total / 1024**2,
        "dipper_memory_mb": None,
        "dipper_note": "macOS does not report GPU use per process",
    }


def read_apple_gpu():
    result = subprocess.run(
        ["ioreg", "-r", "-d", "1", "-w0", "-c", "AGXAccelerator"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=NVIDIA_SMI_TIMEOUT_S,
    )
    if result.returncode != 0:
        raise RuntimeError(f"ioreg failed: {result.stderr.strip()}")
    return [parse_ioreg_gpu(result.stdout)]


class UsageMonitor:
    """Samples system and Dipper CPU / GPU use.

    CPU percentages are measured since the previous sample, so the first sample of
    the monitor (or of a newly seen process) reads 0; keep one monitor and poll it.
    """

    def __init__(self):
        self._cores = psutil.cpu_count(logical=True)
        self._processes = {}  # pid -> psutil.Process, kept so cpu_percent has a baseline
        psutil.cpu_percent(interval=None)

    def _dipper_processes(self, root_pids):
        """The live processes in the trees of `root_pids`, reusing earlier Process objects."""
        pids = set()
        for root in root_pids:
            try:
                root_process = self._processes.get(root) or psutil.Process(root)
                pids.add(root)
                pids.update(c.pid for c in root_process.children(recursive=True))
            except psutil.NoSuchProcess:
                continue
        for pid in set(self._processes) - pids:
            del self._processes[pid]
        for pid in pids - set(self._processes):
            try:
                self._processes[pid] = psutil.Process(pid)
            except psutil.NoSuchProcess:
                pids.discard(pid)
        return pids

    def _dipper_cpu_percent(self, pids):
        """CPU used by the processes, as a percentage of the whole machine."""
        total = 0.0
        for pid in pids:
            try:
                total += self._processes[pid].cpu_percent(interval=None)
            except psutil.NoSuchProcess:
                continue
        return total / self._cores

    def sample(self, root_pids):
        pids = self._dipper_processes(root_pids)
        load_1m = psutil.getloadavg()[0]
        usage = {
            "cpu": {
                "cores": self._cores,
                "system_percent": psutil.cpu_percent(interval=None),
                # run queue per core: above 1 means tasks wait for a core
                "load_per_core": load_1m / self._cores,
                "dipper_percent": self._dipper_cpu_percent(pids),
                "dipper_processes": len(pids),
            },
            "gpus": [],
            "gpu_problem": None,
        }
        try:
            if platform.system() == "Darwin":
                usage["gpus"] = read_apple_gpu()
            else:
                usage["gpus"] = read_nvidia_gpus(pids)
        except (RuntimeError, subprocess.TimeoutExpired) as e:
            usage["gpu_problem"] = str(e)
        except OSError as e:
            # nvidia-smi could not be started, e.g. Windows error 1455 (out of virtual memory)
            usage["gpu_problem"] = f"could not run nvidia-smi: {e}"
        return usage
