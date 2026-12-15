/** The pictures a canvas can open; an SVG or a TIFF is left to the other apps. */
const RASTER = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp'];

/** The type to read among those the clipboard offers, PNG first (what screenshot tools copy). */
export const imageType = (types: string[]): string | null => RASTER.find((t) => types.includes(t)) ?? null;
