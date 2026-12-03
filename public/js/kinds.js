// What each room or table is: a PlayStation, a billiards table, a ping-pong table... Stored in consoles.type.
// The order here is the order on the floor and in every list. Names are in i18n.js as kind.<key>.
import { t } from './i18n.js';

export const KINDS = [
  ['PS5', '🎮'], ['PS4', '🎮'], ['billiards', '🎱'], ['pingpong', '🏓'], ['foosball', '⚽'], ['airhockey', '🏒'], ['other', '🕹'],
];
const ICONS = Object.fromEntries(KINDS);

export const kindKey = (type) => (ICONS[type] ? type : 'other');
export const kindIcon = (type) => ICONS[kindKey(type)];
export const kindName = (type) => t('kind.' + kindKey(type));
export const kindLabel = (type) => `${kindIcon(type)} ${kindName(type)}`;
// the floor filters by family: both PlayStations are one chip
export const familyOf = (type) => (type === 'PS4' || type === 'PS5' ? 'playstation' : kindKey(type));
export const FAMILIES = ['playstation', 'billiards', 'pingpong', 'foosball', 'airhockey', 'other'];
export const familyLabel = (f) => (f === 'playstation' ? `🎮 ${t('kind.playstation')}` : kindLabel(f));
