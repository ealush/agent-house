import { EXT } from './clipboard.ts';

/** Read text or screenshots from an explicit Paste button click. */
export async function readClipboard(clipboard: Pick<Clipboard, 'read' | 'readText'> | undefined): Promise<{ text: string; files: File[] }> {
  if (!clipboard) throw new Error('Clipboard unavailable');
  if (typeof clipboard.read === 'function') {
    try {
      const items = await clipboard.read();
      const files: File[] = [];
      let text = '';
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) {
          const blob = await item.getType(type);
          files.push(new File([blob], `screenshot-${stamp}-${files.length + 1}${EXT[type] ?? ''}`, { type }));
        } else if (item.types.includes('text/plain')) {
          text += await (await item.getType('text/plain')).text();
        }
      }
      return { text, files };
    } catch (e) {
      // Some browsers support text reads but restrict rich clipboard reads.
      if (typeof clipboard.readText !== 'function') throw e;
    }
  }
  return { text: await clipboard.readText(), files: [] };
}
