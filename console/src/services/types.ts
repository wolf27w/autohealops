// 跨域共享的轻量类型（domain service 内部使用，不通过 barrel 对外暴露）
export type Payload = Record<string, unknown>
