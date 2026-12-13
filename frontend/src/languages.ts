import type { Language } from './api';

/** Display name and file extension per document language (fixed when the document is created). */
export const LANGUAGES: Record<Language, { label: string; ext: string }> = {
  python: { label: 'Python', ext: 'py' },
  javascript: { label: 'JavaScript', ext: 'js' },
};

/** The title as a file name: adds the language's extension unless it is already there. */
export const fileNameFor = (title: string, language: Language) =>
  title.endsWith(`.${LANGUAGES[language].ext}`) ? title : `${title}.${LANGUAGES[language].ext}`;
