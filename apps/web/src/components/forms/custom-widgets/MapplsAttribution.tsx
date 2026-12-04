/**
 * The "Powered by MapmyIndia" line Mappls' branding terms require under its
 * search results. Kept in English: it stands in for the provider's logo.
 *
 * @module apps/web/components/forms/custom-widgets/MapplsAttribution
 */

/** Mappls attribution: the last item of the suggestion list on a Mappls deployment. */
export function MapplsAttribution() {
  return (
    <li
      role="presentation"
      data-testid="map-attribution"
      className="px-2 py-1 text-right text-[11px] text-(--bd-muted)"
    >
      Powered by MapmyIndia
    </li>
  );
}
