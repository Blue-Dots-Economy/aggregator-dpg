/**
 * The Mappls logo Mappls' branding guidelines require under its search
 * results, in an approved position (bottom centre of the suggestion list).
 *
 * @module apps/web/components/forms/custom-widgets/MapplsAttribution
 */
import Image from 'next/image';

/**
 * Mappls attribution, shown under the suggestion list on a Mappls deployment.
 * It sits outside the scrolling listbox so it is always visible and the list
 * holds only options.
 */
export function MapplsAttribution() {
  return (
    <div
      data-testid="map-attribution"
      className="border-t border-(--bd-border) px-2 py-1 text-center"
    >
      <Image
        src="/map-providers/mappls-logo.png"
        alt="Mappls MapmyIndia"
        width={55}
        height={24}
        className="inline-block h-6 w-auto"
      />
    </div>
  );
}
