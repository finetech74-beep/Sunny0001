package ai.openclaw.app.node

/**
 * Power-of-two sampling factors for [android.graphics.BitmapFactory.Options.inSampleSize].
 */
internal object PhotoDecodeSampling {
  /**
   * Largest power-of-two sample that keeps the decoded width at or above [maxWidth],
   * so the caller can finish with an exact scale down to [maxWidth]. Stopping once the
   * sampled width already fits would discard up to half the requested resolution.
   *
   * There is deliberately no fixed sampling ceiling: doubling stops as soon as the next
   * step would undershoot [maxWidth], which bounds the decoded bitmap under 2x [maxWidth]
   * for any source size. The loop is bounded by the source width, so it runs at most
   * log2(width) times.
   */
  fun inSampleSize(
    width: Int,
    maxWidth: Int,
  ): Int {
    if (width <= 0 || maxWidth <= 0) return 1
    var sample = 1
    while (width / (sample * 2) >= maxWidth) {
      sample *= 2
    }
    return sample
  }
}
