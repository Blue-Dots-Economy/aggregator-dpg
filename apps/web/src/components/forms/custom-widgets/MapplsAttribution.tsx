/**
 * The "Powered by Mappls" line Mappls' branding terms require under its results.
 * Kept in English: it stands in for the provider's logo.
 *
 * @module apps/web/components/forms/custom-widgets/MapplsAttribution
 */

/**
 * Mappls attribution under the suggestion list; outside the scrolling listbox
 * so it stays visible and the list holds only options.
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
