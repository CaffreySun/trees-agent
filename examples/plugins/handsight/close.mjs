// Handsight 0.3.0 only flushes pending writes and releases its lock on a
// signal. Translate the end of this child’s MCP input, including on Windows.
process.stdin.once('end', () => process.emit('SIGTERM'))
