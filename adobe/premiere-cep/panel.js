'use strict'

const zh = navigator.language.startsWith('zh')
const label = (en, cn) => zh ? cn : en
const statusLine = document.querySelector('p')
const code = document.querySelector('#code')
const button = document.querySelector('button')
const promptText = label(statusLine.textContent, '输入配对码，允许 Aritsia 在 Premiere Pro 中运行脚本。')
let bridge

function reset(message) {
  if (bridge) bridge.disconnect()
  bridge = undefined
  code.hidden = false
  code.required = true
  code.value = ''
  button.disabled = false
  button.textContent = label('Pair', '配对')
  statusLine.textContent = message
}

document.documentElement.lang = zh ? 'zh' : 'en'
reset(promptText)
document.querySelector('form').addEventListener('submit', (event) => {
  event.preventDefault()
  if (bridge) return reset(promptText)
  button.disabled = true
  try {
    const { fileURLToPath } = window.cep_node.require('url')
    const { listen } = window.cep_node.require(fileURLToPath(new URL('./server.js', location.href).href))
    bridge = listen(code.value, (script, done) => window.__adobe_cep__.evalScript(script, done))
    code.value = ''
    bridge.once('error', (error) => reset(error.message))
    bridge.once('listening', () => {
      code.hidden = true
      code.required = false
      button.disabled = false
      button.textContent = label('Disconnect', '断开连接')
      statusLine.textContent = label(
        'Paired. Return to Aritsia and choose Continue. Leave this panel open.',
        '已连接。请返回 Aritsia 点击继续，并保持本面板开启。'
      )
    })
  } catch (error) {
    reset(error.message)
  }
})
window.addEventListener('beforeunload', () => { if (bridge) bridge.disconnect() })
