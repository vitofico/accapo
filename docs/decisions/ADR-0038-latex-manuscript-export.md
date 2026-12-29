# ADR-0038 — Local LaTeX manuscript export

Accepted. Amends the export restrictions in [ADR-0027](ADR-0027-typst-only-canonical.md).

## Context

Some journals require an editable LaTeX submission using their own class.
A PDF and a Typst source bundle cannot meet that requirement.

## Decision

The web app may convert a read-only project snapshot into a downloadable
LaTeX ZIP. Typst remains the canonical language for editing, collaboration,
compilation, diagnostics and agent proposals. The converter walks a syntax
tree in a separate worker. It never evaluates Typst code, executes TeX or sends
the project or template to a service. Only referenced attachments are bundled.

## Consequences

The export is best effort. A preview and review notes expose conversions that
need attention. Template code and BibTeX content are preserved as supplied.
Authors must review them before compiling externally. Import and export are
independent conversions with no round-trip guarantee.

## Alternatives

Running a second compiler in the app would expand the execution and diagnostic
surface. PDF extraction would lose manuscript structure and editable equations.
