import React from 'react'
import { Sparkles, Image as ImageIcon } from 'lucide-react'
import { detectModelVendor, isImageModelId, type ModelVendor } from '@shared/models'

interface VendorIconProps {
  modelId: string
  className?: string
  isImage?: boolean
}

export const VendorIcon: React.FC<VendorIconProps> = ({
  modelId,
  className = 'w-3.5 h-3.5',
  isImage
}) => {
  const imageMode = isImage ?? isImageModelId(modelId)
  if (imageMode) {
    return <ImageIcon className={`${className} text-ag-accent shrink-0`} />
  }

  const vendor: ModelVendor = detectModelVendor(modelId)

  switch (vendor) {
    case 'chatgpt':
      // OpenAI / ChatGPT hexagonal rosette mark
      return (
        <svg viewBox="0 0 24 24" fill="none" className={`${className} shrink-0 text-[#10a37f]`}>
          <path
            d="M12 2.8a4.2 4.2 0 0 1 3.7 2.2 4.2 4.2 0 0 1 5.1 4.9 4.2 4.2 0 0 1-1.3 6.2 4.2 4.2 0 0 1-5.8 4.4 4.2 4.2 0 0 1-7.4 0 4.2 4.2 0 0 1-5.8-4.4 4.2 4.2 0 0 1-1.3-6.2 4.2 4.2 0 0 1 5.1-4.9A4.2 4.2 0 0 1 12 2.8Z"
            stroke="currentColor"
            strokeWidth="1.7"
          />
          <circle cx="12" cy="12" r="2.7" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      )

    case 'anthropic':
      // Anthropic / Claude geometric starburst A mark
      return (
        <svg viewBox="0 0 24 24" fill="none" className={`${className} shrink-0 text-[#e08b63]`}>
          <path
            d="M12 3v18M4.5 7.5l15 9M19.5 7.5l-15 9M3 12h18"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      )

    case 'gemini':
      // Google Gemini 4-point luminous star
      return (
        <svg viewBox="0 0 24 24" fill="none" className={`${className} shrink-0`}>
          <defs>
            <linearGradient id="agGeminiGrad" x1="0" y1="0" x2="24" y2="24">
              <stop offset="0%" stopColor="#6ea8fe" />
              <stop offset="55%" stopColor="#a78bfa" />
              <stop offset="100%" stopColor="#f472b6" />
            </linearGradient>
          </defs>
          <path
            d="M12 2C12.9 7.6 16.4 11.1 22 12C16.4 12.9 12.9 16.4 12 22C11.1 16.4 7.6 12.9 2 12C7.6 11.1 11.1 7.6 12 2Z"
            fill="url(#agGeminiGrad)"
          />
        </svg>
      )

    case 'deepseek':
      // DeepSeek stylized whale crest
      return (
        <svg viewBox="0 0 24 24" fill="none" className={`${className} shrink-0 text-[#5c8dff]`}>
          <path
            d="M3.5 14.5C4.5 9.2 9.4 6.5 14.6 7.4C17.4 7.9 19.3 9.7 20.5 12C18.2 12.2 16.8 13.6 15.8 15.8C13.7 17.8 9.2 18.6 5.6 16.9C4.4 16.3 3.7 15.4 3.5 14.5Z"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <circle cx="13.5" cy="11.2" r="1.2" fill="currentColor" />
        </svg>
      )

    case 'glm':
      // Zhipu GLM interlocking crystalline Z/G prism
      return (
        <svg viewBox="0 0 24 24" fill="none" className={`${className} shrink-0 text-[#55b7ff]`}>
          <path
            d="M5 6.5H19L12 12L19 17.5H5L12 12L5 6.5Z"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
        </svg>
      )

    case 'kimi':
      // Kimi / Moonshot crescent + spark
      return (
        <svg viewBox="0 0 24 24" fill="none" className={`${className} shrink-0 text-[#f3f4f6]`}>
          <path
            d="M15.8 4.6A8 8 0 1 0 19.4 15.6A6.4 6.4 0 1 1 15.8 4.6Z"
            fill="currentColor"
          />
          <circle cx="17.8" cy="7.2" r="1.5" fill="#9cc2ff" />
        </svg>
      )

    case 'minimax':
      // MiniMax dual pulse-wave M glyph
      return (
        <svg viewBox="0 0 24 24" fill="none" className={`${className} shrink-0 text-[#ff6b8b]`}>
          <path
            d="M3 16.5V7.5L8.2 14L12 8.5L15.8 14L21 7.5V16.5"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )

    case 'qwen':
      // Qwen / Tongyi faceted hexagonal star
      return (
        <svg viewBox="0 0 24 24" fill="none" className={`${className} shrink-0 text-[#8b7cff]`}>
          <path
            d="M12 3L19.8 7.5V16.5L12 21L4.2 16.5V7.5L12 3Z"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path
            d="M12 7.2L16.2 12L12 16.8L7.8 12L12 7.2Z"
            fill="currentColor"
            opacity="0.85"
          />
        </svg>
      )

    case 'step':
      // StepFun (阶跃星辰) rising stepped star glyph
      return (
        <svg viewBox="0 0 24 24" fill="none" className={`${className} shrink-0 text-[#38d9a9]`}>
          <path
            d="M4 18H9V13H14V8H19"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M18 3.5L18.8 5.2L20.5 6L18.8 6.8L18 8.5L17.2 6.8L15.5 6L17.2 5.2L18 3.5Z"
            fill="currentColor"
          />
        </svg>
      )

    default:
      return <Sparkles className={`${className} text-ag-secondary shrink-0`} />
  }
}
