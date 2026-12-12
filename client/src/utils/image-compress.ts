export type CompressImageOptions = {
  /** 最长边像素，超出则等比缩小 */
  maxSide?: number
  /** 初始压缩质量 */
  quality?: number
  /** 静态图目标体积（字节），超过会继续降质量/缩尺寸 */
  maxBytes?: number
  /** GIF 动图直通体积上限（字节），默认 5MB */
  maxGifBytes?: number
}

const DEFAULTS: Required<CompressImageOptions> = {
  maxSide: 1280,
  quality: 0.82,
  maxBytes: 400 * 1024,
  maxGifBytes: 5 * 1024 * 1024,
}

const STICKER_MAX_SIDE = 360
const STICKER_MAX_STATIC_BYTES = 120 * 1024
const STICKER_MAX_GIF_BYTES = 2 * 1024 * 1024

export function isGifFile(file: Blob): boolean {
  const mime = (file.type || '').toLowerCase()
  if (mime === 'image/gif') return true
  if (file instanceof File && /\.gif$/i.test(file.name)) return true
  return false
}

export function imageExtOf(mime?: string): string {
  const m = (mime || '').split(';')[0].trim().toLowerCase()
  if (m === 'image/gif') return 'gif'
  if (m === 'image/webp') return 'webp'
  if (m === 'image/png') return 'png'
  return 'jpg'
}

async function loadSource(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' })
    } catch {
      /* 某些浏览器对 HEIC 等格式会失败，走 Image 兜底 */
    }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('图片读取失败'))
    }
    img.src = url
  })
}

function draw(
  source: ImageBitmap | HTMLImageElement,
  width: number,
  height: number,
  quality: number,
  mime: 'image/jpeg' | 'image/webp' = 'image/jpeg',
): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return Promise.reject(new Error('浏览器不支持图片压缩'))
  // JPEG 没有透明通道：先铺白底，避免 PNG 透明区变黑；WebP 保留透明通道
  if (mime === 'image/jpeg') {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
  } else {
    ctx.clearRect(0, 0, width, height)
  }
  ctx.drawImage(source, 0, 0, width, height)
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('图片压缩失败'))),
      mime,
      quality,
    )
  })
}

/**
 * 聊天图片压缩：
 * - GIF 动图：直接透传保留动画帧（上限 5MB）
 * - 静态图：等比缩到最长边 maxSide，再按目标体积逐级降质量输出 JPEG（默认 ≤400KB）
 */
export async function compressImage(file: Blob, options: CompressImageOptions = {}): Promise<Blob> {
  const { maxSide, quality, maxBytes, maxGifBytes } = { ...DEFAULTS, ...options }
  if (isGifFile(file)) {
    if (file.size > maxGifBytes) {
      const mb = Math.round((maxGifBytes / (1024 * 1024)) * 10) / 10
      throw new Error(`GIF 动图不能超过 ${mb}MB`)
    }
    return file.type === 'image/gif' ? file : new Blob([file], { type: 'image/gif' })
  }

  const source = await loadSource(file)
  const sourceWidth = source.width
  const sourceHeight = source.height
  if (!sourceWidth || !sourceHeight) {
    throw new Error('图片尺寸无效')
  }

  const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight))
  let width = Math.max(1, Math.round(sourceWidth * scale))
  let height = Math.max(1, Math.round(sourceHeight * scale))
  let q = quality
  let blob = await draw(source, width, height, q, 'image/jpeg')

  while (blob.size > maxBytes && q > 0.5) {
    q = Math.max(0.5, q - 0.08)
    blob = await draw(source, width, height, q, 'image/jpeg')
  }
  while (blob.size > maxBytes && Math.max(width, height) > 640) {
    width = Math.max(1, Math.round(width * 0.85))
    height = Math.max(1, Math.round(height * 0.85))
    blob = await draw(source, width, height, q, 'image/jpeg')
  }

  return blob
}

/**
 * 表情收藏专用压缩：
 * - GIF 动图：保留动画帧（上限 2MB）
 * - 静态图：缩至最长边 360px、优先 WebP 保留透明底（不支持则回退 JPEG），目标 ≤120KB
 */
export async function compressSticker(file: Blob): Promise<Blob> {
  if (isGifFile(file)) {
    if (file.size > STICKER_MAX_GIF_BYTES) {
      throw new Error('GIF 表情不能超过 2MB')
    }
    return file.type === 'image/gif' ? file : new Blob([file], { type: 'image/gif' })
  }

  const source = await loadSource(file)
  const sourceWidth = source.width
  const sourceHeight = source.height
  if (!sourceWidth || !sourceHeight) {
    throw new Error('图片尺寸无效')
  }

  const scale = Math.min(1, STICKER_MAX_SIDE / Math.max(sourceWidth, sourceHeight))
  let width = Math.max(1, Math.round(sourceWidth * scale))
  let height = Math.max(1, Math.round(sourceHeight * scale))
  let q = 0.82

  // 优先 WebP（小体积且保留 PNG 透明通道）；不支持 WebP 编码的浏览器自动回退 JPEG
  let targetMime: 'image/webp' | 'image/jpeg' = 'image/webp'
  let blob = await draw(source, width, height, q, targetMime)
  if (blob.type !== 'image/webp') {
    targetMime = 'image/jpeg'
    blob = await draw(source, width, height, q, targetMime)
  }

  while (blob.size > STICKER_MAX_STATIC_BYTES && q > 0.45) {
    q = Math.max(0.45, q - 0.1)
    blob = await draw(source, width, height, q, targetMime)
  }
  while (blob.size > STICKER_MAX_STATIC_BYTES && Math.max(width, height) > 180) {
    width = Math.max(1, Math.round(width * 0.8))
    height = Math.max(1, Math.round(height * 0.8))
    blob = await draw(source, width, height, q, targetMime)
  }

  return blob
}
