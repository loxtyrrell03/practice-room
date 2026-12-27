"""Local analysis of private Studio recordings. One cancellable GPU worker per server."""
import json
import os
from pathlib import Path
import subprocess
import threading
import uuid

PROFILES = ('solo', 'historical', 'ensemble')
_lock = threading.RLock()
_current = None
_last = {}


def busy():
    with _lock:
        return _current is not None


def target_for(root, source, profile):
    # The caller resolves and validates the content address with studio.asset.
    if profile not in PROFILES:
        raise ValueError("Choose a supported performance type.")
    return root/"analysis"/(source.parent.name+"-"+profile+".json")


def status(target):
    with _lock:
        if target.is_file():
            return dict(status="ready")
        return dict(_last.get(target, dict(status="new")))


def cancel(target):
    with _lock:
        if _current and _current["target"] == target:
            _current["cancelled"].set()
            if _current["process"] is not None:
                _current["process"].terminate()
            _last[target] = dict(status="cancelling")
        return status(target)


def start(root, source, profile):
    global _current
    target = target_for(root, source, profile)
    with _lock:
        if target.is_file() or (_current and target == _current["target"]):
            return status(target)
        if _current:
            raise ValueError("Another recording is being analysed. Try again after it finishes.")
        if not (root/"analysis.json").is_file():
            raise ValueError("PianoLab analysis is not configured on this PC.")
        cfg = json.loads((root/"analysis.json").read_text("utf-8-sig"))
        if not Path(cfg['python']).is_file() or not (Path(cfg['lab'])/'predict.py').is_file():
            raise ValueError("Check the installed PianoLab folder and interpreter.")
        target.parent.mkdir(parents=True, exist_ok=True)
        _current = dict(target=target, cancelled=threading.Event(), process=None)
        _last[target] = dict(status="running", stage="Starting PianoLab")
        worker = threading.Thread(target=_run, args=(_current, cfg['python'], root, source.parent.name, profile),
                                  daemon=True)
        worker.start()
        return status(target)


def _run(job, python, root, asset, profile):
    global _current
    target = job["target"]
    filename = target.with_suffix("."+uuid.uuid4().hex+".tmp")
    outcome = dict(status="error", message="Could not read the performance. Check the file and retry.")
    proc = None
    try:
        script = Path(__file__).with_name('studio_extract.py')
        env = dict(os.environ, OMP_NUM_THREADS="2", MKL_NUM_THREADS="2", OPENBLAS_NUM_THREADS="1",
                   PYTHONUTF8="1")
        with _lock:
            if job['cancelled'].is_set():
                return
            proc = subprocess.Popen([python, '-Bu', str(script), str(root), asset, profile, str(filename)],
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env,
                                    text=True, encoding='utf8', errors='replace',
                                    creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            job['process'] = proc
        def watch():
            for line in proc.stdout:
                try:
                    event = json.loads(line)
                    with _lock:
                        if _current is job and not job['cancelled'].is_set() and 'stage' in event:
                            _last[target] = dict(status="running", stage=event["stage"],
                                                seconds=event["seconds"], duration=event["duration"])
                except (ValueError, TypeError, KeyError):
                    continue
        logs = threading.Thread(target=watch, daemon=True)
        logs.start()
        code = proc.wait(timeout=1800)
        logs.join(timeout=2)
        if not code:
            check = json.loads(filename.read_text('utf8'))
            if (check['asset'] == asset and check['profile'] == profile and check['schema'] == 1
                    and check['duration'] > 0 and check['level']):
                with _lock:
                    if not job['cancelled'].is_set():
                        filename.replace(target)
                        outcome = dict(status='ready')
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        pass
    finally:
        if proc is not None:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            proc.stdout.close()
        with _lock:
            _last[target] = dict(status="cancelled") if job["cancelled"].is_set() else outcome
            _current = None
        filename.unlink(missing_ok=True)
