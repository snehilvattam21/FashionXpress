import { useState, useCallback } from "react"

export function useToast() {
  const [toasts, setToasts] = useState<any[]>([])

  // Stable identity: callers put `toast` in useEffect deps; a new function
  // every render made those effects (e.g. checkout load) refetch forever.
  const toast = useCallback(({ ...props }: any) => {
    const id = Math.random().toString(36).substr(2, 9)
    setToasts((toasts) => [...toasts, { id, ...props }])
    setTimeout(() => {
      setToasts((toasts) => toasts.filter((t) => t.id !== id))
    }, 5000)
  }, [])

  return { toast, toasts }
}
