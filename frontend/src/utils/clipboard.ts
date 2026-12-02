// 复制文本公共件：优先 navigator.clipboard，失败降级 textarea + execCommand，再失败提示。
import { message } from 'antd'

export async function copyText(text: string, okMsg = '已复制'): Promise<void> {
  if (!text) return
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      message.success(okMsg)
      return
    }
    throw new Error('clipboard unavailable')
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(ta)
      if (ok) message.success(okMsg)
      else message.error('复制失败，请手动复制')
    } catch {
      message.error('复制失败，请手动复制')
    }
  }
}
