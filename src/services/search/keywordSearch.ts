export type Category = 'Dining' | 'Drinks' | 'Services' | 'Meetings' | 'Travel' | 'Activities';

export interface CatalogItem {
  key: string;
  category: Category;
  name: string;
  blurb: string;
  location: string;
  hours?: number[];
  price: number;
  tags: string[];
  route?: string;
  family?: boolean;
}

/**
 * On-device "AI" search: intent detection + synonym expansion + fuzzy ranking
 * over the hotel's places (stored in MongoDB). No API key required. To use an LLM,
 * call it here and return the same shape — the app needs no change
 * (keep model API keys on the server, never in the app).
 */

export interface Intent {
  categories: Category[];
  openNow: boolean;
  timeOfDay?: 'morning' | 'afternoon' | 'evening' | 'late';
  budget?: 'free' | 'cheap' | 'premium';
  family: boolean;
}

export interface SearchResult<T extends CatalogItem = CatalogItem> {
  item: T;
  score: number;
  openNow: boolean | null;
  why: string[];
}

export interface SearchResponse<T extends CatalogItem = CatalogItem> {
  query: string;
  intent: Intent;
  answer: string;
  results: SearchResult<T>[];
}

const CATEGORY_WORDS: Record<Category, string[]> = {
  Dining: ['eat', 'food', 'hungry', 'restaurant', 'dinner', 'lunch', 'breakfast', 'brunch', 'meal', 'snack', 'dine'],
  Drinks: ['drink', 'bar', 'cocktail', 'beer', 'wine', 'whisky', 'coffee', 'thirsty', 'nightcap', 'mocktail'],
  Services: ['service', 'spa', 'gym', 'laundry', 'towel', 'clean', 'help', 'massage', 'housekeeping', 'fix', 'broken'],
  Meetings: ['meeting', 'meet room', 'conference', 'call', 'work', 'business', 'boardroom', 'presentation', 'zoom'],
  Travel: ['airport', 'taxi', 'car', 'transfer', 'tour', 'shuttle', 'flight', 'travel', 'transport', 'checkout', 'excursion'],
  Activities: ['do', 'fun', 'activity', 'activities', 'kids', 'pool', 'swim', 'event', 'music', 'bored', 'entertainment'],
};

const SYNONYMS: Record<string, string[]> = {
  hungry: ['dinner', 'lunch', 'food'],
  starving: ['dinner', 'food', 'quick'],
  vegan: ['vegetarian', 'healthy'],
  workout: ['gym', 'fitness'],
  exercise: ['gym', 'fitness'],
  relax: ['spa', 'massage', 'pool'],
  date: ['romantic', 'dinner', 'view'],
  romantic: ['view', 'dinner', 'wine'],
  sushi: ['japanese'],
  cab: ['taxi', 'airport'],
  uber: ['taxi', 'car'],
  plane: ['airport', 'flight'],
  children: ['kids', 'family'],
  family: ['kids'],
  wifi: ['help', 'front desk'],
  cocktails: ['cocktail'],
  drinks: ['drink'],
  towels: ['towel'],
};

const STOP = new Set(['a', 'an', 'the', 'i', 'me', 'my', 'we', 'us', 'to', 'for', 'of', 'in', 'on', 'at', 'is', 'are', 'can', 'where', 'what', 'some', 'any', 'get', 'find', 'want', 'need', 'like', 'would', 'please', 'with', 'and', 'or', 'near', 'good', 'best', 'place', 'there', 'hotel', 'here', 'go']);

const tokenize = (q: string) =>
  q.toLowerCase().replace(/[^a-z0-9\s'-]/g, ' ').split(/\s+/).filter((t) => t && !STOP.has(t));

/** Levenshtein distance capped for short typo tolerance. */
function dist(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

const fuzzyEq = (a: string, b: string) =>
  a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a) || dist(a, b) <= 1));

export function isOpen(item: CatalogItem, hour: number): boolean | null {
  if (!item.hours) return null;
  const [o, c] = item.hours as [number, number];
  if (o === 0 && c === 24) return true;
  return c > o ? hour >= o && hour < c : hour >= o || hour < c;
}

export function detectIntent(q: string, tokens: string[]): Intent {
  const text = q.toLowerCase();
  const categories = (Object.keys(CATEGORY_WORDS) as Category[]).filter((cat) =>
    CATEGORY_WORDS[cat].some((w) => (w.includes(' ') ? text.includes(w) : tokens.some((t) => fuzzyEq(t, w)))),
  );
  const timeOfDay = /\b(breakfast|morning|sunrise)\b/.test(text)
    ? 'morning'
    : /\b(lunch|afternoon)\b/.test(text)
      ? 'afternoon'
      : /\b(late|midnight|after hours|2am|1am)\b/.test(text)
        ? 'late'
        : /\b(tonight|evening|dinner|sunset)\b/.test(text)
          ? 'evening'
          : undefined;
  const budget = /\b(free|complimentary|no cost)\b/.test(text)
    ? 'free'
    : /\b(cheap|budget|affordable|inexpensive)\b/.test(text)
      ? 'cheap'
      : /\b(fancy|luxury|premium|special|fine|upscale)\b/.test(text)
        ? 'premium'
        : undefined;
  return {
    categories,
    openNow: /\b(now|right now|open|currently|asap)\b/.test(text),
    timeOfDay,
    budget,
    family: /\b(kids?|children|family|toddler|baby)\b/.test(text),
  };
}

const HOUR_FOR: Record<NonNullable<Intent['timeOfDay']>, number> = { morning: 8, afternoon: 13, evening: 20, late: 0 };

export function aiSearch<T extends CatalogItem>(CATALOG: T[], query: string, now = new Date()): SearchResponse<T> {
  const tokens = tokenize(query);
  const intent = detectIntent(query, tokens);
  const expanded = [...new Set(tokens.flatMap((t) => [t, ...(SYNONYMS[t] ?? [])]))];
  const hour = now.getHours();
  const targetHour = intent.timeOfDay ? HOUR_FOR[intent.timeOfDay] : hour;

  // Pass 1: keyword relevance only.
  const keyword = new Map<string, number>();
  for (const item of CATALOG) {
    let kw = 0;
    const hay = [item.name, item.blurb, item.category, ...item.tags].join(' ').toLowerCase();
    const words = hay.split(/[^a-z0-9-]+/);
    for (const t of expanded) {
      const direct = tokens.includes(t) ? 1 : 0.6;
      if (item.tags.some((tag) => tag === t || (tag.includes(' ') && tag.includes(t)))) kw += 3 * direct;
      else if (words.some((w) => fuzzyEq(w, t))) kw += 1.5 * direct;
      else if (hay.includes(t) && t.length > 3) kw += 1 * direct;
    }
    keyword.set(item.key, kw);
  }
  // A specific query ("coffee") should beat a broad category match ("Drinks").
  const specific = [...keyword.values()].some((v) => v >= 3);

  // Pass 2: relevance filter, then contextual boosts (time, budget, family).
  const ranked: SearchResult<T>[] = CATALOG.filter((item) =>
    keyword.get(item.key)! > 0 || (!specific && intent.categories.includes(item.category)),
  ).map((item) => {
    const why: string[] = [];
    let score = keyword.get(item.key)!;
    if (intent.categories.includes(item.category)) {
      score += specific ? 1 : 2.5;
      why.push(item.category);
    }

    const open = isOpen(item, hour);
    const openAtTarget = isOpen(item, targetHour);
    if (intent.openNow) {
      if (open === true) { score += 2; why.push('Open now'); }
      else if (open === false) score -= 4;
    } else if (intent.timeOfDay) {
      if (openAtTarget === true) { score += 1.5; why.push(`Open in the ${intent.timeOfDay === 'late' ? 'late night' : intent.timeOfDay}`); }
      else if (openAtTarget === false) score -= 3;
    }
    if (intent.budget === 'free') score += item.price === 0 ? 2 : -2;
    if (intent.budget === 'cheap') score += item.price <= 1 ? 1.5 : -1;
    if (intent.budget === 'premium') score += item.price === 3 ? 1.5 : 0;
    if (intent.family) {
      if (item.family) { score += 2; why.push('Family-friendly'); }
      else if (item.category === 'Drinks') score -= 2;
    }
    if (item.price === 0 && score > 0 && !why.includes('Free')) why.push('Free');
    return { item, score, openNow: open, why };
  }).sort((a, b) => b.score - a.score);

  const results = ranked.filter((r) => r.score >= 2).slice(0, 6);
  // The strongest keyword match, even if time filters pushed it down (e.g. café closed at night).
  const bestKw = [...ranked].sort((a, b) => keyword.get(b.item.key)! - keyword.get(a.item.key)!)[0];
  const closedBest = intent.openNow && bestKw && bestKw.openNow === false && keyword.get(bestKw.item.key)! >= 3 ? bestKw.item : undefined;

  return { query, intent, answer: compose(query, intent, results, closedBest), results };
}

const hourLabel = (n: number) => (n === 0 || n === 24 ? '12am' : n === 12 ? '12pm' : n < 12 ? `${n}am` : `${n - 12}pm`);

function compose(query: string, intent: Intent, results: SearchResult[], closedBest?: CatalogItem): string {
  if (!query.trim()) return '';
  const closedNote = closedBest?.hours ? `${closedBest.name} is closed right now (opens ${hourLabel(closedBest.hours[0])}). ` : '';
  const shown = closedBest ? results.filter((r) => r.item.key !== closedBest.key) : results;
  if (!shown.length) {
    return `${closedNote}I couldn't find a match on property${closedNote ? ' open right now' : ''}. Try different words, or ask the concierge — they can arrange almost anything.`;
  }
  const [top, ...rest] = shown;
  const when = intent.openNow
    ? top.openNow && !closedNote ? ' and it is open right now' : ''
    : intent.timeOfDay ? ` for the ${intent.timeOfDay === 'late' ? 'late night' : intent.timeOfDay}` : '';
  const others = rest.slice(0, 2).map((r) => r.item.name);
  const alt = others.length ? ` You might also like ${others.join(' or ')}.` : '';
  const lead = closedNote ? `${closedNote}Open now instead: ` : 'Best match: ';
  return `${lead}${top.item.name} (${top.item.location})${when}. ${top.item.blurb}${alt}`;
}

export const SUGGESTIONS = [
  'Romantic dinner tonight',
  'Coffee open now',
  'Something free for kids',
  'Quiet room for a video call',
  'Car to the airport',
  'Cocktails with live music',
  'Late night food',
  'Relax after a long flight',
];
