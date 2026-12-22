interface MonacoCompletionProviderFn {
  (languageId: string, provider: unknown): unknown;
  __bngl_registered?: boolean;
}

interface MonacoLike {
  languages?: {
    getLanguages?: () => Array<{ id: string }>;
    register?: (language: { id: string }) => void;
    setMonarchTokensProvider?: (languageId: string, provider: unknown) => void;
    setLanguageConfiguration?: (languageId: string, config: unknown) => void;
    registerCompletionItemProvider?: MonacoCompletionProviderFn;
    CompletionItemKind?: { Snippet: number };
    CompletionItemInsertTextRule?: { InsertAsSnippet: number };
  };
  editor?: {
    defineTheme?: (name: string, theme: unknown) => void;
  };
}

export function registerBnglMonacoSupport(monaco: MonacoLike | null | undefined): void {
  if (!monaco?.languages || !monaco?.editor) return;

  const existingLanguages = monaco.languages.getLanguages?.() ?? [];
  if (!existingLanguages.some(({ id }) => id === 'bngl')) {
    monaco.languages.register?.({ id: 'bngl' });

    // Enhanced Monarch tokenizer based on BNG VSCode extension TextMate grammar
    monaco.languages.setMonarchTokensProvider?.('bngl', {
      blockKeywords: ['begin', 'end'],
      blockNames: [
        'model', 'parameters', 'compartments', 'molecule types', 'molecule', 'types',
        'seed species', 'species', 'observables', 'functions', 'reaction rules',
        'reactions', 'groups', 'population maps', 'energy patterns', 'actions',
      ],
      actions: [
        'generate_network', 'generate_hybrid_model', 'simulate', 'simulate_ode',
        'simulate_ssa', 'simulate_pla', 'simulate_nf', 'parameter_scan', 'bifurcate',
        'readFile', 'writeFile', 'writeModel', 'writeNetwork', 'writeXML', 'writeSBML',
        'writeMfile', 'writeMexfile', 'writeMDL', 'visualize', 'setConcentration',
        'addConcentration', 'saveConcentrations', 'resetConcentrations', 'setParameter',
        'saveParameters', 'resetParameters', 'quit', 'setModelName', 'substanceUnits',
        'version', 'setOption',
      ],
      observableTypes: ['Molecules', 'Species'],
      ruleModifiers: [
        'DeleteMolecules', 'MoveConnected', 'TotalRate',
        'exclude_reactants', 'include_reactants', 'exclude_products', 'include_products',
      ],
      operators: ['->', '<->', '=>', '<=>', '!', '.', '+', ',', '~', '@', '%', '$'],

      tokenizer: {
        root: [
          [/#.*$/, 'comment'],
          [
            /(begin|end)(\s+)(model|parameters|compartments|molecule\s+types|seed\s+species|species|observables|functions|reaction\s+rules|reactions|groups|population\s+maps|energy\s+patterns|actions)/,
            ['keyword.control', 'white', 'keyword.type'],
          ],
          [/\b(begin|end)\b/, 'keyword.control'],
          [
            /(generate_network|generate_hybrid_model|simulate|simulate_ode|simulate_ssa|simulate_pla|simulate_nf|parameter_scan|bifurcate|readFile|writeFile|writeModel|writeNetwork|writeXML|writeSBML|writeMfile|writeMexfile|writeMDL|visualize|setConcentration|addConcentration|saveConcentrations|resetConcentrations|setParameter|saveParameters|resetParameters|quit|setModelName|substanceUnits|version|setOption)(\s*)(\()/,
            ['keyword.action', 'white', 'delimiter.parenthesis'],
          ],
          [/\b(Molecules|Species)\b/, 'keyword.observable'],
          [
            /\b(DeleteMolecules|MoveConnected|TotalRate|exclude_reactants|include_reactants|exclude_products|include_products)\b/,
            'keyword.modifier',
          ],
          [/[A-Z][A-Za-z0-9_]*(?=\()/, 'type.molecule'],
          [/[a-z][A-Za-z0-9_]*(?=[~!,)])/, 'variable.component'],
          [/~([A-Za-z0-9_]+)/, 'string.state'],
          [/!([0-9]+|\?|\+)/, 'constant.bond'],
          [/@([A-Za-z][A-Za-z0-9_]*)/, 'variable.compartment'],
          [/<->|->/, 'operator.arrow'],
          [/=>/, 'operator.assign'],
          [/\d+(\.\d+)?([eE][+-]?\d+)?/, 'number'],
          [/"[^"]*"/, 'string'],
          [/([A-Za-z_][A-Za-z0-9_]*)(\s*)(=)/, ['variable.parameter', 'white', 'operator']],
          [/[A-Za-z_][A-Za-z0-9_]*/, 'identifier'],
          [/[(){}[\],.]/, 'delimiter'],
          [/\s+/, 'white'],
        ],
      },
    });

    monaco.editor.defineTheme?.('bngl-light', {
      base: 'vs',
      inherit: true,
      rules: [
        { token: 'keyword.control', foreground: '0000FF', fontStyle: 'bold' },
        { token: 'keyword.type', foreground: '008080', fontStyle: 'bold' },
        { token: 'keyword.action', foreground: '800080' },
        { token: 'keyword.observable', foreground: '008080' },
        { token: 'keyword.modifier', foreground: 'FF8C00' },
        { token: 'type.molecule', foreground: '2E8B57', fontStyle: 'bold' },
        { token: 'variable.component', foreground: '4169E1' },
        { token: 'string.state', foreground: 'DAA520' },
        { token: 'constant.bond', foreground: 'DC143C' },
        { token: 'variable.compartment', foreground: '9370DB' },
        { token: 'operator.arrow', foreground: 'FF4500', fontStyle: 'bold' },
        { token: 'variable.parameter', foreground: '2F4F4F' },
      ],
      colors: {},
    });

    monaco.editor.defineTheme?.('bngl-dark', {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '86C166' },
        { token: 'keyword.control', foreground: '3B82F6', fontStyle: 'bold' },
        { token: 'keyword.type', foreground: '14B8A6', fontStyle: 'bold' },
        { token: 'keyword.action', foreground: 'A855F7' },
        { token: 'keyword.observable', foreground: '14B8A6' },
        { token: 'keyword.modifier', foreground: 'F97316' },
        { token: 'type.molecule', foreground: '10B981', fontStyle: 'bold' },
        { token: 'variable.component', foreground: '60A5FA' },
        { token: 'string.state', foreground: 'EAB308' },
        { token: 'constant.bond', foreground: 'EF4444' },
        { token: 'variable.compartment', foreground: 'C084FC' },
        { token: 'operator.arrow', foreground: 'EF4444', fontStyle: 'bold' },
        { token: 'variable.parameter', foreground: 'CBD5E1' },
      ],
      colors: {
        'editor.background': '#0f172a',
      },
    });
  }

  monaco.languages.setLanguageConfiguration?.('bngl', {
    comments: {
      lineComment: '#',
    },
  });

  const registerCompletion = monaco.languages.registerCompletionItemProvider;
  if (registerCompletion && !registerCompletion.__bngl_registered) {
    const snippetKind = monaco.languages.CompletionItemKind?.Snippet ?? 27;
    const insertAsSnippet = monaco.languages.CompletionItemInsertTextRule?.InsertAsSnippet ?? 4;
    registerCompletion('bngl', {
      provideCompletionItems: () => {
        const suggestions = [
          {
            label: 'begin model',
            kind: snippetKind,
            insertText: [
              'begin model',
              '  begin parameters',
              '    k1 1.0',
              '  end parameters',
              '',
              '  begin molecule types',
              '    A(b)',
              '  end molecule types',
              '',
              '  begin reaction rules',
              '    A() -> A() k1',
              '  end reaction rules',
              'end model',
            ].join('\n'),
            documentation: 'Scaffold a minimal BNGL model with parameters and rules',
          },
          {
            label: 'parameter',
            kind: snippetKind,
            insertText: 'k${1:rate} ${2:1.0}',
            insertTextRules: insertAsSnippet,
            documentation: 'Insert a parameter definition',
          },
          {
            label: 'molecule type',
            kind: snippetKind,
            insertText: 'X(${1:site})',
            insertTextRules: insertAsSnippet,
            documentation: 'Create a molecule type',
          },
          {
            label: 'reaction rule',
            kind: snippetKind,
            insertText: '${1:Reactants} -> ${2:Products} ${3:k1}',
            insertTextRules: insertAsSnippet,
            documentation: 'Insert a rule template',
          },
          {
            label: 'simulate',
            kind: snippetKind,
            insertText: 'simulate_ode({ method => "ode", t_end => ${1:100}, n_steps => ${2:100} })',
            insertTextRules: insertAsSnippet,
            documentation: 'Add a simulate snippet (ODE/SSA)',
          },
        ];
        return { suggestions };
      },
    });
    registerCompletion.__bngl_registered = true;
  }
}
