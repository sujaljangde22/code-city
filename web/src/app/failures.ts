import { formatWait } from './format';
import type { Failure } from './machine';

export interface FailureText {
  title: string;
  body: string;
  /** Whether trying the same repo again can end differently. */
  retry: boolean;
}

/** What went wrong in plain words, and what to do about it. */
export function describeFailure(failure: Failure, now: number): FailureText {
  const repo = `${failure.repo.owner}/${failure.repo.name}`;
  switch (failure.code) {
    case 'not_found':
      return {
        title: 'No public repo at that address',
        body: `GitHub shows no public repo called ${repo}. Check the spelling. If the repo is private, Code City cannot read it.`,
        retry: false,
      };
    case 'repo_too_large':
      return {
        title: `${repo} is too large to build here`,
        body: `${sentence(failure.message)} A smaller repo will work.`,
        retry: false,
      };
    case 'too_many_commits':
      return {
        title: `${repo} has too many commits to build here`,
        body: `${sentence(failure.message)} A repo with a shorter history will work.`,
        retry: false,
      };
    case 'timeout':
      return {
        title: 'The analysis ran out of time',
        body: `${repo} took longer than one analysis is allowed. A second try can succeed when the server is less busy.`,
        retry: true,
      };
    case 'empty_repo':
      return {
        title: `${repo} has nothing to build yet`,
        body: 'The repo has no commits with text files in them, so there are no buildings to raise.',
        retry: false,
      };
    case 'rate_limited': {
      const wait = failure.retryAt === null ? 0 : Math.max(0, failure.retryAt - now) / 1000;
      return {
        title: 'Too many analyses from your connection',
        body: wait > 0 ? `You can start another one in ${formatWait(wait)}.` : 'You can start another one now.',
        retry: true,
      };
    }
    case 'network':
      return {
        title: 'The server cannot be reached',
        body: 'Check your connection and try again. An analysis that has started keeps running on the server.',
        retry: true,
      };
    case 'job_lost':
      return {
        title: 'The server lost track of this analysis',
        body: `It may have restarted. Start ${repo} again.`,
        retry: true,
      };
    case 'bad_file':
      return {
        title: `The city file for ${repo} cannot be read`,
        body: sentence(failure.message),
        retry: true,
      };
    default:
      return {
        title: `Building ${repo} failed`,
        body: `${sentence(failure.message)} The fault is on our side, not in the repo.`,
        retry: true,
      };
  }
}

const sentence = (text: string): string => (text === '' || /[.!?]$/.test(text) ? text : `${text}.`);
