import type { StoryId } from './ui.ts';

/** French for French browsers, English otherwise; `?lang=fr` or `?lang=en` overrides. */
const wanted = new URLSearchParams(location.search).get('lang') ?? navigator.language;
export const lang: 'fr' | 'en' = wanted.toLowerCase().startsWith('fr') ? 'fr' : 'en';

const en = {
  title: 'Chronos Sky: the constellations are temporary',
  loading: 'Loading 109,000 stars',
  introTitle: 'The constellations you know will disappear.',
  introText: 'Every star is moving. See the Big Dipper as Neanderthals saw it, then watch it come apart.',
  introStart: 'Watch the sky change',
  introSkip: 'Explore on my own',
  skip: 'Skip',
  endTitle: 'The constellations are only a snapshot.',
  endText: 'They look eternal because a human life is so short. What you just saw comes from the measured motion of real stars. Now pick any moment and look for yourself.',
  explore: 'Explore the sky',
  share: 'Share',
  shareText: 'The Big Dipper as Neanderthals saw it, and how it will come apart:',
  copied: 'Link copied',
  tonight: 'This is the Big Dipper tonight.',
  neanderthal: 'This is the one Neanderthals saw.',
  future100k: 'This is what it will become.',
  gone: 'And then it will be gone.',
  ghost: 'The faint outline is today\u2019s shape.',
  today: 'Today', year: 'years', million: 'million years',
  playLabel: 'Play', pause: 'Pause', time: 'Time', speedLabel: 'Playback speed', close: 'Close',
  speeds: ['10,000 yr/s', '100,000 yr/s', '1 million yr/s'],
  sound: 'Sound',
  layers: 'Layers', constellations: 'Constellations', names: 'Names', classes: 'Star types, hot to cool',
  opacity: 'Constellation line opacity', classLabel: 'Class', stories: 'Stories', stars: 'stars',
  sourceReal: (name: string, n: string) => `Data: ${name}, ${n} stars with a measured distance.`,
  sourceSynthetic: 'Offline build: only the named stars are real, the rest are simulated.',
  buttons: {
    today: ['Today', 'The sky tonight'],
    neanderthal: ['Neanderthal sky', '100,000 years ago'],
    tomorrow: ['The next sky', 'In 100,000 years'],
    dinosaurs: ['Dinosaur sky', '65 million years ago'],
    future: ['The end of Orion', 'In 2 million years'],
    proxima: ['Nearest star', 'Fly 4.2 light-years'],
    cinema: ['Cinema mode', 'Hide everything'],
  } satisfies Record<StoryId, [string, string]>,
  ticks: ['\u221265 M', '\u22122 M', '\u2212100,000', 'Today', '+100,000', '+2 M', '+65 M'],
  captionToday: 'Orion and Taurus, as you see them from Earth.',
  captionDinosaurs: 'Back to the last days of the dinosaurs.',
  captionDinosaursEnd: 'Where Orion\u2019s stars trace back to in straight lines. Real orbits curve, and Betelgeuse and Rigel were not born yet.',
  captionDipper: 'The Big Dipper is close to us, so it goes first.',
  captionOrion: 'Most of Orion is about ten times farther away, so it lasts longer.',
  captionProxima: 'To the nearest star. Voyager 1 would need more than 70,000 years to cover this distance.',
  captionProximaEnd: 'A red dwarf in a triple system. The bright one is Alpha Centauri.',
  exitTouch: 'Tap to exit', exitMouse: 'Click or press Esc to exit',
  eras: {
    now: 'Drag the slider to change the sky.',
    history: 'Human history fits in here. The sky has barely changed.',
    caves: 'The age of the painted caves.',
    neanderthal: 'Neanderthals and early Homo sapiens look up at this sky.',
    erectus: 'Homo erectus walks the Earth.',
    upright: 'Our ancestors have only just learned to walk upright.',
    soon: 'Our distant descendants will need new constellations.',
    deep: 'A straight-line extrapolation: over tens of millions of years, real orbits around the Galaxy curve.',
  },
  constellation: 'Constellation', probe: 'Space probe', spectral: 'Spectral type',
  nearest: 'Nearest star', farthest: 'Farthest star', distance: 'Distance', speed: 'Speed', temperature: 'Temperature',
  lightYears: 'light-years',
  figureNote: (n: number) => `These stars only line up from here. The farthest is ${n} times as far away as the nearest.`,
  fromSun: 'View from the Sun', flyTo: (name: string) => `Fly to ${name}`,
  unborn: ', not born yet',
  objectNames: { UMa: 'Big Dipper' } as Record<string, string>,
  notes: {} as Record<string, string>,
};

const fr: typeof en = {
  title: 'Chronos Sky : les constellations sont provisoires',
  loading: 'Chargement de 109 000 étoiles',
  introTitle: 'Les constellations que vous connaissez vont disparaître.',
  introText: 'Chaque étoile se déplace. Découvrez la Grande Ourse que voyait Néandertal, puis regardez-la se défaire.',
  introStart: 'Voir le ciel changer',
  introSkip: 'Explorer librement',
  skip: 'Passer',
  endTitle: 'Les constellations ne sont qu\u2019un instantané.',
  endText: 'Elles semblent éternelles parce qu\u2019une vie humaine est très courte. Ce que vous venez de voir repose sur le mouvement mesuré de vraies étoiles. À vous de choisir une époque.',
  explore: 'Explorer le ciel',
  share: 'Partager',
  shareText: 'La Grande Ourse que voyait Néandertal, et comment elle va se défaire :',
  copied: 'Lien copié',
  tonight: 'Voici la Grande Ourse, ce soir.',
  neanderthal: 'C\u2019est celle que voyait Néandertal.',
  future100k: 'Voilà ce qu\u2019elle va devenir.',
  gone: 'Puis elle n\u2019existera plus.',
  ghost: 'Le tracé pâle montre sa forme actuelle.',
  today: 'Aujourd\u2019hui', year: 'ans', million: 'millions d\u2019années',
  playLabel: 'Lecture', pause: 'Pause', time: 'Époque', speedLabel: 'Vitesse de lecture', close: 'Fermer',
  speeds: ['10 000 ans/s', '100 000 ans/s', '1 million d\u2019ans/s'],
  sound: 'Son',
  layers: 'Affichage', constellations: 'Constellations', names: 'Noms', classes: 'Types d\u2019étoiles, des plus chaudes aux plus froides',
  opacity: 'Opacité des constellations', classLabel: 'Type', stories: 'Récits', stars: 'étoiles',
  sourceReal: (name, n) => `Données : ${name}, ${n} étoiles dont la distance est mesurée.`,
  sourceSynthetic: 'Version hors ligne : seules les étoiles nommées sont réelles, les autres sont simulées.',
  buttons: {
    today: ['Aujourd\u2019hui', 'Le ciel de ce soir'],
    neanderthal: ['Ciel de Néandertal', 'Il y a 100 000 ans'],
    tomorrow: ['Le prochain ciel', 'Dans 100 000 ans'],
    dinosaurs: ['Ciel des dinosaures', 'Il y a 65 millions d\u2019années'],
    future: ['La fin d\u2019Orion', 'Dans 2 millions d\u2019années'],
    proxima: ['Étoile voisine', 'Un vol de 4,2 années-lumière'],
    cinema: ['Mode cinéma', 'Tout masquer'],
  },
  ticks: ['\u221265 M', '\u22122 M', '\u2212100 000', 'Aujourd\u2019hui', '+100 000', '+2 M', '+65 M'],
  captionToday: 'Orion et le Taureau, tels qu\u2019on les voit depuis la Terre.',
  captionDinosaurs: 'Retour aux derniers jours des dinosaures.',
  captionDinosaursEnd: 'La position des étoiles d\u2019Orion si on remonte en ligne droite. Les vraies orbites sont courbes, et Bételgeuse et Rigel n\u2019étaient pas nées.',
  captionDipper: 'La Grande Ourse est proche de nous : elle se défait en premier.',
  captionOrion: 'La plupart des étoiles d\u2019Orion sont environ dix fois plus loin : il résiste plus longtemps.',
  captionProxima: 'Vers l\u2019étoile la plus proche. Voyager 1 mettrait plus de 70 000 ans à parcourir cette distance.',
  captionProximaEnd: 'Une naine rouge dans un système triple. L\u2019étoile brillante est Alpha du Centaure.',
  exitTouch: 'Touchez l\u2019écran pour quitter', exitMouse: 'Cliquez ou appuyez sur Échap pour quitter',
  eras: {
    now: 'Déplacez le curseur pour changer d\u2019époque.',
    history: 'Toute l\u2019histoire humaine tient ici. Le ciel a à peine changé.',
    caves: 'L\u2019époque des grottes peintes.',
    neanderthal: 'Néandertal et les premiers Homo sapiens lèvent les yeux vers ce ciel.',
    erectus: 'Homo erectus parcourt la Terre.',
    upright: 'Nos ancêtres commencent tout juste à marcher debout.',
    soon: 'Nos lointains descendants devront inventer d\u2019autres constellations.',
    deep: 'Extrapolation en ligne droite : sur des dizaines de millions d\u2019années, les vraies orbites autour de la Galaxie sont courbes.',
  },
  constellation: 'Constellation', probe: 'Sonde spatiale', spectral: 'Type spectral',
  nearest: 'Étoile la plus proche', farthest: 'La plus lointaine', distance: 'Distance', speed: 'Vitesse', temperature: 'Température',
  lightYears: 'années-lumière',
  figureNote: (n) => `Ces étoiles ne sont alignées que vues d\u2019ici. La plus lointaine est ${n} fois plus loin que la plus proche.`,
  fromSun: 'Voir depuis le Soleil', flyTo: (name) => `Aller vers ${name}`,
  unborn: ', pas encore née',
  objectNames: {
    Ori: 'Orion', UMa: 'Grande Ourse', Cas: 'Cassiopée', Cru: 'Croix du Sud', Sco: 'Scorpion', Tau: 'Taureau',
    sun: 'Soleil', proxima: 'Proxima du Centaure', 'alpha-cen-a': 'Alpha du Centaure A', vega: 'Véga',
    betelgeuse: 'Bételgeuse', aldebaran: 'Aldébaran', antares: 'Antarès', polaris: 'Étoile polaire',
    altair: 'Altaïr', barnard: 'Étoile de Barnard',
  },
  notes: {
    sun: 'Le point de départ de cette carte. Il tourne autour de la Galaxie à environ 230 km/s : les dinosaures ont disparu il y a un quart de tour.',
    proxima: 'L\u2019étoile la plus proche du Soleil, une naine rouge bien trop faible pour être vue à l\u2019œil nu. Au moins une planète tourne autour d\u2019elle, dans la zone tempérée.',
    'alpha-cen-a': 'Presque une jumelle du Soleil, dans un système triple avec Alpha du Centaure B et Proxima. Elle se rapproche de nous.',
    sirius: 'L\u2019étoile la plus brillante du ciel nocturne, surtout parce qu\u2019elle est proche. Une naine blanche de la taille de la Terre l\u2019accompagne.',
    vega: 'Longtemps le point zéro de l\u2019échelle des magnitudes. L\u2019axe de la Terre oscille et en refera l\u2019étoile polaire dans environ 12 000 ans.',
    betelgeuse: 'À la place du Soleil, cette supergéante engloutirait Mars. Elle devrait exploser bien avant 2 millions d\u2019années.',
    rigel: 'L\u2019étoile la plus brillante d\u2019Orion brille comme des dizaines de milliers de Soleils. Elle n\u2019a qu\u2019environ 8 millions d\u2019années : aucun dinosaure ne l\u2019a vue.',
    arcturus: 'Une vieille géante qui traverse le disque de la Galaxie. Elle est presque au plus près de nous et s\u2019effacera en s\u2019éloignant.',
    aldebaran: 'Elle semble faire partie des Hyades, mais cet amas est plus de deux fois plus loin.',
    antares: 'Le cœur du Scorpion, une supergéante en fin de vie, des centaines de fois plus large que le Soleil. Son nom signifie « rivale de Mars ».',
    polaris: 'L\u2019étoile polaire, pour l\u2019instant. C\u2019est aussi la céphéide la plus proche, un type d\u2019étoile pulsante qui sert à mesurer l\u2019Univers.',
    altair: 'Elle tourne sur elle-même en 9 heures environ, si vite qu\u2019elle est renflée à l\u2019équateur. Le Soleil met environ 25 jours.',
    deneb: 'L\u2019une des étoiles brillantes les plus lointaines. Sa distance est mal connue : entre 1 400 et 2 600 années-lumière.',
    barnard: 'L\u2019étoile la plus rapide de notre ciel le traverse d\u2019une largeur de Lune tous les 180 ans. Elle passera à 3,8 années-lumière vers l\u2019an 11 800.',
    'voyager-1': 'L\u2019objet humain le plus lointain, lancé en 1977. À cette vitesse, il lui faudrait plus de 70 000 ans pour couvrir la distance de Proxima.',
    'voyager-2': 'Lancée en 1977, c\u2019est la seule sonde à avoir visité Uranus et Neptune. Elle a quitté l\u2019héliosphère en 2018.',
  },
};

export const T = lang === 'fr' ? fr : en;
export const number = new Intl.NumberFormat(lang);

/** Fill in every element that carries a data-t attribute. */
export function translatePage(): void {
  document.documentElement.lang = lang;
  document.title = T.title;
  const strings = T as unknown as Record<string, unknown>;
  for (const el of document.querySelectorAll<HTMLElement>('[data-t]')) el.textContent = String(strings[el.dataset['t']!]);
  for (const el of document.querySelectorAll<HTMLElement>('[data-t-label]')) {
    el.setAttribute('aria-label', String(strings[el.dataset['tLabel']!]));
  }
  document.querySelectorAll('.ticks i').forEach((el, i) => { el.textContent = T.ticks[i]!; });
  for (const el of document.querySelectorAll<HTMLElement>('[data-story]')) {
    const [name, detail] = T.buttons[el.dataset['story'] as StoryId];
    el.innerHTML = '<b></b><small></small>';
    el.children[0]!.textContent = name;
    el.children[1]!.textContent = detail;
  }
}
