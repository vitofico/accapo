# ADR-0037. Create projects through hosted MCP

Status: Accepted. Amends the project creation and network boundaries in
[ADR-0033](ADR-0033-hosted-connector.md).

## Context

A hosted token can work on connected projects while the browser is closed.
Creating a project previously required a running browser and a new grant.

## Decision

An operator may enable creation when durable relay storage and Auto are
available. A signed-in person may then authorize a new token to create
connected projects in Auto mode. This permission defaults off. It grants no
access to existing local projects or ordinary server copies. Existing Ask
grants stay in Ask. All hosted tokens for the account can work on the new
connected projects under the usual per-project rules.

The connector sends the bearer token and name to a fixed web service endpoint
without following redirects. Web checks the token again, allocates fresh IDs,
applies account and room limits and records the issuing token's public ID.
Only web writes the registry. The response carries the project ID alone.
The connector initializes a fixed starter through the checkpointed Auto path,
then checks the main file through a fresh relay connection.

## Consequences

Registration and initialization cross service boundaries. If either response
is lost, the caller can list projects and resume by ID with the original token
and name. The grant must still be Auto. Initialization runs only on a pristine
room, including a check for deleted files. Retries serialize per project on
the existing single connector replica. Revoking a token ends its authority.
Disconnecting a project ends access for all tokens.

## Alternatives

Keeping the paired bridge running would still depend on a browser. Giving the
connector a writable registry mount would introduce a second registry writer.
