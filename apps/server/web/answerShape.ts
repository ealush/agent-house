import { useEffect, type RefObject } from 'react';

/**
 * An answer is a capsule while its words are on one line and a rounded block once they wrap (styles.css
 * .ask-row, .ask-option): a stylesheet can't tell, so the ones taller than one line say so here.
 */
export function useAnswerShape(group: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const box = group.current;
    if (!box) return;
    // Told before the frame is drawn, the first one too.
    const seen = new ResizeObserver(() => {
      const answers = [...box.querySelectorAll<HTMLElement>('.ask-row, .ask-option')];
      const tall = answers.map((el) => el.offsetHeight > parseFloat(getComputedStyle(el).minHeight) + 8);
      answers.forEach((el, i) => el.toggleAttribute('data-tall', tall[i]));
    });
    seen.observe(box);
    return () => seen.disconnect();
  }, [group]);
}
