'use strict';

import { getKilpailu, listRyppaanKilpailut, poistaKilpailu } from '../../../lib/db.js';
import { uudelleenohjaus } from '../../../lib/html.js';

// Kilpailun voi poistaa kokonaan vain ennen julkaisua VRL:n kisakalenteriin - 'luonnos'
// (ei vielä lähetetty) tai 'vrl_virhe' (VRL hylkäsi edellisen yrityksen, ei siis julkinen).
// Muissa tiloissa kilpailu on jo (tai on ollut) avoinna ilmoittautumiselle VRL:n
// kisakalenterissa, eikä sitä voi enää perua täältä - ks. [id]/index.js:n vastaava
// MUOKATTAVAT_TILAT-rajaus samasta syystä.
const POISTETTAVAT_TILAT = new Set(['luonnos', 'vrl_virhe']);

export async function onRequestPost({ request, params, env }) {
  const kilpailu = await getKilpailu(env.DB, params.id);
  if (!kilpailu) return new Response('Ei löytynyt.', { status: 404 });

  // Kisaryppään kortilta (ks. [id]/index.js) voi valita useamman ryppään kilpailun
  // poistettavaksi kerralla (esim. jos rypäs luotiin vahingossa liian suurena). Valitut
  // id:t tulevat kenttinä 'poistettava' - poistetaan vain ne, jotka kuuluvat samaan
  // ryppääseen ja ovat poistettavassa tilassa.
  const data = await request.formData().catch(() => null);
  const valitut = new Set(
    (data ? data.getAll('poistettava') : []).map((v) => Number(v)).filter((v) => Number.isInteger(v))
  );

  if (valitut.size > 0) {
    if (!kilpailu.rypas_id) return new Response('Kilpailu ei kuulu kisaryppääseen.', { status: 400 });
    const ryppaanKilpailut = await listRyppaanKilpailut(env.DB, kilpailu.rypas_id);
    const kohteet = ryppaanKilpailut.filter((k) => valitut.has(k.id));
    if (kohteet.length !== valitut.size || kohteet.some((k) => !POISTETTAVAT_TILAT.has(k.tila))) {
      return new Response(
        'Osaa valituista kilpailuista ei voi poistaa: vain ryppään julkaisemattomat kilpailut (luonnos tai VRL-lähetys epäonnistui) voi poistaa.',
        { status: 400 }
      );
    }
    for (const kohde of kohteet) {
      await poistaKilpailu(env.DB, kohde.id);
    }
    // Palataan nykyiselle sivulle, tai sen poistuttua ryppään jäljelle jääneeseen kilpailuun.
    const jaljella = ryppaanKilpailut.filter((k) => !valitut.has(k.id));
    const kohde = jaljella.find((k) => k.id === kilpailu.id) || jaljella[0];
    return uudelleenohjaus(kohde ? `/kilpailut/${kohde.id}` : '/');
  }

  if (!POISTETTAVAT_TILAT.has(kilpailu.tila)) {
    return new Response(
      'Kilpailua ei voi enää poistaa, koska se on jo julkaistu (tai ollut julkaistuna) VRL:n kisakalenterissa.',
      { status: 400 }
    );
  }

  await poistaKilpailu(env.DB, kilpailu.id);
  return uudelleenohjaus('/');
}
