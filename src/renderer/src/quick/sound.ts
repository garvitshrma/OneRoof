// A soft water-drop "blub", made in code (no sound file): a quick sine tone
// whose pitch jumps up, the way a bubble pops. Quiet on purpose.
let ctx: AudioContext | null = null

export function blub(): void {
  try {
    ctx ??= new AudioContext()
    const t = ctx.currentTime
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(260, t)
    osc.frequency.exponentialRampToValueAtTime(720, t + 0.07)
    osc.frequency.exponentialRampToValueAtTime(520, t + 0.15)
    gain.gain.setValueAtTime(0.0001, t)
    gain.gain.exponentialRampToValueAtTime(0.16, t + 0.012)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.19)
    osc.connect(gain).connect(ctx.destination)
    osc.start(t)
    osc.stop(t + 0.21)
  } catch {
    // no audio device: stay silent
  }
}
