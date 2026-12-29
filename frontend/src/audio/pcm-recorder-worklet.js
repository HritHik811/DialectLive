/**
 * AudioWorkletProcessor that runs on the audio render thread. It receives
 * whatever sample rate the mic's AudioContext is running at, resamples to
 * 16kHz (what Gemini Live expects for input), converts to PCM16, and posts
 * the raw bytes back to the main thread in ~40ms chunks.
 *
 * Two things matter for speech recognition quality here:
 *
 *  - The resampler is CONTINUOUS across render blocks. The browser delivers
 *    128 samples at a time, which is not a whole number of 16kHz samples
 *    (128 / 3 = 42.67 at 48kHz). Rounding down per block drops audio and puts
 *    a small jump in the waveform hundreds of times a second, so the fractional
 *    read position is carried over to the next block instead.
 *  - A low-pass filter runs before samples are discarded. Without it, sound
 *    above 8kHz (s, f, t, sh, room noise) folds back into the speech band.
 */
const TARGET_SAMPLE_RATE = 16000;
// 40ms: Google recommends 20-40ms, and a bigger chunk is added delay.
const CHUNK_SAMPLES = TARGET_SAMPLE_RATE / 25;
const HALF_TAPS = 32; // filter reach on each side, in input samples
const TAPS = HALF_TAPS * 2;
const PHASES = 128; // sub-sample positions the filter is precomputed for

/** Windowed-sinc low-pass filters, one per sub-sample position. */
function buildFilterBank(inputRate) {
  // Cycles per input sample. 0.45 rather than 0.5 leaves room for the roll-off.
  const cutoff = (0.45 * Math.min(TARGET_SAMPLE_RATE, inputRate)) / inputRate;
  const bank = [];
  for (let phase = 0; phase < PHASES; phase++) {
    const taps = new Float32Array(TAPS);
    let sum = 0;
    for (let k = 0; k < TAPS; k++) {
      const x = k - (HALF_TAPS - 1) - phase / PHASES;
      const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
      const w = Math.max(-1, Math.min(1, x / HALF_TAPS));
      const window = 0.42 + 0.5 * Math.cos(Math.PI * w) + 0.08 * Math.cos(2 * Math.PI * w);
      taps[k] = sinc * window;
      sum += taps[k];
    }
    for (let k = 0; k < TAPS; k++) taps[k] /= sum; // keep the volume unchanged
    bank.push(taps);
  }
  return bank;
}

class PCMRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // `sampleRate` is a global provided by AudioWorkletGlobalScope.
    this._ratio = sampleRate / TARGET_SAMPLE_RATE;
    this._bank = buildFilterBank(sampleRate);
    this._history = new Float32Array(TAPS); // unread input, oldest first
    this._position = HALF_TAPS - 1; // fractional read position in _history
    this._chunk = new Int16Array(CHUNK_SAMPLES);
    this._chunkLength = 0;
  }

  _pushSample(value) {
    const clipped = Math.max(-1, Math.min(1, value));
    this._chunk[this._chunkLength++] = Math.round(clipped < 0 ? clipped * 0x8000 : clipped * 0x7fff);
    if (this._chunkLength === CHUNK_SAMPLES) {
      const full = this._chunk;
      this.port.postMessage(full.buffer, [full.buffer]);
      this._chunk = new Int16Array(CHUNK_SAMPLES);
      this._chunkLength = 0;
    }
  }

  process(inputs) {
    const channelData = inputs[0]?.[0]; // mono
    if (!channelData) return true;

    const samples = new Float32Array(this._history.length + channelData.length);
    samples.set(this._history);
    samples.set(channelData, this._history.length);

    let position = this._position;
    // Only read positions whose whole filter window has already arrived.
    while (Math.floor(position) + HALF_TAPS + 1 < samples.length) {
      let index = Math.floor(position);
      let phase = Math.round((position - index) * PHASES);
      if (phase === PHASES) {
        phase = 0;
        index += 1;
      }
      const taps = this._bank[phase];
      const first = index - (HALF_TAPS - 1);
      let value = 0;
      for (let k = 0; k < TAPS; k++) value += samples[first + k] * taps[k];
      this._pushSample(value);
      position += this._ratio;
    }

    // Keep what the next read still needs, and carry the position over.
    const consumed = Math.floor(position) - (HALF_TAPS - 1);
    this._history = samples.slice(consumed);
    this._position = position - consumed;
    return true;
  }
}

registerProcessor("pcm-recorder-processor", PCMRecorderProcessor);
