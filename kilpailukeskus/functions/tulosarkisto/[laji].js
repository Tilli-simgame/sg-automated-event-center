'use strict';

/**
 * Julkinen oman lajin tulosarkisto, /tulosarkisto/<lyhenne>?hevonen=<haku>&vuosi=<VVVV>.
 *
 * - Ilman hakua: lajin pisteranking (pisteet lajin pistejaolla, ks. lib/saannot.js:n
 *   pisteetSijalle - lasketaan näytettäessä, joten pistejaon muutos näkyy heti myös vanhoissa
 *   tuloksissa). Jos lajilla ei ole pistejakoa, ranking järjestetään voittojen mukaan.
 * - Haulla: hevoset joiden nimi (tai VH-tunnus) sisältää hakusanan, ja niiden kaikki startit.
 *
 * Mukana ovat arvotut kilpailut (samat tilat joissa kutsusivu näyttää tulokset), ei
 * täytehevosia. Vuosi rajaa sekä rankingin että haun kilpailupäivän mukaan.
 */

import { listLajit, listLajinTulokset } from '../../lib/db.js';
import { onkoPistejako, pistejakoTeksti } from '../../lib/saannot.js';
import { rikastaRivit, osuukoHakuun, kokoaRanking } from '../../lib/tulosarkisto.js';
import { escHtml, sivu, vastaus } from '../../lib/html.js';
import { onkoAdminKirjautunut } from '../../lib/admin_auth.js';

function linkki(lyhenne, { hevonen = '', vuosi = '' } = {}) {
  const p = new URLSearchParams();
  if (hevonen) p.set('hevonen', hevonen);
  if (vuosi) p.set('vuosi', vuosi);
  const q = p.toString();
  return `/tulosarkisto/${encodeURIComponent(lyhenne.toLowerCase())}${q ? `?${q}` : ''}`;
}

function kutsuLinkki(r) {
  try {
    return `<a href="${escHtml(new URL(r.kutsu_url).pathname)}">${escHtml(r.kilpailu_nimi)}</a>`;
  } catch {
    return escHtml(r.kilpailu_nimi);
  }
}

function sijaTeksti(r) {
  return r.sija == null ? 'Hylätty' : `${r.sija}. / ${r.osallistujia}`;
}

export async function onRequestGet({ request, params, env }) {
  const kirjautunut = await onkoAdminKirjautunut(request, env);
  const lajit = await listLajit(env.DB);
  const laji = lajit.find((l) => l.lyhenne.toLowerCase() === String(params.laji || '').toLowerCase());
  if (!laji) {
    return vastaus(sivu({ otsikko: 'Ei löytynyt', sisalto: '<h1>Lajia ei löytynyt.</h1>', kirjautunut }), 404);
  }

  const url = new URL(request.url);
  const haku = (url.searchParams.get('hevonen') || '').trim().slice(0, 100);
  const vuosiParam = url.searchParams.get('vuosi') || '';
  const pistejako = onkoPistejako(laji);

  const kaikki = rikastaRivit(await listLajinTulokset(env.DB, laji.id), laji);
  const vuodet = [...new Set(kaikki.map((r) => r.vuosi).filter(Boolean))].sort().reverse();
  const vuosi = vuodet.includes(vuosiParam) ? vuosiParam : '';
  const rivit = vuosi ? kaikki.filter((r) => r.vuosi === vuosi) : kaikki;

  const hakulomake = `
    <form method="get" action="${escHtml(linkki(laji.lyhenne))}" class="kortti">
      <label>Hevosen nimi
        <input type="search" name="hevonen" value="${escHtml(haku)}" maxlength="100" placeholder="esim. Ihka Ihana">
      </label>
      <label>Vuosi
        <select name="vuosi">
          <option value="">Kaikki vuodet</option>
          ${vuodet.map((v) => `<option value="${v}"${v === vuosi ? ' selected' : ''}>${v}</option>`).join('')}
        </select>
      </label>
      <button type="submit">Hae</button>
      ${haku ? ` <a href="${escHtml(linkki(laji.lyhenne, { vuosi }))}">Takaisin rankingiin</a>` : ''}
    </form>`;

  let tulosHtml;
  if (haku) {
    const osumat = rivit.filter((r) => osuukoHakuun(r, haku));
    const hevoset = kokoaRanking(osumat);
    tulosHtml = hevoset.length
      ? hevoset
          .map((h) => {
            const startit = osumat.filter((r) => r.avain === h.avain);
            return `
      <h2>${escHtml(h.hevonen)}${h.vh_tunnus ? ` <span class="pieni">${escHtml(h.vh_tunnus)}</span>` : ''}</h2>
      <p class="pieni">${h.startit} starttia, ${h.voitot} voittoa${pistejako ? `, yhteensä <strong>${h.pisteet} p.</strong>` : ''}</p>
      <table class="kisat">
        <thead><tr><th>KP</th><th>Kilpailu</th><th>Luokka</th><th>Osallistuja</th><th>Sija</th>${pistejako ? '<th>Pisteet</th>' : ''}</tr></thead>
        <tbody>${startit
          .map(
            (r) => `
          <tr>
            <td>${escHtml(r.kp)}</td>
            <td>${kutsuLinkki(r)}</td>
            <td>${escHtml(r.luokka_nimi)}</td>
            <td>${escHtml(r.nimi)}</td>
            <td>${sijaTeksti(r)}</td>
            ${pistejako ? `<td>${r.pisteet}</td>` : ''}
          </tr>`
          )
          .join('')}</tbody>
      </table>`;
          })
          .join('')
      : `<p class="pieni">Hakusanalla "${escHtml(haku)}" ei löytynyt tuloksia${vuosi ? ` vuodelta ${vuosi}` : ''}.</p>`;
  } else {
    const ranking = kokoaRanking(rivit);
    tulosHtml = ranking.length
      ? `
      <h2>Ranking${vuosi ? ` ${vuosi}` : ''}</h2>
      ${pistejako ? `<p class="pieni">Pisteet: ${escHtml(pistejakoTeksti(laji))}</p>` : '<p class="pieni">Lajilla ei ole pistejakoa, joten ranking on voittojen mukaan.</p>'}
      <table class="kisat">
        <thead><tr><th>Sija</th><th>Hevonen</th>${pistejako ? '<th>Pisteet</th>' : ''}<th>Voitot</th><th>Startit</th></tr></thead>
        <tbody>${ranking
          .map(
            (h) => `
          <tr>
            <td>${h.sija}.</td>
            <td><a class="otsikko" href="${escHtml(linkki(laji.lyhenne, { hevonen: h.vh_tunnus || h.hevonen, vuosi }))}">${escHtml(h.hevonen)}</a></td>
            ${pistejako ? `<td>${h.pisteet}</td>` : ''}
            <td>${h.voitot}</td>
            <td>${h.startit}</td>
          </tr>`
          )
          .join('')}</tbody>
      </table>`
      : `<p class="pieni">Ei vielä tuloksia${vuosi ? ` vuodelta ${vuosi}` : ''}.</p>`;
  }

  const sisalto = `
    <h1>${escHtml(laji.lyhenne)} — tulosarkisto <small>${escHtml(laji.nimi)} · <a href="/tulosarkisto">Kaikki lajit</a></small></h1>
    ${hakulomake}
    ${tulosHtml}`;
  return vastaus(sivu({ otsikko: `${laji.lyhenne} tulosarkisto`, sisalto, kirjautunut }));
}
