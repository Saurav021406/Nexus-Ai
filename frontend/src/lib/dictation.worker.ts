import { env, pipeline } from '@huggingface/transformers'

env.allowLocalModels = false
if (env.backends.onnx.wasm) env.backends.onnx.wasm.numThreads = 1

self.onmessage = async ({ data }: MessageEvent<{ audio: Float32Array, language: string }>) => {
  if (!data.audio.length || data.audio.length > 488000 || !['en','hi','es'].includes(data.language)) {
    self.postMessage({ error: true })
    return
  }
  try {
    const transcribe = await pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny', {
      revision: '5332fcc35e32a33b86612b9a57a89be7906102b1', dtype: 'q8', device: 'wasm',
    })
    self.postMessage({ ready: true })
    const result = await transcribe(data.audio, { language: data.language, task: 'transcribe', max_new_tokens: 100 })
    self.postMessage({ text: (Array.isArray(result) ? result[0] : result)?.text.trim() })
  } catch {
    self.postMessage({ error: true })
  }
}
