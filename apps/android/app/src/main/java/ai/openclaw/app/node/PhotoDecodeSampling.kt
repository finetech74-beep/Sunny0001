package ai.openclaw.app.node

/**
 * Power-of-two sampling factors for [android.graphics.BitmapFactory.Options.inSampleSize].
 */
internal object PhotoDecodeSampling {
  private const val MAX_SAMPLE = 64

  /**
   * Largest power-of-two sample that keeps the decoded width at or above [maxWidth],
   * so the caller can finish with an exact scale down to [maxWidth]. Stopping once the
   * sampled width already fits would discard up to half the requested resolution.
   */
  fun inSampleSize(
    width: Int,
    maxWidth: Int,
  ): Int {
    if (width <= 0 || maxWidth <= 0) return 1
    var sample = 1
    while (sample < MAX_SAMPLE && width / (sample * 2) >= maxWidth) {
      sample *= 2
    }
    return sample
  }
}
