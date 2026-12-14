# Contributing to Disclosures

A useful contribution removes a decision someone has to make, keeps a piece of context available or makes it easier to get back to work.

## Before implementing

Describe a real task, what the person needs to see first and what can wait. Include what happens when they return. For example, a person comparing a replay and a notebook should be able to give the notebook more space without moving the replay cursor.

Use Hick’s law as a design question. How many plausible choices have we put in front of the person at this step? Test your answer with the actual task. Avoid a fixed limit for every workflow.

## Pick a surface

- Add a web primitive to `packages/core` or a working example to `packages/vanilla`.
- Keep browser workspace behavior in `packages/workspace`. A host app owns its data, keyboard shortcuts, saved layouts and playback.
- Change the GNOME extension in `packages/hicks-queue-wm`. Keep its GPL license and separate implementation. Follow its [manual checks](packages/hicks-queue-wm/TESTING.md) before a release.
- Write a procedure in `packages/field-guide/guides`. Follow the [schema](packages/field-guide/schema.json) and [authoring instructions](packages/field-guide/README.md). One ID should answer one task.
- Update the relevant [docs](site/src/content/docs/) with the example.

## Review a change

1. Run `pnpm check`. Try the affected path with a keyboard, a narrow screen and reduced motion.
2. Verify that collapsing, swapping or returning preserves user input. Keep essential warnings, current state and recovery controls visible.
3. For an agent-facing procedure, search by a phrase a reader would use. Inspect the summary and retrieve just that ID. Include an observable final check.
4. Use invented data in demos. Keep private workspaces, logs, customer records, model transcripts and credentials out of commits and generated assets.
5. Document dependencies and licenses. Keep the original eye artwork intact and avoid personal details in asset credits.

For a small change, include a before-and-after example and the checks you ran. For a new package, also explain why an existing package cannot cover the task.
