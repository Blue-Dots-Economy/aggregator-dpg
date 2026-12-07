/**
 * The "Powered by Mappls" line Mappls' branding terms require under its search
 * results, centred (an approved position in the Mappls branding guidelines).
 * Kept in English: it stands in for the provider's logo.
 *
 * @module apps/web/components/forms/custom-widgets/MapplsAttribution
 */

/**
 * Mappls attribution, shown under the suggestion list on a Mappls deployment.
 * It sits outside the scrolling listbox so it is always visible and the list
 * holds only options.
 */
export function MapplsAttribution() {
  return (
    <div
      data-testid="map-attribution"
      className="border-t border-(--bd-border) px-2 py-1 text-center text-[11px] text-(--bd-muted)"
    >
      Powered by Mappls
    </div>
  );
}
