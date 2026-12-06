export default {
  paths: ['test/acceptance/features/**/*.feature'],
  import: [
    'dist/test/acceptance/support/**/*.js',
    'dist/test/acceptance/steps/**/*.js',
  ],
  format: ['progress-bar', 'summary'],
};
