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
  const [listening, setListening] = useState(false)

  useEffect(() => () => {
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
      recognition.current.stop()
      return
    }
    if (!BrowserRecognition) return
    const recognizer = new BrowserRecognition()
    recognizer.lang = language
    recognizer.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript
      if (transcript) onTranscript(transcript)
    }
    recognizer.onerror = onError
    recognizer.onend = () => {
      recognition.current = null
      setListening(false)
    }
    try {
      recognition.current = recognizer
      recognizer.start()
      setListening(true)
    } catch {
      recognition.current = null
      setListening(false)
      onError()
    }
  }

  return { supported: Boolean(BrowserRecognition), listening: active && listening && recognition.current !== null, toggle }
}
