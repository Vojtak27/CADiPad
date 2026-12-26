// Rychlé filtry podle názvů hladin: IS_STAV_VOD, IS_N_KS, SO101_Potrubi…
const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
const parts = n => plain(n.split('|').pop()).split(/[^A-Z0-9]+/).filter(Boolean);
const has = re => n => parts(n).some(p => re.test(p));
export const STATE = [
  { id: 'stav', label: 'Stávající', test: has(/^STAV(AJICI)?$/) },
  { id: 'navrh', label: 'Navržené', test: n => { const p = parts(n); return p[0] === 'IS' && p[1] === 'N' || p.some(x => /^NAVR/.test(x)); } },
];
export const KIND = [
  { id: 'voda', label: 'Voda', test: has(/^VOD/) },
  { id: 'kan', label: 'Kanalizace', test: has(/^(KS|KD|KJ|KAN.*|SPLASK.*|DEST.*)$/) },
  { id: 'plyn', label: 'Plyn', test: has(/^(PLYN.*|STL|NTL|VTL)$/) },
  { id: 'el', label: 'Elektro', test: has(/^(EL|ELEKTR.*|NN|VN|VVN|PRE)$/) },
  { id: 'sdel', label: 'Sdělovací', test: has(/^(CETIN|OPTO|SDEL.*|SEK)$/) },
  { id: 'teplo', label: 'Teplo', test: has(/^(TEPL.*|HORKOVOD)$/) },
  { id: 'potrubi', label: 'Potrubí', test: has(/^POTRUBI$/) },
  { id: 'sachty', label: 'Šachty', test: has(/^(SACHT.*|SPADIST.*)$/) },
];
export const groupsFor = names => ({ state: STATE.filter(g => names.some(g.test)), kinds: KIND.filter(g => names.some(g.test)) });
export const matches = (n, state, kinds) => (!state || STATE.find(g => g.id === state).test(n)) && (!kinds.size || KIND.some(g => kinds.has(g.id) && g.test(n)));
