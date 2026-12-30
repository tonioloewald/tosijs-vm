/**
 * The most memory this process has held, in bytes, for a test that runs a program in a process of
 * its own. Not a test.
 *
 * `process.resourceUsage().maxRSS` misleads in two ways, and both make a comparison that can't fail.
 * Its unit is kilobytes, but Bun has given bytes. And on Linux a child's starts at the peak of the
 * process that started it, so every child of a test reads as the test does: `VmHWM` is its own.
 *
 * It closes over nothing, so its text can go into a program given to `node -e`.
 */
export function ownPeak(): number {
  if (process.platform === 'linux') {
    const status = (process as any)
      .getBuiltinModule('fs')
      .readFileSync('/proc/self/status', 'utf8')
    return Number(/VmHWM:\s*(\d+) kB/.exec(status)![1]) * 1024
  }
  const peak = process.resourceUsage().maxRSS * 1024
  const now = process.memoryUsage().rss
  if (peak < now / 2 || peak > now * 500)
    throw new Error('maxRSS is not in kilobytes here')
  return peak
}
