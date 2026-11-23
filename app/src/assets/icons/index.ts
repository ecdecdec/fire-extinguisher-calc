import addSvg from './add.svg?raw';
import removeSvg from './remove.svg?raw';
import arrowBackSvg from './arrow_back.svg?raw';
import chevronRightSvg from './chevron_right.svg?raw';
import expandMoreSvg from './expand_more.svg?raw';
import deleteSvg from './delete.svg?raw';
import searchSvg from './search.svg?raw';
import closeSvg from './close.svg?raw';
import settingsSvg from './settings.svg?raw';
import menuBookSvg from './menu_book.svg?raw';
import checkCircleSvg from './check_circle.svg?raw';
import errorSvg from './error.svg?raw';
import warningSvg from './warning.svg?raw';
import descriptionSvg from './description.svg?raw';
import layersSvg from './layers.svg?raw';
import apartmentSvg from './apartment.svg?raw';
import contentCopySvg from './content_copy.svg?raw';

export const ICON_SVGS = {
  add: addSvg,
  remove: removeSvg,
  arrow_back: arrowBackSvg,
  chevron_right: chevronRightSvg,
  expand_more: expandMoreSvg,
  delete: deleteSvg,
  search: searchSvg,
  close: closeSvg,
  settings: settingsSvg,
  menu_book: menuBookSvg,
  check_circle: checkCircleSvg,
  error: errorSvg,
  warning: warningSvg,
  description: descriptionSvg,
  layers: layersSvg,
  apartment: apartmentSvg,
  content_copy: contentCopySvg,
} as const;

export type IconName = keyof typeof ICON_SVGS;

// Data URI для передачи в Ionic-компоненты (ion-back-button, ion-searchbar, ion-accordion),
// чтобы ion-icon не пытался загружать SVG по сети.
export function iconDataUri(name: IconName): string {
  const raw = ICON_SVGS[name].trim();
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(raw);
}
