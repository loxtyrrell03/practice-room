import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import mido
import pymupdf
import studio
from studio_piano import events

# An original, tiny notation exercise for import, placement and playback.
def exercise():
    import xml.etree.ElementTree as E
    root=E.Element("score-partwise",version="4.0")
    parts=E.SubElement(root,"part-list")
    E.SubElement(E.SubElement(parts,"score-part",id="P1"),"part-name").text="Piano"
    part=E.SubElement(root,"part",id="P1")
    for i,(upper,lower) in enumerate([("EGF","CEGEGE"),("ABD","DFAFAD"),("GFC","CEAEAC"),("DEF","DFBFBF")]):
        bar=E.SubElement(part,"measure",number=str(i+1))
        if not i:
            bar.append(E.fromstring("<attributes><divisions>2</divisions><time><beats>3</beats><beat-type>4</beat-type></time><staves>2</staves><clef number='1'><sign>G</sign><line>2</line></clef><clef number='2'><sign>F</sign><line>4</line></clef></attributes>"))
        for hand, row in enumerate([upper,lower],1):
            if hand==2:
                bar.append(E.fromstring("<backup><duration>6</duration></backup>"))
            for key in row:
                t="quarter" if hand==1 else "eighth"
                bar.append(E.fromstring(f"<note><pitch><step>{key}</step><octave>{5-hand}</octave></pitch><duration>{3-hand}</duration><voice>{hand}</voice><type>{t}</type><staff>{hand}</staff></note>"))
    return E.tostring(root)


class StudioTest(unittest.TestCase):
    def setUp(self):
        d=tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        p=patch.object(studio,"ROOT",Path(d.name))
        p.start()
        self.addCleanup(p.stop)

    def add(self, file, data, rev=0):
        return studio.upload(io.BytesIO(data),len(data),file,"score","p","m",rev)

    def test_engrave(self):
        a=self.add("test.musicxml",exercise())["assets"][0]
        path=studio.asset(a["id"]).parent
        self.assertTrue((path/"1.svg").exists())
        d=json.loads((path/"map.json").read_text())
        self.assertEqual(len(d["notes"]),36)
        self.assertEqual(len(d["bars"]),4)
        self.assertEqual({n["staff"] for n in d["notes"]},{1,2})
        self.assertTrue(all(0<n["x"]<1 and 0<n["y"]<1 for n in d["notes"]))

    def test_revision_and_pdf(self):
        with pymupdf.open() as pdf:
            pdf.new_page()
            b=pdf.tobytes()
        d=self.add("single.pdf",b)
        self.assertEqual(d,self.add("same.pdf",b))
        d.pop("uploaded")
        d["state"]={"ideas":[{"note":"breathe"}]}
        with self.assertRaises(studio.Conflict):
            studio.save(d,0)
        studio.save(d,1)
        self.assertEqual(studio.project("p","m"),d)
        self.assertFalse(studio.project("p","different")["assets"])
        self.assertEqual(len(list(studio.ROOT.rglob("1.json"))),1)

    def test_midi(self):
        f=mido.MidiFile()
        tr=f.add_track()
        tr.append(mido.Message("note_on",note=60,velocity=70))
        tr.append(mido.Message("control_change",control=64,value=80,time=240))
        tr.append(mido.Message("note_off",note=60,time=240))
        buf=io.BytesIO()
        f.save(file=buf)
        src=studio.asset(self.add("test.mid",buf.getvalue())["assets"][0]["id"])
        m=json.loads((src.parent/"map.json").read_text())
        self.assertEqual(m["pedal"],[[.25,80]])
        self.assertEqual(m["notes"][0]["end"],.5)

    def test_bad_inputs(self):
        for f in ["../secrets","x.txt","a"*64+".json"]:
            with self.assertRaises(ValueError):
                studio.asset(f)
        for name in ["x.musicxml","x.svg","x.mxl","x.pdf"]:
            with self.assertRaises(ValueError):
                self.add(name,b"<bad/>")
        self.assertEqual(studio.project("p","m")["revision"],0)

    def test_piano_clock(self):
        body=dict(duration=1,notes=[[0,.8,65,70]],pedal=[[.2,65],[1,0]])
        self.assertEqual([e[0] for e in events(body)[1]],[0,.2,.8,1])
        with self.assertRaises(ValueError):
            events(dict(body,duration=100))

    def test_fingering_review(self):
        with pymupdf.open() as pdf:
            pdf.new_page()
            pdf.new_page()
            data = pdf.tobytes()
        d = self.add("page.pdf", data)
        key = d["assets"][0]["id"]
        marks = [dict(page=1, points="10,50 50,20"), dict(page=2, points="11,51 50,10")]
        d["state"]["sheets"] = {key: dict(marks=marks, versions=[], edits=[])}
        studio.save(d, 1)
        req = dict(piece="p", movement="m", revision=2, score=key, page=1,
                   digits=[dict(x=.2, y=.4, text="2-3")], replace=[0])
        for change in [dict(replace=[1]), dict(page=3), dict(digits=[dict(x=2,y=0,text="3")]),
                       dict(digits=[dict(x=.5,y=0,text="0")])]:
            with self.assertRaises(ValueError):
                studio.propose({**req, **change})
        reply = studio.propose(req)
        page = reply["state"]["sheets"][key]
        self.assertEqual(page["marks"], marks)
        self.assertEqual(page["suggestions"]["1"]["originals"], marks[:1])
        self.assertEqual(page["suggestions"]["1"]["digits"][0]["text"], "2-3")
        for revision in (2, 3):
            with self.assertRaises(studio.Conflict):
                studio.propose(dict(req, revision=revision))
        self.assertEqual(studio.project("p", "m")["revision"], 3)
