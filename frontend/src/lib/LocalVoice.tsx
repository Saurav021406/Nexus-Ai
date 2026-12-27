import { useEffect, useRef, useState } from 'react'
import type { Locale } from './locale'

const labels = {
  en: ['Record', 'Stop', 'Voice file', 'Loading speech model…', 'Transcribing…', 'Allow microphone access or choose an audio clip.', 'Use a clear recording up to 30 seconds and 5 MB.', 'Could not transcribe. Check your connection and try again.', 'On-device voice · First use downloads the model (~75 MB).'],
  hi: ['रिकॉर्ड करें', 'रोकें', 'ऑडियो फ़ाइल', 'वॉइस मॉडल लोड हो रहा है…', 'लिख रहे हैं…', 'माइक की अनुमति दें या ऑडियो चुनें।', '30 सेकंड और 5 MB तक की साफ़ रिकॉर्डिंग चुनें।', 'ऑडियो समझ नहीं आया। कनेक्शन जाँचकर फिर कोशिश करें।', 'ऑडियो इसी डिवाइस पर रहता है। पहली बार लगभग 75 MB डाउनलोड होगा।'],
  es: ['Grabar', 'Parar', 'Archivo de voz', 'Cargando modelo…', 'Transcribiendo…', 'Permite el micrófono o elige un archivo.', 'Usa un audio claro de hasta 30 segundos y 5 MB.', 'No se pudo transcribir. Revisa la conexión e inténtalo de nuevo.', 'Audio local · La primera vez se descargan unos 75 MB.'],
}

function prepareSpeechAudio(decoded: AudioBuffer): Float32Array {
  // Select the clearest channel rather than dropping speech from a quiet first channel.
  let audio = decoded.getChannelData(0)
  let bestEnergy = 0
  for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
    const samples = decoded.getChannelData(channel)
    let energy = 0
    for (const sample of samples) energy += sample * sample
    if (energy > bestEnergy) {
      audio = samples
      bestEnergy = energy
    }
  }
  let peak = 0
  for (const sample of audio) peak = Math.max(peak, Math.abs(sample))
  if (peak < 0.003) return new Float32Array()
  // Boost quiet inputs without changing loud recordings or clipping the signal.
  const gain = Math.min(6, 0.8 / peak)
  return gain > 1 ? audio.map(sample => sample * gain) : audio
}

export function LocalVoice({ locale, disabled, onBusy, onText }: {
  locale: Locale, disabled: boolean, onBusy: (busy: boolean) => void, onText: (text: string) => void
}) {
  const t = labels[locale]
  const [phase, setPhase] = useState(0)
  const [captureError, setCaptureError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const mic = useRef<MediaRecorder | null>(null)
  const worker = useRef<Worker | null>(null)
  const timer = useRef<number>()
  const generation = useRef(0)
  const busy = phase === 1 || phase === 3 || phase === 4 || phase === 9

  function release() {
    generation.current++
    window.clearTimeout(timer.current)
    const recorder = mic.current
    mic.current = null
    if (recorder) {
      recorder.onstop = recorder.onerror = recorder.ondataavailable = null
      recorder.stream.getTracks().forEach(track => track.stop())
    }
    worker.current?.terminate()
    worker.current = null
  }
  useEffect(() => release, [])
  useEffect(() => {
    onBusy(busy)
    return () => onBusy(false)
  }, [busy, onBusy])
  function finish(status: number) { release(); setPhase(status) }

  async function decode(blob: Blob) {
    release()
    const id = generation.current
    if (!blob.size || blob.size > 5 * 1024 * 1024) return finish(6)
    setPhase(3)
    timer.current = window.setTimeout(() => finish(7), 150000)
    try {
      const ctx = new OfflineAudioContext(1, 1, 16000)
      const decoded = await ctx.decodeAudioData(await blob.arrayBuffer())
      if (id !== generation.current) return
      if (decoded.duration > 30.5) return finish(6)
      const audio = prepareSpeechAudio(decoded)
      if (!audio.length) return finish(6)
      const task = new Worker(new URL('./dictation.worker.ts', import.meta.url), { type: 'module' })
      worker.current = task
      task.onerror = () => finish(7)
      task.onmessage = ({ data }) => {
        if (id !== generation.current) return
        if (data.ready) return setPhase(4)
        if (!data.text) return finish(7)
        onText(data.text)
        finish(0)
      }
      task.postMessage({ audio, language: locale }, [audio.buffer])
    } catch {
      if (id === generation.current) finish(6)
    }
  }

  async function record() {
    const id = generation.current
    setCaptureError('')
    setPhase(9)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const stop = () => stream.getTracks().forEach(track => track.stop())
      if (id !== generation.current) return stop()
      let recorder: MediaRecorder
      try { recorder = new MediaRecorder(stream) } catch { stop(); return finish(5) }
      mic.current = recorder
      const chunks: Blob[] = []
      recorder.ondataavailable = e => chunks.push(e.data)
      recorder.onerror = () => finish(5)
      recorder.onstop = () => { stop(); void decode(new Blob(chunks, { type: recorder.mimeType })) }
      recorder.start()
      setPhase(1)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => recorder.stop(), 29000)
    } catch (error) {
      if (id !== generation.current) return
      if (error instanceof DOMException) setCaptureError(error.name)
      finish(5)
    }
  }

  return <div className="flex basis-full flex-wrap items-center gap-2 text-xs text-slate-300">
    <button type="button" className="nexus-utility" disabled={disabled && !busy}
      onClick={() => {
        if (phase === 1 && mic.current?.state === 'recording') {
          window.clearTimeout(timer.current)
          mic.current.stop()
        } else if (busy) finish(0)
        else void record()
      }}>{phase === 1 ? t[1] : busy ? ({ en: 'Cancel', hi: 'रद्द करें', es: 'Cancelar' }[locale]) : t[0]}</button>
    <button type="button" className="nexus-utility" disabled={disabled || busy} onClick={() => file.current?.click()}>{t[2]}</button>
    <input ref={file} hidden type="file" accept="audio/*" aria-label={t[2]} onChange={e => {
      const clip = e.target.files?.[0]
      e.target.value = ''
      if (clip) void decode(clip)
    }}/>
    <span role="status">{phase === 1
      ? ({ en: '● Listening · 30 s max', hi: '● सुन रहा है · 30 सेकंड', es: '● Escuchando · 30 s' }[locale])
      : phase === 9 ? t[5] : t[phase || 8]}{phase === 5 && captureError && ` (${captureError})`}</span>
  </div>
}
