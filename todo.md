# Open work

Release gates and product gaps are tracked in [GitHub issues](https://github.com/timborovkov/the-timeline-ai/issues), with a `priority:` label and blocked-by links. Do not repeat them here. Close an issue only when its outcome is verified, and open a new one for any unfinished part. Source implementation does not close deployment, provider-account or legal evidence gaps.

This page holds only work that waits on a decision or dependency. When a condition is met, open an issue and remove the row.

## Conditional work

| ID | Decision or dependency | Outcome if pursued |
| --- | --- | --- |
| C1 | WhatsApp account/Groups API eligibility and pilot approval. | [Scoped pilot proposal](docs/whatsapp-groups-implementation-plan.md); forward-only capture, no arbitrary history import. |
| C2 | Real object-relationship usage justifies visualization. | A filtered, density-controlled graph with cited edges; not a prerequisite to relationships. |
| C3 | Customer demand justifies outbound calendar sync. | Best-effort Google push with Timeline authoritative; independent of import. |
| C4 | Enterprise hosts require verified-domain OIDC compatibility. | Implement and verify discovery, UserInfo and verified email before claiming support; base MCP OAuth remains separate. |
| C5 | Production host testing reveals an OAuth compatibility defect. | Assess state/resource interoperability from evidence; never weaken validation speculatively. |
| C6 | DCR registrations accumulate without grants. | Bounded cleanup of unused clients without deleting active grants or token evidence. |
| C7 | A CRM/provider app listing is approved as product scope. | Separate reversible encrypted provider credentials and uninstall lifecycle; update disclosures before enabling write-back. Never reuse hashed MCP-server grants. |
| C8 | Duplicate canonical names within a user-authored object type are needed. | Revisit the partial uniqueness constraint with migration-safe semantics; the current index and UI disambiguation remain intentional. |
| C9 | Extend board imports after [live provider acceptance](https://github.com/timborovkov/the-timeline-ai/issues/798). | Evaluate monday.com items using an explicit status-column mapping where needed. Attio is the next CRM candidate. Consider further CRM adapters for captured-work evidence at the same time. See [integration surfaces](docs/integration-surfaces.md#give-a-native-source-a-board-workflow). |

Recurring backups, rotation, capacity review and isolation checks are procedures in [operations](docs/operations.md), not permanently unchecked roadmap entries.
