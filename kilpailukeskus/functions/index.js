'use strict';

import { listKilpailut, listLajit } from '../lib/db.js';
import { escHtml, sivu, vastaus, tilaBadge, naytettavaTila } from '../lib/html.js';
import { onkoAdminKirjautunut } from '../lib/admin_auth.js';
import { kokoaJaokset } from '../lib/kilpailu_lomake.js';

// Etusivu on julkinen (ei admin-suojausta, ks. functions/_middleware.js) - kuka tahansa voi
// selata kilpailuja taulukkona. Kutsu-sarake linkittää julkiselle
// kilpailukutsusivulle (kutsu_url), koska se on ainoa sivu johon kirjautumattomatkin
// pääsevät - kilpailun hallintasivulle ("/kilpailut/<id>") pääsee vain kun on jo kirjautunut
// admin-tunnuksilla, joten Hallinnoi-sarake näytetään vain silloin.
//
// Suodatus, järjestys ja sivutus tehdään palvelimella URL-parametrien mukaan
// (?nayta=avoimet|kaikki&jarj=<sarake>&suunta=nouseva|laskeva&sivu=N), jotta ne toimivat
// yhdessä: selaimessa järjestäminen järjestäisi vain nykyisen sivun rivit. Oletuksena
// näytetään vain avoimet kilpailut, uusin kilpailupäivä ylimpänä.
//
// Kaikki kilpailut haetaan yhdellä kyselyllä ja suodatetaan täällä, koska "avoin" määräytyy
// samoin kuin status-badge (naytettavaTila: villin lajin villi_tila, VRL-kisa-id) eikä
// pelkästä tila-sarakkeesta.
//
// Kisaryppäät (ks. migrations/0022_kisaryppaat.sql) näytetään omana listanaan yksittäisten
// kilpailujen yläpuolella: yksi avattava rivi per rypäs, jonka alla ryppään kilpailut.
// Yksittäisten kilpailujen listassa ovat vain ryppäisiin kuulumattomat kilpailut. Ryppäällä on
// oma sivutuksensa (?rsivu=N), ja "Avoimet" näyttää ryppään, jos yksikin sen kilpailu on avoin.

// Statuksen järjestys kilpailun elinkaaren mukaan (ks. lib/html.js:n TILA_NIMET) -
// aakkosjärjestys ei kertoisi mitään.
const TILA_JARJESTYS = [
  'luonnos',
  'vrl_virhe',
  'avoinna_odottaa',
  'avoinna',
  'arvottu',
  'tulokset_virhe',
  'tulokset_lahetetty',
];

const AVOIMET_TILAT = new Set(['avoinna', 'avoinna_odottaa']);
// Yksi kollaattori koko pyynnölle: localeCompare(x, 'fi') hakisi sen joka vertailulla
// uudestaan, mikä on lajittelussa yllättävän kallista (Workerin CPU-raja, virhe 1102).
const COLLATOR = new Intl.Collator('fi');
const SIVUN_KOKO = 25;
const RYPPAITA_SIVULLA = 10;

// Sarake -> otsikko, järjestysarvo ja ensimmäisen klikkauksen suunta (päivämäärät uusin
// ensin, muut A-Ö).
const SARAKKEET = {
  laji: { otsikko: 'Laji', arvo: (r) => r.jaosLyhenne, oletus: 'nouseva' },
  kp: { otsikko: 'KP', arvo: (r) => r.k.kp_iso || '', oletus: 'laskeva' },
  vip: { otsikko: 'VIP', arvo: (r) => r.k.vip_iso || '', oletus: 'laskeva' },
  status: { otsikko: 'Status', arvo: (r) => TILA_JARJESTYS.indexOf(r.tila), oletus: 'nouseva' },
  kutsu: { otsikko: 'Kutsu', arvo: (r) => r.k.nimi || '', oletus: 'nouseva' },
};

function lueAsetukset(url) {
  const p = url.searchParams;
  const nayta = p.get('nayta') === 'kaikki' ? 'kaikki' : 'avoimet';
  const jarj = Object.hasOwn(SARAKKEET, p.get('jarj') || '') ? p.get('jarj') : 'kp';
  const suuntaParam = p.get('suunta');
  const suunta = suuntaParam === 'nouseva' || suuntaParam === 'laskeva' ? suuntaParam : SARAKKEET[jarj].oletus;
  const sivu = Math.max(1, Number.parseInt(p.get('sivu'), 10) || 1);
  const rsivu = Math.max(1, Number.parseInt(p.get('rsivu'), 10) || 1);
  return { nayta, jarj, suunta, sivu, rsivu };
}

// Rakentaa etusivun linkin nykyisistä asetuksista + muutoksista. Oletusarvot jätetään pois,
// jotta osoitteet pysyvät lyhyinä.
function linkki(asetukset, muutokset) {
  const a = { ...asetukset, ...muutokset };
  const p = new URLSearchParams();
  if (a.nayta !== 'avoimet') p.set('nayta', a.nayta);
  if (a.jarj !== 'kp') p.set('jarj', a.jarj);
  if (a.suunta !== SARAKKEET[a.jarj].oletus) p.set('suunta', a.suunta);
  if (a.sivu > 1) p.set('sivu', String(a.sivu));
  if (a.rsivu > 1) p.set('rsivu', String(a.rsivu));
  const q = p.toString();
  return q ? `/?${q}` : '/';
}

function otsikko(avain, asetukset) {
  const aktiivinen = asetukset.jarj === avain;
  let seuraava = SARAKKEET[avain].oletus;
  if (aktiivinen) seuraava = asetukset.suunta === 'nouseva' ? 'laskeva' : 'nouseva';
  const ariaSort = aktiivinen ? ` aria-sort="${asetukset.suunta === 'nouseva' ? 'ascending' : 'descending'}"` : '';
  const href = linkki(asetukset, { jarj: avain, suunta: seuraava, sivu: 1 });
  return `<th${ariaSort}><a class="jarjesta" href="${escHtml(href)}">${SARAKKEET[avain].otsikko}</a></th>`;
}

// Sivunumerot: ensimmäinen, viimeinen ja nykyisen ympäriltä kaksi, välit "…"-merkillä.
// `avain` on sivunumeron parametri: 'sivu' (kilpailut) tai 'rsivu' (ryppäät).
function sivutusHtml(asetukset, sivuja, avain = 'sivu', otsikkoTeksti = 'Sivutus') {
  if (sivuja <= 1) return '';
  const nykyinen = asetukset[avain];
  const numerot = [...new Set([1, nykyinen - 2, nykyinen - 1, nykyinen, nykyinen + 1, nykyinen + 2, sivuja])]
    .filter((n) => n >= 1 && n <= sivuja)
    .sort((a, b) => a - b);
  const osat = [];
  osat.push(
    nykyinen > 1
      ? `<a href="${escHtml(linkki(asetukset, { [avain]: nykyinen - 1 }))}" rel="prev">‹ Edellinen</a>`
      : '<span class="ei-kaytossa">‹ Edellinen</span>'
  );
  numerot.forEach((n, i) => {
    if (i > 0 && n - numerot[i - 1] > 1) osat.push('<span class="vali">…</span>');
    osat.push(
      n === nykyinen
        ? `<span aria-current="page">${n}</span>`
        : `<a href="${escHtml(linkki(asetukset, { [avain]: n }))}">${n}</a>`
    );
  });
  osat.push(
    nykyinen < sivuja
      ? `<a href="${escHtml(linkki(asetukset, { [avain]: nykyinen + 1 }))}" rel="next">Seuraava ›</a>`
      : '<span class="ei-kaytossa">Seuraava ›</span>'
  );
  return `<nav class="sivutus" aria-label="${otsikkoTeksti}">${osat.join('')}</nav>`;
}

function kilpailuRivi({ k, jaosLyhenne }, kirjautunut) {
  let kutsuPolku = '';
  try {
    kutsuPolku = new URL(k.kutsu_url).pathname;
  } catch {
    kutsuPolku = '';
  }
  const kutsuHtml = kutsuPolku
    ? `<a class="otsikko" href="${escHtml(kutsuPolku)}">${escHtml(k.nimi)}</a>`
    : escHtml(k.nimi);
  const hallintaHtml = kirjautunut ? `<td><a href="/kilpailut/${k.id}">Hallinnoi</a></td>` : '';
  return `
        <tr>
          <td>${escHtml(jaosLyhenne)}</td>
          <td>${escHtml(k.kp)}</td>
          <td>${escHtml(k.vip)}</td>
          <td>${tilaBadge(k)}</td>
          <td>${kutsuHtml}</td>
          ${hallintaHtml}
        </tr>`;
}

// Ryppäät: rypas_id -> sen kilpailut KP-järjestyksessä. Uusin rypäs (myöhäisin KP) ensin.
function kokoaRyppaat(rivit) {
  const ryppaat = new Map();
  for (const r of rivit) {
    const id = r.k.rypas_id;
    if (!ryppaat.has(id)) ryppaat.set(id, []);
    ryppaat.get(id).push(r);
  }
  return [...ryppaat.entries()]
    .map(([id, kilpailut]) => {
      kilpailut.sort((a, b) => String(a.k.kp_iso).localeCompare(String(b.k.kp_iso)) || a.k.id - b.k.id);
      return { id, kilpailut, avoimia: kilpailut.filter((r) => AVOIMET_TILAT.has(r.tila)).length };
    })
    .sort((a, b) => String(b.kilpailut.at(-1).k.kp_iso).localeCompare(String(a.kilpailut.at(-1).k.kp_iso)) || b.id - a.id);
}

function rypasHtml(rypas, kirjautunut) {
  const ensimmainen = rypas.kilpailut[0];
  const viimeinen = rypas.kilpailut.at(-1);
  const lajit = [...new Set(rypas.kilpailut.map((r) => r.jaosLyhenne))].join(', ');
  const kpVali = ensimmainen.k.kp === viimeinen.k.kp ? ensimmainen.k.kp : `${ensimmainen.k.kp}–${viimeinen.k.kp}`;
  const avoimiaTeksti = rypas.avoimia > 0 ? `${rypas.avoimia} avoinna` : 'ei avoimia';
  // Ryppään kaikkiin kilpailuihin voi ilmoittautua minkä tahansa avoimen kilpailun kutsusta.
  return `
      <details class="rypas"${rypas.avoimia > 0 ? ' open' : ''}>
        <summary>
          <strong>${escHtml(lajit)}</strong> · KP ${escHtml(kpVali)}
          <span class="pieni">· ${rypas.kilpailut.length} kilpailua, ${avoimiaTeksti}</span>
        </summary>
        <table class="kisat">
          <thead>
            <tr><th>Laji</th><th>KP</th><th>VIP</th><th>Status</th><th>Kutsu</th>${kirjautunut ? '<th></th>' : ''}</tr>
          </thead>
          <tbody>${rypas.kilpailut.map((r) => kilpailuRivi(r, kirjautunut)).join('')}</tbody>
        </table>
      </details>`;
}

export async function onRequestGet({ request, env }) {
  const kirjautunut = await onkoAdminKirjautunut(request, env);
  const asetukset = lueAsetukset(new URL(request.url));

  const [kilpailut, lajit] = await Promise.all([listKilpailut(env.DB), listLajit(env.DB)]);
  const kaikkiJaokset = kokoaJaokset(lajit);

  const kaikkiRivit = kilpailut.map((k, i) => {
    const jaosTieto = kaikkiJaokset.find((j) => j.id === k.jaos);
    return { k, i, tila: naytettavaTila(k), jaosLyhenne: jaosTieto ? jaosTieto.lyhenne : k.jaos };
  });
  const ryppaat = kokoaRyppaat(kaikkiRivit.filter((r) => r.k.rypas_id != null)).filter(
    (rp) => asetukset.nayta === 'kaikki' || rp.avoimia > 0
  );
  const yksittaiset = kaikkiRivit.filter((r) => r.k.rypas_id == null);
  const suodatetut =
    asetukset.nayta === 'avoimet' ? yksittaiset.filter((r) => AVOIMET_TILAT.has(r.tila)) : yksittaiset;

  const ryppaitaSivuja = Math.max(1, Math.ceil(ryppaat.length / RYPPAITA_SIVULLA));
  if (asetukset.rsivu > ryppaitaSivuja) asetukset.rsivu = ryppaitaSivuja;
  const ryppaatAlku = (asetukset.rsivu - 1) * RYPPAITA_SIVULLA;
  const ryppaatHtml = ryppaat.length
    ? `
    <h2>Kisaryppäät</h2>
    ${ryppaat.slice(ryppaatAlku, ryppaatAlku + RYPPAITA_SIVULLA).map((rp) => rypasHtml(rp, kirjautunut)).join('')}
    ${sivutusHtml(asetukset, ryppaitaSivuja, 'rsivu', 'Kisaryppäiden sivutus')}`
    : '';

  const { arvo } = SARAKKEET[asetukset.jarj];
  const kerroin = asetukset.suunta === 'laskeva' ? -1 : 1;
  suodatetut.sort((a, b) => {
    const x = arvo(a);
    const y = arvo(b);
    const ero = typeof x === 'number' ? x - y : COLLATOR.compare(String(x), String(y));
    // Tasatilanteessa säilytetään kannan järjestys (uusin KP ensin, ks. lib/db.js listKilpailut).
    return ero * kerroin || a.i - b.i;
  });

  const sivuja = Math.max(1, Math.ceil(suodatetut.length / SIVUN_KOKO));
  if (asetukset.sivu > sivuja) asetukset.sivu = sivuja;
  const alku = (asetukset.sivu - 1) * SIVUN_KOKO;
  const sivunRivit = suodatetut.slice(alku, alku + SIVUN_KOKO);

  const rivit = sivunRivit.map((r) => kilpailuRivi(r, kirjautunut));

  const suodatinLinkki = (arvo, teksti) =>
    `<a href="${escHtml(linkki(asetukset, { nayta: arvo, sivu: 1, rsivu: 1 }))}"${asetukset.nayta === arvo ? ' aria-current="true"' : ''}>${teksti}</a>`;
  const suodatinHtml = `
    <nav class="suodatin" aria-label="Näytettävät kilpailut">
      ${suodatinLinkki('avoimet', 'Avoimet')}
      ${suodatinLinkki('kaikki', 'Kaikki')}
    </nav>`;

  const tyhjaTeksti =
    asetukset.nayta === 'avoimet' && yksittaiset.length > 0 ? 'Ei avoimia kilpailuja juuri nyt.' : 'Ei vielä kilpailuja.';

  const yhteenveto =
    suodatetut.length > SIVUN_KOKO
      ? `<p class="pieni">Näytetään ${alku + 1}–${alku + sivunRivit.length} / ${suodatetut.length} kilpailua.</p>`
      : '';

  const taulukkoHtml = rivit.length
    ? `
      <table class="kisat">
        <thead>
          <tr>
            ${Object.keys(SARAKKEET).map((avain) => otsikko(avain, asetukset)).join('')}
            ${kirjautunut ? '<th></th>' : ''}
          </tr>
        </thead>
        <tbody>${rivit.join('')}</tbody>
      </table>
      ${sivutusHtml(asetukset, sivuja)}
      ${yhteenveto}`
    : `<p class="pieni">${tyhjaTeksti}</p>`;

  const sisalto = `
    <h1>Oak Hill Event Park <small>OAKH4632 — Virtuaalinen Kilpailukeskus</small></h1>
    ${suodatinHtml}
    ${ryppaatHtml}
    <h2>${ryppaat.length ? 'Yksittäiset kilpailut' : 'Kilpailut'}</h2>
    ${taulukkoHtml}
  `;

  return vastaus(sivu({ otsikko: 'Kilpailut', sisalto, kirjautunut }));
}
