"""Memory and load lines for the inference log.

A crash that leaves only "CUDA out of memory" or an exit code is hard to diagnose
without knowing how much memory was in use. `ResourceLog` writes one short line with the
system memory, the CPU load, the memory of this job (the process and its DataLoader
workers) and, when CUDA is available, the GPU memory, at these moments:

- at the start of the run (`log_start`),
- after the first batch (`after_batch`),
- at most `MAX_PERIODIC_LOGS` times during the run, every `1 / MAX_PERIODIC_LOGS` of the
  batches but never more often than every `MIN_BATCHES_BETWEEN_LOGS` batches (a run of
  200 batches is logged twice, after batch 100 and 200),
- when the run fails (`log_failure`).

Only this process is measured, with `psutil` and `torch`, so it works in the ML
environment without the backend. (The Settings tab's live display is the backend's
`system_usage.py`, which also reads `nvidia-smi` for other processes.)
"""

import math

import psutil
import torch

MAX_PERIODIC_LOGS = 5
MIN_BATCHES_BETWEEN_LOGS = 100
# The first CPU reading has no earlier call to compare with, so it measures this long
CPU_FIRST_SAMPLE_S = 0.2

GIB = 1024**3


def periodic_interval(total_batches):
    """Batches between the periodic logs of a run of `total_batches` batches."""
    return max(math.ceil(total_batches / MAX_PERIODIC_LOGS), MIN_BATCHES_BETWEEN_LOGS)


def periodic_log_batches(total_batches):
    """The batch numbers (1-based, counted over the whole run) after which a periodic log is written."""
    interval = periodic_interval(total_batches)
    return list(range(interval, total_batches + 1, interval))[:MAX_PERIODIC_LOGS]


def describe(system, job_rss_bytes, cpu_percent, gpu):
    """One log line. `gpu` is None without CUDA, else a dict of byte counts
    (`free`, `total`, `peak_allocated`, `reserved`)."""
    text = (
        f"system memory {system.available / GIB:.1f} of {system.total / GIB:.1f} GB available "
        f"({system.percent:.0f}% used), CPU load {cpu_percent:.0f}%, "
        f"this job {job_rss_bytes / GIB:.1f} GB"
    )
    if gpu is not None:
        text += (
            f"; GPU memory {gpu['free'] / GIB:.1f} of {gpu['total'] / GIB:.1f} GB free, "
            f"this job peak allocated {gpu['peak_allocated'] / GIB:.1f} GB "
            f"(reserved {gpu['reserved'] / GIB:.1f} GB)"
        )
    return text


def job_memory_bytes():
    """Resident memory of this process and its child processes (DataLoader workers)."""
    process = psutil.Process()
    total = process.memory_info().rss
    for child in process.children(recursive=True):
        try:
            total += child.memory_info().rss
        except psutil.NoSuchProcess:
            pass  # the worker ended between listing and reading
    return total


def read_gpu_memory():
    """CUDA memory of the current device (peak allocated since the last call), or None without CUDA."""
    if not torch.cuda.is_available():
        return None
    free, total = torch.cuda.mem_get_info()
    gpu = {
        "free": free,
        "total": total,
        "peak_allocated": torch.cuda.max_memory_allocated(),
        "reserved": torch.cuda.memory_reserved(),
    }
    torch.cuda.reset_peak_memory_stats()
    return gpu


class ResourceLog:
    """Writes the resource lines of one inference run; see the module docstring."""

    def __init__(self, logger, total_batches):
        self.logger = logger
        self.total_batches = total_batches
        self._periodic = set(periodic_log_batches(total_batches))
        self._cpu_primed = False

    def _line(self):
        if self._cpu_primed:
            # average load since the previous reading, i.e. over the batches in between
            cpu = psutil.cpu_percent(interval=None)
        else:
            cpu = psutil.cpu_percent(interval=CPU_FIRST_SAMPLE_S)
            self._cpu_primed = True
        return describe(
            psutil.virtual_memory(), job_memory_bytes(), cpu, read_gpu_memory()
        )

    def log_start(self):
        self.logger.info(f"Resources at start: {self._line()}")

    def after_batch(self, batch_number):
        """Call after each batch; `batch_number` counts from 1 over the whole run."""
        if batch_number == 1 or batch_number in self._periodic:
            self.logger.info(
                f"Resources after batch {batch_number} of {self.total_batches}: {self._line()}"
            )

    def log_failure(self):
        """Log the resources after a failed run; never raises, so the run's own error is kept."""
        try:
            self.logger.error(f"Resources at failure: {self._line()}")
        except Exception as e:  # e.g. the CUDA driver no longer answers after a crash
            self.logger.warning(f"Could not read the resources at failure: {e}")

