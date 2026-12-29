# Writing, linking and checking a paper

## Find a command

Use **＋ Insert** to browse the writing, visual and import tools. Filter the list,
then use the arrows and Enter to run a tool. On a blank line in Typst, type
`/cite`, `/table`, `/image`, `/plot`, `/math`, `/ref` or `/ai`. Choose a completion
to remove the command text and start the tool. Escape closes suggestions and
leaves what you typed in the document.

**⌘K** on Mac or **Ctrl+K** elsewhere searches the full command palette. Search
by task or keyword, such as “add DOI”. Star a tool in Insert or select **Pin
command** in the palette. Pins and the four most recent command IDs are stored
in this browser. Opening individual files is excluded from that history.

Select a passage and choose **Review** for feedback, **Revise** for a
proposed change that requires acceptance, or **Illustrate** for an image.
Review and Revise use the captured passage without recent conversation.
Project instructions still apply and compilation may return dependency
diagnostics. Use **Comment** to start a discussion or **Cite** to add a
citation after the selection. **More** opens the command palette.

Choose **Show authorship** in View to see the author legend and highlight
contributions in files with multiple identities. The editor preference
starts off. Hiding the colors preserves authorship records.

Equation commands wrap selected text. For generated changes, review
the proposed source before accepting. A configured server compiler can render
a larger diagram preview on request. **Upload image** uses your own file and
**Generate image** uses an available image model.

## Illustrate a passage

Edit the excerpt and prompt in the illustration dialog. The selection stays
in the document. Choose a style and check the image provider before sending.
To draft a caption and accessible alt text, verify the vision model with a
test image and opt in. Each check or draft can incur a charge. A draft sends
the generated image and its prompt to the indicated text model. The option
is remembered for that provider pair during this project session.
If drafting fails, retry just the text or enter both fields yourself.

In **Review figure**, expand **File** to change the suggested filename.
Accapo picks up to four words locally from the caption, alt text, image
description or selected excerpt, in that order. The extension follows the
image format. If the name is taken, Accapo adds a number, such as
`solar-system-1.png`, and uses the same path in Typst.

Check the preview and placement before choosing **Insert figure**. By default
the figure follows the selected paragraph. Replacing the selection requires
an explicit choice. Typst handles numbering. Undo removes the figure from
the source, leaving the image in Files. Keep draft retains an unfinished
illustration until you leave the project. Reopen Generate image to resume.

## Check the destination

The tool shows the file and line, selection or end of file. A newly opened
document without an intentional caret defaults to the end. Use **Change** to
switch to the end, or move the caret and choose **Use current location**.
Shared edits move the saved position along with the text. If the selected
text changes or you switch files, choose a new destination. If an image upload
outlives its original destination, the file remains available to place separately.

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
scans reachable sources for bibliography resources and translates
citations whose keys it finds there, with several keys or one page note,
and unique literal references. A citation with text before it stays a
marker. A reference to a section turns on heading numbers. Review unresolved
links, complex figures and reported math against the original. The
converter handles standalone fractions and square roots with simple
operands. The title block, abstract, quotations, nested lists, code
listings and image widths are carried over. Tables and aligned equations
stay in the source as comments. It does not expand TeX macros. Editing pasted input or changing
the format invalidates the previous review, including pending repairs.

Check the latest proof before downloading. The local PDF size check
remains available if the parser cannot inspect the file. PDFs above
64 MiB skip structural inspection. The optional anonymous submission
check examines the PDF Author field for this session and leaves the
file untouched. Review document text, acknowledgements, file names,
attachments and other metadata separately, including XMP.
