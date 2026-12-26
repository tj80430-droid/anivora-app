// ==========================================================
// STANDOUT FEATURED CATALOG (25 TMDB-VERIFIED TITLES)
// Provides instant 0ms high-resolution posters/backdrops from TMDB
// plus lightweight live TMDB API hydration with 24h SWR caching.
// Plays directly through AniVora's existing locked streaming servers.
// ==========================================================

import { Anime } from '../types';
import { TMDB_API_KEY, TMDB_BASE_URL, buildTmdbBannerUrl, buildTmdbPosterUrl } from './tmdbService';
import { isMovieIdBlocked, isTmdbIdBlocked } from './blockedMoviesService';

export interface StandoutFeaturedSeed {
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  title: string;
  originalTitle?: string;
  releaseYear: number;
  rating: number;
  originalLanguage: string;
  genres: string[];
  posterPath: string;
  backdropPath: string;
  duration: string;
  totalSeasons: number;
  totalEpisodes: number;
  category: string;
  description: string;
  rank: number;
  heroOrder?: number;
}

const STANDOUT_CACHE_KEY = 'anivora_standout_featured_tmdb_v3';
const STANDOUT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export const STANDOUT_FEATURED_SEEDS: ReadonlyArray<StandoutFeaturedSeed> = [
  {
    tmdbId: 1291608,
    mediaType: 'movie',
    title: 'Dhurandhar',
    releaseYear: 2025,
    rating: 7.3,
    originalLanguage: 'hi',
    genres: ['Action', 'Crime', 'Thriller'],
    posterPath: '/o16feum0OhGVWqV4Y8IyNiWg79W.jpg',
    backdropPath: '/snYOXem8pUGOffnLbbGq4aB1pg4.jpg',
    duration: '2h 25m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Bollywood Movies',
    description:
      'In the early 2000s, an undercover operative infiltrates Karachi\'s underworld, breaking into its inner circle to dismantle a violent nexus from within.',
    rank: 1,
    heroOrder: 1,
  },
  {
    tmdbId: 83533,
    mediaType: 'movie',
    title: 'Avatar: Fire and Ash',
    releaseYear: 2025,
    rating: 7.6,
    originalLanguage: 'en',
    genres: ['Science Fiction', 'Adventure', 'Fantasy'],
    posterPath: '/bRBeSHfGHwkEpImlhxPmOcUsaeg.jpg',
    backdropPath: '/u8DU5fkLoM5tTRukzPC31oGPxaQ.jpg',
    duration: '2h 04m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'In the wake of the devastating war against the RDA and the loss of their eldest son, Jake Sully and Neytiri face a violent new Na\'vi threat on Pandora.',
    rank: 2,
    heroOrder: 2,
  },
  {
    tmdbId: 1196943,
    mediaType: 'movie',
    title: 'Chhaava',
    releaseYear: 2025,
    rating: 6.9,
    originalLanguage: 'hi',
    genres: ['History', 'Action', 'Drama'],
    posterPath: '/ubRsrzb6NRW8YhVTJ6jG1kpNvCi.jpg',
    backdropPath: '/s37s21YPqS7txyB0x0TRel24vgi.jpg',
    duration: '2h 25m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Bollywood Movies',
    description:
      'Shivaji\'s death sparks the Maratha-Mughal conflict. His son Sambhaji leads fierce resistance against Aurangzeb\'s forces.',
    rank: 3,
    heroOrder: 4,
  },
  {
    tmdbId: 857598,
    mediaType: 'movie',
    title: 'Pushpa 2 - The Rule',
    releaseYear: 2024,
    rating: 6.2,
    originalLanguage: 'te',
    genres: ['Drama', 'Action'],
    posterPath: '/1T21FblunT0y8fz7YaW8JMYgUKm.jpg',
    backdropPath: '/7jGItf7idJsBm9QTNoTNTU3KiGe.jpg',
    duration: '2h 25m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'South',
    description:
      'As his smuggling empire grows, a brazen Pushpa longs for power and respect on his vengeful journey while facing old rivals and new.',
    rank: 4,
    heroOrder: 5,
  },
  {
    tmdbId: 617126,
    mediaType: 'movie',
    title: 'The Fantastic 4: First Steps',
    releaseYear: 2025,
    rating: 6.9,
    originalLanguage: 'en',
    genres: ['Science Fiction', 'Adventure', 'Action'],
    posterPath: '/nf5qaSEvyYSNeFH0YhSs5EsBLX9.jpg',
    backdropPath: '/s94NjfKkcSczZ1FembwmQZwsuwY.jpg',
    duration: '2h 04m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'Against a 1960s-inspired retro-futuristic backdrop, Marvel\'s First Family defends Earth from Galactus and the enigmatic Silver Surfer.',
    rank: 5,
    heroOrder: 6,
  },
  {
    tmdbId: 986056,
    mediaType: 'movie',
    title: 'Thunderbolts',
    originalTitle: 'Thunderbolts*',
    releaseYear: 2025,
    rating: 7.3,
    originalLanguage: 'en',
    genres: ['Action', 'Science Fiction', 'Adventure'],
    posterPath: '/hqcexYHbiTBfDIdDWxrxPtVndBX.jpg',
    backdropPath: '/rthMuZfFv4fqEU4JVbgSW9wQ8rs.jpg',
    duration: '2h 7m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'After finding themselves ensnared in a death trap, seven disillusioned castoffs must embark on a dangerous mission that forces them to confront the darkest corners of their pasts.',
    rank: 6,
    heroOrder: 7,
  },
  {
    tmdbId: 1061474,
    mediaType: 'movie',
    title: 'Superman',
    releaseYear: 2025,
    rating: 7.3,
    originalLanguage: 'en',
    genres: ['Science Fiction', 'Adventure', 'Action'],
    posterPath: '/ombsmhYUqR4qqOLOxAyr5V8hbyv.jpg',
    backdropPath: '/yRBc6WY3r1Fz5Cjd6DhSvzqunED.jpg',
    duration: '2h 10m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'Superman, a journalist in Metropolis, embarks on a journey to reconcile his Kryptonian heritage with his human upbringing as Clark Kent.',
    rank: 7,
    heroOrder: 9,
  },
  {
    tmdbId: 533535,
    mediaType: 'movie',
    title: 'Deadpool & Wolverine',
    releaseYear: 2024,
    rating: 7.6,
    originalLanguage: 'en',
    genres: ['Action', 'Comedy', 'Science Fiction'],
    posterPath: '/8cdWjvZQUExUUTzyp4t6EDMubfO.jpg',
    backdropPath: '/by8z9Fe8y7p4jo2YlW2SZDnptyT.jpg',
    duration: '2h 8m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'When his homeworld faces an existential threat, a listless Wade Wilson reluctantly suits up again alongside a reluctant Wolverine.',
    rank: 8,
    heroOrder: 10,
  },
  {
    tmdbId: 575265,
    mediaType: 'movie',
    title: 'Mission: Impossible - The Final Reckoning',
    releaseYear: 2025,
    rating: 7.2,
    originalLanguage: 'en',
    genres: ['Action', 'Thriller', 'Adventure'],
    posterPath: '/iKPsC9EFUafRP9SrUznI61getVP.jpg',
    backdropPath: '/538U9snNc2fpnOmYXAPUh3zn31H.jpg',
    duration: '2h 49m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'Ethan Hunt and team continue their search for the rogue AI known as the Entity as global adversaries close in.',
    rank: 9,
    heroOrder: 9,
  },
  {
    tmdbId: 911430,
    mediaType: 'movie',
    title: 'F1',
    releaseYear: 2025,
    rating: 7.8,
    originalLanguage: 'en',
    genres: ['Action', 'Drama'],
    posterPath: '/9PXZIUsSDh4alB80jheWX4fhZmy.jpg',
    backdropPath: '/lkDYN0whyE82mcM20rwtwjbniKF.jpg',
    duration: '2h 35m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'Racing legend Sonny Hayes returns to Formula 1 to lead a struggling team and mentor a rising rookie in pursuit of one final shot at glory.',
    rank: 10,
    heroOrder: 10,
  },
  {
    tmdbId: 1234821,
    mediaType: 'movie',
    title: 'Jurassic World Rebirth',
    releaseYear: 2025,
    rating: 6.2,
    originalLanguage: 'en',
    genres: ['Science Fiction', 'Adventure', 'Action'],
    posterPath: '/1RICxzeoNCAO5NpcRMIgg1XT6fm.jpg',
    backdropPath: '/zNriRTr0kWwyaXPzdg1EIxf0BWk.jpg',
    duration: '2h 14m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'Covert operations expert Zora Bennett leads a high-stakes expedition to recover genetic material from Earth\'s most massive dinosaurs.',
    rank: 11,
    heroOrder: 11,
  },
  {
    tmdbId: 1241634,
    mediaType: 'movie',
    title: 'Saiyaara',
    releaseYear: 2025,
    rating: 6.4,
    originalLanguage: 'hi',
    genres: ['Romance', 'Drama', 'Music'],
    posterPath: '/hQBIsi3ZfBYEayMc3GhcEmJVkss.jpg',
    backdropPath: '/mguy0nefEUY7NKruffpLO3Stj3d.jpg',
    duration: '2h 25m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Bollywood Movies',
    description:
      'Two artistic souls find harmony through music despite their contrasting worlds as deepening feelings challenge their bond.',
    rank: 12,
    heroOrder: 12,
  },
  {
    tmdbId: 1726,
    mediaType: 'movie',
    title: 'Iron Man',
    releaseYear: 2008,
    rating: 7.7,
    originalLanguage: 'en',
    genres: ['Action', 'Science Fiction', 'Adventure'],
    posterPath: '/78lPtwv72eTNqFW9COBYI0dWDJa.jpg',
    backdropPath: '/cKvDv2LpwVEqbdXWoQl4XgGN6le.jpg',
    duration: '2h 6m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'After being held captive in an Afghan cave, billionaire engineer Tony Stark creates a unique weaponized suit of armor to fight evil.',
    rank: 13,
  },
  {
    tmdbId: 566525,
    mediaType: 'movie',
    title: 'Shang-Chi and the Legend of the Ten Rings',
    releaseYear: 2021,
    rating: 7.5,
    originalLanguage: 'en',
    genres: ['Action', 'Adventure', 'Fantasy'],
    posterPath: '/9f2Q0U3IOsLgrI2HkvldwSABZy5.jpg',
    backdropPath: '/zxWAv1A34kdYslBi4ekMDtgIGUt.jpg',
    duration: '2h 12m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'Shang-Chi must confront the past he thought he left behind when he is drawn into the web of the mysterious Ten Rings organization.',
    rank: 14,
  },
  {
    tmdbId: 299534,
    mediaType: 'movie',
    title: 'Avengers: Endgame',
    releaseYear: 2019,
    rating: 8.2,
    originalLanguage: 'en',
    genres: ['Adventure', 'Science Fiction', 'Action'],
    posterPath: '/jtDv3lCnST0fZRvdYFwR5CVwK2x.jpg',
    backdropPath: '/7RyHsO4yDXtBv1zUU3mTpHeQ0d5.jpg',
    duration: '3h 1m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'After the devastating events of Avengers: Infinity War, the universe is in ruins. With the help of remaining allies, the Avengers assemble once more to restore balance.',
    rank: 15,
  },
  {
    tmdbId: 299536,
    mediaType: 'movie',
    title: 'Avengers: Infinity War',
    releaseYear: 2018,
    rating: 8.2,
    originalLanguage: 'en',
    genres: ['Adventure', 'Action', 'Science Fiction'],
    posterPath: '/7WsyChQLEftFiDOVTGkv3hFpyyt.jpg',
    backdropPath: '/mDfJG3LC3Dqb67AZ52x3Z0jU0uB.jpg',
    duration: '2h 29m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'As the Avengers and their allies continue to protect the world from threats too large for any one hero to handle, a new danger emerges from the cosmic shadows: Thanos.',
    rank: 16,
  },
  {
    tmdbId: 453395,
    mediaType: 'movie',
    title: 'Doctor Strange in the Multiverse of Madness',
    releaseYear: 2022,
    rating: 7.2,
    originalLanguage: 'en',
    genres: ['Fantasy', 'Action', 'Adventure'],
    posterPath: '/ddJcSKbcp4rKZTmuyWaMhuwcfMz.jpg',
    backdropPath: '/AdyJH8kDm8xT8IKTlgpEC15ny4u.jpg',
    duration: '2h 6m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'Doctor Strange traverses the mind-bending alternate realities of the Multiverse to confront a mysterious new adversary.',
    rank: 17,
  },
  {
    tmdbId: 124905,
    mediaType: 'movie',
    title: 'Godzilla',
    releaseYear: 2014,
    rating: 6.4,
    originalLanguage: 'en',
    genres: ['Action', 'Drama', 'Science Fiction'],
    posterPath: '/tphkjmQq8WebuVwNXelmjLUXuPJ.jpg',
    backdropPath: '/6CLNOzMXO9bvapDD8gsdwkJU4wN.jpg',
    duration: '2h 3m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'Ford Brody, a Navy bomb expert, is swept up in an escalating global crisis when ancient apex predators awaken and collide.',
    rank: 18,
  },
  {
    tmdbId: 414906,
    mediaType: 'movie',
    title: 'The Batman',
    releaseYear: 2022,
    rating: 7.7,
    originalLanguage: 'en',
    genres: ['Crime', 'Mystery', 'Thriller'],
    posterPath: '/74xTEgt7R36Fpooo50r9T25onhq.jpg',
    backdropPath: '/rvtdN5XkWAfGX6xDuPL6yYS2seK.jpg',
    duration: '2h 57m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'In his second year of fighting crime, Batman uncovers corruption in Gotham City while facing a serial killer known as the Riddler.',
    rank: 19,
  },
  {
    tmdbId: 396535,
    mediaType: 'movie',
    title: 'Train to Busan',
    releaseYear: 2016,
    rating: 7.7,
    originalLanguage: 'ko',
    genres: ['Action', 'Horror', 'Thriller'],
    posterPath: '/vNVFt6dtcqnI7hqa6LFBUibuFiw.jpg',
    backdropPath: '/brnfCYyz8EMbBrHgmh8sCwBi5i1.jpg',
    duration: '1h 58m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Korean Movies',
    description:
      'As a zombie outbreak sweeps the country, a dad and his daughter take a harrowing train journey to Busan in a desperate fight to survive.',
    rank: 20,
  },
  {
    tmdbId: 872585,
    mediaType: 'movie',
    title: 'Oppenheimer',
    releaseYear: 2023,
    rating: 8.0,
    originalLanguage: 'en',
    genres: ['Drama', 'History', 'War'],
    posterPath: '/8Gxv8gSFCU0XGDykEGv7zR1n2ua.jpg',
    backdropPath: '/neeNHeXjMF5fXoCJRsOmkNGC7q.jpg',
    duration: '3h 1m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'The story of J. Robert Oppenheimer’s role in the development of the atomic bomb during World War II.',
    rank: 21,
  },
  {
    tmdbId: 238,
    mediaType: 'movie',
    title: 'The Godfather',
    releaseYear: 1972,
    rating: 8.7,
    originalLanguage: 'en',
    genres: ['Drama', 'Crime'],
    posterPath: '/3bhkrj58Vtu7enYsRolD1fZdja1.jpg',
    backdropPath: '/tSPT36ZKlP2WVHJLM4cQPLSzv3b.jpg',
    duration: '2h 55m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'Spanning the years 1945 to 1955, a chronicle of the fictional Italian-American Corleone crime family and the transformation of Michael Corleone.',
    rank: 22,
  },
  {
    tmdbId: 597,
    mediaType: 'movie',
    title: 'Titanic',
    releaseYear: 1997,
    rating: 7.9,
    originalLanguage: 'en',
    genres: ['Drama', 'Romance'],
    posterPath: '/9xjZS2rlVxm8SFx8kPC3aIGCOYQ.jpg',
    backdropPath: '/sCzcYW9h55WcesOqA12cgEr9Exw.jpg',
    duration: '3h 14m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      '101-year-old Rose DeWitt Bukater tells the story of her life aboard the Titanic, recalling her unforgettable romance with Jack Dawson.',
    rank: 23,
  },
  {
    tmdbId: 62688,
    mediaType: 'tv',
    title: 'Supergirl',
    releaseYear: 2015,
    rating: 7.3,
    originalLanguage: 'en',
    genres: ['Drama', 'Sci-Fi & Fantasy', 'Action & Adventure'],
    posterPath: '/90mSQajf4STPROA6H7Hh8OvyWdK.jpg',
    backdropPath: '/mmprryb2r0X8u9JkZCnaJIzyYX4.jpg',
    duration: '42m',
    totalSeasons: 6,
    totalEpisodes: 126,
    category: 'Web Series',
    description:
      'Twenty-four-year-old Kara Zor-El, who was taken in by the Danvers family when she was 13 after being sent away from Krypton, embraces her superhuman abilities to become National City’s protector.',
    rank: 15,
  },
  {
    tmdbId: 1399,
    mediaType: 'tv',
    title: 'Game of Thrones',
    releaseYear: 2011,
    rating: 8.5,
    originalLanguage: 'en',
    genres: ['Sci-Fi & Fantasy', 'Drama', 'Action & Adventure'],
    posterPath: '/1XS1oqL89opfnbLl8WnZY1O1uJx.jpg',
    backdropPath: '/zZqpAXxVSBtxV9qPBcscfXBcL2w.jpg',
    duration: '55m',
    totalSeasons: 8,
    totalEpisodes: 73,
    category: 'Web Series',
    description:
      'Seven noble families fight for control of the mythical land of Westeros as an ancient enemy returns after being dormant for millennia.',
    rank: 16,
    heroOrder: 11,
  },
  {
    tmdbId: 84958,
    mediaType: 'tv',
    title: 'Loki',
    releaseYear: 2021,
    rating: 8.2,
    originalLanguage: 'en',
    genres: ['Drama', 'Sci-Fi & Fantasy'],
    posterPath: '/kEl2t3OhXc3Zb9FBh1AuYzRTgZp.jpg',
    backdropPath: '/q3jHCb4dMfYF6ojikKuHd6LscxC.jpg',
    duration: '50m',
    totalSeasons: 2,
    totalEpisodes: 12,
    category: 'Web Series',
    description:
      'After stealing the Tesseract during the events of Avengers: Endgame, an alternate version of Loki is brought to the mysterious Time Variance Authority.',
    rank: 17,
    heroOrder: 12,
  },
  {
    tmdbId: 37680,
    mediaType: 'tv',
    title: 'Suits',
    releaseYear: 2011,
    rating: 8.2,
    originalLanguage: 'en',
    genres: ['Drama'],
    posterPath: '/vQiryp6LioFxQThywxbC6TuoDjy.jpg',
    backdropPath: '/cwKuMNndfjSl8iQIcAISL0C1tDZ.jpg',
    duration: '42m',
    totalSeasons: 9,
    totalEpisodes: 134,
    category: 'Web Series',
    description:
      'While running from a drug deal gone bad, Mike Ross, a brilliant young college-dropout, slips into a job interview with one of New York City’s best legal closers, Harvey Specter.',
    rank: 18,
  },
  {
    tmdbId: 671,
    mediaType: 'movie',
    title: "Harry Potter and the Sorcerer's Stone",
    releaseYear: 2001,
    rating: 7.9,
    originalLanguage: 'en',
    genres: ['Adventure', 'Fantasy'],
    posterPath: '/wuMc08IPKEatf9rnMNXvIDxqP4W.jpg',
    backdropPath: '/lvOLivVeX3DVVcwfVkxKf0R22D8.jpg',
    duration: '2h 32m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'Harry Potter has lived under the stairs at his aunt and uncle’s house his whole life. On his 11th birthday, he discovers he is a wizard and begins his magical journey at Hogwarts.',
    rank: 19,
    heroOrder: 17,
  },
  {
    tmdbId: 138843,
    mediaType: 'movie',
    title: 'The Conjuring',
    releaseYear: 2013,
    rating: 7.5,
    originalLanguage: 'en',
    genres: ['Horror', 'Thriller'],
    posterPath: '/wVYREutTvI2tmxr6ujrHT704wGF.jpg',
    backdropPath: '/ecKQlAEG95k62SMGhvX83oEqANK.jpg',
    duration: '1h 52m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'Paranormal investigators Ed and Lorraine Warren work to help a family terrorized by a dark presence in their farmhouse.',
    rank: 20,
  },
  {
    tmdbId: 1197137,
    mediaType: 'movie',
    title: 'Black Phone 2',
    releaseYear: 2025,
    rating: 6.6,
    originalLanguage: 'en',
    genres: ['Horror', 'Thriller'],
    posterPath: '/vBOpqxW0SDhACwEO2LZT29DuNG2.jpg',
    backdropPath: '/6zKjoOOb3OZnZuiHtQZn4Kd69Gq.jpg',
    duration: '1h 54m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'Four years after escaping The Grabber, Finney struggles with life after captivity as his sister Gwen begins receiving chilling visions and calls from the black phone.',
    rank: 21,
    heroOrder: 18,
  },
  {
    tmdbId: 713704,
    mediaType: 'movie',
    title: 'Evil Dead Rise',
    releaseYear: 2023,
    rating: 6.9,
    originalLanguage: 'en',
    genres: ['Horror', 'Thriller'],
    posterPath: '/5ik4ATKmNtmJU6AYD0bLm56BCVM.jpg',
    backdropPath: '/7bWxAsNPv9CXHOhZbJVlj2KxgfP.jpg',
    duration: '1h 36m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'A reunion between two estranged sisters is cut short by the rise of flesh-possessing demons, thrusting them into a primal battle for survival.',
    rank: 22,
  },
  {
    tmdbId: 1124620,
    mediaType: 'movie',
    title: 'The Monkey',
    releaseYear: 2025,
    rating: 6.0,
    originalLanguage: 'en',
    genres: ['Horror', 'Comedy'],
    posterPath: '/aGDekyIb0yfmnuLZciCozRPk2TE.jpg',
    backdropPath: '/cjZ7No0DX2L3ielLSoUOMYPw7C.jpg',
    duration: '1h 37m',
    totalSeasons: 1,
    totalEpisodes: 1,
    category: 'Hollywood Movies',
    description:
      'When twin brothers find a mysterious wind-up monkey, a series of outrageous deaths tear their family apart. Years later, the monkey begins a new killing spree.',
    rank: 23,
  },
  {
    tmdbId: 1668,
    mediaType: 'tv',
    title: 'Friends',
    releaseYear: 1994,
    rating: 8.4,
    originalLanguage: 'en',
    genres: ['Comedy'],
    posterPath: '/2koX1xLkpTQM4IZebYvKysFW1Nh.jpg',
    backdropPath: '/l0qVZIpXtIo7km9u5Yqh0nKPOr5.jpg',
    duration: '22m',
    totalSeasons: 10,
    totalEpisodes: 228,
    category: 'Web Series',
    description:
      'Six young people from New York City navigate life, love, careers, and unforgettable moments together over coffee at Central Perk.',
    rank: 24,
  },
  {
    tmdbId: 240667,
    mediaType: 'tv',
    title: 'One Day',
    releaseYear: 2024,
    rating: 7.7,
    originalLanguage: 'en',
    genres: ['Drama', 'Romance'],
    posterPath: '/smBWt8rHCCavV88C5gQVjh0NUFa.jpg',
    backdropPath: '/4zP0CfrUBQFWMlWoB4p8aS4D4IA.jpg',
    duration: '30m',
    totalSeasons: 1,
    totalEpisodes: 14,
    category: 'Web Series',
    description:
      'After spending graduation night together, Emma and Dexter go their separate ways—but their lives remain intertwined on the same date every year.',
    rank: 25,
  },
  {
    tmdbId: 46260,
    mediaType: 'tv',
    title: 'Naruto',
    originalTitle: 'ナルト',
    releaseYear: 2002,
    rating: 8.4,
    originalLanguage: 'ja',
    genres: ['Animation', 'Action & Adventure', 'Sci-Fi & Fantasy'],
    posterPath: '/xppeysfvDKVx775MFuH8Z9BlpMk.jpg',
    backdropPath: '/mpsYIytXhDXjI9yYC1Fp1S3PxsS.jpg',
    duration: '24m',
    totalSeasons: 4,
    totalEpisodes: 220,
    category: 'Anime',
    description:
      'Naruto Uzumaki, a mischievous adolescent ninja, struggles as he searches for recognition and dreams of becoming the Hokage, the village\'s leader and strongest ninja.',
    rank: 26,
    heroOrder: 3,
  },
  {
    tmdbId: 31910,
    mediaType: 'tv',
    title: 'Naruto Shippūden',
    originalTitle: 'ナルト 疾風伝',
    releaseYear: 2007,
    rating: 8.5,
    originalLanguage: 'ja',
    genres: ['Animation', 'Action & Adventure', 'Sci-Fi & Fantasy'],
    posterPath: '/kV27j3Nz4d5z8u6mN3EJw9RiLg2.jpg',
    backdropPath: '/z0YhJvomqedHF85bplUJEotkN5l.jpg',
    duration: '24m',
    totalSeasons: 20,
    totalEpisodes: 500,
    category: 'Anime',
    description:
      'After two and a half years of training, Naruto returns to the Hidden Leaf Village to pursue his dream of becoming Hokage while confronting the deadly Akatsuki organization.',
    rank: 27,
    heroOrder: 8,
  },
];

export const STANDOUT_FEATURED_TMDB_IDS: ReadonlySet<number> = new Set(
  STANDOUT_FEATURED_SEEDS.map((s) => s.tmdbId)
);

export const STANDOUT_HERO_ORDER_MAP: ReadonlyMap<number, number> = new Map(
  STANDOUT_FEATURED_SEEDS.filter((s) => typeof s.heroOrder === 'number').map((s) => [
    s.tmdbId,
    s.heroOrder as number,
  ])
);

export function isStandoutFeaturedTmdbId(tmdbId: unknown): boolean {
  const num = Number(tmdbId);
  return Number.isInteger(num) && num > 0 && STANDOUT_FEATURED_TMDB_IDS.has(num);
}

function seedToAnime(seed: StandoutFeaturedSeed): Anime {
  const isTv = seed.mediaType === 'tv';
  const posterUrl = buildTmdbPosterUrl(seed.posterPath, 'w500');
  const bannerUrl = buildTmdbBannerUrl(seed.backdropPath);
  const item: Anime & Record<string, unknown> = {
    id: isTv ? `tmdb-tv-${seed.tmdbId}` : `tmdb-movie-${seed.tmdbId}`,
    tmdbId: seed.tmdbId,
    title: seed.title,
    originalTitle: seed.originalTitle || seed.title,
    description: seed.description,
    posterUrl,
    bannerUrl: bannerUrl || posterUrl,
    poster_path: seed.posterPath,
    backdrop_path: seed.backdropPath,
    rating: seed.rating,
    releaseYear: seed.releaseYear,
    genres: [...seed.genres],
    category: seed.category,
    originalLanguage: seed.originalLanguage,
    totalSeasons: seed.totalSeasons,
    totalEpisodes: seed.totalEpisodes,
    type: isTv ? 'TV Series' : 'Movie',
    duration: seed.duration,
    videoUrl: '',
    isFeatured: true,
    isTrending: true,
    isPopular: true,
    published: true,
    isTmdbAutoCatalog: true,
    isPreCleanedSeed: true,
    isStandoutFeaturedTitle: true,
    standoutFeaturedRank: seed.rank,
  };
  return item;
}

const DEFAULT_STANDOUT_ANIME_LIST: Anime[] = STANDOUT_FEATURED_SEEDS.map(seedToAnime);

let memoryHydratedCatalog: Anime[] | null = null;
let inFlightHydration: Promise<Anime[]> | null = null;

function readCachedStandoutCatalog(): { items: Anime[]; fresh: boolean } | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STANDOUT_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; items?: Anime[] };
    if (!parsed || !Array.isArray(parsed.items) || parsed.items.length < STANDOUT_FEATURED_SEEDS.length) {
      return null;
    }
    const fresh = Date.now() - (Number(parsed.savedAt) || 0) < STANDOUT_CACHE_TTL_MS;
    return { items: parsed.items, fresh };
  } catch {
    return null;
  }
}

function writeCachedStandoutCatalog(items: Anime[]): void {
  if (typeof window === 'undefined' || items.length === 0) return;
  try {
    localStorage.setItem(
      STANDOUT_CACHE_KEY,
      JSON.stringify({
        savedAt: Date.now(),
        items,
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

function filterAllowedStandout(items: Anime[]): Anime[] {
  return items.filter((item) => !isTmdbIdBlocked(item.tmdbId) && !isMovieIdBlocked(item.id));
}

/**
 * Returns all 25 standout featured titles immediately at 0ms (using cached live TMDB hydration
 * when present, or the verified TMDB seed list otherwise) with zero blocking or layout shift.
 */
export function getImmediateStandoutFeaturedCatalog(): Anime[] {
  if (memoryHydratedCatalog && memoryHydratedCatalog.length > 0) {
    return filterAllowedStandout(memoryHydratedCatalog);
  }
  const cached = readCachedStandoutCatalog();
  if (cached && cached.items.length > 0) {
    memoryHydratedCatalog = cached.items;
    return filterAllowedStandout(cached.items);
  }
  return filterAllowedStandout(DEFAULT_STANDOUT_ANIME_LIST);
}

function formatRuntimeMinutes(minutes?: number | null, fallback?: string): string {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return fallback || '2h 0m';
  if (m < 60) return `${Math.round(m)}m`;
  const hrs = Math.floor(m / 60);
  const rem = Math.round(m % 60);
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
}

/**
 * Live-hydrates posters, backdrops, ratings, runtimes, seasons/episodes, and overviews
 * directly from TMDB API (3a9faa0be96dc0e751bac7f6be5c4732) with 24h localStorage SWR caching.
 */
export async function fetchStandoutFeaturedFromTmdb(forceRefresh = false): Promise<Anime[]> {
  if (!forceRefresh) {
    const cached = readCachedStandoutCatalog();
    if (cached && cached.fresh && cached.items.length >= STANDOUT_FEATURED_SEEDS.length) {
      memoryHydratedCatalog = cached.items;
      return filterAllowedStandout(cached.items);
    }
  }

  if (inFlightHydration) return inFlightHydration;

  inFlightHydration = (async () => {
    const results: Anime[] = DEFAULT_STANDOUT_ANIME_LIST.map((item) => ({ ...item }));
    const BATCH_SIZE = 5;

    for (let i = 0; i < STANDOUT_FEATURED_SEEDS.length; i += BATCH_SIZE) {
      const batch = STANDOUT_FEATURED_SEEDS.slice(i, i + BATCH_SIZE);
      await Promise.all(
        batch.map(async (seed, offset) => {
          const idx = i + offset;
          const endpoint =
            seed.mediaType === 'tv'
              ? `${TMDB_BASE_URL}/tv/${seed.tmdbId}?api_key=${TMDB_API_KEY}&language=en-US`
              : `${TMDB_BASE_URL}/movie/${seed.tmdbId}?api_key=${TMDB_API_KEY}&language=en-US`;
          const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = controller ? window.setTimeout(() => controller.abort(), 5500) : null;
          try {
            const res = await fetch(endpoint, {
              signal: controller?.signal,
              headers: { Accept: 'application/json' },
            });
            if (!res.ok) return;
            const data = (await res.json()) as Record<string, any>;
            if (!data || Number(data.id) !== seed.tmdbId) return;

            const posterPath = typeof data.poster_path === 'string' && data.poster_path ? data.poster_path : seed.posterPath;
            const backdropPath = typeof data.backdrop_path === 'string' && data.backdrop_path ? data.backdrop_path : seed.backdropPath;
            const posterUrl = buildTmdbPosterUrl(posterPath, 'w500') || results[idx].posterUrl;
            const bannerUrl = buildTmdbBannerUrl(backdropPath) || results[idx].bannerUrl;
            const voteAvg = Number(data.vote_average);
            const rating = Number.isFinite(voteAvg) && voteAvg > 0 ? Number(voteAvg.toFixed(1)) : seed.rating;
            const genres =
              Array.isArray(data.genres) && data.genres.length > 0
                ? data.genres.map((g: any) => String(g?.name || '').trim()).filter(Boolean)
                : seed.genres;
            const overview =
              typeof data.overview === 'string' && data.overview.trim().length > 20
                ? data.overview.trim()
                : seed.description;

            const isTv = seed.mediaType === 'tv';
            const totalSeasons = isTv
              ? Math.max(1, Number(data.number_of_seasons) || seed.totalSeasons)
              : 1;
            const totalEpisodes = isTv
              ? Math.max(1, Number(data.number_of_episodes) || seed.totalEpisodes)
              : 1;
            const duration = isTv
              ? formatRuntimeMinutes(
                  Array.isArray(data.episode_run_time) ? data.episode_run_time[0] : null,
                  seed.duration
                )
              : formatRuntimeMinutes(data.runtime, seed.duration);

            results[idx] = {
              ...results[idx],
              posterUrl,
              bannerUrl: bannerUrl || posterUrl,
              poster_path: posterPath,
              backdrop_path: backdropPath,
              rating,
              genres,
              description: overview,
              totalSeasons,
              totalEpisodes,
              duration,
              originalLanguage:
                typeof data.original_language === 'string' && data.original_language
                  ? data.original_language
                  : seed.originalLanguage,
            } as Anime;
          } catch {
            // Keep verified seed entry untouched on timeout/offline
          } finally {
            if (timer !== null) {
              window.clearTimeout(timer);
            }
          }
        })
      );
    }

    memoryHydratedCatalog = results;
    writeCachedStandoutCatalog(results);
    return filterAllowedStandout(results);
  })().finally(() => {
    inFlightHydration = null;
  });

  return inFlightHydration;
}
