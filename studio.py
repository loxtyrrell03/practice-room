"""Local-only studio. Object bytes and editable projects stay outside both Git repos."""
import hashlib
from functools import lru_cache
import io
import json
import mimetypes
import os
import re
import subprocess
import sys
import tempfile
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs

from practice_logs import atomic_write_json
import reference_jobs

ROOT = Path(os.environ.get("PRACTICE_STUDIO_ROOT", Path(os.environ["PRACTICE_DATA_ROOT"])/"studio"
                 if "PRACTICE_DATA_ROOT" in os.environ else Path.home()/"Documents"/"Practice Room Studio"))
LOCK = threading.RLock()
IMPORT = threading.BoundedSemaphore(2)
PIANO = threading.BoundedSemaphore(1)
SCORES = {".pdf", ".mid", ".midi", ".xml", ".musicxml", ".mxl"}
AUDIO = {".wav", ".mp3", ".flac", ".m4a", ".aac", ".ogg", ".webm", ".mp4"}
LIMIT = 240*1024**2
SCRIPT = Path(__file__).with_name("score_import.py")


def preferences():
    path = ROOT/"instruments.json"
    return json.loads(path.read_text("utf-8-sig")) if path.exists() else {}


def scope(piece, movement=""):
    if not isinstance(piece, str) or not piece or not isinstance(movement, str):
        raise ValueError("Choose a piece first.")
    return hashlib.sha256(json.dumps([piece,movement]).encode()).hexdigest()[:32]


def project(piece, movement=""):
    target = ROOT/"projects"/(scope(piece, movement)+".json")
    if target.exists():
        return json.loads(target.read_text("utf8"))
    return dict(piece=piece, movement=movement, revision=0, assets=[], state={})


def save(doc, rev):
    key = scope(doc["piece"], doc["movement"])
    current = project(doc["piece"], doc["movement"])
    if rev != current["revision"]:
        raise Conflict("This movement changed elsewhere. Your draft is on this device. Reload to compare.")
    doc["revision"] = rev+1
    doc["updated"] = datetime.now(timezone.utc).isoformat()
    base = ROOT/"projects"
    base.mkdir(parents=True, exist_ok=True)
    if rev:
        backup = base/"history"/key
        backup.mkdir(parents=True, exist_ok=True)
        atomic_write_json(backup/f"{rev}.json", current)
    atomic_write_json(base/(key+".json"), doc)
    return doc


class Conflict(ValueError):
    pass


def propose(body):
    """Create a reviewable layer. Only an explicit accept in the UI edits marks."""
    with LOCK:
        doc = project(body["piece"], body.get("movement", ""))
        if doc["revision"] != body["revision"]:
            raise Conflict("The page changed. Read it again before proposing fingerings.")
        asset_id = body["score"]
        score = next((a for a in doc["assets"] if a["id"] == asset_id), None)
        page = body["page"]
        if not score or type(page) is not int or not 1 <= page <= score.get("pages", 0):
            raise ValueError("Choose an existing score page.")
        sheet = doc["state"].setdefault("sheets", {}).setdefault(
            asset_id, {"edits": [], "marks": [], "versions": []})
        pending = sheet.setdefault("suggestions", {})
        if str(page) in pending:
            raise Conflict("Review or discard the current suggestion first.")
        digits = body["digits"]
        if not isinstance(digits, list) or not 1 <= len(digits) <= 500:
            raise ValueError("Supply the digits for one page.")
        clean = []
        for digit in digits:
            x, y = digit["x"], digit["y"]
            if not all(type(u) in (int, float) and 0 <= u <= 1 for u in (x, y)):
                raise ValueError("Use page fractions from 0 to 1.")
            text = str(digit["text"])
            if not re.fullmatch(r"[1-5](?:[-–][1-5])?", text):
                raise ValueError("Use fingers 1 to 5 or a substitution.")
            clean.append(dict(x=x, y=y, page=page, finger=True, text=text))
        replace = body.get("replace", [])
        marks = sheet["marks"]
        if not isinstance(replace, list) or any(
                type(i) is not int or not 0 <= i < len(marks) or marks[i]["page"] != page for i in replace):
            raise ValueError("Only marks on this page can be replaced.")
        pending[str(page)] = dict(digits=clean, originals=[marks[i] for i in sorted(set(replace))],
                                  note=str(body.get("note", ""))[:500])
        return save(doc, body["revision"])


def upload(stream, length, name, role, piece, movement, rev):
    suffix = Path(name).suffix.lower()
    if not name or len(name)>255 or role not in ("score","take","reference") or suffix not in (SCORES if role=="score" else AUDIO):
        raise ValueError("Choose MusicXML, MXL, MIDI or PDF for a score, or a supported audio file for listening.")
    if not 0 < length <= LIMIT:
        raise ValueError("Choose a non-empty file under 240 MB.")
    obj = ROOT/"objects"
    obj.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=obj) as tmp:
        path = Path(tmp)/("source"+suffix)
        digest = hashlib.sha256()
        with path.open("wb") as f:
            left = length
            while left:
                block = stream.read(min(256*1024, left))
                if not block:
                    raise ValueError("Transfer interrupted.")
                f.write(block)
                digest.update(block)
                left -= len(block)
        key = digest.hexdigest()+suffix
        dest = obj/key
        info = dict(name=name, role=role, id=key, format="audio")
        if role=="score":
            if not dest.exists():
                with IMPORT:
                    r = subprocess.run([sys.executable, str(SCRIPT), str(path)], capture_output=True, timeout=90)
                if r.returncode:
                    raise ValueError("Could not read the score. Try an unlocked PDF, MIDI or partwise MusicXML export.")
            data = json.loads(((dest if dest.exists() else path.parent)/"map.json").read_text("utf8"))
            info.update(pages=data["pages"],format=data["format"])
        with LOCK:
            doc = project(piece, movement)
            if any(a["id"]==key for a in doc["assets"]):
                return {**doc, "uploaded": key}
            if rev != doc["revision"]:
                raise Conflict("The project changed. Reload before importing.")
            if not dest.exists():
                dest.mkdir()
                try:
                    for item in Path(tmp).iterdir():
                        item.replace(dest/item.name)
                except OSError:
                    dest.rename(obj/("incomplete-"+uuid.uuid4().hex))
                    raise
            doc["assets"].append(info)
            return {**save(doc, rev), "uploaded": key}


def asset(key):
    if not re.fullmatch("[0-9a-f]{64}\\.[a-z0-9]+", key) or Path(key).suffix not in SCORES|AUDIO:
        raise ValueError("Unknown file.")
    path = ROOT/"objects"/key/("source"+Path(key).suffix)
    if not path.is_file():
        raise ValueError("File unavailable.")
    return path


def sample(key, velocity):
    import soundfile as sf
    folder = preferences().get("samples")
    if not folder or not 21 <= key <= 108 or not 1 <= velocity <= 16:
        raise ValueError("Piano samples unavailable.")
    file = Path(folder)/f"{('C','D#','F#','A')[(key%12)//3]}{key//12-1}v{velocity}.flac"
    if key%3 or not file.exists():
        raise ValueError("Piano sample unavailable.")
    with sf.SoundFile(file) as src:
        samples = src.read(src.samplerate*9, dtype="float32")
        buf = io.BytesIO()
        sf.write(buf, samples, src.samplerate, format="FLAC", subtype="PCM_16")
    return buf.getvalue()


def send(h, src, mime, filename=None):
    with src as f:
        size = f.seek(0, 2)
        start, end, status = 0, size-1, 200
        header = h.headers.get("Range")
        if header:
            m = re.fullmatch(r"bytes=(\d+)-(\d*)", header)
            if not m or int(m[1])>=size or (m[2] and int(m[2])<int(m[1])):
                return h.send_error(416)
            start, end, status = int(m[1]), min(end, int(m[2] or end)), 206
        h.send_response(status)
        h.send_header("Content-Type", mime)
        h.send_header("Content-Length", str(end-start+1))
        h.send_header("Accept-Ranges","bytes")
        h.send_header("X-Content-Type-Options","nosniff")
        h.send_header("Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline'; sandbox")
        if filename:
            h.send_header("Content-Disposition",'attachment; filename="'+filename+'"')
        if status==206:
            h.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        h.end_headers()
        f.seek(start)
        while start<=end:
            buf=f.read(min(end-start+1, 256*1024))
            if not buf:
                break
            h.wfile.write(buf)
            start+=len(buf)


@lru_cache(maxsize=6)
def pdf_page(src, page):
    # Immutable content paths make repeat reads safe across redraws.
    with IMPORT:
        result = subprocess.run([sys.executable, str(SCRIPT), str(src), str(page)],
                                capture_output=True, timeout=20, check=True)
    return result.stdout


def analysis_source(key, profile):
    src = asset(key)
    if src.suffix not in AUDIO:
        raise ValueError("Select a recording.")
    return src, reference_jobs.target_for(ROOT, src, profile)


def dispatch(h, url, data, lock):
    try:
        q = {k:v[0] for k,v in parse_qs(url.query).items()}
        op = q.get("op", "index")
        if h.command == "GET":
            if op=="index":
                with lock:
                    state = json.loads((data/"data/state.json").read_text("utf-8-sig"))
                    year = json.loads((data/"data/academic-year.json").read_text("utf-8-sig"))
                pieces = [{k:p.get(k) for k in ("id","title","short","composer","revision","active","status","movements")}
                          for p in state["pieces"]]
                docs = {}
                for path in (ROOT/"projects").glob("*.json"):
                    p = json.loads(path.read_text("utf8"))
                    docs[path.stem] = dict(piece=p["piece"],movement=p["movement"],updated=p["updated"],
                                      assets=[a["format"] for a in p["assets"]], files=[dict(id=a["id"],format=a["format"]) for a in p["assets"]], revision=p["revision"])
                config = preferences()
                return h._json(200,dict(pieces=pieces,dates=year["deadlines"],projects=docs,
                    analysis=(ROOT/"analysis.json").is_file(),
                    samples=bool(config.get("samples")),pianos=list(config.get("pianos",{}))))
            if op == "analysis-busy":
                return h._json(200, dict(busy=reference_jobs.busy()))
            if op in ("analysis-status", "analysis"):
                _, target = analysis_source(q["id"], q["profile"])
                if op == "analysis-status":
                    return h._json(200, reference_jobs.status(target))
                if not target.is_file():
                    raise ValueError("Analyse this performance first.")
                return send(h,target.open("rb"),"application/json")
            if op=="project":
                return h._json(200,project(q["piece"],q.get("movement","")))
            if op=="sample":
                return send(h,io.BytesIO(sample(int(q["key"]),int(q["layer"]))),"audio/flac")
            src = asset(q["id"])
            if op=="map":
                return send(h,(src.parent/"map.json").open("rb"),"application/json")
            if op=="page":
                page=int(q["page"])
                if page<1:
                    raise ValueError("Unknown page.")
                if src.suffix==".pdf":
                    return send(h,io.BytesIO(pdf_page(src,page)),"image/png")
                return send(h,(src.parent/f"{page}.svg").open("rb"),"image/svg+xml")
            if op=="audio" and src.suffix in AUDIO:
                mime={".webm":"audio/webm",".mp4":"audio/mp4",".m4a":"audio/mp4"}.get(src.suffix, mimetypes.guess_type(src)[0] or "application/octet-stream")
                return send(h,src.open("rb"),mime)
            if op=="download":
                return send(h,src.open("rb"),"application/octet-stream",src.name)
        elif h.command=="POST":
            if h.headers.get("X-Practice-Room")!="studio":
                raise ValueError("Use the Studio editor.")
            length=int(h.headers.get("Content-Length",0))
            if op=="upload":
                return h._json(200,upload(h.rfile,length,q["name"],q["role"],q["piece"],q.get("movement",""),int(q["revision"])))
            if not 0<length<=2_000_000:
                raise ValueError("Save a smaller passage.")
            body=json.loads(h.rfile.read(length))
            if op in ("analyse", "cancel-analysis"):
                src, target = analysis_source(body["id"], body["profile"])
                return h._json(200, reference_jobs.cancel(target) if op == "cancel-analysis"
                               else reference_jobs.start(ROOT, src, body["profile"]))
            if op=="fingerings":
                return h._json(200, propose(body))
            if op=="save" and isinstance(body["state"],dict):
                with LOCK:
                    doc=project(body["piece"],body.get("movement",""))
                    doc["state"]=body["state"]
                    save(doc,body["revision"])
                return h._json(200,doc)
            if op=="piano":
                return concert(h,body)
        raise ValueError("Unknown operation.")
    except (BrokenPipeError,ConnectionResetError):
        pass
    except Conflict as e:
        return h._json(409,dict(error=str(e)))
    except (ValueError,KeyError,TypeError,IndexError,AttributeError) as e:
        return h._json(400,dict(error=str(e)[:240]))
    except (OSError,RuntimeError,subprocess.SubprocessError):
        return h._json(503,dict(error="Could not open this file or instrument on the PC. Check it and retry."))


def concert(h,body):
    """Short-lived audition only. No write to a PianoLab project or preset."""
    config=preferences()
    if body["bank"] not in config.get("pianos",{}):
        raise ValueError("That instrument is unavailable.")
    if not PIANO.acquire(blocking=False):
        raise ValueError("A piano is already rendering. Retry in a moment.")
    try:
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/"events.json"
            atomic_write_json(path,body)
            proc=subprocess.Popen([sys.executable,str(Path(__file__).with_name("studio_piano.py")),
                                   str(ROOT/"instruments.json"),str(path)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            import select, time
            try:
                start=time.monotonic()
                while proc.poll() is None:
                    if time.monotonic()-start>115:
                        raise ValueError("The piano timed out. Try a shorter passage.")
                    if select.select([h.connection],[],[],.25)[0]:
                        return
                if proc.returncode:
                    raise ValueError("The piano did not produce sound. Check the preset or choose Quick preview.")
                return send(h,(Path(tmp)/"piano.wav").open("rb"),"audio/wav")
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
    finally:
        PIANO.release()
