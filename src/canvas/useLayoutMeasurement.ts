/** Auto arrange and Zoom measure one inert copy of their targets. The caller
 * owns the snapshot and unmounts this pass when the request is superseded. */
import { useLayoutEffect, useMemo, useRef, useState } from 'react'

export function useLayoutMeasurement(
  measure: (element: HTMLDivElement) => void,
  failed: () => void,
) {
  const root = useRef<HTMLDivElement>(null)
  const [images, setImages] = useState(0)
  const measurement = useMemo(
    () => ({
      imageReady: () => setImages((count) => count + 1),
    }),
    [],
  )

  useLayoutEffect(() => {
    // Standalone previews cross the bridge. Their final heights depend on
    // decoding the image (or rendering the missing-file placeholder).
    const element = root.current
    // A callback only wakes the pass. Check the current keyed elements:
    // replacing one preview with another keeps the count but loses readiness.
    if (!element || images < element.querySelectorAll('[data-image="true"]').length) return
    for (const image of element.querySelectorAll<HTMLImageElement>('[data-image="true"] img')) {
      if (!image.complete || !image.naturalWidth) return
    }
    let active = true
    void document.fonts.ready
      .then(() => {
        if (active) measure(element)
      })
      .catch(() => {
        if (active) failed()
      })
    return () => {
      active = false
    }
  }, [images, measure, failed])

  // A layout copy must not focus an editor or register React Flow handles.
  return { root, blockProps: { editing: false, selected: false, measured: false, measurement } }
}
