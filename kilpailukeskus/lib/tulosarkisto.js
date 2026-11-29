'use strict';

/**
 * Omien ("villien") lajien tulosarkisto ja pisteranking (ks. functions/tulosarkisto/).
 * Rivit tulevat lib/db.js:n listLajinRankingRivit- (ranking, koostettu kannassa) ja
 * listLajinHakuTulokset-kyselyistä (hevoshaku). Pisteet lasketaan lajin nykyisellä
 * pistejaolla (lib/saannot.js), kuten kilpailukutsullakin.
 *
 * Workerin CPU-aika on tiukka (ks. lib/db.js), joten tässä vältetään rivikohtaista raskasta
 * työtä: pistelista jäsennetään kerran, hevosen nimi lasketaan kerran per osallistujarivi ja
 * nimivertailuun käytetään yhtä valmiiksi luotua Collatoria (localeCompare(x, 'fi') hakisi
 * kollaattorin joka vertailulla uudestaan).
 */

import { ILMOITTAUTUMINEN_REGEX, onkoPistejako, jasennaPisteet } from './saannot.js';

const VH_LOPUSSA = /\s*VH\d{2}-\d{3}-\d{4}\s*$/i;
const COLLATOR = new Intl.Collator('fi');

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

// Suomen kielessä ei ole erityisiä kirjainkokosääntöjä, joten tavallinen toLowerCase riittää
// (ja on selvästi nopeampi kuin toLocaleLowerCase('fi')).
function normalisoi(teksti) {
  return String(teksti || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

// Sama hevonen tunnistetaan VH-tunnuksesta, tai sen puuttuessa nimestä (kirjainkoosta ja
// ylimääräisistä välilyönneistä riippumatta).
function hevosenAvain(vhTunnus, hevonen) {
  return vhTunnus ? `vh:${vhTunnus.toUpperCase()}` : `nimi:${normalisoi(hevonen)}`;
}

// Sijan pisteet -funktio lajille (null jos lajilla ei pistejakoa). Vastaa saannot.js:n
// pisteetSijalle-funktiota, mutta pistelista jäsennetään vain kerran.
function pisteFunktio(laji) {
  if (!onkoPistejako(laji)) return () => null;
  const lista = jasennaPisteet(laji.pisteet) || [];
  return (sija) => (sija == null ? 0 : sija <= lista.length ? lista[sija - 1] : laji.pisteet_muille);
}

// Lisää hakutulosriveille hevosen nimen, avaimen ja pisteet.
function rikastaRivit(rivit, laji) {
  const pisteet = pisteFunktio(laji);
  const nimet = new Map();
  return rivit.map((r) => {
    let hevonen = nimet.get(r.nimi);
    if (hevonen === undefined) {
      hevonen = hevosenNimi(r.nimi);
      nimet.set(r.nimi, hevonen);
    }
    return { ...r, hevonen, avain: hevosenAvain(r.vh_tunnus, hevonen), pisteet: pisteet(r.sija) };
  });
}

// SQL:n LIKE-malli hakusanalle: väljä esisuodatus kannassa. SQLiten LIKE vertaa kirjainkoosta
// riippumatta vain ASCII-kirjaimia, joten muut merkit (ä, ö, å...) korvataan "_"-jokerilla
// (yksi merkki). Tarkka osuma katsotaan sitten osuukoHakuun-funktiolla.
function hakuLikeMalli(haku) {
  const sisus = normalisoi(haku)
    .replace(/[\\%_]/g, (m) => `\\${m}`)
    .replace(/[^\x00-\x7f]/g, '_')
    .replace(/ /g, '%'); // kannan nimessä voi olla ylimääräisiä välilyöntejä
  return `%${sisus}%`;
}

// Hakusanan osuma hevosen nimeen tai VH-tunnukseen.
function osuukoHakuun(rivi, haku) {
  const h = normalisoi(haku);
  if (!h) return false;
  return normalisoi(rivi.hevonen).includes(h) || normalisoi(rivi.vh_tunnus).includes(h);
}

// Sijan pisteet SQL-lausekkeena (tulokset-taulun alias t) listLajinRankingRivit-kyselyyn.
// Sama sääntö kuin pisteFunktiolla. Lausekkeessa on vain jäsennettyjä kokonaislukuja.
function pisteSql(laji) {
  if (!onkoPistejako(laji)) return '0';
  const lista = jasennaPisteet(laji.pisteet) || [];
  const muille = Math.trunc(Number(laji.pisteet_muille)) || 0;
  const haarat = lista.map((p, i) => `WHEN t.sija = ${i + 1} THEN ${Math.trunc(p)}`).join(' ');
  return `(CASE WHEN t.sija IS NULL THEN 0 ${haarat} ELSE ${muille} END)`;
}

// Pisteranking: hevosittain pisteet yhteensä, starttien ja voittojen määrä. Rivit ovat joko
// rikastaRivit-funktion yksittäisiä startteja tai listLajinRankingRivit-kyselyn valmiita
// koosteita (pisteet, startit, voitot). Järjestys pisteet > voitot > startit (vähemmän
// parempi) > nimi. Tasapisteillä (ja -voitoilla) sama sija.
function kokoaRanking(rivit) {
  const nimet = new Map();
  const hevoset = new Map();
  for (const r of rivit) {
    let hevonen = r.hevonen;
    if (hevonen === undefined) {
      hevonen = nimet.get(r.nimi);
      if (hevonen === undefined) {
        hevonen = hevosenNimi(r.nimi);
        nimet.set(r.nimi, hevonen);
      }
    }
    const avain = r.avain || hevosenAvain(r.vh_tunnus, hevonen);
    let h = hevoset.get(avain);
    if (!h) {
      h = { avain, hevonen, vh_tunnus: r.vh_tunnus, pisteet: 0, startit: 0, voitot: 0 };
      hevoset.set(avain, h);
    }
    h.pisteet += r.pisteet || 0;
    h.startit += r.startit ?? 1;
    h.voitot += r.voitot ?? (r.sija === 1 ? 1 : 0);
  }
  const lista = [...hevoset.values()].sort(
    (a, b) =>
      b.pisteet - a.pisteet || b.voitot - a.voitot || a.startit - b.startit || COLLATOR.compare(a.hevonen, b.hevonen)
  );
  lista.forEach((h, i) => {
    const edellinen = lista[i - 1];
    h.sija = edellinen && edellinen.pisteet === h.pisteet && edellinen.voitot === h.voitot ? edellinen.sija : i + 1;
  });
  return lista;
}

export { hevosenNimi, hevosenAvain, rikastaRivit, hakuLikeMalli, osuukoHakuun, pisteSql, kokoaRanking };
