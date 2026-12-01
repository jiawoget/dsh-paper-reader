/** @type {import('stylelint').Config} */
export default {
  extends: ['stylelint-config-standard'],
  ignoreFiles: ['dist/**', 'node_modules/**', 'public/assets/**'],
  rules: {
    'declaration-block-single-line-max-declarations': 0,
    'declaration-no-important': true,
    'selector-id-pattern': null,
    'selector-class-pattern': null,
    'no-descending-specificity': null,
    'media-feature-range-notation': null,
    'property-no-vendor-prefix': null,
    'value-no-vendor-prefix': null,
    'color-hex-length': null,
    'declaration-block-no-redundant-longhand-properties': null,
    'shorthand-property-no-redundant-values': null,
    'property-no-unknown': [
      true,
      { ignoreProperties: ['scroll-timeline', 'timeline-scope', 'animation-timeline'] }
    ],
    'rule-empty-line-before': null,
    'at-rule-empty-line-before': null,
    'custom-property-empty-line-before': null,
    'declaration-empty-line-before': null,
    'comment-empty-line-before': null
  },
  overrides: [
    {
      files: ['public/reader.css', 'public/pdf-view.css'],
      rules: {
        'declaration-no-important': null
      }
    },
    {
      files: ['public/tailwind.css'],
      rules: {
        'at-rule-no-unknown': [
          true,
          {
            ignoreAtRules: [
              'theme',
              'source',
              'utility',
              'variant',
              'custom-variant',
              'slot',
              'plugin',
              'apply',
              'reference'
            ]
          }
        ],
        'import-notation': null,
        'custom-property-pattern': null
      }
    }
  ]
};
