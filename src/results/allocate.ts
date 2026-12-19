import { isLeadIn, rankEvidencePassages, type PassageCandidate } from '../orchestration/evidence-passages.js';
import { formatPriorityContext, formatSearchedContext } from '../presentation/research-context.js';
import { comparePassages, containsPassageTokens } from './duplicate-passages.js';
import { resolveLengthLimit } from './length.js';
import { clipCodePoints, codePoints, countResultContent } from './content-length.js';
import { matchFlaggedParagraphs } from '../safety/passage-matching.js';
import type { AllocatedSource, ModelFinding, PreparedSource, ResultAllocation, ResultAllocationInput } from './types.js';

const MAX_EXCERPTS = 3;
const MAX_EXCERPT_CHARS = 900;
const STANDARD_POOL = 10_000;
type InternalExcerpt = { text: string; anchor?: string; codeBlock?: boolean };
type LocalCandidate = PassageCandidate & { findingStart?: number };
type MutableSource = Omit<AllocatedSource, 'excerpts' | 'safety'> & { excerpts: InternalExcerpt[]; required: boolean; reader: boolean; candidates: LocalCandidate[]; anchor?: string; sourceSafety?: PreparedSource['sourceSafety'] };
type CandidateEntry = { source: MutableSource; candidate: PassageCandidate; sourceOrder: number; candidateOrder: number };

function findingText(text: string) {
  const normalized = text.replace(/\s+/gu, ' ').trim();
  return codePoints(normalized) <= 180 ? normalized : `${clipCodePoints(normalized, 179).trimEnd()}…`;
}
function sourceCandidates(source: PreparedSource, findings: ModelFinding[]): LocalCandidate[] {
  const candidates = source.ranked.length ? source.ranked : rankEvidencePassages(source.readerDocument ?? '', '');
  if (source.required) return candidates;
  // A source's finding identifies a short, locally relevant span. When longer
  // passages score similarly, show the surrounding explanation or example.
  const spans = findings.filter((finding) => finding.sourceIds.includes(source.id))
    .map((finding) => coverageText(finding.text).replace(/…$/, '').trim())
    .filter((span) => codePoints(span) >= 16);
  if (!spans.length) return candidates;
  return candidates.map((candidate) => {
    if (candidate.score <= 0 || isLeadIn(candidate.text)) return candidate;
    const text = candidate.text.replace(/\s+/gu, ' ');
    for (const span of spans) {
      if (text.includes(span)) {
        const offset = candidate.text.indexOf(span);
        return { ...candidate, score: candidate.score + 1.5, findingStart: Math.max(0, offset) };
      }
      // The summary may start in the previous passage. Only accept an
      // exact overlap when the candidate opens with most of the summary.
      const start = span.indexOf(text.slice(0, Math.ceil(span.length / 2)));
      if (start >= 0 && start < span.length / 2 && text.startsWith(span.slice(start))) {
        return { ...candidate, findingStart: 0 };
      }
    }
    return candidate;
  });
}

function makeSources(input: ResultAllocationInput): MutableSource[] {
  const findings = selectedFindings(input);
  return input.sources.map((source) => ({
    id: source.id, title: source.title, url: source.url, ...(source.requestedUrl ? { requestedUrl: source.requestedUrl } : {}), method: source.method,
    excerpts: [], retrievalCut: source.retrievalCut, selectionOmitted: source.selectionOmitted, spaceCut: false,
    ...(source.retrievedAt ? { retrievedAt: source.retrievedAt } : {}), required: source.required, reader: source.reader,
    ...(source.sectionAnchor ? { anchor: source.sectionAnchor } : {}),
    ...(source.sourceSafety ? { sourceSafety: { flaggedParagraphs: [...source.sourceSafety.flaggedParagraphs], agentNotes: [...source.sourceSafety.agentNotes] } } : {}),
    candidates: sourceCandidates(source, findings)
  }));
}
function passageIsFlagged(source: MutableSource, text: string): boolean {
  return Boolean(source.sourceSafety?.flaggedParagraphs.length && matchFlaggedParagraphs(text, source.sourceSafety.flaggedParagraphs).length);
}
function passageMayBeFlagged(source: MutableSource, text: string): boolean {
  if (passageIsFlagged(source, text)) return true;
  const normalized = coverageText(text).replace(/\s+/gu, ' ').trim();
  return Boolean(normalized && source.sourceSafety?.flaggedParagraphs.some((paragraph) => {
    const flagged = coverageText(paragraph).replace(/\s+/gu, ' ').trim();
    return flagged.startsWith(normalized) || normalized.startsWith(flagged);
  }));
}
function excerptLimit(source: MutableSource) {
  return source.required && source.reader ? Infinity : MAX_EXCERPTS;
}
const coverageWords = new Intl.Segmenter('und', { granularity: 'word' });

function isCoverageProse(candidate: PassageCandidate) {
  if (candidate.codeBlock || isLeadIn(candidate.text)) return false;
  // A passage can end mid-example, so look for a complete sentence anywhere in it.
  for (const [sentence] of candidate.text.matchAll(/.*?[.!?。！？।؟։።။॥۔](?=\s|$|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])/gsu)) {
    if (/(?:\b[A-Z][a-z]{1,9}\s+){4}/u.test(sentence)) continue;
    if (Array.from(coverageWords.segment(sentence)).filter(word => word.isWordLike).length >= 6) return true;
  }
  return false;
}
function candidatesFor(source: MutableSource, room = Infinity) {
  const ranked = source.candidates.slice().sort((a, b) => b.score - a.score || a.order - b.order);
  const first = ranked[0];
  if (room < MAX_EXCERPT_CHARS && first && first.findingStart === undefined && codePoints(first.text) > room) {
    const fits = ranked.findIndex((candidate) => candidate.findingStart !== undefined && codePoints(candidate.text) <= room);
    if (fits > 0) ranked.unshift(...ranked.splice(fits, 1));
  }
  // In a sub-passage share, a sentence matching several terms in query
  // order can be more informative than hits scattered throughout a sample.
  if (ranked.length && room < MAX_EXCERPT_CHARS) {
    const lead = ranked[0]!;
    let strongest = lead;
    for (const candidate of ranked) {
      if (!isLeadIn(candidate.text) && candidate.orderedMatch === candidate.matchedTerms?.length &&
          (candidate.orderedMatch ?? 0) > (strongest.orderedMatch ?? 0)) strongest = candidate;
    }
    if ((strongest.orderedMatch ?? 0) >= Math.max(3, (lead.orderedMatch ?? 0) + 2)) {
      ranked.unshift(...ranked.splice(ranked.indexOf(strongest), 1));
    }
  }
  const limit = excerptLimit(source);
  const picks = ranked.slice(0, limit);
  if (source.required || ranked.length <= limit) return picks;
  const last = picks[limit - 1]!;
  const covered = new Set(picks.slice(0, -1).flatMap((candidate) => candidate.matchedTerms ?? []));
  const addsTerm = (candidate: PassageCandidate) => candidate.matchedTerms?.some((term) => !covered.has(term));
  if (!addsTerm(last)) {
    const extra = ranked.slice(limit).find((candidate) => candidate.score >= last.score - 1 && addsTerm(candidate) && isCoverageProse(candidate));
    if (extra) picks[limit - 1] = extra;
  }
  return picks;
}
function excerpts(sources: MutableSource[]) { return sources.flatMap((source) => source.excerpts.map((excerpt) => excerpt.text)); }
function counted(findings: ModelFinding[], sources: MutableSource[], context: string[]) { return countResultContent(findings.map((finding) => finding.text), excerpts(sources), context); }
function selectedFindings(input: ResultAllocationInput): ModelFinding[] { return input.findings.slice(0, 5).map((text, index) => ({ index, text: findingText(text), sourceIds: [...(input.findingSourceIds[index] ?? [])] })).filter((finding) => finding.text); }
function sourceById(sources: MutableSource[], id: string) { return sources.find((source) => source.id === id); }

function emitCoverage(source: MutableSource, candidate: PassageCandidate, all: MutableSource[]) {
  if (source.required && source.excerpts.length === 0) return false;
  for (const target of all) for (let index = 0; index < target.excerpts.length; index++) {
    if (target === source) continue;
    const targetExcerpt = target.excerpts[index]!;
    if (passageMayBeFlagged(source, candidate.text) || passageMayBeFlagged(target, targetExcerpt.text)) continue;
    const compared = comparePassages(candidate.text, targetExcerpt.text, { leftCodeBlock: candidate.codeBlock, rightCodeBlock: targetExcerpt.codeBlock });
    if (compared === 'equal' || compared === 'left-contained') {
      source.samePassageAs = [...(source.samePassageAs ?? []), { sourceId: target.id, excerptIndex: index, relation: compared === 'equal' ? 'same' : 'covered' }];
      return true;
    }
  }
  return false;
}
function entriesFor(sources: MutableSource[]): CandidateEntry[] { return sources.flatMap((source, sourceOrder) => candidatesFor(source).map((candidate, candidateOrder) => ({ source, candidate, sourceOrder, candidateOrder }))); }
/** Walk strict containment dependencies instead of using a non-transitive comparator. */
function dependencyOrder(sources: MutableSource[]) {
  const entries = entriesFor(sources); const visited = new Set<CandidateEntry>(); const visiting = new Set<CandidateEntry>(); const ordered: CandidateEntry[] = [];
  const visit = (entry: CandidateEntry) => {
    if (visited.has(entry) || visiting.has(entry)) return;
    visiting.add(entry);
    for (const other of entries) {
      const compared = other === entry ? 'distinct' : comparePassages(entry.candidate.text, other.candidate.text, { leftCodeBlock: entry.candidate.codeBlock, rightCodeBlock: other.candidate.codeBlock });
      if (compared === 'left-contained') visit(other);
    }
    visiting.delete(entry); visited.add(entry); ordered.push(entry);
  };
  for (const entry of entries.slice().sort((a, b) => Number(b.source.required) - Number(a.source.required) || a.sourceOrder - b.sourceOrder || a.candidateOrder - b.candidateOrder)) visit(entry);
  return ordered;
}
const COMMUNITY_CONTEXT_PREFIX = 'Community/practical context: ';
function coverageText(text: string) { return text.startsWith(COMMUNITY_CONTEXT_PREFIX) ? text.slice(COMMUNITY_CONTEXT_PREFIX.length) : text; }
function normalizedContains(container: string, contained: string) { return containsPassageTokens(container, coverageText(contained)); }
function isFindingCovered(finding: ModelFinding, sources: MutableSource[]) {
  return finding.sourceIds.some((id) => {
    const source = sourceById(sources, id); if (!source) return false;
    if (source.excerpts.some((excerpt) => normalizedContains(excerpt.text, finding.text))) return true;
    if (passageIsFlagged(source, coverageText(finding.text))) return false;
    return (source.samePassageAs ?? []).some((coverage) => {
      const target = sourceById(sources, coverage.sourceId)?.excerpts[coverage.excerptIndex];
      return target !== undefined && normalizedContains(target.text, finding.text);
    });
  });
}
function publicSources(sources: MutableSource[], findings: ModelFinding[]): AllocatedSource[] {
  return sources.map(({ required: _required, reader: _reader, candidates: _candidates, anchor: _anchor, sourceSafety, excerpts: local, ...source }) => {
    const texts = [...local.map((excerpt) => excerpt.text), ...findings.filter((finding) => finding.sourceIds.includes(source.id)).map((finding) => finding.text)];
    const markedParagraphs = sourceSafety ? [...new Set(texts.flatMap((text) => matchFlaggedParagraphs(coverageText(text), sourceSafety.flaggedParagraphs)))] : [];
    const safety = sourceSafety && (markedParagraphs.length || sourceSafety.agentNotes.length)
      ? { markedParagraphs, agentNotes: [...sourceSafety.agentNotes] }
      : undefined;
    return { ...source, excerpts: local.map(({ codeBlock: _codeBlock, ...excerpt }) => excerpt), ...(safety ? { safety } : {}) };
  });
}
function append(source: MutableSource, candidate: PassageCandidate, text: string) { source.excerpts.push({ text, ...(source.anchor ? { anchor: source.anchor } : {}), codeBlock: candidate.codeBlock }); }
function replaceCoveredShorter(source: MutableSource, all: MutableSource[]) {
  const replacementIndex = source.excerpts.length - 1;
  const replacement = source.excerpts[replacementIndex]!;
  let refunded = 0;
  for (const other of all) {
    if (other === source || other.required) continue;
    for (let index = other.excerpts.length - 1; index >= 0; index--) {
      const excerpt = other.excerpts[index]!;
      if (passageMayBeFlagged(other, excerpt.text) || passageMayBeFlagged(source, replacement.text)) continue;
      if (comparePassages(excerpt.text, replacement.text, { leftCodeBlock: excerpt.codeBlock, rightCodeBlock: replacement.codeBlock }) !== 'left-contained') continue;
      // Preserve every existing alias by redirecting it to text that actually
      // covers the removed excerpt, and repair indexes after the splice.
      for (const holder of all) holder.samePassageAs = holder.samePassageAs?.map((coverage) => {
        if (coverage.sourceId !== other.id) return coverage;
        if (coverage.excerptIndex === index) return { sourceId: source.id, excerptIndex: replacementIndex, relation: 'covered' as const };
        return coverage.excerptIndex > index ? { ...coverage, excerptIndex: coverage.excerptIndex - 1 } : coverage;
      }).filter((coverage) => coverage.sourceId !== holder.id);
      other.excerpts.splice(index, 1);
      refunded += codePoints(excerpt.text);
      other.samePassageAs = [...(other.samePassageAs ?? []), { sourceId: source.id, excerptIndex: replacementIndex, relation: 'covered' }];
    }
  }
  return refunded;
}

function standard(input: ResultAllocationInput): ResultAllocation {
  const sources = makeSources(input); let pool = STANDARD_POOL;
  for (let index = 0; index < sources.length; index++) {
    const source = sources[index]!; const document = input.sources[index]!.readerDocument;
    // Preserve reader bytes, including fence whitespace and paragraph order, in one lossless emitted text.
    if (source.required && source.reader && document !== undefined) source.excerpts.push({ text: document, ...(source.anchor ? { anchor: source.anchor } : {}) });
  }
  const add = (source: MutableSource, candidate: PassageCandidate, requiredMinimum: boolean) => {
    if (source.excerpts.length >= MAX_EXCERPTS || emitCoverage(source, candidate, sources)) return;
    const original = clipCodePoints(candidate.text, MAX_EXCERPT_CHARS);
    if (!original) return;
    if (!requiredMinimum && pool <= 0) { source.spaceCut = true; return; }
    const text = requiredMinimum ? original : clipCodePoints(original, pool); if (!text) { source.spaceCut = true; return; }
    append(source, candidate, text); pool -= codePoints(text);
    if (!requiredMinimum && codePoints(text) < codePoints(original)) source.spaceCut = true;
  };
  // Every required ordinary source gets its first real excerpt before any source gets extras.
  for (const source of sources.filter((source) => source.required && !source.reader)) {
    const first = candidatesFor(source)[0]; if (first) add(source, first, true);
  }
  for (const { source, candidate } of dependencyOrder(sources.filter((source) => source.required && !source.reader))) {
    if (source.excerpts.some((excerpt) => excerpt.text === candidate.text)) continue;
    add(source, candidate, false);
  }
  // Search results share what remains in source rank order.  Do not let the
  // first long result drain the ordinary pool before later results get a turn.
  const discovered = sources.filter((source) => !source.required);
  for (let index = 0; index < discovered.length; index++) {
    const source = discovered[index]!;
    const share = Math.min(MAX_EXCERPTS * MAX_EXCERPT_CHARS, Math.floor(pool / (discovered.length - index)));
    if (share < 300) {
      for (const remaining of discovered.slice(index)) if (remaining.candidates.length) remaining.spaceCut = true;
      break;
    }
    let allotted = 0;
    for (const candidate of candidatesFor(source)) {
      if (source.excerpts.length >= MAX_EXCERPTS) break;
      if (emitCoverage(source, candidate, sources)) continue;
      const original = clipCodePoints(candidate.text, MAX_EXCERPT_CHARS);
      const text = clipCodePoints(original, Math.min(pool, share - allotted));
      if (!text) { source.spaceCut = true; break; }
      append(source, candidate, text); pool += replaceCoveredShorter(source, sources);
      const used = codePoints(text); allotted += used; pool -= used;
      if (used < codePoints(original)) { source.spaceCut = true; break; }
    }
    if (source.candidates.length && !source.excerpts.length && !(source.samePassageAs?.length)) source.spaceCut = true;
  }
  const findings = selectedFindings(input).filter((finding) => !isFindingCovered(finding, sources));
  const priority = formatPriorityContext(input.context, 1000);
  const searched = formatSearchedContext(input.context, Math.max(0, 1000 - counted([], [], priority) - (priority.length ? 1 : 0)));
  const context = [...priority, ...searched];
  return { evidence: publicSources(sources, findings), modelResult: { findings, contextLines: context, contentChars: counted(findings, sources, context) }, cutSourceIds: sources.filter((source) => source.spaceCut).map((source) => source.id), requiredOverflowChars: 0 };
}

function bounded(input: ResultAllocationInput, limit: number): ResultAllocation {
  const sources = makeSources(input); const priority = formatPriorityContext(input.context, Math.floor(limit * .15));
  const reserved: ModelFinding[] = [];
  const candidates = selectedFindings(input);
  for (const finding of candidates) if (countResultContent([...reserved, finding].map((item) => item.text), [], []) <= Math.floor(limit * .20)) reserved.push(finding);
  const add = (source: MutableSource, candidate: PassageCandidate, requiredMinimum: boolean) => {
    if (source.excerpts.length >= excerptLimit(source) || emitCoverage(source, candidate, sources)) return;
    const original = clipCodePoints(candidate.text, MAX_EXCERPT_CHARS); if (!original) return;
    const existing = excerpts(sources); const base = countResultContent(reserved.map((finding) => finding.text), existing, priority);
    const next = countResultContent(reserved.map((finding) => finding.text), [...existing, original], priority);
    const room = limit - base - (next - base - codePoints(original));
    if (!requiredMinimum && !source.required && room < 300) { source.spaceCut = true; return; }
    const text = requiredMinimum ? original : clipCodePoints(original, room);
    if (!text) { source.spaceCut = true; return; }
    if (!requiredMinimum && codePoints(text) < codePoints(original)) source.spaceCut = true;
    append(source, candidate, text);
  };
  for (const source of sources.filter((source) => source.required)) { const first = candidatesFor(source)[0]; if (first) add(source, first, true); }
  for (const { source, candidate } of dependencyOrder(sources.filter((source) => source.required))) if (!source.excerpts.some((excerpt) => excerpt.text === candidate.text)) add(source, candidate, false);
  // The finite budget includes separators.  Allocate a source's share before
  // moving to the next ranked search result so clipping cannot hide later IDs.
  const discovered = sources.filter((source) => !source.required);
  for (let index = 0; index < discovered.length; index++) {
    const source = discovered[index]!;
    const base = counted(reserved, sources, priority);
    const share = Math.min(MAX_EXCERPTS * MAX_EXCERPT_CHARS, Math.floor(Math.max(0, limit - base) / (discovered.length - index)));
    const sourceSeparator = countResultContent(reserved.map((finding) => finding.text), [...excerpts(sources), 'X'], priority) - base - 1;
    if (share - sourceSeparator < 300) {
      for (const remaining of discovered.slice(index)) if (remaining.candidates.length) remaining.spaceCut = true;
      break;
    }
    let allotted = 0;
    for (const candidate of candidatesFor(source, share - sourceSeparator)) {
      if (source.excerpts.length >= MAX_EXCERPTS) break;
      if (emitCoverage(source, candidate, sources)) continue;
      const original = clipCodePoints(candidate.text, MAX_EXCERPT_CHARS);
      const before = counted(reserved, sources, priority);
      const separator = countResultContent(reserved.map((finding) => finding.text), [...excerpts(sources), 'X'], priority) - before - 1;
      const room = Math.max(0, Math.min(share - allotted - separator, limit - before - separator));
      const focusStart = candidate.findingStart || candidate.focusStart;
      const focused = !candidate.codeBlock && focusStart && codePoints(original) > room && !source.sourceSafety?.flaggedParagraphs.length
        ? original.slice(focusStart).trimStart() : original;
      const text = clipCodePoints(focused, room);
      if (!text) { source.spaceCut = true; break; }
      append(source, candidate, text); replaceCoveredShorter(source, sources);
      // Charge this source's admission before replacement frees another
      // source's text; the refund belongs only to later ranked sources.
      allotted += codePoints(text) + separator;
      if (codePoints(text) < codePoints(original)) { source.spaceCut = true; break; }
    }
    if (source.candidates.length && !source.excerpts.length && !(source.samePassageAs?.length)) source.spaceCut = true;
  }
  for (const source of sources) if (!source.required && source.candidates.length && !source.excerpts.length && !(source.samePassageAs?.length)) source.spaceCut = true;
  const findings = reserved.filter((finding) => !isFindingCovered(finding, sources));
  for (const finding of candidates) {
    if (reserved.includes(finding) || isFindingCovered(finding, sources)) continue;
    for (const id of finding.sourceIds) {
      const source = sourceById(sources, id);
      if (source) source.spaceCut = true;
    }
  }
  const beforeSearch = counted(findings, sources, priority);
  let searched = formatSearchedContext(input.context, Math.max(0, limit - beforeSearch));
  let context = [...priority, ...searched];
  let contentChars = counted(findings, sources, context);
  // Searched joins a pre-existing context with one newline, or starts a new content
  // section with two. Refit the rendered line, rather than assuming its raw length.
  if (contentChars > limit && searched.length) {
    searched = formatSearchedContext(input.context, Math.max(0, limit - beforeSearch - (contentChars - limit)));
    context = [...priority, ...searched]; contentChars = counted(findings, sources, context);
  }
  return { evidence: publicSources(sources, findings), modelResult: { findings, contextLines: context, contentChars }, cutSourceIds: sources.filter((source) => source.spaceCut).map((source) => source.id), effectiveChars: limit, requiredOverflowChars: Math.max(0, contentChars - limit) };
}
export function allocateResult(input: ResultAllocationInput): ResultAllocation {
  const resolved = resolveLengthLimit(input.setting, input.model?.contextWindow); const standardResult = standard(input);
  if (resolved.kind === 'standard') return standardResult;
  if (input.setting === 'auto' && standardResult.modelResult.contentChars <= resolved.chars) return { ...standardResult, effectiveChars: standardResult.modelResult.contentChars };
  return bounded(input, resolved.chars);
}
