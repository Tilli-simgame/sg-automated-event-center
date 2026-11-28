'use strict';

/**
 * Omien ("villien") lajien tulosarkisto ja pisteranking (ks. functions/tulosarkisto/).
 * Tulosrivit tulevat lib/db.js:n listLajinTulokset-kyselystä; pisteet lasketaan lajin
 * nykyisellä pistejaolla (lib/saannot.js:n pisteetSijalle), kuten kilpailukutsullakin.
 */

import { ILMOITTAUTUMINEN_REGEX, pisteetSijalle } from './saannot.js';

const VH_LOPUSSA = /\s*VH\d{2}-\d{3}-\d{4}\s*$/i;

// Hevosen nimi osallistujarivistä. Virallinen muoto "Ratsastaja (VRL-1) - Hevonen VH.." ja
// tunnukseton "Ratsastaja - Hevonen": hevonen on ensimmäisen " - " -erottimen jälkeen. Jos
// erotinta ei ole (järjestäjän oma osallistumismuoto), koko rivi on hevosen nimi.
function hevosenNimi(nimi) {
  const teksti = String(nimi || '').trim();
  const osat = ILMOITTAUTUMINEN_REGEX.exec(teksti);
  if (osat) return osat[3].trim();
  const erotin = /\s+[-–]\s+/.exec(teksti);
  const hevonen = erotin ? teksti.slice(erotin.index + erotin[0].length) : teksti;
  return hevonen.replace(VH_LOPUSSA, '').trim() || teksti;
}

function normalisoi(teksti) {
  return String(teksti || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('fi');
}

// Sama hevonen tunnistetaan VH-tunnuksesta, tai sen puuttuessa nimestä (kirjainkoosta ja
// ylimääräisistä välilyönneistä riippumatta).
function hevosenAvain(rivi) {
  return rivi.vh_tunnus ? `vh:${rivi.vh_tunnus.toUpperCase()}` : `nimi:${normalisoi(hevosenNimi(rivi.nimi))}`;
}

// Lisää riveille hevosen nimen, avaimen, vuoden ja pisteet (null jos lajilla ei pistejakoa).
function rikastaRivit(rivit, laji) {
  return rivit.map((r) => ({
    ...r,
    hevonen: hevosenNimi(r.nimi),
    avain: hevosenAvain(r),
    vuosi: String(r.kp_iso || '').slice(0, 4),
    pisteet: pisteetSijalle(laji, r.sija),
  }));
}

// Hakusanan osuma hevosen nimeen tai VH-tunnukseen.
function osuukoHakuun(rivi, haku) {
  const h = normalisoi(haku);
  if (!h) return false;
  return normalisoi(rivi.hevonen).includes(h) || normalisoi(rivi.vh_tunnus).includes(h);
}

// Pisteranking: hevosittain pisteet yhteensä, starttien ja voittojen määrä. Järjestys
// pisteet > voitot > startit (vähemmän parempi) > nimi. Tasapisteillä (ja -voitoilla) sama sija.
function kokoaRanking(rivit) {
  const hevoset = new Map();
  for (const r of rivit) {
    if (!hevoset.has(r.avain)) {
      hevoset.set(r.avain, { avain: r.avain, hevonen: r.hevonen, vh_tunnus: r.vh_tunnus, pisteet: 0, startit: 0, voitot: 0 });
    }
    const h = hevoset.get(r.avain);
    h.pisteet += r.pisteet || 0;
    h.startit += 1;
    if (r.sija === 1) h.voitot += 1;
  }
  const lista = [...hevoset.values()].sort(
    (a, b) =>
      b.pisteet - a.pisteet ||
      b.voitot - a.voitot ||
      a.startit - b.startit ||
      a.hevonen.localeCompare(b.hevonen, 'fi')
  );
  lista.forEach((h, i) => {
    const edellinen = lista[i - 1];
    h.sija = edellinen && edellinen.pisteet === h.pisteet && edellinen.voitot === h.voitot ? edellinen.sija : i + 1;
  });
  return lista;
}

export { hevosenNimi, hevosenAvain, rikastaRivit, osuukoHakuun, kokoaRanking };
