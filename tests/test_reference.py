"""Private worker routing, signal summaries and time boundaries on synthetic samples."""
import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import reference_jobs as jobs
import studio
from studio_extract import clean_edges, levels, merge


class ReferenceTests(unittest.TestCase):
    def test_stereo_rms_is_not_piano_velocity(self):
        signal = np.full((1601, 2), .5, dtype='float32')
        signal[:, 1] *= -1
        self.assertEqual(levels(signal), [-6., -6.])
        self.assertEqual(levels(np.zeros((1, 2))), [-100.])

    def test_edge_context_and_repeated_key(self):
        out = dict(notes=[], pedal=[])
        block = SimpleNamespace(notes=[[0, 1.1, 61, 75, 0], [1, 1.8, 61, 65, 0]],
                                detail=[[.9], [.5]], depth=np.array([[20],[30],[30],[100]]))
        merge(out, block, 1, 2, 0, 2)
        merge(out, block, 2, 3, 1, 2)
        self.assertEqual([r[0] for r in out['notes']], [1, 2])
        self.assertEqual(out['pedal'], [[1, 30],[1.5, 100],[2, 30],[2.5, 100]])
        rows = clean_edges([[0.,1.,64,60,.9],[.003,.9,64,65,.9],[.5,1.2,64,70,.9]], .95)
        self.assertEqual([r[:2] for r in rows], [[0.,.499],[.5,.95]])

    def test_routing_and_cache(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(studio, 'ROOT', Path(folder)):
            key = '4'*64 + '.mp3'
            src = Path(folder)/'objects'/key/'source.mp3'
            src.parent.mkdir(parents=True)
            src.write_bytes(b'tiny')
            for value in ('../', '', 'control'):
                with self.assertRaises(ValueError):
                    studio.analysis_source(key, value)
            _, target = studio.analysis_source(key, 'solo')
            _, other = studio.analysis_source(key, 'ensemble')
            self.assertNotEqual(target, other)
            self.assertEqual(jobs.status(target)['status'], 'new')
            with self.assertRaises(ValueError):
                jobs.start(Path(folder), src, 'solo')
            target.parent.mkdir()
            target.write_text('{}')
            self.assertEqual(jobs.start(Path(folder), src, 'solo')['status'], 'ready')
            self.assertEqual(jobs.cancel(target)['status'], 'ready')
            self.assertTrue(target.exists())

    def test_cancellation_has_no_partial_result(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            src = root/'objects'/('8'*64+'.wav')/'source.wav'
            src.parent.mkdir(parents=True)
            src.touch()
            (root/'predict.py').touch()
            (root/'analysis.json').write_text(json.dumps(dict(python=sys.executable, lab=folder)))
            fake = root/'studio_extract.py'
            fake.write_text('import time\ntime.sleep(15)\n')
            target = jobs.target_for(root, src, 'solo')
            with patch.object(jobs, '__file__', str(root/'reference_jobs.py')):
                self.assertEqual(jobs.start(root, src, 'solo')['status'], 'running')
                self.assertTrue(jobs.busy())
                with self.assertRaises(ValueError):
                    jobs.start(root, src, 'ensemble')
                jobs.cancel(target)
                for _ in range(100):
                    if not jobs.busy():
                        break
                    time.sleep(.02)
                self.assertEqual(jobs.status(target)['status'], 'cancelled')
                self.assertFalse(target.exists())
                self.assertEqual(list(target.parent.iterdir()), [])
