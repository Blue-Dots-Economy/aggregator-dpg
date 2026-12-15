/**
 * Whether an autocomplete list should open above its input. Shared by the
 * location widgets. Part of `apps/web`.
 *
 * @module apps/web/components/forms/custom-widgets/drop-up
 */

/** How close to the viewport bottom the input may sit before the list flips up. */
export const DROP_UP_THRESHOLD_PX = 260;

/**
 * True when there is too little room below `el` for the suggestion list.
 *
 * @param el - The input (or its wrapper); null means no measurement, so no flip.
 * @returns Whether to open the list upward.
 */
export function shouldDropUp(el: Element | null | undefined): boolean {
  const rect = el?.getBoundingClientRect();
  return !!rect && window.innerHeight - rect.bottom < DROP_UP_THRESHOLD_PX;
}
