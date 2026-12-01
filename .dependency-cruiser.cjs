/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Zero circular dependencies across src/.',
      from: { path: '^src/' },
      to: { circular: true }
    },
    {
      name: 'shared-is-leaf-layer',
      severity: 'error',
      comment: 'src/shared must never import reader, server, extension, or client.',
      from: { path: '^src/shared/' },
      to: { path: '^src/(reader|server|extension|client)/' }
    },
    {
      name: 'no-cross-layer-imports',
      severity: 'error',
      comment:
        'reader, server, extension, and client may only import within their own layer or src/shared.',
      from: { path: '^src/(reader|server|extension|client)/' },
      to: {
        path: '^src/(reader|server|extension|client)/',
        pathNot: '^src/$1/'
      }
    }
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json'],
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
      mainFields: ['main', 'types', 'typings']
    }
  }
};
