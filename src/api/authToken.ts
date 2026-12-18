/**
 * 登录令牌存储：默认只在会话内有效（sessionStorage），勾选「记住登录」才写入 localStorage。
 * 共享设备/演示环境不再默认长期驻留令牌；令牌只通过请求头传递，绝不进入 URL。
 */
const KEY = 'ylnz_token'

export const getToken = (): string =>
  localStorage.getItem(KEY) || sessionStorage.getItem(KEY) || ''

export const setToken = (token: string, remember = false) => {
  localStorage.removeItem(KEY)
  sessionStorage.removeItem(KEY)
  ;(remember ? localStorage : sessionStorage).setItem(KEY, token)
}

export const clearToken = () => {
  localStorage.removeItem(KEY)
  sessionStorage.removeItem(KEY)
}
