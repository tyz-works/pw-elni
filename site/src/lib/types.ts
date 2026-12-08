/**
 * 表示側の型。検証の権威ではない（それは data/schema/*.json）。
 * スキーマを変えたらここも合わせる。ズレたら `astro check` が拾う。
 */

export interface Source {
  url: string;
  title: string;
  retrievedAt: string;
}

export interface Promotion {
  slug: string;
  name: string;
  nameEn: string | null;
  shortName: string | null;
  foundedDate: string | null;
  officialUrl: string | null;
  description: string | null;
  sources: Source[];
}

export interface Wrestler {
  slug: string;
  name: string;
  nameEn: string | null;
  aliases: string[];
  realName: string | null;
  birthDate: string | null;
  birthplace: string | null;
  debutDate: string | null;
  heightCm: number | null;
  weightKg: number | null;
  status: 'active' | 'inactive' | 'retired' | 'freelance' | 'unknown';
  promotionSlugs: string[];
  finishingMoveSlugs: string[];
  sources: Source[];
}

export interface Venue {
  slug: string;
  name: string;
  nameEn: string | null;
  city: string;
  prefecture: string;
  capacity: number | null;
  sources: Source[];
}

export interface Move {
  slug: string;
  name: string;
  nameEn: string | null;
  category: 'strike' | 'throw' | 'submission' | 'aerial' | 'pin' | 'other';
  description: string | null;
  sources: Source[];
}

export interface MatchSide {
  /** 登録済みは slug、未登録の選手は { name }（リンクしないテキストで出す）。掲載順。 */
  wrestlerIds: (string | { name: string })[];
  teamName: string | null;
}

export interface MatchResult {
  winnerSideIndex: number | null;
  decision:
    | 'pinfall'
    | 'submission'
    | 'knockout'
    | 'countout'
    | 'disqualification'
    | 'over-the-top-rope'
    | 'draw'
    | 'time-limit-draw'
    | 'no-contest'
    | 'unknown';
  finishMoveSlug: string | null;
  durationSeconds: number | null;
}

export interface Match {
  /** segment ごとの連番。card なら第 N 試合、dark なら第 N ダークマッチ。 */
  order: number;
  /** card = 公式が試合番号を振る本戦。dark = ダークマッチ（番号の外・本戦の前）。 */
  segment: 'card' | 'dark';
  matchType:
    | 'singles'
    | 'tag'
    | 'six-man-tag'
    | 'eight-man-tag'
    | 'multi-man'
    | 'battle-royal'
    | 'gauntlet'
    | 'other';
  sides: MatchSide[];
  titleName: string | null;
  timeLimitMinutes: number | null;
  result: MatchResult | null;
  confirmed: boolean;
  notes: string | null;
  /** 人が「記録しない」と決めた null の欄（収集が埋めない）。サイトでは使わない */
  manualNulls?: string[];
}

export interface PWEvent {
  eventId: string;
  promotionSlug: string;
  name: string;
  series: string | null;
  date: string;
  doorsOpen: string | null;
  bellTime: string | null;
  /** 未登録の会場は null。venueName に公式の表記が入る。他団体参戦で会場が公式に載らないものは null で venueName も無い（サイトは「不明」と出す）。 */
  venueSlug: string | null;
  venueName?: string;
  attendance: number | null;
  confirmed: boolean;
  /** 他団体参戦の印（本興行には無い）。サイトでは「他団体参戦」と表示する */
  externalEvent?: true;
  matches: Match[];
  officialUrl: string | null;
  sources: Source[];
}

export interface News {
  id: string;
  title: string;
  publishedDate: string;
  summary: string;
  sourceUrl: string;
  sourceName: string;
  relatedPromotionSlugs: string[];
  relatedWrestlerSlugs: string[];
  relatedEventIds: string[];
}
