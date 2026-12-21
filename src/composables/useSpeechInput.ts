/**
 * 语音输入（Web Speech API）
 * 供「农技问答」与「诊断第 3 步·说症状」共用，保证降级口径一致：
 * 不支持 / 拒绝权限 / 断网 / 无设备 / 启动挂起时，一律保留文字输入并明确解释原因。
 * 仅普通话（zh-CN），不宣称支持云南方言。
 */
import { ref, onBeforeUnmount } from 'vue'
import { useAppStore } from '@/stores/app'

export const useSpeechInput = (onText: (text: string) => void, listeningText = '正在聆听，请说出作物和症状…') => {
  const store = useAppStore()
  const listening = ref(false)
  const hint = ref('')
  let recognition: any = null
  let startTimer: ReturnType<typeof setTimeout> | null = null

  const speechCtor = () =>
    (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
  const supported = () => !!speechCtor()

  const clearStartTimer = () => {
    if (startTimer) clearTimeout(startTimer)
    startTimer = null
  }

  const stop = () => {
    clearStartTimer()
    try { recognition?.stop() } catch { /* 未启动时忽略 */ }
    listening.value = false
  }

  const fail = (text: string) => {
    hint.value = text
    listening.value = false
    store.showToast(text, 'info')
  }

  const toggle = () => {
    if (listening.value) return stop()
    const Ctor = speechCtor()
    if (!Ctor) {
      return fail('当前浏览器不支持语音提问，请直接输入文字；Chrome / Edge 可开启麦克风')
    }
    try {
      recognition = new Ctor()
      recognition.lang = 'zh-CN'
      recognition.continuous = false
      recognition.interimResults = false
      recognition.maxAlternatives = 1
      // 无麦克风设备 / 权限未弹窗时 start() 会静默挂起，先给可见反馈并加超时兜底
      hint.value = '正在启动语音识别，若浏览器提示权限请允许…'
      let started = false
      startTimer = setTimeout(() => {
        if (!started) {
          hint.value = '语音识别未响应，已保留文字输入，可直接打字'
          stop()
        }
      }, 8000)

      recognition.onstart = () => {
        started = true
        clearStartTimer()
        listening.value = true
        hint.value = listeningText
      }
      recognition.onresult = (e: any) => {
        started = true
        clearStartTimer()
        const text = String(e.results?.[0]?.[0]?.transcript || '').trim()
        if (!text) return
        onText(text)
        hint.value = '已转成文字，确认无误后再提交'
      }
      recognition.onerror = (e: any) => {
        started = true
        clearStartTimer()
        const code = String(e?.error || '')
        fail(
          code === 'not-allowed' || code === 'service-not-allowed'
            ? '麦克风权限被拒绝，请在浏览器地址栏允许后重试，或直接输入文字'
            : code === 'network'
              ? '语音识别需要联网，当前不可用，已保留文字输入'
              : code === 'no-speech'
                ? '没有听清，请靠近麦克风再说一次，或直接输入文字'
                : '语音识别未成功，已保留文字输入'
        )
      }
      recognition.onend = () => {
        clearStartTimer()
        listening.value = false
      }
      recognition.start()
    } catch {
      fail('语音功能启动失败，请直接输入文字')
    }
  }

  onBeforeUnmount(stop)
  return { listening, hint, supported, toggle, stop }
}
