"use strict";

/**
 * Lexique local de réponses courantes, validées instantanément sans IA.
 *
 * Uniquement des réponses CERTAINES (liste positive) : un mot absent n'est
 * jamais refusé ici, il part simplement à la vérification IA. Cela évite les
 * réponses « non vérifiées » sur les cas évidents (Lion, France, Rouge…)
 * quand l'IA est lente, et rend la correction plus rapide.
 *
 * Pour ajouter un mot : l'écrire normalement, avec accents, dans la bonne
 * liste. La comparaison ignore majuscules, accents, tirets et le pluriel
 * simple (s/x final).
 */

const words = text => text.split(/[,\n]/).map(item => item.trim()).filter(Boolean);

const PAYS = words(`
Afghanistan, Afrique du Sud, Albanie, Algérie, Allemagne, Andorre, Angola, Arabie saoudite, Argentine, Arménie,
Australie, Autriche, Azerbaïdjan, Bahamas, Bahreïn, Bangladesh, Belgique, Bénin, Bhoutan, Biélorussie, Birmanie,
Bolivie, Bosnie, Botswana, Brésil, Brunei, Bulgarie, Burkina Faso, Burundi, Cambodge, Cameroun, Canada, Cap-Vert,
Centrafrique, Chili, Chine, Chypre, Colombie, Comores, Congo, Corée, Corée du Sud, Corée du Nord, Costa Rica,
Côte d'Ivoire, Croatie, Cuba, Danemark, Djibouti, Dominique, Égypte, Émirats arabes unis, Équateur, Érythrée,
Espagne, Estonie, Eswatini, États-Unis, Éthiopie, Fidji, Finlande, France, Gabon, Gambie, Géorgie, Ghana, Grèce,
Grenade, Groenland, Guatemala, Guinée, Guyana, Haïti, Honduras, Hongrie, Inde, Indonésie, Irak, Iran, Irlande,
Islande, Israël, Italie, Jamaïque, Japon, Jordanie, Kazakhstan, Kenya, Kirghizistan, Kiribati, Kosovo, Koweït,
Laos, Lesotho, Lettonie, Liban, Liberia, Libye, Liechtenstein, Lituanie, Luxembourg, Macédoine, Madagascar,
Malaisie, Malawi, Maldives, Mali, Malte, Maroc, Maurice, Mauritanie, Mexique, Micronésie, Moldavie, Monaco,
Mongolie, Monténégro, Mozambique, Namibie, Nauru, Népal, Nicaragua, Niger, Nigeria, Norvège, Nouvelle-Zélande,
Oman, Ouganda, Ouzbékistan, Pakistan, Palaos, Palestine, Panama, Papouasie-Nouvelle-Guinée, Paraguay, Pays-Bas,
Pérou, Philippines, Pologne, Portugal, Qatar, Roumanie, Royaume-Uni, Russie, Rwanda, Salvador, Samoa, Saint-Marin,
Sénégal, Serbie, Seychelles, Sierra Leone, Singapour, Slovaquie, Slovénie, Somalie, Soudan, Sri Lanka, Suède,
Suisse, Suriname, Syrie, Tadjikistan, Taïwan, Tanzanie, Tchad, Tchéquie, Thaïlande, Togo, Tonga, Tunisie,
Turkménistan, Turquie, Tuvalu, Ukraine, Uruguay, Vanuatu, Vatican, Venezuela, Vietnam, Yémen, Zambie, Zimbabwe,
Angleterre, Écosse, Pays de Galles, Hollande
`);

const VILLES_ET_REGIONS = words(`
Paris, Marseille, Lyon, Toulouse, Nice, Nantes, Strasbourg, Montpellier, Bordeaux, Lille, Rennes, Reims, Le Havre,
Saint-Étienne, Toulon, Grenoble, Dijon, Angers, Nîmes, Villeurbanne, Clermont-Ferrand, Le Mans, Aix-en-Provence,
Brest, Tours, Amiens, Limoges, Annecy, Perpignan, Metz, Besançon, Orléans, Rouen, Mulhouse, Caen, Nancy, Avignon,
Poitiers, La Rochelle, Pau, Bayonne, Biarritz, Cannes, Antibes, Calais, Dunkerque, Versailles, Ajaccio, Bastia,
Lourdes, Vichy, Valence, Chartres, Colmar, Arles, Saint-Malo, Quimper, Lorient, Vannes, Niort, Troyes, Cherbourg,
Londres, Berlin, Madrid, Rome, Lisbonne, Bruxelles, Amsterdam, Vienne, Prague, Varsovie, Budapest, Athènes,
Moscou, Istanbul, Dublin, Édimbourg, Genève, Zurich, Lausanne, Barcelone, Milan, Venise, Florence, Naples,
Munich, Hambourg, Copenhague, Stockholm, Oslo, Helsinki, New York, Los Angeles, Chicago, Miami, San Francisco,
Washington, Las Vegas, Boston, Montréal, Québec, Toronto, Vancouver, Mexico, Rio de Janeiro, Buenos Aires,
Lima, Bogota, Santiago, Tokyo, Kyoto, Osaka, Pékin, Shanghai, Hong Kong, Séoul, Bangkok, Hanoï, Delhi, Bombay,
Dubaï, Le Caire, Marrakech, Casablanca, Rabat, Alger, Tunis, Dakar, Abidjan, Nairobi, Sydney, Melbourne,
Jérusalem, Beyrouth, Téhéran, Bagdad, Kaboul, Kiev, Minsk, Bucarest, Sofia, Belgrade, Zagreb, Ljubljana,
Bretagne, Normandie, Provence, Alsace, Corse, Bourgogne, Auvergne, Occitanie, Picardie, Lorraine, Savoie,
Champagne, Aquitaine, Vendée, Guadeloupe, Martinique, Réunion, Guyane, Mayotte, Tahiti, Nouvelle-Calédonie,
Europe, Afrique, Asie, Amérique, Océanie, Antarctique, Sahara, Amazonie, Himalaya, Alpes, Pyrénées, Vosges,
Jura, Everest, Mont Blanc, Seine, Loire, Rhône, Garonne, Nil, Amazone, Méditerranée, Atlantique, Pacifique
`);

const ANIMAUX_MARINS = words(`
Anchois, Anguille, Baleine, Barracuda, Bar, Bernard-l'ermite, Calmar, Calamar, Cachalot, Crabe, Crevette,
Concombre de mer, Corail, Dauphin, Dorade, Espadon, Étoile de mer, Hippocampe, Homard, Huître, Langouste,
Langoustine, Lamantin, Lotte, Maquereau, Méduse, Merlu, Morse, Morue, Moule, Murène, Narval, Oursin, Orque,
Otarie, Palourde, Phoque, Pieuvre, Poulpe, Poisson-clown, Poisson-lune, Raie, Requin, Rouget, Sardine, Saumon,
Seiche, Sole, Thon, Tortue de mer, Tortue marine, Turbot, Bigorneau, Coquille Saint-Jacques, Lieu, Cabillaud,
Hareng, Limande, Mérou, Marsouin, Béluga, Krill, Plancton, Anémone de mer, Éponge, Raie manta, Requin blanc
`);

const ANIMAUX = words(`
Abeille, Aigle, Alligator, Alpaga, Âne, Antilope, Araignée, Autruche, Babouin, Blaireau, Bélier, Biche, Bison,
Bœuf, Bouc, Bouquetin, Buffle, Bourdon, Caille, Canard, Canari, Caméléon, Castor, Cerf, Chameau, Chamois,
Chat, Chauve-souris, Cheval, Chèvre, Chevreuil, Chien, Chimpanzé, Chinchilla, Chouette, Cigale, Cigogne,
Cobra, Coccinelle, Cochon, Colibri, Coq, Corbeau, Crapaud, Criquet, Crocodile, Cygne, Daim, Dinde, Dindon,
Dromadaire, Écureuil, Éléphant, Escargot, Faisan, Faucon, Flamant rose, Fouine, Fourmi, Furet, Gazelle, Gecko,
Gerbille, Girafe, Gorille, Grenouille, Grillon, Guépard, Guêpe, Hamster, Hérisson, Héron, Hibou, Hippopotame,
Hirondelle, Hyène, Iguane, Impala, Jaguar, Kangourou, Koala, Lama, Lapin, Lémurien, Léopard, Lézard, Libellule,
Lièvre, Limace, Lion, Loup, Loutre, Lynx, Marmotte, Merle, Mésange, Mille-pattes, Moineau, Mouche, Mouette,
Mouflon, Mouton, Moustique, Mulet, Mule, Mulot, Ocelot, Oie, Orang-outan, Ornithorynque, Ours, Ours polaire,
Panda, Panthère, Paon, Papillon, Perroquet, Perruche, Phacochère, Pie, Pigeon, Pingouin, Manchot, Pivert, Poney,
Porc, Porc-épic, Pou, Poule, Poulet, Poussin, Puce, Puma, Python, Ragondin, Rat, Raton laveur, Renard,
Renne, Rhinocéros, Rossignol, Rouge-gorge, Salamandre, Sanglier, Sauterelle, Scarabée, Scorpion, Serpent,
Singe, Souris, Suricate, Tamanoir, Tapir, Tarentule, Taupe, Taureau, Tigre, Tortue, Toucan, Truie, Vache,
Vautour, Ver de terre, Vipère, Wapiti, Yack, Yak, Zèbre, Zébu, Chenille, Cafard, Termite, Fennec, Hermine,
Belette, Vison, Opossum, Paresseux, Tatou, Lombric, Pélican, Albatros, Kiwi, Émeu, Condor, Corneille, Étourneau,
Pinson, Grive, Bergeronnette, Martin-pêcheur, Vanneau, Bécasse, Perdrix, Faon, Agneau, Veau, Poulain, Chaton,
Chiot, Louveteau, Lionceau, Ourson, Ânon, Cabri, Jument, Étalon, Taon, Frelon, Puceron, Asticot, Mante religieuse,
Axolotl, Okapi, Mangouste, Gnou, Bonobo, Macaque
`).concat(ANIMAUX_MARINS);

const FRUITS_LEGUMES = words(`
Abricot, Ananas, Avocat, Banane, Cassis, Cerise, Châtaigne, Citron, Clémentine, Coing, Datte, Figue, Fraise,
Framboise, Fruit de la passion, Goyave, Grenade, Groseille, Kaki, Kiwi, Litchi, Mandarine, Mangue, Melon, Mirabelle,
Mûre, Myrtille, Nectarine, Noix de coco, Orange, Pamplemousse, Papaye, Pastèque, Pêche, Poire, Pomme, Prune,
Pruneau, Raisin, Reine-claude, Rhubarbe, Tomate, Kumquat, Physalis, Citron vert, Brugnon, Airelle, Canneberge,
Artichaut, Asperge, Aubergine, Betterave, Blette, Brocoli, Carotte, Céleri, Champignon, Chou, Chou-fleur,
Chou de Bruxelles, Ciboulette, Concombre, Courge, Courgette, Cresson, Échalote, Endive, Épinard, Fenouil, Fève,
Haricot, Haricot vert, Laitue, Lentille, Maïs, Navet, Oignon, Oseille, Panais, Patate douce, Petit pois, Persil,
Piment, Poireau, Poivron, Pois chiche, Pomme de terre, Potiron, Potimarron, Radis, Roquette, Rutabaga, Salade,
Salsifis, Topinambour, Ail, Mâche, Gingembre, Igname, Manioc, Okra, Gombo, Chou kale, Céleri-rave, Butternut,
Mangoustan, Durian, Ramboutan, Carambole, Pitaya, Tamarin, Jujube, Nèfle, Olive, Noisette, Noix, Amande, Pistache,
Cacahuète
`);

const DESSERTS = words(`
Baba au rhum, Beignet, Brownie, Bûche, Cannelé, Charlotte, Cheesecake, Chou à la crème, Clafoutis, Cookie, Crème brûlée,
Crème caramel, Crêpe, Crumble, Cupcake, Donut, Éclair, Far breton, Financier, Flan, Fondant, Forêt-Noire, Gaufre,
Glace, Galette des rois, Gâteau, Granité, Île flottante, Kouign-amann, Macaron, Madeleine, Meringue, Millefeuille,
Mousse au chocolat, Muffin, Nougat, Opéra, Panna cotta, Paris-Brest, Pavlova, Profiterole, Pudding, Riz au lait,
Religieuse, Saint-Honoré, Sorbet, Soufflé, Tarte, Tarte aux pommes, Tarte Tatin, Tiramisu, Tartelette, Fraisier,
Yaourt, Salade de fruits, Churros, Baklava, Calisson, Guimauve, Praline, Truffe, Sablé, Palmier,
Croquembouche, Babka, Bavarois, Biscuit, Brioche, Chausson aux pommes, Compote, Crème anglaise, Pain perdu,
Pancake, Quatre-quarts, Savarin, Tarte au citron, Vacherin, Mendiant, Mille-feuille, Marquise, Kouglof, Gaufrette,
Sundae, Banana split, Cookie, Fondue au chocolat, Mochi, Tarte au chocolat, Bugne, Merveille, Oreillette
`);

const NOURRITURE = words(`
Baguette, Pain, Beurre, Fromage, Camembert, Brie, Comté, Roquefort, Emmental, Gruyère, Mozzarella, Raclette,
Fondue, Tartiflette, Pizza, Pâtes, Spaghetti, Lasagne, Riz, Couscous, Tajine, Paella, Quiche, Omelette, Œuf,
Jambon, Saucisson, Saucisse, Steak, Poulet, Dinde, Bœuf, Porc, Veau, Agneau, Canard, Lapin, Poisson, Saumon,
Thon, Sardine, Crevette, Moule, Huître, Burger, Hamburger, Frites, Kebab, Sandwich, Croque-monsieur, Hot-dog,
Taco, Burrito, Nachos, Sushi, Ramen, Nem, Soupe, Potage, Velouté, Ratatouille, Gratin, Purée, Hachis parmentier,
Pot-au-feu, Blanquette, Bourguignon, Cassoulet, Choucroute, Raviole, Ravioli, Gnocchi, Risotto, Polenta, Quinoa,
Semoule, Boulgour, Céréales, Muesli, Granola, Chocolat, Miel, Confiture, Nutella, Sucre, Sel, Poivre, Moutarde,
Ketchup, Mayonnaise, Vinaigrette, Huile, Vinaigre, Crème, Lait, Yaourt, Biscotte, Croissant, Pain au chocolat,
Chocolatine, Brioche, Bretzel, Bagel, Wrap, Falafel, Houmous, Guacamole, Curry, Chili con carne, Lardon, Bacon,
Merguez, Chipolata, Andouillette, Boudin, Pâté, Rillettes, Foie gras, Escargot, Cuisse de grenouille, Bouillabaisse,
Salade niçoise, Taboulé, Galette, Crêpe, Nouille, Tofu, Tempura, Dim sum, Samoussa, Accra, Mafé, Yassa, Pita,
Panini, Bruschetta, Carpaccio, Tartare, Brochette, Barbecue, Popcorn, Chips, Cacahuète, Amande, Noisette, Noix
`).concat(FRUITS_LEGUMES, DESSERTS);

const COULEURS = words(`
Rouge, Bleu, Vert, Jaune, Orange, Violet, Rose, Noir, Blanc, Gris, Marron, Beige, Turquoise, Cyan, Magenta,
Indigo, Bordeaux, Kaki, Mauve, Lilas, Pourpre, Écarlate, Carmin, Vermillon, Corail, Saumon, Fuchsia, Framboise,
Cerise, Prune, Lavande, Ocre, Ivoire, Crème, Doré, Or, Argent, Argenté, Bronze, Cuivre, Châtain, Caramel, Chocolat,
Taupe, Anthracite, Ébène, Émeraude, Jade, Olive, Pistache, Menthe, Citron, Moutarde, Safran, Sable, Azur, Marine,
Bleu marine, Bleu ciel, Céruléen, Cobalt, Saphir, Rubis, Grenat, Améthyste, Pêche, Abricot, Vert pomme, Vert d'eau,
Sépia, Acajou, Noisette, Kaki, Aubergine, Rose pâle, Blanc cassé, Gris perle, Cramoisi, Garance, Sienne, Ambre,
Opale, Platine, Nacre, Écru, Lin, Parme, Orchidée, Cyan, Zinzolin, Tilleul, Céladon, Absinthe
`);

const SPORTS = words(`
Football, Basket, Basketball, Handball, Volley, Volleyball, Rugby, Tennis, Tennis de table, Ping-pong, Badminton,
Squash, Golf, Natation, Plongée, Water-polo, Surf, Planche à voile, Kitesurf, Voile, Aviron, Canoë, Kayak, Rafting,
Ski, Snowboard, Biathlon, Patinage, Hockey, Curling, Bobsleigh, Luge, Escalade, Alpinisme, Randonnée, Course à pied,
Marathon, Athlétisme, Saut en hauteur, Saut en longueur, Saut à la perche, Lancer de javelot, Décathlon, Triathlon,
Cyclisme, Vélo, VTT, BMX, Motocross, Formule 1, Rallye, Karting, Équitation, Polo, Boxe, Judo, Karaté, Taekwondo,
Kung-fu, Lutte, Escrime, MMA, Kickboxing, Aïkido, Sumo, Gymnastique, Trampoline, Danse, Yoga, Pilates, Musculation,
CrossFit, Haltérophilie, Fitness, Zumba, Baseball, Softball, Cricket, Pétanque, Bowling, Billard, Fléchettes,
Tir à l'arc, Tir, Parachutisme, Parapente, Skateboard, Roller, Trottinette, Parkour, Pelote basque, Football américain,
Futsal, Beach-volley, Natation synchronisée, Plongeon, Pentathlon, Course d'orientation, Ultimate, Crosse, Netball,
Sambo, Capoeira, Jiu-jitsu, Krav-maga, Hockey sur glace, Patinage artistique, Ski de fond, Saut à ski, Wakeboard,
Bodyboard, Paddle, Apnée, Spéléologie, Cross, Trail, Jogging, Marche nordique, Course, Lancer du poids, Haies, Relais
`);

const METIERS = words(`
Acteur, Actrice, Agriculteur, Agricultrice, Architecte, Artisan, Astronaute, Astronome, Avocat, Avocate, Banquier,
Bibliothécaire, Bijoutier, Biologiste, Boucher, Bouchère, Boulanger, Boulangère, Brancardier, Charcutier, Charpentier,
Chanteur, Chanteuse, Chauffeur, Chef, Chef cuisinier, Chimiste, Chirurgien, Coiffeur, Coiffeuse, Comédien, Comptable,
Concierge, Contrôleur, Cordonnier, Couturier, Couturière, Couvreur, Cuisinier, Cuisinière, Danseur, Danseuse,
Dentiste, Dessinateur, Développeur, Diététicien, Directeur, Docteur, Douanier, Ébéniste, Éboueur, Éditeur,
Éducateur, Électricien, Éleveur, Enseignant, Enseignante, Entraîneur, Épicier, Esthéticienne, Facteur, Factrice,
Fermier, Fermière, Fleuriste, Forgeron, Garagiste, Gardien, Géologue, Gendarme, Graphiste, Guide, Horloger,
Hôtesse de l'air, Hôtesse, Huissier, Illustrateur, Infirmier, Infirmière, Informaticien, Ingénieur, Instituteur,
Institutrice, Jardinier, Jardinière, Journaliste, Juge, Kinésithérapeute, Kiné, Libraire, Livreur, Maçon,
Magicien, Maire, Mannequin, Maître-nageur, Maraîcher, Marin, Mécanicien, Médecin, Menuisier, Militaire, Mineur,
Moniteur, Monitrice, Musicien, Navigateur, Notaire, Opticien, Orthophoniste, Ostéopathe, Ouvrier, Ouvrière,
Paysagiste, Pâtissier, Pâtissière, Pêcheur, Peintre, Pharmacien, Pharmacienne, Photographe, Physicien, Pilote,
Plombier, Poissonnier, Policier, Policière, Pompier, Président, Professeur, Prof, Programmeur, Psychologue,
Puéricultrice, Radiologue, Réalisateur, Réceptionniste, Rédacteur, Restaurateur, Sage-femme, Secrétaire, Serveur,
Serveuse, Serrurier, Soldat, Sculpteur, Steward, Styliste, Technicien, Tailleur, Tatoueur, Traducteur,
Urbaniste, Vendeur, Vendeuse, Vétérinaire, Vigneron, Viticulteur, Youtubeur, Zoologiste, Agent immobilier,
Aide-soignant, Aide-soignante, Ambulancier, Animateur, Animatrice, Archéologue, Assistant, Assureur, Auteur,
Avocat, Barman, Berger, Bergère, Caissier, Caissière, Cardiologue, Carreleur, Caviste, Chercheur, Chauffagiste,
Clown, Commerçant, Conducteur, Consultant, Contrôleur aérien, Croupier, Dermatologue, Designer, Dompteur,
Économiste, Écrivain, Électronicien, Ergothérapeute, Expert-comptable, Fleuriste, Footballeur, Géomètre, Glacier,
Guichetier, Historien, Hôtelier, Imprimeur, Jockey, Juriste, Laborantin, Linguiste, Luthier, Manager, Manutentionnaire,
Marchand, Mathématicien, Matelot, Meunier, Miroitier, Nounou, Nourrice, Opérateur, Orfèvre, Pédiatre, Peintre,
Philosophe, Pizzaïolo, Plâtrier, Poète, Potier, Préparateur, Producteur, Quincaillier, Rabbin, Prêtre, Reporter,
Routier, Sapeur-pompier, Scénariste, Sommelier, Sportif, Surveillant, Tapissier, Teinturier, Torero, Traiteur,
Vitrier, Webdesigner, Zingueur, Jongleur, Acrobate, Agent de sécurité, Vigile, Steward, Ostréiculteur, Apiculteur
`);

const PRENOMS = words(`
Aaron, Abdel, Adam, Adèle, Adrien, Agathe, Agnès, Ahmed, Aïcha, Alain, Albert, Alex, Alexandre, Alexandra, Alexis,
Alice, Aline, Alix, Amandine, Amaury, Ambre, Amélie, Amine, Amir, Anaïs, André, Andréa, Ange, Angèle, Angélique,
Anne, Annie, Antoine, Antonin, Apolline, Ariane, Arthur, Astrid, Aude, Audrey, Augustin, Aurélie, Aurélien, Axel,
Aya, Ayoub, Baptiste, Barbara, Basile, Bastien, Béatrice, Benjamin, Benoît, Bernard, Bertrand, Blanche, Bruno,
Camille, Capucine, Carla, Carole, Caroline, Catherine, Cécile, Céline, Chantal, Charles, Charlie, Charlotte,
Chloé, Christian, Christine, Christophe, Claire, Clara, Claude, Clément, Clémence, Cléa, Clémentine, Coline,
Constance, Corentin, Cyril, Damien, Daniel, Danielle, David, Delphine, Denis, Diane, Didier, Dimitri, Dominique,
Dylan, Édouard, Elena, Éléonore, Elias, Élie, Élisa, Élise, Élodie, Éloïse, Elsa, Emma, Emmanuel, Emmanuelle,
Enzo, Éric, Ethan, Étienne, Eva, Ève, Évan, Fabien, Fabrice, Fanny, Farah, Fatima, Félix, Florence, Florian,
Francis, Franck, François, Françoise, Frédéric, Gabriel, Gabrielle, Gaël, Gaëlle, Gaspard, Gauthier, Geneviève,
Georges, Gérard, Gilles, Grégoire, Guillaume, Gustave, Hamza, Hannah, Hélène, Henri, Hervé, Hugo, Hugues, Ibrahim,
Inès, Irène, Isaac, Isabelle, Jacqueline, Jacques, Jade, Jean, Jeanne, Jérémy, Jérôme, Joël, Johan, Jonathan,
Joseph, Joséphine, Jules, Julia, Julie, Julien, Juliette, Justine, Karim, Karine, Kevin, Killian, Kylian, Laetitia,
Laura, Laure, Laurence, Laurent, Léa, Léna, Léo, Léon, Léonie, Lina, Lisa, Loïc, Lola, Lou, Louis, Louise, Luc,
Luca, Lucas, Lucie, Lucien, Ludovic, Lukas, Madeleine, Maël, Maëlle, Maëva, Mahé, Manon, Marc, Marcel, Margaux,
Marguerite, Maria, Marie, Marine, Marion, Marius, Martin, Martine, Mathéo, Mathias, Mathieu, Mathilde, Matteo,
Maxime, Maya, Mélanie, Mélissa, Michel, Michèle, Mickaël, Mila, Mohamed, Monique, Morgane, Nadia, Naël, Nathalie,
Nathan, Nicolas, Nina, Noah, Noé, Noémie, Nolan, Océane, Olivia, Olivier, Oscar, Pascal, Patricia, Patrick, Paul,
Pauline, Philippe, Pierre, Quentin, Rachel, Raphaël, Raphaëlle, Rayan, Rémi, Renaud, René, Robert, Robin, Romain,
Rose, Sacha, Sami, Samuel, Sandrine, Sarah, Sébastien, Serge, Simon, Simone, Sofia, Sophie, Stéphane, Stéphanie,
Suzanne, Sylvain, Sylvie, Téo, Théo, Théodore, Thierry, Thomas, Timothée, Tom, Tristan, Valentin, Valentine,
Valérie, Vanessa, Victor, Victoire, Vincent, Virginie, Wassim, William, Xavier, Yanis, Yann, Yasmine, Yohan,
Youssef, Yves, Zoé, Zacharie, Ilyes, Ines, Iris, Ivan, Ugo, Ulysse, Ursule, Uriel, Xavière, Yasmina, Yolande,
Zinedine, Zélie, Wendy, Walter, Willy, Kenza, Kim, Kenzo, Kaïs, Jordan, Jessica, Jennifer, Jason, Odile, Odette,
Octave, Ophélie, Orlane, Gisèle, Ginette, Ghislaine, Gwenaëlle, Gwen, Quitterie, Brigitte, Bérénice, Bianca, Boris
`);

const VETEMENTS = words(`
Anorak, Ballerine, Bandana, Basket, Béret, Bermuda, Blazer, Blouse, Blouson, Bob, Body, Bonnet, Botte, Bottine,
Boxer, Bretelle, Burnous, Cagoule, Caleçon, Casquette, Ceinture, Chapeau, Chaussette, Chaussure, Chemise, Chemisier,
Collant, Combinaison, Costume, Cravate, Débardeur, Djellaba, Doudoune, Écharpe, Escarpin, Espadrille, Foulard,
Gant, Gilet, Haut, Imperméable, Jean, Jogging, Jupe, Jupon, Kilt, Kimono, Legging, Maillot, Maillot de bain,
Manteau, Marcel, Mitaine, Mocassin, Moufle, Noeud papillon, Nuisette, Pantalon, Pantoufle, Parka, Peignoir,
Polo, Poncho, Pull, Pull-over, Pyjama, Robe, Sabot, Salopette, Sandale, Sari, Short, Slip, Smoking, Soutien-gorge,
Survêtement, Sweat, Sweat-shirt, T-shirt, Tablier, Tailleur, Tee-shirt, Tong, Top, Toque, Tunique, Turban,
Uniforme, Veste, Veston, Kway, Kaftan, Caban, Cardigan, Capuche, Chausson, Chèche, Corset, Culotte, Hoodie,
Jean, Jodhpur, Justaucorps, Knicker, Liquette, Lunettes, Panama, Paréo, Perfecto, Redingote, Sarouel, Toge,
Trench, Vareuse, Bavoir, Brassière, Bustier, Canadienne, Cape, Chaps, Duffle-coat, Fedora, Guêtre, Hauts-de-chausses
`);

const MYTHES = words(`
Zeus, Héra, Poséidon, Hadès, Athéna, Apollon, Artémis, Arès, Aphrodite, Héphaïstos, Hermès, Dionysos, Déméter,
Hestia, Perséphone, Cronos, Gaïa, Ouranos, Éros, Hypnos, Thanatos, Hercule, Héraclès, Persée, Thésée, Achille,
Ulysse, Jason, Orphée, Icare, Dédale, Prométhée, Pandore, Méduse, Minotaure, Cyclope, Centaure, Pégase, Hydre,
Cerbère, Chimère, Sphinx, Sirène, Titan, Atlas, Narcisse, Écho, Midas, Œdipe, Hélène, Pâris, Hector, Énée,
Jupiter, Junon, Neptune, Pluton, Minerve, Diane, Mars, Vénus, Vulcain, Mercure, Bacchus, Cérès, Vesta, Cupidon,
Saturne, Janus, Romulus, Rémus, Odin, Thor, Loki, Freya, Frigg, Baldr, Tyr, Heimdall, Valkyrie, Valhalla,
Asgard, Yggdrasil, Fenrir, Jörmungand, Ragnarök, Rê, Râ, Osiris, Isis, Horus, Anubis, Seth, Thot, Bastet, Amon,
Sekhmet, Ptah, Hathor, Dragon, Licorne, Phénix, Griffon, Gorgone, Harpie, Nymphe, Satyre, Faune, Troll, Elfe,
Nain, Gobelin, Lutin, Fée, Farfadet, Golem, Kraken, Léviathan, Vampire, Loup-garou, Yéti, Basilic, Banshee,
Merlin, Arthur, Excalibur, Lancelot, Morgane, Graal, Atlantide, Olympe, Styx, Charon, Typhon, Argonaute, Amazone,
Hermaphrodite, Pan, Calypso, Circé, Ariane, Antigone, Andromède, Cassandre, Électre, Médée, Niobé, Nessie, Golem,
Djinn, Génie, Quetzalcóatl, Ganesh, Shiva, Vishnou, Brahma, Kali, Gilgamesh, Ishtar, Baal, Lilith, Mammon
`);

const CATEGORY_LISTS = Object.freeze({
  "Prénom": PRENOMS,
  "Animal": ANIMAUX,
  "Animal marin": ANIMAUX_MARINS,
  "Lieu": [...PAYS, ...VILLES_ET_REGIONS],
  "Métier": METIERS,
  "Nourriture": NOURRITURE,
  "Fruit / Légume": FRUITS_LEGUMES,
  "Sport": SPORTS,
  "Vêtement": VETEMENTS,
  "Dessert": DESSERTS,
  "Couleur": COULEURS,
  "Mythes": MYTHES
});

/** Forme de comparaison : minuscules, sans accents, tirets/apostrophes en espaces. */
function lexiconKey(value) {
  return String(value || "")
    .trim()
    .toLocaleLowerCase("fr")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae")
    .replace(/[’'\-_.]/g, " ")
    .replace(/[^a-z0-9 ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const INDEX = new Map(
  Object.entries(CATEGORY_LISTS).map(([category, list]) => [
    category,
    new Set(list.map(lexiconKey).filter(Boolean))
  ])
);

/** Variantes acceptées : la réponse telle quelle, ou au pluriel simple. */
function candidates(key) {
  const out = [key];
  if (key.length > 3 && /[sx]$/.test(key)) out.push(key.slice(0, -1));
  if (key.length > 4 && key.endsWith("aux")) out.push(`${key.slice(0, -3)}al`);
  return out;
}

/**
 * Renvoie une décision « valide » si la réponse figure dans le lexique de la
 * catégorie, sinon null (la vérification IA prend le relais).
 */
function lexiconDecision(category, answer) {
  const index = INDEX.get(category);
  if (!index) return null;
  const key = lexiconKey(answer);
  if (!key) return null;
  if (!candidates(key).some(candidate => index.has(candidate))) return null;
  return { status: "valid", reason: "recognized", confidence: 99, source: "lexicon" };
}

function lexiconSize(category) {
  return INDEX.get(category)?.size || 0;
}

module.exports = {
  CATEGORY_LISTS,
  lexiconKey,
  lexiconDecision,
  lexiconSize
};
