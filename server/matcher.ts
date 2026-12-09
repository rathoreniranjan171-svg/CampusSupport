import type { FAQ } from '../src/types/domain.ts';

// Stopwords specified in Gap Analysis Section 7 + common glue words
const STOP_WORDS = new Set([
  'what', 'is', 'the', 'do', 'you', 'a', 'an', 'can', 'i', 'to', 'of', 'for',
  'at', 'my', 'are', 'does', 'how', 'where', 'when', 'in', 'on', 'and', 'or',
  'with', 'it', 'me', 'your', 'get', 'have', 'there', 'any', 'be', 'about',
  'from', 'please', 'tell', 'need', 'want', 'find', 'was', 'were', 'am', 'by',
  'if', 'this', 'that', 'here', 'which', 'who', 'whom', 'why', 'could', 'would', 'should',
]);

// Light synonym normalization map (Section 7)
const SYNONYM_MAP = new Map<string, string>([
  ['open', 'open'],
  ['opens', 'open'],
  ['opening', 'open'],
  ['close', 'close'],
  ['closes', 'close'],
  ['closing', 'close'],
  ['hours', 'hour'],
  ['hour', 'hour'],
  ['time', 'hour'],
  ['times', 'hour'],
  ['timing', 'hour'],
  ['timings', 'hour'],
  ['schedule', 'hour'],
  ['wifi', 'wifi'],
  ['wi-fi', 'wifi'],
  ['wireless', 'wifi'],
  ['eduroam', 'wifi'],
  ['internet', 'wifi'],
  ['network', 'wifi'],
  ['library', 'library'],
  ['book', 'book'],
  ['books', 'book'],
  ['reserve', 'book'],
  ['reservation', 'book'],
  ['study', 'study'],
  ['room', 'room'],
  ['rooms', 'room'],
  ['quiet', 'quiet'],
  ['silent', 'quiet'],
  ['id', 'card'],
  ['card', 'card'],
  ['badge', 'card'],
  ['lost', 'lost'],
  ['missing', 'lost'],
  ['damaged', 'lost'],
  ['replace', 'replace'],
  ['replacement', 'replace'],
  ['password', 'password'],
  ['passcode', 'password'],
  ['reset', 'reset'],
  ['change', 'reset'],
  ['portal', 'portal'],
  ['login', 'login'],
  ['parking', 'park'],
  ['park', 'park'],
  ['permit', 'permit'],
  ['permits', 'permit'],
  ['car', 'park'],
  ['vehicle', 'park'],
  ['sports', 'sport'],
  ['sport', 'sport'],
  ['gym', 'sport'],
  ['court', 'court'],
  ['badminton', 'sport'],
  ['squash', 'sport'],
  ['health', 'health'],
  ['counselling', 'counsel'],
  ['counseling', 'counsel'],
  ['wellbeing', 'health'],
  ['medical', 'health'],
  ['clinic', 'health'],
  ['extenuating', 'extenuating'],
  ['mitigating', 'extenuating'],
  ['extension', 'extenuating'],
  ['circumstance', 'extenuating'],
  ['circumstances', 'extenuating'],
]);

function lightStemAndMap(raw: string): string {
  const direct = SYNONYM_MAP.get(raw);
  if (direct) return direct;

  let s = raw;
  if (s.length > 4 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 3 && s.endsWith('ed')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('es')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);

  return SYNONYM_MAP.get(s) ?? s;
}

export function normalizeTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/wi-fi/g, 'wifi')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/-/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 1 && !STOP_WORDS.has(t))
    .map(lightStemAndMap);
}

export interface ScoredFaq {
  faq: FAQ;
  score: number;
  secondScore: number;
  gap: number;
}

export interface RetrievalGateResult {
  kind: 'answer' | 'fallback';
  answerStatus: 'answered' | 'unresolved';
  selectedFaq: FAQ | null;
  topCandidates: ScoredFaq[];
  bestScore: number;
  gapToSecond: number;
}

export function scorePublishedFaqs(query: string, faqsFromPublishedQuery: FAQ[]): ScoredFaq[] {
  // Defense-in-depth alongside DB published=true filter
  const publishedFaqs = faqsFromPublishedQuery.filter((faq) => faq.published === true);
  const queryTokens = normalizeTokens(query);

  if (queryTokens.length === 0 || publishedFaqs.length === 0) {
    return [];
  }

  const scored = publishedFaqs.map((faq) => {
    const qSet = new Set(normalizeTokens(faq.question));
    const aSet = new Set(normalizeTokens(faq.answer));

    let creditSum = 0;
    let titleHits = 0;

    for (const token of queryTokens) {
      if (qSet.has(token)) {
        creditSum += 1.0;
        titleHits += 1;
      } else if (aSet.has(token)) {
        creditSum += 0.5;
      }
    }

    const avgCredit = creditSum / queryTokens.length;
    const titleRatio =
      qSet.size > 0 ? titleHits / Math.max(qSet.size, queryTokens.length) : 0;
    const rawScore = 0.65 * avgCredit + 0.35 * titleRatio;
    const score = Math.min(1, Math.max(0, Number(rawScore.toFixed(3))));

    return { faq, score, secondScore: 0, gap: score };
  });

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.faq.id.localeCompare(b.faq.id)));
  const top3 = scored.slice(0, 3);
  if (top3.length > 0) {
    const second = top3[1]?.score ?? 0;
    top3[0].secondScore = second;
    top3[0].gap = Number((top3[0].score - second).toFixed(3));
  }
  return top3;
}

export function evaluateRetrievalGate(
  query: string,
  publishedFaqs: FAQ[],
  options: { thresholdT: number; marginM: number }
): RetrievalGateResult {
  const candidates = scorePublishedFaqs(query, publishedFaqs);
  const top = candidates[0];

  if (!top || top.score < options.thresholdT) {
    return {
      kind: 'fallback',
      answerStatus: 'unresolved',
      selectedFaq: null,
      topCandidates: candidates,
      bestScore: top ? top.score : 0,
      gapToSecond: top ? top.gap : 0,
    };
  }

  const second = candidates[1];
  const gap = second ? Number((top.score - second.score).toFixed(3)) : top.score;

  // Gap Plan Section 3 #12 & Section 7 #6: If top two candidates are within margin G, treat safely as unresolved
  if (second && gap < options.marginM) {
    return {
      kind: 'fallback',
      answerStatus: 'unresolved',
      selectedFaq: null,
      topCandidates: candidates,
      bestScore: top.score,
      gapToSecond: gap,
    };
  }

  return {
    kind: 'answer',
    answerStatus: 'answered',
    selectedFaq: top.faq,
    topCandidates: candidates,
    bestScore: top.score,
    gapToSecond: gap,
  };
}

// Verify no numbers, dates, times, URLs, or capitalized entities outside the FAQ text (API mode guard)
export function validatePhrasedOutput(phrased: string, faq: FAQ): boolean {
  const clean = phrased.trim();
  if (!clean || clean.includes('CANNOT_ANSWER') || clean.length > 2400) {
    return false;
  }

  const sourceCorpus = `${faq.question} ${faq.answer} ${faq.source_url ?? ''}`;

  const extractStrictTokens = (txt: string): Set<string> => {
    const matches =
      txt.match(/\b\d+(?:[:./-]\d+)*(?:\s?(?:am|pm))?\b|https?:\/\/\S+/gi) ?? [];
    return new Set(matches.map((m) => m.toLowerCase().replace(/[.,;!?]+$/, '')));
  };

  const allowedNumsAndUrls = extractStrictTokens(sourceCorpus);
  const producedNumsAndUrls = extractStrictTokens(clean);
  for (const token of producedNumsAndUrls) {
    if (!allowedNumsAndUrls.has(token)) {
      return false;
    }
  }

  const allowedProper = new Set(
    (sourceCorpus.match(/\b[A-Z][a-zA-Z0-9-]{2,}\b/g) ?? []).map((w) => w.toLowerCase())
  );
  const commonLeadWords = new Set([
    'here', 'according', 'based', 'the', 'campus', 'approved', 'faq', 'you', 'your',
    'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
    'students', 'staff', 'please', 'for', 'during', 'this', 'that', 'when', 'where',
  ]);
  const producedProper = clean.match(/\b[A-Z][a-zA-Z0-9-]{2,}\b/g) ?? [];
  for (const word of producedProper) {
    const low = word.toLowerCase();
    if (!allowedProper.has(low) && !commonLeadWords.has(low)) {
      return false;
    }
  }

  return true;
}

export const FALLBACK_REPLY_BODY = 'I could not find this in the approved FAQs.';

export const RETRIEVAL_ERROR_REPLY_BODY = 'I could not check the approved FAQs right now.';
