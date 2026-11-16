/**
 * Plays a stretch of a recording of any length by fetching it in consecutive chunks (a recording
 * can be hours long, so it is never loaded whole). The next chunk is fetched while the current
 * one plays, and never more than about one chunk ahead.
 */

/**
 * The context time of the sound coming out of the speakers now. `currentTime` is the time of the
 * audio being handed to the output, which leads what is heard by the output latency (large
 * with Bluetooth).
 */
function heardTime(context) {
  if (typeof context.getOutputTimestamp === 'function') return context.getOutputTimestamp().contextTime;
  return context.currentTime - (context.outputLatency ?? 0);
}

export class SegmentPlayer {
  /** `fetchSegment(start, end)` resolves to a WAV file (ArrayBuffer) of those seconds. */
  constructor(fetchSegment, chunkSeconds) {
    this.fetchSegment = fetchSegment;
    this.chunkSeconds = chunkSeconds;
    this.context = null;
    this.token = 0;
    this.playing = false;
    this.sources = [];
    this.frame = 0;
    this.onEnd = null;
  }

  /**
   * Play seconds [from, to]. `onTick(t)` reports the playback position about every frame,
   * `onEnd()` is called once when playback stops (finished, stopped or failed) and
   * `onError(error)` if a chunk could not be fetched.
   */
  play(from, to, { onTick, onEnd, onError }) {
    this.stop();
    if (!this.context) this.context = new AudioContext();
    const context = this.context;
    const token = ++this.token;
    this.playing = true;
    this.onEnd = onEnd;

    const scheduled = []; // {start (recording time), at (context time), duration}
    const chunk = (start) => {
      const end = Math.min(to, start + this.chunkSeconds);
      return this.fetchSegment(start, end)
        .then(wav => context.decodeAudioData(wav))
        .then(audio => ({ start, end, audio }));
    };

    const run = async () => {
      // the clock must be running before chunks are placed on it
      await context.resume();
      if (token !== this.token) return;
      let cursor = from;
      let at = null;
      let pending = chunk(cursor);
      while (cursor < to) {
        const { end, audio } = await pending;
        if (token !== this.token) return;
        cursor = end;
        if (cursor < to) pending = chunk(cursor);
        const source = context.createBufferSource();
        source.buffer = audio;
        source.connect(context.destination);
        if (at === null) at = context.currentTime + 0.05;
        source.start(at);
        scheduled.push({ start: end - audio.duration, at, duration: audio.duration });
        at += audio.duration;
        this.sources.push(source);
        // Do not run far ahead of the playback position
        while (token === this.token && at - context.currentTime > this.chunkSeconds) {
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        if (token !== this.token) return;
      }
      this.finishAt = at;
    };
    this.finishAt = null;
    run().catch(error => {
      if (token !== this.token) return;
      this.stop();
      onError(error);
    });

    const tick = () => {
      if (token !== this.token) return;
      const now = heardTime(context);
      const current = scheduled.findLast(s => now >= s.at);
      if (current) onTick(Math.min(to, current.start + (now - current.at)));
      if (this.finishAt !== null && now >= this.finishAt) { this.stop(); return; }
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  stop() {
    this.token++;
    cancelAnimationFrame(this.frame);
    for (const source of this.sources) {
      try { source.stop(); } catch { /* not started yet or already ended */ }
    }
    this.sources = [];
    const onEnd = this.onEnd;
    this.onEnd = null;
    const wasPlaying = this.playing;
    this.playing = false;
    if (wasPlaying && onEnd) onEnd();
  }

  dispose() {
    this.stop();
    if (this.context) this.context.close();
    this.context = null;
  }
}
