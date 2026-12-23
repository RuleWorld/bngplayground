/**
 * Translates low-level BNG3 WASM / hosted-mode error messages into plain-English
 * explanations with concrete recovery steps for beginners.
 */
export function formatSimulationErrorMessage(rawMessage: string): string {
  const trimmed = rawMessage.trim();
  if (!trimmed) {
    return 'Simulation failed: An unknown error occurred.';
  }

  const hostFsMatch = trimmed.match(/HOST_FS_UNSUPPORTED:\s*file-backed action\s*'([^']+)'/i);
  if (hostFsMatch || /HOST_FS_UNSUPPORTED/i.test(trimmed)) {
    const actionName = hostFsMatch?.[1] ?? 'file-backed action';
    return (
      `Simulation failed: This model includes '${actionName}(...)', which writes or reads local files and cannot run in the browser. ` +
      `Comment out or remove '${actionName}(...)' in the actions block (prefix it with #) and click Run again, or use the Export menu in the toolbar.`
    );
  }

  return trimmed.startsWith('Simulation failed:') ? trimmed : `Simulation failed: ${trimmed}`;
}
