import ts from "typescript"
import { readFileSync } from "node:fs"
import assert from "node:assert/strict"
import test from "node:test"

test("dictation recovers after stalled start, stop and late callbacks", () => {
  const source = readFileSync(new URL("../src/lib/useVoice.ts", import.meta.url), "utf8")
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  let current, cleanup, listening, timer, transcript, errors = 0
  class Recognition {
    start() { current = this }
    stop() {}
    abort() { this.aborted = true }
  }
  const api = {}
  const browser = { SpeechRecognition: Recognition, setTimeout: fn => { timer = fn }, clearTimeout: () => { timer = null } }
  const react = { useRef: () => ({current:null}), useEffect: fn => { cleanup = fn() }, useState: () => [false, v => { listening = v }] }
  new Function("exports","window","require",js)(api,browser,()=>react)
  const voice = api.useVoice(true,"hi-IN")
  const toggle = () => voice.toggle(t => { transcript = t }, () => { errors++ })
  toggle()
  assert.equal(current.lang,"hi-IN")
  const lateEnd = current.onend
  timer()
  assert.equal(current.aborted,true)
  assert.equal(listening,false)
  toggle()
  lateEnd()
  assert.equal(listening,true)
  toggle()
  timer()
  assert.equal(errors,2)
  assert.equal(listening,false)
  toggle()
  current.onresult({results:[[{transcript:"sales"}]]})
  assert.equal(transcript,"sales")
  assert.equal(timer,null)
  toggle()
  cleanup()
  assert.equal(current.aborted,true)
  assert.equal(timer,null)
})
