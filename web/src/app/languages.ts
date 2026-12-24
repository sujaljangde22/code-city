const NAMES = [
  'Text', 'Python', 'JavaScript', 'TypeScript', 'JSX', 'TSX', 'C or C++', 'Go', 'Rust', 'Java or Kotlin', 'Ruby',
  'PHP', 'Shell', 'HTML or template', 'CSS', 'Markdown or docs', 'Config or data',
];

export const languageName = (lang: number): string => NAMES[lang] ?? 'Unknown';

/** Languages whose imports and functions the engine reads. */
export const isParsed = (lang: number): boolean => lang >= 1 && lang <= 5;
