'use strict';

/**
 * Julkinen tulosarkiston etusivu: listaa järjestäjän omat ("villit") lajit (ks.
 * migrations/0013_lajit.sql), joiden tuloksia voi selata ja hakea hevosen nimellä
 * osoitteessa /tulosarkisto/<lyhenne> (ks. [laji].js). VRL:n virallisten jaosten tulokset
 * ovat VRL:n omassa arkistossa, joten niitä ei listata tässä.
 */

import { listLajit } from '../../lib/db.js';
import { escHtml, sivu, vastaus } from '../../lib/html.js';
import { onkoAdminKirjautunut } from '../../lib/admin_auth.js';

export async function onRequestGet({ request, env }) {
  const kirjautunut = await onkoAdminKirjautunut(request, env);
  const lajit = await listLajit(env.DB);
  const listaHtml = lajit.length
    ? `<ul>${lajit
        .map(
          (l) =>
            `<li><a href="/tulosarkisto/${encodeURIComponent(l.lyhenne.toLowerCase())}">${escHtml(l.lyhenne)}</a> — ${escHtml(l.nimi)}</li>`
        )
        .join('')}</ul>`
    : '<p class="pieni">Ei vielä omia lajeja.</p>';
  const sisalto = `
    <h1>Tulosarkisto <small>Omien lajien tulokset ja pisteranking</small></h1>
    <p class="pieni">VRL:n virallisten jaosten tulokset löytyvät VRL:n omasta tulosarkistosta.</p>
    ${listaHtml}`;
  return vastaus(sivu({ otsikko: 'Tulosarkisto', sisalto, kirjautunut }));
}
