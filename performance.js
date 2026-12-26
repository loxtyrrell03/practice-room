// The stored score always keeps its original clock. Each reading is a sequence
// of local changes against that clock. Notes retain their source array index.
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const neutral = () => ({
  curve: [0, 0, 0, 0, 0],
  tempo: 100,
  level: 0,
  swell: 0,
  voice: 0,
  delay: 0,
  spread: 0,
  length: 100,
  pedal: -1,
  catch: 0,
});
export function segment(map, from, to) {
  return [map.bars[from].t, map.bars[to + 1]?.t ?? map.duration];
}
export function curveAt(curve, u) {
  const x = clamp(u, 0, 1) * (curve.length - 1),
    i = Math.floor(x);
  return curve[i] + ((curve[i + 1] ?? curve[i]) - curve[i]) * (x - i);
}
export function perform(map, from, to, edits = [], trim = null) {
  const [a, b] = trim || segment(map, from, to);
  const active = edits.filter((e) => e.start < b && e.stop > a);
  // Integrate reciprocal tempo. All voices and pedal use the same time warp.
  const steps = Math.max(1, Math.ceil((b - a) * 100)),
    dt = (b - a) / steps,
    times = [0];
  for (let i = 0; i < steps; i++) {
    const t = a + (i + 0.5) * dt;
    let speed = 1;
    for (const e of active)
      if (t >= e.start && t < e.stop)
        speed *=
          (e.tempo / 100) *
          (1 + curveAt(e.curve, (t - e.start) / (e.stop - e.start)) / 100);
    times.push(times[i] + dt / clamp(speed, 0.2, 3));
  }
  function warp(t) {
    const u = clamp((t - a) / dt, 0, steps),
      i = Math.floor(u);
    return times[i] + ((times[i + 1] ?? times[i]) - times[i]) * (u - i);
  }
  let duration = times.at(-1);
  const chords = new Map(),
    rows = [];
  map.notes.forEach((n, id) => {
    if (n.t < a || n.t >= b) return;
    const t = Math.round(n.t * 40);
    if (!chords.has(t)) chords.set(t, []);
    const chord = chords.get(t);
    chord.push(n.key);
    rows.push({ n, id, chord });
  });
  const notes = rows
    .map(({ n, id, chord }) => {
      let onset = warp(n.t),
        len = warp(n.end) - onset,
        v = n.v;
      const high = Math.max(...chord),
        low = Math.min(...chord);
      for (const e of active) {
        if (
          n.t < e.start ||
          n.t >= e.stop ||
          (e.ids?.length && !e.ids.includes(id)) ||
          (e.staff && n.staff !== e.staff)
        )
          continue;
        const x = (n.t - e.start) / (e.stop - e.start);
        v +=
          e.level +
          e.swell * x +
          (high !== low ? (n.key === high ? e.voice : -e.voice * 0.35) : 0);
        onset +=
          e.delay / 1000 +
          (high === low
            ? 0
            : ((e.spread / 1000) * (n.key - low)) / (high - low));
        len *= e.length / 100;
      }
      onset = Math.max(0, onset);
      return [
        onset,
        Math.min(duration + 0.8, onset + Math.max(0.032, len)),
        n.key,
        clamp(Math.round(v), 1, 127),
        id,
      ];
    })
    .sort((x, y) => x[0] - y[0]);
  const last = new Map();
  for (const row of notes) {
    const prev = last.get(row[2]);
    if (prev && prev[1] > row[0])
      prev[1] = Math.max(prev[0] + 0.003, row[0] - 0.002);
    row[1] = Math.max(row[0] + 0.01, row[1]);
    last.set(row[2], row);
    duration = Math.max(duration, row[1]);
  }
  let base = 0;
  const pedal = [];
  // Continuous CC64, including the value at the beginning of a cut.
  let index = 0;
  for (let i = 0; i < steps; i += 2) {
    const t = a + i * dt;
    while (index < map.pedal.length && map.pedal[index][0] <= t)
      base = map.pedal[index++][1];
    let value = base;
    for (const e of active)
      if (e.pedal >= 0 && t >= e.start && t < e.stop)
        value =
          (warp(t) - warp(e.start)) * 1000 < e.catch
            ? 0
            : Math.round(e.pedal * 1.27);
    if (value !== (pedal.at(-1)?.[1] ?? 0)) pedal.push([warp(t), value]);
  }
  pedal.push([duration, 0]);
  return { duration, notes, pedal, warp };
}

const buffers = new Map();
// Keep decoded samples and concert renders within a phone-sized budget.
function cache(key, buffer) {
  const bytes = (b) => b.length * b.numberOfChannels * 4;
  let used = bytes(buffer);
  if (buffers.has(key)) buffers.delete(key);
  for (const b of buffers.values()) used += bytes(b);
  for (const [k, v] of buffers) {
    if (used <= 72 * 1024 ** 2) break;
    used -= bytes(v);
    buffers.delete(k);
  }
  if (used <= 72 * 1024 ** 2) buffers.set(key, buffer);
}
let ctx,
  live,
  token = 0;
export function stop() {
  token++;
  if (live) {
    live.controller.abort();
    if (live.audio) {
      live.audio.pause();
      live.audio.removeAttribute("src");
      live.audio.load();
    }
    live.nodes.forEach((n) => {
      try {
        n.stop();
      } catch {}
    });
    live.master.disconnect();
    live = null;
  }
}
function load(url, signal) {
  if (buffers.has(url)) return Promise.resolve(buffers.get(url));
  return fetch(url, { signal }).then(async (r) => {
    if (!r.ok)
      throw Error("Could not load the sound. Retry or choose another piano.");
    const b = await ctx.decodeAudioData(await r.arrayBuffer());
    if (signal.aborted) throw new DOMException("Stopped", "AbortError");
    if (b.duration < 15) {
      cache(url, b);
    }
    return b;
  });
}
function gainNode(dest, value) {
  const node = ctx.createGain();
  node.gain.value = value;
  node.connect(dest);
  return node;
}
function sampleKey(key, v) {
  const pitch = clamp(Math.round(key / 3) * 3, 24, 105);
  const layer = clamp(Math.round((v - 7) / 16) * 2, 2, 14);
  return "/api/studio?op=sample&key=" + pitch + "&layer=" + layer;
}
export async function listen({
  music,
  bank,
  url,
  offset = 0,
  end,
  loop = false,
  volume = 1,
  samples = true,
  onReady,
  onEnd,
  onTick,
  onError,
}) {
  stop();
  const current = token;
  ctx ??= new AudioContext();
  const master = gainNode(ctx.destination, volume),
    controller = new AbortController(),
    signal = controller.signal,
    nodes = [];
  live = { master, controller, nodes };
  try {
    await ctx.resume();
    if (current !== token) return;
    let single,
      duration,
      pool = new Map();
    if (url) {
      // Stream full recitals via the byte-range endpoint. Decoding a whole
      // album into an AudioBuffer can exhaust a phone's memory.
      const el = (live.audio = new Audio());
      el.preload = "metadata";
      const node = ctx.createMediaElementSource(el);
      node.connect(master);
      const fail = () => {
        if (current === token) {
          stop();
          onError(
            "Recording unavailable. Check the file or try a different browser.",
          );
        }
      };
      el.addEventListener("error", fail, { signal });
      el.src = url;
      el.onloadedmetadata = () => {
        if (current !== token) return;
        duration = Math.min(end || el.duration, el.duration) - offset;
        if (duration <= 0.02) return fail();
        el.currentTime = offset;
      };
      const finish = () => {
        if (current !== token) return;
        if (loop) {
          el.currentTime = offset;
          el.play().catch(fail);
        } else {
          stop();
          onEnd();
        }
      };
      el.onended = finish;
      await el.play();
      if (current !== token) return;
      onReady(duration, {
        pause: () => el.pause(),
        resume: () => el.play(),
        seek: (fraction) => {
          if (Number.isFinite(duration))
            el.currentTime =
              offset +
              clamp(fraction * duration, 0, Math.max(0, duration - 0.01));
        },
        setLoop: (value) => {
          loop = value;
        },
      });
      const tick = () => {
        if (current !== token) return;
        const elapsed = Math.max(0, el.currentTime - offset);
        if (el.duration && Number.isFinite(el.duration))
          duration = Math.min(end || el.duration, el.duration) - offset;
        if (elapsed >= duration) finish();
        else
          onTick(
            elapsed,
            Number.isFinite(duration) ? duration : Math.max(1, elapsed),
          );
        if (current === token) requestAnimationFrame(tick);
      };
      tick();
      return;
    } else {
      duration = music.duration;
      if (!music.notes.length)
        throw Error("No played notes here. Select another passage.");
      if (bank) {
        if (duration > 90)
          throw Error("Choose up to 90 seconds for a concert piano preview.");
        const body = {
          bank,
          duration,
          notes: music.notes.map((n) => n.slice(0, 4)),
          pedal: music.pedal,
        };
        const key = JSON.stringify(body);
        if (buffers.has(key)) single = buffers.get(key);
        else {
          const response = await fetch("/api/studio?op=piano", {
            method: "POST",
            signal,
            headers: {
              "X-Practice-Room": "studio",
              "Content-Type": "application/json",
            },
            body: key,
          });
          if (!response.ok) throw Error((await response.json()).error);
          single = await ctx.decodeAudioData(await response.arrayBuffer());

          if (current !== token) return;
          cache(key, single);
        }
      } else if (samples) {
        const queue = [
          ...new Set(music.notes.map(([, , k, v]) => sampleKey(k, v))),
        ];
        await Promise.all(
          Array.from({ length: 6 }, async () => {
            while (queue.length) {
              const u = queue.pop();
              pool.set(u, await load(u, signal));
            }
          }),
        );
      }
    }
    if (token !== current) return;
    const start = ctx.currentTime + 0.08;
    function schedule(at) {
      if (single) {
        const node = ctx.createBufferSource();
        node.buffer = single;
        node.connect(master);
        nodes.push(node);
        node.start(at, offset, !loop ? single.duration : duration);
        node.onended = () => {
          node.disconnect();
          const i = nodes.indexOf(node);
          if (i >= 0) nodes.splice(i, 1);
        };
        return;
      }
      for (const [t, u, key, v] of music.notes) {
        const source = samples
          ? ctx.createBufferSource()
          : ctx.createOscillator();
        let gain = 0.066 * (v / 80) ** 1.7;
        if (samples) {
          const id = sampleKey(key, v),
            root = clamp(Math.round(key / 3) * 3, 24, 105);
          source.buffer = pool.get(id);
          source.playbackRate.value = 2 ** ((key - root) / 12);
          gain = 0.45 * (v / 80) ** 0.9;
        } else {
          source.type = "triangle";
          source.frequency.value = 440 * 2 ** ((key - 69) / 12);
        }
        const amp = gainNode(master, gain);
        const press = at + t;
        let release = u,
          depth = 0;
        for (const [p, d] of music.pedal) {
          if (p <= u) depth = d;
          else if (d < 48) {
            if (depth >= 64) release = p;
            break;
          }
        }
        const damping = 0.052 + Math.min(63, depth) * 0.002;
        amp.gain.setValueAtTime(0, press);
        amp.gain.linearRampToValueAtTime(gain, press + 0.004);
        if (!samples) amp.gain.setTargetAtTime(0.0001, press + 0.006, 0.67);
        amp.gain.setTargetAtTime(0, at + release, damping);
        source.connect(amp);
        nodes.push(source);
        source.start(press);
        source.stop(at + release + damping * 6);
        source.onended = () => {
          source.disconnect();
          amp.disconnect();
          const i = nodes.indexOf(source);
          if (i >= 0) nodes.splice(i, 1);
        };
      }
    }
    schedule(start);
    let boundary = duration;
    onReady(duration);
    function tick() {
      if (current !== token) return;
      const t = Math.max(0, ctx.currentTime - start);
      if (loop && t > boundary - 0.07) {
        if (t > boundary) boundary = t + 0.025;
        schedule(start + boundary);
        boundary += duration;
      }
      if (!loop && t >= duration + (bank && !url ? 1.55 : url ? 0 : 0.42)) {
        stop();
        onEnd();
        return;
      }
      onTick(loop ? t % duration : Math.min(t, duration), duration);
      requestAnimationFrame(tick);
    }
    tick();
  } catch (e) {
    if (token === current) {
      stop();
      onError(e.message);
    }
  }
}
