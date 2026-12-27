/**
 * Safari: a text box whose last line break was deleted, and which is then emptied, says the next letter
 * went in and stays empty. Put in here, before anyone reads the box.
 */
export function keepsFirstLetter(el: HTMLTextAreaElement): () => void {
  const put = (e: Event) => {
    const { inputType, data } = e as InputEvent;
    if (inputType === 'insertText' && data && !el.value) el.setRangeText(data, 0, 0, 'end');
  };
  el.addEventListener('input', put);
  return () => el.removeEventListener('input', put);
}
