# Managed model choices

Search by meaning is opt-in. The initial scope follows the library view.
Expand it to clear the selection and pick individual personal projects.
The estimated count is computed from saved local text before any embedding
request. Account preferences are checked again on submission. Projects marked
device-only are excluded, so the actual count can be lower. Changing the
selection or cancelling stops new batches. It cannot recall submitted text.

The managed image preference is saved immediately in this browser,
independently of whether a text connection is remembered. Automatic selects
the first available image model. If a saved choice disappears, select a
replacement for one request or change the default in AI settings. A failed
storage write leaves the previous selection visible and displays a warning.

Model discovery may return a partial list when one route family times out or
reports a transient service error. Reopen the editor list or refresh in
settings to retry. An account refusal, invalid reply or failure of both
families leaves discovery unavailable. Fresh checks never return a stale
route in place of a failed family.
