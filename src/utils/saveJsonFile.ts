/** Saves a JSON text file. Uses the native bridge inside the Android APK (blob downloads do nothing in WebView). */
export function saveJsonFile(fileName: string, content: string): boolean {
  const native = (window as any).AniVoraNative;
  if (native) {
    try {
      return Boolean(native.saveTextFile?.(fileName, content));
    } catch {
      return false;
    }
  }
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
