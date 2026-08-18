package ai.openclaw.app.node

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PhotoDecodeSamplingTest {
  @Test
  fun keepsSampledWidthAtOrAboveMaxWidth() {
    // 4032 / 2 = 2016 >= 1600, so the caller still has room to scale exactly to 1600.
    assertEquals(2, PhotoDecodeSampling.inSampleSize(width = 4032, maxWidth = 1600))
    assertEquals(2, PhotoDecodeSampling.inSampleSize(width = 3840, maxWidth = 1600))
    assertEquals(4, PhotoDecodeSampling.inSampleSize(width = 8000, maxWidth = 1600))
  }

  @Test
  fun neverSamplesBelowRequestedWidth() {
    for (width in listOf(800, 1600, 1601, 2400, 3300, 4032, 6000, 12000)) {
      for (maxWidth in listOf(240, 512, 1024, 1600)) {
        val sample = PhotoDecodeSampling.inSampleSize(width, maxWidth)
        val sampledWidth = width / sample
        if (sample > 1) {
          assertEquals(
            "width=$width maxWidth=$maxWidth sample=$sample sampled=$sampledWidth must stay >= maxWidth",
            true,
            sampledWidth >= maxWidth,
          )
        }
      }
    }
  }

  @Test
  fun doesNotSampleWhenSourceAlreadyFits() {
    assertEquals(1, PhotoDecodeSampling.inSampleSize(width = 1200, maxWidth = 1600))
    assertEquals(1, PhotoDecodeSampling.inSampleSize(width = 1600, maxWidth = 1600))
  }

  @Test
  fun doesNotSampleWhenHalvingWouldUndershoot() {
    // 3000 / 2 = 1500 < 1600, so sampling is skipped and the caller scales 3000 -> 1600 exactly.
    assertEquals(1, PhotoDecodeSampling.inSampleSize(width = 3000, maxWidth = 1600))
    assertEquals(1, PhotoDecodeSampling.inSampleSize(width = 2000, maxWidth = 1600))
  }

  @Test
  fun clampsPathologicalInput() {
    assertEquals(1, PhotoDecodeSampling.inSampleSize(width = 0, maxWidth = 1600))
    assertEquals(1, PhotoDecodeSampling.inSampleSize(width = 4032, maxWidth = 0))
  }

  @Test
  fun boundsTheIntermediateBitmapForHugeSources() {
    // No fixed sampling ceiling: a huge source must still decode close to maxWidth rather
    // than at a capped multiple of it, which would allocate an enormous intermediate bitmap.
    for (width in listOf(100_000, 1_000_000, 2_000_000)) {
      for (maxWidth in listOf(240, 512, 1600)) {
        val sampledWidth = width / PhotoDecodeSampling.inSampleSize(width, maxWidth)
        assertTrue(
          "width=$width maxWidth=$maxWidth sampled=$sampledWidth must stay >= maxWidth",
          sampledWidth >= maxWidth,
        )
        assertTrue(
          "width=$width maxWidth=$maxWidth sampled=$sampledWidth must stay under 2x maxWidth",
          sampledWidth < maxWidth * 2,
        )
      }
    }
  }
}
