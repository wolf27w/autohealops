import { useState } from 'react'
import { usePolling } from '../../hooks/usePolling'

function TerminalWatermark({ hostName }: { hostName: string }) {
  const [now, setNow] = useState(() => new Date())
  // 水印时间刷新（30s tick）
  usePolling(() => setNow(new Date()), 30000)

  const username = (() => {
    try {
      const raw = localStorage.getItem('user')
      if (raw) {
        const u = JSON.parse(raw)
        if (u && typeof u.username === 'string') return u.username
      }
    } catch { /* ignore */ }
    return '未知用户'
  })()

  const pad = (n: number) => String(n).padStart(2, '0')
  const ts = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
  const text = [username, hostName, ts].filter(Boolean).join(' · ')

  const tiles: { top: string; left: string }[] = []
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 4; c++) {
      tiles.push({ top: `${r * 18}%`, left: `${c * 26}%` })
    }
  }

  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none', zIndex: 10 }}>
      {tiles.map((t, i) => (
        <span
          key={i}
          style={{
            position: 'absolute', top: t.top, left: t.left,
            transform: 'rotate(-20deg)', opacity: 0.07, color: 'var(--faint)',
            fontSize: 13, whiteSpace: 'nowrap', userSelect: 'none',
          }}
        >{text}</span>
      ))}
    </div>
  )
}

export default TerminalWatermark
