"""Plain-language explanations for jobs that failed because a machine resource ran out.

A CUDA out-of-memory error, Windows running out of virtual memory ("paging file is too small")
or a process killed by the operating system all look like cryptic crashes to the user. This
module recognizes them in the text a failed job left behind (status message, log tail, exit
code) and returns what happened and what to change, naming the batch size and worker count the
run used. Pure functions with no dependencies, so the backend and the ML scripts can both use
it.
"""

import re

KIND_CUDA_OOM = "cuda_out_of_memory"
KIND_HOST_OOM = "system_out_of_memory"
KIND_CUDA_UNKNOWN = "cuda_unknown_error"
KIND_CRASH = "process_crashed"

# Order matters: the first kind with a matching pattern wins. GPU memory first, because the
# host-memory messages ("Memory allocation failure") are also what a GPU that is too full can
# produce, and "CUDA out of memory" is the unambiguous one.
_TEXT_PATTERNS = [
    (
        KIND_CUDA_OOM,
        re.compile(
            r"CUDA out of memory|CUDA error: out of memory|cudaErrorMemoryAllocation"
            r"|CUBLAS_STATUS_ALLOC_FAILED|CUDNN_STATUS_ALLOC_FAILED|CUDA_ERROR_OUT_OF_MEMORY"
            r"|Failed to allocate .* on device|Out of memory while trying to allocate",
            re.IGNORECASE,
        ),
    ),
    (
        KIND_HOST_OOM,
        re.compile(
            r"WinError 1455|paging file is too small|fatal\s*:\s*Memory allocation failure"
            r"|DefaultCPUAllocator|not enough memory|MemoryError|std::bad_alloc"
            r"|Unable to allocate .* (?:GiB|MiB|KiB|bytes)|\[enforce fail.*alloc",
            re.IGNORECASE,
        ),
    ),
    (
        # The driver's catch-all error. After a failed allocation CUDA often reports this on
        # the next operation, so it is frequently memory pressure, but it can be a driver fault.
        KIND_CUDA_UNKNOWN,
        re.compile(r"CUDA error: unknown error|cudaErrorUnknown", re.IGNORECASE),
    ),
]

# Exit codes of a process that was killed or crashed without writing a Python error.
# Windows: NTSTATUS values; the operating system reports them unsigned, POSIX as -signal.
_WINDOWS_CRASH_CODES = {
    0xC0000005,  # access violation
    0xC0000409,  # fast-fail (stack buffer overrun / abort)
    0xC0000374,  # heap corruption
    0xC00000FD,  # stack overflow
    0xE06D7363,  # unhandled C++ exception (e.g. std::bad_alloc)
}
_POSIX_KILLED_CODES = {-9, 137}  # SIGKILL: what the Linux out-of-memory killer sends
_POSIX_CRASH_CODES = {-11, -6, 139, 134}  # SIGSEGV, SIGABRT


# The paging file is the disk space Windows uses as extra memory when RAM is full. It can only
# grow if the drive Windows is installed on (C:) has free space, so both parts matter.
WINDOWS_VIRTUAL_MEMORY_ADVICE = (
    "On Windows, give the computer more room to use as extra memory: (1) free up disk space "
    "on the C: drive (the drive Windows is installed on, not necessarily the drive with your "
    "recordings); (2) open Settings > System > About > Advanced system settings > "
    "Performance: Settings > Advanced > Virtual memory: Change, and tick 'Automatically "
    "manage paging file size for all drives'; (3) restart the computer."
)


def _reduced(value):
    """Half of `value`, at least 1 (a batch size or worker count one step lower)."""
    return max(1, value // 2)


def _settings_sentence(batch_size, num_workers):
    """"This run used batch size 256 and 6 workers." with whatever is known."""
    parts = []
    if batch_size is not None:
        parts.append(f"batch size {batch_size}")
    if num_workers is not None:
        parts.append(f"{num_workers} worker{'s' if num_workers != 1 else ''}")
    if not parts:
        return None
    return "This run used " + " and ".join(parts) + "."


def _batch_size_advice(batch_size):
    """How to lower the batch size, or why that cannot help."""
    if batch_size is None:
        return "Lower the batch size in the run's advanced settings."
    if batch_size <= 1:
        return (
            "The batch size is already 1, so it cannot be lowered further. Close other "
            "programs that use the GPU (browsers, video, games) and try again."
        )
    return (
        f"Lower the batch size in the run's advanced settings (it was {batch_size}; "
        f"try {_reduced(batch_size)}, and halve it again if the error comes back)."
    )


def _workers_advice(num_workers):
    """How to lower the worker count, or None when there is nothing to lower."""
    if num_workers is not None and num_workers <= 1:
        return None
    if num_workers is None:
        return "Reduce the number of workers in the run's advanced settings."
    return (
        f"Reduce the number of workers in the run's advanced settings (it was {num_workers}; "
        f"try {_reduced(num_workers)}). Each worker needs its own memory."
    )


def _exit_code_kind(exit_code):
    """KIND_CRASH when the exit code says the process was killed or crashed, else None."""
    if exit_code is None:
        return None
    if exit_code & 0xFFFFFFFF in _WINDOWS_CRASH_CODES:  # also matches a signed report
        return KIND_CRASH
    if exit_code in _POSIX_KILLED_CODES or exit_code in _POSIX_CRASH_CODES:
        return KIND_CRASH
    return None


def classify(text, exit_code):
    """The kind of resource failure in `text` (error and log lines) and `exit_code`, or None."""
    for kind, pattern in _TEXT_PATTERNS:
        if pattern.search(text):
            return kind
    return _exit_code_kind(exit_code)


def diagnose(text, exit_code, batch_size, num_workers):
    """Explain a failed job, or return None when it is not a recognized resource failure.

    Args:
        text: what the job left behind: its status message and the tail of its log.
        exit_code: the job process's exit code, or None when unknown (a Python exception
            that the script reported itself).
        batch_size, num_workers: the values the run actually used (after "auto" was
            resolved), or None if the run failed before they were chosen.

    Returns:
        {"kind", "summary", "settings" (what the run used, or None), "suggestions": [str]} or None.
    """
    kind = classify(text, exit_code)
    if kind is None:
        return None

    used = _settings_sentence(batch_size, num_workers)
    workers_advice = _workers_advice(num_workers)

    if kind == KIND_CUDA_OOM:
        summary = "The graphics card (GPU) ran out of memory."
        suggestions = [_batch_size_advice(batch_size)]
        if workers_advice is not None:
            suggestions.append(workers_advice)
        suggestions.append(
            "Files that were already scored are kept: run the same task again to continue "
            "where it stopped."
        )
    elif kind == KIND_HOST_OOM:
        summary = (
            "The computer ran out of memory (RAM plus the operating system's virtual "
            "memory), so the job could not continue."
        )
        suggestions = []
        if workers_advice is not None:
            suggestions.append(workers_advice)
        suggestions += [
            _batch_size_advice(batch_size),
            "Close other memory-hungry programs (browsers, other Dipper tasks).",
            WINDOWS_VIRTUAL_MEMORY_ADVICE,
            "Files that were already scored are kept: run the same task again to continue "
            "where it stopped.",
        ]
    elif kind == KIND_CUDA_UNKNOWN:
        summary = (
            "The GPU driver reported an unspecified error. This usually follows the "
            "computer or the GPU running low on memory, and sometimes a driver problem."
        )
        suggestions = []
        if workers_advice is not None:
            suggestions.append(workers_advice)
        suggestions += [
            _batch_size_advice(batch_size),
            "Close other programs that use the GPU or lots of memory.",
            "If it keeps happening with small settings, restart the computer and update "
            "the NVIDIA driver.",
            "Files that were already scored are kept: run the same task again to continue "
            "where it stopped.",
        ]
    else:
        summary = (
            "The job stopped suddenly without an error message. This is most often the "
            "operating system ending it because the computer ran out of memory."
        )
        suggestions = []
        if workers_advice is not None:
            suggestions.append(workers_advice)
        suggestions += [
            _batch_size_advice(batch_size),
            "Close other memory-hungry programs and try again.",
            "Files that were already scored are kept: run the same task again to continue "
            "where it stopped.",
        ]

    return {
        "kind": kind,
        "summary": summary,
        "settings": used,
        "suggestions": suggestions,
    }
