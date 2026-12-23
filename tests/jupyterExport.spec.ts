import { describe, expect, it } from 'vitest';
import { generateJupyterNotebookContent } from '../src/utils/jupyterExport';

describe('jupyterExport', () => {
  it('includes embedded session results when simulation data is present', () => {
    const simulationResults = {
      data: [
        { time: 0, A: 1, B: 2 },
        { time: 1, A: 3, B: 4 },
      ],
      speciesData: [{ A: 1, B: 2 }, { A: 3, B: 4 }],
      expandedReactions: [],
    } as any;

    const notebook = JSON.parse(
      generateJupyterNotebookContent('begin model\nend model', 'demo_model', {
        simulationResults,
      })
    );

    const markdown = notebook.cells
      .filter((cell: { cell_type: string; source: string[] }) => cell.cell_type === 'markdown')
      .map((cell: { source: string[] }) => cell.source.join(''))
      .join('\n');

    const code = notebook.cells
      .filter((cell: { cell_type: string; source: string[] }) => cell.cell_type === 'code')
      .map((cell: { source: string[] }) => cell.source.join(''))
      .join('\n');

    expect(markdown).toContain('current web session');
    expect(markdown).toContain('Embedded Session Results');
    expect(code).toContain('session_rows = json.loads');
    expect(code).toContain('session_df = pd.DataFrame(session_rows)');
    expect(markdown).toContain('python -m pip install bionetgen');
    expect(markdown).toContain('jupyter lab <downloaded_notebook>.ipynb');
    expect(code).toContain('Missing notebook dependencies:');
    expect(code).toContain('sys.executable} -m pip install bionetgen');
    expect(code).toContain("result_map = getattr(ret, 'results', None)");
    expect(code).toContain("result_map = getattr(ret, 'gdats', ret)");
    expect(code).toContain("plt.plot(session_df['time']");
  });

  it('omits embedded session results when no simulation data is provided', () => {
    const notebook = JSON.parse(
      generateJupyterNotebookContent('begin model\nend model', 'demo_model')
    );

    const notebookText = JSON.stringify(notebook);
    expect(notebookText).not.toContain('Embedded Session Results');
    expect(notebookText).not.toContain('session_rows = json.loads');
  });

  it('produces valid Python string literals when BNGL ends with a quote and modelName contains quotes, braces, or backslashes', () => {
    const bnglCode = 'begin model\nend model\n# trailing "quote"';
    const modelName = 'Kholodenko\'s {MAPK} "v1" \\ test';
    const notebook = JSON.parse(
      generateJupyterNotebookContent(bnglCode, modelName, {
        simulationResults: {
          data: [{ time: 0, A: 1 }],
          headers: ['time', 'A'],
        },
      }),
    );

    const codeCells = notebook.cells
      .filter((cell: { cell_type: string }) => cell.cell_type === 'code')
      .map((cell: { source: string[] }) => cell.source.join(''));

    const saveCell = codeCells[1];
    expect(saveCell).toContain('model_name = "Kholodenko\'s {MAPK} \\"v1\\" \\\\ test"');
    expect(saveCell).toContain('# trailing "quote\\""""');
    expect(saveCell).not.toContain('quote""""');

    const embeddedCell = codeCells[2];
    expect(embeddedCell).toContain(
      "plt.title(f'Session Results: Kholodenko\\'s {{MAPK}} \"v1\" \\\\ test')",
    );
  });
});
