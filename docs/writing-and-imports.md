# Writing, linking and checking a paper

Open Insert with the caret in your paper or select the passage to replace.
Check the insertion control before accepting. A document opened without a
chosen location starts at the end. Use **Use current location** to pick a new
target. Shared edits move the saved position along with the text. If the
selection changes, refresh the target. If an image upload outlives its
original destination, the file remains available to place separately.

## Citations and figures

- Check the library name in the citation panel. Accapo follows literal
  include and import paths to find the bibliography. For a new paper, you
  can append a bibliography declaration to the main file with your first
  citation. Check dynamic and multiple-resource declarations manually.
- A matching DOI reuses the saved key. A similar title and year merit a
  manual check. Review key conflicts separately. Duplicate cleanup works
  on one reviewed library at a time and blocks removal of keys still found
  in source. It cannot evaluate computed references. Use Undo in the
  affected file to revert the cleanup.
- For a figure, choose the literal image to describe, check the proposed
  alt argument and apply it. Computed images need a manual edit.
- A CSV table is an editable snapshot. Choose a rectangular range with
  one-based row and column numbers, for example `1.1:4.3`. The table can
  span up to 100 rows and 20 columns. Use Living numbers for values
  that should follow later changes to the data.
- Moving a file or folder can change paths in both the moved files and
  their callers. Review the proposed literal path changes before applying
  them. Check expressions, aliases and computed paths manually.

## Import and submission limits

The workspace opts into `resolveDocumentLinks` for LaTeX projects. It
scans reachable sources for bibliography resources and translates simple
single-key citations and unique literal references. Review unresolved
links, complex figures and reported math against the original. The
converter handles standalone fractions and square roots with simple
operands. It does not expand TeX macros. Editing pasted input or changing
the format invalidates the previous review, including pending repairs.

Check the latest proof before downloading. The local PDF size check
remains available if the parser cannot inspect the file. PDFs above
64 MiB skip structural inspection. The optional anonymous submission
check examines the PDF Author field for this session and leaves the
file untouched. Review document text, acknowledgements, file names,
attachments and other metadata separately, including XMP.
