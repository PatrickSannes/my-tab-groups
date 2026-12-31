// The groups a new user starts with. Everyone adds the rest themselves.
export const DEFAULT_GROUPS = [
  { id: 'general', name: 'General', color: '#C9CDD4', barColor: 'grey', keepOpen: true },
  { id: 'private', name: 'Private', color: '#EC4899', barColor: 'pink' }
];

const DUTCH = { general: 'Algemeen', private: 'Privé' };
// The default name of a group in a language; undefined for groups added by the user.
export const defaultName = (id, lang) => lang === 'nl' ? DUTCH[id] : DEFAULT_GROUPS.find(g => g.id === id)?.name;

// Colours for new groups: the one that is used least.
const PALETTE = { blue: '#1A73E8', purple: '#7B3FE4', green: '#2E9E44', orange: '#F57C00', cyan: '#00B8D4', red: '#D93025', yellow: '#FFD60A', pink: '#EC4899', grey: '#6B7280' };
export function nextColor(groups) {
  const count = name => groups.filter(g => g.barColor === name).length;
  const barColor = Object.keys(PALETTE).reduce((a, b) => count(b) < count(a) ? b : a);
  return { color: PALETTE[barColor], barColor };
}
