// ==========================================================
// TOP PLATFORM MOVIES & ANIME MOVIES CURATED SEED CATALOG
// Verified TMDB IDs, HD posters, backdrops, and metadata
// playable cleanly via streaming servers without missing data.
// ==========================================================

export interface CuratedPlatformMediaSeed {
  tmdbId: number;
  imdbId?: string;
  title: string;
  originalTitle?: string;
  releaseYear: number;
  releaseDate?: string;
  rating: number;
  popularity?: number;
  originalLanguage?: string;
  genres: string[];
  posterPath: string;
  backdropPath?: string;
  duration?: string;
  description?: string;
  mediaType?: 'movie' | 'tv';
  totalSeasons?: number;
  totalEpisodes?: number;
  category?: string;
  isAnimeMovie?: boolean;
  hero?: boolean;
  platforms?: string[];
}

export const TOP_SERVER1_ANIME_MOVIES: CuratedPlatformMediaSeed[] = [
  {
    tmdbId: 372058,
    imdbId: 'tt5311514',
    title: 'Your Name.',
    originalTitle: '君の名は。',
    releaseYear: 2016,
    releaseDate: '2016-08-26',
    rating: 8.5,
    popularity: 92.4,
    originalLanguage: 'ja',
    genres: ['Animation', 'Romance', 'Drama', 'Fantasy'],
    posterPath: '/vfJFJPepRKapMd5G2ro7klIRysq.jpg',
    backdropPath: '/mMtUybQ6hL24FXo0F3Z4j2KG7kZ.jpg',
    duration: '1h 47m',
    description:
      'High schoolers Mitsuha and Taki are complete strangers living separate lives until they suddenly switch bodies, embarking on an unforgettable journey across time.',
    isAnimeMovie: true,
    hero: true,
    platforms: ['crunchyroll', 'netflix'],
  },
  {
    tmdbId: 916224,
    imdbId: 'tt16428256',
    title: 'Suzume',
    originalTitle: 'すずめの戸締まり',
    releaseYear: 2022,
    releaseDate: '2022-11-11',
    rating: 8.0,
    popularity: 78.6,
    originalLanguage: 'ja',
    genres: ['Animation', 'Fantasy', 'Adventure'],
    posterPath: '/yStW1TXF5s7Tbtu9KjIZEaWl6HL.jpg',
    backdropPath: '/4tdV5AeojEdbvn6VpeQrbuDlmzs.jpg',
    duration: '2h 02m',
    description:
      'A 17-year-old girl named Suzume helps a mysterious young man close otherworldly doors that are unleashing destruction across Japan.',
    isAnimeMovie: true,
    hero: true,
    platforms: ['crunchyroll', 'netflix'],
  },
  {
    tmdbId: 635302,
    imdbId: 'tt11032374',
    title: 'Demon Slayer: Kimetsu no Yaiba – The Movie: Mugen Train',
    originalTitle: '劇場版「鬼滅の刃」無限列車編',
    releaseYear: 2020,
    releaseDate: '2020-10-16',
    rating: 8.3,
    popularity: 88.5,
    originalLanguage: 'ja',
    genres: ['Animation', 'Action', 'Fantasy'],
    posterPath: '/h8Rb9gBr48ODIwYUttZNYeMWeUU.jpg',
    backdropPath: '/qjGrUmKW78MCFG8PTLDBp67S27p.jpg',
    duration: '1h 57m',
    description:
      'Tanjiro and the Demon Slayer Corps join Flame Hashira Kyojuro Rengoku aboard the mysterious Mugen Train to face a deadly demon trap.',
    isAnimeMovie: true,
    hero: true,
    platforms: ['crunchyroll', 'netflix'],
  },
  {
    tmdbId: 810693,
    imdbId: 'tt14331144',
    title: 'Jujutsu Kaisen 0',
    originalTitle: '劇場版 呪術廻戦 0',
    releaseYear: 2021,
    releaseDate: '2021-12-24',
    rating: 8.2,
    popularity: 81.2,
    originalLanguage: 'ja',
    genres: ['Animation', 'Action', 'Fantasy'],
    posterPath: '/23oJaeBh0FDk2mQ2P240PU9Xxfh.jpg',
    backdropPath: '/rcEDPOOOUTLFxLLQJggfLffbofe.jpg',
    duration: '1h 45m',
    description:
      'Yuta Okkotsu enrolls at Tokyo Prefectural Jujutsu High School to master the curse of his childhood friend Rika and confront Suguru Geto.',
    isAnimeMovie: true,
    hero: true,
    platforms: ['crunchyroll'],
  },
  {
    tmdbId: 378064,
    imdbId: 'tt5323662',
    title: 'A Silent Voice',
    originalTitle: '聲の形',
    releaseYear: 2016,
    releaseDate: '2016-09-17',
    rating: 8.4,
    popularity: 76.9,
    originalLanguage: 'ja',
    genres: ['Animation', 'Drama', 'Romance'],
    posterPath: '/tuFaWiqX0TXoWu7DGNcmX3UW7sT.jpg',
    backdropPath: '/5lAMQMWpXMsirvtLLvW7cJgEPkU.jpg',
    duration: '2h 10m',
    description:
      'Shoya Ishida seeks redemption as a high schooler by reuniting with Shoko Nishimiya, a deaf classmate he bullied years ago in elementary school.',
    isAnimeMovie: true,
    hero: true,
    platforms: ['crunchyroll', 'netflix'],
  },
  {
    tmdbId: 568160,
    imdbId: 'tt9426210',
    title: 'Weathering with You',
    originalTitle: '天気の子',
    releaseYear: 2019,
    releaseDate: '2019-07-19',
    rating: 8.0,
    popularity: 69.3,
    originalLanguage: 'ja',
    genres: ['Animation', 'Romance', 'Fantasy', 'Drama'],
    posterPath: '/qgrk7r1fV4IjuoeiGS5HOhXNdLJ.jpg',
    backdropPath: '/jFK8BOPL6ZeWyjMVWX8ajsTTinp.jpg',
    duration: '1h 52m',
    description:
      'Runaway high schooler Hodaka arrives in a rainy Tokyo and befriends Hina, a girl blessed with the supernatural power to clear the sky.',
    isAnimeMovie: true,
    hero: false,
    platforms: ['crunchyroll'],
  },
  {
    tmdbId: 129,
    imdbId: 'tt0245429',
    title: 'Spirited Away',
    originalTitle: '千と千尋の神隠し',
    releaseYear: 2001,
    releaseDate: '2001-07-20',
    rating: 8.5,
    popularity: 95.1,
    originalLanguage: 'ja',
    genres: ['Animation', 'Family', 'Fantasy'],
    posterPath: '/39wmItIWsg5sZMyRUHLkWBcuVCM.jpg',
    backdropPath: '/mSDsSDwaP3E7dEfUPWy4J0djt4O.jpg',
    duration: '2h 05m',
    description:
      'Chihiro wanders into a world ruled by gods and spirits after her parents undergo a mysterious transformation, working at a magical bathhouse to save them.',
    isAnimeMovie: true,
    hero: true,
    platforms: ['crunchyroll', 'netflix'],
  },
  {
    tmdbId: 4935,
    imdbId: 'tt0347149',
    title: "Howl's Moving Castle",
    originalTitle: 'ハウルの動く城',
    releaseYear: 2004,
    releaseDate: '2004-11-20',
    rating: 8.4,
    popularity: 79.4,
    originalLanguage: 'ja',
    genres: ['Animation', 'Fantasy', 'Adventure'],
    posterPath: '/13kOl2v0nD2OLbVSHnHk8GUFEhO.jpg',
    backdropPath: '/nv5wwZou159v5OC61i4ElR7OqyY.jpg',
    duration: '1h 59m',
    description:
      'Cursed with an old woman body by a vengeful witch, young Sophie finds refuge in the walking castle of the charismatic wizard Howl.',
    isAnimeMovie: true,
    hero: false,
    platforms: ['crunchyroll', 'netflix'],
  },
  {
    tmdbId: 508883,
    imdbId: 'tt6587046',
    title: 'The Boy and the Heron',
    originalTitle: '君たちはどう生きるか',
    releaseYear: 2023,
    releaseDate: '2023-07-14',
    rating: 7.6,
    popularity: 72.8,
    originalLanguage: 'ja',
    genres: ['Animation', 'Adventure', 'Fantasy'],
    posterPath: '/4GKye5dR4uJyYbcyTveSue1gATD.jpg',
    backdropPath: '/75nSb1fbWooipwcSU5bUttiOriI.jpg',
    duration: '2h 04m',
    description:
      'During World War II, young Mahito follows a talking grey heron into an enigmatic tower that leads to a wondrous world shared by the living and the dead.',
    isAnimeMovie: true,
    hero: true,
    platforms: ['crunchyroll', 'netflix'],
  },
  {
    tmdbId: 610150,
    imdbId: 'tt14614892',
    title: 'Dragon Ball Super: Super Hero',
    originalTitle: 'ドラゴンボール超 スーパーヒーロー',
    releaseYear: 2022,
    releaseDate: '2022-06-11',
    rating: 7.9,
    popularity: 65.4,
    originalLanguage: 'ja',
    genres: ['Animation', 'Action', 'Sci-Fi'],
    posterPath: '/pi0iZOEHeA3ih4p1IwAG4x2DZNH.jpg',
    backdropPath: '/uR0FopHrAjDlG5q6PZB07a1JOva.jpg',
    duration: '1h 40m',
    description:
      'The Red Ribbon Army resurfaces with newly built Androids Gamma 1 and Gamma 2, pushing Piccolo and Gohan into an epic clash to protect the Earth.',
    isAnimeMovie: true,
    hero: false,
    platforms: ['crunchyroll'],
  },
];

export const TOP_SERVER1_PLATFORM_MOVIES: CuratedPlatformMediaSeed[] = [
  // Crunchyroll Anime Series
  {
    tmdbId: 46260,
    imdbId: 'tt0409591',
    title: 'Naruto',
    originalTitle: 'ナルト',
    releaseYear: 2002,
    releaseDate: '2002-10-03',
    rating: 8.4,
    popularity: 96.5,
    originalLanguage: 'ja',
    genres: ['Animation', 'Action & Adventure', 'Sci-Fi & Fantasy'],
    posterPath: '/xppeysfvDKVx775MFuH8Z9BlpMk.jpg',
    backdropPath: '/mpsYIytXhDXjI9yYC1Fp1S3PxsS.jpg',
    duration: '24m',
    mediaType: 'tv',
    totalSeasons: 4,
    totalEpisodes: 220,
    category: 'Anime',
    description:
      'Naruto Uzumaki, a mischievous adolescent ninja, struggles as he searches for recognition and dreams of becoming the Hokage, the village\'s leader and strongest ninja.',
    hero: true,
    platforms: ['crunchyroll', 'netflix'],
  },
  {
    tmdbId: 31910,
    imdbId: 'tt0988824',
    title: 'Naruto Shippūden',
    originalTitle: 'ナルト 疾風伝',
    releaseYear: 2007,
    releaseDate: '2007-02-15',
    rating: 8.5,
    popularity: 98.2,
    originalLanguage: 'ja',
    genres: ['Animation', 'Action & Adventure', 'Sci-Fi & Fantasy'],
    posterPath: '/kV27j3Nz4d5z8u6mN3EJw9RiLg2.jpg',
    backdropPath: '/z0YhJvomqedHF85bplUJEotkN5l.jpg',
    duration: '24m',
    mediaType: 'tv',
    totalSeasons: 20,
    totalEpisodes: 500,
    category: 'Anime',
    description:
      'After two and a half years of training, Naruto returns to the Hidden Leaf Village to pursue his dream of becoming Hokage while confronting the deadly Akatsuki organization.',
    hero: true,
    platforms: ['crunchyroll', 'netflix'],
  },
  // Netflix
  {
    tmdbId: 781732,
    imdbId: 'tt13751694',
    title: 'Animal',
    originalTitle: 'Animal',
    releaseYear: 2023,
    releaseDate: '2023-12-01',
    rating: 7.2,
    popularity: 85.0,
    originalLanguage: 'hi',
    genres: ['Action', 'Crime', 'Drama'],
    posterPath: '/hr9rjR3J0xBBKmlJ4n3gHId9ccx.jpg',
    backdropPath: '/lprsAHkwMxk2iC6VZxNmV0H7g1t.jpg',
    duration: '3h 24m',
    description:
      'A ferocious son undertakes an all-out underworld war against his family adversaries after an assassination attempt on his distant father.',
    hero: true,
    platforms: ['netflix'],
  },
  {
    tmdbId: 872906,
    imdbId: 'tt15354916',
    title: 'Jawan',
    originalTitle: 'Jawan',
    releaseYear: 2023,
    releaseDate: '2023-09-07',
    rating: 7.5,
    popularity: 88.0,
    originalLanguage: 'hi',
    genres: ['Action', 'Thriller'],
    posterPath: '/jFt1gS4BGHlK8xt76Y81Alp4dbt.jpg',
    backdropPath: '/5LtSjMNw6j3LkG29Oa4O0iY5U8.jpg',
    duration: '2h 49m',
    description:
      'A prison warden orchestrates daring national heists to rectify societal injustices while uncovering the secrets of his past.',
    hero: true,
    platforms: ['netflix'],
  },
  {
    tmdbId: 697843,
    imdbId: 'tt12263384',
    title: 'Extraction 2',
    originalTitle: 'Extraction 2',
    releaseYear: 2023,
    releaseDate: '2023-06-16',
    rating: 7.5,
    popularity: 74.0,
    originalLanguage: 'en',
    genres: ['Action', 'Thriller'],
    posterPath: '/7gKI9hpEMcZUQpNgKrkDzJpbnNS.jpg',
    backdropPath: '/wRxLAw4l17LqiFcPLkobriPTZAw.jpg',
    duration: '2h 02m',
    description:
      'Back from the brink of death, highly skilled mercenary Tyler Rake takes on another dangerous mission: rescuing the battered family of a ruthless Georgian gangster.',
    hero: true,
    platforms: ['netflix'],
  },
  {
    tmdbId: 1225915,
    title: 'Jewel Thief - The Heist Begins',
    originalTitle: 'ज्वेल थीफ़ - The Heist Begins',
    releaseYear: 2025,
    releaseDate: '2025-04-24',
    rating: 6.6,
    popularity: 68.4,
    originalLanguage: 'hi',
    genres: ['Action', 'Thriller'],
    posterPath: '/eujLbO0kf1eqWC8XpHUJdtAVW2J.jpg',
    backdropPath: '/yrG0fOBfRnUSQmQCpWKtY348PKW.jpg',
    duration: '1h 58m',
    description:
      'In this high-octane battle of wits and wills, ingenious con artist Rehan devises a diamond heist while trying to outsmart Rajan, his sadistic adversary.',
    hero: false,
    platforms: ['netflix'],
  },
  {
    tmdbId: 1201012,
    title: 'Dhoom Dhaam',
    originalTitle: 'धूम धाम',
    releaseYear: 2025,
    releaseDate: '2025-02-13',
    rating: 7.0,
    popularity: 64.2,
    originalLanguage: 'hi',
    genres: ['Comedy', 'Action'],
    posterPath: '/2E7me3rPi8HqaeheuD86YlpNX6k.jpg',
    backdropPath: '/l2QSVFR5aLcW1Vl4cGKrQkEp6fY.jpg',
    duration: '1h 48m',
    description:
      'On their wedding night, an oddball couple is thrust into a chaotic chase, dodging goons and cops in a frenzied hunt for the mysterious Charlie.',
    hero: false,
    platforms: ['netflix'],
  },
  {
    tmdbId: 1018228,
    title: 'Chor Nikal Ke Bhaga',
    originalTitle: 'चोर निकल के भागा',
    releaseYear: 2023,
    releaseDate: '2023-03-24',
    rating: 6.9,
    popularity: 61.5,
    originalLanguage: 'hi',
    genres: ['Crime', 'Thriller'],
    posterPath: '/1MIDERaEUMw1rYDM99tGZPY80Ap.jpg',
    backdropPath: '/vBmmJYv5asJpdJZsyPPc4MMpfBe.jpg',
    duration: '1h 50m',
    description:
      'A flight attendant and her boyfriend must steal a cache of diamonds to clear an old debt — but the plan spins into mayhem when the plane gets hijacked.',
    hero: false,
    platforms: ['netflix'],
  },

  // Prime Video
  {
    tmdbId: 587412,
    imdbId: 'tt10698680',
    title: 'K.G.F: Chapter 2',
    originalTitle: 'K.G.F: Chapter 2',
    releaseYear: 2022,
    releaseDate: '2022-04-14',
    rating: 8.2,
    popularity: 79.0,
    originalLanguage: 'kn',
    genres: ['Action', 'Crime', 'Drama'],
    posterPath: '/khNVygolU0TxLIDWff5tQlAhZ23.jpg',
    backdropPath: '/nsV5Mfi9FAV4w8eDsdr7uqVswOk.jpg',
    duration: '2h 48m',
    description:
      'Rocky must battle formidable enemies Adheera and the Indian government to retain his iron grip over the Kolar Gold Fields.',
    hero: true,
    platforms: ['prime'],
  },
  {
    tmdbId: 359410,
    imdbId: 'tt3359350',
    title: 'Road House',
    originalTitle: 'Road House',
    releaseYear: 2024,
    releaseDate: '2024-03-08',
    rating: 7.0,
    popularity: 82.5,
    originalLanguage: 'en',
    genres: ['Action', 'Thriller'],
    posterPath: '/fDEdtS4P0gJsxHDIt8dG8TR5dx1.jpg',
    backdropPath: '/clFFCapyGpE7KD4Jsu5pUbFBZF4.jpg',
    duration: '2h 01m',
    description:
      'An ex-UFC fighter takes a job at a rough-and-tumble roadhouse in the Florida Keys, where paradise hides violent local corruption.',
    hero: false,
    platforms: ['prime'],
  },
  {
    tmdbId: 864692,
    title: 'Pathaan',
    originalTitle: 'पठान',
    releaseYear: 2023,
    releaseDate: '2023-01-25',
    rating: 6.7,
    popularity: 73.4,
    originalLanguage: 'hi',
    genres: ['Action', 'Adventure', 'Thriller'],
    posterPath: '/arf00BkwvXo0CFKbaD9OpqdE4Nu.jpg',
    backdropPath: '/o0nLkPesXPugGw0rB15hDhZd1DX.jpg',
    duration: '2h 26m',
    description:
      'An exiled Indian spy races against time when a mercenary leader unleashes a deadly biological threat.',
    hero: false,
    platforms: ['prime'],
  },
  {
    tmdbId: 1226572,
    title: 'Superboys of Malegaon',
    originalTitle: 'सुपरबॉय्ज़ ऑफ मालेगाँव',
    releaseYear: 2025,
    releaseDate: '2025-02-27',
    rating: 7.6,
    popularity: 59.1,
    originalLanguage: 'hi',
    genres: ['Comedy', 'Drama'],
    posterPath: '/kLMLaZa0Mu4BqPhA2eYbduFjcD0.jpg',
    backdropPath: '/kQ35sVT8EBlsX9yilHi1zP4jd3l.jpg',
    duration: '2h 07m',
    description:
      'Amateur filmmaker Nasir Shaikh rallies his friends in Malegaon to craft inventive low-budget cinema for their town.',
    hero: false,
    platforms: ['prime'],
  },

  // Hotstar / JioHotstar
  {
    tmdbId: 1163258,
    imdbId: 'tt23849204',
    title: '12th Fail',
    originalTitle: '12th Fail',
    releaseYear: 2023,
    releaseDate: '2023-10-27',
    rating: 8.6,
    popularity: 91.0,
    originalLanguage: 'hi',
    genres: ['Drama', 'Biography'],
    posterPath: '/eebUPRI4Z5e1Z7Hev4JZAwMIFkX.jpg',
    backdropPath: '/6RV2o8PBCEyw9ylOWViV1CtULIF.jpg',
    duration: '2h 27m',
    description:
      'Based on the inspiring real story of Manoj Kumar Sharma, who overcomes intense poverty to become an Indian Police Service officer.',
    hero: true,
    platforms: ['hotstar'],
  },
  {
    tmdbId: 533535,
    imdbId: 'tt6263850',
    title: 'Deadpool & Wolverine',
    originalTitle: 'Deadpool & Wolverine',
    releaseYear: 2024,
    releaseDate: '2024-07-26',
    rating: 7.7,
    popularity: 96.0,
    originalLanguage: 'en',
    genres: ['Action', 'Comedy', 'Sci-Fi'],
    posterPath: '/8cdWjvZQUExUUTzyp4t6EDMubfO.jpg',
    backdropPath: '/by8z9Fe8y7p4jo2YlW2SZDnptyT.jpg',
    duration: '2h 08m',
    description:
      'A listless Wade Wilson is pulled into the Time Variance Authority, teaming up with a reluctant Wolverine to save his universe.',
    hero: true,
    platforms: ['hotstar'],
  },
  {
    tmdbId: 801688,
    title: 'Kalki 2898-AD',
    originalTitle: 'కల్కి 2898-ఎ.డి',
    releaseYear: 2024,
    releaseDate: '2024-06-26',
    rating: 7.1,
    popularity: 77.5,
    originalLanguage: 'te',
    genres: ['Action', 'Fantasy', 'Drama'],
    posterPath: '/xRKmgcRUpjDubuWdHWpnXsdytY5.jpg',
    backdropPath: '/seAIZLEq2Il2psjMUREDbSdRmbu.jpg',
    duration: '3h 01m',
    description:
      'In the dystopian city of Kasi in 2898 AD, an immortal warrior Ashwatthama rises to protect an unborn savior from Supreme Yaskin.',
    hero: false,
    platforms: ['hotstar'],
  },
  {
    tmdbId: 770906,
    title: 'Salaar: Part 1 - Ceasefire',
    originalTitle: 'సలార్: పార్ట్‌ 1 – సీజ్‌ఫైర్‌',
    releaseYear: 2023,
    releaseDate: '2023-12-21',
    rating: 7.2,
    popularity: 74.2,
    originalLanguage: 'te',
    genres: ['Action', 'Crime', 'Drama'],
    posterPath: '/wjyUcWRVvXaZQ4iahA3TNvrsDls.jpg',
    backdropPath: '/xtOCTmGemASooRkAxRorYODig1p.jpg',
    duration: '2h 55m',
    description:
      'The fate of the fiercely contested city-state of Khansaar hangs on the unbreakable oath between two estranged friends.',
    hero: false,
    platforms: ['hotstar'],
  },
  {
    tmdbId: 1118224,
    title: 'Maharaja',
    originalTitle: 'மகாராஜா',
    releaseYear: 2024,
    releaseDate: '2024-06-14',
    rating: 7.7,
    popularity: 71.8,
    originalLanguage: 'ta',
    genres: ['Action', 'Thriller', 'Mystery'],
    posterPath: '/s0m4TM1XRAftQStgKpw024RvkJo.jpg',
    backdropPath: '/ot1UteJ1TL3xWuhkLRNzBULw4KJ.jpg',
    duration: '2h 21m',
    description:
      'A mild-mannered barber files an unusual police report for a stolen metal dustbin, setting off a relentless quest for vengeance.',
    hero: false,
    platforms: ['hotstar'],
  },
  {
    tmdbId: 1068452,
    title: 'Hi Nanna',
    originalTitle: 'హాయ్ నాన్న',
    releaseYear: 2023,
    releaseDate: '2023-12-07',
    rating: 7.9,
    popularity: 62.4,
    originalLanguage: 'te',
    genres: ['Drama', 'Family', 'Romance'],
    posterPath: '/hhMLtq9m1aK0dpY9Wcq26XeDH2z.jpg',
    backdropPath: '/2vxKa3gMHc84O1iHRkslqeHSsxE.jpg',
    duration: '2h 35m',
    description:
      'A devoted single father’s quiet life with his young daughter changes forever when a stranger unravels the truth about her mother.',
    hero: false,
    platforms: ['hotstar'],
  },

  // SonyLIV
  {
    tmdbId: 1115239,
    imdbId: 'tt27541604',
    title: 'Por Thozhil',
    originalTitle: 'Por Thozhil',
    releaseYear: 2023,
    releaseDate: '2023-06-09',
    rating: 8.1,
    popularity: 64.0,
    originalLanguage: 'ta',
    genres: ['Crime', 'Mystery', 'Thriller'],
    posterPath: '/lZ2BbjGBDRW5Q5Q9jgEknuiEQ0f.jpg',
    backdropPath: '/tZ3yWC0H3HUtIBkxeqyQhaw9EOz.jpg',
    duration: '2h 27m',
    description:
      'A rookie cop teams up with an experienced detective to hunt down an elusive serial killer targeting young women.',
    hero: false,
    platforms: ['sonyliv'],
  },
  {
    tmdbId: 1239511,
    title: 'Lucky Baskhar',
    originalTitle: 'లక్కీ భాస్కర్‌',
    releaseYear: 2024,
    releaseDate: '2024-10-30',
    rating: 7.6,
    popularity: 66.8,
    originalLanguage: 'te',
    genres: ['Thriller', 'Crime', 'Drama'],
    posterPath: '/a47JQFl9L7VDa79tEvnTOJe0rPa.jpg',
    backdropPath: '/oyHavuzigDvYly1zeEOXhTqxDCE.jpg',
    duration: '2h 30m',
    description:
      'A cash-strapped bank cashier in 1980s Bombay climbs into high-stakes financial schemes that spiral beyond control.',
    hero: false,
    platforms: ['sonyliv'],
  },
  {
    tmdbId: 927342,
    title: 'Amaran',
    originalTitle: 'அமரன்',
    releaseYear: 2024,
    releaseDate: '2024-10-31',
    rating: 7.4,
    popularity: 65.5,
    originalLanguage: 'ta',
    genres: ['Action', 'Drama', 'Adventure'],
    posterPath: '/kcspKUpofalIuPgAndZOMJz0hwg.jpg',
    backdropPath: '/7cNE2qydew1c8fqnlhWjkE3DHc2.jpg',
    duration: '2h 47m',
    description:
      'The true story of Major Mukund Varadarajan’s extraordinary courage during an anti-terror operation in Kashmir.',
    hero: false,
    platforms: ['sonyliv'],
  },

  // Zee5
  {
    tmdbId: 814215,
    imdbId: 'tt14272584',
    title: 'Sam Bahadur',
    originalTitle: 'Sam Bahadur',
    releaseYear: 2023,
    releaseDate: '2023-11-30',
    rating: 7.7,
    popularity: 70.0,
    originalLanguage: 'hi',
    genres: ['War', 'Drama', 'History'],
    posterPath: '/nFYf3g3CObjx9ri3PMWkK1lWFhr.jpg',
    backdropPath: '/kGpaa9ufi6gFJqLdDtl9mTOEIXj.jpg',
    duration: '2h 30m',
    description:
      'The life and military career of Field Marshal Sam Manekshaw, who led India to victory in the 1971 Indo-Pak war.',
    hero: false,
    platforms: ['zee5'],
  },
  {
    tmdbId: 949229,
    title: 'Leo',
    originalTitle: 'லியோ',
    releaseYear: 2023,
    releaseDate: '2023-09-18',
    rating: 6.9,
    popularity: 69.2,
    originalLanguage: 'ta',
    genres: ['Action', 'Crime', 'Thriller'],
    posterPath: '/2XUHC4lp3tDsgfFLFygNZ2x2Um9.jpg',
    backdropPath: '/vBVYYc5PgXCICNlBmS7cCvxOc3H.jpg',
    duration: '2h 44m',
    description:
      'A peaceful café owner in Himachal Pradesh draws the lethal attention of a ruthless drug cartel claiming he is someone else.',
    hero: false,
    platforms: ['zee5'],
  },
  {
    tmdbId: 937020,
    title: 'Jailer',
    originalTitle: 'ஜெயிலர்',
    releaseYear: 2023,
    releaseDate: '2023-08-10',
    rating: 6.8,
    popularity: 67.4,
    originalLanguage: 'ta',
    genres: ['Action', 'Comedy'],
    posterPath: '/pTmMxAHqX4vsIDE6HPPxOR0Q6TN.jpg',
    backdropPath: '/ownDZBS9ecoPbWjW5V5L8jknGF.jpg',
    duration: '2h 48m',
    description:
      'A retired prison warden steps back into a dangerous underworld to rescue his family from an idol-smuggling syndicate.',
    hero: false,
    platforms: ['zee5'],
  },
];

export const TOP_ANIME_MOVIE_HERO_TMDB_IDS = new Set<number>([
  372058, // Your Name.
  916224, // Suzume
  635302, // Demon Slayer Mugen Train
  810693, // Jujutsu Kaisen 0
  378064, // A Silent Voice
  568160, // Weathering with You
  129,    // Spirited Away
  4935,   // Howl's Moving Castle
  508883, // The Boy and the Heron
  610150, // Dragon Ball Super: Super Hero
]);

export function getCuratedSeedsForPlatform(platformId: string): CuratedPlatformMediaSeed[] {
  const pid = String(platformId || '').toLowerCase().trim();
  if (!pid || pid === 'all') return [];

  if (pid === 'crunchyroll' || pid === 'anime') {
    const animeSeries = TOP_SERVER1_PLATFORM_MOVIES.filter((it) =>
      Array.isArray(it.platforms) && it.platforms.includes('crunchyroll')
    );
    return [...animeSeries, ...TOP_SERVER1_ANIME_MOVIES];
  }

  const matches = TOP_SERVER1_PLATFORM_MOVIES.filter((it) =>
    Array.isArray(it.platforms) && it.platforms.includes(pid)
  );

  if (matches.length > 0) return matches;

  // Fallback for related platform IDs (e.g. jiohotstar/jiocinema -> hotstar)
  if (pid.includes('hotstar') || pid.includes('jio')) {
    return TOP_SERVER1_PLATFORM_MOVIES.filter((it) => it.platforms?.includes('hotstar'));
  }

  return [];
}
