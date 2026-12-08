# Project rules

- Keep single-player DRS incident evidence and ruling logic in `src/lib/drsReview.ts`; freeze evidence when the delivery is simulated so replay presentation and score resolution cannot reroll separately.
- Keep procedural DRS replay rendering in a separate R3F presentation component; derive its camera and ball path only from frozen incident data, never from score-resolution state.
- Keep the all-time team-record archive as compact completed-match summaries in Zustand persistence, deduplicated by match ID; tournament resets must preserve it so only the four requested team records accumulate.