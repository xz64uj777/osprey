/** Momentary touch/mouse button: input exists only for the captured press. */
export function bindHeldButton(button: HTMLElement, enabled: () => boolean, onChange: (held: boolean) => void): () => void {
  let pointer: number | null = null;
  const reset = () => {
    if (pointer === null) return;
    const id = pointer;
    pointer = null;
    button.classList.remove('on');
    onChange(false);
    if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
  };
  button.addEventListener('pointerdown', e => {
    if (!enabled() || pointer !== null || e.button !== 0) return;
    e.preventDefault();
    pointer = e.pointerId;
    button.setPointerCapture(e.pointerId);
    button.classList.add('on');
    onChange(true);
  });
  const end = (e: PointerEvent) => { if (pointer === e.pointerId) reset(); };
  button.addEventListener('pointerup', end);
  button.addEventListener('pointercancel', end);
  button.addEventListener('lostpointercapture', end);
  return reset;
}
