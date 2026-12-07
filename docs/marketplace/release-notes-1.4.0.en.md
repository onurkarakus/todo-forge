# TodoForge 1.4.0

TODOs in Jupyter notebooks.

## New

- **Jupyter notebooks (`.ipynb`).** TODOs in code and markdown cells appear in the tree as `analysis.ipynb · cell 3:2`, are highlighted in the cell and open the notebook at the right cell and line. Each cell uses its own language's comments (Python, R, Julia, SQL, C#, …); markdown cells list their checklists. Outputs, raw cells and strings are skipped.
- Hover cards, quick fixes, completion, next/previous TODO and edits from the tree (snooze, due date, priority, owner, remove, tick a checklist) work inside cells. An open notebook updates as you type.

## Good to know

- Notebook TODOs are not in the Changes view, blame or Problems yet: git sees a notebook as JSON lines.
- Notebooks above `todoforge.scanning.maxFileSizeKb` (1 MB by default, outputs included) are skipped.
