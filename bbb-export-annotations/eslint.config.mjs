import google from 'eslint-config-google';

// Removed from ESLint in v9.
const rules = {...google.rules};
delete rules['require-jsdoc'];
delete rules['valid-jsdoc'];

export default [
  {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules,
  },
];
