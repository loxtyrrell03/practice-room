"""Render a short performance on a local PianoLab VST host, in isolation."""
import json
import math
import sys
from pathlib import Path


def events(body):
    duration = float(body["duration"])
    if not .05 <= duration <= 90 or not 0 < len(body["notes"]) <= 6000 or len(body["pedal"]) > 6000:
        raise ValueError("Select at most 90 seconds.")
    out = []
    for t, end, key, velocity in body["notes"]:
        if not 0 <= t < end <= duration+.01 or not 0 <= key <= 127 or not 1 <= velocity <= 127:
            raise ValueError("Invalid note")
        out.extend([(t,bytes([144,key,velocity])),(end,bytes([128,key,0]))])
    for t, v in body["pedal"]:
        if not 0 <= t <= duration or not 0 <= v <= 127:
            raise ValueError("Invalid pedal")
        out.append((t,bytes([176,64,v])))
    return duration, sorted(out, key=lambda e:(e[0], e[1][0]))


def main():
    import numpy as np
    import soundfile as sf
    config=json.loads(Path(sys.argv[1]).read_text("utf-8-sig"))
    path=Path(sys.argv[2])
    body=json.loads(path.read_text("utf8"))
    duration, messages=events(body)
    sys.path.insert(0,config["host"])
    import vienna_host as host
    plugin=host.open_piano(config["pianos"][body["bank"]])
    frames=[(round(t*host.RATE),msg) for t,msg in messages]
    audio=host.play(plugin,frames,math.ceil((duration+1.6)*host.RATE))
    rate=host.RATE
    peak=np.max(np.abs(audio))
    if peak < .00001:
        raise ValueError("Silent instrument")
    sf.write(path.with_name("piano.wav"),audio*min(1,.92/peak),rate,subtype="PCM_16")


if __name__=="__main__":
    main()
