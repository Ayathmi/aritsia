import { useEffect, useState } from 'react'

export function isAndroidPhoneLayout(): boolean {
  if (window.aritsia.platform !== 'android') return false
  // Use the screen's short side so the keyboard cannot turn a tablet into a phone.
  const width = window.screen.width || window.innerWidth
  const height = window.screen.height || window.innerHeight
  return Math.min(width, height) < 540
}

export function useAndroidPhoneLayout(): boolean {
  const [isPhone, setIsPhone] = useState(isAndroidPhoneLayout)
  useEffect(() => {
    const update = () => setIsPhone(isAndroidPhoneLayout())
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  return isPhone
}
