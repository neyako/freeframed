import { refreshAccessToken } from './auth'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'
const AUTH_ENDPOINTS = new Set(['/auth/login', '/auth/refresh', '/auth/logout'])

export class ApiError extends Error {
  status: number
  detail: string

  constructor(status: number, detail: string) {
    super(detail)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
  }
}

interface RequestOptions {
  headers?: Record<string, string>
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  options?: RequestOptions,
): Promise<T> {
  const isRawBody = body instanceof FormData || body instanceof Blob

  const buildHeaders = (token: string | null): Record<string, string> => {
    const headers: Record<string, string> = isRawBody
      ? {}
      : { 'Content-Type': 'application/json', ...options?.headers }
    // FormData sets its own multipart boundary; a raw Blob carries its type
    if (body instanceof Blob && body.type) {
      headers['Content-Type'] = body.type
    }
    if (token) {
      headers['Authorization'] = `Bearer ${token}`
    }
    return headers
  }

  const execute = (token: string | null): Promise<Response> =>
    fetch(`${API_URL}${path}`, {
      method,
      headers: buildHeaders(token),
      body: isRawBody
        ? (body as BodyInit)
        : body !== undefined
          ? JSON.stringify(body)
          : undefined,
      credentials: 'include',
    })

  let response = await execute(null)

  // On 401, attempt a token refresh and retry once
  if (response.status === 401 && !AUTH_ENDPOINTS.has(path)) {
    const newToken = await refreshAccessToken()
    if (newToken) {
      response = await execute(newToken)
    }
  }

  if (!response.ok) {
    let detail = response.statusText
    try {
      const errorBody = await response.json()
      if (errorBody?.detail) {
        if (typeof errorBody.detail === 'string') {
          detail = errorBody.detail
        } else if (Array.isArray(errorBody.detail)) {
          // FastAPI validation errors: [{loc: [...], msg: "...", type: "..."}]
          detail = errorBody.detail
            .map((e: { msg?: string }) => e.msg || 'Validation error')
            .join('; ')
        } else {
          detail = JSON.stringify(errorBody.detail)
        }
      }
    } catch {
      // ignore parse errors; use statusText as fallback
    }
    throw new ApiError(response.status, detail)
  }

  if (response.status === 204 || response.headers.get('content-length') === '0') {
    return undefined as unknown as T
  }

  const contentType = response.headers.get('content-type')
  if (!isRawBody && (!contentType || !contentType.includes('application/json'))) {
    return undefined as unknown as T
  }

  const text = await response.text()
  return text ? (JSON.parse(text) as T) : (undefined as unknown as T)
}

export const api = {
  get: <T>(path: string, options?: RequestOptions) =>
    request<T>('GET', path, undefined, options),

  post: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>('POST', path, body, options),

  put: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>('PUT', path, body, options),

  patch: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>('PATCH', path, body, options),

  delete: <T>(path: string, options?: RequestOptions) =>
    request<T>('DELETE', path, undefined, options),

  upload: <T>(path: string, formData: FormData) =>
    request<T>('POST', path, formData),

  /** Raw binary body (e.g. an image/jpeg Blob), sent as-is with its type */
  putBlob: <T>(path: string, blob: Blob) =>
    request<T>('PUT', path, blob),
}
