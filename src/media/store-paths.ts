// Managed media store path helpers stay dependency-light for read-only consumers.
import path from "node:path";
import { resolveConfigDir } from "../utils.js";

/** Returns the configured absolute media-store root without creating it. */
export function resolveMediaStoreDir(): string {
  return path.join(resolveConfigDir(), "media");
}
