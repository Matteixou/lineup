/**
 * Messages de commit au format Conventional Commits (cahier des charges, section 10), vérifiés par
 * le hook commit-msg et par la CI sur chaque pull request. Exemple : « feat(web): comptes de démo ».
 * Sujets en français acceptés : pas de contrainte de casse.
 */
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'subject-case': [0],
    'body-max-line-length': [1, 'always', 100],
  },
};
