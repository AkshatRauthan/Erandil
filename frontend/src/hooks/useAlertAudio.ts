export type AlertTone = 'SONAR' | 'TICK' | 'BELL' | 'CHALLENGE';

export function playAlertChime(tone: AlertTone = 'SONAR') {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const playNote = (freq: number, start: number, dur: number, type: OscillatorType = 'sine', vol = 0.08) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(vol, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur);
    };

    if (tone === 'TICK') {
      playNote(1180, now, 0.09, 'triangle', 0.07);
    } else if (tone === 'BELL') {
      playNote(880, now, 0.25, 'sine', 0.08);
      playNote(1318.5, now + 0.08, 0.3, 'sine', 0.07);
    } else if (tone === 'CHALLENGE') {
      playNote(523.25, now, 0.14, 'triangle', 0.07);
      playNote(659.25, now + 0.1, 0.14, 'triangle', 0.07);
      playNote(783.99, now + 0.2, 0.25, 'triangle', 0.08);
    } else {
      // SONAR
      playNote(740, now, 0.18, 'sine', 0.07);
      playNote(987.77, now + 0.12, 0.24, 'sine', 0.06);
    }

    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 800);
  } catch {
    // ignore browser autoplay restrictions
  }
}

export function useAlertAudio() {
  return { playChime: playAlertChime };
}
