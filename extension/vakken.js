// De groepen waarmee een nieuwe gebruiker begint. De rest voegt iedereen zelf toe.
export const STANDAARD_VAKKEN = [
  { id: 'algemeen', naam: 'Algemeen', kleur: '#C9CDD4', chrome: 'grey', altijd: true },
  { id: 'prive', naam: 'Privé', kleur: '#EC4899', chrome: 'pink' }
];

const ENGELS = { algemeen: 'General', prive: 'Private' };
// De standaardnaam van een groep in een taal; undefined voor groepen die zelf zijn toegevoegd.
export const standaardNaam = (id, taal) => taal === 'en' ? ENGELS[id] : STANDAARD_VAKKEN.find(v => v.id === id)?.naam;

// Kleuren voor nieuwe groepen: de eerste die nog niet in gebruik is.
const PALET = { blue: '#1A73E8', purple: '#7B3FE4', green: '#2E9E44', orange: '#F57C00', cyan: '#00B8D4', red: '#D93025', yellow: '#FFD60A', pink: '#EC4899', grey: '#6B7280' };
export function nieuweKleur(vakken) {
  const keuze = Object.keys(PALET), tel = k => vakken.filter(v => v.chrome === k).length;
  const chrome = keuze.reduce((a, b) => tel(b) < tel(a) ? b : a);
  return { kleur: PALET[chrome], chrome };
}
