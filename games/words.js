// French word lists for the minigames.
// HANGMAN: common words, 5–12 letters. IMPOSTOR: pairs close enough that clues can be confusing.
const HANGMAN = `fromage baguette croissant chocolat voiture maison jardin fenetre cheval montagne riviere bibliotheque ordinateur telephone
chanson musique guitare orchestre theatre cinema peinture sculpture poisson papillon elephant crocodile grenouille escargot
tortue dauphin baleine requin singe girafe lapin renard loup herisson ecureuil hibou cigogne mouette canard
pomme poire cerise fraise framboise citron orange banane ananas abricot peche raisin melon tomate carotte
oignon poireau champignon aubergine courgette radis salade soupe gateau tarte crepe galette omelette
boulangerie pharmacie hopital ecole universite bibliotheque musee chateau cathedrale pont tunnel gare aeroport
bateau avion train bicyclette tracteur camion helicoptere fusee trottinette parapluie lunettes chaussure chapeau manteau
echarpe gants pantalon chemise cravate bijou montre horloge miroir lampe fauteuil armoire tiroir escalier
soleil nuage orage tempete brouillard neige verglas arc-en-ciel etoile planete galaxie univers ocean desert foret
volcan glacier cascade plage falaise grotte village capitale frontiere drapeau voyage aventure tresor mystere
fantome sorciere dragon chevalier princesse pirate vampire licorne robot astronaute detective magicien
amitie liberte bonheur courage patience sagesse silence mensonge secret souvenir reve cauchemar sourire
football rugby tennis natation escalade randonnee marathon boxe escrime cyclisme plongee patinage
cuisine bureau chambre cave grenier balcon terrasse couloir salon garage cabane
`.split(/\s+/).filter(w => w.length >= 5 && /^[a-z-]+$/.test(w));
// the list is written without accents; this puts them back for display (guessing ignores accents anyway)
const ACC = { fenetre: 'fenêtre', bibliotheque: 'bibliothèque', theatre: 'théâtre', cinema: 'cinéma', riviere: 'rivière', peche: 'pêche',
  helicoptere: 'hélicoptère', hopital: 'hôpital', foret: 'forêt', ecole: 'école', universite: 'université', musee: 'musée', chateau: 'château',
  ecureuil: 'écureuil', echarpe: 'écharpe', etoile: 'étoile', crepe: 'crêpe', tempete: 'tempête', amitie: 'amitié', liberte: 'liberté', reve: 'rêve',
  mystere: 'mystère', sorciere: 'sorcière', gateau: 'gâteau', tresor: 'trésor', telephone: 'téléphone', randonnee: 'randonnée', plongee: 'plongée',
  detective: 'détective', herisson: 'hérisson', ocean: 'océan', desert: 'désert', frontiere: 'frontière', helicoptere2: '' };
const HANGMAN_FR = [...new Set(HANGMAN)].map(w => ACC[w] || w);

const IMPOSTOR = [
  ['chat', 'chien'], ['plage', 'piscine'], ['café', 'thé'], ['pomme', 'poire'], ['guitare', 'piano'],
  ['pizza', 'hamburger'], ['hiver', 'automne'], ['voiture', 'moto'], ['football', 'rugby'], ['avion', 'hélicoptère'],
  ['boulanger', 'pâtissier'], ['cinéma', 'théâtre'], ['montagne', 'colline'], ['rivière', 'lac'], ['crayon', 'stylo'],
  ['lion', 'tigre'], ['fromage', 'beurre'], ['médecin', 'infirmier'], ['château', 'palais'], ['pantalon', 'jean'],
  ['soleil', 'lune'], ['livre', 'magazine'], ['train', 'métro'], ['miel', 'confiture'], ['vampire', 'fantôme'],
  ['violon', 'violoncelle'], ['chocolat', 'caramel'], ['forêt', 'jungle'], ['bateau', 'sous-marin'], ['dentiste', 'coiffeur'],
  ['tennis', 'badminton'], ['neige', 'glace'], ['canapé', 'fauteuil'], ['baguette', 'croissant'], ['camping', 'hôtel'],
  ['mer', 'océan'], ['loup', 'renard'], ['pirate', 'cowboy'], ['sorcière', 'magicien'], ['vélo', 'trottinette'],
  ['mariage', 'anniversaire'], ['fraise', 'framboise'], ['école', 'université'], ['parapluie', 'imperméable'], ['orage', 'tempête'],
  ['facteur', 'livreur'], ['roi', 'empereur'], ['biscuit', 'gâteau'], ['lunettes', 'jumelles'], ['désert', 'savane'],
];
module.exports = { HANGMAN: HANGMAN_FR, IMPOSTOR };
