"""Bounded offline score import. No network, external references or web fonts."""
from __future__ import annotations

import io
import json
import sys
import zipfile
from pathlib import Path
from defusedxml import ElementTree as ET

MAX_XML = 12_000_000
XML_ID = "{http://www.w3.org/XML/1998/namespace}id"


def musicxml(src):
    if src.suffix == ".mxl":
        with zipfile.ZipFile(src) as z:
            def read(name):
                if z.getinfo(name).file_size > MAX_XML:
                    raise ValueError("Expanded score is too large.")
                return z.read(name)
            root = ET.fromstring(read("META-INF/container.xml"))
            xml = read(root.find(".//{*}rootfile").attrib["full-path"])
    else:
        xml = src.read_bytes()
    if len(xml) > MAX_XML:
        raise ValueError("Score is too large.")
    tree = ET.fromstring(xml)
    if tree.tag != "score-partwise":
        raise ValueError("Export as partwise MusicXML first.")
    for parent in tree.iter():
        for child in list(parent):
            if child.tag in ("image", "link", "credit-image"):
                parent.remove(child)
    from xml.etree.ElementTree import tostring
    return tostring(tree, encoding="unicode")


def engrave(src, folder):
    import verovio
    v = verovio.toolkit()
    v.setOptions(dict(svgBoundingBoxes=True, svgViewBox=True, breaks="auto", adjustPageHeight=True,
                      pageWidth=1750, pageHeight=2230, header="none", footer="none", xmlIdSeed=37))
    if not v.loadData(musicxml(src)) or not 1 <= v.getPageCount() <= 300:
        raise ValueError("Could not engrave that score.")
    refs, measures = {}, {}
    for i, bar in enumerate(ET.fromstring(v.getMEI()).iterfind(".//{*}measure"), 1):
        measures[bar.get(XML_ID)] = bar.get("n", str(i))
        for staff in bar.findall("{*}staff"):
            for layer in staff.findall("{*}layer"):
                for note in layer.iterfind(".//{*}note"):
                    refs[note.get(XML_ID)] = [int(staff.get("n", 1)), layer.get("n", "1")]
    maps = v.renderToTimemap({"includeMeasures": True})
    if not maps:
        raise ValueError("No timed music in this file.")
    notes, bars, held, positions = [], [], {}, {}
    for page in range(1, v.getPageCount()+1):
        svg = v.renderToSVG(page)
        root = ET.fromstring(svg)
        scale = root.find(".//{*}svg[@class='definition-scale']")
        _, _, width, height = map(float, scale.get("viewBox").split())
        for g in root.iterfind(".//{*}g[@class='note']"):
            rect = g.find("{*}g[@class='note bounding-box']/{*}rect")
            if rect is not None:
                x, y, w, h = [float(rect.get(k)) for k in ("x", "y", "width", "height")]
                positions[g.get("id")] = [page, round((500+x+w/2)/width, 6), round((500+y+h/2)/height, 6)]
        (folder / f"{page}.svg").write_text(svg, "utf8")
    for m in maps:
        t = m["tstamp"]/1000
        if "measureOn" in m:
            token = m["measureOn"]
            bars.append(dict(label=measures.get(token.split("-rend")[0], str(len(bars)+1)), t=t))
        for nid in m.get("off", []):
            if nid in held:
                held.pop(nid)["end"] = t
        for nid in m.get("on", []):
            original = nid.split("-rend")[0]
            values = v.getMIDIValuesForElement(original)
            if "pitch" not in values:
                continue
            staff, voice = refs.get(original, [1, "1"])
            page, x, y = positions.get(original, [1, None, None])
            n = dict(t=t, end=t+values["duration"]/1000, key=values["pitch"], v=68,
                     staff=staff, voice=voice, page=page, x=x, y=y, bar=max(0, len(bars)-1))
            held[nid] = n
            notes.append(n)
    if not notes or not bars or len(notes)>60000:
        raise ValueError("Export one playable movement at a time.")
    return dict(notes=notes, bars=bars, duration=max(maps[-1]["tstamp"]/1000, max(n["end"] for n in notes)),
                pages=v.getPageCount(), pedal=[], format="engraved")


def midi(src):
    import mido
    from collections import defaultdict, deque
    score = mido.MidiFile(src)
    if score.type == 2 or score.ticks_per_beat <= 0:
        raise ValueError("Use a metrical MIDI file.")
    t = 0.
    held = defaultdict(deque)
    notes, pedal = [], []
    for msg in score:
        t += msg.time
        if t > 14400 or len(notes)>60000:
            raise ValueError("Export a shorter movement.")
        if msg.type == "control_change" and msg.control == 64:
            pedal.append([round(t, 5), msg.value])
        if msg.type not in ("note_on", "note_off"):
            continue
        key = (msg.channel, msg.note)
        if msg.type == "note_on" and msg.velocity:
            n = dict(t=round(t, 5), end=None, key=msg.note, v=msg.velocity, staff=msg.channel+1,
                     voice="1", page=1+int(t//10), bar=int(t//10))
            held[key].append(n)
            notes.append(n)
        elif held[key]:
            held[key].popleft()["end"] = round(t, 5)
    if not notes:
        raise ValueError("MIDI has no played notes.")
    for n in notes:
        if not n["end"]:
            n["end"] = round(min(t+.1, n["t"]+.5), 5)
    pages = notes[-1]["page"]
    bars = [dict(label=f"{p*10} s", t=p*10) for p in range(pages)]
    return dict(notes=notes, bars=bars, duration=max(t, notes[-1]["end"]), pages=pages,
                pedal=pedal, format="roll")


def convert(src, folder):
    if src.suffix == ".pdf":
        import pymupdf
        with pymupdf.open(src) as doc:
            if doc.needs_pass or not 1 <= len(doc) <= 1000:
                raise ValueError("Use an unlocked PDF of at most 1,000 pages.")
            return dict(format="pdf", pages=len(doc))
    if src.suffix in (".mid", ".midi"):
        return midi(src)
    return engrave(src, folder)


def page_png(src, page):
    import pymupdf
    with pymupdf.open(src) as doc:
        pg = doc[page-1]
        return pg.get_pixmap(matrix=pymupdf.Matrix(2100/max(pg.rect), 2100/max(pg.rect)), alpha=False).tobytes("png")


if __name__ == "__main__":
    path = Path(sys.argv[1])
    if len(sys.argv) == 3:
        sys.stdout.buffer.write(page_png(path, int(sys.argv[2])))
    else:
        result = convert(path, path.parent)
        (path.parent / "map.json").write_text(json.dumps(result, separators=(",", ":")), "utf8")
