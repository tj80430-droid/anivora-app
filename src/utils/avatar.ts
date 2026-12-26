import { useEffect, useState } from 'react';
import { Preferences } from '@capacitor/preferences';
import { PERMANENT_ANIVORA_LOGO_PATH } from '../components/AniVoraEmblem';

export interface CuratedAnimeAvatar {
  id: string;
  name: string;
  series: string;
  url: string;
}

export interface CharacterCardTheme {
  accentHex: string;
  accentSoftRgba: string;
  surfaceGradient: string;
  ambientGlowGradient: string;
  borderRgba: string;
  ringColor: string;
  shadowRgba: string;
}

export interface CharacterAvatarOption {
  id: string;
  label: string;
  fullName: string;
  series: string;
  malAnimeId?: number;
  searchKeywords?: string[];
  accentGradient: string;
  monogram: string;
  fallbackUrl: string;
  backupUrl?: string;
  cardTheme: CharacterCardTheme;
}

export interface SavedAccountAvatarProfile {
  avatarId?: string;
  avatar?: string;
  avatarUrl?: string;
  username?: string;
  profilePickerCompleted?: boolean;
  updatedAt: number;
}

const JIKAN_BASE = 'https://api.jikan.moe/v4';
const JIKAN_CHAR_AVATAR_CACHE_KEY = 'anivora_jikan_char_avatars_v1';
const JIKAN_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const ACCOUNT_AVATAR_PROFILES_KEY = 'anivora_account_profiles_v1';
const PENDING_LOGIN_AVATAR_SESSION_KEY = 'anivora_pending_login_avatar_v1';
const PENDING_LOGIN_AVATAR_TTL_MS = 2 * 60 * 1000;

export const ANIME_AVATAR_LIST: CuratedAnimeAvatar[] = [
  {
    id: 'goku',
    name: 'Son Goku',
    series: 'Dragon Ball Super',
    url: 'https://image.tmdb.org/t/p/w300/v3JuB15WybKmxDeT1hWdK3j6eSJ.jpg',
  },
  {
    id: 'tanjiro',
    name: 'Tanjiro Kamado',
    series: 'Demon Slayer',
    url: 'https://image.tmdb.org/t/p/w300/fWVSwgjpT2D78VUh6X8UBd2rorW.jpg',
  },
  {
    id: 'gojo',
    name: 'Satoru Gojo',
    series: 'Jujutsu Kaisen',
    url: 'https://image.tmdb.org/t/p/w300/geCRueV3ElhRTr0xtJuEWJt6dJ1.jpg',
  },
  {
    id: 'eren',
    name: 'Eren Yeager',
    series: 'Attack on Titan',
    url: 'https://image.tmdb.org/t/p/w300/hTP1DtLGFamjfu8WqjnuQdP1n4i.jpg',
  },
  {
    id: 'naruto',
    name: 'Naruto Uzumaki',
    series: 'Naruto Shippuden',
    url: 'https://image.tmdb.org/t/p/w300/6qQzMJG27XOJsyAEEIisoJB45j2.jpg',
  },
  {
    id: 'luffy',
    name: 'Monkey D. Luffy',
    series: 'One Piece',
    url: 'https://image.tmdb.org/t/p/w300/39wmItIWsg5sZMyRUHLkWBcuVCM.jpg',
  },
  {
    id: 'ryuk',
    name: 'Light & Ryuk',
    series: 'Death Note',
    url: 'https://image.tmdb.org/t/p/w300/vfJFJPepRKapMd5G2ro7klIRysq.jpg',
  },
  {
    id: 'edward',
    name: 'Edward Elric',
    series: 'Fullmetal Alchemist',
    url: 'https://image.tmdb.org/t/p/w300/kV27j3Nz4d5z8u6mN3EJw9RiLg2.jpg',
  },
  {
    id: 'deku',
    name: 'Izuku Midoriya',
    series: 'My Hero Academia',
    url: 'https://image.tmdb.org/t/p/w300/dB4EDhre2dsC2kxYDavyKWqLQwi.jpg',
  },
  {
    id: 'killua',
    name: 'Gon & Killua',
    series: 'Hunter x Hunter',
    url: 'https://image.tmdb.org/t/p/w300/2EewmxXe72ogD0EaWM8gqa0ccIw.jpg',
  },
  {
    id: 'denji',
    name: 'Denji',
    series: 'Chainsaw Man',
    url: 'https://image.tmdb.org/t/p/w300/tCZFfYTIwrR7n94J6G14Y4hAFU6.jpg',
  },
  {
    id: 'kaneki',
    name: 'Ken Kaneki',
    series: 'Tokyo Ghoul',
    url: 'https://image.tmdb.org/t/p/w300/xlaY2zyzMfkhk0HSC5VUwzoZPU1.jpg',
  },
  {
    id: 'shanks',
    name: 'Shanks & Uta',
    series: 'One Piece Film Red',
    url: 'https://image.tmdb.org/t/p/w300/d5iIlFn5s0ImszYzBPb8JPIfbXD.jpg',
  },
  {
    id: 'chihiro',
    name: 'Chihiro & Haku',
    series: 'Spirited Away',
    url: 'https://image.tmdb.org/t/p/w300/uZUtoVChBGhNj9OfrM2LYpwBm8E.jpg',
  },
];

export const CURATED_ANIME_AVATARS: string[] = ANIME_AVATAR_LIST.map((a) => a.url);

export const ANIME_CHARACTER_AVATARS: CharacterAvatarOption[] = [
  {
    id: 'anya',
    label: 'Anya',
    fullName: 'Anya Forger',
    series: 'Spy x Family',
    malAnimeId: 50265,
    searchKeywords: ['forger, anya', 'anya forger'],
    accentGradient: 'from-pink-400 via-rose-400 to-fuchsia-600',
    monogram: 'AF',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b138100-4Li0tWRCa5bQ.png',
    backupUrl: 'https://cdn.myanimelist.net/images/characters/4/457933.jpg',
    cardTheme: {
      accentHex: '#FB7185',
      accentSoftRgba: 'rgba(251, 113, 133, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(157, 23, 77, 0.56) 0%, rgba(76, 18, 56, 0.66) 52%, rgba(14, 11, 20, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(244, 114, 182, 0.30) 0%, transparent 72%)',
      borderRgba: 'rgba(244, 114, 182, 0.42)',
      ringColor: 'rgba(251, 113, 133, 0.72)',
      shadowRgba: 'rgba(219, 39, 119, 0.30)',
    },
  },
  {
    id: 'gojo',
    label: 'Gojo',
    fullName: 'Satoru Gojo',
    series: 'Jujutsu Kaisen',
    malAnimeId: 40748,
    searchKeywords: ['gojou, satoru', 'gojo, satoru', 'satoru gojo', 'satoru gojou'],
    accentGradient: 'from-sky-400 via-indigo-500 to-violet-700',
    monogram: 'SG',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b127691-9zqh1xpIubn7.png',
    backupUrl: 'https://cdn.myanimelist.net/images/characters/15/422168.jpg',
    cardTheme: {
      accentHex: '#38BDF8',
      accentSoftRgba: 'rgba(56, 189, 248, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(14, 116, 144, 0.56) 0%, rgba(30, 58, 138, 0.64) 52%, rgba(10, 14, 24, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(56, 189, 248, 0.28) 0%, transparent 72%)',
      borderRgba: 'rgba(56, 189, 248, 0.42)',
      ringColor: 'rgba(125, 211, 252, 0.74)',
      shadowRgba: 'rgba(14, 165, 233, 0.28)',
    },
  },
  {
    id: 'naruto',
    label: 'Naruto',
    fullName: 'Naruto Uzumaki',
    series: 'Naruto Shippuden',
    malAnimeId: 20,
    searchKeywords: ['uzumaki, naruto', 'naruto uzumaki'],
    accentGradient: 'from-amber-400 via-orange-500 to-red-600',
    monogram: 'NU',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b17-phjcWCkRuIhu.png',
    backupUrl: 'https://cdn.myanimelist.net/images/characters/2/284121.jpg',
    cardTheme: {
      accentHex: '#FB923C',
      accentSoftRgba: 'rgba(251, 146, 60, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(194, 65, 12, 0.56) 0%, rgba(120, 42, 18, 0.64) 52%, rgba(18, 12, 10, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(251, 146, 60, 0.28) 0%, transparent 72%)',
      borderRgba: 'rgba(251, 146, 60, 0.44)',
      ringColor: 'rgba(253, 186, 116, 0.72)',
      shadowRgba: 'rgba(234, 88, 12, 0.28)',
    },
  },
  {
    id: 'monkey',
    label: 'Luffy',
    fullName: 'Monkey D. Luffy',
    series: 'One Piece',
    malAnimeId: 21,
    searchKeywords: ['monkey, d. luffy', 'monkey d. luffy', 'luffy'],
    accentGradient: 'from-amber-400 via-red-500 to-rose-700',
    monogram: 'ML',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b40-MNypXsxSRb1R.png',
    backupUrl: 'https://cdn.myanimelist.net/images/characters/9/310307.jpg',
    cardTheme: {
      accentHex: '#FBBF24',
      accentSoftRgba: 'rgba(251, 191, 36, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(185, 28, 28, 0.56) 0%, rgba(120, 53, 15, 0.60) 52%, rgba(18, 11, 12, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(245, 158, 11, 0.28) 0%, transparent 72%)',
      borderRgba: 'rgba(251, 191, 36, 0.40)',
      ringColor: 'rgba(252, 211, 77, 0.72)',
      shadowRgba: 'rgba(220, 38, 38, 0.28)',
    },
  },
  {
    id: 'tanjiro',
    label: 'Tanjiro',
    fullName: 'Tanjiro Kamado',
    series: 'Demon Slayer',
    malAnimeId: 38000,
    searchKeywords: ['kamado, tanjirou', 'kamado, tanjiro', 'tanjirou kamado', 'tanjiro kamado'],
    accentGradient: 'from-emerald-400 via-teal-600 to-zinc-900',
    monogram: 'TK',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b126071-BTNEc1nRIv68.png',
    backupUrl: 'https://cdn.myanimelist.net/images/characters/6/386735.jpg',
    cardTheme: {
      accentHex: '#34D399',
      accentSoftRgba: 'rgba(52, 211, 153, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(6, 95, 70, 0.60) 0%, rgba(17, 66, 62, 0.66) 52%, rgba(10, 16, 16, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(52, 211, 153, 0.28) 0%, transparent 72%)',
      borderRgba: 'rgba(52, 211, 153, 0.42)',
      ringColor: 'rgba(110, 231, 183, 0.72)',
      shadowRgba: 'rgba(16, 185, 129, 0.26)',
    },
  },
  {
    id: 'sukuna',
    label: 'Sukuna',
    fullName: 'Ryomen Sukuna',
    series: 'Jujutsu Kaisen',
    malAnimeId: 40748,
    searchKeywords: ['sukuna, ryoumen', 'ryoumen sukuna', 'ryomen sukuna', 'sukuna'],
    accentGradient: 'from-red-600 via-rose-700 to-zinc-900',
    monogram: 'RS',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b133701-rCQuDpHr3UZL.png',
    backupUrl: 'https://cdn.myanimelist.net/images/characters/6/431152.jpg',
    cardTheme: {
      accentHex: '#F43F5E',
      accentSoftRgba: 'rgba(244, 63, 94, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(136, 19, 55, 0.62) 0%, rgba(69, 10, 26, 0.70) 52%, rgba(14, 9, 12, 0.97) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(244, 63, 94, 0.30) 0%, transparent 72%)',
      borderRgba: 'rgba(244, 63, 94, 0.45)',
      ringColor: 'rgba(253, 164, 175, 0.70)',
      shadowRgba: 'rgba(225, 29, 72, 0.30)',
    },
  },
  {
    id: 'levi',
    label: 'Levi',
    fullName: 'Levi Ackerman',
    series: 'Attack on Titan',
    malAnimeId: 16498,
    searchKeywords: ['levi'],
    accentGradient: 'from-slate-500 via-cyan-800 to-zinc-950',
    monogram: 'LV',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b45627-CR68RyZmddGG.png',
    backupUrl: 'https://cdn.myanimelist.net/images/characters/2/241413.jpg',
    cardTheme: {
      accentHex: '#2DD4BF',
      accentSoftRgba: 'rgba(45, 212, 191, 0.16)',
      surfaceGradient: 'linear-gradient(135deg, rgba(17, 94, 89, 0.56) 0%, rgba(30, 41, 59, 0.68) 52%, rgba(11, 14, 18, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(45, 212, 191, 0.25) 0%, transparent 72%)',
      borderRgba: 'rgba(45, 212, 191, 0.40)',
      ringColor: 'rgba(94, 234, 212, 0.70)',
      shadowRgba: 'rgba(20, 184, 166, 0.26)',
    },
  },
  {
    id: 'nezuko',
    label: 'Nezuko',
    fullName: 'Nezuko Kamado',
    series: 'Demon Slayer',
    malAnimeId: 38000,
    searchKeywords: ['kamado, nezuko', 'nezuko kamado'],
    accentGradient: 'from-rose-400 via-pink-600 to-purple-900',
    monogram: 'NK',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b127518-NRlq1CQ1v1ro.png',
    cardTheme: {
      accentHex: '#F472B6',
      accentSoftRgba: 'rgba(244, 114, 182, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(157, 23, 77, 0.54) 0%, rgba(88, 28, 135, 0.58) 52%, rgba(16, 10, 20, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(244, 114, 182, 0.28) 0%, transparent 72%)',
      borderRgba: 'rgba(244, 114, 182, 0.42)',
      ringColor: 'rgba(249, 168, 212, 0.72)',
      shadowRgba: 'rgba(236, 72, 153, 0.28)',
    },
  },
  {
    id: 'killua',
    label: 'Killua',
    fullName: 'Killua Zoldyck',
    series: 'Hunter x Hunter',
    malAnimeId: 11061,
    searchKeywords: ['zoldyck, killua', 'killua zoldyck'],
    accentGradient: 'from-cyan-400 via-sky-500 to-indigo-800',
    monogram: 'KZ',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b27-Z5O02kQUydpT.jpg',
    cardTheme: {
      accentHex: '#60A5FA',
      accentSoftRgba: 'rgba(96, 165, 250, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(29, 78, 216, 0.54) 0%, rgba(67, 56, 202, 0.62) 52%, rgba(10, 13, 24, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(96, 165, 250, 0.28) 0%, transparent 72%)',
      borderRgba: 'rgba(96, 165, 250, 0.42)',
      ringColor: 'rgba(147, 197, 253, 0.74)',
      shadowRgba: 'rgba(59, 130, 246, 0.28)',
    },
  },
  {
    id: 'itachi',
    label: 'Itachi',
    fullName: 'Itachi Uchiha',
    series: 'Naruto Shippuden',
    malAnimeId: 1735,
    searchKeywords: ['uchiha, itachi', 'itachi uchiha'],
    accentGradient: 'from-red-600 via-rose-800 to-zinc-950',
    monogram: 'IU',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b14-9Kb1E5oel1ke.png',
    cardTheme: {
      accentHex: '#EF4444',
      accentSoftRgba: 'rgba(239, 68, 68, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(127, 29, 29, 0.64) 0%, rgba(63, 18, 28, 0.70) 52%, rgba(12, 9, 12, 0.97) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(239, 68, 68, 0.28) 0%, transparent 72%)',
      borderRgba: 'rgba(239, 68, 68, 0.44)',
      ringColor: 'rgba(252, 165, 165, 0.70)',
      shadowRgba: 'rgba(220, 38, 38, 0.30)',
    },
  },
  {
    id: 'sasuke',
    label: 'Sasuke',
    fullName: 'Sasuke Uchiha',
    series: 'Naruto Shippuden',
    malAnimeId: 1735,
    searchKeywords: ['uchiha, sasuke', 'sasuke uchiha'],
    accentGradient: 'from-indigo-500 via-violet-600 to-slate-950',
    monogram: 'SU',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b13-SISLEw1oAD7a.png',
    cardTheme: {
      accentHex: '#A78BFA',
      accentSoftRgba: 'rgba(167, 139, 250, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(76, 29, 149, 0.58) 0%, rgba(49, 46, 129, 0.66) 52%, rgba(12, 10, 22, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(167, 139, 250, 0.28) 0%, transparent 72%)',
      borderRgba: 'rgba(167, 139, 250, 0.42)',
      ringColor: 'rgba(196, 181, 253, 0.72)',
      shadowRgba: 'rgba(139, 92, 246, 0.30)',
    },
  },
  {
    id: 'goku',
    label: 'Goku',
    fullName: 'Son Goku',
    series: 'Dragon Ball Super',
    malAnimeId: 30694,
    searchKeywords: ['son, goku', 'son goku', 'goku'],
    accentGradient: 'from-amber-400 via-orange-500 to-blue-800',
    monogram: 'SG',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/246-wsRRr6z1kii8.png',
    cardTheme: {
      accentHex: '#F59E0B',
      accentSoftRgba: 'rgba(245, 158, 11, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(180, 83, 9, 0.56) 0%, rgba(30, 64, 175, 0.58) 52%, rgba(11, 13, 22, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(245, 158, 11, 0.28) 0%, transparent 72%)',
      borderRgba: 'rgba(245, 158, 11, 0.42)',
      ringColor: 'rgba(252, 211, 77, 0.72)',
      shadowRgba: 'rgba(217, 119, 6, 0.28)',
    },
  },
  {
    id: 'eren',
    label: 'Eren',
    fullName: 'Eren Yeager',
    series: 'Attack on Titan',
    malAnimeId: 16498,
    searchKeywords: ['yeager, eren', 'jaeger, eren', 'eren yeager'],
    accentGradient: 'from-lime-500 via-emerald-700 to-zinc-950',
    monogram: 'EY',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b40882-dsj7IP943WFF.jpg',
    cardTheme: {
      accentHex: '#84CC16',
      accentSoftRgba: 'rgba(132, 204, 22, 0.16)',
      surfaceGradient: 'linear-gradient(135deg, rgba(63, 98, 18, 0.56) 0%, rgba(20, 83, 45, 0.62) 52%, rgba(11, 14, 12, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(132, 204, 22, 0.25) 0%, transparent 72%)',
      borderRgba: 'rgba(132, 204, 22, 0.40)',
      ringColor: 'rgba(190, 242, 100, 0.70)',
      shadowRgba: 'rgba(101, 163, 13, 0.26)',
    },
  },
  {
    id: 'mikasa',
    label: 'Mikasa',
    fullName: 'Mikasa Ackerman',
    series: 'Attack on Titan',
    malAnimeId: 16498,
    searchKeywords: ['ackerman, mikasa', 'mikasa ackerman'],
    accentGradient: 'from-rose-600 via-slate-700 to-zinc-950',
    monogram: 'MA',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b40881-F3gr1PkreDvj.png',
    cardTheme: {
      accentHex: '#FB7185',
      accentSoftRgba: 'rgba(251, 113, 133, 0.16)',
      surfaceGradient: 'linear-gradient(135deg, rgba(159, 18, 57, 0.52) 0%, rgba(51, 65, 85, 0.64) 52%, rgba(12, 13, 18, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(251, 113, 133, 0.24) 0%, transparent 72%)',
      borderRgba: 'rgba(251, 113, 133, 0.38)',
      ringColor: 'rgba(253, 164, 175, 0.70)',
      shadowRgba: 'rgba(190, 18, 60, 0.26)',
    },
  },
  {
    id: 'kakashi',
    label: 'Kakashi',
    fullName: 'Kakashi Hatake',
    series: 'Naruto',
    malAnimeId: 20,
    searchKeywords: ['hatake, kakashi', 'kakashi hatake'],
    accentGradient: 'from-sky-400 via-slate-600 to-zinc-950',
    monogram: 'KH',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b85-mkVBh2yjxjmx.png',
    cardTheme: {
      accentHex: '#93C5FD',
      accentSoftRgba: 'rgba(147, 197, 253, 0.16)',
      surfaceGradient: 'linear-gradient(135deg, rgba(51, 65, 85, 0.60) 0%, rgba(30, 58, 138, 0.56) 52%, rgba(11, 14, 20, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(147, 197, 253, 0.24) 0%, transparent 72%)',
      borderRgba: 'rgba(147, 197, 253, 0.38)',
      ringColor: 'rgba(191, 219, 254, 0.70)',
      shadowRgba: 'rgba(59, 130, 246, 0.24)',
    },
  },
  {
    id: 'zoro',
    label: 'Zoro',
    fullName: 'Roronoa Zoro',
    series: 'One Piece',
    malAnimeId: 21,
    searchKeywords: ['roronoa, zoro', 'roronoa zoro'],
    accentGradient: 'from-emerald-500 via-green-600 to-slate-900',
    monogram: 'RZ',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b62-S7oAeA9WInjV.png',
    backupUrl: 'https://cdn.myanimelist.net/images/characters/3/100534.jpg',
    cardTheme: {
      accentHex: '#22C55E',
      accentSoftRgba: 'rgba(34, 197, 94, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(21, 128, 61, 0.56) 0%, rgba(20, 83, 45, 0.64) 52%, rgba(10, 16, 12, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(34, 197, 94, 0.26) 0%, transparent 72%)',
      borderRgba: 'rgba(34, 197, 94, 0.42)',
      ringColor: 'rgba(134, 239, 172, 0.70)',
      shadowRgba: 'rgba(22, 163, 74, 0.28)',
    },
  },
  {
    id: 'mitsuri',
    label: 'Mitsuri',
    fullName: 'Mitsuri Kanroji',
    series: 'Demon Slayer',
    malAnimeId: 51019,
    searchKeywords: ['kanroji, mitsuri', 'mitsuri kanroji'],
    accentGradient: 'from-pink-300 via-rose-400 to-emerald-500',
    monogram: 'MK',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b136072-xVwyRUKdpybi.png',
    backupUrl: 'https://image.tmdb.org/t/p/w300/fWVSwgjpT2D78VUh6X8UBd2rorW.jpg',
    cardTheme: {
      accentHex: '#F9A8D4',
      accentSoftRgba: 'rgba(249, 168, 212, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(190, 24, 93, 0.50) 0%, rgba(6, 95, 70, 0.48) 56%, rgba(16, 11, 16, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(249, 168, 212, 0.28) 0%, transparent 72%)',
      borderRgba: 'rgba(249, 168, 212, 0.42)',
      ringColor: 'rgba(251, 207, 232, 0.74)',
      shadowRgba: 'rgba(236, 72, 153, 0.26)',
    },
  },
  {
    id: 'denji',
    label: 'Denji',
    fullName: 'Denji',
    series: 'Chainsaw Man',
    malAnimeId: 44511,
    searchKeywords: ['denji'],
    accentGradient: 'from-orange-500 via-amber-500 to-red-700',
    monogram: 'DJ',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b130102-FO1VHNnEnLlB.png',
    backupUrl: 'https://cdn.myanimelist.net/images/characters/3/492407.jpg',
    cardTheme: {
      accentHex: '#F97316',
      accentSoftRgba: 'rgba(249, 115, 22, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(194, 65, 12, 0.56) 0%, rgba(153, 27, 27, 0.62) 52%, rgba(16, 10, 10, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(249, 115, 22, 0.28) 0%, transparent 72%)',
      borderRgba: 'rgba(249, 115, 22, 0.44)',
      ringColor: 'rgba(253, 186, 116, 0.72)',
      shadowRgba: 'rgba(234, 88, 12, 0.28)',
    },
  },
  {
    id: 'makima',
    label: 'Makima',
    fullName: 'Makima',
    series: 'Chainsaw Man',
    malAnimeId: 44511,
    searchKeywords: ['makima'],
    accentGradient: 'from-rose-500 via-red-600 to-amber-700',
    monogram: 'MK',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b137080-UHcynYNjb5ZU.png',
    backupUrl: 'https://cdn.myanimelist.net/images/characters/4/489561.jpg',
    cardTheme: {
      accentHex: '#FB7185',
      accentSoftRgba: 'rgba(251, 113, 133, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(159, 18, 57, 0.58) 0%, rgba(124, 45, 18, 0.56) 52%, rgba(16, 10, 12, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(225, 29, 72, 0.28) 0%, transparent 72%)',
      borderRgba: 'rgba(251, 113, 133, 0.42)',
      ringColor: 'rgba(253, 164, 175, 0.72)',
      shadowRgba: 'rgba(225, 29, 72, 0.28)',
    },
  },
  {
    id: 'toji',
    label: 'Toji',
    fullName: 'Toji Fushiguro',
    series: 'Jujutsu Kaisen',
    malAnimeId: 51009,
    searchKeywords: ['fushiguro, toji', 'fushiguro, touji', 'toji fushiguro', 'touji fushiguro'],
    accentGradient: 'from-slate-600 via-zinc-700 to-emerald-900',
    monogram: 'TF',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b162722-btzdghBizxKS.jpg',
    backupUrl: 'https://image.tmdb.org/t/p/w300/geCRueV3ElhRTr0xtJuEWJt6dJ1.jpg',
    cardTheme: {
      accentHex: '#10B981',
      accentSoftRgba: 'rgba(16, 185, 129, 0.16)',
      surfaceGradient: 'linear-gradient(135deg, rgba(39, 39, 42, 0.72) 0%, rgba(6, 78, 59, 0.58) 52%, rgba(10, 12, 14, 0.97) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(16, 185, 129, 0.24) 0%, transparent 72%)',
      borderRgba: 'rgba(16, 185, 129, 0.38)',
      ringColor: 'rgba(110, 231, 183, 0.68)',
      shadowRgba: 'rgba(5, 150, 105, 0.24)',
    },
  },
  {
    id: 'yor',
    label: 'Yor',
    fullName: 'Yor Forger',
    series: 'Spy x Family',
    malAnimeId: 50265,
    searchKeywords: ['forger, yor', 'yor forger'],
    accentGradient: 'from-rose-600 via-fuchsia-800 to-zinc-950',
    monogram: 'YF',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b138102-ZOAu9jI2d5ke.png',
    cardTheme: {
      accentHex: '#F43F5E',
      accentSoftRgba: 'rgba(244, 63, 94, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(159, 18, 57, 0.56) 0%, rgba(88, 28, 135, 0.56) 52%, rgba(14, 10, 16, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(244, 63, 94, 0.26) 0%, transparent 72%)',
      borderRgba: 'rgba(244, 63, 94, 0.42)',
      ringColor: 'rgba(253, 164, 175, 0.72)',
      shadowRgba: 'rgba(225, 29, 72, 0.28)',
    },
  },
  {
    id: 'megumi',
    label: 'Megumi',
    fullName: 'Megumi Fushiguro',
    series: 'Jujutsu Kaisen',
    malAnimeId: 40748,
    searchKeywords: ['fushiguro, megumi', 'megumi fushiguro'],
    accentGradient: 'from-slate-700 via-indigo-800 to-zinc-950',
    monogram: 'MF',
    fallbackUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b126635-L0y3I92JSUkN.png',
    cardTheme: {
      accentHex: '#38BDF8',
      accentSoftRgba: 'rgba(56, 189, 248, 0.16)',
      surfaceGradient: 'linear-gradient(135deg, rgba(30, 41, 59, 0.68) 0%, rgba(30, 58, 138, 0.58) 52%, rgba(10, 12, 20, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(56, 189, 248, 0.24) 0%, transparent 72%)',
      borderRgba: 'rgba(56, 189, 248, 0.38)',
      ringColor: 'rgba(125, 211, 252, 0.70)',
      shadowRgba: 'rgba(2, 132, 199, 0.26)',
    },
  },
  {
    id: 'default',
    label: 'AniVora',
    fullName: 'AniVora Emblem',
    series: 'Original',
    accentGradient: 'from-red-600 via-rose-700 to-zinc-950',
    monogram: 'A',
    fallbackUrl: PERMANENT_ANIVORA_LOGO_PATH,
    cardTheme: {
      accentHex: '#EF4444',
      accentSoftRgba: 'rgba(229, 9, 20, 0.18)',
      surfaceGradient: 'linear-gradient(135deg, rgba(153, 27, 27, 0.58) 0%, rgba(69, 10, 26, 0.64) 52%, rgba(14, 10, 14, 0.96) 100%)',
      ambientGlowGradient: 'radial-gradient(circle, rgba(229, 9, 20, 0.28) 0%, transparent 72%)',
      borderRgba: 'rgba(239, 68, 68, 0.42)',
      ringColor: 'rgba(248, 113, 113, 0.72)',
      shadowRgba: 'rgba(229, 9, 20, 0.28)',
    },
  },
];

const CHAR_BY_ID = new Map<string, CharacterAvatarOption>(
  ANIME_CHARACTER_AVATARS.map((item) => [item.id, item])
);

let memoryCharacterAvatarUrls: Record<string, string> | null = null;
let jikanHydrationPromise: Promise<Record<string, string>> | null = null;
const avatarUrlSubscribers = new Set<(urls: Record<string, string>) => void>();

const KNOWN_DEAD_AVATAR_URLS = new Set<string>([
  'https://cdn.myanimelist.net/images/characters/12/404850.jpg',
  'https://cdn.myanimelist.net/images/characters/11/517665.jpg',
]);

function readCachedJikanCharacterAvatars(): Record<string, string> {
  if (memoryCharacterAvatarUrls) return memoryCharacterAvatarUrls;
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(JIKAN_CHAR_AVATAR_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { urls?: Record<string, string>; cachedAt?: number };
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.urls &&
      typeof parsed.cachedAt === 'number' &&
      Date.now() - parsed.cachedAt < JIKAN_CACHE_TTL_MS
    ) {
      const cleaned: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed.urls)) {
        if (typeof v === 'string' && v.trim() && !KNOWN_DEAD_AVATAR_URLS.has(v.trim())) {
          cleaned[k] = v.trim();
        }
      }
      memoryCharacterAvatarUrls = cleaned;
      return cleaned;
    }
  } catch {
    // ignore storage errors
  }
  return {};
}

function writeCachedJikanCharacterAvatars(urls: Record<string, string>): void {
  memoryCharacterAvatarUrls = urls;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(
        JIKAN_CHAR_AVATAR_CACHE_KEY,
        JSON.stringify({ urls, cachedAt: Date.now() })
      );
    } catch {
      // ignore storage quota errors
    }
  }
  avatarUrlSubscribers.forEach((cb) => {
    try {
      cb(urls);
    } catch {
      // ignore listener errors
    }
  });
}

function normalizeCharToken(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function matchesCharacterCandidate(candidateName: string, option: CharacterAvatarOption): boolean {
  const cleanCandidate = candidateName.toLowerCase().trim();
  const compactCandidate = normalizeCharToken(candidateName);
  const keywords = option.searchKeywords || [option.fullName.toLowerCase()];
  return keywords.some((kw) => {
    const kLower = kw.toLowerCase();
    const kCompact = normalizeCharToken(kw);
    return (
      cleanCandidate === kLower ||
      cleanCandidate.includes(kLower) ||
      (kCompact.length >= 4 && compactCandidate.includes(kCompact))
    );
  });
}

function extractJikanCharacterImage(item: any): string {
  const webp = item?.character?.images?.webp?.image_url || item?.images?.webp?.image_url || '';
  const jpg = item?.character?.images?.jpg?.image_url || item?.images?.jpg?.image_url || '';
  const picked = String(jpg || webp || '').trim();
  if (!picked || picked.includes('questionmark')) return '';
  return picked;
}

export async function hydrateCharacterAvatarsFromJikan(): Promise<Record<string, string>> {
  const existing = readCachedJikanCharacterAvatars();
  const targetOptions = ANIME_CHARACTER_AVATARS.filter((c) => c.id !== 'default');
  const allPresent = targetOptions.every((c) => Boolean(existing[c.id]));
  if (allPresent) return existing;

  if (jikanHydrationPromise) return jikanHydrationPromise;

  jikanHydrationPromise = (async () => {
    const resolved: Record<string, string> = { ...existing };
    const optionsByAnimeId = new Map<number, CharacterAvatarOption[]>();

    for (const opt of targetOptions) {
      if (resolved[opt.id] || !opt.malAnimeId) continue;
      const list = optionsByAnimeId.get(opt.malAnimeId) || [];
      list.push(opt);
      optionsByAnimeId.set(opt.malAnimeId, list);
    }

    const entries = Array.from(optionsByAnimeId.entries());
    for (let i = 0; i < entries.length; i += 1) {
      const [malAnimeId, groupOptions] = entries[i];
      if (i > 0) {
        await new Promise((r) => setTimeout(r, 380));
      }
      try {
        const res = await fetch(`${JIKAN_BASE}/anime/${malAnimeId}/characters`);
        if (!res.ok) continue;
        const json = await res.json();
        const rows = Array.isArray(json?.data) ? json.data : [];
        for (const opt of groupOptions) {
          const hit = rows.find((row: any) =>
            matchesCharacterCandidate(String(row?.character?.name || ''), opt)
          );
          const url = hit ? extractJikanCharacterImage(hit) : '';
          if (url) {
            resolved[opt.id] = url;
          }
        }
        writeCachedJikanCharacterAvatars({ ...resolved });
      } catch {
        // non-fatal network failure; fallbackUrl remains active
      }
    }

    // Fallback search query for any remaining missing character
    const remaining = targetOptions.filter((opt) => !resolved[opt.id]);
    for (let i = 0; i < remaining.length; i += 1) {
      const opt = remaining[i];
      await new Promise((r) => setTimeout(r, 380));
      try {
        const res = await fetch(
          `${JIKAN_BASE}/characters?q=${encodeURIComponent(opt.fullName)}&limit=5`
        );
        if (!res.ok) continue;
        const json = await res.json();
        const rows = Array.isArray(json?.data) ? json.data : [];
        const hit =
          rows.find((row: any) => matchesCharacterCandidate(String(row?.name || ''), opt)) ||
          rows[0];
        const url = hit ? extractJikanCharacterImage(hit) : '';
        if (url) {
          resolved[opt.id] = url;
          writeCachedJikanCharacterAvatars({ ...resolved });
        }
      } catch {
        // ignore fallback query error
      }
    }

    jikanHydrationPromise = null;
    return resolved;
  })();

  return jikanHydrationPromise;
}

export function useCharacterAvatars(enabled = true): Record<string, string> {
  const [urls, setUrls] = useState<Record<string, string>>(() =>
    readCachedJikanCharacterAvatars()
  );

  useEffect(() => {
    const listener = (next: Record<string, string>) => {
      setUrls({ ...next });
    };
    avatarUrlSubscribers.add(listener);
    if (enabled) {
      void hydrateCharacterAvatarsFromJikan().then((hydrated) => {
        setUrls({ ...hydrated });
      });
    }
    return () => {
      avatarUrlSubscribers.delete(listener);
    };
  }, [enabled]);

  return urls;
}

export function getCharacterAvatarOption(avatarId?: string | null): CharacterAvatarOption | undefined {
  if (!avatarId) return undefined;
  return CHAR_BY_ID.get(avatarId.trim().toLowerCase());
}

export function isHighResAnimePortraitUrl(url?: string | null): boolean {
  const clean = String(url || '').trim().toLowerCase();
  return clean.includes('s4.anilist.co/file/anilistcdn/character/large/');
}

export function getCharacterAvatarUrl(
  avatarId?: string | null,
  hydratedUrls?: Record<string, string>
): string {
  const cleanId = (avatarId || '').trim().toLowerCase();
  if (!cleanId || cleanId === 'default' || cleanId === 'anivora' || cleanId === 'auto') {
    return PERMANENT_ANIVORA_LOGO_PATH;
  }
  const option = CHAR_BY_ID.get(cleanId);
  if (option?.fallbackUrl && isHighResAnimePortraitUrl(option.fallbackUrl)) {
    return option.fallbackUrl;
  }
  const cache = hydratedUrls || readCachedJikanCharacterAvatars();
  const cachedUrl = cache[cleanId];
  if (cachedUrl && !KNOWN_DEAD_AVATAR_URLS.has(cachedUrl)) return cachedUrl;
  return option?.fallbackUrl || PERMANENT_ANIVORA_LOGO_PATH;
}

export function resolveAccountCardTheme(opts: {
  avatarId?: string | null;
  avatarUrl?: string | null;
  seed?: string | null;
}): CharacterCardTheme {
  const resolvedId = inferCharacterAvatarId(opts.avatarId, opts.avatarUrl);
  const direct = resolvedId ? CHAR_BY_ID.get(resolvedId) : undefined;
  if (direct && direct.id !== 'default') {
    return direct.cardTheme;
  }
  const pool = ANIME_CHARACTER_AVATARS.filter((c) => c.id !== 'default');
  const cleanSeed = String(opts.seed || '').trim().toLowerCase();
  if (cleanSeed && pool.length > 0) {
    let hash = 2166136261;
    for (let i = 0; i < cleanSeed.length; i += 1) {
      hash ^= cleanSeed.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return pool[Math.abs(hash >>> 0) % pool.length].cardTheme;
  }
  return CHAR_BY_ID.get('default')!.cardTheme;
}

/**
 * Checks whether an avatar URL is a generic placeholder (such as ui-avatars.com letter circle,
 * Gravatar letter, default Google user photo, or empty URL) rather than a real anime character image.
 */
export function isPlainLetterOrSystemAvatar(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return true;
  const lower = url.trim().toLowerCase();
  if (lower.length === 0) return true;
  if (lower.includes('ui-avatars.com')) return true;
  if (lower.includes('gravatar.com')) return true;
  if (
    lower.includes('googleusercontent.com') &&
    (lower.includes('/a/default') ||
      lower.includes('/a/acg8oc') ||
      lower.includes('=s96-c') ||
      lower.includes('/a/'))
  ) {
    return true;
  }
  return false;
}

export function isDefaultAnivoraAvatarUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return true;
  const trimmed = url.trim().toLowerCase();
  return (
    trimmed.length === 0 ||
    trimmed === 'default' ||
    trimmed === '/anivora-logo.png' ||
    trimmed === 'anivora-logo.png' ||
    trimmed.endsWith('/anivora-logo.png') ||
    isPlainLetterOrSystemAvatar(trimmed)
  );
}

export function inferCharacterAvatarId(
  avatarId?: string | null,
  avatarUrl?: string | null
): string {
  const direct = (avatarId || '').trim().toLowerCase();
  if (direct && CHAR_BY_ID.has(direct)) return direct;
  if (isDefaultAnivoraAvatarUrl(avatarUrl)) return 'default';
  const cleanUrl = String(avatarUrl || '').trim();
  const cached = readCachedJikanCharacterAvatars();
  for (const item of ANIME_CHARACTER_AVATARS) {
    if (item.id === 'default') continue;
    if (
      cached[item.id] === cleanUrl ||
      item.fallbackUrl === cleanUrl ||
      item.backupUrl === cleanUrl
    ) {
      return item.id;
    }
  }
  return '';
}

function readAccountProfilesMap(): Record<string, SavedAccountAvatarProfile> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(ACCOUNT_AVATAR_PROFILES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, SavedAccountAvatarProfile>) : {};
  } catch {
    return {};
  }
}

function buildAccountProfileKeys(uid?: string | null, email?: string | null): string[] {
  const keys: string[] = [];
  const cleanUid = String(uid || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const isGuest =
    cleanUid.startsWith('guest_') ||
    cleanEmail.startsWith('guest_') ||
    cleanEmail.endsWith('@anivora.guest') ||
    cleanEmail === 'guest@anivora.stream';

  if (cleanUid) {
    keys.push(`uid:${cleanUid}`);
  }
  if (cleanEmail && !isGuest) {
    keys.push(`email:${cleanEmail}`);
  }
  return keys;
}

export function getSavedAccountProfileOverride(
  uid?: string | null,
  email?: string | null
): SavedAccountAvatarProfile | null {
  const map = readAccountProfilesMap();
  const keys = buildAccountProfileKeys(uid, email);
  for (const key of keys) {
    if (map[key]) return map[key];
  }
  return null;
}

export function saveAccountProfileOverride(
  uid?: string | null,
  email?: string | null,
  partial?: {
    avatarId?: string;
    avatar?: string;
    avatarUrl?: string;
    username?: string;
    profilePickerCompleted?: boolean;
  }
): void {
  if (typeof window === 'undefined' || !partial) return;
  const keys = buildAccountProfileKeys(uid, email);
  if (keys.length === 0) return;
  try {
    const map = readAccountProfilesMap();
    const existing = getSavedAccountProfileOverride(uid, email);
    const merged: SavedAccountAvatarProfile = {
      ...(existing || {}),
      ...(partial.avatarId !== undefined ? { avatarId: partial.avatarId } : {}),
      ...(partial.avatar !== undefined ? { avatar: partial.avatar } : {}),
      ...(partial.avatarUrl !== undefined ? { avatarUrl: partial.avatarUrl } : {}),
      ...(partial.username !== undefined ? { username: partial.username } : {}),
      ...(partial.profilePickerCompleted !== undefined
        ? { profilePickerCompleted: partial.profilePickerCompleted }
        : {}),
      updatedAt: Date.now(),
    };
    for (const key of keys) {
      map[key] = merged;
    }
    const serialized = JSON.stringify(map);
    localStorage.setItem(ACCOUNT_AVATAR_PROFILES_KEY, serialized);
    window.dispatchEvent(new CustomEvent('anivora-profile-avatar-updated'));
    void Preferences.set({
      key: ACCOUNT_AVATAR_PROFILES_KEY,
      value: serialized,
    }).catch(() => {});
  } catch {
    // ignore storage quota errors
  }
}

const ANIVORA_USER_BACKUP_KEY = 'anivora_user';

export async function hydrateAccountProfileOverrides(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const res = await Preferences.get({ key: ACCOUNT_AVATAR_PROFILES_KEY });
    if (!res?.value) return;
    const prefMap = JSON.parse(res.value);
    if (!prefMap || typeof prefMap !== 'object') return;
    const localMap = readAccountProfilesMap();
    const merged: Record<string, SavedAccountAvatarProfile> = { ...prefMap };
    for (const [k, localVal] of Object.entries(localMap)) {
      const prefVal = merged[k];
      if (!prefVal || Number(localVal?.updatedAt || 0) >= Number(prefVal?.updatedAt || 0)) {
        merged[k] = localVal;
      }
    }
    const serialized = JSON.stringify(merged);
    try {
      localStorage.setItem(ACCOUNT_AVATAR_PROFILES_KEY, serialized);
    } catch {
      // ignore storage quota errors
    }
  } catch {
    // ignore Capacitor Preferences unavailability on web
  }
}

export function persistUserSessionBackup(profile: unknown): void {
  if (typeof window === 'undefined' || !profile || typeof profile !== 'object') return;
  try {
    const serialized = JSON.stringify(profile);
    try {
      localStorage.setItem(ANIVORA_USER_BACKUP_KEY, serialized);
    } catch {
      // ignore localStorage quota errors
    }
    void Preferences.set({
      key: ANIVORA_USER_BACKUP_KEY,
      value: serialized,
    }).catch(() => {});
  } catch {
    // ignore serialization errors
  }
}

export function clearUserSessionBackup(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(ANIVORA_USER_BACKUP_KEY);
  } catch {
    // ignore storage errors
  }
  void Preferences.remove({ key: ANIVORA_USER_BACKUP_KEY }).catch(() => {});
}

export async function hydrateUserSessionBackup<T = Record<string, unknown>>(): Promise<T | null> {
  if (typeof window === 'undefined') return null;
  try {
    const existingRaw = localStorage.getItem(ANIVORA_USER_BACKUP_KEY);
    if (existingRaw) {
      const existingParsed = JSON.parse(existingRaw);
      if (existingParsed && typeof existingParsed === 'object' && typeof existingParsed.uid === 'string') {
        return existingParsed as T;
      }
    }
  } catch {
    // fall through to Preferences restore
  }
  try {
    const res = await Preferences.get({ key: ANIVORA_USER_BACKUP_KEY });
    if (!res?.value) return null;
    const parsed = JSON.parse(res.value);
    if (parsed && typeof parsed === 'object' && typeof parsed.uid === 'string') {
      try {
        localStorage.setItem(ANIVORA_USER_BACKUP_KEY, res.value);
      } catch {
        // ignore storage quota errors
      }
      return parsed as T;
    }
  } catch {
    // ignore Preferences unavailability or corrupt JSON
  }
  return null;
}

export function setPendingLoginAvatarSelection(avatarId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!avatarId || avatarId === 'auto') {
      sessionStorage.removeItem(PENDING_LOGIN_AVATAR_SESSION_KEY);
      return;
    }
    sessionStorage.setItem(
      PENDING_LOGIN_AVATAR_SESSION_KEY,
      JSON.stringify({ avatarId, at: Date.now() })
    );
  } catch {
    // ignore storage errors
  }
}

export function peekPendingLoginAvatarSelection(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(PENDING_LOGIN_AVATAR_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { avatarId?: string; at?: number };
    if (
      parsed &&
      typeof parsed.avatarId === 'string' &&
      typeof parsed.at === 'number' &&
      Date.now() - parsed.at < PENDING_LOGIN_AVATAR_TTL_MS
    ) {
      return parsed.avatarId;
    }
    sessionStorage.removeItem(PENDING_LOGIN_AVATAR_SESSION_KEY);
  } catch {
    // ignore storage errors
  }
  return null;
}

export function consumePendingLoginAvatarSelection(): string | null {
  const val = peekPendingLoginAvatarSelection();
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.removeItem(PENDING_LOGIN_AVATAR_SESSION_KEY);
    } catch {
      // ignore
    }
  }
  return val;
}

export function getDefaultCharacterAvatarForUser(identifier?: string | null): {
  avatarId: string;
  avatar: string;
  avatarUrl: string;
} {
  const clean = String(identifier || '').trim().toLowerCase();
  const pool = ANIME_CHARACTER_AVATARS.filter((c) => c.id && c.id !== 'default');
  if (pool.length === 0) {
    return {
      avatar: PERMANENT_ANIVORA_LOGO_PATH,
      avatarUrl: PERMANENT_ANIVORA_LOGO_PATH,
      avatarId: 'default',
    };
  }
  let hash = 0;
  for (let i = 0; i < clean.length; i++) {
    hash = ((hash << 5) - hash + clean.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % pool.length;
  const picked = pool[index];
  const url = getCharacterAvatarUrl(picked.id);
  return {
    avatarId: picked.id,
    avatar: url,
    avatarUrl: url,
  };
}

export function resolveEffectiveAccountAvatar(opts: {
  uid?: string | null;
  email?: string | null;
  explicitAvatarId?: string | null;
  firestoreAvatar?: string | null;
  firestoreAvatarUrl?: string | null;
  firestoreAvatarId?: string | null;
  localAvatar?: string | null;
  localAvatarUrl?: string | null;
  localAvatarId?: string | null;
}): { avatar: string; avatarUrl: string; avatarId: string } {
  const explicit = (opts.explicitAvatarId || '').trim().toLowerCase();
  if (explicit && explicit !== 'auto') {
    const url = getCharacterAvatarUrl(explicit);
    return {
      avatar: url,
      avatarUrl: url,
      avatarId: CHAR_BY_ID.has(explicit) ? explicit : 'default',
    };
  }

  const savedOverride = getSavedAccountProfileOverride(opts.uid, opts.email);

  const fsId = (opts.firestoreAvatarId || '').trim().toLowerCase();
  const fsRawUrl = (opts.firestoreAvatarUrl || opts.firestoreAvatar || '').trim();
  const fsHasCustom =
    (Boolean(fsId) && fsId !== 'default') ||
    (Boolean(fsRawUrl) && !isDefaultAnivoraAvatarUrl(fsRawUrl));

  if (fsHasCustom) {
    const resolvedId = inferCharacterAvatarId(fsId, fsRawUrl) || fsId || '';
    const highResCharUrl =
      resolvedId && CHAR_BY_ID.has(resolvedId) ? getCharacterAvatarUrl(resolvedId) : '';
    const resolvedUrl =
      highResCharUrl && isHighResAnimePortraitUrl(highResCharUrl)
        ? highResCharUrl
        : fsRawUrl && !isDefaultAnivoraAvatarUrl(fsRawUrl)
          ? fsRawUrl
          : getCharacterAvatarUrl(resolvedId);
    return {
      avatar: resolvedUrl,
      avatarUrl: resolvedUrl,
      avatarId: resolvedId || 'default',
    };
  }

  if (savedOverride) {
    const ovId = (savedOverride.avatarId || '').trim().toLowerCase();
    const ovUrl = (savedOverride.avatarUrl || savedOverride.avatar || '').trim();
    if (ovId && ovId !== 'default') {
      const resolvedId = inferCharacterAvatarId(ovId, ovUrl) || ovId;
      const highResCharUrl =
        resolvedId && CHAR_BY_ID.has(resolvedId) ? getCharacterAvatarUrl(resolvedId) : '';
      const resolvedUrl =
        highResCharUrl && isHighResAnimePortraitUrl(highResCharUrl)
          ? highResCharUrl
          : ovUrl && !isDefaultAnivoraAvatarUrl(ovUrl)
            ? ovUrl
            : getCharacterAvatarUrl(resolvedId);
      return {
        avatar: resolvedUrl,
        avatarUrl: resolvedUrl,
        avatarId: resolvedId,
      };
    } else if (ovUrl && !isDefaultAnivoraAvatarUrl(ovUrl)) {
      const resolvedId = inferCharacterAvatarId(ovId, ovUrl) || 'custom';
      const highResCharUrl =
        resolvedId && CHAR_BY_ID.has(resolvedId) ? getCharacterAvatarUrl(resolvedId) : '';
      const resolvedUrl =
        highResCharUrl && isHighResAnimePortraitUrl(highResCharUrl) ? highResCharUrl : ovUrl;
      return {
        avatar: resolvedUrl,
        avatarUrl: resolvedUrl,
        avatarId: resolvedId,
      };
    }
  }

  const localId = (opts.localAvatarId || '').trim().toLowerCase();
  const localRawUrl = (opts.localAvatarUrl || opts.localAvatar || '').trim();
  if (localId && localId !== 'default') {
    const resolvedUrl =
      localRawUrl && !isDefaultAnivoraAvatarUrl(localRawUrl)
        ? localRawUrl
        : getCharacterAvatarUrl(localId);
    return {
      avatar: resolvedUrl,
      avatarUrl: resolvedUrl,
      avatarId: localId,
    };
  }
  if (localRawUrl && !isDefaultAnivoraAvatarUrl(localRawUrl)) {
    return {
      avatar: localRawUrl,
      avatarUrl: localRawUrl,
      avatarId: inferCharacterAvatarId(localId, localRawUrl) || 'custom',
    };
  }

  return getDefaultCharacterAvatarForUser(opts.email || opts.uid || 'anivora_user');
}


/**
 * 32-bit FNV-1a hash function for uniform distribution of seeds across avatar indices.
 */
export function hashAvatarSeed(str: string): number {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash >>> 0);
}

/**
 * Deterministically assigns a unique anime character avatar based on the user's uid, email,
 * or username seed. If a valid, non-letter custom avatar already exists, it is preserved.
 */
export function getAnimeAvatarForSeed(seed?: string | null, existingAvatar?: string | null): string {
  if (
    existingAvatar &&
    typeof existingAvatar === 'string' &&
    existingAvatar.startsWith('http') &&
    !isPlainLetterOrSystemAvatar(existingAvatar)
  ) {
    return existingAvatar.trim();
  }

  const cleanSeed = (seed || 'anivora_user').toLowerCase().trim();
  const index = hashAvatarSeed(cleanSeed) % CURATED_ANIME_AVATARS.length;
  return CURATED_ANIME_AVATARS[index];
}

export function getAnimeAvatarForEmail(email?: string, existingAvatar?: string): string {
  return getAnimeAvatarForSeed(email, existingAvatar);
}
