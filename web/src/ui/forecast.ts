import { formatChance, formatDate, formatInt, plural } from '../app/format';
import { isParsed } from '../app/languages';
import type { CityModel } from '../app/model';
import { h, setText } from './dom';
import { icon } from './icons';

/** What the shipped model scored in docs/MODEL_CARD.md, on repos it had never seen, next to sorting by commits. */
const TESTED: Record<string, { repos: number; hits: number; sorted: number }> = {
  'gradient-boosting-v1': { repos: 10, hits: 12, sorted: 11 },
};
const WINDOWS = 10;

/**
 * The model's view of one file: ten windows, lit by the chance of a fix. `ahead` is filled here and shown by the
 * caller, because it depends on the timeline.
 */
export function forecast(model: CityModel, file: number, ahead: HTMLElement): HTMLElement | null {
  const meta = model.city.meta.prediction;
  if (!meta || !model.city.prediction) return null;
  const result = model.prediction(file);
  if (!result) return h('details', { class: 'more' }, h('summary', {}, 'No forecast for this file'), h('p', {}, whyUnscored(model, file)));

  const months = Math.round(meta.horizonDays / 30);
  const cutoff = formatDate(meta.cutoff);
  const tested = TESTED[meta.model];
  const place = `${formatInt(result.rank)}${ordinal(result.rank)}`;
  const lit = result.score < 0.05 ? 0 : result.score >= 0.95 ? WINDOWS : Math.max(1, Math.round(result.score * WINDOWS));
  setText(ahead, `This looks ahead from ${cutoff}, the last commit, and not from the date on the timeline.`);
  return h(
    'section',
    { class: 'forecast', 'data-likely': result.score >= 0.5 ? 'yes' : 'no' },
    h('header', { class: 'forecast__top' }, h('h3', {}, verdict(result.score)), h('span', {}, `${place} of ${formatInt(result.scored)}`)),
    h('div', { class: 'forecast__windows', 'aria-hidden': 'true' }, ...Array.from({ length: WINDOWS }, (_, i) => h('i', { class: i < lit && 'is-lit' }))),
    h('p', {}, `A bug fix within ${months} months: `, h('strong', {}, formatChance(result.score))),
    !meta.withinTestedRange &&
      h('p', { class: 'forecast__caution' }, icon('warning'), h('span', {}, 'A guess at best: the model was only tested on larger or busier repos than this one.')),
    ahead,
    h(
      'details',
      { class: 'more' },
      h('summary', {}, 'What this means'),
      h('p', {}, `A model scored the ${plural(result.scored, 'source file')} of this repo on ${cutoff}, the last commit, and put this one ${place}, most likely first.`),
      h('p', {}, '“Touched by a bug fix” is not “contains a bug”. A fix can also change settings, types or the code that calls the broken part, and a bug that nobody fixes is never counted.'),
      tested
        ? h(
            'p',
            {},
            `How good is it? On ${tested.repos} repos it had never seen, on average ${tested.hits} of its top 20 files got a fix in time. Taking the 20 files with the most commits instead got ${tested.sorted}, so it is only slightly better than counting commits.`,
          )
        : h('p', {}, `The model is called “${meta.model}”. This page has no test results for it.`),
      h('p', {}, 'It sees numbers such as size, past changes and past fixes. It does not read the code, and it says nothing about the people who wrote it. The chance is rough and tends to be a little low.'),
      meta.inTrainingSet && h('p', {}, 'This repo was part of its training data, so the ranking looks better here than it would on a new repo.'),
    ),
  );
}

/** From even odds up a file is called likely, as it is where smoke rises from its building. */
function verdict(score: number): string {
  if (score >= 0.5) return 'Likely to need a fix';
  return score >= 0.2 ? 'May need a fix' : 'Unlikely to need a fix';
}

function whyUnscored(model: CityModel, file: number): string {
  const { flags, lang } = model.city.files;
  if ((flags[file] & 1) === 0) return 'It was deleted before the last commit, so there is nothing left to predict.';
  if (!isParsed(lang[file])) return 'Only Python, JavaScript and TypeScript files are scored. The model was never trained or tested on anything else.';
  return 'Test files are not scored. The model ranks the code that ships, and was never trained or tested on tests.';
}

function ordinal(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return 'th';
  return ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
}
