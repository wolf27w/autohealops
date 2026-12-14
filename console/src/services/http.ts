// 统一 HTTP 客户端：axios 实例 + token 注入 + 业务码解包 + 登录失效提示
// 所有 domain service / api.ts 都从这里取实例，避免每个模块重复配置拦截器。
import axios from 'axios'
import type { AxiosRequestConfig } from 'axios'
import { message, Modal } from 'antd'

const api = axios.create({
  baseURL: '/api/v1',
  timeout: 30000,
})

// 登录失效：弹一次可点的「去登录」（并发 401 只弹一个，不直接静默跳走）
let loginPrompting = false
function promptLogin() {
  if (loginPrompting) return
  loginPrompting = true
  localStorage.removeItem('token')
  Modal.confirm({
    title: '登录已过期',
    content: '当前登录状态已失效，请重新登录后继续操作。',
    okText: '去登录',
    cancelText: '留在本页',
    onOk: () => { window.location.href = '/login' },
    afterClose: () => { loginPrompting = false },
  })
}

// 请求拦截器：添加 token
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token')
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

// 响应拦截器：统一错误处理；成功时把 AxiosResponse 解包为 body.data
api.interceptors.response.use(
  (response) => {
    const body = response.data
    // 文件下载（blob）/ 纯文本（cast 录像等）：不做业务码解包
    if (response.config.responseType === 'blob' || response.config.responseType === 'text') return body
    if (body && body.code !== 200) {
      // 428 = 需要审核（数据库操作审核机制）：不弹全局错误，交给调用方弹「提交审核」
      if (body.code === 428) {
        const err = new Error(body.message || '该操作需要审核') as Error & { needApproval?: boolean; approvalData?: unknown }
        err.needApproval = true
        err.approvalData = body.data
        return Promise.reject(err)
      }
      message.error(body.message || '请求失败')
      return Promise.reject(new Error(body.message))
    }
    return body.data
  },
  (error) => {
    if (error.response?.status === 401) {
      promptLogin()
    } else if (error.response?.status === 403) {
      message.error(error.response?.data?.detail || '无权限执行该操作')
    } else {
      message.error(error.response?.data?.detail || error.message || '网络错误')
    }
    return Promise.reject(error)
  },
)

// 统一的类型化请求封装：泛型返回 + 透传 axios 配置，domain service 从这里取用
// （避免每个模块各自手写 Promise<T> 断言）
export const http = {
  get: <T = unknown>(url: string, config?: AxiosRequestConfig) => api.get(url, config) as Promise<T>,
  post: <T = unknown>(url: string, data?: unknown, config?: AxiosRequestConfig) => api.post(url, data, config) as Promise<T>,
  put: <T = unknown>(url: string, data?: unknown, config?: AxiosRequestConfig) => api.put(url, data, config) as Promise<T>,
  patch: <T = unknown>(url: string, data?: unknown, config?: AxiosRequestConfig) => api.patch(url, data, config) as Promise<T>,
  delete: <T = unknown>(url: string, config?: AxiosRequestConfig) => api.delete(url, config) as Promise<T>,
}

export default api
