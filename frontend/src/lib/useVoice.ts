import { useEffect, useRef, useState } from 'react'

interface Recognition {
  lang: string
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onend: (() => void) | null
  onerror: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

const browser = window as Window & {
  SpeechRecognition?: new () => Recognition
  webkitSpeechRecognition?: new () => Recognition
}
const BrowserRecognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition

export function speak(text: string, language: string) {
  if (!('speechSynthesis' in window) || !text.trim()) return
  window.speechSynthesis.cancel()
  const speech = new SpeechSynthesisUtterance(text)
  speech.lang = language
  window.speechSynthesis.speak(speech)
}

export function useVoice(active: boolean, language: string) {
  const recognition = useRef<Recognition | null>(null)
  const timeout = useRef<number | undefined>(undefined)
  const [listening, setListening] = useState(false)

  useEffect(() => () => {
    window.clearTimeout(timeout.current)
    if (recognition.current) {
      recognition.current.onerror = null
      recognition.current.onend = null
      recognition.current.onresult = null
      recognition.current.abort()
      recognition.current = null
    }
    window.speechSynthesis?.cancel()
  }, [active, language])

  function toggle(onTranscript: (value: string) => void, onError: () => void) {
    if (recognition.current) {
      const current = recognition.current
      try {
        window.clearTimeout(timeout.current)
        timeout.current = window.setTimeout(() => current.onerror?.(), 2500)
        current.stop()
      } catch {
        current.onerror?.()
      }
      return
    }
    if (!BrowserRecognition) return
    const recognizer = new BrowserRecognition()
    recognizer.lang = language
    function finish(failed: boolean) {
      if (recognition.current !== recognizer) return
      window.clearTimeout(timeout.current)
      recognition.current = null
      recognizer.onresult = recognizer.onerror = recognizer.onend = null
      setListening(false)
      if (failed) {
        onError()
        try { recognizer.abort() } catch { /* Already closed */ }
      }
    }
    recognizer.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript
      if (transcript?.trim()) {
        onTranscript(transcript)
        finish(false)
      }
    }
    recognizer.onerror = () => finish(true)
    recognizer.onend = () => finish(false)
    try {
      recognition.current = recognizer
      setListening(true)
      // Some browser speech services never report an error or end event.
      timeout.current = window.setTimeout(() => finish(true), 25000)
      recognizer.start()
    } catch {
      finish(true)
    }
  }

  return { supported: Boolean(BrowserRecognition), listening: active && listening && recognition.current !== null, toggle }
}
