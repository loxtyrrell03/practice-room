"""Extract performance evidence from an existing private recording, without rendering it.

Invoked in the owner's PianoLab interpreter. Does not change any listening edition,
weights, choices, recorded source or project. Output uses the recording clock.
"""
import hashlib
import json
import io
import math
import os
from pathlib import Path
import subprocess
import sys

import numpy as np

SCHEMA = 1
BLOCK = 96
MARGIN = 4
RATE = 16000


def file_sha(path):
    with Path(path).open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def levels(samples):
    """Mean stereo energy in 100 ms windows on the actual recorded waveform."""
    size = RATE // 10
    result = []
    for start in range(0, len(samples), size):
        mean_square = np.square(samples[start:start+size], dtype=np.float64).mean()
        result.append(round(10*math.log10(max(mean_square, 1e-10)), 1))
    return result


def merge(piece, prediction, start, end, offset, fps):
    """Overlapping input gives both sides of a boundary context. Own each attack once."""
    notes, pedal = piece['notes'], piece['pedal']
    for row, detail in zip(prediction.notes, prediction.detail, strict=True):
        t, off, key, velocity = row[:4]
        if start <= t+offset < end:
            notes.append([round(t+offset, 4), round(off+offset, 4), int(key),
                          round(velocity), round(float(detail[0]), 3)])
    for i, v in enumerate(prediction.depth[:, 0]):
        t = offset+i/fps
        depth = max(0, min(127, round(float(v))))
        if start <= t < end and (not pedal or pedal[-1][1] != depth):
            pedal.append([round(t, 3), depth])


def clean_edges(rows, duration):
    kept, previous = [], {}
    for row in rows:
        t, off, key, v, score = row
        if not 0 <= t < duration or not 21 <= key <= 108 or not 1 <= v <= 127:
            continue
        prev = previous.get(key)
        if prev and t-prev[0] < .010:
            continue
        if prev:
            prev[1] = min(prev[1], round(t-.001, 4))
        row[1] = round(min(duration, max(t+.005, off)), 4)
        if row[1] > t:
            kept.append(row)
            previous[key] = row
    return kept


def decode(ffmpeg, source):
    # Decode once, continuously, to avoid MP3 seek error and preserve the opening.
    args = [ffmpeg, '-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe',
            '-i', str(source), '-map', '0:a:0', '-vn', '-ac', '2', '-ar', str(RATE),
            '-f', 'f32le', '-']
    # Restrict decoded memory even for unexpectedly long, compressed uploads.
    with subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        try:
            buffer = io.BytesIO()
            while chunk := proc.stdout.read(256 * 1024):
                if buffer.tell() + len(chunk) > RATE*8*5400:
                    raise ValueError('Use a recording shorter than 90 minutes.')
                buffer.write(chunk)
            data = buffer.getbuffer()
            if proc.wait() or len(data) < RATE*8//2:
                raise ValueError('Could not decode this audio file.')
        finally:
            if proc.poll() is None:
                proc.kill()
    return np.frombuffer(data, dtype='<f4').reshape(-1, 2)


def extract(root, asset, profile, progress):
    if profile not in ('solo', 'historical', 'ensemble'):
        raise ValueError('Select a performance type.')
    config = json.loads((root/'analysis.json').read_text('utf-8-sig'))
    lab = Path(config['lab'])
    source = root/'objects'/asset/('source'+Path(asset).suffix)
    if source.resolve().parent.parent != (root/'objects').resolve() or file_sha(source) != asset.split('.')[0]:
        raise ValueError('Recording identity has changed.')
    progress('Reading recording', 0, 0)
    samples = decode(config['ffmpeg'], source)
    duration = len(samples)/RATE
    if not np.isfinite(samples).all():
        raise ValueError('The recording has invalid samples.')
    progress('Loading PianoLab', 0, duration)
    sys.path.insert(0, str(lab))
    from predict import Predictor, FPS
    from reconstruct import load_config, SELECTED
    mode = 'historical' if profile == 'historical' else 'clean'
    settings, _, digest = load_config(SELECTED, mode)
    model = Predictor(settings[mode])
    report = dict(schema=SCHEMA, asset=asset, profile=profile, duration=duration, notes=[], pedal=[],
                  level=levels(samples), levelHz=10, pedalHz=FPS,
                  method=dict(mode=mode, modelRuns=settings[mode]['models'], configHash=digest,
                              worker=file_sha(__file__), predictor=file_sha(lab/'predict.py'),
                              decoder=file_sha(lab/'transcribe.py'), block=BLOCK, context=MARGIN,
                              sampleRate=RATE, stage='PianoLab Predictor · audio only'))
    for start in range(0, math.ceil(duration), BLOCK):
        left = max(0, start-MARGIN)
        end = min(duration, start+BLOCK)
        progress('Estimating notes and pedal', start, duration)
        result = model(samples[left*RATE:(start+BLOCK+MARGIN)*RATE], None)
        report['method']['models'] = result.metadata['models']
        merge(report, result, start, end, left, FPS)
    report['notes'] = clean_edges(report['notes'], duration)
    if not report['notes'] and profile != 'ensemble':
        raise ValueError('No clear piano attacks found.')
    return report


if __name__ == '__main__':
    def update(stage, seconds, duration):
        print(json.dumps(dict(stage=stage, seconds=seconds, duration=duration)), flush=True)
    report = extract(Path(sys.argv[1]), sys.argv[2], sys.argv[3], update)
    target = Path(sys.argv[4])
    target.write_text(json.dumps(report, separators=(',', ':'), allow_nan=False), encoding='utf8')
    update('Complete', report['duration'], report['duration'])
